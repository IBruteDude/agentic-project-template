#!/usr/bin/env node
/**
 * Read-only inspection of a declared checkout against its expected final state.
 */

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export type GitResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export type CheckoutStatus = {
  staged: string[];
  unstaged: string[];
  untracked: string[];
};

export type CheckoutInfo = {
  path: string;
  ref: string;
  head: string;
  status: CheckoutStatus;
};

export type WorktreeInfo = {
  path: string;
  head?: string;
  branch?: string;
  locked?: string;
  prunable?: string;
};

export type RetainedBranchResult = {
  name: string;
  expected: string;
  actual: string;
};

export type InspectionOptions = {
  primaryPath: string;
  expectedClean: boolean;
  expectedRef: string | null;
  expectedHead: string | null;
  expectedWorktrees: string[];
  expectedWorktreeCount: number | null;
  expectedRetainedBranches: string[];
};

export type InspectionReport =
  | {
      passed: boolean;
      caller: CheckoutInfo;
      target: CheckoutInfo;
      git_common_dir: string;
      worktrees: WorktreeInfo[];
      retained_branches: RetainedBranchResult[];
      mismatches: string[];
    }
  | {
      passed: false;
      mismatches: string[];
    };

const MAX_BUFFER = 64 * 1024 * 1024;

function stripTrailingNewlines(text: string): string {
  return text.replace(/[\r\n]+$/, "");
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const trimmed = text.endsWith("\r\n")
    ? text.slice(0, -2)
    : text.endsWith("\n")
      ? text.slice(0, -1)
      : text;
  return trimmed.split(/\r?\n/);
}

