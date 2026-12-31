import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  computeInventoryDelta,
  computeLockDrift,
  computeSkillHash,
  detectDeprecation,
  listUpstreamSkills,
  loadLock,
  loadSnapshot,
  renderDiffMarkdown,
  skillKey,
  type Lock,
  type RepoHead,
  type Snapshot,
  type SnapshotVendor,
} from "./skills-upstream-snapshot.mts";

function withTmp(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "skills-upstream-snapshot-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
}

function vendorOf(source: string, repoDir: string, commit: string, commitDate: string): RepoHead {
  return { source, dir: repoDir, commit, commitDate };
}

function currentVendor(source: string, repoDir: string, commit: string, commitDate: string): SnapshotVendor {
  return {
    source,
    commit,
    commitDate,
    skills: listUpstreamSkills(repoDir),
  };
}

test("computeSkillHash matches skills-lock v2 framing, exclusions, LF normalization, and UTF-8 byte sorting", () => {
  withTmp((base) => {
    const skillDir = join(base, "skills", "a");
    writeTree(base, {
      "skills/a/SKILL.md": "---\r\nname: a\r\n---\r\nBody\r\n",
      "skills/a/B.md": "Upper B sorts before lower a in UTF-8 byte order\n",
      "skills/a/a.md": "Lower a\n",
      "skills/a/metadata.json": '{"ignored":true}\n',
      "skills/a/.git/config": "ignored git metadata\n",
      "skills/a/__pycache__/helper.pyc": "ignored pycache\n",
      "skills/a/__pypackages__/pkg.py": "ignored pypackages\n",
    });

    // Exact expected v2 hash (UTF-8 byte sort: B.md, SKILL.md, a.md; CRLF normalized to LF; metadata.json & excluded dirs omitted)
    const expectedEntries: [string, string][] = [
      ["B.md", "Upper B sorts before lower a in UTF-8 byte order\n"],
      ["SKILL.md", "---\nname: a\n---\nBody\n"],
      ["a.md", "Lower a\n"],
    ];
    const expectedHash = createHash("sha256");
    for (const [rel, body] of expectedEntries) {
      const contentBuf = Buffer.from(body, "utf-8");
      expectedHash.update(Buffer.from(rel, "utf-8"));
      expectedHash.update("\0");
      expectedHash.update(String(contentBuf.length));
      expectedHash.update("\0");
      expectedHash.update(contentBuf);
    }

    const first = computeSkillHash(skillDir);
    assert.equal(first, expectedHash.digest("hex"));
    assert.match(first, /^[0-9a-f]{64}$/);

    // Excluded files/dirs do not affect hash; editing included files does
    writeFileSync(join(skillDir, "metadata.json"), '{"changed":true}\n', "utf8");
    assert.equal(computeSkillHash(skillDir), first);
    writeFileSync(join(skillDir, "a.md"), "Lower a changed\n", "utf8");
    assert.notEqual(computeSkillHash(skillDir), first);
  });

  // Binary files containing NUL bytes must NOT normalize CRLF to LF
  withTmp((base) => {
    const crlfBin = join(base, "crlf");
    const lfBin = join(base, "lf");
    mkdirSync(crlfBin, { recursive: true });
    mkdirSync(lfBin, { recursive: true });
    writeFileSync(join(crlfBin, "bin.dat"), Buffer.from([0x00, 0x0d, 0x0a, 0x41]));
    writeFileSync(join(lfBin, "bin.dat"), Buffer.from([0x00, 0x0a, 0x41]));
    assert.notEqual(computeSkillHash(crlfBin), computeSkillHash(lfBin));
  });

  // Length-delimited framing prevents path/content boundary collisions
  withTmp((base) => {
    writeTree(base, {
      "one/a": "bc",
      "two/ab": "c",
    });
    assert.notEqual(computeSkillHash(join(base, "one")), computeSkillHash(join(base, "two")));
  });

  // Symlinks: valid intra-clone links are hashed; escapes, .git targets, and cycles are skipped safely
  withTmp((base) => {
    const repoRoot = join(base, "repo");
    const skillDir = join(repoRoot, "skills", "s");
    const outsideFile = join(base, "outside.txt");
    writeTree(base, {
      "repo/.git/config": "git internal\n",
      "repo/shared/ref.md": "shared reference\n",
      "repo/skills/s/SKILL.md": "---\nname: s\n---\nBody\n",
      "outside.txt": "secret\n",
    });
    const baseline = computeSkillHash(skillDir);

    // Valid symlink to a sibling file inside the same clone root must be included in the hash
    symlinkSync(join(repoRoot, "shared", "ref.md"), join(skillDir, "shared-ref.md"));
    const withValidLink = computeSkillHash(skillDir);
    assert.notEqual(withValidLink, baseline);

    // Escaping symlink, .git-targeted symlink inside root, and circular symlink must all be skipped
    symlinkSync(outsideFile, join(skillDir, "escape.txt"));
    symlinkSync(join(repoRoot, ".git", "config"), join(skillDir, "git-leak.txt"));
    symlinkSync(skillDir, join(skillDir, "loop"));
    assert.equal(computeSkillHash(skillDir), withValidLink);
  });
});

