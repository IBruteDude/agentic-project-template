import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildFileDiff,
  buildGitDiffs,
  buildProposalDiffs,
  diffLines,
  diffWords,
  renderHtml,
  renderMarkdown,
  summarizeDiffs,
  type ProposalEntry,
} from "./diff-preview.mts";

test("diffWords isolates a single inserted sentence inside a long single-line paragraph", () => {
  const before =
    "Before running `code-review` or reviewing a PR/diff, read `docs/agents/code-review.md` for severity taxonomy. Before running `implement-spec`, read `docs/agents/implement-spec.md` for ownership checks.";
  const inserted =
    "Before running `to-spec` or `to-tickets`, read `docs/agents/to-spec.md` for the Delivery Index gate. ";
  const after =
    "Before running `code-review` or reviewing a PR/diff, read `docs/agents/code-review.md` for severity taxonomy. " +
    inserted +
    "Before running `implement-spec`, read `docs/agents/implement-spec.md` for ownership checks.";

  const spans = diffWords(before, after);
  assert.equal(
    spans.filter((s) => s.kind !== "ins").map((s) => s.text).join(""),
    before,
    "non-insert spans must reconstruct the original text exactly",
  );
  assert.equal(
    spans.filter((s) => s.kind !== "del").map((s) => s.text).join(""),
    after,
    "non-delete spans must reconstruct the new text exactly",
  );
  const delSpans = spans.filter((s) => s.kind === "del");
  const insSpans = spans.filter((s) => s.kind === "ins");
  assert.equal(delSpans.length, 0, "pure sentence insertion must produce zero deleted spans");
  assert.equal(insSpans.length, 1, "pure sentence insertion must stay one contiguous inserted span");
  assert.equal(insSpans[0]?.text.trim(), inserted.trim());
});

test("diffWords highlights only changed words on a small in-sentence replacement", () => {
  const before = "Read `docs/agents/to-spec.md` for per-ticket pointers and slice-embedded invariants.";
  const after = "Read `docs/agents/to-spec.md` for ticket-level pointers and slice-embedded invariants.";

  const spans = diffWords(before, after);
  assert.equal(spans.filter((s) => s.kind !== "ins").map((s) => s.text).join(""), before);
  assert.equal(spans.filter((s) => s.kind !== "del").map((s) => s.text).join(""), after);

  const dels = spans.filter((s) => s.kind === "del").map((s) => s.text);
  const inss = spans.filter((s) => s.kind === "ins").map((s) => s.text);
  assert.deepEqual(dels, ["per-ticket"]);
  assert.deepEqual(inss, ["ticket-level"]);
});

test("diffLines pairs similar modified lines into inline word-diffs while keeping unrelated deletions separate", () => {
  const before = [
    "node scripts/inspect-workspace.mts \\",
    '  --expected-clean \\',
    '  --expected-retained-branch "$retained_branch:$retained_oid" \\',
    "  --expected-worktree-count 1",
    "```",
  ].join("\n");
  const after = [
    "node scripts/inspect-workspace.mts \\",
    '  --expected-clean \\',
    '  --expected-retained-branch "origin/$retained_branch:$retained_oid"',
    "```",
  ].join("\n");

  const hunks = diffLines(before, after);
  assert.equal(hunks.length, 1);
  const rows = hunks[0]!.rows;
  const inlineRows = rows.filter((r) => r.kind === "inline");
  const delRows = rows.filter((r) => r.kind === "del");
  assert.equal(inlineRows.length, 1, "similar retained-branch line should pair as one inline word-diff row");
  assert.equal(delRows.length, 1, "removed worktree-count line should remain a pure deleted row");
  assert.equal(delRows[0]!.text, "  --expected-worktree-count 1");
  assert.ok(
    inlineRows[0]!.spans.some((s) => s.kind === "ins" && s.text.includes("origin/")),
    "inline row must highlight the inserted origin/ prefix",
  );
});

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "diff-preview-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeFixture(dir: string, rel: string, content: string | Buffer): void {
  const abs = join(dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

test("buildProposalDiffs applies edits, create, delete, and after in memory with zero disk writes", () => {
  withTempDir((dir) => {
    const original = "Alpha line.\nBeta sentence one. Beta sentence two.\nGamma line.\n";
    writeFixture(dir, "AGENTS.md", original);
    writeFixture(dir, "docs/old.md", "Retire me.\n");
    writeFixture(dir, "docs/replace.md", "Old body.\n");

    const entries: ProposalEntry[] = [
      {
        path: "AGENTS.md",
        edits: [
          {
            old: "Beta sentence one. Beta sentence two.",
            new: "Beta sentence one. Inserted sentence. Beta sentence two.",
          },
        ],
      },
      {
        path: "docs/new-guide.md",
        create: "# New Guide\n\nHello world.\n",
      },
      {
        path: "docs/old.md",
        delete: true,
      },
      {
        path: "docs/replace.md",
        after: "New body.\n",
      },
    ];

    const diffs = buildProposalDiffs(dir, entries);
    assert.equal(diffs.length, 4);

    assert.equal(diffs[0]!.path, "AGENTS.md");
    assert.equal(diffs[0]!.status, "modified");
    assert.equal(diffs[0]!.hunks.length, 1);
    assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), original, "disk file must remain untouched");

    assert.equal(diffs[1]!.path, "docs/new-guide.md");
    assert.equal(diffs[1]!.status, "added");
    assert.equal(diffs[1]!.addedLines, 3);

    assert.equal(diffs[2]!.path, "docs/old.md");
    assert.equal(diffs[2]!.status, "deleted");
    assert.equal(diffs[2]!.removedLines, 1);

    assert.equal(diffs[3]!.path, "docs/replace.md");
    assert.equal(diffs[3]!.status, "modified");
  });
});

