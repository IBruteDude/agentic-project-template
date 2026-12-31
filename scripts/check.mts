#!/usr/bin/env node
/**
 * scripts/check.mts — unified offline local/CI repository check runner.
 *
 * Runs natively on Node 26 LTS (compatible with Node 22+) with zero external
 * runtime dependencies. Fails fast when local node_modules/typescript is absent
 * in a linked worktree instead of falling back to a global tsc.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type CheckInvocation = {
  command: string;
  args: string[];
  cwd?: string;
};

export type SingleCommandStep = CheckInvocation & {
  name: string;
};

export type MultiCommandStep = {
  name: string;
  commands: CheckInvocation[];
};

export type CheckStep = SingleCommandStep | MultiCommandStep;

export type CheckResult = {
  name: string;
  ok: boolean;
  status: number;
  error?: string;
};

export type PreflightFailure = {
  prerequisite: "node-modules";
  message: string;
};

export type PreflightResult = {
  ok: boolean;
  failures: PreflightFailure[];
};

function localTscEntry(rootDir: string): string {
  return join(rootDir, "node_modules", "typescript", "bin", "tsc");
}

export function checkLocalNodeModules(
  rootDir: string,
  fileExists: (path: string) => boolean = existsSync,
): string | null {
  const tscEntry = localTscEntry(rootDir);
  if (!fileExists(tscEntry)) {
    return `Missing local node_modules (${tscEntry} not found). Run: npm ci`;
  }
  return null;
}

export function checkNodeVersionWarning(
  rootDir: string,
  currentVersion: string = process.versions.node,
): string | null {
  const nvmrcPath = join(rootDir, ".nvmrc");
  if (!existsSync(nvmrcPath)) return null;
  const rawPinned = readFileSync(nvmrcPath, "utf8").trim();
  const pinnedMatch = /^v?(\d+)(?:\.\d+)*$/.exec(rawPinned);
  const currentMatch = /^v?(\d+)/.exec(currentVersion.trim());
  if (!pinnedMatch || !currentMatch) return null;
  const pinnedMajor = Number.parseInt(pinnedMatch[1], 10);
  const currentMajor = Number.parseInt(currentMatch[1], 10);
  if (currentMajor === pinnedMajor) return null;
  const displayVersion = currentVersion.trim().replace(/^v/, "");
  return `check WARNING: running Node v${displayVersion} while .nvmrc pins Node ${pinnedMajor}.`;
}

export function runPreflight(
  rootDir: string,
  fileExists: (path: string) => boolean = existsSync,
): PreflightResult {
  const failures: PreflightFailure[] = [];
  const nodeModulesIssue = checkLocalNodeModules(rootDir, fileExists);
  if (nodeModulesIssue) {
    failures.push({ prerequisite: "node-modules", message: nodeModulesIssue });
  }
  return { ok: failures.length === 0, failures };
}

function invocationsFor(step: CheckStep): CheckInvocation[] {
  if ("commands" in step) return step.commands;
  return [
    {
      command: step.command,
      args: step.args,
      ...(step.cwd === undefined ? {} : { cwd: step.cwd }),
    },
  ];
}

export function runChecks(
  steps: readonly CheckStep[],
  options: { cwd?: string; stdio?: "inherit" | "pipe" } = {},
): { ok: boolean; results: CheckResult[] } {
  const stdio = options.stdio ?? "inherit";
  const results: CheckResult[] = [];

  for (const step of steps) {
    if (stdio === "inherit") {
      console.log(`\n==> [${step.name}]`);
    }
    let ok = true;
    let status = 0;
    let error: string | undefined;

    for (const invocation of invocationsFor(step)) {
      const res = spawnSync(invocation.command, invocation.args, {
        cwd: invocation.cwd ?? options.cwd,
        stdio,
      });
      const invocationOk = !res.error && res.status === 0;
      if (res.error) {
        error = res.error.message;
        if (stdio === "inherit") {
          console.error(`  spawn error: ${error}`);
        }
      }
      if (!invocationOk) {
        ok = false;
        status = res.status ?? 1;
        break;
      }
    }

    results.push(error ? { name: step.name, ok, status, error } : { name: step.name, ok, status });
  }

  return { ok: results.every((r) => r.ok), results };
}

export function defaultSteps(rootDir: string): CheckStep[] {
  return [
    { name: "typecheck", command: process.execPath, args: [localTscEntry(rootDir), "--noEmit"] },
    { name: "quality-floor-check", command: process.execPath, args: ["scripts/quality-floor-check.mts"] },
    { name: "domain-docs-check", command: process.execPath, args: ["scripts/domain-docs-check.mts"] },
    {
      name: "node-tests",
      command: process.execPath,
      args: [
        "--test",
        "scripts/check.test.mts",
        "scripts/quality-floor-check.test.mts",
        "scripts/domain-docs-check.test.mts",
        "scripts/inspect-workspace.test.mts",
        "scripts/cleanup-local-repo.test.mts",
        "scripts/skills-upstream-snapshot.test.mts",
        "scripts/gh-retry.test.mts",
        "scripts/publish-tickets.test.mts",
        "scripts/diff-preview.test.mts",
        "scripts/make-clip.test.mts",
        "scripts/review-gates.test.mts",
      ],
    },
    { name: "branch-name-tests", command: "bash", args: ["scripts/test_branch_name.sh"] },
  ];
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
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const nodeWarning = checkNodeVersionWarning(rootDir);
  if (nodeWarning) {
    console.warn(nodeWarning);
  }
  const preflight = runPreflight(rootDir);
  if (!preflight.ok) {
    console.error(`check FAILED: prerequisite preflight failed (${preflight.failures.length}):`);
    for (const failure of preflight.failures) {
      console.error(`  - [${failure.prerequisite}] ${failure.message}`);
    }
    process.exit(1);
  }
  const { ok, results } = runChecks(defaultSteps(rootDir), { cwd: rootDir, stdio: "inherit" });
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  if (!ok) {
    console.error(`\ncheck FAILED (${failed.length}/${results.length}): ${failed.join(", ")}`);
    process.exit(1);
  }
  console.log(`\ncheck PASS (${results.length}/${results.length} checks clean).`);
}
