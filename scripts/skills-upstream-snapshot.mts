#!/usr/bin/env node
/**
 * scripts/skills-upstream-snapshot.mts — upstream skills inventory snapshot plus
 * read-only drift and inventory diff for the weekly agent environment review.
 *
 * Layer 1 (CI sensor, read-only): `diff` never writes repository state. It
 * clones each pinned vendor at its default-branch tip and reports, to stdout
 * (and to a run summary with --summary):
 *   (a) skills-lock.json pinned hashes vs the live upstream tip,
 *   (b) the committed skills-upstream-snapshot.json inventory vs the live tip:
 *       added, removed, renamed (identical hash reappearing at a new path),
 *       and hash-changed unpinned skills, plus upstream deprecation markers,
 *   (c) vendor head movement since the snapshot was last refreshed.
 * Findings are informational and never fail the run; only operational
 * failures (missing snapshot, unreachable vendor) exit non-zero.
 *
 * Layer 2 (local review session): after the weekly review adjudicates the
 * findings, `refresh` regenerates skills-upstream-snapshot.json and the
 * review commits it inside its normal approval-gated commit. CI never
 * refreshes the snapshot and holds no write permission beyond contents: read.
 *
 * Mergers are not mechanically provable: a removed skill with no identical
 * successor is reported as removed (rename, merge, or deletion) and the
 * reviewer disambiguates against upstream deprecation markers and the vendor
 * changelog. The reviewer filters newly added skills against the exclusion
 * section in docs/agents/skills-map.md; there is deliberately no machine
 * ignore list.
 *
 * Usage: node scripts/skills-upstream-snapshot.mts <refresh|diff> [--json] [--summary <file>]
 * Runs natively on Node 26 LTS (compatible with Node 22+; no dependencies).
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export type UpstreamSkill = {
  name: string;
  path: string;
  hash: string;
  deprecated: boolean;
};

export type SnapshotVendor = {
  source: string;
  commit: string;
  commitDate: string;
  skills: UpstreamSkill[];
};

export type Snapshot = {
  version: number;
  updatedAt: string;
  vendors: SnapshotVendor[];
};

export type LockSkill = {
  source: string;
  sourceType: string;
  skillPath: string;
  computedHash?: string;
};

export type Lock = {
  version: number;
  skills: Record<string, LockSkill>;
};

export type LockDriftFinding = {
  name: string;
  source: string;
  skillPath: string;
  status: "missing upstream" | "hash changed";
  pinned: string;
  upstream: string;
};

export type InventoryDelta = {
  added: { source: string; skill: UpstreamSkill }[];
  removed: { source: string; skill: UpstreamSkill }[];
  renames: { source: string; from: UpstreamSkill; to: UpstreamSkill; edited?: boolean }[];
  hashChanged: { source: string; before: UpstreamSkill; after: UpstreamSkill }[];
  deprecated: { source: string; skill: UpstreamSkill }[];
  headMoved: { source: string; from: string; to: string }[];
  missingVendors: string[];
};

export type RepoHead = {
  source: string;
  dir: string;
  commit: string;
  commitDate: string;
};

const SNAPSHOT_VERSION = 2;
const EXPECTED_LOCK_VERSION = 2;
const EXCLUDE_FILES = new Set(["metadata.json"]);
const EXCLUDE_DIRS = new Set([".git", "__pycache__", "__pypackages__"]);
const DEPRECATED_FRONTMATTER_RE = /^deprecated\s*:\s*(?:true|yes)\s*$/mi;
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---/;

function isExcluded(name: string, isDirectory = false): boolean {
  return EXCLUDE_FILES.has(name) || (isDirectory && EXCLUDE_DIRS.has(name));
}

function normalizeLineEndings(content: Buffer): Buffer {
  if (content.includes(0) || !content.includes("\r\n")) return content;
  return Buffer.from(content.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

function findCloneRoot(startDir: string): string | null {
  let current = realpathSync(startDir);
  while (true) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isAllowedLinkTarget(root: string, target: string): boolean {
  if (target !== root && !target.startsWith(root + sep)) return false;
  return !relative(root, target)
    .split(sep)
    .some((part) => part.toLowerCase() === ".git");
}

function collectSkillFiles(
  dir: string,
  realDir: string,
  prefix: string,
  root: string,
  ancestors: Set<string>,
  results: { path: Buffer; content: Buffer }[],
): void {
  if (ancestors.has(realDir)) return;
  const branch = new Set(ancestors);
  branch.add(realDir);

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (isExcluded(entry.name, entry.isDirectory())) continue;
    const fullPath = join(dir, entry.name);
    const relativePath = prefix + entry.name;
    let isDirectory = entry.isDirectory();
    let childRealPath: string | undefined;

    if (entry.isSymbolicLink()) {
      let target: string;
      try {
        target = realpathSync(fullPath);
      } catch {
        continue;
      }
      if (!isAllowedLinkTarget(root, target)) continue;
      const targetStat = statSync(target);
      isDirectory = targetStat.isDirectory();
      if (!isDirectory && !targetStat.isFile()) continue;
      if (isDirectory && isExcluded(entry.name, true)) continue;
      childRealPath = target;
    } else if (!isDirectory && !entry.isFile()) {
      continue;
    }

    if (isDirectory) {
      collectSkillFiles(fullPath, childRealPath ?? join(realDir, entry.name), `${relativePath}/`, root, branch, results);
    } else {
      results.push({
        path: Buffer.from(relativePath.split("\\").join("/"), "utf-8"),
        content: normalizeLineEndings(readFileSync(fullPath)),
      });
    }
  }
}

/** Deterministic skills-lock v2 content hash of a skill directory (length-delimited UTF-8 paths + LF-normalized bytes). */
export function computeSkillHash(skillDir: string): string {
  const realSkillDir = realpathSync(skillDir);
  const root = findCloneRoot(realSkillDir) ?? realSkillDir;
  const entries: { path: Buffer; content: Buffer }[] = [];
  collectSkillFiles(skillDir, realSkillDir, "", root, new Set(), entries);
  entries.sort((a, b) => Buffer.compare(a.path, b.path));

  const hash = createHash("sha256");
  for (const { path, content } of entries) {
    hash.update(path);
    hash.update("\0");
    hash.update(String(content.length));
    hash.update("\0");
    hash.update(content);
  }
  return hash.digest("hex");
}

