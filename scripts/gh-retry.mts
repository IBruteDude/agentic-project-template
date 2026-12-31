#!/usr/bin/env node
/**
 * scripts/gh-retry.mts — optional, additive retry wrapper for `gh` CLI calls.
 *
 * Keeps raw `gh` unrestricted everywhere while offering two-tier retry safety:
 *   1. Pre-connect transport failures (dial tcp timeout, TLS handshake timeout,
 *      DNS lookup failure — zero HTTP request bytes sent): bounded retry on ANY
 *      `gh` command.
 *   2. Post-connect transient failures (EOF, HTTP 502/503/504, read timeouts):
 *      bounded retry ONLY on provably read-only or idempotent commands; fails
 *      fast without retrying non-idempotent creates/POSTs to prevent double-posts.
 *
 * Runs natively on Node 26 LTS (compatible with Node 22+) with zero dependencies.
 */
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type GhRunResult = {
  status: number;
  stdout: string;
  stderr: string;
  attempts: number;
  error?: string;
};

export type GhRetryOptions = {
  maxAttempts?: number;
  baseDelayMs?: number;
  input?: string | Buffer;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  ghCommand?: string;
  sleep?: (ms: number) => Promise<void>;
  logStderr?: (message: string) => void;
};

const PRE_CONNECT_RE =
  /\bdial tcp\b[^\n]*(?:i\/o timeout|connection refused|network is unreachable|no route to host|connection timed out|temporary failure in name resolution|no such host)|\bTLS handshake timeout\b/i;

const POST_CONNECT_TRANSIENT_RE =
  /\bunexpected EOF\b|:\s*EOF\b|\bHTTP\s*50[234]\b|\b502\s+Bad Gateway\b|\b503\s+Service Unavailable\b|\b504\s+Gateway Timeout\b|\bstatus\s+50[234]\b|\bread tcp\b[^\n]*i\/o timeout|\bClient\.Timeout exceeded\b|\bcontext deadline exceeded\b|\bconnection reset by peer\b|\bstream error:\b/i;

const READ_ONLY_SUBCOMMANDS = new Set([
  "view",
  "list",
  "status",
  "diff",
  "checks",
  "ls",
  "search",
  "browse",
]);

const READ_ONLY_NOUNS = new Set([
  "issue",
  "pr",
  "repo",
  "run",
  "workflow",
  "release",
  "label",
  "project",
  "auth",
  "gist",
  "variable",
  "secret",
  "cache",
  "ruleset",
]);

const IDEMPOTENT_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"]);

const API_LONG_BOOL_FLAGS = new Set([
  "--include",
  "--paginate",
  "--slurp",
  "--silent",
  "--verbose",
  "--help",
]);

const API_LONG_VALUE_FLAGS = new Set([
  "--method",
  "--field",
  "--raw-field",
  "--input",
  "--header",
  "--jq",
  "--template",
  "--hostname",
  "--cache",
  "--preview",
]);

const API_SHORT_BOOL_FLAGS = new Set(["i", "h"]);
const API_SHORT_VALUE_FLAGS = new Set(["X", "f", "F", "H", "q", "t", "p"]);

const EDIT_OTHER_LONG_VALUE_FLAGS = new Set([
  "--title",
  "--repo",
  "--base",
  "--add-assignee",
  "--remove-assignee",
  "--add-label",
  "--remove-label",
  "--add-project",
  "--remove-project",
  "--add-reviewer",
  "--remove-reviewer",
  "--milestone",
  "--hostname",
]);

const EDIT_OTHER_SHORT_VALUE_FLAGS = new Set(["t", "R", "B", "m"]);

const USAGE = `Usage: node scripts/gh-retry.mts <gh args...>

Optional additive retry wrapper around the \`gh\` CLI.
Preserves stdin, stdout, and exit codes; retry notices go to stderr only.

Retry tiers:
  - Pre-connect failures (dial tcp timeout, TLS handshake timeout): retries any command.
  - Post-connect failures (EOF, 502/503/504, read timeout): retries read-only or
    idempotent commands only; fails fast without retrying non-idempotent POST/create calls.

Environment overrides:
  GH_RETRY_MAX_ATTEMPTS   Maximum attempts (default: 3)
  GH_RETRY_BASE_DELAY_MS  Initial backoff in ms, doubled per retry (default: 1000; 0 disables delay)
`;

export function isPreConnectFailure(stderr: string, errorMessage?: string): boolean {
  const combined = errorMessage ? `${stderr}\n${errorMessage}` : stderr;
  return PRE_CONNECT_RE.test(combined);
}