test("buildProposalDiffs fails fast on missing or ambiguous old snippets, bad targets, and path traversal", () => {
  withTempDir((dir) => {
    writeFixture(dir, "doc.md", "repeat\nmiddle\nrepeat\n");
    writeFixture(dir, "bin.dat", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

    assert.throws(
      () => buildProposalDiffs(dir, [{ path: "doc.md", edits: [{ old: "not-there", new: "x" }] }]),
      /doc\.md.*edit #1.*not found/i,
    );

    assert.throws(
      () => buildProposalDiffs(dir, [{ path: "doc.md", edits: [{ old: "repeat", new: "once" }] }]),
      /doc\.md.*edit #1.*2 times/i,
    );

    const replaceAllDiffs = buildProposalDiffs(dir, [
      { path: "doc.md", edits: [{ old: "repeat", new: "once", replaceAll: true }] },
    ]);
    assert.equal(replaceAllDiffs[0]!.addedLines, 2);
    assert.equal(replaceAllDiffs[0]!.removedLines, 2);

    assert.throws(
      () => buildProposalDiffs(dir, [{ path: "doc.md", create: "already exists" }]),
      /already exists/i,
    );

    assert.throws(
      () => buildProposalDiffs(dir, [{ path: "missing.md", delete: true }]),
      /does not exist/i,
    );

    assert.throws(
      () => buildProposalDiffs(dir, [{ path: "../escape.md", create: "nope" }]),
      /escapes repository root/i,
    );

    const binDiffs = buildProposalDiffs(dir, [{ path: "bin.dat", delete: true }]);
    assert.equal(binDiffs[0]!.binary, true);
  });
});

test("renderHtml renders single-file inline word diff without a tab bar and safely escapes HTML/fences", () => {
  const before = "Line 1\nBefore <tag> & ```code``` old phrase end.\nLine 3\n";
  const after = "Line 1\nBefore <tag> & ```code``` new phrase end.\nLine 3\n";
  const file = buildFileDiff("AGENTS.md", "modified", before, after);
  const html = renderHtml([file]);

  assert.doesNotMatch(html, /role="tablist"/, "single-file diff should hide the file tab bar");
  assert.doesNotMatch(html, /Before \/ After|Focused|Copy delta/, "dropped modes/buttons must stay absent");
  assert.match(html, /AGENTS\.md/);
  assert.match(html, /#1 · L2/);
  assert.match(html, /&lt;tag&gt; &amp; ```code```/);
  assert.match(html, /<del class="rem">old<\/del>/);
  assert.match(html, /<ins class="add">new<\/ins>/);
  assert.match(html, /background:\s*transparent/);
});

test("renderHtml renders multi-file symbolic tabs (±, +, -), disambiguates basenames, handles binary and truncation", () => {
  const modified = buildFileDiff("docs/a/README.md", "modified", "hello old\n", "hello new\n");
  const added = buildFileDiff(
    "docs/b/README.md",
    "added",
    null,
    Array.from({ length: 12 }, (_, i) => `added line ${i + 1}`).join("\n") + "\n",
  );
  const deleted = buildFileDiff("docs/old.md", "deleted", "gone line\n", null);
  const binary = buildFileDiff("assets/logo.png", "modified", Buffer.from([0x89, 0x50, 0x00]), Buffer.from([0x89, 0x50, 0x00, 0x01]));

  const html = renderHtml([modified, added, deleted, binary], { maxVerbatimLines: 5 });

  assert.match(html, /role="tablist"/, "multi-file diff must render a file tab bar");
  assert.match(html, />±<\/span>/, "modified file tab must use ± badge");
  assert.match(html, />+<\/span>/, "added file tab must use + badge");
  assert.match(html, />-<\/span>/, "deleted file tab must use - badge");
  assert.match(html, /a\/README\.md/, "duplicate basenames should include parent dir");
  assert.match(html, /b\/README\.md/, "duplicate basenames should include parent dir");
  assert.match(html, /Binary file changed/);
  assert.match(html, /7 more lines truncated/i);
  assert.match(html, /row-add/, "new files should use subtle line-gutter rows");
  assert.match(html, /row-del/, "deleted files should use subtle line-gutter rows");
});

test("renderMarkdown dynamically widens outer fences past inner backticks and focuses long-line edits", () => {
  const beforeFence = [
    "```bash",
    '  --expected-retained-branch "$retained_branch:$retained_oid" \\',
    "  --expected-worktree-count 1",
    "```",
    "````markdown",
    "nested four",
    "````",
  ].join("\n");
  const afterFence = [
    "```bash",
    '  --expected-retained-branch "origin/$retained_branch:$retained_oid"',
    "```",
    "````markdown",
    "nested four",
    "````",
  ].join("\n");
  const fenceFile = buildFileDiff("docs/agents/git-workflow.md", "modified", beforeFence, afterFence, 4);
  const mdFence = renderMarkdown([fenceFile]);

  assert.match(mdFence, /^`````diff$/m, "inner 4-backtick fence must force a 5-backtick outer fence");
  assert.match(mdFence, /^`````$/m, "closing fence must match 5-backtick outer fence");

  const longBefore =
    "Before running `code-review` or reviewing a PR/diff, read `docs/agents/code-review.md` for severity taxonomy, caller-reachability and dead-code checks, evidence-honesty rules, approval bar, and risk-gated specialist passes. Before running `implement-spec`, read `docs/agents/implement-spec.md` for ownership checks.";
  const longAfter =
    "Before running `code-review` or reviewing a PR/diff, read `docs/agents/code-review.md` for severity taxonomy, caller-reachability and dead-code checks, evidence-honesty rules, approval bar, and risk-gated specialist passes. Before running `to-spec` or `to-tickets`, read `docs/agents/to-spec.md` for the Delivery Index gate. Before running `implement-spec`, read `docs/agents/implement-spec.md` for ownership checks.";
  const proseFile = buildFileDiff("AGENTS.md", "modified", longBefore, longAfter);
  const mdProse = renderMarkdown([proseFile]);

  assert.match(mdProse, /^\+Before running `to-spec` or `to-tickets`/m, "inserted sentence must appear on + line");
  assert.doesNotMatch(
    mdProse,
    /^-Before running `code-review`/m,
    "unchanged prefix must NOT turn into a full red deleted paragraph",
  );
});

const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), "diff-preview.mts");