test("loadLock and loadSnapshot fail closed on version !== 2", () => {
  withTmp((base) => {
    const v1Lock = join(base, "v1-lock.json");
    const v2Lock = join(base, "v2-lock.json");
    writeFileSync(v1Lock, JSON.stringify({ version: 1, skills: {} }), "utf8");
    writeFileSync(v2Lock, JSON.stringify({ version: 2, skills: {} }), "utf8");
    assert.throws(() => loadLock(v1Lock), /version 1 \(expected 2\)/);
    assert.deepEqual(loadLock(v2Lock), { version: 2, skills: {} });

    const v1Snap = join(base, "v1-snap.json");
    const v2Snap = join(base, "v2-snap.json");
    writeFileSync(v1Snap, JSON.stringify({ version: 1, updatedAt: "2026-12-24T00:00:00Z", vendors: [] }), "utf8");
    writeFileSync(v2Snap, JSON.stringify({ version: 2, updatedAt: "2026-12-26T00:00:00Z", vendors: [] }), "utf8");
    assert.throws(() => loadSnapshot(v1Snap), /version 1 \(expected 2\)/);
    assert.equal(loadSnapshot(v2Snap)?.version, 2);
  });
});

test("detectDeprecation reads frontmatter truthy flag or status field, not prose that mentions the topic", () => {
  assert.equal(detectDeprecation("---\nname: x\ndeprecated: true\n---\nBody\n"), true);
  assert.equal(detectDeprecation("---\nname: x\ndeprecated: yes\n---\nBody\n"), true);
  assert.equal(detectDeprecation("---\nname: x\nstatus: deprecated\n---\nBody\n"), true);
  assert.equal(detectDeprecation("---\nname: x\ndescription: Deprecated workflow helper\n---\nBody\n"), false);
  assert.equal(detectDeprecation("---\nname: x\ndescription: Manages deprecation and migration\n---\nBody\n"), false);
  assert.equal(detectDeprecation("---\nname: x\ndescription: Active helper\n---\nBody\n"), false);
  assert.equal(detectDeprecation("---\nname: x\ndeprecated: false\n---\nBody\n"), false);
  assert.equal(detectDeprecation("Body mentioning deprecation in prose only\n"), false);
});

