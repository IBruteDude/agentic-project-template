import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkLocalNodeModules,
  checkNodeVersionWarning,
  defaultSteps,
  runChecks,
  runPreflight,
} from "./check.mts";

test("checkLocalNodeModules fails fast when local tsc is absent", () => {
  const missing = checkLocalNodeModules("/repo", () => false);
  assert.ok(missing && /npm ci/.test(missing));
  assert.equal(checkLocalNodeModules("/repo", () => true), null);
});

test("runPreflight reports missing node_modules", () => {
  const fail = runPreflight("/repo", () => false);
  assert.equal(fail.ok, false);
  assert.equal(fail.failures[0]?.prerequisite, "node-modules");

  const pass = runPreflight("/repo", () => true);
  assert.equal(pass.ok, true);
  assert.deepEqual(pass.failures, []);
});

test("checkNodeVersionWarning warns only when major version differs from .nvmrc", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-nvmrc-"));
  try {
    writeFileSync(join(dir, ".nvmrc"), "26\n", "utf8");
    assert.equal(checkNodeVersionWarning(dir, "26.15.1"), null);
    const warning = checkNodeVersionWarning(dir, "22.12.0");
    assert.ok(warning && /pins Node 26/.test(warning));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runChecks executes steps and reports failure status", () => {
  const okRun = runChecks(
    [{ name: "pass-step", command: process.execPath, args: ["-e", "process.exit(0)"] }],
    { stdio: "pipe" },
  );
  assert.equal(okRun.ok, true);
  assert.equal(okRun.results[0]?.status, 0);

  const failRun = runChecks(
    [
      { name: "pass-step", command: process.execPath, args: ["-e", "process.exit(0)"] },
      { name: "fail-step", command: process.execPath, args: ["-e", "process.exit(2)"] },
    ],
    { stdio: "pipe" },
  );
  assert.equal(failRun.ok, false);
  assert.equal(failRun.results[1]?.status, 2);
});

test("defaultSteps includes typecheck, quality-floor, domain-docs, node-tests, and branch-name-tests", () => {
  const names = defaultSteps("/repo").map((step) => step.name);
  assert.deepEqual(names, [
    "typecheck",
    "quality-floor-check",
    "domain-docs-check",
    "node-tests",
    "branch-name-tests",
  ]);
});
