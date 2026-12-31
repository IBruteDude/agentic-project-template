/**
 * Unit and fixture tests for scripts/cleanup-local-repo.mts.
 * Tests run against disposable Git fixtures and invoke the maintained CLI helper.
 * All mutations and Git operations are confined to temporary directories.
 * Git/gh boundary wrappers (executables PATH-prepended) make the real helper
 * fail or get interrupted at its actual seam; there are no test hooks.
 */

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { shellQuote } from "./cleanup-local-repo.mts";

const execFileAsync = promisify(execFile);
const HELPER = join(dirname(fileURLToPath(import.meta.url)), "cleanup-local-repo.mts");
const REAL_GIT = execFileSync("which", ["git"], { encoding: "utf8" }).trim() || "git";

type PostconditionReport = {
  passed: boolean;
  remaining_branches: Record<string, string>;
  remaining_worktrees: string[];
  mismatches: string[];
};

type ApplyReport = {
  passed: boolean;
  status: string;
  errors: string[];
  plan_digest: unknown;
  archive: Record<string, unknown>;
  worktrees: { removed_this_invocation: string[]; already_absent: string[] };
  branches: { removed_this_invocation: string[]; already_absent: string[] };
  postcondition?: PostconditionReport;
};

type PlanBranch = {
  name: string;
  ref: string;
  oid: string;
  action: string;
  reason: string;
  pr_proof: Record<string, unknown> | null;
};

type PlanWorktree = {
  path: string;
  head: string;
  ref: string | null;
  branch: string | null;
  action: string;
  reason: string;
};

type PlanDocument = {
  version: number;
  repository: string;
  integration_target: { ref: string; oid: string };
  archive: { path: string | null; exclusions: string[]; branches: string[] };
  branches: PlanBranch[];
  worktrees: PlanWorktree[];
  recovery_commands: string[];
  expected_surviving_branches: Record<string, string>;
  expected_surviving_worktrees: string[];
  plan_digest: string;
};

type CmdResult = {
  code: number;
  stdout: string;
  stderr: string;
  signal: NodeJS.Signals | null;
};

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (typeof value === "object" && value !== null) {
    const out = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function computePlanDigest(plan: Record<string, unknown>): string {
  const copy = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(plan)) {
    if (k !== "plan_digest") copy[k] = v;
  }
  const serialized = JSON.stringify(sortKeysDeep(copy), null, 2);
  return `sha256:${createHash("sha256").update(serialized, "utf8").digest("hex")}`;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

async function runCmd(
  cmd: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; check?: boolean },
): Promise<CmdResult> {
  const check = options.check ?? true;
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: options.cwd,
      env: options.env,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr, signal: null };
  } catch (err) {
    const execErr = err as {
      code?: number | string;
      signal?: NodeJS.Signals | null;
      stdout?: string;
      stderr?: string;
    };
    const code = typeof execErr.code === "number" ? execErr.code : 1;
    const signal = execErr.signal ?? null;
    const stdout = execErr.stdout ?? "";
    const stderr = execErr.stderr ?? "";
    if (check) {
      throw new Error(
        `Command failed (exit ${code}, signal ${String(signal)}): ${cmd} ${args.join(" ")}\n${stderr.trim()}`,
      );
    }
    return { code, stdout, stderr, signal };
  }
}

async function runGit(
  args: string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
  check = true,
): Promise<CmdResult> {
  return runCmd(REAL_GIT, ["--no-optional-locks", ...args], { cwd, env, check });
}

async function gitCommit(cwd: string, filename: string, content: string, message: string): Promise<string> {
  writeFileSync(join(cwd, filename), content, "utf8");
  await runGit(["add", filename], cwd);
  await runGit(["commit", "-m", message], cwd);
  const { stdout } = await runGit(["rev-parse", "HEAD"], cwd);
  return stdout.trim();
}

class RepoFixture {
  readonly tmpDir: string;
  readonly repoDir: string;
  mainOid = "";

  constructor(tmpDir: string) {
    this.tmpDir = tmpDir;
    this.repoDir = join(tmpDir, "repo");
  }

  async init(): Promise<void> {
    mkdirSync(this.repoDir);
    await runGit(["init", "-b", "main"], this.repoDir);
    await runGit(["config", "user.name", "Test Committer"], this.repoDir);
    await runGit(["config", "user.email", "test@example.com"], this.repoDir);
    this.mainOid = await gitCommit(this.repoDir, "init.txt", "initial commit", "Initial commit");
  }

  async mergedBranch(name: string, filename = "t.txt", content = "t"): Promise<string> {
    await runGit(["checkout", "-b", name], this.repoDir);
    const oid = await gitCommit(this.repoDir, filename, content, `commit ${name}`);
    await runGit(["checkout", "main"], this.repoDir);
    await runGit(["merge", name], this.repoDir);
    return oid;
  }

  async makeWorktree(pathName: string, preArgs: string[] = [], ref?: string): Promise<string> {
    const wtPath = join(this.tmpDir, pathName);
    const args = ["worktree", "add", ...preArgs, wtPath];
    if (ref) args.push(ref);
    await runGit(args, this.repoDir);
    return wtPath;
  }