test("listUpstreamSkills walks SKILL.md files, skips .git, and derives names from parent dirs", () => {
  withTmp((repo) => {
    writeTree(repo, {
      "skills/engineering/alpha/SKILL.md": "---\nname: alpha\n---\nBody\n",
      "skills/beta/SKILL.md": "---\nname: beta\n---\nBody\n",
      "docs/templates/template/SKILL.md": "---\nname: template\n---\nBody\n",
      ".git/vendor-scan-bait/SKILL.md": "---\nname: bait\n---\nBody\n",
      "README.md": "readme\n",
    });
    const skills = listUpstreamSkills(repo);
    assert.deepEqual(
      skills.map((skill) => skill.path),
      ["docs/templates/template/SKILL.md", "skills/beta/SKILL.md", "skills/engineering/alpha/SKILL.md"],
    );
    assert.deepEqual(
      skills.map((skill) => skill.name),
      ["template", "beta", "alpha"],
    );
    assert.equal(skills.every((skill) => !skill.deprecated), true);
  });
});

test("computeInventoryDelta reports added, removed, renamed, hash-changed, and deprecated skills", () => {
  withTmp((base) => {
    const mkSkill = (name: string, path: string, hash: string, deprecated = false) => ({ name, path, hash, deprecated });
    const previous: Snapshot = {
      version: 2,
      updatedAt: "2026-12-14T09:00:00.000Z",
      vendors: [
        {
          source: "vendor/one",
          commit: "aaa1111",
          commitDate: "2026-12-14",
          skills: [
            mkSkill("kept", "skills/kept/SKILL.md", "h_kept"),
            mkSkill("gone", "skills/gone/SKILL.md", "h_renamed_source"),
            mkSkill("old-unpinned", "skills/unpinned/SKILL.md", "h_old_unpinned"),
            mkSkill("pinned-stable", "skills/pinned/SKILL.md", "h_old_pinned"),
            mkSkill("will-deprecate", "skills/dep/SKILL.md", "h_dep", false),
          ],
        },
      ],
    };
    const current: SnapshotVendor[] = [
      {
        source: "vendor/one",
        commit: "bbb2222",
        commitDate: "2026-12-21",
        skills: [
          mkSkill("kept", "skills/kept/SKILL.md", "h_kept"),
          mkSkill("new-name", "skills/renamed/SKILL.md", "h_renamed_source"),
          mkSkill("new-skill", "skills/new/SKILL.md", "h_new"),
          mkSkill("old-unpinned", "skills/unpinned/SKILL.md", "h_new_unpinned"),
          mkSkill("pinned-stable", "skills/pinned/SKILL.md", "h_new_pinned"),
          mkSkill("will-deprecate", "skills/dep/SKILL.md", "h_dep", true),
        ],
      },
    ];

    const unpinnedDelta = computeInventoryDelta(previous, current);
    assert.deepEqual(unpinnedDelta.added.map((a) => a.skill.path), ["skills/new/SKILL.md"]);
    assert.deepEqual(unpinnedDelta.removed, []);
    assert.deepEqual(
      unpinnedDelta.renames.map((r) => ({ from: r.from.path, to: r.to.path })),
      [{ from: "skills/gone/SKILL.md", to: "skills/renamed/SKILL.md" }],
    );
    assert.deepEqual(
      unpinnedDelta.hashChanged.map((h) => h.after.path),
      ["skills/unpinned/SKILL.md", "skills/pinned/SKILL.md"],
    );
    assert.deepEqual(unpinnedDelta.deprecated.map((d) => d.skill.path), ["skills/dep/SKILL.md"]);
    assert.deepEqual(unpinnedDelta.headMoved, [{ source: "vendor/one", from: "aaa1111", to: "bbb2222" }]);

    const pinnedDelta = computeInventoryDelta(
      previous,
      current,
      new Set([skillKey("vendor/one", "skills/pinned/SKILL.md")]),
    );
    assert.deepEqual(pinnedDelta.added.map((a) => a.skill.path), ["skills/new/SKILL.md"]);
    assert.deepEqual(pinnedDelta.removed, []);
    assert.deepEqual(pinnedDelta.hashChanged.map((h) => h.after.path), ["skills/unpinned/SKILL.md"]);
  });
});