function git(cwd: string, args: string[]): void {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
}

function initTempGitRepo(dir: string): void {
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
}

test("buildGitDiffs handles unborn HEAD, staged add/modify/delete/binary, working tree, and base ref", () => {
  withTempDir((dir) => {
    initTempGitRepo(dir);
    writeFixture(dir, "AGENTS.md", "Rule one. Rule two.\n");
    writeFixture(dir, "old.md", "Remove me.\n");
    git(dir, ["add", "AGENTS.md", "old.md"]);

    const unbornStaged = buildGitDiffs(dir, { kind: "staged" });
    assert.equal(unbornStaged.length, 2);
    assert.ok(unbornStaged.every((f) => f.status === "added"));

    git(dir, ["commit", "-q", "-m", "init"]);

    // Stage one edit, one new file, one deletion, one binary file
    writeFixture(dir, "AGENTS.md", "Rule one. Added rule. Rule two.\n");
    writeFixture(dir, "new.md", "Brand new.\n");
    writeFixture(dir, "img.bin", Buffer.from([0x00, 0x01, 0x02]));
    unlinkSync(join(dir, "old.md"));
    git(dir, ["add", "-A"]);

    const staged = buildGitDiffs(dir, { kind: "staged" });
    assert.deepEqual(
      staged.map((f) => [f.path, f.status, f.binary]),
      [
        ["AGENTS.md", "modified", false],
        ["img.bin", "added", true],
        ["new.md", "added", false],
        ["old.md", "deleted", false],
      ],
    );

    // Unstaged working tree edit on top of index
    writeFixture(dir, "AGENTS.md", "Rule one. Added rule. Working tweak. Rule two.\n");
    const working = buildGitDiffs(dir, { kind: "working" });
    assert.equal(working.length, 1);
    assert.equal(working[0]!.path, "AGENTS.md");
    assert.equal(working[0]!.status, "modified");

    // Commit staged changes and compare against HEAD~1
    git(dir, ["commit", "-q", "-m", "second"]);
    const baseDiff = buildGitDiffs(dir, { kind: "base", ref: "HEAD~1" });
    assert.equal(baseDiff.length, 4);
  });
});