export function isPostConnectTransientFailure(stderr: string): boolean {
  return POST_CONNECT_TRANSIENT_RE.test(stderr);
}

function stripGraphQlStringsAndComments(rawQuery: string): string | null {
  let out = "";
  let i = 0;
  while (i < rawQuery.length) {
    const ch = rawQuery[i];
    if (ch === "#") {
      while (i < rawQuery.length && rawQuery[i] !== "\n" && rawQuery[i] !== "\r") i++;
      continue;
    }
    if (rawQuery.startsWith('"""', i)) {
      i += 3;
      let closed = false;
      while (i < rawQuery.length) {
        if (rawQuery.startsWith('\\"""', i)) {
          i += 4;
          continue;
        }
        if (rawQuery.startsWith('"""', i)) {
          i += 3;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      out += " ";
      continue;
    }
    if (ch === '"') {
      i += 1;
      let closed = false;
      while (i < rawQuery.length) {
        if (rawQuery[i] === "\\") {
          if (i + 1 >= rawQuery.length) return null;
          i += 2;
          continue;
        }
        if (rawQuery[i] === "\n" || rawQuery[i] === "\r") return null;
        if (rawQuery[i] === '"') {
          i += 1;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      out += " ";
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function isReadOnlyGraphQlQuery(rawQuery: string): boolean {
  const stripped = stripGraphQlStringsAndComments(rawQuery);
  if (stripped === null) return false;
  const trimmed = stripped.trim();
  if (!trimmed) return false;
  if (!/^(?:\{|query\b)/.test(trimmed)) return false;
  if (/\bmutation\b/i.test(trimmed)) return false;
  return true;
}

function isIdempotentGhApiCommand(apiArgs: readonly string[]): boolean {
  let explicitMethod: string | null = null;
  let endpoint: string | null = null;
  let hasBodyFlag = false;
  let hasInputFlag = false;
  const queryFields: string[] = [];

  const recordValueFlag = (flag: string, value: string | undefined): boolean => {
    if (value === undefined) return false;
    if (flag === "-X" || flag === "--method") {
      explicitMethod = value.toUpperCase();
    } else if (flag === "-f" || flag === "-F" || flag === "--field" || flag === "--raw-field") {
      hasBodyFlag = true;
      if (value.startsWith("query=")) {
        queryFields.push(value.slice("query=".length));
      }
    } else if (flag === "--input") {
      hasBodyFlag = true;
      hasInputFlag = true;
    }
    return true;
  };

  for (let i = 0; i < apiArgs.length; i++) {
    const arg = apiArgs[i];
    if (arg === "--") {
      if (endpoint === null && i + 1 < apiArgs.length) {
        endpoint = apiArgs[i + 1];
      }
      break;
    }

    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const flag = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineValue = eqIdx === -1 ? undefined : arg.slice(eqIdx + 1);

      if (API_LONG_BOOL_FLAGS.has(flag)) {
        continue;
      }
      if (API_LONG_VALUE_FLAGS.has(flag)) {
        const value = inlineValue !== undefined ? inlineValue : apiArgs[++i];
        if (!recordValueFlag(flag, value)) return false;
        continue;
      }
      // Fail closed on any unrecognized long flag
      return false;
    }

    if (arg.startsWith("-") && arg.length > 1) {
      // Parse pflag-style short flags, including attached values (-XPOST, -ftitle=x)
      // and bundled short flags (-iXPOST). Fail closed on any unknown short flag.
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j];
        if (API_SHORT_BOOL_FLAGS.has(ch)) {
          continue;
        }
        if (API_SHORT_VALUE_FLAGS.has(ch)) {
          const rest = arg.slice(j + 1);
          const value = rest.length > 0 ? (rest.startsWith("=") ? rest.slice(1) : rest) : apiArgs[++i];
          if (!recordValueFlag(`-${ch}`, value)) return false;
          break;
        }
        return false;
      }
      continue;
    }

    if (endpoint === null) {
      endpoint = arg;
    }
  }

  const normalizedEndpoint = endpoint?.replace(/^\/+/, "") ?? "";
  if (normalizedEndpoint === "graphql") {
    if (hasInputFlag) return false;
    if (explicitMethod !== null && explicitMethod !== "POST") {
      return IDEMPOTENT_HTTP_METHODS.has(explicitMethod);
    }
    if (queryFields.length !== 1) return false;
    const rawQuery = queryFields[0];
    if (rawQuery.startsWith("@")) return false;
    return isReadOnlyGraphQlQuery(rawQuery);
  }

  if (explicitMethod !== null) {
    return IDEMPOTENT_HTTP_METHODS.has(explicitMethod);
  }
  return !hasBodyFlag;
}

export function isIdempotentGhCommand(args: readonly string[]): boolean {
  if (args.length === 0) return false;

  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (arg.startsWith("-")) {
      continue;
    }
    positionals.push(arg);
    if (positionals.length === 1 && arg === "api") {
      return isIdempotentGhApiCommand(args.slice(i + 1));
    }
    if (positionals.length >= 2) break;
  }

  const [cmd, sub] = positionals;
  if (!cmd) return false;
  if (cmd === "status" || cmd === "search") return true;
  if (!sub) return false;
  if (READ_ONLY_NOUNS.has(cmd) && READ_ONLY_SUBCOMMANDS.has(sub)) return true;
  if ((cmd === "issue" || cmd === "pr") && sub === "edit") return true;
  return false;
}

export function argsConsumeStdin(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-" || arg === "@-" || arg === "--with-token") return true;
    if (/^-.*=(?:@-|-)$/.test(arg)) return true;
    if (/^-[^-]*F-$/.test(arg)) return true;
    if ((arg === "-F" || arg === "--field") && i + 1 < args.length && args[i + 1].endsWith("=@-")) {
      return true;
    }
  }
  return false;
}

export function readRetryEnvOptions(
  env: NodeJS.ProcessEnv = process.env,
): { maxAttempts: number; baseDelayMs: number } {
  const parseIntWithMin = (name: string, fallback: number, min: number): number => {
    const raw = env[name];
    if (!raw || !/^\d+$/.test(raw.trim())) return fallback;
    const parsed = Number.parseInt(raw.trim(), 10);
    return parsed >= min ? parsed : fallback;
  };
  return {
    maxAttempts: parseIntWithMin("GH_RETRY_MAX_ATTEMPTS", 3, 1),
    baseDelayMs: parseIntWithMin("GH_RETRY_BASE_DELAY_MS", 1000, 0),
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function spawnGhOnce(
  ghCommand: string,
  args: readonly string[],
  options: { input?: string | Buffer; cwd?: string; env?: NodeJS.ProcessEnv },
): Promise<Omit<GhRunResult, "attempts">> {
  return new Promise((resolvePromise) => {
    const hasInput = options.input !== undefined;
    const child = spawn(ghCommand, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: [hasInput ? "pipe" : "ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let spawnError: string | undefined;

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err: Error) => {
      spawnError = err.message;
      resolvePromise({
        status: 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8") || `${err.message}\n`,
        error: spawnError,
      });
    });

    child.on("close", (code) => {
      if (spawnError !== undefined) return;
      resolvePromise({
        status: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });

    if (hasInput && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE if child exits before consuming stdin
      });
      child.stdin.end(options.input);
    }
  });
}

export function validateEditBodyGuard(
  args: readonly string[],
  options: { cwd?: string; input?: string | Buffer } = {},
): string | null {
  const positionals: string[] = [];
  let subcommandEndIndex = -1;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (arg.startsWith("-")) continue;
    positionals.push(arg);
    if (positionals.length === 2) {
      subcommandEndIndex = i + 1;
      break;
    }
  }

  const [cmd, sub] = positionals;
  if ((cmd !== "pr" && cmd !== "issue") || sub !== "edit") {
    return null;
  }

  const editArgs = subcommandEndIndex >= 0 ? args.slice(subcommandEndIndex) : [];

  const checkInlineBody = (value: string | undefined, flag: string): string | null => {
    if (value === undefined || value.trim().length === 0) {
      return `[gh-retry] refused: \`gh ${cmd} edit\` with empty or whitespace-only ${flag} would wipe the existing ${cmd} body.\n`;
    }
    return null;
  };

  const checkBodyFile = (filePath: string | undefined, flag: string): string | null => {
    if (filePath === undefined || filePath.trim().length === 0) {
      return `[gh-retry] refused: \`gh ${cmd} edit\` with empty ${flag} path would wipe the existing ${cmd} body.\n`;
    }
    if (filePath === "-" || filePath === "@-") {
      const stdinText =
        options.input === undefined
          ? ""
          : Buffer.isBuffer(options.input)
            ? options.input.toString("utf8")
            : options.input;
      if (stdinText.trim().length === 0) {
        return `[gh-retry] refused: \`gh ${cmd} edit\` with empty or whitespace-only stdin via ${flag} would wipe the existing ${cmd} body.\n`;
      }
      return null;
    }
    const resolvedPath = resolve(options.cwd ?? process.cwd(), filePath);
    let content: string;
    try {
      content = readFileSync(resolvedPath, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return `[gh-retry] refused: \`gh ${cmd} edit\` ${flag} '${filePath}' could not be read (${message}); refusing to risk an empty body.\n`;
    }
    if (content.trim().length === 0) {
      return `[gh-retry] refused: \`gh ${cmd} edit\` ${flag} '${filePath}' is empty or whitespace-only and would wipe the existing ${cmd} body.\n`;
    }
    return null;
  };

  for (let i = 0; i < editArgs.length; i++) {
    const arg = editArgs[i];
    if (arg === "--") break;

    if (arg === "--body" || arg === "-b") {
      const next = i + 1 < editArgs.length ? editArgs[++i] : undefined;
      const err = checkInlineBody(next, arg);
      if (err) return err;
      continue;
    }
    if (arg.startsWith("--body=")) {
      const err = checkInlineBody(arg.slice("--body=".length), "--body");
      if (err) return err;
      continue;
    }
    if (arg.startsWith("-b=") || (arg.startsWith("-b") && arg.length > 2)) {
      const val = arg.startsWith("-b=") ? arg.slice(3) : arg.slice(2);
      const err = checkInlineBody(val, "-b");
      if (err) return err;
      continue;
    }

    if (arg === "--body-file" || arg === "-F") {
      const next = i + 1 < editArgs.length ? editArgs[++i] : undefined;
      const err = checkBodyFile(next, arg);
      if (err) return err;
      continue;
    }
    if (arg.startsWith("--body-file=")) {
      const err = checkBodyFile(arg.slice("--body-file=".length), "--body-file");
      if (err) return err;
      continue;
    }
    if (arg.startsWith("-F=") || (arg.startsWith("-F") && arg.length > 2)) {
      const val = arg.startsWith("-F=") ? arg.slice(3) : arg.slice(2);
      const err = checkBodyFile(val, "-F");
      if (err) return err;
      continue;
    }

    if (EDIT_OTHER_LONG_VALUE_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-") && arg.length === 2 && EDIT_OTHER_SHORT_VALUE_FLAGS.has(arg[1])) {
      i++;
      continue;
    }
  }

  return null;
}

export async function runGhWithRetry(
  args: readonly string[],
  options: GhRetryOptions = {},
): Promise<GhRunResult> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 1000);
  const ghCommand = options.ghCommand ?? "gh";
  const sleep = options.sleep ?? defaultSleep;
  const logStderr = options.logStderr ?? ((msg: string) => process.stderr.write(msg));

  const guardError = validateEditBodyGuard(args, { cwd: options.cwd, input: options.input });
  if (guardError !== null) {
    return {
      status: 2,
      stdout: "",
      stderr: guardError,
      attempts: 0,
      error: guardError.trim(),
    };
  }

  let lastResult: Omit<GhRunResult, "attempts"> = { status: 1, stdout: "", stderr: "" };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    lastResult = await spawnGhOnce(ghCommand, args, {
      input: options.input,
      cwd: options.cwd,
      env: options.env,
    });

    if (lastResult.status === 0) {
      return { ...lastResult, attempts: attempt };
    }

    const preConnect = isPreConnectFailure(lastResult.stderr, lastResult.error);
    const postConnectSafe =
      !preConnect && isIdempotentGhCommand(args) && isPostConnectTransientFailure(lastResult.stderr);

    if (attempt < maxAttempts && (preConnect || postConnectSafe)) {
      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      const reason = preConnect ? "pre-connect transport failure" : "transient failure on idempotent command";
      logStderr(
        `[gh-retry] attempt ${attempt}/${maxAttempts} failed (${reason}); retrying in ${delayMs}ms\n`,
      );
      await sleep(delayMs);
      continue;
    }

    return { ...lastResult, attempts: attempt };
  }

  return { ...lastResult, attempts: maxAttempts };
}

function readRequestedStdin(argv: readonly string[]): Buffer | undefined {
  if (!argsConsumeStdin(argv) || process.stdin.isTTY) return undefined;
  try {
    return readFileSync(0);
  } catch {
    return undefined;
  }
}

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length === 0 || (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help"))) {
    process.stdout.write(USAGE);
    return 0;
  }

  const { maxAttempts, baseDelayMs } = readRetryEnvOptions(process.env);
  const input = readRequestedStdin(argv);

  const result = await runGhWithRetry(argv, {
    maxAttempts,
    baseDelayMs,
    input,
  });

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result.status;
}

function isDirectInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`[gh-retry] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    });
}
