import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  argsConsumeStdin,
  isIdempotentGhCommand,
  isPostConnectTransientFailure,
  isPreConnectFailure,
  readRetryEnvOptions,
  runGhWithRetry,
} from "./gh-retry.mts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = join(REPO_ROOT, "scripts", "gh-retry.mts");

type FakeGhStep = {
  exitCode: number;
  stdout?: string;
  stderr?: string;
};

type FakeGhFixture = {
  binDir: string;
  ghPath: string;
  callsPath: string;
  readCalls: () => Array<{ args: string[]; stdin: string }>;
  cleanup: () => void;
};

function createFakeGh(steps: readonly FakeGhStep[]): FakeGhFixture {
  const dir = mkdtempSync(join(tmpdir(), "gh-retry-test-"));
  const statePath = join(dir, "state.json");
  const callsPath = join(dir, "calls.json");
  const ghPath = join(dir, "gh");

  writeFileSync(statePath, JSON.stringify({ index: 0, steps }), "utf8");
  writeFileSync(callsPath, "[]", "utf8");

  writeFileSync(
    ghPath,
    `#!${process.execPath}
const fs = require("node:fs");
const statePath = ${JSON.stringify(statePath)};
const callsPath = ${JSON.stringify(callsPath)};
const stdin = fs.readFileSync(0, "utf8");
const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
const calls = JSON.parse(fs.readFileSync(callsPath, "utf8"));
calls.push({ args: process.argv.slice(2), stdin });
fs.writeFileSync(callsPath, JSON.stringify(calls), "utf8");
const step = state.steps[state.index] ?? state.steps[state.steps.length - 1] ?? { exitCode: 0 };
state.index += 1;
fs.writeFileSync(statePath, JSON.stringify(state), "utf8");
if (step.stdout) process.stdout.write(step.stdout);
if (step.stderr) process.stderr.write(step.stderr);
process.exit(step.exitCode ?? 0);
`,
    "utf8",
  );
  chmodSync(ghPath, 0o755);

  return {
    binDir: dir,
    ghPath,
    callsPath,
    readCalls: () => JSON.parse(readFileSync(callsPath, "utf8")) as Array<{ args: string[]; stdin: string }>,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("gh-retry.mts", () => {
  test("classifies pre-connect transport failures strictly (excluding post-connect read timeouts)", () => {
    assert.equal(
      isPreConnectFailure('Post "https://api.github.com/graphql": dial tcp 140.82.121.5:443: i/o timeout'),
      true,
    );
    assert.equal(
      isPreConnectFailure('Get "https://api.github.com/repos/o/r": net/http: TLS handshake timeout'),
      true,
    );
    assert.equal(
      isPreConnectFailure('Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: temporary failure in name resolution'),
      true,
    );

    // Post-connect timeouts and server errors are NOT pre-connect
    assert.equal(
      isPreConnectFailure('Post "https://api.github.com/repos/o/r/issues": read tcp 10.0.0.2:443: i/o timeout'),
      false,
    );
    assert.equal(
      isPreConnectFailure('Post "https://api.github.com/repos/o/r/issues": context deadline exceeded (Client.Timeout exceeded while awaiting headers)'),
      false,
    );
    assert.equal(isPreConnectFailure('Post "https://api.github.com/graphql": EOF'), false);
    assert.equal(isPreConnectFailure("gh: HTTP 502 Bad Gateway"), false);
  });

  test("classifies post-connect transient failures while excluding deterministic 4xx errors", () => {
    assert.equal(isPostConnectTransientFailure('Post "https://api.github.com/graphql": EOF'), true);
    assert.equal(isPostConnectTransientFailure("unexpected EOF"), true);
    assert.equal(isPostConnectTransientFailure("gh: HTTP 502 Bad Gateway"), true);
    assert.equal(isPostConnectTransientFailure("gh: Service Unavailable (HTTP 503)"), true);
    assert.equal(isPostConnectTransientFailure("HTTP 504 Gateway Timeout"), true);
    assert.equal(
      isPostConnectTransientFailure("read tcp 10.0.0.2:54321->140.82.121.5:443: i/o timeout"),
      true,
    );
    assert.equal(
      isPostConnectTransientFailure("Client.Timeout exceeded while awaiting headers"),
      true,
    );

    assert.equal(isPostConnectTransientFailure("gh: Not Found (HTTP 404)"), false);
    assert.equal(isPostConnectTransientFailure("gh: Validation Failed (HTTP 422)"), false);
    assert.equal(isPostConnectTransientFailure("GraphQL: Could not resolve to an Issue"), false);
  });

  test("classifies idempotent vs non-idempotent gh commands fail-closed (including attached short flags and GraphQL edge cases)", () => {
    // Provably read-only / idempotent
    assert.equal(isIdempotentGhCommand(["status"]), true);
    assert.equal(isIdempotentGhCommand(["search", "issues", "chromosphere"]), true);
    assert.equal(isIdempotentGhCommand(["issue", "view", "155", "--json", "title"]), true);
    assert.equal(isIdempotentGhCommand(["issue", "list", "--state", "open"]), true);
    assert.equal(isIdempotentGhCommand(["issue", "edit", "155", "--add-label", "ready-for-agent"]), true);
    assert.equal(isIdempotentGhCommand(["pr", "diff", "157"]), true);
    assert.equal(isIdempotentGhCommand(["pr", "checks", "157"]), true);
    assert.equal(isIdempotentGhCommand(["api", "repos/chromosphere-org/chromosphere/issues/155"]), true);
    assert.equal(isIdempotentGhCommand(["api", "-i", "repos/o/r/issues/1"]), true);
    assert.equal(
      isIdempotentGhCommand(["api", "--method", "PATCH", "repos/o/r/issues/1", "-f", "body=updated"]),
      true,
    );
    assert.equal(isIdempotentGhCommand(["api", "-XPATCH", "repos/o/r/issues/1", "-fbody=updated"]), true);
    assert.equal(
      isIdempotentGhCommand(["api", "-X", "PUT", "repos/o/r/pulls/1/merge", "--input", "-"]),
      true,
    );
    assert.equal(
      isIdempotentGhCommand(["api", "--method=DELETE", "repos/o/r/git/refs/heads/foo"]),
      true,
    );
    assert.equal(
      isIdempotentGhCommand(["api", "graphql", "-f", 'query={ repository(owner:"o",name:"r") { id } }']),
      true,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=# comment\nquery Fetch($n: Int!) { viewer { login } note(x: "mutation # literal", y: """\\""" mutation """) }',
      ]),
      true,
    );

    // Non-idempotent creates / mutations / attached short-flag POSTs / unknown flags MUST fail closed
    assert.equal(isIdempotentGhCommand(["issue", "create", "--title", "Hello"]), false);
    assert.equal(isIdempotentGhCommand(["issue", "comment", "155", "--body", "Hi"]), false);
    assert.equal(isIdempotentGhCommand(["issue", "close", "155", "--comment", "Done"]), false);
    assert.equal(isIdempotentGhCommand(["pr", "create", "--title", "PR"]), false);
    assert.equal(isIdempotentGhCommand(["api", "--method", "POST", "repos/o/r/issues", "--input", "-"]), false);
    assert.equal(isIdempotentGhCommand(["api", "-XPOST", "repos/o/r/issues"]), false);
    assert.equal(isIdempotentGhCommand(["api", "-iXPOST", "repos/o/r/issues"]), false);
    assert.equal(isIdempotentGhCommand(["api", "-ftitle=implicit-post", "repos/o/r/issues"]), false);
    assert.equal(isIdempotentGhCommand(["api", "-Fsub_issue_id=1", "repos/o/r/issues/1/sub_issues"]), false);
    assert.equal(isIdempotentGhCommand(["api", "repos/o/r/issues", "-f", "title=implicit-post"]), false);
    assert.equal(isIdempotentGhCommand(["api", "repos/o/r/issues", "--input", "-"]), false);
    assert.equal(isIdempotentGhCommand(["api", "--unknown-flag", "repos/o/r/issues/1"]), false);
    assert.equal(isIdempotentGhCommand(["api", "-z", "repos/o/r/issues/1"]), false);

    // GraphQL mutations and tricky lexical smuggling MUST fail closed
    assert.equal(
      isIdempotentGhCommand(["api", "graphql", "-f", "query=mutation { addComment(input: {}) { clientMutationId } }"]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { viewer { login } } mutation M { addComment(input: {}) { clientMutationId } }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { a(x: "#") }\nmutation M { addComment(input: {}) { clientMutationId } }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { a(x: """ " """) }\nmutation M { addComment(input: {}) { clientMutationId } }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { viewer { login } } # cr comment\rmutation M { addComment(input: {}) { clientMutationId } }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { a(x: """\\""" """) } mutation M { del } # """',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { a(x: "unclosed) }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { a(x: """unclosed) }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { a(x: """\\"""unclosed) }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand([
        "api",
        "graphql",
        "-f",
        'query=query Q { a(x: """"unclosed) }',
      ]),
      false,
    );
    assert.equal(
      isIdempotentGhCommand(["api", "graphql", "-f", "query=@query.graphql"]),
      false,
    );
    assert.equal(isIdempotentGhCommand(["api", "graphql", "--input", "-"]), false);
    assert.equal(isIdempotentGhCommand(["unknown-subcommand", "run"]), false);
  });

  test("retries pre-connect dial timeout on non-idempotent POST and reports exhaustion when all attempts fail", async () => {
    const fakeOk = createFakeGh([
      {
        exitCode: 1,
        stderr: 'Post "https://api.github.com/repos/o/r/issues": dial tcp 140.82.121.5:443: i/o timeout\n',
      },
      {
        exitCode: 1,
        stderr: 'Post "https://api.github.com/repos/o/r/issues": net/http: TLS handshake timeout\n',
      },
      {
        exitCode: 0,
        stdout: '{"number":200}\n',
      },
    ]);
    const delays: number[] = [];
    const notices: string[] = [];

    try {
      const res = await runGhWithRetry(
        ["api", "--method", "POST", "repos/o/r/issues", "--input", "-"],
        {
          ghCommand: fakeOk.ghPath,
          input: '{"title":"New ticket"}',
          baseDelayMs: 500,
          sleep: async (ms) => {
            delays.push(ms);
          },
          logStderr: (msg) => notices.push(msg),
        },
      );

      assert.equal(res.status, 0);
      assert.equal(res.attempts, 3);
      assert.equal(res.stdout, '{"number":200}\n');
      assert.deepEqual(delays, [500, 1000]);
      assert.equal(notices.length, 2);
      const calls = fakeOk.readCalls();
      assert.equal(calls.length, 3);
      assert.equal(calls[2]?.stdin, '{"title":"New ticket"}');
    } finally {
      fakeOk.cleanup();
    }

    // Retry exhaustion: all 3 attempts fail -> exit 1, 3 attempts, 2 delays
    const fakeExhaust = createFakeGh([
      { exitCode: 1, stderr: 'dial tcp 140.82.121.5:443: i/o timeout\n' },
      { exitCode: 1, stderr: 'dial tcp 140.82.121.5:443: i/o timeout\n' },
      { exitCode: 1, stderr: 'dial tcp 140.82.121.5:443: i/o timeout\n' },
    ]);
    const exhaustDelays: number[] = [];
    try {
      const res = await runGhWithRetry(["issue", "view", "155"], {
        ghCommand: fakeExhaust.ghPath,
        maxAttempts: 3,
        baseDelayMs: 250,
        sleep: async (ms) => {
          exhaustDelays.push(ms);
        },
        logStderr: () => {},
      });
      assert.equal(res.status, 1);
      assert.equal(res.attempts, 3);
      assert.deepEqual(exhaustDelays, [250, 500]);
      assert.equal(fakeExhaust.readCalls().length, 3);
    } finally {
      fakeExhaust.cleanup();
    }
  });

  test("retries post-connect 502/EOF/Client.Timeout failures on read-only and idempotent commands", async () => {
    const fake = createFakeGh([
      { exitCode: 1, stderr: 'Post "https://api.github.com/graphql": EOF\n' },
      { exitCode: 1, stderr: "Client.Timeout exceeded while awaiting headers\n" },
      { exitCode: 0, stdout: '{"title":"Spec 02"}\n' },
    ]);
    const delays: number[] = [];

    try {
      const res = await runGhWithRetry(["issue", "view", "155", "--json", "title"], {
        ghCommand: fake.ghPath,
        baseDelayMs: 100,
        sleep: async (ms) => {
          delays.push(ms);
        },
        logStderr: () => {},
      });

      assert.equal(res.status, 0);
      assert.equal(res.attempts, 3);
      assert.equal(res.stdout, '{"title":"Spec 02"}\n');
      assert.deepEqual(delays, [100, 200]);
      assert.equal(fake.readCalls().length, 3);
    } finally {
      fake.cleanup();
    }
  });

  test("Prove-It: fails fast with ZERO retry on post-connect failure of non-idempotent creates and attached short-flag POSTs", async () => {
    const nonIdempotentCases: Array<[string, string[], string]> = [
      ["issue create + EOF", ["issue", "create", "--title", "Dup risk"], 'Post "https://api.github.com/graphql": EOF\n'],
      ["issue comment + HTTP 502", ["issue", "comment", "155", "--body", "hi"], "gh: HTTP 502 Bad Gateway\n"],
      ["pr create + read timeout", ["pr", "create", "--title", "PR"], "read tcp 10.0.0.1:443: i/o timeout\n"],
      [
        "api POST + Client.Timeout",
        ["api", "--method", "POST", "repos/o/r/issues", "--input", "-"],
        "context deadline exceeded (Client.Timeout exceeded while awaiting headers)\n",
      ],
      [
        "attached -XPOST + HTTP 502",
        ["api", "-XPOST", "repos/o/r/issues"],
        "gh: HTTP 502 Bad Gateway\n",
      ],
      [
        "attached -ftitle=x + HTTP 503",
        ["api", "-ftitle=hello", "repos/o/r/issues"],
        "gh: Service Unavailable (HTTP 503)\n",
      ],
      [
        "bundled -iXPOST + EOF",
        ["api", "-iXPOST", "repos/o/r/issues"],
        'Post "https://api.github.com/repos/o/r/issues": EOF\n',
      ],
    ];

    for (const [label, args, stderr] of nonIdempotentCases) {
      const fake = createFakeGh([
        { exitCode: 1, stderr },
        { exitCode: 0, stdout: "SHOULD_NEVER_EXECUTE\n" },
      ]);
      const delays: number[] = [];
      try {
        const res = await runGhWithRetry(args, {
          ghCommand: fake.ghPath,
          input: '{"title":"x"}',
          sleep: async (ms) => {
            delays.push(ms);
          },
          logStderr: () => {},
        });
        assert.equal(res.status, 1, label);
        assert.equal(res.attempts, 1, `${label}: must fail fast without retrying`);
        assert.deepEqual(delays, [], `${label}: must not sleep`);
        assert.equal(fake.readCalls().length, 1, `${label}: fake gh must be invoked exactly once`);
      } finally {
        fake.cleanup();
      }
    }
  });

  test("fails fast on deterministic 4xx errors even on read-only calls", async () => {
    const fake = createFakeGh([
      { exitCode: 1, stderr: "gh: Not Found (HTTP 404)\n" },
      { exitCode: 0, stdout: "unreachable\n" },
    ]);
    try {
      const res = await runGhWithRetry(["api", "repos/o/r/issues/999999"], {
        ghCommand: fake.ghPath,
        sleep: async () => {},
        logStderr: () => {},
      });
      assert.equal(res.status, 1);
      assert.equal(res.attempts, 1);
      assert.equal(fake.readCalls().length, 1);
    } finally {
      fake.cleanup();
    }
  });

  test("CLI passthrough preserves requested stdin across retries, leaves stdout JSON clean, and does not drain piped shell loops", () => {
    assert.equal(argsConsumeStdin(["issue", "view", "155"]), false);
    assert.equal(argsConsumeStdin(["api", "repos/o/r/issues", "-F", "key=value"]), false);
    assert.equal(argsConsumeStdin(["api", "repos/o/r/issues", "-F"]), false);
    assert.equal(argsConsumeStdin(["api", "--method", "POST", "repos/o/r/issues", "--input", "-"]), true);
    assert.equal(argsConsumeStdin(["api", "repos/o/r/issues", "--input=-"]), true);
    assert.equal(argsConsumeStdin(["api", "repos/o/r/issues", "--field=body=@-"]), true);
    assert.equal(argsConsumeStdin(["api", "repos/o/r/issues", "-F", "body=@-"]), true);
    assert.equal(argsConsumeStdin(["api", "repos/o/r/issues", "--field", "body=@-"]), true);
    assert.equal(argsConsumeStdin(["api", "graphql", "-F", "query=@-"]), true);
    assert.equal(argsConsumeStdin(["issue", "create", "--body-file", "@-"]), true);
    assert.equal(argsConsumeStdin(["issue", "create", "-F-"]), true);
    assert.equal(argsConsumeStdin(["auth", "login", "--with-token"]), true);
    assert.deepEqual(readRetryEnvOptions({ GH_RETRY_MAX_ATTEMPTS: "4", GH_RETRY_BASE_DELAY_MS: "0" }), {
      maxAttempts: 4,
      baseDelayMs: 0,
    });

    // 1. Requested stdin (both --input - and space-separated -F body=@-) is buffered and resent verbatim on retry
    for (const cliArgs of [
      ["api", "--method", "POST", "repos/o/r/issues", "--input", "-"],
      ["api", "repos/o/r/issues", "-F", "body=@-"],
    ]) {
      const fake = createFakeGh([
        {
          exitCode: 1,
          stderr: 'Post "https://api.github.com/repos/o/r/issues": dial tcp 140.82.121.5:443: i/o timeout\n',
        },
        {
          exitCode: 0,
          stdout: '{"ok":true,"number":155}\n',
        },
      ]);

      try {
        const res = spawnSync(process.execPath, [CLI_PATH, ...cliArgs], {
          cwd: REPO_ROOT,
          input: '{"body":"exact-stdin-payload"}',
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fake.binDir}${delimiter}${process.env.PATH ?? ""}`,
            GH_RETRY_BASE_DELAY_MS: "0",
          },
        });
        assert.equal(res.status, 0, `${cliArgs.join(" ")}: ${res.stderr}`);
        assert.deepEqual(JSON.parse(res.stdout), { ok: true, number: 155 });
        assert.match(res.stderr, /\[gh-retry\]/);
        const calls = fake.readCalls();
        assert.equal(calls.length, 2);
        assert.equal(calls[0]?.stdin, '{"body":"exact-stdin-payload"}');
        assert.equal(calls[1]?.stdin, '{"body":"exact-stdin-payload"}');
      } finally {
        fake.cleanup();
      }
    }

    // 2. Non-zero exit code passthrough
    const fakeFail = createFakeGh([
      {
        exitCode: 1,
        stderr: 'Post "https://api.github.com/repos/o/r/issues": dial tcp 140.82.121.5:443: i/o timeout\n',
      },
      {
        exitCode: 4,
        stdout: '{"partial":false}\n',
        stderr: "gh: Validation Failed (HTTP 422)\n",
      },
    ]);
    try {
      const res = spawnSync(
        process.execPath,
        [CLI_PATH, "api", "--method", "POST", "repos/o/r/issues", "--input", "-"],
        {
          cwd: REPO_ROOT,
          input: '{"body":"payload"}',
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fakeFail.binDir}${delimiter}${process.env.PATH ?? ""}`,
            GH_RETRY_BASE_DELAY_MS: "0",
          },
        },
      );
      assert.equal(res.status, 4);
      assert.equal(res.stdout, '{"partial":false}\n');
      assert.match(res.stderr, /\[gh-retry\]/);
      assert.match(res.stderr, /HTTP 422/);
    } finally {
      fakeFail.cleanup();
    }

    // 3. Prove-It: commands not reading stdin do NOT drain piped `while read` loops
    const fakeLoop = createFakeGh([
      { exitCode: 0, stdout: "ok\n" },
      { exitCode: 0, stdout: "ok\n" },
      { exitCode: 0, stdout: "ok\n" },
    ]);
    try {
      const loopRes = spawnSync(
        "bash",
        [
          "-euo",
          "pipefail",
          "-c",
          `printf '1\\n2\\n3\\n' | while read -r n; do "${process.execPath}" "${CLI_PATH}" issue view "$n" >/dev/null; echo "seen:$n"; done`,
        ],
        {
          cwd: REPO_ROOT,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${fakeLoop.binDir}${delimiter}${process.env.PATH ?? ""}`,
            GH_RETRY_BASE_DELAY_MS: "0",
          },
        },
      );
      assert.equal(loopRes.status, 0, loopRes.stderr);
      assert.deepEqual(loopRes.stdout.trim().split("\n"), ["seen:1", "seen:2", "seen:3"]);
      assert.equal(fakeLoop.readCalls().length, 3);
    } finally {
      fakeLoop.cleanup();
    }
  });

  test("Prove-It: fails closed before invoking gh when pr edit or issue edit passes empty/whitespace --body/-b or empty --body-file/-F", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "gh-retry-body-guard-"));
    const emptyFile = join(tmpDir, "empty.md");
    const whitespaceFile = join(tmpDir, "whitespace.md");
    const validFile = join(tmpDir, "valid.md");
    writeFileSync(emptyFile, "", "utf8");
    writeFileSync(whitespaceFile, "   \n\t  \n", "utf8");
    writeFileSync(validFile, "## Summary\nReal body\n", "utf8");

    try {
      const blockedCases: Array<[string, string[], string | undefined]> = [
        ["pr edit --body empty", ["pr", "edit", "174", "--body", ""], undefined],
        ["pr edit --body whitespace", ["pr", "edit", "174", "--body", "  \n\t "], undefined],
        ["pr edit --body= empty", ["pr", "edit", "174", "--body="], undefined],
        ["pr edit -b empty", ["pr", "edit", "174", "-b", ""], undefined],
        ["pr edit -b whitespace", ["pr", "edit", "174", "-b", "   "], undefined],
        ["pr edit -b= empty", ["pr", "edit", "174", "-b="], undefined],
        ["issue edit --body empty", ["issue", "edit", "199", "--body", ""], undefined],
        ["issue edit -b whitespace", ["issue", "edit", "199", "-b", "\n"], undefined],
        ["pr edit --body-file empty file", ["pr", "edit", "174", "--body-file", emptyFile], undefined],
        ["pr edit --body-file whitespace file", ["pr", "edit", "174", "--body-file", whitespaceFile], undefined],
        ["issue edit -F empty file", ["issue", "edit", "199", "-F", emptyFile], undefined],
        ["pr edit -F= whitespace file", ["pr", "edit", "174", `-F=${whitespaceFile}`], undefined],
        ["pr edit -F - empty stdin", ["pr", "edit", "174", "-F", "-"], "   \n"],
        ["pr edit -F- missing stdin", ["pr", "edit", "174", "-F-"], undefined],
      ];

      for (const [label, args, input] of blockedCases) {
        const fake = createFakeGh([{ exitCode: 0, stdout: "SHOULD_NOT_RUN\n" }]);
        try {
          const res = await runGhWithRetry(args, {
            ghCommand: fake.ghPath,
            input,
            baseDelayMs: 0,
            sleep: async () => {},
            logStderr: () => {},
          });
          assert.notEqual(res.status, 0, `${label}: must fail closed`);
          assert.equal(res.attempts, 0, `${label}: must not invoke gh`);
          assert.equal(fake.readCalls().length, 0, `${label}: fake gh must never be spawned`);
          assert.match(res.stderr, /empty|whitespace/i, `${label}: stderr must explain refusal`);
        } finally {
          fake.cleanup();
        }
      }

      const allowedCases: Array<[string, string[], string | undefined]> = [
        ["pr edit --title only", ["pr", "edit", "174", "--title", "Fix title"], undefined],
        ["pr edit --title with -b value", ["pr", "edit", "174", "--title", "-b"], undefined],
        ["issue edit --add-label only", ["issue", "edit", "199", "--add-label", "ready-for-agent"], undefined],
        ["pr edit --body non-empty", ["pr", "edit", "174", "--body", "## Summary\nHello"], undefined],
        ["pr edit --body-file valid file", ["pr", "edit", "174", "--body-file", validFile], undefined],
        ["issue edit -F - non-empty stdin", ["issue", "edit", "199", "-F", "-"], "Real body"],
      ];

      for (const [label, args, input] of allowedCases) {
        const fake = createFakeGh([{ exitCode: 0, stdout: "ok\n" }]);
        try {
          const res = await runGhWithRetry(args, {
            ghCommand: fake.ghPath,
            input,
            baseDelayMs: 0,
            sleep: async () => {},
            logStderr: () => {},
          });
          assert.equal(res.status, 0, `${label}: expected success, got stderr=${res.stderr}`);
          assert.equal(res.attempts, 1, `${label}: expected 1 attempt`);
          assert.equal(fake.readCalls().length, 1, `${label}: expected 1 gh call`);
        } finally {
          fake.cleanup();
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