test("CLI runs --help, --proposal --out, --staged --format md, and flags inline threshold breaches", () => {
  const help = spawnSync(process.execPath, [SCRIPT_PATH, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--proposal/);
  assert.match(help.stdout, /--staged/);

  withTempDir((dir) => {
    initTempGitRepo(dir);
    writeFixture(dir, "AGENTS.md", "Keep this. Change old word. Keep tail.\n");
    git(dir, ["add", "AGENTS.md"]);
    git(dir, ["commit", "-q", "-m", "init"]);

    const outPath = join(dir, "preview.html");
    const manifest = JSON.stringify([
      {
        path: "AGENTS.md",
        edits: [{ old: "Change old word.", new: "Change new word." }],
      },
    ]);
    const propRes = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--proposal", "-", "--format", "html", "--out", outPath, "--cwd", dir],
      { input: manifest, encoding: "utf8" },
    );
    assert.equal(propRes.status, 0, `CLI proposal failed: ${propRes.stderr}`);
    assert.match(propRes.stdout, /files=1/);
    assert.match(propRes.stdout, /inline=ok/);
    const html = readFileSync(outPath, "utf8");
    assert.match(html, /<del class="rem">old<\/del>/);
    assert.match(html, /<ins class="add">new<\/ins>/);
    assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "Keep this. Change old word. Keep tail.\n");

    // Stage 6 files to test threshold breach reporting
    const extraFiles: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const name = `f${i}.md`;
      extraFiles.push(name);
      writeFixture(dir, name, `line ${i}\n`);
    }
    git(dir, ["add", ...extraFiles]);
    const stagedFiles = buildGitDiffs(dir, { kind: "staged" });
    assert.equal(summarizeDiffs(stagedFiles).exceedsInlineThreshold, true);

    const mdOut = join(dir, "staged.md");
    const stagedRes = spawnSync(
      process.execPath,
      [SCRIPT_PATH, "--staged", "--format", "md", "--out", mdOut, "--cwd", dir],
      { encoding: "utf8" },
    );
    assert.equal(stagedRes.status, 0, `CLI staged failed: ${stagedRes.stderr}`);
    assert.match(stagedRes.stdout, /files=6/);
    assert.match(stagedRes.stdout, /inline=exceeds-threshold/);
    assert.match(readFileSync(mdOut, "utf8"), /#### \+ `f1\.md`/);

    const noMode = spawnSync(process.execPath, [SCRIPT_PATH], { encoding: "utf8" });
    assert.equal(noMode.status, 1);
    assert.match(noMode.stderr, /Missing input mode/i);
  });
});

test("diffWords coalesces coincidental whitespace and tiny word islands on rewritten sentences", () => {
  const before =
    "Use a concise overview. Show small diffs inline. For larger changes, guide the human through the available diff viewer; otherwise choose a presentation suited to the changes and the human's tools.";
  const after =
    "Use a concise overview. Present pre-edit diff proposals via `node scripts/diff-preview.mts`. For larger staged diffs, guide the human to the native diff viewer. In any hand-authored Markdown code block containing backticks, use an outer fence longer than the longest inner run.";

  const spans = diffWords(before, after);
  assert.equal(spans.filter((s) => s.kind !== "ins").map((s) => s.text).join(""), before);
  assert.equal(spans.filter((s) => s.kind !== "del").map((s) => s.text).join(""), after);

  // Must never split inside `diff-preview.mts` by matching a stray period
  assert.ok(
    spans.some((s) => s.kind === "ins" && s.text.includes("`node scripts/diff-preview.mts`")),
    "backticked filename must stay in one contiguous inserted span",
  );
  // Rewritten final clause must collapse into clean contiguous del + ins instead of choppy interleaved words
  assert.ok(
    spans.some((s) => s.kind === "del" && s.text.includes("otherwise choose a presentation suited")),
    "rewritten old sentence should stay contiguous instead of flickering word-by-word",
  );
  assert.ok(
    spans.some((s) => s.kind === "ins" && s.text.includes("In any hand-authored Markdown code block")),
    "rewritten new sentence should stay contiguous instead of flickering word-by-word",
  );
  // Real shared clause ("guide the human") must still stay muted equal context
  assert.ok(
    spans.some((s) => s.kind === "eq" && s.text.includes("guide the human")),
    "genuinely unchanged phrase must remain equal context",
  );
});

