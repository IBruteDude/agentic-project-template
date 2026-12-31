#!/usr/bin/env node
/**
 * Plan and apply one approved local repository cleanup plan.
 *
 * Provides separate read-only 'plan' and mutating 'apply' commands. Application
 * re-checks fresh repository state at the preflight, immediately before each
 * worktree removal and branch deletion, and at the final state verification.
 * It never forces worktree removal or ref deletion, and remote refs are never
 * touched. Operations stay confined to the planned repository, except for the
 * read-only GitHub PR verification and the isolated archive restore.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveRealPath, unquoteGitPath } from "./inspect-workspace.mts";

export const QUIET_WORKSPACE_REQUIREMENT =
  "Git and filesystem operations are not atomic transactions; application " +
  "requires a quiet workspace and aborts on unexpected concurrent state.";

const OID_REGEX = /^[0-9a-fA-F]{40}$/;
const VALID_BRANCH_ACTIONS = new Set(["keep", "delete integrated", "archive unintegrated"]);
const MAX_BUFFER = 64 * 1024 * 1024;

export type BranchAction = "keep" | "delete integrated" | "archive unintegrated";
export type WorktreeAction = "keep" | "delete";

export type PRProof = {
  repository: string;
  number: number;
  url: string;
  state: "MERGED";
  head_oid: string;
  merge_commit: string;
};

export type BranchPlan = {
  name: string;
  ref: string;
  oid: string;
  action: BranchAction;
  reason: string;
  pr_proof: PRProof | null;
};

export type WorktreePlan = {
  path: string;
  head: string;
  ref: string | null;
  branch: string | null;
  action: WorktreeAction;
  reason: string;
};

export type WorktreeState = {
  path: string;
  head: string;
  ref: string | null;
  locked: string | null;
  prunable: string | null;
  clean: boolean;
  clean_error: string;
};

export type RepositoryState = {
  repo: string;
  common_dir: string;
  branches: Map<string, string>;
  worktrees: Map<string, WorktreeState>;
  primary_path: string;
  primary_ref: string | null;
};

export type ValidatedPlan = {
  repository: string;
  target_ref: string;
  target_oid: string;
  branches: BranchPlan[];
  branch_by_ref: Map<string, BranchPlan>;
  worktrees: WorktreePlan[];
  worktree_by_path: Map<string, WorktreePlan>;
  archive_path: string | null;
  expected_branches: Record<string, string>;
  expected_worktrees: string[];
  plan_digest: string;
};

export type PlanDocument = {
  version: number;
  repository: string;
  integration_target: { ref: string; oid: string };
  archive: {
    path: string | null;
    exclusions: string[];
    branches: string[];
  };
  branches: BranchPlan[];
  worktrees: WorktreePlan[];
  recovery_commands: string[];
  expected_surviving_branches: Record<string, string>;
  expected_surviving_worktrees: string[];
  plan_digest: string;
};

type PostconditionReport = {
  passed: boolean;
  remaining_branches: Record<string, string>;
  remaining_worktrees: string[];
  mismatches: string[];
};

type DeletionCounts = {
  removed_this_invocation: string[];
  already_absent: string[];
};

export type ApplyReport = {
  passed: boolean;
  status: string;
  quiet_workspace_requirement: string;
  plan_digest: unknown;
  archive: Record<string, unknown>;
  worktrees: DeletionCounts;
  branches: DeletionCounts;
  errors: string[];
  postcondition?: PostconditionReport;
};

function isObjectMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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

function isInsidePath(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function setsEqual(a: Iterable<string>, b: Iterable<string>): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size !== sb.size) return false;
  for (const item of sa) {
    if (!sb.has(item)) return false;
  }
  return true;
}

function stringRecordEqual(a: unknown, b: Record<string, string>): boolean {
  if (!isObjectMap(a)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of bKeys) {
    if (!Object.hasOwn(a, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (isObjectMap(value)) {
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep(value[key]);
    }
    return sorted;
  }
  return value;
}

/** POSIX shell quoting matching Python's shlex.quote. */
export function shellQuote(value: string): string {
  if (value === "") return "''";
  if (/^[a-zA-Z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function runGit(
  args: string[],
  cwd: string,
  check = true,
): { code: number; stdout: string; stderr: string } {
  const res = spawnSync("git", ["--no-optional-locks", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  if (res.error) {
    if (check) {
      throw new Error(`Git command failed (exit 1): ${args.join(" ")}\n${res.error.message}`);
    }
    return { code: 1, stdout: "", stderr: res.error.message };
  }
  const code = res.status ?? 1;
  const stdout = res.stdout ?? "";
  const stderr = res.stderr ?? "";
  if (check && code !== 0) {
    throw new Error(`Git command failed (exit ${code}): ${args.join(" ")}\n${stderr.trim()}`);
  }
  return { code, stdout, stderr };
}

function getGitCommonDir(cwd: string): string {
  const { stdout } = runGit(["rev-parse", "--git-common-dir"], cwd);
  const raw = stdout.trim();
  return isAbsolute(raw) ? raw : resolveRealPath(raw, cwd);
}

function displayName(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

/**
 * Convert one CLI branch selection to its canonical full local ref ONCE.
 * An explicit refs/heads/ prefix always denotes a full ref; anything else is
 * a short branch name.
 */
function fullRef(arg: string, allRefs: Map<string, string>): string {
  const candidate = arg.startsWith("refs/heads/") ? arg : `refs/heads/${arg}`;
  if (!allRefs.has(candidate)) {
    throw new Error(`Selected branch '${arg}' not found in repository branches`);
  }
  return candidate;
}

function normalizeWorktreeRef(ref: unknown): string | null {
  if (typeof ref !== "string" || !ref) return null;
  if (ref.startsWith("refs/heads/")) return ref;
  if (ref === "detached" || ref === "bare") return null;
  return `refs/heads/${ref}`;
}

function worktreeClean(wtPath: string): { clean: boolean; cleanError: string } {
  const res = runGit(["status", "--porcelain=v1", "-uall", "--ignored"], wtPath, false);
  if (res.code !== 0) {
    return {
      clean: false,
      cleanError: `Git status inspection failed (exit ${res.code}): ${res.stderr.trim()}`,
    };
  }
  if (res.stdout.trim()) {
    return {
      clean: false,
      cleanError: `Worktree is dirty or contains untracked/ignored files:\n${res.stdout.trim()}`,
    };
  }
  return { clean: true, cleanError: "" };
}

function readCurrentState(repoDir: string): RepositoryState {
  const resolvedRepo = resolveRealPath(repoDir);
  const commonDir = getGitCommonDir(resolvedRepo);

  const refsRes = runGit(
    ["for-each-ref", "refs/heads/", "--format=%(refname) %(objectname)"],
    resolvedRepo,
    false,
  );
  if (refsRes.code !== 0) {
    throw new Error(`Failed to inspect repository branches: ${refsRes.stderr.trim()}`);
  }
  const branches = new Map<string, string>();
  for (const line of splitLines(refsRes.stdout)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length === 2) {
      branches.set(parts[0], parts[1]);
    }
  }

  const wtRes = runGit(
    ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"],
    resolvedRepo,
    false,
  );
  if (wtRes.code !== 0 || !wtRes.stdout.trim()) {
    throw new Error(`Cannot list worktrees at ${resolvedRepo}: ${wtRes.stderr.trim()}`);
  }

  type RawWorktree = {
    path?: string;
    head?: string;
    ref?: string | null;
    locked?: string | null;
    prunable?: string | null;
  };
  const rawWorktrees: RawWorktree[] = [];
  let current: RawWorktree = {};
  let hasEntry = false;

  for (const line of splitLines(wtRes.stdout)) {
    if (!line) {
      if (hasEntry) {
        rawWorktrees.push(current);
        current = {};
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
      current.ref = line.slice("branch ".length);
    } else if (line === "detached" || line === "bare") {
      current.ref = null;
    } else if (line === "locked" || line.startsWith("locked ")) {
      current.locked = line.slice("locked".length).trim() || "locked";
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      current.prunable = line.slice("prunable".length).trim() || "prunable";
    } else {
      throw new Error(
        "Cannot parse Git worktree output; path may contain an unhandled character",
      );
    }
  }
  if (hasEntry) {
    rawWorktrees.push(current);
  }

  const worktrees = new Map<string, WorktreeState>();
  const seen = new Set<string>();
  for (const entry of rawWorktrees) {
    const pathStr = entry.path;
    if (typeof pathStr !== "string" || !pathStr) {
      throw new Error("Cannot parse worktree path from Git output");
    }
    const topRes = runGit(["rev-parse", "--show-toplevel"], pathStr, false);
    if (
      seen.has(pathStr) ||
      topRes.code !== 0 ||
      resolveRealPath(topRes.stdout.trim()) !== pathStr ||
      getGitCommonDir(pathStr) !== commonDir
    ) {
      throw new Error(`Cannot verify listed worktree identity: ${pathStr}`);
    }
    seen.add(pathStr);
    const { clean, cleanError } = worktreeClean(pathStr);
    worktrees.set(pathStr, {
      path: pathStr,
      head: entry.head ?? "",
      ref: entry.ref ?? null,
      locked: entry.locked ?? null,
      prunable: entry.prunable ?? null,
      clean,
      clean_error: cleanError,
    });
  }

  const { stdout: primaryRoot } = runGit(["rev-parse", "--show-toplevel"], resolvedRepo);
  const primaryPath = resolveRealPath(primaryRoot.trim());
  const primaryWorktree = worktrees.get(primaryPath);
  return {
    repo: resolvedRepo,
    common_dir: commonDir,
    branches,
    worktrees,
    primary_path: primaryPath,
    primary_ref: primaryWorktree ? primaryWorktree.ref : null,
  };
}

function isAncestor(ancestorOid: string, descendantOid: string, repoDir: string): boolean {
  const res = runGit(["merge-base", "--is-ancestor", ancestorOid, descendantOid], repoDir, false);
  return res.code === 0;
}

function getTargetRepoIdentity(repoDir: string): string | null {
  const res = runGit(["config", "--get", "remote.origin.url"], repoDir, false);
  if (res.code === 0 && res.stdout.trim()) {
    const match = res.stdout
      .trim()
      .match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/);
    if (match) return match[1];
  }
  const ghRes = spawnSync("gh", ["repo", "view", "--json", "nameWithOwner"], {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  if (!ghRes.error && ghRes.status === 0 && ghRes.stdout.trim()) {
    try {
      const parsed: unknown = JSON.parse(ghRes.stdout);
      if (isObjectMap(parsed) && typeof parsed.nameWithOwner === "string" && parsed.nameWithOwner) {
        return parsed.nameWithOwner;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function verifyPr(
  nomination: Record<string, unknown>,
  branchRef: string,
  branchOid: string,
  targetOid: string,
  repoDir: string,
): { ok: boolean; proof: PRProof | null; reason: string } {
  const targetRepo = getTargetRepoIdentity(repoDir);
  if (!targetRepo) {
    return { ok: false, proof: null, reason: "Cannot establish the target GitHub repository" };
  }

  const nominatedRepo = nomination.repository || nomination.repo;
  if (nominatedRepo !== undefined && nominatedRepo !== null && typeof nominatedRepo !== "string") {
    return { ok: false, proof: null, reason: "Nominated repository must be a string" };
  }
  if (
    typeof nominatedRepo === "string" &&
    nominatedRepo.toLowerCase() !== targetRepo.toLowerCase()
  ) {
    return {
      ok: false,
      proof: null,
      reason: "Nominated repository differs from the target repository",
    };
  }

  const nominatedBranch = nomination.branch;
  if (
    nominatedBranch !== undefined &&
    nominatedBranch !== null &&
    typeof nominatedBranch !== "string"
  ) {
    return { ok: false, proof: null, reason: "Nominated branch must be a string" };
  }
  if (typeof nominatedBranch === "string" && nominatedBranch) {
    const selected = nominatedBranch.startsWith("refs/heads/")
      ? nominatedBranch
      : `refs/heads/${nominatedBranch}`;
    if (selected !== branchRef) {
      return { ok: false, proof: null, reason: "Nominated branch differs from the planned ref" };
    }
  }

  const nominatedState = Object.hasOwn(nomination, "state") ? nomination.state : "MERGED";
  if (
    nomination.merged === false ||
    typeof nominatedState !== "string" ||
    nominatedState.toUpperCase() !== "MERGED"
  ) {
    return { ok: false, proof: null, reason: "Nomination does not describe a merged PR" };
  }

  let number: unknown = nomination.number || nomination.pr_number;
  const nominationUrl = nomination.url;
  if (!number && typeof nominationUrl === "string") {
    const match = nominationUrl.match(
      /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9][0-9]*)\/?$/,
    );
    if (match && match[1].toLowerCase() === targetRepo.toLowerCase()) {
      number = match[2];
    }
  }
  const numberText = number === undefined || number === null ? "" : String(number);
  if (!/^[1-9][0-9]*$/.test(numberText)) {
    return { ok: false, proof: null, reason: "A PR number in the target repository is required" };
  }

  const ghRes = spawnSync(
    "gh",
    [
      "pr",
      "view",
      numberText,
      "--repo",
      targetRepo,
      "--json",
      "number,url,state,headRefOid,mergeCommit",
    ],
    { cwd: repoDir, encoding: "utf8", maxBuffer: MAX_BUFFER },
  );
  if (ghRes.error) {
    return { ok: false, proof: null, reason: `Cannot read PR facts: ${ghRes.error.message}` };
  }
  if (ghRes.status !== 0) {
    return { ok: false, proof: null, reason: `gh pr view failed: ${(ghRes.stderr ?? "").trim()}` };
  }

  let parsedData: unknown;
  try {
    parsedData = JSON.parse(ghRes.stdout);
  } catch (err) {
    return { ok: false, proof: null, reason: `Cannot read PR facts: ${errorMessage(err)}` };
  }
  if (!isObjectMap(parsedData)) {
    return { ok: false, proof: null, reason: "GitHub did not return a PR object" };
  }

  const expectedUrl = `https://github.com/${targetRepo}/pull/${numberText}`;
  const returnedNumber = parsedData.number;
  const returnedUrl = parsedData.url;
  const parsedNumber = Number.parseInt(numberText, 10);
  if (
    returnedNumber !== parsedNumber ||
    typeof returnedUrl !== "string" ||
    returnedUrl.replace(/\/+$/, "").toLowerCase() !== expectedUrl.toLowerCase()
  ) {
    return {
      ok: false,
      proof: null,
      reason: "Returned PR identity differs from the target repository and number",
    };
  }

  if (parsedData.state !== "MERGED" || parsedData.headRefOid !== branchOid) {
    return { ok: false, proof: null, reason: "PR is not merged at the exact planned head" };
  }

  const mergeObj = isObjectMap(parsedData.mergeCommit) ? parsedData.mergeCommit : null;
  const mergeOid = mergeObj && typeof mergeObj.oid === "string" ? mergeObj.oid : null;
  if (!mergeOid || !isAncestor(mergeOid, targetOid, repoDir)) {
    return {
      ok: false,
      proof: null,
      reason: "PR merge commit is not reachable from the frozen target",
    };
  }

  return {
    ok: true,
    proof: {
      repository: targetRepo,
      number: parsedNumber,
      url: returnedUrl,
      state: "MERGED",
      head_oid: branchOid,
      merge_commit: mergeOid,
    },
    reason: "Verified merged PR",
  };
}

/**
 * Compute canonical SHA-256 plan digest with recursively sorted object keys,
 * excluding plan_digest itself.
 */
export function planDigest(plan: Record<string, unknown>): string {
  const planCopy = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(plan)) {
    if (key !== "plan_digest") {
      planCopy[key] = value;
    }
  }
  const serialized = JSON.stringify(sortKeysDeep(planCopy), null, 2);
  const hex = createHash("sha256").update(serialized, "utf8").digest("hex");
  return `sha256:${hex}`;
}

function oidError(label: string, value: unknown): string {
  return `${label} has invalid OID: ${JSON.stringify(value)}`;
}

export function validatePlan(
  raw: Record<string, unknown>,
  approvedDigest: string,
): { plan: ValidatedPlan | null; errors: string[] } {
  const errors: string[] = [];
  if (!approvedDigest || !approvedDigest.trim()) {
    return {
      plan: null,
      errors: ["Approved plan digest must be explicitly provided and non-empty"],
    };
  }

  const computed = planDigest(raw);
  if (approvedDigest.trim() !== computed) {
    return {
      plan: null,
      errors: [
        "Approved digest mismatch:\n" +
          `  provided: ${approvedDigest.trim()}\n` +
          `  computed: ${computed}`,
      ],
    };
  }

  const repoRaw = raw.repository;
  if (typeof repoRaw !== "string" || !repoRaw.trim()) {
    return { plan: null, errors: ["Plan repository must be a non-empty string path"] };
  }
  const repoDir = resolveRealPath(repoRaw);

  const target = isObjectMap(raw.integration_target) ? raw.integration_target : null;
  if (!target) {
    return { plan: null, errors: ["Plan missing integration_target dictionary"] };
  }
  const targetRefRaw = target.ref ?? "";
  const targetOidRaw = target.oid ?? "";
  if (typeof targetRefRaw !== "string" || !targetRefRaw.startsWith("refs/heads/")) {
    errors.push(`Invalid integration_target ref: ${JSON.stringify(targetRefRaw)}`);
  }
  if (typeof targetOidRaw !== "string" || !OID_REGEX.test(targetOidRaw)) {
    errors.push(`Invalid integration_target OID: ${JSON.stringify(targetOidRaw)}`);
  }
  const targetRef = typeof targetRefRaw === "string" ? targetRefRaw : "";
  const targetOid = typeof targetOidRaw === "string" ? targetOidRaw : "";

  const rawBranches = raw.branches;
  if (!Array.isArray(rawBranches) || rawBranches.length === 0) {
    return { plan: null, errors: ["Plan must contain a non-empty 'branches' list"] };
  }

  const branches: BranchPlan[] = [];
  const branchByRef = new Map<string, BranchPlan>();
  for (let idx = 0; idx < rawBranches.length; idx++) {
    const b = rawBranches[idx];
    if (!isObjectMap(b)) {
      errors.push(`Branch entry ${idx} is not a dictionary`);
      continue;
    }
    const ref = b.ref;
    const name = b.name;
    const oid = b.oid;
    const action = b.action;
    if (typeof ref !== "string" || !ref.startsWith("refs/heads/")) {
      errors.push(`Branch entry ${idx} has invalid ref: ${JSON.stringify(ref)}`);
      continue;
    }
    if (branchByRef.has(ref)) {
      errors.push(`Duplicate branch ref in plan: ${ref}`);
      continue;
    }
    if (typeof name !== "string" || name !== displayName(ref)) {
      errors.push(`Branch ref '${ref}' and name '${String(name)}' do not agree at input boundary`);
    }
    if (typeof oid !== "string" || !OID_REGEX.test(oid)) {
      errors.push(oidError(`Branch '${ref}'`, oid));
    }
    if (typeof action !== "string" || !VALID_BRANCH_ACTIONS.has(action)) {
      errors.push(`Branch '${ref}' has disallowed action: ${JSON.stringify(action)}`);
    }
    const rawReason = Object.hasOwn(b, "reason") ? b.reason : "";
    let reason = "";
    if (typeof rawReason === "string") {
      reason = rawReason;
    } else {
      errors.push(`Branch '${ref}' reason must be a string`);
    }
    const normalizedAction: BranchAction =
      typeof action === "string" && VALID_BRANCH_ACTIONS.has(action)
        ? (action as BranchAction)
        : "keep";
    const prProofRaw = isObjectMap(b.pr_proof) && Object.keys(b.pr_proof).length > 0
      ? (b.pr_proof as PRProof)
      : null;

    const branchEntry: BranchPlan = {
      name: typeof name === "string" ? name : displayName(ref),
      ref,
      oid: typeof oid === "string" ? oid : "",
      action: normalizedAction,
      reason,
      pr_proof: prProofRaw,
    };
    branches.push(branchEntry);
    branchByRef.set(ref, branchEntry);
  }

  const rawWorktrees = raw.worktrees;
  if (!Array.isArray(rawWorktrees) || rawWorktrees.length === 0) {
    return { plan: null, errors: ["Plan must contain a non-empty 'worktrees' list"] };
  }

  const worktrees: WorktreePlan[] = [];
  const worktreeByPath = new Map<string, WorktreePlan>();
  for (let idx = 0; idx < rawWorktrees.length; idx++) {
    const w = rawWorktrees[idx];
    if (!isObjectMap(w)) {
      errors.push(`Worktree entry ${idx} is not a dictionary`);
      continue;
    }
    const pathRaw = w.path;
    const head = w.head;
    if (typeof pathRaw !== "string" || !pathRaw.trim()) {
      errors.push(`Worktree entry ${idx} has invalid path: ${JSON.stringify(pathRaw)}`);
      continue;
    }
    const resolvedPath = resolveRealPath(pathRaw);
    if (worktreeByPath.has(resolvedPath)) {
      errors.push(`Duplicate worktree path in plan: ${resolvedPath}`);
      continue;
    }
    if (typeof head !== "string" || !OID_REGEX.test(head)) {
      errors.push(oidError(`Worktree '${resolvedPath}'`, head));
    }
    const rawAction = w.action;
    if (rawAction !== "keep" && rawAction !== "delete") {
      errors.push(`Worktree '${resolvedPath}' has disallowed action: ${JSON.stringify(rawAction)}`);
    }
    const rawReason = Object.hasOwn(w, "reason") ? w.reason : "";
    let reason = "";
    if (typeof rawReason === "string") {
      reason = rawReason;
    } else {
      errors.push(`Worktree '${resolvedPath}' reason must be a string`);
    }
    const normalizedRef = normalizeWorktreeRef(w.ref || w.branch);
    const entry: WorktreePlan = {
      path: resolvedPath,
      head: typeof head === "string" ? head : "",
      ref: normalizedRef,
      branch: normalizedRef ? displayName(normalizedRef) : null,
      action: rawAction === "delete" ? "delete" : "keep",
      reason,
    };
    worktrees.push(entry);
    worktreeByPath.set(resolvedPath, entry);
  }

  if (errors.length > 0) {
    return { plan: null, errors };
  }

  const targetBranch = branchByRef.get(targetRef);
  if (!targetBranch) {
    errors.push(`Integration target branch '${targetRef}' is missing from plan branches`);
  } else if (targetBranch.action !== "keep") {
    errors.push(
      `Integration target branch '${targetRef}' must have action 'keep', got '${targetBranch.action}'`,
    );
  }

  for (const wt of worktrees) {
    if (wt.action === "delete") {
      const attached = wt.ref ? branchByRef.get(wt.ref) : undefined;
      if (!attached || attached.oid.toLowerCase() !== wt.head.toLowerCase()) {
        errors.push(
          `Worktree '${wt.path}' deletion requires a recorded branch at its exact HEAD; ` +
            "detached deletion is unsupported",
        );
      }
    } else if (wt.action === "keep" && wt.ref) {
      const attached = branchByRef.get(wt.ref);
      if (attached && attached.action !== "keep") {
        errors.push(
          `Branch '${wt.ref}' attached to retained worktree '${wt.path}' must have ` +
            `action 'keep', got '${attached.action}'`,
        );
      }
    }
  }

  let archiveRaw: Record<string, unknown> = {};
  if (raw.archive !== undefined && raw.archive !== null) {
    if (isObjectMap(raw.archive)) {
      archiveRaw = raw.archive;
    } else {
      errors.push("Plan archive must be a JSON object");
    }
  }

  const archiveExclusions = archiveRaw.exclusions;
  const exclusionsEmpty =
    archiveExclusions === undefined ||
    archiveExclusions === null ||
    (Array.isArray(archiveExclusions) && archiveExclusions.length === 0);
  if (!exclusionsEmpty) {
    errors.push(`Non-empty exclusions are not supported: ${JSON.stringify(archiveExclusions)}`);
  }

  const archivePathRaw = archiveRaw.path;
  const derivedArchiveBranches = branches
    .filter((b) => b.action === "archive unintegrated")
    .map((b) => b.name);

  const jsonArchiveBranches = archiveRaw.branches;
  if (jsonArchiveBranches !== undefined && jsonArchiveBranches !== null) {
    const allStrings =
      Array.isArray(jsonArchiveBranches) &&
      jsonArchiveBranches.every((name) => typeof name === "string");
    if (!allStrings || !setsEqual(jsonArchiveBranches as string[], derivedArchiveBranches)) {
      errors.push(
        "Archive branches in plan JSON do not match derived archive unintegrated branches:\n" +
          `  plan JSON: ${JSON.stringify(jsonArchiveBranches)}\n` +
          `  derived:   ${JSON.stringify([...derivedArchiveBranches].sort())}`,
      );
    }
  }

  if (derivedArchiveBranches.length > 0 && !archivePathRaw) {
    errors.push("Archive path is required because unintegrated branches are slated for archive");
  }
  if (
    archivePathRaw !== undefined &&
    archivePathRaw !== null &&
    typeof archivePathRaw !== "string"
  ) {
    errors.push("Archive path must be a string or null");
  }
  const archivePath =
    typeof archivePathRaw === "string" && archivePathRaw ? resolveRealPath(archivePathRaw) : null;

  const derivedExpectedBranches = Object.create(null) as Record<string, string>;
  for (const b of branches) {
    if (b.action === "keep") {
      derivedExpectedBranches[b.name] = b.oid;
    }
  }
  const rawExpectedBranches = raw.expected_surviving_branches ?? {};
  if (!stringRecordEqual(rawExpectedBranches, derivedExpectedBranches)) {
    errors.push(
      "Plan expected_surviving_branches does not match derived keep branches:\n" +
        `  in plan: ${JSON.stringify(rawExpectedBranches)}\n` +
        `  derived: ${JSON.stringify(derivedExpectedBranches)}`,
    );
  }

  const derivedExpectedWorktrees = worktrees.filter((wt) => wt.action === "keep").map((wt) => wt.path);
  const rawExpectedWorktreesValue = Object.hasOwn(raw, "expected_surviving_worktrees")
    ? raw.expected_surviving_worktrees
    : [];
  const rawExpectedWorktreesAllStrings =
    Array.isArray(rawExpectedWorktreesValue) &&
    rawExpectedWorktreesValue.every((p) => typeof p === "string");
  if (!rawExpectedWorktreesAllStrings) {
    errors.push("Plan expected_surviving_worktrees must be a list of paths");
  }
  const rawExpectedWorktrees = rawExpectedWorktreesAllStrings
    ? (rawExpectedWorktreesValue as string[]).map((p) => resolveRealPath(p))
    : [];
  if (!setsEqual(rawExpectedWorktrees, derivedExpectedWorktrees)) {
    errors.push(
      "Plan expected_surviving_worktrees does not match derived keep worktrees:\n" +
        `  in plan: ${JSON.stringify([...rawExpectedWorktrees].sort())}\n` +
        `  derived: ${JSON.stringify([...derivedExpectedWorktrees].sort())}`,
    );
  }

  if (errors.length > 0) {
    return { plan: null, errors };
  }

  return {
    plan: {
      repository: repoDir,
      target_ref: targetRef,
      target_oid: targetOid,
      branches,
      branch_by_ref: branchByRef,
      worktrees,
      worktree_by_path: worktreeByPath,
      archive_path: archivePath,
      expected_branches: derivedExpectedBranches,
      expected_worktrees: derivedExpectedWorktrees,
      plan_digest: computed,
    },
    errors: [],
  };
}

function verifyApprovedState(
  plan: ValidatedPlan,
  state: RepositoryState,
  callerPath: string,
  reverifyPr: boolean,
): string[] {
  const errors: string[] = [];

  if (state.repo !== plan.repository) {
    errors.push(
      `Repository directory mismatch: current '${state.repo}', planned '${plan.repository}'`,
    );
  }

  const targetOidCurrent = state.branches.get(plan.target_ref);
  if (targetOidCurrent === undefined) {
    errors.push(`Integration target ref '${plan.target_ref}' is missing from repository branches`);
  } else if (targetOidCurrent.toLowerCase() !== plan.target_oid.toLowerCase()) {
    errors.push(
      `Integration target ref '${plan.target_ref}' head has changed: ` +
        `expected ${plan.target_oid}, found ${targetOidCurrent}`,
    );
  }

  const callerCommon = getGitCommonDir(callerPath);
  if (callerCommon === state.common_dir) {
    const cTop = runGit(["rev-parse", "--show-toplevel"], callerPath, false);
    if (cTop.code === 0) {
      const callerWt = resolveRealPath(cTop.stdout.trim());
      const callerWorktree = plan.worktree_by_path.get(callerWt);
      if (callerWorktree && callerWorktree.action === "delete") {
        errors.push(`Refusing to delete active caller checkout at actual cwd: '${callerWt}'`);
      }
    }
    const cBr = runGit(["symbolic-ref", "-q", "HEAD"], callerPath, false);
    if (cBr.code === 0) {
      const callerRef = cBr.stdout.trim();
      const callerBranch = plan.branch_by_ref.get(callerRef);
      if (
        callerBranch &&
        (callerBranch.action === "delete integrated" ||
          callerBranch.action === "archive unintegrated")
      ) {
        errors.push(
          `Refusing to delete active caller branch of invoking checkout: '${callerRef}'`,
        );
      }
    }
  }

  for (const wtPath of state.worktrees.keys()) {
    if (!plan.worktree_by_path.has(wtPath)) {
      errors.push(`Unexpected new worktree found in repository: '${wtPath}'`);
    }
  }

  const primary = plan.worktree_by_path.get(state.primary_path);
  if (!primary || primary.action !== "keep") {
    errors.push("The target checkout must remain in the approved keep set");
  }

  for (const wt of plan.worktrees) {
    const observed = state.worktrees.get(wt.path);
    const label = wt.action === "keep" ? "Retained worktree" : "Worktree slated for deletion";
    if (!observed) {
      if (wt.action === "keep") {
        errors.push(`${label} '${wt.path}' is missing`);
      }
      continue;
    }
    if (observed.head.toLowerCase() !== wt.head.toLowerCase()) {
      errors.push(
        `${label} '${wt.path}' head has changed: expected ${wt.head}, found ${observed.head}`,
      );
    }
    if (observed.ref !== wt.ref) {
      errors.push(
        `${label} '${wt.path}' branch ref has changed: expected ${String(wt.ref)}, found ${String(observed.ref)}`,
      );
    }
    if (observed.locked) {
      errors.push(`${label} is locked: '${wt.path}'`);
    }
    if (!observed.clean) {
      errors.push(`${label} '${wt.path}' ${observed.clean_error}`);
    }
  }

  for (const ref of state.branches.keys()) {
    if (!plan.branch_by_ref.has(ref)) {
      errors.push(`Unexpected new branch found in repository: '${displayName(ref)}'`);
    }
  }

  for (const branch of plan.branches) {
    const currentOid = state.branches.get(branch.ref);
    if (branch.action === "keep") {
      if (!currentOid) {
        errors.push(`Retained branch '${branch.name}' is missing from repository`);
      } else if (currentOid.toLowerCase() !== branch.oid.toLowerCase()) {
        errors.push(
          `Retained branch '${branch.name}' head has changed: ` +
            `expected ${branch.oid}, found ${currentOid}`,
        );
      }
    } else if (currentOid !== undefined) {
      if (currentOid.toLowerCase() !== branch.oid.toLowerCase()) {
        errors.push(
          `Branch '${branch.name}' slated for deletion has changed head: ` +
            `expected ${branch.oid}, found ${currentOid}`,
        );
      }
      for (const observedWt of state.worktrees.values()) {
        if (observedWt.ref === branch.ref) {
          const wtPlan = plan.worktree_by_path.get(observedWt.path);
          if (wtPlan && wtPlan.action === "keep") {
            errors.push(
              `Branch '${branch.name}' slated for deletion is attached to retained worktree '${observedWt.path}'`,
            );
          }
        }
      }
      if (reverifyPr && branch.action === "delete integrated") {
        if (branch.pr_proof) {
          const verification = verifyPr(
            branch.pr_proof as unknown as Record<string, unknown>,
            branch.ref,
            branch.oid,
            plan.target_oid,
            plan.repository,
          );
          if (!verification.ok) {
            errors.push(
              `Branch '${branch.name}' PR proof reverification failed: ${verification.reason}`,
            );
          }
        } else if (!isAncestor(branch.oid, plan.target_oid, plan.repository)) {
          errors.push(
            `Branch '${branch.name}' is no longer an ancestor of integration target '${plan.target_oid}'`,
          );
        }
      }
    }
  }

  if (plan.archive_path) {
    for (const wt of plan.worktrees) {
      if (wt.action === "delete" && isInsidePath(plan.archive_path, wt.path)) {
        errors.push(
          `Archive path '${plan.archive_path}' is inside a slated worktree: '${wt.path}'`,
        );
      }
    }
  }

  return errors;
}

export function buildPlan(options: {
  targetDir: string;
  integrationTarget?: string;
  prEvidencePath?: string | null;
  keepBranches?: string[];
  archiveBranches?: string[];
  archivePath?: string | null;
}): PlanDocument {
  const repoDir = resolveRealPath(options.targetDir);
  const current = readCurrentState(repoDir);

  const integrationTarget = options.integrationTarget ?? "main";
  const targetRef = fullRef(integrationTarget, current.branches);
  const targetOid = current.branches.get(targetRef)!;
  const selectedKeepRefs = new Set(
    (options.keepBranches ?? []).map((b) => fullRef(b, current.branches)),
  );
  const selectedArchiveRefs = new Set(
    (options.archiveBranches ?? []).map((b) => fullRef(b, current.branches)),
  );
  const archivePath = options.archivePath ?? null;
  if (selectedArchiveRefs.size > 0 && !archivePath) {
    throw new Error("Archive path must be specified when archiving branches");
  }

  const prNominations: Record<string, unknown>[] = [];
  if (options.prEvidencePath) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(options.prEvidencePath, "utf8"));
      const values: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
      for (const value of values) {
        if (!isObjectMap(value)) {
          throw new Error("PR evidence entries must be JSON objects");
        }
        prNominations.push(value);
      }
    } catch (err) {
      throw new Error(`Cannot read PR evidence JSON: ${errorMessage(err)}`);
    }
  }

  const branchPlans: BranchPlan[] = [];
  const sortedBranchEntries = [...current.branches.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const [ref, oid] of sortedBranchEntries) {
    const record: BranchPlan = {
      name: displayName(ref),
      ref,
      oid,
      action: "keep",
      reason: "Unintegrated work retained by default",
      pr_proof: null,
    };
    if (ref === targetRef) {
      record.reason = "Integration target branch";
    } else if (ref === current.primary_ref) {
      record.reason = "Primary repository checkout branch";
    } else if (selectedKeepRefs.has(ref)) {
      record.reason = "Explicitly selected to keep";
    } else if (isAncestor(oid, targetOid, repoDir)) {
      record.action = "delete integrated";
      record.reason = `Ancestor of ${targetRef} (${targetOid})`;
    } else {
      for (const nomination of prNominations) {
        const verification = verifyPr(nomination, ref, oid, targetOid, repoDir);
        if (verification.ok && verification.proof) {
          record.action = "delete integrated";
          record.reason = `Verified merged PR #${verification.proof.number} (${verification.proof.url})`;
          record.pr_proof = verification.proof;
          break;
        }
      }
      if (record.action === "keep" && selectedArchiveRefs.has(ref)) {
        record.action = "archive unintegrated";
        record.reason = "Explicitly selected for archive";
      }
    }
    branchPlans.push(record);
  }

  const actionByRef = new Map<string, BranchAction>(branchPlans.map((b) => [b.ref, b.action]));
  const worktreePlans: WorktreePlan[] = [];
  const sortedWorktreeEntries = [...current.worktrees.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const [wtPath, wt] of sortedWorktreeEntries) {
    const wtBranchAction = wt.ref ? actionByRef.get(wt.ref) : undefined;
    const remove =
      wtPath !== current.primary_path &&
      (wtBranchAction === "delete integrated" || wtBranchAction === "archive unintegrated");
    worktreePlans.push({
      path: wtPath,
      head: wt.head,
      ref: wt.ref,
      branch: wt.ref ? displayName(wt.ref) : null,
      action: remove ? "delete" : "keep",
      reason: remove ? "Linked to branch slated for removal" : "Retained checkout",
    });
  }

  const protectedBranches = new Set<string>();
  for (const wt of worktreePlans) {
    if (wt.action === "keep" && wt.ref) {
      protectedBranches.add(wt.ref);
    }
  }
  for (const b of branchPlans) {
    if (protectedBranches.has(b.ref) && b.action !== "keep") {
      b.action = "keep";
      b.reason = "Branch is attached to a retained worktree";
    }
  }

  const expectedBranches = Object.create(null) as Record<string, string>;
  for (const b of branchPlans) {
    if (b.action === "keep") {
      expectedBranches[b.name] = b.oid;
    }
  }
  const expectedWorktrees = worktreePlans.filter((wt) => wt.action === "keep").map((wt) => wt.path);
  const archiveBranchPlans = branchPlans.filter((b) => b.action === "archive unintegrated");
  const recoveryCommands: string[] = [];
  const resolvedArchive = archivePath ? resolveRealPath(archivePath) : null;
  if (resolvedArchive) {
    for (const b of archiveBranchPlans) {
      const refSpec = `${b.ref}:${b.ref}`;
      recoveryCommands.push(`git fetch ${shellQuote(resolvedArchive)} ${shellQuote(refSpec)}`);
    }
  }

  const plan: PlanDocument = {
    version: 1,
    repository: repoDir,
    integration_target: { ref: targetRef, oid: targetOid },
    archive: {
      path: resolvedArchive,
      exclusions: [],
      branches: archiveBranchPlans.map((b) => b.name),
    },
    branches: branchPlans,
    worktrees: worktreePlans,
    recovery_commands: recoveryCommands,
    expected_surviving_branches: expectedBranches,
    expected_surviving_worktrees: expectedWorktrees,
    plan_digest: "",
  };
  plan.plan_digest = planDigest(plan as unknown as Record<string, unknown>);
  return plan;
}

function verifyArchive(archivePath: string, expectedHeads: Map<string, string>): void {
  if (!isFile(archivePath)) {
    throw new Error(`Archive file not found: ${archivePath}`);
  }
  const tmp = mkdtempSync(join(tmpdir(), "cleanup-archive-"));
  try {
    const bareDir = join(tmp, "bare.git");
    mkdirSync(bareDir);
    runGit(["init", "--bare"], bareDir);
    const fetchRes = runGit(
      ["fetch", resolveRealPath(archivePath), "+refs/heads/*:refs/heads/*"],
      bareDir,
      false,
    );
    if (fetchRes.code !== 0) {
      throw new Error(`Failed to fetch from archive: ${fetchRes.stderr.trim()}`);
    }
    for (const [ref, expectedOid] of expectedHeads.entries()) {
      const revRes = runGit(["rev-parse", "--verify", ref], bareDir, false);
      if (revRes.code !== 0) {
        throw new Error(`Archive does not contain expected branch ref '${ref}'`);
      }
      const actualOid = revRes.stdout.trim();
      if (actualOid.toLowerCase() !== expectedOid.toLowerCase()) {
        throw new Error(
          `Archived branch '${ref}' OID '${actualOid}' does not match expected '${expectedOid}'`,
        );
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function ensureArchive(
  plan: ValidatedPlan,
  state: RepositoryState,
): { ok: boolean; report: Record<string, unknown>; errors: string[] } {
  const requiredHeads = new Map<string, string>();
  for (const b of plan.branches) {
    if (b.action === "archive unintegrated") {
      requiredHeads.set(b.ref, b.oid);
    }
  }
  if (requiredHeads.size === 0) {
    return { ok: true, report: { status: "none" }, errors: [] };
  }
  const archivePath = plan.archive_path;
  if (!archivePath) {
    return {
      ok: false,
      report: { status: "failed" },
      errors: ["Archive path is missing for required branches"],
    };
  }

  const headsVerified = Object.create(null) as Record<string, string>;
  for (const [ref, oid] of requiredHeads.entries()) {
    headsVerified[displayName(ref)] = oid;
  }

  if (isFile(archivePath)) {
    try {
      verifyArchive(archivePath, requiredHeads);
      return {
        ok: true,
        report: {
          status: "reused_finalized",
          path: archivePath,
          heads_verified: headsVerified,
        },
        errors: [],
      };
    } catch (err) {
      const msg = errorMessage(err);
      return {
        ok: false,
        report: { status: "corrupt", path: archivePath, error: msg },
        errors: [`Existing finalized archive verification failed: ${msg}`],
      };
    }
  }

  const cleanupStarted =
    plan.branches.some((b) => b.action !== "keep" && !state.branches.has(b.ref)) ||
    plan.worktrees.some((wt) => wt.action === "delete" && !state.worktrees.has(wt.path));
  if (cleanupStarted) {
    return {
      ok: false,
      report: { status: "failed" },
      errors: ["Finalized archive is missing after partial cleanup; refusing to rebuild it"],
    };
  }

  for (const [ref, oid] of requiredHeads.entries()) {
    const currentOid = state.branches.get(ref);
    if (!currentOid || currentOid.toLowerCase() !== oid.toLowerCase()) {
      return {
        ok: false,
        report: { status: "failed" },
        errors: [
          `Source branch '${displayName(ref)}' for archive is missing or changed; cannot build archive`,
        ],
      };
    }
  }

  mkdirSync(dirname(archivePath), { recursive: true });
  const tempArchive = join(dirname(archivePath), `${basename(archivePath)}.tmp.${process.pid}`);
  try {
    const bundleRes = runGit(
      ["bundle", "create", tempArchive, ...requiredHeads.keys()],
      plan.repository,
      false,
    );
    if (bundleRes.code !== 0) {
      throw new Error(`Git bundle create failed: ${bundleRes.stderr.trim()}`);
    }
    verifyArchive(tempArchive, requiredHeads);
    renameSync(tempArchive, archivePath);
    return {
      ok: true,
      report: {
        status: "created_and_verified",
        path: archivePath,
        heads_verified: headsVerified,
      },
      errors: [],
    };
  } catch (err) {
    if (isFile(tempArchive)) {
      try {
        unlinkSync(tempArchive);
      } catch {
        // Ignore cleanup failure for temp archive
      }
    }
    const msg = errorMessage(err);
    return {
      ok: false,
      report: { status: "failed", error: msg },
      errors: [`Archive creation or verification failed: ${msg}`],
    };
  }
}

function executeDeletions(
  plan: ValidatedPlan,
  callerPath: string,
): {
  ok: boolean;
  worktrees: DeletionCounts;
  branches: DeletionCounts;
  errors: string[];
} {
  const worktreesRemoved: string[] = [];
  const worktreesAbsent: string[] = [];
  const branchesRemoved: string[] = [];
  const branchesAbsent: string[] = [];
  const errors: string[] = [];

  try {
    for (const wt of plan.worktrees) {
      if (wt.action !== "delete") continue;
      const fresh = readCurrentState(plan.repository);
      errors.push(...verifyApprovedState(plan, fresh, callerPath, false));
      if (errors.length > 0) break;
      if (!fresh.worktrees.has(wt.path)) {
        worktreesAbsent.push(wt.path);
        continue;
      }
      const res = runGit(["worktree", "remove", wt.path], plan.repository, false);
      if (res.code !== 0) {
        errors.push(`Git worktree remove failed for '${wt.path}': ${res.stderr.trim()}`);
        break;
      }
      worktreesRemoved.push(wt.path);
    }

    if (errors.length === 0) {
      for (const branch of plan.branches) {
        if (branch.action !== "delete integrated" && branch.action !== "archive unintegrated") {
          continue;
        }
        const fresh = readCurrentState(plan.repository);
        errors.push(...verifyApprovedState(plan, fresh, callerPath, true));
        if (errors.length > 0) break;
        const actualOid = fresh.branches.get(branch.ref);
        if (actualOid === undefined) {
          branchesAbsent.push(branch.ref);
          continue;
        }
        if (actualOid.toLowerCase() !== branch.oid.toLowerCase()) {
          errors.push(
            `Branch '${branch.name}' OID changed immediately before deletion: ` +
              `expected ${branch.oid}, found ${actualOid}`,
          );
          break;
        }
        const res = runGit(
          ["update-ref", "-d", branch.ref, branch.oid],
          plan.repository,
          false,
        );
        if (res.code !== 0) {
          errors.push(
            `Failed conditional delete of ref '${branch.ref}' at '${branch.oid}': ${res.stderr.trim()}`,
          );
          break;
        }
        branchesRemoved.push(branch.ref);
      }
    }
  } catch (err) {
    // Keep already-collected progress truthful when an inspection error aborts the loop.
    errors.push(`Execution stopped: ${errorMessage(err)}`);
  }

  return {
    ok: errors.length === 0,
    worktrees: {
      removed_this_invocation: worktreesRemoved,
      already_absent: worktreesAbsent,
    },
    branches: {
      removed_this_invocation: branchesRemoved,
      already_absent: branchesAbsent,
    },
    errors,
  };
}

function verifyPostconditions(plan: ValidatedPlan): {
  passed: boolean;
  report: PostconditionReport;
} {
  const state = readCurrentState(plan.repository);
  const allErrors = verifyApprovedState(plan, state, resolveRealPath(process.cwd()), false);
  const remainingBranches = Object.create(null) as Record<string, string>;
  for (const [ref, oid] of state.branches.entries()) {
    remainingBranches[displayName(ref)] = oid;
  }
  const remainingWorktrees = [...state.worktrees.keys()];
  if (!stringRecordEqual(remainingBranches, plan.expected_branches)) {
    allErrors.push("Surviving branch names or OIDs differ from the approved final state");
  }
  if (!setsEqual(remainingWorktrees, plan.expected_worktrees)) {
    allErrors.push("Surviving worktrees differ from the approved final state");
  }
  const passed = allErrors.length === 0;
  return {
    passed,
    report: {
      passed,
      remaining_branches: remainingBranches,
      remaining_worktrees: remainingWorktrees,
      mismatches: allErrors,
    },
  };
}

export function applyPlan(rawPlan: Record<string, unknown>, approvedDigest: string): ApplyReport {
  const callerPath = resolveRealPath(process.cwd());
  const result: ApplyReport = {
    passed: false,
    status: "unknown",
    quiet_workspace_requirement: QUIET_WORKSPACE_REQUIREMENT,
    plan_digest: rawPlan.plan_digest ?? null,
    archive: { status: "none" },
    worktrees: { removed_this_invocation: [], already_absent: [] },
    branches: { removed_this_invocation: [], already_absent: [] },
    errors: [],
  };

  try {
    const validated = validatePlan(rawPlan, approvedDigest);
    if (validated.errors.length > 0 || !validated.plan) {
      result.errors = validated.errors;
      result.status = "preflight_failed";
      return result;
    }
    const plan = validated.plan;

    result.status = "preflight_failed";
    const state = readCurrentState(plan.repository);
    const preflightErrors = verifyApprovedState(plan, state, callerPath, true);
    if (preflightErrors.length > 0) {
      result.errors = preflightErrors;
      return result;
    }

    result.status = "archive_failed";
    const archiveOutcome = ensureArchive(plan, state);
    result.archive = archiveOutcome.report;
    if (!archiveOutcome.ok) {
      result.errors = archiveOutcome.errors;
      return result;
    }

    result.status = "execution_failed";
    const deletionOutcome = executeDeletions(plan, callerPath);
    result.worktrees = deletionOutcome.worktrees;
    result.branches = deletionOutcome.branches;
    if (!deletionOutcome.ok) {
      result.errors = deletionOutcome.errors;
      return result;
    }

    result.status = "postcondition_failed";
    const post = verifyPostconditions(plan);
    result.postcondition = post.report;
    if (!post.passed) {
      result.errors = post.report.mismatches;
      return result;
    }

    result.passed = true;
    result.status = "applied";
    return result;
  } catch (err) {
    result.errors = [errorMessage(err)];
    return result;
  }
}

const USAGE = `Usage:
  cleanup-local-repo.mts plan [options]
  cleanup-local-repo.mts apply --plan <path> --approved-digest <sha256:...>

Plan and apply approved local repository cleanup.

plan options:
  --target-dir <path>          Path to the repository to inspect (default: .).
  --integration-target <ref>   Integration target branch name (default: main).
  --pr-evidence <path>         Path to JSON file containing PR merge evidence.
  --keep-branch <name>         Branch explicitly selected to keep (repeatable).
  --archive-branch <name>      Branch explicitly selected for archive (repeatable).
  --archive-path <path>        Path where archive bundle will be created.
  --out <path>                 File path to write plan JSON output.

apply options:
  --plan <path>                Path to the approved plan JSON file (required).
  --approved-digest <digest>   Exact approved SHA-256 plan digest (required).
`;

function handlePlan(argv: string[]): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        "target-dir": { type: "string", default: "." },
        "integration-target": { type: "string", default: "main" },
        "pr-evidence": { type: "string" },
        "keep-branch": { type: "string", multiple: true, default: [] },
        "archive-branch": { type: "string", multiple: true, default: [] },
        "archive-path": { type: "string" },
        out: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n${USAGE}`);
    return 2;
  }

  const values = parsed.values as {
    "target-dir": string;
    "integration-target": string;
    "pr-evidence"?: string;
    "keep-branch": string[];
    "archive-branch": string[];
    "archive-path"?: string;
    out?: string;
    help: boolean;
  };

  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    const plan = buildPlan({
      targetDir: values["target-dir"],
      integrationTarget: values["integration-target"],
      prEvidencePath: values["pr-evidence"] ?? null,
      keepBranches: values["keep-branch"],
      archiveBranches: values["archive-branch"],
      archivePath: values["archive-path"] ?? null,
    });
    const formatted = JSON.stringify(plan, null, 2);
    if (values.out) {
      writeFileSync(values.out, `${formatted}\n`, "utf8");
    }
    process.stdout.write(`${formatted}\n`);
    return 0;
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify(
        {
          passed: false,
          status: "plan_failed",
          quiet_workspace_requirement: QUIET_WORKSPACE_REQUIREMENT,
          errors: [errorMessage(err)],
        },
        null,
        2,
      )}\n`,
    );
    return 1;
  }
}

function handleApply(argv: string[]): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        plan: { type: "string" },
        "approved-digest": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    process.stderr.write(`${errorMessage(err)}\n${USAGE}`);
    return 2;
  }

  const values = parsed.values as {
    plan?: string;
    "approved-digest"?: string;
    help: boolean;
  };

  if (values.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  if (values.plan === undefined) {
    process.stderr.write(`Missing required option: --plan\n${USAGE}`);
    return 2;
  }
  if (values["approved-digest"] === undefined) {
    process.stderr.write(`Missing required option: --approved-digest\n${USAGE}`);
    return 2;
  }

  const fail = (errors: string[]): number => {
    process.stdout.write(
      `${JSON.stringify(
        {
          passed: false,
          status: "preflight_failed",
          quiet_workspace_requirement: QUIET_WORKSPACE_REQUIREMENT,
          errors,
        },
        null,
        2,
      )}\n`,
    );
    return 1;
  };

  const planPath = values.plan;
  if (!existsSync(planPath) || !isFile(planPath)) {
    return fail([`Plan file not found: ${planPath}`]);
  }

  let rawPlan: Record<string, unknown>;
  try {
    const parsedPlan: unknown = JSON.parse(readFileSync(planPath, "utf8"));
    if (!isObjectMap(parsedPlan)) {
      throw new TypeError("Plan JSON must be an object");
    }
    rawPlan = parsedPlan;
  } catch (err) {
    return fail([`Cannot parse plan JSON: ${errorMessage(err)}`]);
  }

  const report = applyPlan(rawPlan, values["approved-digest"]);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  return report.passed ? 0 : 1;
}

function main(argv: string[]): number {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    if (argv.length === 0) {
      process.stderr.write(`Missing required subcommand (plan or apply)\n${USAGE}`);
      return 2;
    }
    process.stdout.write(USAGE);
    return 0;
  }
  const [subcommand, ...rest] = argv;
  if (subcommand === "plan") {
    return handlePlan(rest);
  }
  if (subcommand === "apply") {
    return handleApply(rest);
  }
  process.stderr.write(`Unknown subcommand: ${subcommand}\n${USAGE}`);
  return 2;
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