/** Conservative deprecation marker: frontmatter `deprecated: true|yes` or a `status:` field marking deprecation. Prose that merely mentions deprecation (a description like "Manages deprecation and migration") is not a marker. */
export function detectDeprecation(content: string): boolean {
  const frontmatter = FRONTMATTER_RE.exec(content)?.[1] ?? "";
  if (DEPRECATED_FRONTMATTER_RE.test(frontmatter)) return true;
  return /^status\s*:\s*.*deprecat/im.test(frontmatter);
}

function skillNameFromSkillMdPath(skillMdPath: string): string {
  const normalized = skillMdPath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts[parts.length - 2] ?? normalized;
}

/** Every SKILL.md under a vendor checkout, keyed by its SKILL.md path. */
export function listUpstreamSkills(repoDir: string): UpstreamSkill[] {
  const skills: UpstreamSkill[] = [];
  const stack = [repoDir];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === ".git") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.name === "SKILL.md") {
        const rel = relative(repoDir, full).replace(/\\/g, "/");
        const content = readFileSync(full, "utf8");
        skills.push({
          name: skillNameFromSkillMdPath(rel),
          path: rel,
          hash: computeSkillHash(dirname(full)),
          deprecated: detectDeprecation(content),
        });
      }
    }
  }
  return skills.sort((a, b) => a.path.localeCompare(b.path));
}