test("computeInventoryDelta treats a first-ever run as fully added and keeps vendor order stable", () => {
  const current: SnapshotVendor[] = [
    { source: "vendor/two", commit: "c3", commitDate: "2026-12-21", skills: [{ name: "b", path: "skills/b/SKILL.md", hash: "h_b", deprecated: false }] },
    { source: "vendor/one", commit: "c1", commitDate: "2026-12-21", skills: [{ name: "a", path: "skills/a/SKILL.md", hash: "h_a", deprecated: false }] },
  ];
  const delta = computeInventoryDelta(null, current);
  assert.deepEqual(delta.added.map((a) => a.source), ["vendor/two", "vendor/one"]);
  assert.equal(delta.removed.length, 0);
  assert.equal(delta.renames.length, 0);
});

test("computeLockDrift flags hash changes and missing upstream skills against the live inventory", () => {
  const lock: Lock = {
    version: 2,
    skills: {
      fresh: { source: "vendor/one", sourceType: "github", skillPath: "skills/kept/SKILL.md", computedHash: "h_kept" },
      drifted: { source: "vendor/one", sourceType: "github", skillPath: "skills/unpinned/SKILL.md", computedHash: "h_old_unpinned" },
      deleted: { source: "vendor/one", sourceType: "github", skillPath: "skills/vaporized/SKILL.md", computedHash: "h_vaporized" },
      local: { source: "local", sourceType: "local", skillPath: "skills/local/SKILL.md", computedHash: "h_local" },
    },
  };
  const current: SnapshotVendor[] = [
    {
      source: "vendor/one",
      commit: "c1",
      commitDate: "2026-12-21",
      skills: [
        { name: "fresh", path: "skills/kept/SKILL.md", hash: "h_kept", deprecated: false },
        { name: "unpinned", path: "skills/unpinned/SKILL.md", hash: "h_new_unpinned", deprecated: false },
      ],
    },
  ];
  const findings = computeLockDrift(lock, current);
  assert.deepEqual(
    findings.map((f) => ({ name: f.name, status: f.status })),
    [
      { name: "deleted", status: "missing upstream" },
      { name: "drifted", status: "hash changed" },
    ],
  );
  const clean = computeLockDrift(
    { version: 2, skills: { fresh: { source: "vendor/one", sourceType: "github", skillPath: "skills/kept/SKILL.md", computedHash: "h_kept" } } },
    current,
  );
  assert.deepEqual(clean, []);
});

test("computeInventoryDelta flags renames with edited content via same-name pairing and reports missing vendors", () => {
  const previous: Snapshot = {
    version: 2,
    updatedAt: "2026-12-14T09:00:00.000Z",
    vendors: [
      {
        source: "vendor/one",
        commit: "aaa1111",
        commitDate: "2026-12-14",
        skills: [
          { name: "alpha", path: "skills/old/alpha/SKILL.md", hash: "h_old_alpha", deprecated: false },
          { name: "beta", path: "skills/beta/SKILL.md", hash: "h_beta", deprecated: false },
        ],
      },
      { source: "vendor/gone", commit: "ggg1111", commitDate: "2026-12-14", skills: [] },
    ],
  };
  const current: SnapshotVendor[] = [
    {
      source: "vendor/one",
      commit: "aaa1111",
      commitDate: "2026-12-14",
      skills: [{ name: "alpha", path: "skills/new/alpha/SKILL.md", hash: "h_new_alpha", deprecated: false }],
    },
  ];
  const delta = computeInventoryDelta(previous, current);
  assert.deepEqual(delta.renames, [
    { source: "vendor/one", from: previous.vendors[0].skills[0], to: current[0].skills[0], edited: true },
  ]);
  assert.deepEqual(delta.added, []);
  assert.deepEqual(delta.removed, [{ source: "vendor/one", skill: previous.vendors[0].skills[1] }]);
  assert.deepEqual(delta.missingVendors, ["vendor/gone"]);
});

