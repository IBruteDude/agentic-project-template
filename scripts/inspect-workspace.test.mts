/**
 * Integration tests for scripts/inspect-workspace.mts using disposable Git fixtures.
 *
 * Tests public CLI behavior across clean/dirty states, linked worktrees,
 * retained branch checks, repository identity, and failure modes.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { unquoteGitPath } from "./inspect-workspace.mts";

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = join(REPO_ROOT, "scripts", "inspect-workspace.mts");

type CmdResult = {
  code: number;
  stdout: string;
  stderr: string;
};

type InspectionJson = {
  passed: boolean;
  caller: {
    path: string;
    ref: string;
    head: string;
    status: { staged: string[]; unstaged: string[]; untracked: string[] };
  };
  target: {
    path: string;
    ref: string;
    head: string;
    status: { staged: string[]; unstaged: string[]; untracked: string[] };
  };
  git_common_dir: string;
  worktrees: Array<{ path: string; head?: string; branch?: string }>;
  retained_branches: Array<{ name: string; expected: string; actual: string }>;
  mismatches: string[];
};

async function runCmd(
  cmd: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; check?: boolean } = {},
): Promise<CmdResult> {
  const check = options.check ?? true;
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: options.cwd,
      env: options.env,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const execErr = err as { code?: number | string; stdout?: string; stderr?: string; message: string };
    const code = typeof execErr.code === "number" ? execErr.code : 1;
    const stdout = execErr.stdout ?? "";
    const stderr = execErr.stderr ?? "";
    if (check) {
      throw new Error(
        `Command failed (${code}): ${cmd} ${args.join(" ")}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
      );
    }
    return { code, stdout, stderr };
  }
}

async function runCli(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<CmdResult> {
  return runCmd(process.execPath, [CLI_PATH, ...args], { cwd, env, check: false });
}

async function initRepo(path: string, branch = "main"): Promise<string> {
  mkdirSync(path, { recursive: true });
  await runCmd("git", ["init", `--initial-branch=${branch}`], { cwd: path });
  await runCmd("git", ["config", "user.name", "Test User"], { cwd: path });
  await runCmd("git", ["config", "user.email", "test@example.org"], { cwd: path });
  writeFileSync(join(path, "README.md"), "# Test Repo\n", "utf8");
  await runCmd("git", ["add", "README.md"], { cwd: path });
  await runCmd("git", ["commit", "-m", "Initial commit"], { cwd: path });
  return path;
}

async function findRealGit(): Promise<string> {
  const res = await runCmd("which", ["git"]);
  const gitPath = res.stdout.trim();
  assert.ok(gitPath, "git must be on PATH");
  return gitPath;
}

async function withTmpDir(fn: (tmp: string) => Promise<void>): Promise<void> {
  const tmp = mkdtempSync(join(tmpdir(), "inspect-ws-"));
  try {
    await fn(tmp);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

describe("inspect-workspace.mts", { concurrency: true }, () => {
  test("repository identity and caller cannot be substituted", async () => {
    await withTmpDir(async (tmp) => {
      const [repoA, repoB] = await Promise.all([
        initRepo(join(tmp, "repo_a")),
        initRepo(join(tmp, "repo_b")),
      ]);

      // 1. Foreign repository rejected
      const resForeign = await runCli(repoA, ["--primary-path", repoB]);
      assert.notEqual(resForeign.code, 0);
      const foreignLower = resForeign.stdout.toLowerCase();
      assert.ok(
        foreignLower.includes("different repository") ||
          foreignLower.includes("foreign") ||
          foreignLower.includes("mismatch"),
        `Unexpected foreign output: ${resForeign.stdout}`,
      );

      // 2. Same repository accepted
      const resSame = await runCli(repoA, ["--primary-path", repoA]);
      assert.equal(resSame.code, 0, resSame.stdout + resSame.stderr);
      assert.equal((JSON.parse(resSame.stdout) as InspectionJson).passed, true);

      // 3. Caller cannot be substituted via CLI flag
      const resSub = await runCli(repoA, [
        "--primary-path",
        repoB,
        "--caller-path",
        repoB,
        "--expected-clean",
      ]);
      assert.notEqual(resSub.code, 0);
    });
  });

  test("clean and dirty expectations from linked checkout", async () => {
    await withTmpDir(async (tmp) => {
      const repoPrimary = await initRepo(join(tmp, "primary"), "main");
      const deliveryWt = join(tmp, "delivery_worktree");
      await runCmd("git", ["worktree", "add", "-b", "delivery", deliveryWt], { cwd: repoPrimary });

      const delStatus = await runCmd("git", ["status", "--porcelain"], { cwd: deliveryWt });
      assert.equal(delStatus.stdout.trim(), "");

      // Case A: Staged change in primary rejected when clean declared
      writeFileSync(join(repoPrimary, "staged.txt"), "staged content\n", "utf8");
      await runCmd("git", ["add", "staged.txt"], { cwd: repoPrimary });
      {
        const res = await runCli(deliveryWt, ["--primary-path", repoPrimary, "--expected-clean"]);
        assert.notEqual(res.code, 0);
        assert.match(res.stdout.toLowerCase(), /staged/);
      }

      // Case B: Unstaged change in primary rejected when clean declared
      await runCmd("git", ["reset"], { cwd: repoPrimary });
      unlinkSync(join(repoPrimary, "staged.txt"));
      writeFileSync(join(repoPrimary, "README.md"), "# Modified\n", "utf8");
      {
        const res = await runCli(deliveryWt, ["--primary-path", repoPrimary, "--expected-clean"]);
        assert.notEqual(res.code, 0);
        assert.match(res.stdout.toLowerCase(), /unstaged/);
      }

      // Case C: Untracked file in primary rejected when clean declared
      await runCmd("git", ["checkout", "README.md"], { cwd: repoPrimary });
      writeFileSync(join(repoPrimary, "untracked.txt"), "untracked content\n", "utf8");
      {
        const res = await runCli(deliveryWt, ["--primary-path", repoPrimary, "--expected-clean"]);
        assert.notEqual(res.code, 0);
        assert.match(res.stdout.toLowerCase(), /untracked/);
      }

      // Case D: Dirty primary permitted if --expected-clean is NOT declared
      {
        const res = await runCli(deliveryWt, ["--primary-path", repoPrimary]);
        assert.equal(res.code, 0);
        assert.match(res.stdout.toLowerCase(), /untracked/);
        assert.equal((JSON.parse(res.stdout) as InspectionJson).passed, true);
      }

      // Case E: Clean primary passes when --expected-clean declared
      unlinkSync(join(repoPrimary, "untracked.txt"));
      {
        const res = await runCli(deliveryWt, ["--primary-path", repoPrimary, "--expected-clean"]);
        assert.equal(res.code, 0);
        assert.match(res.stdout.toLowerCase(), /pass/);
      }
    });
  });

  test("ref and head expectations", async () => {
    await withTmpDir(async (tmp) => {
      const primary = await initRepo(join(tmp, "primary"), "main");
      const headOid = (await runCmd("git", ["rev-parse", "HEAD"], { cwd: primary })).stdout.trim();

      const cases: Array<[string, string[], number, string | null]> = [
        ["matching ref", ["--expected-ref", "main"], 0, null],
        ["matching ref prefixed", ["--expected-ref", "refs/heads/main"], 0, null],
        ["mismatching ref", ["--expected-ref", "feature"], 1, "ref"],
        ["empty ref", ["--expected-ref", ""], 1, "ref"],
        ["matching head", ["--expected-head", headOid], 0, null],
        ["mismatching head", ["--expected-head", "0".repeat(40)], 1, "head"],
        ["empty head", ["--expected-head", ""], 1, "head"],
      ];

      for (const [label, flags, expectedCode, expectedTerm] of cases) {
        const res = await runCli(primary, ["--primary-path", primary, ...flags]);
        assert.equal(res.code, expectedCode, `${label}: ${res.stdout}${res.stderr}`);
        if (expectedTerm) {
          assert.ok(
            res.stdout.toLowerCase().includes(expectedTerm),
            `${label}: expected '${expectedTerm}' in ${res.stdout}`,
          );
        }
      }
    });
  });

  test("branch name is unambiguous when a tag has the same name", async () => {
    await withTmpDir(async (tmp) => {
      const primary = await initRepo(join(tmp, "primary"));
      await runCmd("git", ["tag", "main"], { cwd: primary });
      const result = await runCli(primary, ["--primary-path", primary, "--expected-ref", "main"]);
      assert.equal(result.code, 0, result.stdout);
      assert.equal((JSON.parse(result.stdout) as InspectionJson).target.ref, "main");
    });
  });

  test("worktrees and retained branches", async () => {
    await withTmpDir(async (tmp) => {
      const primary = await initRepo(join(tmp, "primary"), "main");
      const extraWt = join(tmp, "extra_worktree");
      await runCmd("git", ["branch", "retained-source"], { cwd: primary });
      const retOid = (
        await runCmd("git", ["rev-parse", "refs/heads/retained-source"], { cwd: primary })
      ).stdout.trim();
      await runCmd("git", ["worktree", "add", "-b", "feature", extraWt], { cwd: primary });

      const cases: Array<[string, string[], number, string]> = [
        [
          "matching worktree and count",
          ["--expected-worktree", extraWt, "--expected-worktree-count", "2"],
          0,
          "extra_worktree",
        ],
        ["mismatching worktree count", ["--expected-worktree-count", "1"], 1, "worktree count"],
        [
          "missing expected worktree path",
          ["--expected-worktree", join(tmp, "nonexistent")],
          1,
          "worktree",
        ],
        [
          "matching retained branch",
          ["--expected-retained-branch", `retained-source:${retOid}`],
          0,
          "retained-source",
        ],
        [
          "mismatching retained branch OID",
          ["--expected-retained-branch", `retained-source:${"0".repeat(40)}`],
          1,
          "retained branch",
        ],
        [
          "missing retained branch",
          ["--expected-retained-branch", `missing-branch:${retOid}`],
          1,
          "retained branch",
        ],
        ["malformed retained branch", ["--expected-retained-branch", "bad-format"], 1, "malformed"],
      ];

      for (const [label, flags, expectedCode, expectedTerm] of cases) {
        const res = await runCli(extraWt, ["--primary-path", primary, ...flags]);
        assert.equal(res.code, expectedCode, `${label}: ${res.stdout}${res.stderr}`);
        const targetOut = expectedCode !== 0 ? res.stdout.toLowerCase() : res.stdout;
        assert.ok(targetOut.includes(expectedTerm), `${label}: expected '${expectedTerm}' in ${res.stdout}`);
      }
    });
  });

  test("verifies remote-only retained branches via <remote>/<branch> and refs/remotes/... while staying fail-closed", async () => {
    await withTmpDir(async (tmp) => {
      const bareOrigin = join(tmp, "origin.git");
      mkdirSync(bareOrigin, { recursive: true });
      await runCmd("git", ["init", "--bare"], { cwd: bareOrigin });

      const primary = await initRepo(join(tmp, "primary"), "main");
      await runCmd("git", ["remote", "add", "origin", bareOrigin], { cwd: primary });
      await runCmd("git", ["push", "-u", "origin", "main"], { cwd: primary });

      // Create two retained branches (flat and slash-namespaced), push to origin, and delete locally
      await runCmd("git", ["switch", "-c", "97-retained-research"], { cwd: primary });
      writeFileSync(join(primary, "report.md"), "# Research\n", "utf8");
      await runCmd("git", ["add", "report.md"], { cwd: primary });
      await runCmd("git", ["commit", "-m", "Add research report"], { cwd: primary });
      const flatOid = (await runCmd("git", ["rev-parse", "HEAD"], { cwd: primary })).stdout.trim();
      await runCmd("git", ["push", "origin", "97-retained-research"], { cwd: primary });

      await runCmd("git", ["switch", "-c", "research/slash-topic", "main"], { cwd: primary });
      writeFileSync(join(primary, "slash.md"), "# Slash\n", "utf8");
      await runCmd("git", ["add", "slash.md"], { cwd: primary });
      await runCmd("git", ["commit", "-m", "Add slash research"], { cwd: primary });
      const slashOid = (await runCmd("git", ["rev-parse", "HEAD"], { cwd: primary })).stdout.trim();
      await runCmd("git", ["push", "origin", "research/slash-topic"], { cwd: primary });

      await runCmd("git", ["switch", "main"], { cwd: primary });
      await runCmd("git", ["branch", "-D", "97-retained-research", "research/slash-topic"], {
        cwd: primary,
      });

      // Local branch literally named origin/local-only stays resolved via refs/heads first,
      // even when a conflicting refs/remotes/origin/local-only ref points at a different commit
      await runCmd("git", ["branch", "origin/local-only"], { cwd: primary });
      const localOnlyOid = (
        await runCmd("git", ["rev-parse", "refs/heads/origin/local-only"], { cwd: primary })
      ).stdout.trim();
      assert.notEqual(localOnlyOid, flatOid);
      await runCmd("git", ["update-ref", "refs/remotes/origin/local-only", flatOid], {
        cwd: primary,
      });

      // Stale remote-tracking ref for an unconfigured remote must NOT resolve via shorthand
      await runCmd("git", ["update-ref", "refs/remotes/upstream/97-retained-research", flatOid], {
        cwd: primary,
      });

      const cases: Array<[string, string[], number, string]> = [
        [
          "remote shorthand origin/<branch>",
          ["--expected-retained-branch", `origin/97-retained-research:${flatOid}`],
          0,
          flatOid,
        ],
        [
          "remote shorthand with slash branch",
          ["--expected-retained-branch", `origin/research/slash-topic:${slashOid}`],
          0,
          slashOid,
        ],
        [
          "full refs/remotes/origin/<branch>",
          ["--expected-retained-branch", `refs/remotes/origin/97-retained-research:${flatOid}`],
          0,
          flatOid,
        ],
        [
          "local branch named origin/<name> keeps refs/heads precedence",
          ["--expected-retained-branch", `origin/local-only:${localOnlyOid}`],
          0,
          localOnlyOid,
        ],
        [
          "remote shorthand wrong OID fails",
          ["--expected-retained-branch", `origin/97-retained-research:${"0".repeat(40)}`],
          1,
          "does not match",
        ],
        [
          "bare deleted local branch stays MISSING (does not silently match origin)",
          ["--expected-retained-branch", `97-retained-research:${flatOid}`],
          1,
          "not found",
        ],
        [
          "unconfigured remote prefix stays MISSING",
          ["--expected-retained-branch", `upstream/97-retained-research:${flatOid}`],
          1,
          "not found",
        ],
      ];

      for (const [label, flags, expectedCode, expectedTerm] of cases) {
        const res = await runCli(primary, ["--primary-path", primary, ...flags]);
        assert.equal(res.code, expectedCode, `${label}: ${res.stdout}${res.stderr}`);
        assert.ok(
          res.stdout.toLowerCase().includes(expectedTerm.toLowerCase()),
          `${label}: expected '${expectedTerm}' in ${res.stdout}`,
        );
      }

      const help = await runCli(primary, ["--help"]);
      assert.equal(help.code, 0);
      assert.match(help.stdout, /<remote>\/<branch>:<oid>/);
      assert.match(help.stdout, /refs\/remotes\//);
    });
  });

  test("report fields", async () => {
    await withTmpDir(async (tmp) => {
      const primary = await initRepo(join(tmp, "primary"), "main");
      const delivery = join(tmp, "delivery_worktree");
      await runCmd("git", ["branch", "retained-source"], { cwd: primary });
      const retOid = (
        await runCmd("git", ["rev-parse", "refs/heads/retained-source"], { cwd: primary })
      ).stdout.trim();
      const headOid = (await runCmd("git", ["rev-parse", "HEAD"], { cwd: primary })).stdout.trim();
      await runCmd("git", ["worktree", "add", "-b", "delivery", delivery], { cwd: primary });

      const resPass = await runCli(delivery, [
        "--primary-path",
        primary,
        "--expected-ref",
        "main",
        "--expected-head",
        headOid,
        "--expected-clean",
        "--expected-worktree",
        delivery,
        "--expected-worktree-count",
        "2",
        "--expected-retained-branch",
        `retained-source:${retOid}`,
      ]);
      assert.equal(resPass.code, 0, resPass.stdout + resPass.stderr);
      const data = JSON.parse(resPass.stdout) as InspectionJson;
      assert.equal(data.passed, true);
      assert.equal(data.target.ref, "main");
      assert.equal(data.target.head, headOid);
      assert.deepEqual(data.target.status.staged, []);
      assert.equal(data.caller.ref, "delivery");
      assert.equal(data.worktrees.length, 2);
      assert.equal(data.retained_branches.length, 1);
      assert.deepEqual(data.mismatches, []);

      writeFileSync(join(primary, "dirty.txt"), "dirty\n", "utf8");
      const resFail = await runCli(delivery, [
        "--primary-path",
        primary,
        "--expected-clean",
      ]);
      assert.notEqual(resFail.code, 0);
      const dataFail = JSON.parse(resFail.stdout) as InspectionJson;
      assert.equal(dataFail.passed, false);
      assert.ok(dataFail.mismatches.length > 0);
    });
  });

  test("corrupt index fails inspection", async () => {
    await withTmpDir(async (tmp) => {
      const repo = await initRepo(join(tmp, "primary"));
      writeFileSync(join(repo, ".git", "index"), Buffer.from("corrupt index"));
      const res = await runCli(repo, ["--primary-path", repo, "--expected-clean"]);
      assert.notEqual(res.code, 0);
      const report = JSON.parse(res.stdout) as InspectionJson;
      assert.equal(report.passed, false);
      assert.match(res.stdout.toLowerCase(), /index/);
    });
  });

  test("inspection preserves index", async () => {
    await withTmpDir(async (tmp) => {
      const repo = await initRepo(join(tmp, "primary"));
      const readme = join(repo, "README.md");
      const future = new Date(Date.now() + 10_000);
      utimesSync(readme, future, future);
      const index = join(repo, ".git", "index");
      const beforeBytes = readFileSync(index);
      const beforeMtimeNs = statSync(index, { bigint: true }).mtimeNs;

      const res = await runCli(repo, ["--primary-path", repo, "--expected-clean"]);

      const afterBytes = readFileSync(index);
      const afterMtimeNs = statSync(index, { bigint: true }).mtimeNs;
      assert.equal(res.code, 0, res.stdout + res.stderr);
      assert.deepEqual(afterBytes, beforeBytes);
      assert.equal(afterMtimeNs, beforeMtimeNs);
    });
  });

  test("paths are reported without git quoting", async () => {
    await withTmpDir(async (tmp) => {
      const repo = await initRepo(join(tmp, "primary"));
      const linked = join(tmp, "linked checkout");
      await runCmd("git", ["worktree", "add", "-b", "linked", linked], { cwd: repo });
      const relFile = "new directory/file\nwith trailing space ";
      mkdirSync(join(repo, "new directory"));
      writeFileSync(join(repo, relFile), "untracked\n", "utf8");

      const res = await runCli(repo, [
        "--primary-path",
        repo,
        "--expected-worktree",
        linked,
      ]);
      assert.equal(res.code, 0, res.stdout + res.stderr);
      const report = JSON.parse(res.stdout) as InspectionJson;
      assert.deepEqual(report.target.status.untracked, [relFile]);
      assert.ok(report.worktrees.map((w) => w.path).includes(linked));

      // Verify C-style Git octal UTF-8 escape decoding helper directly as well
      assert.equal(unquoteGitPath('"dir/caf\\303\\251\\n\\"x\\\\y"'), 'dir/café\n"x\\y');
    });
  });

  test("unquoteGitPath preserves non-BMP Unicode alongside Git escapes", () => {
    assert.equal(
      unquoteGitPath('"🚀/caf\\303\\251\\n\\"x\\\\y/🎉"'),
      '🚀/café\n"x\\y/🎉',
    );
  });

  test("worktree path cannot be truncated into a metadata flag", async () => {
    await withTmpDir(async (tmp) => {
      const primary = await initRepo(join(tmp, "primary"));
      const linked = join(tmp, "linked\nlocked reason");
      await runCmd("git", ["worktree", "add", "-b", "linked", linked], { cwd: primary });
      const result = await runCli(primary, ["--primary-path", primary]);
      const report = JSON.parse(result.stdout) as InspectionJson;
      if (result.code === 0) {
        assert.ok(report.worktrees.map((w) => w.path).includes(linked));
      } else {
        assert.equal(report.passed, false);
        assert.ok(report.mismatches.length > 0);
      }
    });
  });

  test("worktree enumeration failure is not an empty success", async () => {
    await withTmpDir(async (tmp) => {
      const repo = await initRepo(join(tmp, "primary"));
      const realGit = await findRealGit();

      const wrapperDir = join(tmp, "bin");
      mkdirSync(wrapperDir);
      const wrapper = join(wrapperDir, "git");
      writeFileSync(
        wrapper,
        `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args.includes("worktree")) {
  process.stderr.write("fixture: worktree inspection failed\\n");
  process.exit(23);
}
const res = spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`,
        "utf8",
      );
      chmodSync(wrapper, 0o755);

      const res = await runCli(
        repo,
        ["--primary-path", repo, "--expected-worktree-count", "0"],
        { ...process.env, PATH: `${wrapperDir}${delimiter}${process.env.PATH ?? ""}` },
      );
      assert.notEqual(res.code, 0);
      const report = JSON.parse(res.stdout) as InspectionJson;
      assert.equal(report.passed, false);
      assert.match(res.stdout, /worktree inspection failed/);
    });
  });
});