test("applyProposalEdits preserves $ replacement literals and applies multi-step sequential edits", () => {
  withTempDir((dir) => {
    writeFixture(dir, "script.sh", "run command with flags and old_cmd today\nfooter\n");
    const diffs = buildProposalDiffs(dir, [
      {
        path: "script.sh",
        edits: [
          { old: "old_cmd", new: "$$ $& $'\\n' STEP1" },
          { old: "STEP1", new: "STEP2" },
        ],
      },
    ]);
    const rows = diffs[0]!.hunks[0]!.rows;
    const inline = rows.find((r) => r.kind === "inline");
    assert.ok(inline && inline.kind === "inline");
    const renderedNew = inline.spans.filter((s) => s.kind !== "del").map((s) => s.text).join("");
    assert.equal(renderedNew, "run command with flags and $$ $& $'\\n' STEP2 today");
  });
});

test("resolveInsideRoot blocks symlink root escapes and '.' while allowing '..notes.md'", () => {
  withTempDir((outer) => {
    const repo = join(outer, "repo");
    mkdirSync(repo, { recursive: true });
    const secret = join(outer, "secret.txt");
    writeFileSync(secret, "TOP_SECRET\n", "utf8");
    symlinkSync(secret, join(repo, "leak.md"));
    symlinkSync(join(outer, "nonexistent.txt"), join(repo, "dangling.md"));
    writeFixture(repo, "..notes.md", "hello old\n");

    assert.throws(
      () => buildProposalDiffs(repo, [{ path: "leak.md", delete: true }]),
      /escapes repository root/i,
    );
    assert.throws(
      () => buildProposalDiffs(repo, [{ path: "dangling.md", delete: true }]),
      /dangling symlink/i,
    );
    assert.throws(
      () => buildProposalDiffs(repo, [{ path: ".", delete: true }]),
      /escapes repository root/i,
    );

    const ok = buildProposalDiffs(repo, [
      { path: "..notes.md", edits: [{ old: "old", new: "new" }] },
    ]);
    assert.equal(ok[0]!.path, "..notes.md");
  });
});

test("diffWords keeps whole-word boundaries on prefix/suffix word changes", () => {
  for (const [before, after, expectedDel, expectedIns] of [
    ["the cat sat", "the catalog sat", "cat", "catalog"],
    ["pick a book", "pick and book", "a", "and"],
    ["mark read now", "mark unread now", "read", "unread"],
  ] as const) {
    const spans = diffWords(before, after);
    assert.equal(spans.filter((s) => s.kind !== "ins").map((s) => s.text).join(""), before);
    assert.equal(spans.filter((s) => s.kind !== "del").map((s) => s.text).join(""), after);
    assert.deepEqual(
      spans.filter((s) => s.kind === "del").map((s) => s.text),
      [expectedDel],
      `unexpected del spans for ${before} -> ${after}`,
    );
    assert.deepEqual(
      spans.filter((s) => s.kind === "ins").map((s) => s.text),
      [expectedIns],
      `unexpected ins spans for ${before} -> ${after}`,
    );
  }
});