/** Live vendor inventory straight from a cloned checkout. */
export function currentVendors(repos: RepoHead[]): SnapshotVendor[] {
  return repos.map((repo) => ({
    source: repo.source,
    commit: repo.commit,
    commitDate: repo.commitDate,
    skills: listUpstreamSkills(repo.dir),
  }));
}

function buildSnapshotFromRepos(repos: RepoHead[]): Snapshot {
  return {
    version: SNAPSHOT_VERSION,
    updatedAt: new Date().toISOString(),
    vendors: [...currentVendors(repos)].sort((a, b) => a.source.localeCompare(b.source)),
  };
}

/** Stable key for one skill within one vendor. Exported so tests and tooling never hand-build the separator. */
export function skillKey(source: string, path: string): string {
  return `${source}\u0000${path}`;
}

/**
 * Diff one vendor inventory (as built from a live checkout) against the
 * committed snapshot. Renames are detected inside a vendor when a removed
 * skill's exact hash reappears on an added skill. Unpinned hash changes are
 * reported; pinned ones are covered by the lock drift table instead.
 */
export function computeInventoryDelta(
  prev: Snapshot | null,
  current: SnapshotVendor[],
  pinnedKeys: Set<string> = new Set(),
): InventoryDelta {
  const delta: InventoryDelta = {
    added: [],
    removed: [],
    renames: [],
    hashChanged: [],
    deprecated: [],
    headMoved: [],
    missingVendors: [],
  };
  const prevVendors = new Map((prev?.vendors ?? []).map((vendor) => [vendor.source, vendor]));

  for (const [source] of prevVendors) {
    if (!current.some((vendor) => vendor.source === source)) {
      delta.missingVendors.push(source);
    }
  }

  for (const vendor of current) {
    const previous = prevVendors.get(vendor.source);
    if (!previous) {
      delta.added.push(...vendor.skills.map((skill) => ({ source: vendor.source, skill })));
      continue;
    }
    if (previous.commit !== vendor.commit) {
      delta.headMoved.push({ source: vendor.source, from: previous.commit, to: vendor.commit });
    }
    const prevByPath = new Map(previous.skills.map((skill) => [skill.path, skill]));
    const currByPath = new Map(vendor.skills.map((skill) => [skill.path, skill]));
    const claimedAdded = new Set<string>();
    const vendorAdded: { source: string; skill: UpstreamSkill }[] = [];

    for (const skill of vendor.skills) {
      const before = prevByPath.get(skill.path);
      if (!before) {
        vendorAdded.push({ source: vendor.source, skill });
        continue;
      }
      if (before.hash !== skill.hash && !pinnedKeys.has(skillKey(vendor.source, skill.path))) {
        delta.hashChanged.push({ source: vendor.source, before, after: skill });
      }
    }

    for (const skill of previous.skills) {
      if (currByPath.has(skill.path)) continue;
      const hashMatch = vendor.skills
        .filter((candidate) => candidate.hash === skill.hash && !prevByPath.has(candidate.path))
        .sort((a, b) => a.path.localeCompare(b.path))[0];
      const nameMatch = vendorAdded.find(
        (candidate) => !claimedAdded.has(candidate.skill.path) && candidate.skill.name === skill.name,
      );
      if (hashMatch && !claimedAdded.has(hashMatch.path)) {
        claimedAdded.add(hashMatch.path);
        delta.renames.push({ source: vendor.source, from: skill, to: hashMatch });
      } else if (nameMatch) {
        claimedAdded.add(nameMatch.skill.path);
        delta.renames.push({ source: vendor.source, from: skill, to: nameMatch.skill, edited: true });
      } else {
        delta.removed.push({ source: vendor.source, skill });
      }
    }
    delta.added.push(...vendorAdded.filter((entry) => !claimedAdded.has(entry.skill.path)));

    for (const skill of vendor.skills) {
      if (skill.deprecated && !prevByPath.get(skill.path)?.deprecated) {
        delta.deprecated.push({ source: vendor.source, skill });
      }
    }
  }

  return delta;
}