test("renderDiffMarkdown keeps tip movement informational: PASS on a head-moved-only week, FINDINGS on real deltas", () => {
  const empty: SnapshotVendor[] = [];
  // Head moved, nothing else changed: informational, not a finding.
  const tipMovedOnly = renderDiffMarkdown({
    generatedAt: "2026-12-24T10:00:00.000Z",
    lockDrift: [],
    delta: computeInventoryDelta(
      {
        version: 2,
        updatedAt: "2026-12-14T09:00:00.000Z",
        vendors: [{ source: "vendor/one", commit: "c0", commitDate: "2026-12-14", skills: [{ name: "a", path: "skills/a/SKILL.md", hash: "h_a", deprecated: false }] }],
      },
      [{ source: "vendor/one", commit: "c1", commitDate: "2026-12-21", skills: [{ name: "a", path: "skills/a/SKILL.md", hash: "h_a", deprecated: false }] }],
    ),
    current: [{ source: "vendor/one", commit: "c1", commitDate: "2026-12-21", skills: [{ name: "a", path: "skills/a/SKILL.md", hash: "h_a", deprecated: false }] }],
    pinnedCount: 1,
  });
  assert.match(tipMovedOnly, /PASS: 0 finding/);
  assert.match(tipMovedOnly, /## Vendor tips \(informational/);
  assert.match(tipMovedOnly, /informational: head movement is not a finding/);

  const clean = renderDiffMarkdown({
    generatedAt: "2026-12-24T10:00:00.000Z",
    lockDrift: [],
    delta: {
      added: [],
      removed: [],
      renames: [],
      hashChanged: [],
      deprecated: [],
      headMoved: [],
      missingVendors: [],
    },
    current: empty,
    pinnedCount: 0,
  });
  assert.match(clean, /PASS: 0 finding/);

  const editedRename = renderDiffMarkdown({
    generatedAt: "2026-12-24T10:00:00.000Z",
    lockDrift: [],
    delta: {
      added: [],
      removed: [],
      renames: [
        {
          source: "vendor/one",
          from: { name: "alpha", path: "skills/old/alpha/SKILL.md", hash: "h_old", deprecated: false },
          to: { name: "alpha", path: "skills/new/alpha/SKILL.md", hash: "h_new", deprecated: false },
          edited: true,
        },
      ],
      hashChanged: [],
      deprecated: [],
      headMoved: [],
      missingVendors: ["vendor/gone"],
    },
    current: [],
    pinnedCount: 0,
  });
  assert.match(editedRename, /same name, content changed/);
  assert.match(editedRename, /`vendor\/gone`/);
  assert.match(editedRename, /FINDINGS: 2 finding/);
});

test("listUpstreamSkills matches a live-shaped vendor checkout end to end", () => {
  withTmp((repo) => {
    writeTree(repo, {
      "skills/alpha/SKILL.md": "---\nname: alpha\n---\nBody\n",
      "skills/beta/SKILL.md": "---\nname: beta\n---\nDeprecated helper\n",
      "skills/beta/assets/extra.md": "extra file shifts the hash\n",
    });
    const head = vendorOf("vendor/one", repo, "deadbeef1", "2026-12-21");
    const snapshot: Snapshot = {
      version: 2,
      updatedAt: "2026-12-14T09:00:00.000Z",
      vendors: [currentVendor(head.source, head.dir, "cafe0002", "2026-12-14")],
    };
    const after = currentVendor(head.source, head.dir, head.commit, head.commitDate);
    const delta = computeInventoryDelta(snapshot, [after]);
    assert.deepEqual(delta.headMoved, [{ source: "vendor/one", from: "cafe0002", to: "deadbeef1" }]);
    assert.equal(delta.added.length, 0);
    assert.equal(delta.removed.length, 0);
  });
});