function stripHeadsPrefix(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

/**
 * Resolve a path like Python's Path.resolve(): resolve symlinks along the
 * existing prefix while preserving non-existent trailing segments.
 */
export function resolveRealPath(input: string, baseDir?: string): string {
  const abs = baseDir ? resolve(baseDir, input) : resolve(input);
  let current = abs;
  const tail: string[] = [];
  while (true) {
    try {
      const real = realpathSync(current);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return abs;
      }
      const parent = dirname(current);
      if (parent === current) {
        return abs;
      }
      tail.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Decode a Git C-style double-quoted path, including octal UTF-8 byte escapes.
 */
export function unquoteGitPath(quoted: string): string {
  if (!quoted.startsWith('"') || !quoted.endsWith('"') || quoted.length < 2) {
    throw new Error(`Cannot parse Git quoted worktree path: ${quoted}`);
  }
  const inner = quoted.slice(1, -1);
  const bytes: number[] = [];
  let spanStart = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner.charCodeAt(i) !== 0x5c) {
      continue;
    }
    if (i > spanStart) {
      bytes.push(...Buffer.from(inner.slice(spanStart, i), "utf8"));
    }
    i++;
    if (i >= inner.length) {
      throw new Error(`Trailing escape in Git quoted worktree path: ${quoted}`);
    }
    const esc = inner[i];
    switch (esc) {
      case '"':
        bytes.push(0x22);
        break;
      case "\\":
        bytes.push(0x5c);
        break;
      case "a":
        bytes.push(0x07);
        break;
      case "b":
        bytes.push(0x08);
        break;
      case "f":
        bytes.push(0x0c);
        break;
      case "n":
        bytes.push(0x0a);
        break;
      case "r":
        bytes.push(0x0d);
        break;
      case "t":
        bytes.push(0x09);
        break;
      case "v":
        bytes.push(0x0b);
        break;
      default: {
        if (esc >= "0" && esc <= "7" && i + 2 < inner.length) {
          const octal = inner.slice(i, i + 3);
          if (/^[0-7]{3}$/.test(octal)) {
            bytes.push(Number.parseInt(octal, 8));
            i += 2;
            break;
          }
        }
        throw new Error(`Unsupported escape '\\${esc}' in Git quoted worktree path: ${quoted}`);
      }
    }
    spanStart = i + 1;
  }
  if (spanStart < inner.length) {
    bytes.push(...Buffer.from(inner.slice(spanStart), "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

function runGit(args: string[], cwd: string, check = true): GitResult {
  const res = spawnSync("git", ["--no-optional-locks", "-C", cwd, ...args], {
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  if (res.error) {
    if (check) {
      throw new Error(`Git ${args.join(" ")} failed at ${cwd}: ${res.error.message}`);
    }
    return { code: 1, stdout: "", stderr: res.error.message };
  }
  const code = res.status ?? 1;
  const stdout = res.stdout ?? "";
  const stderr = res.stderr ?? "";
  if (check && code !== 0) {
    const err = stderr.trim() || stdout.trim();
    throw new Error(`Git ${args.join(" ")} failed at ${cwd}: ${err}`);
  }
  return { code, stdout, stderr: stripTrailingNewlines(stderr) };
}

function getGitCommonDir(cwd: string): string {
  const { stdout } = runGit(["rev-parse", "--git-common-dir"], cwd);
  return resolveRealPath(stdout.trim(), cwd);
}

function inspectCheckout(cwd: string): CheckoutInfo {
  const sym = runGit(["symbolic-ref", "HEAD"], cwd, false);
  let ref: string;
  if (sym.code === 0 && sym.stdout.trim()) {
    ref = stripHeadsPrefix(sym.stdout.trim());
  } else {
    ref = runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd).stdout.trim();
  }

  const head = runGit(["rev-parse", "HEAD"], cwd).stdout.trim();
  const { stdout: statusOut } = runGit(
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    cwd,
  );

  const staged: string[] = [];
  const unstaged: string[] = [];
  const untracked: string[] = [];

  if (statusOut) {
    const entries = statusOut.split("\0");
    for (let i = 0; i < entries.length; i++) {
      const line = entries[i];
      if (!line) continue;
      const codeIdx = line[0];
      const codeWt = line[1];
      let path = line.slice(3);
      if (codeIdx === "R" || codeIdx === "C" || codeWt === "R" || codeWt === "C") {
        const source = entries[++i] ?? "";
        path = `${source} -> ${path}`;
      }
      if (codeIdx === "?" && codeWt === "?") {
        untracked.push(path);
      } else if (codeIdx === "!" && codeWt === "!") {
        continue;
      } else {
        if (codeIdx !== " " && codeIdx !== "?") {
          staged.push(path);
        }
        if (codeWt !== " " && codeWt !== "?") {
          unstaged.push(path);
        }
      }
    }
  }

  return {
    path: cwd,
    ref,
    head,
    status: { staged, unstaged, untracked },
  };
}

function getWorktrees(cwd: string): WorktreeInfo[] {
  const { stdout } = runGit(["-c", "core.quotePath=false", "worktree", "list", "--porcelain"], cwd);
  if (!stdout.trim()) {
    throw new Error(`Cannot list worktrees at ${cwd}: empty output`);
  }

  const worktrees: WorktreeInfo[] = [];
  let current: WorktreeInfo = { path: "" };
  let hasEntry = false;

  for (const line of splitLines(stdout)) {
    if (!line) {
      if (hasEntry) {
        worktrees.push(current);
        current = { path: "" };
        hasEntry = false;
      }
      continue;
    }
    hasEntry = true;
    if (line.startsWith("worktree ")) {
      let rawPath = line.slice("worktree ".length);
      if (rawPath.startsWith('"')) {
        rawPath = unquoteGitPath(rawPath);
      }
      current.path = resolveRealPath(rawPath);
    } else if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch ")) {
      current.branch = stripHeadsPrefix(line.slice("branch ".length));
    } else if (line === "detached" || line === "bare") {
      current.branch = line;
    } else if (line === "locked" || line.startsWith("locked ")) {
      current.locked = line.slice("locked".length).trim();
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      current.prunable = line.slice("prunable".length).trim();
    } else {
      throw new Error(
        "Cannot parse Git worktree output; this Git version may not quote a worktree " +
          "path containing a newline",
      );
    }
  }
  if (hasEntry) {
    worktrees.push(current);
  }

  const commonDir = getGitCommonDir(cwd);
  const seen = new Set<string>();
  for (const worktree of worktrees) {
    const wtPath = worktree.path;
    const { stdout: root } = runGit(["rev-parse", "--show-toplevel"], wtPath);
    const strippedRoot = root.endsWith("\n") ? root.slice(0, -1) : root;
    if (
      seen.has(wtPath) ||
      resolveRealPath(strippedRoot) !== wtPath ||
      getGitCommonDir(wtPath) !== commonDir
    ) {
      throw new Error(`Cannot verify listed worktree identity: ${wtPath}`);
    }
    seen.add(wtPath);
  }
  return worktrees;
}

function getConfiguredRemotes(cwd: string): Set<string> {
  const res = runGit(["remote"], cwd, false);
  if (res.code !== 0 || !res.stdout.trim()) return new Set();
  return new Set(splitLines(res.stdout).map((name) => name.trim()).filter(Boolean));
}

function getBranchOid(cwd: string, branchName: string, configuredRemotes: ReadonlySet<string>): string | null {
  if (branchName.startsWith("refs/")) {
    const res = runGit(["rev-parse", "--verify", branchName], cwd, false);
    return res.code === 0 ? res.stdout.trim() : null;
  }

  const localRes = runGit(["rev-parse", "--verify", `refs/heads/${branchName}`], cwd, false);
  if (localRes.code === 0) {
    return localRes.stdout.trim();
  }

  for (const remote of configuredRemotes) {
    if (branchName.startsWith(`${remote}/`) && branchName.length > remote.length + 1) {
      const remoteRes = runGit(["rev-parse", "--verify", `refs/remotes/${branchName}`], cwd, false);
      if (remoteRes.code === 0) {
        return remoteRes.stdout.trim();
      }
    }
  }

  return null;
}

export function inspectWorkspace(options: InspectionOptions): InspectionReport {
  const callerPath = resolveRealPath(process.cwd());
  const targetPath = resolveRealPath(options.primaryPath);
  const mismatches: string[] = [];

  const callerCommon = getGitCommonDir(callerPath);
  const targetCommon = getGitCommonDir(targetPath);

  if (callerCommon !== targetCommon) {
    throw new Error(
      "Target belongs to a different repository:\n" +
        `  caller git-common-dir: ${callerCommon}\n` +
        `  target git-common-dir: ${targetCommon}`,
    );
  }

  const callerInfo = inspectCheckout(callerPath);
  const targetInfo = inspectCheckout(targetPath);

  if (options.expectedClean) {
    const checks: ReadonlyArray<readonly [keyof CheckoutStatus, string]> = [
      ["staged", "staged change(s)"],
      ["unstaged", "unstaged change(s)"],
      ["untracked", "untracked file(s)"],
    ];
    for (const [kind, label] of checks) {
      const items = targetInfo.status[kind];
      if (items.length > 0) {
        mismatches.push(`Target has ${items.length} ${label}: ${items.join(", ")}`);
      }
    }
  }

  if (options.expectedRef !== null) {
    const expRef = stripHeadsPrefix(options.expectedRef);
    const actRef = stripHeadsPrefix(targetInfo.ref);
    if (expRef !== actRef) {
      mismatches.push(
        `Target ref '${targetInfo.ref}' does not match expected ref '${options.expectedRef}'`,
      );
    }
  }

  if (
    options.expectedHead !== null &&
    targetInfo.head.toLowerCase() !== options.expectedHead.toLowerCase()
  ) {
    mismatches.push(
      `Target HEAD '${targetInfo.head}' does not match expected HEAD '${options.expectedHead}'`,
    );
  }

  const worktrees = getWorktrees(targetPath);
  if (
    options.expectedWorktreeCount !== null &&
    worktrees.length !== options.expectedWorktreeCount
  ) {
    mismatches.push(
      `Worktree count mismatch: expected ${options.expectedWorktreeCount}, found ${worktrees.length}`,
    );
  }

  const actualWorktreePaths = new Set(worktrees.map((w) => w.path));
  for (const expWt of options.expectedWorktrees) {
    const resolved = resolveRealPath(expWt);
    if (!actualWorktreePaths.has(resolved)) {
      mismatches.push(
        `Expected linked worktree at ${JSON.stringify(resolved)} not found in ${JSON.stringify([...actualWorktreePaths])}`,
      );
    }
  }

  const retainedResults: RetainedBranchResult[] = [];
  const configuredRemotes =
    options.expectedRetainedBranches.length > 0 ? getConfiguredRemotes(targetPath) : new Set<string>();
  for (const item of options.expectedRetainedBranches) {
    const colonIdx = item.indexOf(":");
    if (colonIdx === -1) {
      mismatches.push(
        `Malformed --expected-retained-branch ${JSON.stringify(item)}, expected 'name:oid'`,
      );
      continue;
    }
    const branchName = item.slice(0, colonIdx);
    const expectedOid = item.slice(colonIdx + 1);
    const actualOid = getBranchOid(targetPath, branchName, configuredRemotes);
    const status = actualOid !== null ? actualOid : "MISSING";
    if (actualOid === null) {
      mismatches.push(`Expected retained branch '${branchName}' not found in repository`);
    } else if (actualOid.toLowerCase() !== expectedOid.toLowerCase()) {
      mismatches.push(
        `Retained branch '${branchName}' OID '${actualOid}' does not match expected '${expectedOid}'`,
      );
    }
    retainedResults.push({ name: branchName, expected: expectedOid, actual: status });
  }

  return {
    passed: mismatches.length === 0,
    caller: callerInfo,
    target: targetInfo,
    git_common_dir: callerCommon,
    worktrees,
    retained_branches: retainedResults,
    mismatches,
  };
}

const USAGE = `Usage: inspect-workspace.mts --primary-path <path> [options]

Inspect declared workspace state and verify repository identity.

Options:
  --primary-path <path>                 Path to declared primary checkout to inspect (required).
  --expected-clean                      Require target primary checkout to be completely clean.
  --expected-ref <ref>                  Expected target branch name (optionally refs/heads/...); HEAD for detached.
  --expected-head <oid>                 Expected HEAD commit OID of the target checkout.
  --expected-worktree <path>            Required worktree path (repeatable).
  --expected-worktree-count <int>       Expected total number of worktrees in the repository.
  --expected-retained-branch <name:oid> Expected retained branch as '<local-branch>:<oid>', '<remote>/<branch>:<oid>',
                                        or full 'refs/...:<oid>' such as 'refs/remotes/origin/<branch>:<oid>' (repeatable).
  -h, --help                            Show this help message and exit.
`;

function main(argv: string[]): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        "primary-path": { type: "string" },
        "expected-clean": { type: "boolean", default: false },
        "expected-ref": { type: "string" },
        "expected-head": { type: "string" },
        "expected-worktree": { type: "string", multiple: true, default: [] },
        "expected-worktree-count": { type: "string" },
        "expected-retained-branch": { type: "string", multiple: true, default: [] },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n${USAGE}`);
    return 2;
  }

  const values = parsed.values as {
    "primary-path"?: string;
    "expected-clean": boolean;
    "expected-ref"?: string;
    "expected-head"?: string;
    "expected-worktree": string[];
    "expected-worktree-count"?: string;
    "expected-retained-branch": string[];
    help: boolean;
  };

  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  if (values["primary-path"] === undefined) {
    process.stderr.write(`Missing required option: --primary-path\n${USAGE}`);
    return 2;
  }

  let expectedWorktreeCount: number | null = null;
  if (values["expected-worktree-count"] !== undefined) {
    const rawCount = values["expected-worktree-count"];
    if (!/^[+-]?\d+$/.test(rawCount)) {
      process.stderr.write(
        `Invalid integer for --expected-worktree-count: ${JSON.stringify(rawCount)}\n${USAGE}`,
      );
      return 2;
    }
    expectedWorktreeCount = Number.parseInt(rawCount, 10);
  }

  let report: InspectionReport;
  try {
    report = inspectWorkspace({
      primaryPath: values["primary-path"],
      expectedClean: values["expected-clean"],
      expectedRef: values["expected-ref"] !== undefined ? values["expected-ref"] : null,
      expectedHead: values["expected-head"] !== undefined ? values["expected-head"] : null,
      expectedWorktrees: values["expected-worktree"],
      expectedWorktreeCount,
      expectedRetainedBranches: values["expected-retained-branch"],
    });
  } catch (err) {
    report = {
      passed: false,
      mismatches: [err instanceof Error ? err.message : String(err)],
    };
  }

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return report.passed ? 0 : 1;
}

function isDirectInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))
    );
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  process.exit(main(process.argv.slice(2)));
}