test("oversized modified files, minified single lines, and row-count caps degrade cleanly in HTML and Markdown", () => {
  const bigBefore = "a".repeat(2048) + "\n";
  const bigAfter = "b".repeat(2048) + "\n";
  const byteCapped = buildFileDiff("pnpm-lock.yaml", "modified", bigBefore, bigAfter, 2, {
    maxFileBytes: 1024,
  });
  assert.equal(byteCapped.oversized, true);
  assert.match(renderHtml([byteCapped]), /Oversized file changed/);
  assert.match(renderMarkdown([byteCapped]), /Oversized file changed/);

  const minified = buildFileDiff("bundle.js", "added", null, "x".repeat(500) + "\n", 2, {
    maxLineChars: 200,
  });
  assert.equal(minified.oversized, true);

  const manyBefore = Array.from({ length: 30 }, (_, i) => `old line ${i + 1}`).join("\n") + "\n";
  const manyAfter = Array.from({ length: 30 }, (_, i) => `new line ${i + 1}`).join("\n") + "\n";
  const rowHeavy = buildFileDiff("large.txt", "modified", manyBefore, manyAfter);
  assert.match(renderHtml([rowHeavy], { maxRenderedRows: 10 }), /more diff rows truncated/i);
  assert.match(renderMarkdown([rowHeavy], { maxRenderedRows: 10 }), /more diff rows truncated/i);
});

test("buildGitDiffs works from nested subdirectories and rejects dash-prefixed --base refs", () => {
  withTempDir((dir) => {
    initTempGitRepo(dir);
    writeFixture(dir, "docs/guide.md", "v1\n");
    writeFixture(dir, "sub/nested/keep.txt", "x\n");
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "-m", "v1"]);

    writeFixture(dir, "docs/guide.md", "v2\n");
    git(dir, ["add", "docs/guide.md"]);
    git(dir, ["commit", "-q", "-m", "v2"]);

    writeFixture(dir, "docs/guide.md", "v3\n");
    const subDir = join(dir, "sub", "nested");

    const working = buildGitDiffs(subDir, { kind: "working" });
    assert.equal(working.length, 1);
    assert.equal(working[0]!.path, "docs/guide.md");

    const base = buildGitDiffs(subDir, { kind: "base", ref: "HEAD~1" });
    assert.equal(base.length, 1);
    assert.equal(base[0]!.path, "docs/guide.md");

    assert.throws(() => buildGitDiffs(dir, { kind: "base", ref: "--exec=bad" }), /must not start with '-'/i);
    const badCli = spawnSync(process.execPath, [SCRIPT_PATH, "--base=--exec=bad", "--cwd", dir], {
      encoding: "utf8",
    });
    assert.equal(badCli.status, 1);
  });
});

test("summarizeDiffs enforces line-count cap and renderHtml escapes title, file paths, and shifted hunk anchors", () => {
  const exact200 = buildFileDiff(
    "exact.txt",
    "added",
    null,
    Array.from({ length: 200 }, (_, i) => `l${i}`).join("\n") + "\n",
  );
  assert.equal(summarizeDiffs([exact200]).exceedsInlineThreshold, false);

  const over200 = buildFileDiff(
    "over.txt",
    "added",
    null,
    Array.from({ length: 201 }, (_, i) => `l${i}`).join("\n") + "\n",
  );
  assert.equal(summarizeDiffs([over200]).exceedsInlineThreshold, true);

  // Shifted lines: insert 10 lines at top, then delete one line near the bottom (must not mix oldLine & newLine)
  const before = ["top", "a", "b", "c", "d", "e", "f", "remove-me", "tail"].join("\n") + "\n";
  const after = [
    "top",
    ...Array.from({ length: 10 }, (_, i) => `ins${i}`),
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
    "tail",
  ].join("\n") + "\n";
  const shifted = buildFileDiff('docs/<x>&"y".md', "modified", before, after);
  const html = renderHtml([shifted], { title: 'Review <script>"x"</script>' });

  assert.match(html, /<title>Review &lt;script&gt;&quot;x&quot;&lt;\/script&gt;<\/title>/);
  assert.match(html, /docs\/&lt;x&gt;&amp;&quot;y&quot;\.md/);
  assert.match(html, /#2 · L8 \(del\)/, "pure-delete hunk after line shift should anchor on old line with (del)");
});

test("buildFileDiff handles line-dense files under maxFileBytes without call-stack overflow", () => {
  const lines = Array.from({ length: 70_000 }, (_, i) => `k${i}`);
  const before = lines.join("\n") + "\n";
  lines[35_000] = "k35000_changed";
  const after = lines.join("\n") + "\n";
  assert.ok(Buffer.byteLength(before, "utf8") < 512 * 1024, "fixture must stay under default 512 KB cap");

  const diff = buildFileDiff("dense.txt", "modified", before, after);
  assert.equal(diff.oversized, false);
  assert.equal(diff.hunks.length, 1);
  assert.match(renderHtml([diff]), /#1 · L35001/);
});