  async runHelper(
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
  ): Promise<{ code: number; json: Record<string, unknown>; stderr: string }> {
    const res = await runCmd(process.execPath, [HELPER, ...args], {
      cwd: options.cwd ?? this.repoDir,
      env: options.env,
      check: false,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.stdout);
    } catch (err) {
      assert.fail(
        `Helper stdout was not valid JSON (exit ${res.code}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}\nError: ${String(err)}`,
      );
    }
    assert.ok(
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
      `Helper stdout was not a JSON object (exit ${res.code}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
    return { code: res.code, json: parsed as Record<string, unknown>, stderr: res.stderr };
  }

  async runPlan(
    flags: string[] = [],
    options: { out?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {},
  ): Promise<{ code: number; plan: PlanDocument; stderr: string }> {
    const args = ["plan", "--target-dir", this.repoDir, ...flags];
    if (options.out) args.push("--out", options.out);
    const { code, json, stderr } = await this.runHelper(args, options);
    return { code, plan: json as unknown as PlanDocument, stderr };
  }

  async runApply(
    planFile: string,
    digest: string,
    options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
  ): Promise<{ code: number; report: ApplyReport; stderr: string }> {
    const args = ["apply", "--plan", planFile, "--approved-digest", digest];
    const { code, json, stderr } = await this.runHelper(args, options);
    return { code, report: json as unknown as ApplyReport, stderr };
  }

  async runApplyRaw(planFile: string, digest: string, env: NodeJS.ProcessEnv): Promise<CmdResult> {
    return runCmd(
      process.execPath,
      [HELPER, "apply", "--plan", planFile, "--approved-digest", digest],
      { cwd: this.repoDir, env, check: false },
    );
  }

  makeBoundaryEntry(name: string, body: string, directoryName: string): NodeJS.ProcessEnv {
    const dir = join(this.tmpDir, directoryName);
    mkdirSync(dir);
    const wrapper = join(dir, name);
    writeFileSync(
      wrapper,
      `#!${process.execPath}
const { spawnSync, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const args = process.argv.slice(2);
const real = ${JSON.stringify(REAL_GIT)};
${body}
`,
      "utf8",
    );
    chmodSync(wrapper, 0o755);
    return { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` };
  }

  makeGitWrapper(body: string, directoryName = "git-boundary"): NodeJS.ProcessEnv {
    return this.makeBoundaryEntry("git", body, directoryName);
  }

  async planAndDigest(): Promise<{ planFile: string; digest: string }> {
    const planFile = join(this.tmpDir, "plan.json");
    const { code, plan } = await this.runPlan([], { out: planFile });
    assert.equal(code, 0);
    return { planFile, digest: plan.plan_digest };
  }
}

async function withRepo(fn: (fx: RepoFixture) => Promise<void>): Promise<void> {
  const tmpDir = mkdtempSync(join(tmpdir(), "cleanup-repo-"));
  const fx = new RepoFixture(tmpDir);
  try {
    await fx.init();
    await fn(fx);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function withArchiveFixture(
  fn: (
    fx: RepoFixture,
    archivePlan: (name: string) => Promise<{ planFile: string; archivePath: string; digest: string }>,
    assertUnintegratedPreserved: () => Promise<void>,
  ) => Promise<void>,
): Promise<void> {
  await withRepo(async (fx) => {
    await runGit(["checkout", "-b", "unintegrated-topic"], fx.repoDir);
    await gitCommit(fx.repoDir, "u.txt", "u", "commit u");
    await runGit(["checkout", "main"], fx.repoDir);

    const archivePlan = async (name: string) => {
      const archivePath = join(fx.tmpDir, name);
      const planFile = join(fx.tmpDir, "plan.json");
      const { code, plan } = await fx.runPlan(
        ["--archive-branch", "unintegrated-topic", "--archive-path", archivePath],
        { out: planFile },
      );
      assert.equal(code, 0);
      return { planFile, archivePath, digest: plan.plan_digest };
    };

    const assertUnintegratedPreserved = async () => {
      const { stdout } = await runGit(["branch", "--format=%(refname)"], fx.repoDir);
      assert.ok(stdout.includes("refs/heads/unintegrated-topic"));
    };

    await fn(fx, archivePlan, assertUnintegratedPreserved);
  });
}

describe("cleanup-local-repo.mts", { concurrency: true }, () => {
  test("canonical nested ref with another kept branch", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "topic"], fx.repoDir);
      await runGit(["branch", "refs/heads/topic"], fx.repoDir);

      const planFile = join(fx.tmpDir, "plan.json");
      const { code, plan } = await fx.runPlan(["--keep-branch", "topic"], { out: planFile });
      assert.equal(code, 0);
      const bMap = new Map(plan.branches.map((b) => [b.name, b]));
      assert.equal(bMap.get("topic")?.ref, "refs/heads/topic");
      assert.equal(bMap.get("topic")?.action, "keep");
      assert.equal(bMap.get("refs/heads/topic")?.ref, "refs/heads/refs/heads/topic");
      assert.equal(bMap.get("refs/heads/topic")?.action, "delete integrated");

      const apply = await fx.runApply(planFile, plan.plan_digest);
      assert.equal(apply.code, 0, `Errors: ${JSON.stringify(apply.report.errors)}`);
      assert.equal(apply.report.passed, true);
      assert.ok(apply.report.branches.removed_this_invocation.includes("refs/heads/refs/heads/topic"));

      const { stdout: refsAfter } = await runGit(
        ["for-each-ref", "refs/heads/", "--format=%(refname)"],
        fx.repoDir,
      );
      assert.ok(refsAfter.includes("refs/heads/topic"));
      assert.ok(refsAfter.includes("refs/heads/main"));
      assert.ok(!refsAfter.includes("refs/heads/refs/heads/topic"));
    });
  });

  test("incomplete archive dependency rejected before mutations", async () => {
    await withRepo(async (fx) => {
      await runGit(["checkout", "-b", "unintegrated"], fx.repoDir);
      const uOid = await gitCommit(fx.repoDir, "u.txt", "unintegrated", "commit u");
      await runGit(["checkout", "main"], fx.repoDir);

      const archive = join(fx.tmpDir, "archive.bundle");
      const planFile = join(fx.tmpDir, "plan.json");
      const { code, plan } = await fx.runPlan(
        ["--archive-branch", "unintegrated", "--archive-path", archive],
        { out: planFile },
      );
      assert.equal(code, 0);

      // Sanity check shellQuote helper on archive recovery command
      assert.equal(shellQuote("simple/path-1.bundle"), "simple/path-1.bundle");
      assert.equal(shellQuote("dir with 'quote'"), `'dir with '"'"'quote'"'"''`);

      plan.archive.branches = [];
      plan.plan_digest = computePlanDigest(plan as unknown as Record<string, unknown>);
      writeFileSync(planFile, JSON.stringify(plan, null, 2), "utf8");

      const apply = await fx.runApply(planFile, plan.plan_digest);
      assert.notEqual(apply.code, 0);
      assert.equal(apply.report.passed, false);
      assert.equal(apply.report.status, "preflight_failed");
      assert.ok(apply.report.errors.some((e) => e.toLowerCase().includes("archive branches")));
      assert.equal(existsSync(archive), false);

      const { stdout: refs } = await runGit(
        ["for-each-ref", "refs/heads/", "--format=%(refname) %(objectname)"],
        fx.repoDir,
      );
      assert.ok(refs.includes(`refs/heads/unintegrated ${uOid}`));
    });
  });

  test("fresh state verification aborts on mutated worktree head", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "topic-a"], fx.repoDir);
      await runGit(["branch", "topic-b"], fx.repoDir);
      const firstWt = await fx.makeWorktree("a-wt", [], "topic-a");
      const secondWt = await fx.makeWorktree("b-wt", [], "topic-b");

      const { planFile, digest } = await fx.planAndDigest();
      const stateFile = join(fx.tmpDir, "new_head.txt");
      const env = fx.makeGitWrapper(`
if (args.includes("worktree") && args.includes("remove") && args.includes(${JSON.stringify(firstWt)})) {
  const done = spawnSync(real, args, { stdio: "inherit" });
  spawnSync(real, ["-C", ${JSON.stringify(secondWt)}, "checkout", "--detach"], { stdio: "ignore" });
  spawnSync(real, ["-C", ${JSON.stringify(secondWt)}, "commit", "--allow-empty", "-m", "unapproved head"], { stdio: "ignore" });
  const head = execFileSync(real, ["-C", ${JSON.stringify(secondWt)}, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  fs.writeFileSync(${JSON.stringify(stateFile)}, head, "utf8");
  process.exit(done.status ?? 1);
}
const res = spawnSync(real, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`);

      const apply = await fx.runApply(planFile, digest, { env });
      assert.notEqual(apply.code, 0);
      assert.equal(apply.report.passed, false);
      assert.equal(apply.report.status, "execution_failed");
      assert.equal(existsSync(firstWt), false);
      assert.equal(existsSync(secondWt), true);
      const unapprovedHead = readFileSync(stateFile, "utf8").trim();
      const { stdout: curHead } = await runGit(["rev-parse", "HEAD"], secondWt);
      assert.equal(curHead.trim(), unapprovedHead);
      assert.deepEqual(apply.report.worktrees.removed_this_invocation, [firstWt]);
      assert.deepEqual(apply.report.branches.removed_this_invocation, []);
    });
  });

  test("real bundle creation failure blocks apply", async () => {
    await withArchiveFixture(async (fx, archivePlan, assertUnintegratedPreserved) => {
      const { planFile, archivePath, digest } = await archivePlan("archive.bundle");
      const env = fx.makeGitWrapper(`
if (args.includes("bundle") && args.includes("create")) {
  process.stderr.write("fatal: simulated bundle create failure\\n");
  process.exit(128);
}
const res = spawnSync(real, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`);
      const apply = await fx.runApply(planFile, digest, { env });
      assert.notEqual(apply.code, 0);
      assert.equal(apply.report.passed, false);
      assert.equal(apply.report.status, "archive_failed");
      assert.equal(existsSync(archivePath), false);
      await assertUnintegratedPreserved();
    });
  });

  test("real isolated restore failure blocks apply", async () => {
    await withArchiveFixture(async (fx, archivePlan, assertUnintegratedPreserved) => {
      const { planFile, archivePath, digest } = await archivePlan("archive.bundle");
      const env = fx.makeGitWrapper(`
if (args.includes("fetch") && args.some((a) => a.includes("bare.git") || a.includes("refs/heads/*:refs/heads/*"))) {
  process.stderr.write("fatal: simulated isolated restore failure\\n");
  process.exit(128);
}
const res = spawnSync(real, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`);
      const apply = await fx.runApply(planFile, digest, { env });
      assert.notEqual(apply.code, 0);
      assert.equal(apply.report.passed, false);
      assert.equal(apply.report.status, "archive_failed");
      assert.equal(existsSync(archivePath), false);
      await assertUnintegratedPreserved();
    });
  });

  test("real interruption after archive finalization and retry", async () => {
    await withArchiveFixture(async (fx, archivePlan) => {
      const { planFile, archivePath, digest } = await archivePlan("archive.bundle");
      const marker = join(fx.tmpDir, "interrupted.txt");
      const env = fx.makeGitWrapper(`
if (fs.existsSync(${JSON.stringify(archivePath)}) && args.includes("update-ref") && !fs.existsSync(${JSON.stringify(marker)})) {
  fs.writeFileSync(${JSON.stringify(marker)}, "1", "utf8");
  process.stderr.write("Interrupted by signal\\n");
  process.kill(process.ppid, "SIGTERM");
  process.exit(130);
}
const res = spawnSync(real, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`);

      const proc = await fx.runApplyRaw(planFile, digest, env);
      assert.ok(proc.code !== 0 || proc.signal !== null);
      assert.equal(isFile(archivePath), true);
      const archiveBytes = readFileSync(archivePath);

      const retried = await fx.runApply(planFile, digest);
      assert.equal(retried.code, 0, `Errors: ${JSON.stringify(retried.report.errors)}`);
      assert.equal(retried.report.passed, true);
      assert.equal(retried.report.archive.status, "reused_finalized");
      assert.deepEqual(readFileSync(archivePath), archiveBytes);
      assert.ok(
        retried.report.branches.removed_this_invocation.includes("refs/heads/unintegrated-topic"),
      );

      for (const corruptRecovery of [Buffer.from("not a bundle"), null]) {
        if (corruptRecovery === null) {
          unlinkSync(archivePath);
        } else {
          writeFileSync(archivePath, corruptRecovery);
        }
        const failed = await fx.runApply(planFile, digest);
        assert.notEqual(failed.code, 0);
        assert.equal(failed.report.passed, false);
        assert.deepEqual(failed.report.branches.removed_this_invocation, []);
      }

      writeFileSync(archivePath, archiveBytes);
      const repeated = await fx.runApply(planFile, digest);
      assert.equal(repeated.code, 0);
      assert.equal(repeated.report.passed, true);
      assert.deepEqual(repeated.report.branches.removed_this_invocation, []);
      assert.deepEqual(readFileSync(archivePath), archiveBytes);
    });
  });

  test("real interruption after partial branch deletion and retry", async () => {
    await withArchiveFixture(async (fx) => {
      await fx.mergedBranch("del-1", "d1.txt", "d1");
      await fx.mergedBranch("del-2", "d2.txt", "d2");
      const { planFile, digest } = await fx.planAndDigest();
      const marker = join(fx.tmpDir, "del1_done.txt");
      const env = fx.makeGitWrapper(`
if (args.includes("update-ref") && args.includes("refs/heads/del-1")) {
  const done = spawnSync(real, args, { stdio: "inherit" });
  fs.writeFileSync(${JSON.stringify(marker)}, "1", "utf8");
  process.stderr.write("Simulated kill after first deletion\\n");
  process.exit(done.status ?? 1);
}
if (args.includes("update-ref") && fs.existsSync(${JSON.stringify(marker)})) {
  process.kill(process.ppid, "SIGKILL");
  process.exit(137);
}
const res = spawnSync(real, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`);

      const proc = await fx.runApplyRaw(planFile, digest, env);
      assert.ok(proc.code !== 0 || proc.signal !== null);
      assert.equal(isFile(marker), true);

      const retried = await fx.runApply(planFile, digest);
      assert.equal(retried.code, 0, `Errors: ${JSON.stringify(retried.report.errors)}`);
      assert.equal(retried.report.passed, true);
      assert.ok(retried.report.branches.already_absent.includes("refs/heads/del-1"));
      assert.ok(retried.report.branches.removed_this_invocation.includes("refs/heads/del-2"));
    });
  });

  test("pr evidence target repo and fork support", async () => {
    await withRepo(async (fx) => {
      await runGit(
        ["config", "remote.origin.url", "https://github.com/chromosphere-org/chromosphere.git"],
        fx.repoDir,
      );

      await runGit(["checkout", "-b", "pr-target-match"], fx.repoDir);
      const headTarget = await gitCommit(fx.repoDir, "t.txt", "t", "commit t");
      await runGit(["checkout", "main"], fx.repoDir);
      const mergeTarget = await gitCommit(fx.repoDir, "mt.txt", "mt", "merge target");

      await runGit(["checkout", "-b", "pr-from-fork"], fx.repoDir);
      const headFork = await gitCommit(fx.repoDir, "f.txt", "f", "commit f");
      await runGit(["checkout", "main"], fx.repoDir);
      const mergeFork = await gitCommit(fx.repoDir, "mf.txt", "mf", "merge fork");

      await runGit(["checkout", "-b", "pr-substring-repo"], fx.repoDir);
      const headSub = await gitCommit(fx.repoDir, "s.txt", "s", "commit s");
      await runGit(["checkout", "main"], fx.repoDir);

      const mockData: Record<string, Record<string, unknown>> = {
        "201": {
          number: 201,
          url: "https://github.com/chromosphere-org/chromosphere/pull/201",
          state: "MERGED",
          headRefOid: headTarget,
          mergeCommit: { oid: mergeTarget },
          baseRepository: { nameWithOwner: "chromosphere-org/chromosphere" },
          headRepository: { nameWithOwner: "chromosphere-org/chromosphere" },
        },
        "202": {
          number: 202,
          url: "https://github.com/chromosphere-org/chromosphere/pull/202",
          state: "MERGED",
          headRefOid: headFork,
          mergeCommit: { oid: mergeFork },
          baseRepository: { nameWithOwner: "chromosphere-org/chromosphere" },
          headRepository: { nameWithOwner: "fork-user/chromosphere" },
        },
        "203": {
          number: 203,
          url: "https://github.com/chromosphere-org/chromosphere-other/pull/203",
          state: "MERGED",
          headRefOid: headSub,
          mergeCommit: { oid: mergeTarget },
          baseRepository: { nameWithOwner: "chromosphere-org/chromosphere-other" },
          headRepository: { nameWithOwner: "chromosphere-org/chromosphere-other" },
        },
      };

      const extras: Array<[number, string]> = [
        [204, "pr-open"],
        [205, "pr-wrong-head"],
        [206, "pr-unreachable"],
        [207, "pr-unavailable"],
        [208, "pr-malformed-branch"],
        [209, "pr-malformed-repository"],
      ];
      for (const [number, branch] of extras) {
        await runGit(["branch", branch, headFork], fx.repoDir);
        if (number !== 207) {
          mockData[String(number)] = {
            number,
            url: `https://github.com/chromosphere-org/chromosphere/pull/${number}`,
            state: number === 204 ? "OPEN" : "MERGED",
            headRefOid: number === 205 ? headTarget : headFork,
            mergeCommit: { oid: number === 206 ? headFork : mergeFork },
          };
        }
      }
      for (const value of Object.values({ ...mockData })) {
        if (typeof value.url === "string") {
          mockData[value.url] = value;
        }
      }

      const mockDbFile = join(fx.tmpDir, "mock_gh_prs.json");
      writeFileSync(mockDbFile, JSON.stringify(mockData), "utf8");
      const env = fx.makeBoundaryEntry(
        "gh",
        `
if (args.includes("pr") && args.includes("view")) {
  const db = JSON.parse(fs.readFileSync(${JSON.stringify(mockDbFile)}, "utf8"));
  const fields = args[args.indexOf("--json") + 1].split(",");
  const allowed = new Set(["number", "url", "state", "headRefOid", "mergeCommit"]);
  if (fields.some((f) => !allowed.has(f))) {
    process.stderr.write("Unknown JSON field\\n");
    process.exit(1);
  }
  const target = args.slice(2).find((a) => !a.startsWith("-"));
  if (target && Object.hasOwn(db, target)) {
    const out = {};
    for (const field of fields) out[field] = db[target][field] ?? null;
    process.stdout.write(JSON.stringify(out) + "\\n");
    process.exit(0);
  }
  process.stderr.write("target " + String(target) + " not found\\n");
  process.exit(1);
}
const res = spawnSync(real, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`,
        "gh-boundary",
      );

      const prEvidenceFile = join(fx.tmpDir, "pr_evidence.json");
      writeFileSync(
        prEvidenceFile,
        JSON.stringify([
          { branch: "pr-target-match", number: 201, repository: "chromosphere-org/chromosphere" },
          {
            branch: "pr-from-fork",
            number: 202,
            repository: "chromosphere-org/chromosphere",
            state: "merged",
          },
          { branch: "pr-substring-repo", number: 203, repository: "chromosphere-org/chromosphere" },
          { branch: "pr-open", number: 204, repository: "chromosphere-org/chromosphere" },
          { branch: "pr-wrong-head", number: 205, repository: "chromosphere-org/chromosphere" },
          { branch: "pr-unreachable", number: 206, repository: "chromosphere-org/chromosphere" },
          { branch: "pr-unavailable", number: 207, repository: "chromosphere-org/chromosphere" },
          {
            branch: ["pr-malformed-branch"],
            number: 208,
            repository: "chromosphere-org/chromosphere",
          },
          {
            branch: "pr-malformed-repository",
            number: 209,
            repository: ["chromosphere-org/chromosphere"],
          },
        ]),
        "utf8",
      );

      const planFile = join(fx.tmpDir, "plan.json");
      const planned = await fx.runPlan(["--pr-evidence", prEvidenceFile], { out: planFile, env });
      assert.equal(planned.code, 0);
      const bMap = new Map(planned.plan.branches.map((b) => [b.name, b]));
      assert.equal(bMap.get("pr-target-match")?.action, "delete integrated");
      assert.equal(bMap.get("pr-from-fork")?.action, "delete integrated");
      assert.equal(bMap.get("pr-substring-repo")?.action, "keep");
      for (const branch of [
        "pr-open",
        "pr-wrong-head",
        "pr-unreachable",
        "pr-unavailable",
        "pr-malformed-branch",
        "pr-malformed-repository",
      ]) {
        assert.equal(bMap.get(branch)?.action, "keep", branch);
      }

      const applied = await fx.runApply(planFile, planned.plan.plan_digest, { env });
      assert.equal(applied.code, 0, `Errors: ${JSON.stringify(applied.report.errors)}`);
      assert.equal(applied.report.passed, true);
    });
  });

  test("preflight blocks unexpected new branch", async () => {
    await withRepo(async (fx) => {
      const { planFile, digest } = await fx.planAndDigest();
      await runGit(["branch", "unexpected-new-branch"], fx.repoDir);
      const { code, report } = await fx.runApply(planFile, digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(report.status, "preflight_failed");
      assert.ok(report.errors.some((e) => e.toLowerCase().includes("unexpected new branch")));
    });
  });

  test("preflight blocks unexpected new worktree", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "other-topic"], fx.repoDir);
      const { planFile, digest } = await fx.planAndDigest();
      await fx.makeWorktree("new-wt", [], "other-topic");
      const { code, report } = await fx.runApply(planFile, digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(report.status, "preflight_failed");
      assert.ok(report.errors.some((e) => e.toLowerCase().includes("unexpected new worktree")));
    });
  });

  test("preflight blocks locked worktree both kept and slated", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "kept-topic"], fx.repoDir);
      await runGit(["branch", "del-topic"], fx.repoDir);
      const keptWt = await fx.makeWorktree("kept-wt", [], "kept-topic");
      const delWt = await fx.makeWorktree("del-wt", [], "del-topic");
      const planFile = join(fx.tmpDir, "plan.json");
      const planned = await fx.runPlan(["--keep-branch", "kept-topic"], { out: planFile });
      assert.equal(planned.code, 0);
      const digest = planned.plan.plan_digest;

      await runGit(["worktree", "lock", keptWt, "--reason", "audit lock"], fx.repoDir);
      let res = await fx.runApply(planFile, digest);
      assert.notEqual(res.code, 0);
      assert.ok(res.report.errors.some((e) => e.toLowerCase().includes("locked")));
      await runGit(["worktree", "unlock", keptWt], fx.repoDir);

      await runGit(["worktree", "lock", delWt, "--reason", "deletion lock"], fx.repoDir);
      res = await fx.runApply(planFile, digest);
      assert.notEqual(res.code, 0);
      assert.ok(res.report.errors.some((e) => e.toLowerCase().includes("locked")));
    });
  });

  test("preflight blocks staged and unstaged worktree changes independently", async () => {
    await withRepo(async (fx) => {
      await fx.mergedBranch("topic-dirty");
      const wtDir = await fx.makeWorktree("wt-dirty", [], "topic-dirty");
      let { planFile, digest } = await fx.planAndDigest();

      // Unstaged modification
      writeFileSync(join(wtDir, "t.txt"), "unstaged modification", "utf8");
      let res = await fx.runApply(planFile, digest);
      assert.notEqual(res.code, 0);
      assert.ok(res.report.errors.some((e) => e.toLowerCase().includes("dirty")));
      await runGit(["checkout", "--", "t.txt"], wtDir);

      // Staged modification
      writeFileSync(join(wtDir, "t.txt"), "staged modification", "utf8");
      await runGit(["add", "t.txt"], wtDir);
      res = await fx.runApply(planFile, digest);
      assert.notEqual(res.code, 0);
      assert.ok(res.report.errors.some((e) => e.toLowerCase().includes("dirty")));
      await runGit(["reset", "HEAD", "t.txt"], wtDir);
      await runGit(["checkout", "--", "t.txt"], wtDir);

      // Untracked file
      const untracked = join(wtDir, "untracked.dat");
      writeFileSync(untracked, "untracked data", "utf8");
      res = await fx.runApply(planFile, digest);
      assert.notEqual(res.code, 0);
      assert.ok(res.report.errors.some((e) => e.toLowerCase().includes("untracked")));
      unlinkSync(untracked);

      // Ignored file
      writeFileSync(join(wtDir, ".gitignore"), "ignored/\n", "utf8");
      await runGit(["add", ".gitignore"], wtDir);
      await runGit(["commit", "-m", "add gitignore"], wtDir);
      ({ planFile, digest } = await fx.planAndDigest());
      const ignoredDir = join(wtDir, "ignored");
      mkdirSync(ignoredDir);
      writeFileSync(join(ignoredDir, "ignored.bin"), "ignored file", "utf8");
      res = await fx.runApply(planFile, digest);
      assert.notEqual(res.code, 0);
      assert.ok(res.report.errors.some((e) => e.toLowerCase().includes("ignored")));
    });
  });

  test("preflight blocks failed status with hidden ignored file", async () => {
    await withRepo(async (fx) => {
      await fx.mergedBranch("topic-fail-status");
      const wtDir = await fx.makeWorktree("wt-status-fail", [], "topic-fail-status");
      writeFileSync(join(wtDir, ".gitignore"), "ignored/\n", "utf8");
      await runGit(["add", ".gitignore"], wtDir);
      await runGit(["commit", "-m", "add gitignore"], wtDir);
      const ignoredDir = join(wtDir, "ignored");
      mkdirSync(ignoredDir);
      writeFileSync(join(ignoredDir, "hidden.dat"), "hidden data", "utf8");
      const { planFile, digest } = await fx.planAndDigest();

      const env = fx.makeGitWrapper(`
if (args.includes("status")) {
  process.stderr.write("fatal: simulated status failure\\n");
  process.exit(128);
}
const res = spawnSync(real, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`);

      const { code, report } = await fx.runApply(planFile, digest, { env });
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(existsSync(wtDir), true);
      assert.ok(report.errors.some((e) => e.toLowerCase().includes("status inspection failed")));
    });
  });

  test("apply protects caller active checkout and branch", async () => {
    await withRepo(async (fx) => {
      await fx.mergedBranch("feature-to-delete", "f.txt", "f");
      const { planFile, digest } = await fx.planAndDigest();
      await runGit(["checkout", "feature-to-delete"], fx.repoDir);
      const { code, report } = await fx.runApply(planFile, digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.ok(
        report.errors.some((e) => e.toLowerCase().includes("caller") || e.toLowerCase().includes("active")),
      );
      const { stdout: refs } = await runGit(["branch", "--format=%(refname)"], fx.repoDir);
      assert.ok(refs.includes("refs/heads/feature-to-delete"));
    });
  });

  test("apply blocks caller substitution attempt", async () => {
    await withRepo(async (fx) => {
      await fx.mergedBranch("feature-wt", "w.txt", "w");
      const wtDir = await fx.makeWorktree("wt-slated", [], "feature-wt");
      const { planFile, digest } = await fx.planAndDigest();
      const { code, report } = await fx.runApply(planFile, digest, { cwd: wtDir });
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(existsSync(wtDir), true);
      assert.ok(report.errors.some((e) => e.toLowerCase().includes("caller checkout")));
    });
  });

  test("preflight blocks changed integration target", async () => {
    await withRepo(async (fx) => {
      await fx.mergedBranch("feature-int", "i.txt", "i");
      const { planFile, digest } = await fx.planAndDigest();
      await gitCommit(fx.repoDir, "m_new.txt", "new main", "advance main");
      const { code, report } = await fx.runApply(planFile, digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.ok(
        report.errors.some(
          (e) =>
            e.toLowerCase().includes("integration target") &&
            e.toLowerCase().includes("head has changed"),
        ),
      );
    });
  });

  test("preflight blocks missing retained branch", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "retained-topic"], fx.repoDir);
      const planFile = join(fx.tmpDir, "plan.json");
      const planned = await fx.runPlan(["--keep-branch", "retained-topic"], { out: planFile });
      assert.equal(planned.code, 0);
      await runGit(["branch", "-D", "retained-topic"], fx.repoDir);
      const { code, report } = await fx.runApply(planFile, planned.plan.plan_digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.ok(report.errors.some((e) => e.toLowerCase().includes("missing from repository")));
    });
  });

  test("preflight blocks changed deletion oid", async () => {
    await withRepo(async (fx) => {
      await fx.mergedBranch("topic-advance", "t1.txt", "t1");
      const { planFile, digest } = await fx.planAndDigest();
      await runGit(["checkout", "topic-advance"], fx.repoDir);
      await gitCommit(fx.repoDir, "t2.txt", "t2", "advance topic");
      await runGit(["checkout", "main"], fx.repoDir);
      const { code, report } = await fx.runApply(planFile, digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.ok(report.errors.some((e) => e.toLowerCase().includes("changed head")));
    });
  });

  test("apply requires exact approved digest", async () => {
    await withRepo(async (fx) => {
      const { planFile } = await fx.planAndDigest();
      let res = await fx.runApply(planFile, "");
      assert.notEqual(res.code, 0);
      assert.equal(res.report.passed, false);

      res = await fx.runApply(planFile, `sha256:${"0".repeat(64)}`);
      assert.notEqual(res.code, 0);
      assert.equal(res.report.passed, false);
      assert.ok(res.report.errors.some((e) => e.toLowerCase().includes("digest mismatch")));
    });
  });

  test("edited expected survivors are rejected before mutations", async () => {
    await withRepo(async (fx) => {
      const { planFile } = await fx.planAndDigest();
      const tampered = JSON.parse(readFileSync(planFile, "utf8")) as PlanDocument;
      tampered.expected_surviving_branches["ghost-branch"] = "0".repeat(40);
      tampered.plan_digest = computePlanDigest(tampered as unknown as Record<string, unknown>);
      const tamperedFile = join(fx.tmpDir, "tampered_plan.json");
      writeFileSync(tamperedFile, JSON.stringify(tampered, null, 2), "utf8");
      const { code, report } = await fx.runApply(tamperedFile, tampered.plan_digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(report.status, "preflight_failed");
    });
  });

  test("edited plan cannot delete unarchived detached work", async () => {
    await withRepo(async (fx) => {
      const worktree = await fx.makeWorktree("detached", ["--detach"]);
      const head = await gitCommit(worktree, "unique", "unintegrated", "detached work");
      const path = join(fx.tmpDir, "review-plan.json");
      const planned = await fx.runPlan([], { out: path });
      assert.equal(planned.code, 0, planned.stderr);
      const plan = planned.plan;
      const wtEntry = plan.worktrees.find((w) => w.path === worktree);
      assert.ok(wtEntry);
      wtEntry.action = "delete";
      plan.expected_surviving_worktrees = plan.expected_surviving_worktrees.filter(
        (p) => p !== worktree,
      );
      plan.plan_digest = computePlanDigest(plan as unknown as Record<string, unknown>);
      writeFileSync(path, JSON.stringify(plan), "utf8");

      const { code, report } = await fx.runApply(path, plan.plan_digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(existsSync(worktree), true);
      assert.equal((await runGit(["rev-parse", "HEAD"], worktree)).stdout.trim(), head);
    });
  });

  test("inspection failure preserves partial progress", async () => {
    await withRepo(async (fx) => {
      const first = await fx.makeWorktree("a", ["-b", "a"]);
      const second = await fx.makeWorktree("b", ["-b", "b"]);
      const path = join(fx.tmpDir, "review-plan.json");
      const planned = await fx.runPlan([], { out: path });
      assert.equal(planned.code, 0, planned.stderr);
      const marker = join(fx.tmpDir, "removed");
      const env = fx.makeGitWrapper(`
const marker = ${JSON.stringify(marker)};
if (fs.existsSync(marker) && args.includes("worktree") && args.includes("list")) {
  process.stderr.write("fixture: inspection failed after removal\\n");
  process.exit(128);
}
const result = spawnSync(real, args, { stdio: "inherit" });
if (result.status === 0 && args.includes("worktree") && args.includes("remove")) {
  fs.writeFileSync(marker, "removed", "utf8");
}
process.exit(result.status ?? 1);
`);
      const { code, report } = await fx.runApply(path, planned.plan.plan_digest, { env });
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.deepEqual(report.worktrees.removed_this_invocation, [first]);
      assert.equal(existsSync(first), false);
      assert.equal(existsSync(second), true);
    });
  });

  test("final verification rejects dirty retained checkout", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "integrated"], fx.repoDir);
      const path = join(fx.tmpDir, "review-plan.json");
      const planned = await fx.runPlan([], { out: path });
      assert.equal(planned.code, 0, planned.stderr);
      const payload = join(fx.repoDir, "unexpected");
      const env = fx.makeGitWrapper(`
const result = spawnSync(real, args, { stdio: "inherit" });
if (result.status === 0 && args.includes("update-ref") && args.includes("-d")) {
  fs.writeFileSync(${JSON.stringify(payload)}, "unexpected final state", "utf8");
}
process.exit(result.status ?? 1);
`);
      const { code, report } = await fx.runApply(path, planned.plan.plan_digest, { env });
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(report.status, "postcondition_failed");
      assert.equal(existsSync(payload), true);
      assert.deepEqual(report.branches.removed_this_invocation, ["refs/heads/integrated"]);
    });
  });

  test("malformed plan fails as json without mutation", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "integrated"], fx.repoDir);
      const path = join(fx.tmpDir, "review-plan.json");
      const planned = await fx.runPlan([], { out: path });
      assert.equal(planned.code, 0, planned.stderr);
      const original = planned.plan;
      const wrongArchive = JSON.parse(JSON.stringify(original)) as Record<string, unknown>;
      wrongArchive.archive = "not an archive object";

      for (const payload of [[], wrongArchive] as unknown[]) {
        writeFileSync(path, JSON.stringify(payload), "utf8");
        const approval =
          typeof payload === "object" && payload !== null && !Array.isArray(payload)
            ? computePlanDigest(payload as Record<string, unknown>)
            : original.plan_digest;
        const { code, report } = await fx.runApply(path, approval);
        assert.notEqual(code, 0);
        assert.equal(report.passed, false);
        const { stdout } = await runGit(
          ["for-each-ref", "--format=%(refname)", "refs/heads/"],
          fx.repoDir,
        );
        assert.ok(stdout.includes("refs/heads/integrated"));
      }
    });
  });

  test("missing archive after partial cleanup is not rebuilt", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "integrated"], fx.repoDir);
      await runGit(["checkout", "-b", "unintegrated"], fx.repoDir);
      const head = await gitCommit(fx.repoDir, "unique", "unintegrated", "unique work");
      await runGit(["checkout", "main"], fx.repoDir);
      const archive = join(fx.tmpDir, "recovery.bundle");
      const path = join(fx.tmpDir, "review-plan.json");
      const planned = await fx.runPlan(
        ["--archive-branch", "unintegrated", "--archive-path", archive],
        { out: path },
      );
      assert.equal(planned.code, 0, planned.stderr);

      await runGit(["update-ref", "-d", "refs/heads/integrated", fx.mainOid], fx.repoDir);
      const { code, report } = await fx.runApply(path, planned.plan.plan_digest);
      assert.notEqual(code, 0);
      assert.equal(report.passed, false);
      assert.equal(existsSync(archive), false);
      assert.equal(
        (await runGit(["rev-parse", "refs/heads/unintegrated"], fx.repoDir)).stdout.trim(),
        head,
      );
    });
  });

  test("explicit full ref is authoritative", async () => {
    await withRepo(async (fx) => {
      await runGit(["branch", "topic"], fx.repoDir);
      await runGit(["branch", "refs/heads/topic"], fx.repoDir);
      const path = join(fx.tmpDir, "review-plan.json");
      const planned = await fx.runPlan(["--keep-branch", "refs/heads/topic"], { out: path });
      assert.equal(planned.code, 0, planned.stderr);
      const actions = new Map(planned.plan.branches.map((b) => [b.ref, b.action]));
      assert.equal(actions.get("refs/heads/topic"), "keep");
      assert.equal(actions.get("refs/heads/refs/heads/topic"), "delete integrated");

      const { code, report, stderr } = await fx.runApply(path, planned.plan.plan_digest);
      assert.equal(code, 0, stderr);
      assert.equal(report.passed, true);
      const { stdout: refs } = await runGit(
        ["for-each-ref", "--format=%(refname)", "refs/heads/"],
        fx.repoDir,
      );
      assert.deepEqual(
        new Set(refs.trim().split(/\r?\n/)),
        new Set(["refs/heads/main", "refs/heads/topic"]),
      );
    });
  });

  test("proto key tampering changes digest and proto branch name is preserved", async () => {
    await withRepo(async (fx) => {
      // (a) Tampering a saved plan with an own "__proto__" key changes plan_digest and is rejected
      const planFile = join(fx.tmpDir, "plan.json");
      const planned = await fx.runPlan([], { out: planFile });
      assert.equal(planned.code, 0, planned.stderr);
      const originalDigest = planned.plan.plan_digest;
      const rawJson = readFileSync(planFile, "utf8").trim();
      const tamperedJson = `{"__proto__": {"injected": true}, ${rawJson.slice(1)}`;
      const tamperedFile = join(fx.tmpDir, "tampered-proto.json");
      writeFileSync(tamperedFile, tamperedJson, "utf8");

      const rejected = await fx.runApply(tamperedFile, originalDigest);
      assert.notEqual(rejected.code, 0);
      assert.equal(rejected.report.passed, false);
      assert.equal(rejected.report.status, "preflight_failed");
      assert.ok(rejected.report.errors.some((e) => e.toLowerCase().includes("digest mismatch")));

      // (b) A branch literally named "__proto__" is preserved in expected and remaining branches
      await runGit(["branch", "__proto__"], fx.repoDir);
      const protoPlanFile = join(fx.tmpDir, "proto-branch-plan.json");
      const protoPlanned = await fx.runPlan(["--keep-branch", "__proto__"], { out: protoPlanFile });
      assert.equal(protoPlanned.code, 0, protoPlanned.stderr);
      assert.ok(Object.hasOwn(protoPlanned.plan.expected_surviving_branches, "__proto__"));

      const protoApplied = await fx.runApply(protoPlanFile, protoPlanned.plan.plan_digest);
      assert.equal(protoApplied.code, 0, `Errors: ${JSON.stringify(protoApplied.report.errors)}`);
      assert.equal(protoApplied.report.passed, true);
      assert.ok(protoApplied.report.postcondition);
      assert.ok(
        Object.hasOwn(protoApplied.report.postcondition.remaining_branches, "__proto__"),
      );
      assert.equal(
        protoApplied.report.postcondition.remaining_branches["__proto__"],
        fx.mainOid,
      );
    });
  });

  test("preflight rejects archive path inside slated worktree including dotdot prefix", async () => {
    await withRepo(async (fx) => {
      await runGit(["checkout", "-b", "unintegrated"], fx.repoDir);
      await gitCommit(fx.repoDir, "u.txt", "u", "commit u");
      await runGit(["checkout", "main"], fx.repoDir);
      const slatedWt = await fx.makeWorktree("slated-wt", [], "unintegrated");

      for (const name of ["archive.bundle", "..archive.bundle"]) {
        const archivePath = join(slatedWt, name);
        const planFile = join(fx.tmpDir, `plan-${name.replaceAll(".", "_")}.json`);
        const planned = await fx.runPlan(
          ["--archive-branch", "unintegrated", "--archive-path", archivePath],
          { out: planFile },
        );
        assert.equal(planned.code, 0, planned.stderr);

        const applied = await fx.runApply(planFile, planned.plan.plan_digest);
        assert.notEqual(applied.code, 0, `Expected rejection for ${archivePath}`);
        assert.equal(applied.report.passed, false);
        assert.equal(applied.report.status, "preflight_failed");
        assert.ok(
          applied.report.errors.some((e) => e.toLowerCase().includes("inside a slated worktree")),
          `Expected containment error for ${archivePath}, got: ${JSON.stringify(applied.report.errors)}`,
        );
        assert.equal(existsSync(archivePath), false);
        assert.equal(existsSync(slatedWt), true);
      }
    });
  });
});