/** Pinned lock entries vs the live upstream inventory (path-keyed per vendor). */
export function computeLockDrift(lock: Lock, current: SnapshotVendor[]): LockDriftFinding[] {
  const findings: LockDriftFinding[] = [];
  const upstreamBySource = new Map(current.map((vendor) => [vendor.source, new Map(vendor.skills.map((skill) => [skill.path, skill]))]));
  const finding = (
    name: string,
    entry: LockSkill,
    status: LockDriftFinding["status"],
    upstream: string,
  ): LockDriftFinding => ({
    name,
    source: entry.source,
    skillPath: entry.skillPath,
    status,
    pinned: (entry.computedHash ?? "").slice(0, 12),
    upstream,
  });
  for (const name of Object.keys(lock.skills).sort()) {
    const entry = lock.skills[name];
    if (entry.sourceType !== "github") continue;
    const vendor = upstreamBySource.get(entry.source);
    const upstream = vendor?.get(entry.skillPath);
    if (!upstream) {
      findings.push(finding(name, entry, "missing upstream", "missing"));
      continue;
    }
    if (upstream.hash !== entry.computedHash) {
      findings.push(finding(name, entry, "hash changed", upstream.hash.slice(0, 12)));
    }
  }
  return findings;
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function renderDiffMarkdown(input: {
  generatedAt: string;
  lockDrift: LockDriftFinding[];
  delta: InventoryDelta;
  current: SnapshotVendor[];
  pinnedCount: number;
}): string {
  const { generatedAt, lockDrift, delta, current, pinnedCount } = input;
  const lines: string[] = [];
  // Tip movement is informational only: vendor heads advance almost every week
  // while nothing review-relevant changes, so counting it would make a quiet
  // week unreachable. Missing vendors ARE findings (the snapshot went stale or
  // the lock dropped a vendor).
  const totalFindings =
    lockDrift.length +
    delta.added.length +
    delta.removed.length +
    delta.renames.length +
    delta.hashChanged.length +
    delta.deprecated.length +
    delta.missingVendors.length;

  lines.push(`# Skills upstream report`, "");
  lines.push(
    `${totalFindings === 0 ? "PASS" : "FINDINGS"}: ${totalFindings} finding(s) across ${current.length} vendor(s), ${pinnedCount} pinned skill(s). Read-only check; nobody is pinged. Reviewed in the weekly agent environment review.`,
    "",
  );

  lines.push(`## Pinned drift (skills-lock.json vs upstream tip)`, "");
  if (lockDrift.length === 0) {
    lines.push(`None. All ${pinnedCount} pinned skill(s) match their upstream tip.`, "");
  } else {
    lines.push("| Skill | Vendor | Status | Pinned hash | Upstream hash |", "|---|---|---|---|---|");
    for (const d of lockDrift) {
      lines.push(`| \`${d.name}\` | \`${d.source}\` | ${d.status} | \`${d.pinned}\` | \`${d.upstream}\` |`);
    }
    lines.push("");
  }

  lines.push(`## Upstream changes since the last snapshot`, "");
  const sections: [string, () => string[]][] = [
    [
      "Added skills (full list; the reviewer filters against the exclusion section in docs/agents/skills-map.md)",
      () => delta.added.map((a) => `- \`${a.source}\`: \`${a.skill.path}\``),
    ],
    [
      "Removed skills (rename, merge, or deletion; no identical successor found)",
      () => delta.removed.map((r) => `- \`${r.source}\`: \`${r.skill.path}\``),
    ],
    [
      "Renames (identical hash at a new path, or same name at a new path with changed content: rename or replacement)",
      () =>
        delta.renames.map((r) =>
          r.edited
            ? `- \`${r.source}\`: \`${r.from.path}\` -> \`${r.to.path}\` (same name, content changed: rename or replacement)`
            : `- \`${r.source}\`: \`${r.from.path}\` -> \`${r.to.path}\``,
        ),
    ],
    [
      "Unpinned hash changes (upstream rewrote a skill we chose not to install)",
      () => delta.hashChanged.map((h) => `- \`${h.source}\`: \`${h.after.path}\` (\`${h.before.hash.slice(0, 12)}\` -> \`${h.after.hash.slice(0, 12)}\`)`),
    ],
    [
      "Deprecation markers in upstream SKILL.md frontmatter (deprecated flag or status field)",
      () => delta.deprecated.map((d) => `- \`${d.source}\`: \`${d.skill.path}\``),
    ],
  ];
  for (const [title, render] of sections) {
    const entries = render();
    lines.push(`### ${title}`, "");
    lines.push(...(entries.length > 0 ? entries : ["None."]), "");
  }

  lines.push(`## Vendor tips (informational: head movement is not a finding)`, "");
  for (const vendor of current) {
    lines.push(`- \`${vendor.source}\` @ \`${shortSha(vendor.commit)}\` (${vendor.commitDate})`);
  }
  for (const source of delta.missingVendors) {
    lines.push(`- \`${source}\`: recorded in the snapshot but absent from this run (no longer pinned in the lock, or the clone failed).`);
  }
  lines.push("", `## Next steps`, "");
  lines.push(
    `1. Run the weekly agent environment review checklist (docs/agents/environment-review.md) locally.`,
    `2. After adjudication, refresh the snapshot: \`node scripts/skills-upstream-snapshot.mts refresh\` and commit it in the review's approval-gated commit.`,
    "",
    `_Report generated ${generatedAt} by scripts/skills-upstream-snapshot.mts (read-only)._`,
    "",
  );
  return lines.join("\n");
}

function cloneVendor(source: string, rootDir: string): RepoHead {
  const dest = join(rootDir, source.replace("/", "__"));
  execFileSync("git", ["clone", "--quiet", "--depth", "1", "--branch", "main", `https://github.com/${source}.git`, dest], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const commit = execFileSync("git", ["-C", dest, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const commitDate = execFileSync("git", ["-C", dest, "show", "-s", "--format=%cs", "HEAD"], { encoding: "utf8" }).trim();
  return { source, dir: dest, commit, commitDate };
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function loadLock(lockPath: string): Lock {
  const lock = readJson<Partial<Lock>>(lockPath);
  if (lock.version !== EXPECTED_LOCK_VERSION) {
    throw new Error(
      `skills lock '${lockPath}' has version ${String(lock.version)} (expected ${EXPECTED_LOCK_VERSION}); run 'npx skills update' to migrate to lock version ${EXPECTED_LOCK_VERSION}`,
    );
  }
  if (!lock.skills || typeof lock.skills !== "object") {
    throw new Error(`skills lock '${lockPath}' has no skills object`);
  }
  return lock as Lock;
}

export function loadSnapshot(snapshotPath: string): Snapshot | null {
  if (!existsSync(snapshotPath)) return null;
  const snapshot = readJson<Partial<Snapshot>>(snapshotPath);
  if (snapshot.version !== SNAPSHOT_VERSION) {
    throw new Error(
      `skills snapshot '${snapshotPath}' has version ${String(snapshot.version)} (expected ${SNAPSHOT_VERSION}); run 'node scripts/skills-upstream-snapshot.mts refresh' to regenerate it`,
    );
  }
  return snapshot as Snapshot;
}

function lockSources(lock: Lock): string[] {
  return [...new Set(Object.values(lock.skills).filter((entry) => entry.sourceType === "github").map((entry) => entry.source))].sort();
}

function pinnedKeys(lock: Lock): Set<string> {
  const keys = new Set<string>();
  for (const entry of Object.values(lock.skills)) {
    if (entry.sourceType === "github") keys.add(skillKey(entry.source, entry.skillPath));
  }
  return keys;
}

function parseArgs(argv: string[]): { mode?: string; json: boolean; summary?: string } {
  const parsed: { mode?: string; json: boolean; summary?: string } = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") parsed.json = true;
    else if (arg === "--summary") parsed.summary = argv[++i];
    else if (!arg.startsWith("--")) parsed.mode = arg;
    else throw new Error(`unknown flag '${arg}'`);
  }
  return parsed;
}

function isDirectInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    return statSync(process.argv[1]).isFile() && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = resolve(scriptDir, "..");
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`skills-upstream-snapshot FAILED: ${error instanceof Error ? error.message : String(error)}`);
    console.error(`Usage: node scripts/skills-upstream-snapshot.mts <refresh|diff> [--json] [--summary <file>]`);
    process.exit(1);
  }
  if (parsed.mode !== "refresh" && parsed.mode !== "diff") {
    console.error("skills-upstream-snapshot FAILED: pass a mode: refresh or diff.");
    process.exit(1);
  }
  const lockPath = join(rootDir, "skills-lock.json");
  const snapshotPath = join(rootDir, "skills-upstream-snapshot.json");

  const lock = loadLock(lockPath);
  const sources = lockSources(lock);
  if (sources.length === 0) {
    console.error("skills-upstream-snapshot FAILED: no github sources pinned in the lock.");
    process.exit(1);
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), "skills-upstream-snapshot-"));
  let repos: RepoHead[];
  try {
    repos = sources.map((source) => cloneVendor(source, tmpRoot));
  } catch (error) {
    rmSync(tmpRoot, { recursive: true, force: true });
    console.error(`skills-upstream-snapshot FAILED: vendor clone failed (${error instanceof Error ? error.message : String(error)}).`);
    process.exit(1);
  }

  try {
    if (parsed.mode === "refresh") {
      const snapshot = buildSnapshotFromRepos(repos);
      writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
      const skillCount = snapshot.vendors.reduce((sum, vendor) => sum + vendor.skills.length, 0);
      console.log(`skills-upstream-snapshot REFRESH: wrote ${snapshotPath}`);
      console.log(`  ${snapshot.vendors.length} vendor(s), ${skillCount} upstream skill(s):`);
      for (const vendor of snapshot.vendors) {
        console.log(`  - ${vendor.source} @ ${shortSha(vendor.commit)} (${vendor.commitDate}): ${vendor.skills.length} skill(s)`);
      }
      console.log(`  Commit this file in the review's approval-gated commit.`);
      return;
    }

    const previous = loadSnapshot(snapshotPath);
    if (!previous) {
      console.error(`skills-upstream-snapshot FAILED: ${snapshotPath} not found. Run 'node scripts/skills-upstream-snapshot.mts refresh' once to seed it.`);
      process.exit(1);
    }
    const current = currentVendors(repos);
    const lockDrift = computeLockDrift(lock, current);
    const delta = computeInventoryDelta(previous, current, pinnedKeys(lock));
    const pinnedCount = Object.values(lock.skills).filter((entry) => entry.sourceType === "github").length;

    if (parsed.json) {
      const payload = JSON.stringify({ generatedAt: new Date().toISOString(), lockDrift, delta, current }, null, 2);
      console.log(payload);
      if (parsed.summary) {
        mkdirSync(dirname(parsed.summary), { recursive: true });
        appendFileSync(parsed.summary, `${payload}\n`, "utf8");
      }
    } else {
      const markdown = renderDiffMarkdown({
        generatedAt: new Date().toISOString(),
        lockDrift,
        delta,
        current,
        pinnedCount,
      });
      console.log(markdown);
      if (parsed.summary) {
        mkdirSync(dirname(parsed.summary), { recursive: true });
        appendFileSync(parsed.summary, markdown, "utf8");
      }
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

if (isDirectInvocation()) {
  main();
}
