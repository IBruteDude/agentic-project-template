import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateDomainDocs,
  validateDomainDocsWithWarnings,
  validateMermaidInput,
} from "./domain-docs-check.mts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function withFixture(files: Record<string, string>, fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "domain-docs-check-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const VALID_BASE: Record<string, string> = {
  "GLOSSARY.md": [
    "# ChromoSphere",
    "",
    "Short context description.",
    "",
    "## Roles",
    "",
    "**Buyer**:",
    "The security leader who purchases the platform.",
    "_Avoid_: HR buyer, client",
    "",
  ].join("\n"),
  "docs/VISION.md": "# Vision\n\nClean vision prose.\n",
  "docs/adr/README.md": "# Decisions (ADRs)\n\nIgnored README — em-dash allowed here.\n",
  "docs/adr/0000-template.md": "# ADR-0000: Template\n\nStatus: proposed\n\n## Context\n\nTemplate — em-dash allowed.\n\n## Decision\n\nText.\n\n## Consequences\n\nText.\n",
  "docs/adr/0001-egypt-first-scope.md": [
    "# ADR-0001: Egypt-first scope with MENA-delta lens",
    "",
    "Status: accepted",
    "",
    "## Context",
    "",
    "Initial market focus.",
    "",
    "## Decision",
    "",
    "Launch in Egypt first.",
    "",
    "## Consequences",
    "",
    "Easier and harder.",
    "",
  ].join("\n"),
  "docs/adr/0002-sample-decision.md": [
    "# ADR-0002: Sample decision",
    "",
    "Status: accepted",
    "",
    "## Context",
    "",
    "Why this matters.",
    "",
    "## Decision",
    "",
    "What we decided.",
    "",
    "## Consequences",
    "",
    "Trade-offs.",
    "",
  ].join("\n"),
};

test("passes on a valid domain-docs fixture and ignores template README/0000-template", () => {
  withFixture(VALID_BASE, (dir) => {
    assert.deepEqual(validateDomainDocs(dir), []);
  });
});

test("rejects duplicate ADR number prefixes and malformed ADR filenames", () => {
  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0002-duplicate-decision.md": VALID_BASE["docs/adr/0002-sample-decision.md"],
      "docs/adr/0000-extra-zero.md": VALID_BASE["docs/adr/0002-sample-decision.md"],
      "docs/adr/Bad_Name.md": VALID_BASE["docs/adr/0002-sample-decision.md"],
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      assert.ok(
        findings.some(
          (f) =>
            /duplicate.*0002/i.test(f.message) &&
            (f.file === "docs/adr/0002-duplicate-decision.md" ||
              f.message.includes("docs/adr/0002-duplicate-decision.md")),
        ),
        `Expected duplicate 0002 finding, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0000-extra-zero.md" && /NNNN-<kebab-slug>\.md/i.test(f.message)),
        `Expected 0000 filename finding, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/Bad_Name.md" && /NNNN-<kebab-slug>\.md/i.test(f.message)),
        `Expected Bad_Name filename finding, got: ${JSON.stringify(findings)}`,
      );
    },
  );
});

test("enforces Nygard ADR shape uniformly on 0001+ while allowing superseded links, optional headings, and numeric gaps", () => {
  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0001-egypt-first-scope.md": "# Egypt-first scope\n\nMissing Nygard headings.\n",
    },
    (dir) => {
      const msgs = validateDomainDocs(dir)
        .filter((f) => f.file === "docs/adr/0001-egypt-first-scope.md")
        .map((f) => f.message);
      assert.ok(msgs.some((m) => /# ADR-0001:/i.test(m)), `Expected 0001 H1 check, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /Status:/i.test(m)), `Expected 0001 Status check, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /## Context/i.test(m)), `Expected 0001 Context check, got: ${JSON.stringify(msgs)}`);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0005-superseded-example.md": [
        "# ADR-0005: Superseded example",
        "",
        "Status: superseded by [ADR-0002](0002-sample-decision.md)",
        "",
        "## Context",
        "",
        "Historical context.",
        "",
        "## Considered Options",
        "",
        "Option A or B.",
        "",
        "## Decision",
        "",
        "Chose Option A.",
        "",
        "## Consequences",
        "",
        "Later replaced.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0003-broken-shape.md": [
        "# ADR-0000: Copied template",
        "",
        "## Context",
        "",
        "Has context.",
        "",
        "## Decision",
        "",
        "## Consequences",
        "",
        "Has consequences.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      const msgs = findings.filter((f) => f.file === "docs/adr/0003-broken-shape.md").map((f) => f.message);
      assert.ok(msgs.some((m) => /# ADR-0003:/i.test(m)), `Expected H1 mismatch, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /Status:/i.test(m)), `Expected Status missing, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /## Decision/i.test(m)), `Expected empty Decision, got: ${JSON.stringify(msgs)}`);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0004-fenced-heading.md": [
        "# ADR-0004:Fenced heading",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "```md",
        "## Decision",
        "Fake heading inside code fence.",
        "```",
        "",
        "## Consequences",
        "",
        "Real Decision heading is missing.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const msgs = validateDomainDocs(dir)
        .filter((f) => f.file === "docs/adr/0004-fenced-heading.md")
        .map((f) => f.message);
      assert.ok(msgs.some((m) => /# ADR-0004:/i.test(m)), `Expected H1 space error, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /Missing.*## Decision/i.test(m)), `Expected missing Decision, got: ${JSON.stringify(msgs)}`);
    },
  );
});

test("supports superseded ADR tombstone stubs while rejecting malformed, empty, self-referential, or partial stubs", () => {
  // Valid single- and multi-replacement tombstone stubs pass with zero ## headings
  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0005-old-choice.md": [
        "# ADR-0005: Old choice",
        "",
        "Status: superseded by [ADR-0002](0002-sample-decision.md)",
        "",
        "Replaced by [ADR-0002](0002-sample-decision.md) once all live dependencies migrated. See Git history for the original record.",
        "",
      ].join("\n"),
      "docs/adr/0006-split-choice.md": [
        "# ADR-0006: Split choice",
        "",
        "Status: superseded by [ADR-0001](0001-egypt-first-scope.md) and [ADR-0002](0002-sample-decision.md)",
        "",
        "Split across [ADR-0001](0001-egypt-first-scope.md) and [ADR-0002](0002-sample-decision.md). See Git history for the original text.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  // Rejects bare superseded, missing summary, comment-only body, self-link, prefix mismatch, broken target, hygiene errors, partial Nygard, and non-superseded stubs
  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0005-bare-superseded.md": [
        "# ADR-0005: Bare superseded",
        "",
        "Status: superseded",
        "",
        "Missing replacement link.",
        "",
      ].join("\n"),
      "docs/adr/0006-empty-stub.md": [
        "# ADR-0006: Empty stub",
        "",
        "Status: superseded by [ADR-0002](0002-sample-decision.md)",
        "",
        "<!-- comment is not summary prose -->",
        "",
      ].join("\n"),
      "docs/adr/0007-self-link.md": [
        "# ADR-0007: Self link",
        "",
        "Status: superseded by [ADR-0007](0007-self-link.md)",
        "",
        "Points to itself.",
        "",
      ].join("\n"),
      "docs/adr/0008-prefix-mismatch.md": [
        "# ADR-0008: Prefix mismatch",
        "",
        "Status: superseded by [ADR-0002](0001-egypt-first-scope.md)",
        "",
        "Mismatched replacement link.",
        "",
      ].join("\n"),
      "docs/adr/0009-missing-target.md": [
        "# ADR-0009: Missing target",
        "",
        "Status: superseded by [ADR-0099](0099-does-not-exist.md)",
        "",
        "Broken replacement target.",
        "",
      ].join("\n"),
      "docs/adr/0010-partial-nygard.md": [
        "# ADR-0010: Partial Nygard",
        "",
        "Status: superseded by [ADR-0002](0002-sample-decision.md)",
        "",
        "## Context",
        "",
        "Kept one heading but dropped Decision and Consequences.",
        "",
      ].join("\n"),
      "docs/adr/0011-hygiene-stub.md": [
        "# ADR-0011: Hygiene violation in stub",
        "",
        "Status: superseded by [ADR-0002](0002-sample-decision.md)",
        "",
        "Replaced by [ADR-0002](0002-sample-decision.md); see Git history \u2014 VERIFY-TODO.",
        "",
      ].join("\n"),
      "docs/adr/0012-deprecated-stub.md": [
        "# ADR-0012: Deprecated cannot omit Nygard",
        "",
        "Status: deprecated",
        "",
        "Only superseded ADRs may collapse to a tombstone stub.",
        "",
      ].join("\n"),
      "docs/adr/0013-missing-by.md": [
        "# ADR-0013: Missing superseded by wording",
        "",
        "Status: superseded (see [ADR-0002](0002-sample-decision.md))",
        "",
        "Has a valid link without the required superseded by prefix.",
        "",
      ].join("\n"),
      "docs/adr/0014-backticked-link.md": [
        "# ADR-0014: Backticked replacement link",
        "",
        "Status: superseded by `[ADR-0099](0099-missing.md)`",
        "",
        "Inline code must not satisfy the replacement link check.",
        "",
      ].join("\n"),
      "docs/adr/0015-commented-link.md": [
        "# ADR-0015: Commented replacement link",
        "",
        "Status: superseded by <!-- [ADR-0099](0099-missing.md) -->",
        "",
        "HTML comments must not satisfy the replacement link check.",
        "",
      ].join("\n"),
      "docs/adr/0016-template-target.md": [
        "# ADR-0016: Template replacement link",
        "",
        "Status: superseded by [ADR-0000](0000-template.md)",
        "",
        "Template ADR-0000 is not a valid replacement decision.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      const msgsFor = (file: string) => findings.filter((f) => f.file === file).map((f) => f.message);

      assert.ok(
        msgsFor("docs/adr/0005-bare-superseded.md").some((m) => /tombstone stub must use 'Status: superseded by/i.test(m)),
        `Expected bare superseded rejection, got: ${JSON.stringify(msgsFor("docs/adr/0005-bare-superseded.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0006-empty-stub.md").some((m) => /pointer summary/i.test(m)),
        `Expected missing summary rejection, got: ${JSON.stringify(msgsFor("docs/adr/0006-empty-stub.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0007-self-link.md").some((m) => /cannot point to itself/i.test(m)),
        `Expected self-link rejection, got: ${JSON.stringify(msgsFor("docs/adr/0007-self-link.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0008-prefix-mismatch.md").some((m) => /mismatches its target ADR prefix/i.test(m)),
        `Expected prefix mismatch rejection, got: ${JSON.stringify(msgsFor("docs/adr/0008-prefix-mismatch.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0009-missing-target.md").some((m) => /Broken relative link '0099-does-not-exist\.md'/i.test(m)),
        `Expected missing target link rejection, got: ${JSON.stringify(msgsFor("docs/adr/0009-missing-target.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0010-partial-nygard.md").some((m) => /Missing required Nygard section '## Decision'/i.test(m)),
        `Expected partial Nygard rejection, got: ${JSON.stringify(msgsFor("docs/adr/0010-partial-nygard.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0011-hygiene-stub.md").some((m) => /semicolon/i.test(m)) &&
          msgsFor("docs/adr/0011-hygiene-stub.md").some((m) => /em-dash/i.test(m)) &&
          msgsFor("docs/adr/0011-hygiene-stub.md").some((m) => /VERIFY-TODO/i.test(m)),
        `Expected stub hygiene checks to stay active, got: ${JSON.stringify(msgsFor("docs/adr/0011-hygiene-stub.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0012-deprecated-stub.md").some((m) => /Missing required Nygard section '## Context'/i.test(m)),
        `Expected non-superseded stub rejection, got: ${JSON.stringify(msgsFor("docs/adr/0012-deprecated-stub.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0013-missing-by.md").some((m) => /tombstone stub must use 'Status: superseded by/i.test(m)),
        `Expected missing 'by' prefix rejection, got: ${JSON.stringify(msgsFor("docs/adr/0013-missing-by.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0014-backticked-link.md").some((m) => /tombstone stub must use 'Status: superseded by/i.test(m)),
        `Expected backticked link rejection, got: ${JSON.stringify(msgsFor("docs/adr/0014-backticked-link.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0015-commented-link.md").some((m) => /tombstone stub must use 'Status: superseded by/i.test(m)),
        `Expected commented link rejection, got: ${JSON.stringify(msgsFor("docs/adr/0015-commented-link.md"))}`,
      );
      assert.ok(
        msgsFor("docs/adr/0016-template-target.md").some((m) => /template ADR-0000/i.test(m)),
        `Expected template ADR-0000 target rejection, got: ${JSON.stringify(msgsFor("docs/adr/0016-template-target.md"))}`,
      );
    },
  );
});

test("catches broken relative links and unlinked bare ADR-NNNN references while allowing valid links and fenced code", () => {
  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0003-valid-links.md": [
        "# ADR-0003: Valid links",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        'Extends [ADR-0002](0002-sample-decision.md#decision "Optional title"), [Vision](../VISION.md), and [Issue 49](https://github.com/chromosphere-org/chromosphere/issues/49).',
        "Example inline syntax `[label](nonexistent.md)` and ``[double](missing.md)`` stay ignored.",
        "",
        "```md",
        "~~~",
        "ADR-9999 and [ignored](missing.md) inside fenced code.",
        "```",
        "",
        "## Decision",
        "",
        "Jump to [Consequences](#consequences).",
        "",
        "## Consequences",
        "",
        "Links stay verified.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\nSee [missing doc](docs/missing.md).\n",
      "docs/adr/0003-bad-refs.md": [
        "# ADR-0003: Bad refs",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Broken [ADR-0099](0099-does-not-exist.md) and bare `ADR-0002` plus plain ADR-0001.",
        "",
        "## Decision",
        "",
        "Fix references.",
        "",
        "## Consequences",
        "",
        "Checked.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      assert.ok(
        findings.some((f) => f.file === "GLOSSARY.md" && f.message.includes("docs/missing.md")),
        `Expected broken link in GLOSSARY.md, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0003-bad-refs.md" && f.message.includes("0099-does-not-exist.md")),
        `Expected broken ADR link, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0003-bad-refs.md" && f.message.includes("ADR-0002")),
        `Expected unlinked ADR-0002 finding, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0003-bad-refs.md" && f.message.includes("ADR-0001")),
        `Expected unlinked ADR-0001 finding, got: ${JSON.stringify(findings)}`,
      );
    },
  );
});

test("validates GLOSSARY.md headings, uniform **Term**: syntax, unique terms, definitions, optional _Avoid_, and non-blocking warnings", () => {
  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": [
        "# ChromoSphere",
        "",
        "## Ranking model",
        "",
        "**Asset**:",
        "Anything an attacker gains through an employee.",
        "_Avoid_: leak, vulnerability",
        "",
        "Employees control assets, and abused assets cause harm.",
        "",
        "**Public subject**:",
        "A person observed through passive public reconnaissance without an approved employee link.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const { findings, warnings } = validateDomainDocsWithWarnings(dir);
      assert.deepEqual(findings, []);
      assert.deepEqual(warnings, []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": [
        "Missing H1 and H2.",
        "",
        "**Buyer**:",
        "Security leader.",
        "_Avoid_: HR buyer",
        "",
        "**buyer**:",
        "Duplicate term.",
        "_Avoid_: client",
        "",
        "**ColonInside:**",
        "Colon placed inside bold markers.",
        "",
        "**NoDef**:",
        "_Avoid_: stub",
        "",
        "**EmptyAvoid**:",
        "Has definition and blank avoid.",
        "_Avoid_:",
        "",
        "**CommaOnlyAvoid**:",
        "Has definition and comma-only avoid.",
        "_Avoid_: , ,",
        "",
      ].join("\n"),
    },
    (dir) => {
      const msgs = validateDomainDocs(dir)
        .filter((f) => f.file === "GLOSSARY.md")
        .map((f) => f.message);
      assert.ok(msgs.some((m) => /# /.test(m)), `Expected missing H1, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /## /.test(m)), `Expected missing H2, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /duplicate.*buyer/i.test(m)), `Expected duplicate buyer, got: ${JSON.stringify(msgs)}`);
      assert.ok(
        msgs.some((m) => /colon outside bold/i.test(m) && m.includes("ColonInside")),
        `Expected colon-outside-bold finding, got: ${JSON.stringify(msgs)}`,
      );
      assert.ok(msgs.some((m) => /NoDef.*definition/i.test(m)), `Expected missing definition, got: ${JSON.stringify(msgs)}`);
      assert.ok(msgs.some((m) => /EmptyAvoid.*_Avoid_:/i.test(m)), `Expected empty _Avoid_:, got: ${JSON.stringify(msgs)}`);
      assert.ok(
        msgs.some((m) => /CommaOnlyAvoid.*_Avoid_:/i.test(m)),
        `Expected comma-only _Avoid_: finding, got: ${JSON.stringify(msgs)}`,
      );
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": [
        "# ChromoSphere",
        "",
        "## Warnings",
        "",
        "**VerboseTerm**:",
        "First sentence explains the core concept. Second sentence adds boundary detail. Third sentence pushes past the recommended length.",
        "_Avoid_: trap one, trap two, trap three, trap four",
        "",
        "**WordyTerm**:",
        "This single sentence purposefully keeps adding plain English words until the total word count clearly crosses the forty five word threshold so the glossary length warning fires reliably without ever blocking the repository check suite during normal documentation edits across the codebase and architectural decision records today.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const { findings, warnings } = validateDomainDocsWithWarnings(dir);
      assert.deepEqual(findings, []);
      assert.ok(
        warnings.some((w) => w.message.includes("VerboseTerm") && /sentence/i.test(w.message)),
        `Expected sentence-count warning, got: ${JSON.stringify(warnings)}`,
      );
      assert.ok(
        warnings.some((w) => w.message.includes("VerboseTerm") && /_Avoid_:/i.test(w.message)),
        `Expected >3 _Avoid_ warning, got: ${JSON.stringify(warnings)}`,
      );
      assert.ok(
        warnings.some((w) => w.message.includes("WordyTerm") && /words/i.test(w.message)),
        `Expected word-count warning, got: ${JSON.stringify(warnings)}`,
      );

      const scriptPath = join(REPO_ROOT, "scripts", "domain-docs-check.mts");
      const cli = spawnSync(process.execPath, [scriptPath, dir], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      assert.equal(cli.status, 0, `Expected non-blocking warnings to exit 0, got stderr: ${cli.stderr}`);
      assert.match(cli.stderr, /domain-docs-check WARNING/i);
      assert.match(cli.stdout, /domain-docs-check PASS/i);
    },
  );
});

test("rejects VERIFY-TODO markers and em-dashes (including inside link labels) across domain docs", () => {
  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\n<!-- VERIFY-TODO(domain): seed -->\n",
      "docs/VISION.md": "# Vision\n\nProse — with em-dash and VERIFY-TODO.\n",
      "docs/adr/0002-sample-decision.md": [
        "# ADR-0002: Sample decision",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "See [Ranking math — combining assets](0001-egypt-first-scope.md).",
        "",
        "## Decision",
        "",
        "Remove VERIFY-TODO before merge.",
        "",
        "## Consequences",
        "",
        "Clean docs.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      assert.ok(
        findings.some((f) => f.file === "GLOSSARY.md" && /VERIFY-TODO/.test(f.message)),
        `Expected GLOSSARY VERIFY-TODO, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/VISION.md" && /em-dash/i.test(f.message)),
        `Expected VISION em-dash, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/VISION.md" && /VERIFY-TODO/.test(f.message)),
        `Expected VISION VERIFY-TODO, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0002-sample-decision.md" && /em-dash/i.test(f.message)),
        `Expected ADR link-label em-dash, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0002-sample-decision.md" && /VERIFY-TODO/.test(f.message)),
        `Expected ADR VERIFY-TODO, got: ${JSON.stringify(findings)}`,
      );
    },
  );
});

test("rejects inline bold-colon list headers in 0001+ ADRs while allowing period lead-ins, parent sublist headers, internal colons, fenced code, template files, GLOSSARY, and VISION", () => {
  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\n- **Note:** Allowed in glossary lists.\n",
      "docs/VISION.md": "# Vision\n\n- **Language:** Arabic-first.\n",
      "docs/adr/README.md": "# Decisions (ADRs)\n\n- **Template note:** Ignored.\n",
      "docs/adr/0000-template.md": "# ADR-0000: Template\n\nStatus: proposed\n\n## Context\n\n- **Prompt:** Ignored.\n\n## Decision\n\nText.\n\n## Consequences\n\nText.\n",
      "docs/adr/0002-sample-decision.md": [
        "# ADR-0002: Sample decision",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Why this matters.",
        "",
        "## Decision",
        "",
        "- **Valid period lead-in.** Full sentence.",
        "- **Step 1: Keep internal colons.** Full sentence.",
        "1. **Numbered period lead-in.** Full sentence.",
        "- **Valid parent heading:**",
        "  - Nested child item.",
        "",
        "```md",
        "- **Ignored in fence:** Example only.",
        "```",
        "",
        "## Consequences",
        "",
        "Easier: clear rules.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0001-egypt-first-scope.md": [
        "# ADR-0001: Egypt-first scope",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "- **Bad 0001 colon:** Restated fragment.",
        "",
        "## Decision",
        "",
        "Launch in Egypt first.",
        "",
        "## Consequences",
        "",
        "Trade-offs.",
        "",
      ].join("\n"),
      "docs/adr/0002-sample-decision.md": [
        "# ADR-0002: Sample decision",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Why this matters.",
        "",
        "## Decision",
        "",
        "- **Bad bullet colon:** Restated fragment.",
        "1. **Bad numbered colon**: Restated fragment.",
        "  * **Bad indented star:** Restated fragment.",
        "",
        "## Consequences",
        "",
        "Trade-offs.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const adr1Findings = validateDomainDocs(dir).filter((f) => f.file === "docs/adr/0001-egypt-first-scope.md");
      assert.equal(adr1Findings.length, 1, `Expected 1 bold-colon finding on 0001, got: ${JSON.stringify(adr1Findings)}`);
      const findings = validateDomainDocs(dir).filter((f) => f.file === "docs/adr/0002-sample-decision.md");
      assert.equal(findings.length, 3, `Expected 3 bold-colon findings, got: ${JSON.stringify(findings)}`);
      assert.ok(findings.every((f) => /bold-colon/i.test(f.message)));
    },
  );
});

test("rejects unclosed fenced code blocks across domain docs with the opening fence line", () => {
  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0040-unclosed-fence.md": [
        "# ADR-0040: Unclosed fence",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Context text.",
        "",
        "## Decision",
        "",
        "```mermaid",
        "sequenceDiagram",
        "    Api->>PG: Query",
        "",
        "## Consequences",
        "",
        "Hidden behind unclosed fence.",
        "",
      ].join("\n"),
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\n```text\nunclosed glossary fence\n",
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      const adrFinding = findings.find(
        (f) => f.file === "docs/adr/0040-unclosed-fence.md" && /unclosed.*fence/i.test(f.message),
      );
      assert.ok(adrFinding, `Expected unclosed fence finding for ADR, got: ${JSON.stringify(findings)}`);
      assert.equal(adrFinding.line, 11);

      const glossaryFinding = findings.find(
        (f) => f.file === "GLOSSARY.md" && /unclosed.*fence/i.test(f.message),
      );
      assert.ok(glossaryFinding, `Expected unclosed fence finding for GLOSSARY, got: ${JSON.stringify(findings)}`);
    },
  );
});

test("rejects en-dashes across domain docs and prose semicolons on all 0001+ ADRs while allowing code, URLs, HTML comments, and GLOSSARY", () => {
  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md":
        VALID_BASE["GLOSSARY.md"] +
        "\nProven only by simulation; says who falls.\nRange `200\u2013500` in inline code stays allowed.\n",
      "docs/adr/0001-egypt-first-scope.md": [
        "# ADR-0001: Clean punctuation",
        "",
        "Status: accepted",
        "",
        "<!-- Single-line comment; semicolon allowed here. -->",
        "<!--",
        "Multi-line HTML comment; semicolon",
        "and another; stay allowed.",
        "-->",
        "",
        "## Context",
        "",
        "Cookie flags `HttpOnly; Secure; SameSite=Lax`, HTML entities R&amp;D&nbsp;notes, en-dash inside code `a\u2013b`, and [query link](https://example.com/items;v=1) stay allowed.",
        "",
        "```sql",
        "CREATE INDEX ix_demo ON demo(id); -- en-dash \u2013 in fence allowed",
        "```",
        "",
        "## Decision",
        "",
        "Use periods in prose.",
        "",
        "## Consequences",
        "",
        "Clean prose.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\nPilot scale is 200\u2013500 employees.\n",
      "docs/VISION.md": "# Vision\n\nPhases 1\u20135 run cleanly.\n",
      "docs/adr/0001-egypt-first-scope.md": [
        "# ADR-0001: Bad semicolon on 0001",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Early 0001 prose; must fail.",
        "<!-- stray ` backtick inside comment --> Visible prose; still caught `a; b`.",
        "",
        "## Decision",
        "",
        "Keep periods.",
        "",
        "## Consequences",
        "",
        "Uniform enforcement verified.",
        "",
      ].join("\n"),
      "docs/adr/0042-bad-punctuation.md": [
        "# ADR-0042: Bad punctuation",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Pilot target 200\u2013500 staff.",
        "Standards belong to #21; external-KEK wiring belongs to #22; magic-link flows belong to #104.",
        "<!-- hidden; comment --> Visible prose; trailing violation.",
        "",
        "## Decision",
        "",
        "Fix punctuation.",
        "",
        "## Consequences",
        "",
        "Clean.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      assert.ok(
        findings.some((f) => f.file === "GLOSSARY.md" && /en-dash/i.test(f.message)),
        `Expected GLOSSARY en-dash finding, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/VISION.md" && /en-dash/i.test(f.message)),
        `Expected VISION en-dash finding, got: ${JSON.stringify(findings)}`,
      );
      const earlyFindings = findings.filter((f) => f.file === "docs/adr/0001-egypt-first-scope.md");
      assert.ok(
        earlyFindings.some((f) => f.line === 7 && /semicolon/i.test(f.message)),
        `Expected 0001 line 7 semicolon finding, got: ${JSON.stringify(earlyFindings)}`,
      );
      assert.ok(
        earlyFindings.some((f) => f.line === 8 && /semicolon/i.test(f.message)),
        `Expected 0001 line 8 semicolon finding after stray-backtick comment, got: ${JSON.stringify(earlyFindings)}`,
      );
      const adrFindings = findings.filter((f) => f.file === "docs/adr/0042-bad-punctuation.md");
      assert.ok(
        adrFindings.some((f) => f.line === 7 && /en-dash/i.test(f.message)),
        `Expected ADR line 7 en-dash finding, got: ${JSON.stringify(adrFindings)}`,
      );
      assert.ok(
        adrFindings.some((f) => f.line === 8 && /semicolon/i.test(f.message)),
        `Expected ADR line 8 semicolon finding, got: ${JSON.stringify(adrFindings)}`,
      );
      assert.ok(
        adrFindings.some((f) => f.line === 9 && /semicolon/i.test(f.message)),
        `Expected ADR line 9 semicolon finding after comment, got: ${JSON.stringify(adrFindings)}`,
      );
    },
  );
});

test("validates Mermaid fences in domain docs against observed syntax failures while allowing valid diagrams and non-Mermaid fences", () => {
  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0040-valid-mermaid.md": [
        "# ADR-0040: Valid Mermaid",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "```mermaid",
        "%%{init: {'sequence': {'mirrorActors': false}}}%%",
        "sequenceDiagram",
        "    box Purple Security",
        "        participant Api",
        "    end",
        "    break-glass->>PG: Export",
        "    opt-out->>Api: Submit",
        "    Api->>PG: Save upload metadata",
        "    alt Dry run",
        "        PG-->>Api: 200 OK",
        "    else Live",
        "        PG-->>Api: 202 Accepted",
        "    end",
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        '    subgraph Core["Core flow (v1)"]',
        '        Api["Api (v1) [strict]"] --> DB[(Postgres)]',
        "        DB --> Sub[[Worker]]",
        "        Sub --> subgraph-node[Plain Label]",
        "        A[First] --> B[Second]",
        '        C[CLI] -. "HTTPS" .-> D[API]',
        "        E[Foo] -. label .-> F[Bar]",
        "        G[Left] --o H[Right]",
        "        I[One] --x J[Two]",
        "        K[Thick] === L[Link]",
        "        M[Semi]; N[Pair]",
        "        subgraph-node --> Stad([Done <tenant_id>])",
        "    end",
        "```",
        "",
        "```mermaid",
        "erDiagram",
        '    core_alerts ||..o| osint_leak_alert_locators : "alert_id"',
        '    exp_public_subjects |o--o{ exp_assertions : "origin FK"',
        "```",
        "",
        "```mermaid",
        "stateDiagram-v2",
        '    state "Mitigation flow" as MIT {',
        "        [*] --> Open",
        "        Open --> Done : verified",
        "    }",
        "```",
        "",
        "```sql",
        "SELECT '<br>' AS tag; -- non-mermaid fence stays untouched",
        "```",
        "",
        "## Decision",
        "",
        "Valid Mermaid diagrams pass.",
        "",
        "## Consequences",
        "",
        "Clean rendering.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0041-bad-mermaid.md": [
        "# ADR-0041: Bad Mermaid",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "```mermaid",
        "sequenceDiagram",
        "    Api->>PG: Begin tx; Commit",
        "    alt SaaS Support Grant (SupportGrant:Enabled = true; 404 in air-gap)",
        "        Smtp-->>Worker: 250 OK (pre-DATA 4xx -> Retry; crash -> Uncertain)",
        "```",
        "",
        "```mermaid",
        "stateDiagram-v2",
        '    state "Exposure slot (derived; stays Observed)" as EXP {',
        "        Quarantined_Debt --> Purged : ReleaseHoldDebt (0 holds; delete parent)",
        "```",
        "",
        "```mermaid",
        "erDiagram",
        '    core_alerts ||..|o osint_leak_alert_locators : "alert_id"',
        '    bad_left o|--o{ target : "reversed left"',
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        "    subgraph Unclosed[Title (Extra)]",
        "        A[Label (Extra)] --> B[Line<br/>Break]",
        "        C[Range [0, 10)] --> D[(optional) label]",
        "        D --> E[[v1] label]",
        "```",
        "",
        "```mermaid",
        "sequenceDiagram",
        "    Api->>PG: Extra closer",
        "    end",
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        "    A --> B",
        "    end",
        "```",
        "",
        "```mermaid",
        "stateDiagram-v2",
        "    [*] --> Open",
        "    }",
        "```",
        "",
        "```mermaid",
        "    %% empty block",
        "```",
        "",
        "```mermaid",
        "gantt",
        "    title Unsupported diagram type",
        "```",
        "",
        "## Decision",
        "",
        "Fix broken Mermaid.",
        "",
        "## Consequences",
        "",
        "Caught before commit.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir).filter((f) => f.file === "docs/adr/0041-bad-mermaid.md");
      const msgs = findings.map((f) => `${f.line}:${f.message}`);
      assert.ok(findings.some((f) => f.line === 9 && /semicolon/i.test(f.message)), `Missing seq msg ;: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 10 && /semicolon/i.test(f.message)), `Missing alt ;: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 11 && /semicolon/i.test(f.message)), `Missing reply ;: ${msgs}`);
      assert.ok(findings.some((f) => /unbalanced|unclosed.*end/i.test(f.message)), `Missing seq end: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 16 && /semicolon/i.test(f.message)), `Missing state header ;: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 17 && /semicolon/i.test(f.message)), `Missing state transition ;: ${msgs}`);
      assert.ok(findings.some((f) => /brace|\{|\}/i.test(f.message)), `Missing state brace: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 22 && /erDiagram|cardinality|reversed/i.test(f.message)), `Missing right ER: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 23 && /erDiagram|cardinality|reversed/i.test(f.message)), `Missing left ER: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 28 && /quote|label/i.test(f.message)), `Missing subgraph unquoted label: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 29 && /quote|label/i.test(f.message)), `Missing flowchart unquoted label: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 29 && /HTML/i.test(f.message)), `Missing HTML tag: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 30 && /quote|label/i.test(f.message)), `Missing unmatched bracket/paren label: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 31 && /quote|label/i.test(f.message)), `Missing fake double-bracket label: ${msgs}`);
      assert.ok(findings.some((f) => /subgraph/i.test(f.message)), `Missing subgraph end: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 37 && /unmatched 'end'.*sequenceDiagram/i.test(f.message)), `Missing unmatched seq end: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 43 && /unmatched 'end'.*flowchart/i.test(f.message)), `Missing unmatched flow end: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 49 && /unmatched '\}'/i.test(f.message)), `Missing unmatched state brace: ${msgs}`);
      assert.ok(findings.some((f) => /empty mermaid/i.test(f.message)), `Missing empty mermaid block: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 57 && /unsupported.*Mermaid|diagram header/i.test(f.message)), `Missing unsupported header: ${msgs}`);
    },
  );
});

test("supports --mermaid [file|-] CLI mode for raw Mermaid and fenced Markdown from stdin or file", () => {
  const scriptPath = join(REPO_ROOT, "scripts", "domain-docs-check.mts");
  const runCli = (args: string[], input?: string) =>
    spawnSync(process.execPath, [scriptPath, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      input,
    });

  const validRaw = [
    "%%{init: {'sequence': {'mirrorActors': false}}}%%",
    "sequenceDiagram",
    "    Api->>PG: Save metadata",
    "    PG-->>Api: 202 Accepted",
    "",
  ].join("\n");
  const okStdin = runCli(["--mermaid"], validRaw);
  assert.equal(okStdin.status, 0, `Expected stdin raw Mermaid pass, got: ${okStdin.stderr}`);

  const badRaw = [
    "sequenceDiagram",
    "    Smtp-->>Worker: 250 OK (pre-DATA 4xx -> Retry; crash -> Uncertain)",
    "",
  ].join("\n");
  const failDashStdin = runCli(["--mermaid", "-"], badRaw);
  assert.equal(failDashStdin.status, 1, `Expected stdin raw Mermaid failure, got: ${failDashStdin.stdout}`);
  assert.match(failDashStdin.stderr, /stdin:2:.*semicolon/i);

  const emptyStdin = runCli(["--mermaid"], "   \n");
  assert.equal(emptyStdin.status, 1, `Expected empty stdin failure, got: ${emptyStdin.stdout}`);

  const unknownFlag = runCli(["--mermadi"]);
  assert.equal(unknownFlag.status, 1, `Expected unknown flag failure, got: ${unknownFlag.stdout}`);
  assert.match(unknownFlag.stderr, /unknown flag|usage/i);

  const extraArg = runCli(["--mermaid", "-", "extra.md"], validRaw);
  assert.equal(extraArg.status, 1, `Expected extra arg failure, got: ${extraArg.stdout}`);

  const emptyEqualsFlag = runCli(["--mermaid="], validRaw);
  assert.equal(emptyEqualsFlag.status, 1, `Expected empty --mermaid= failure, got: ${emptyEqualsFlag.stdout}`);
  assert.match(emptyEqualsFlag.stderr, /usage/i);

  const nestedUnknownFlag = runCli(["--mermaid", "--unknown"], validRaw);
  assert.equal(nestedUnknownFlag.status, 1, `Expected --mermaid --unknown failure, got: ${nestedUnknownFlag.stdout}`);
  assert.match(nestedUnknownFlag.stderr, /unknown flag|usage/i);

  assert.deepEqual(validateMermaidInput(validRaw, "inline"), []);
  assert.ok(validateMermaidInput(badRaw, "inline").some((f) => f.line === 2 && /semicolon/i.test(f.message)));

  withFixture(
    {
      "valid-draft.md": "# Draft\n\n```mermaid\nflowchart LR\n    A --> B\n```\n",
      "unclosed-draft.md": "# Draft\n\n```mermaid\nflowchart LR\n    A --> B\nTrailing prose; not mermaid\n",
      "no-mermaid.md": "# Draft\n\n```sql\nSELECT 1;\n```\n",
    },
    (dir) => {
      const okFile = runCli(["--mermaid", join(dir, "valid-draft.md")]);
      assert.equal(okFile.status, 0, `Expected fenced draft pass, got: ${okFile.stderr}`);

      const okEqualsFlag = runCli([`--mermaid=${join(dir, "valid-draft.md")}`]);
      assert.equal(okEqualsFlag.status, 0, `Expected --mermaid=<file> pass, got: ${okEqualsFlag.stderr}`);

      const unclosedFile = runCli(["--mermaid", join(dir, "unclosed-draft.md")]);
      assert.equal(unclosedFile.status, 1, `Expected unclosed draft failure, got: ${unclosedFile.stdout}`);
      assert.match(unclosedFile.stderr, /unclosed/i);
      assert.equal(
        validateMermaidInput("# Draft\n\n```mermaid\nsequenceDiagram\n    Api->>PG: ok\nTrailing; prose\n", "unclosed").length,
        1,
      );

      const noMermaidFile = runCli(["--mermaid", join(dir, "no-mermaid.md")]);
      assert.equal(noMermaidFile.status, 1, `Expected no-mermaid draft failure, got: ${noMermaidFile.stdout}`);
      assert.match(noMermaidFile.stderr, /no mermaid/i);

      const missingFile = runCli(["--mermaid", join(dir, "missing.md")]);
      assert.equal(missingFile.status, 1, `Expected missing file failure, got: ${missingFile.stdout}`);
    },
  );
});

test("rejects Latin abbreviations and serves/stands as on all 0001+ ADRs while allowing code, comments, URLs, GLOSSARY, and VISION", () => {
  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\nLegacy prose (e.g., stays allowed in glossary).\n",
      "docs/VISION.md": "# Vision\n\nThis serves as the vision prose.\n",
      "docs/adr/0001-egypt-first-scope.md": [
        "# ADR-0001: Clean prose",
        "",
        "Status: accepted",
        "",
        "<!-- e.g., hidden in HTML comment and serves as comment -->",
        "",
        "## Context",
        "",
        "Inline code `e.g., i.e., etc., serves as, stands as` and [link](https://example.com/etc.) stay allowed.",
        "",
        "```text",
        "e.g., fenced text serves as example",
        "```",
        "",
        "## Decision",
        "",
        "Write plain English.",
        "",
        "## Consequences",
        "",
        "Clean.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "docs/adr/0001-egypt-first-scope.md": [
        "# ADR-0001: Bad early prose",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Configurable default (e.g., 4 hours) and short note (i.e., strict) and more, etc.",
        "Customer, not ChromoSphere, serves as the Art. 92 controller.",
        "This layer stands as the boundary.",
        "",
        "## Decision",
        "",
        "Use plain words.",
        "",
        "## Consequences",
        "",
        "Caught uniformly on 0001+.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir).filter((f) => f.file === "docs/adr/0001-egypt-first-scope.md");
      const msgs = findings.map((f) => `${f.line}:${f.message}`);
      assert.ok(findings.some((f) => f.line === 7 && /e\.g\./i.test(f.message)), `Missing e.g.: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 7 && /i\.e\./i.test(f.message)), `Missing i.e.: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 7 && /etc\./i.test(f.message)), `Missing etc.: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 8 && /serves as/i.test(f.message)), `Missing serves as: ${msgs}`);
      assert.ok(findings.some((f) => f.line === 9 && /stands as/i.test(f.message)), `Missing stands as: ${msgs}`);
    },
  );
});

test("rejects grilling shorthand (Cut A / Cut 1) across domain docs while allowing code, comments, and plain English", () => {
  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\nDo not cut a corner or cut 10% in `Cut A` examples.\n",
      "docs/VISION.md": "# Vision\n\n<!-- Cut B in comment --> We cut a clear boundary.\n",
      "docs/adr/0002-sample-decision.md": [
        "# ADR-0002: Sample decision",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Inline `Cut 1` and [link](https://example.com/Cut%20A) stay ignored.",
        "",
        "```text",
        "Cut A in code block stays ignored.",
        "```",
        "",
        "## Decision",
        "",
        "Use plain English.",
        "",
        "## Consequences",
        "",
        "Clean.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "GLOSSARY.md": VALID_BASE["GLOSSARY.md"] + "\nFollow Cut A states.\n",
      "docs/VISION.md": "# Vision\n\nShips Cut 2 taxonomy.\n",
      "docs/adr/0002-sample-decision.md": [
        "# ADR-0002: Sample decision",
        "",
        "Status: accepted",
        "",
        "## Context",
        "",
        "Adopted Cut A and Cut 1 rules.",
        "",
        "## Decision",
        "",
        "Keep clear prose.",
        "",
        "## Consequences",
        "",
        "Caught.",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      assert.ok(
        findings.some((f) => f.file === "GLOSSARY.md" && /Cut A/.test(f.message)),
        `Expected GLOSSARY Cut A finding, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/VISION.md" && /Cut 2/.test(f.message)),
        `Expected VISION Cut 2 finding, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0002-sample-decision.md" && /Cut A/.test(f.message)),
        `Expected ADR Cut A finding, got: ${JSON.stringify(findings)}`,
      );
      assert.ok(
        findings.some((f) => f.file === "docs/adr/0002-sample-decision.md" && /Cut 1/.test(f.message)),
        `Expected ADR Cut 1 finding, got: ${JSON.stringify(findings)}`,
      );
    },
  );
});

test("passes on the live repository domain docs with zero findings and zero warnings", () => {
  const { findings, warnings } = validateDomainDocsWithWarnings(REPO_ROOT);
  assert.deepEqual(findings, []);
  assert.deepEqual(warnings, []);
});

test("validates CODING_STANDARDS.md and docs/standards/*.md links, hygiene, and vs. without ADR-only friction", () => {
  withFixture(
    {
      ...VALID_BASE,
      "CODING_STANDARDS.md": [
        "# ChromoSphere coding standards",
        "",
        "Grounded in [docs/VISION.md](docs/VISION.md), [GLOSSARY.md](GLOSSARY.md), and [ADR-0001](docs/adr/0001-egypt-first-scope.md).",
        "",
        "- **Bold-colon reference bullet:** Allowed in standards guides, and serves as the shared entry point.",
        "- **HTML entities and link labels:** Supports R&amp;D&nbsp;notes and [Temporal vs. Postgres](https://example.com/issue/97).",
        "- **Inline code:** `CREATE INDEX ix_demo ON demo(id);`, `ADR-0001`, and `e.g., vs.` stay ignored.",
        "<!-- HTML comment; e.g., vs. ignored -->",
        "",
        "```sql",
        "SELECT 1; -- semicolon and vs. in fenced code stay allowed",
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        "    Api --> DB",
        "```",
        "",
      ].join("\n"),
      "docs/standards/backend-dotnet.md": [
        "# Backend `.NET 10` standards",
        "",
        "Read [CODING_STANDARDS.md](../../CODING_STANDARDS.md) and [ADR-0002](../adr/0002-sample-decision.md).",
        "",
        "- **Reference bullet:** Allowed here. Plain prose stands as allowed too.",
        "- **Code sample:** Bad: `public sealed record Dto(Guid Id, string Status);` and inline `ADR-0002` stay ignored.",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "CODING_STANDARDS.md": [
        "# Chromosphere coding standards",
        "",
        "Broken [guide](docs/standards/missing.md) and unlinked ADR-0001.",
        "Compare Node vs. Bun (e.g., startup) and keep VERIFY-TODO out — or 1\u20132 steps; bad semicolon.",
        "Follow Cut A shorthand.",
        "",
      ].join("\n"),
      "docs/standards/backend-dotnet.md": [
        "# Backend standards",
        "",
        "Broken [ADR](../adr/0099-missing.md) and unlinked ADR-0002.",
        "Chromosphere checks i.e. strict pins, etc., and React vs. Vue; prose semicolon.",
        "",
        "```mermaid",
        "sequenceDiagram",
        "    Api->>PG: Query; bad",
        "```",
        "",
        "```sql",
        "SELECT 1;",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      const rootFindings = findings.filter((f) => f.file === "CODING_STANDARDS.md");
      const stdFindings = findings.filter((f) => f.file === "docs/standards/backend-dotnet.md");

      assert.ok(
        rootFindings.some((f) => f.line === 3 && f.message.includes("docs/standards/missing.md")),
        `Missing broken link in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 3 && /ADR-0001/.test(f.message) && f.message.includes("docs/adr/")),
        `Missing unlinked ADR with docs/adr/ hint: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 4 && /vs\./i.test(f.message)),
        `Missing vs. finding in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 4 && /e\.g\./i.test(f.message)),
        `Missing e.g. finding in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 4 && /VERIFY-TODO/.test(f.message)),
        `Missing VERIFY-TODO in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 4 && /em-dash/i.test(f.message)),
        `Missing em-dash in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 4 && /en-dash/i.test(f.message)),
        `Missing en-dash in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 4 && /semicolon/i.test(f.message)),
        `Missing semicolon in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );
      assert.ok(
        rootFindings.some((f) => f.line === 5 && /Cut A/.test(f.message)),
        `Missing Cut A in CODING_STANDARDS.md: ${JSON.stringify(rootFindings)}`,
      );

      assert.ok(
        stdFindings.some((f) => f.line === 3 && f.message.includes("../adr/0099-missing.md")),
        `Missing broken link in docs/standards/: ${JSON.stringify(stdFindings)}`,
      );
      assert.ok(
        stdFindings.some((f) => f.line === 3 && /ADR-0002/.test(f.message) && f.message.includes("../adr/")),
        `Missing unlinked ADR with ../adr/ hint: ${JSON.stringify(stdFindings)}`,
      );
      assert.ok(
        stdFindings.some((f) => f.line === 4 && /i\.e\./i.test(f.message)),
        `Missing i.e. in docs/standards/: ${JSON.stringify(stdFindings)}`,
      );
      assert.ok(
        stdFindings.some((f) => f.line === 4 && /etc\./i.test(f.message)),
        `Missing etc. in docs/standards/: ${JSON.stringify(stdFindings)}`,
      );
      assert.ok(
        stdFindings.some((f) => f.line === 4 && /vs\./i.test(f.message)),
        `Missing vs. in docs/standards/: ${JSON.stringify(stdFindings)}`,
      );
      assert.ok(
        stdFindings.some((f) => f.line === 4 && /semicolon/i.test(f.message)),
        `Missing semicolon in docs/standards/: ${JSON.stringify(stdFindings)}`,
      );
      assert.ok(
        stdFindings.some((f) => f.line === 8 && /Mermaid/i.test(f.message)),
        `Missing Mermaid finding in docs/standards/: ${JSON.stringify(stdFindings)}`,
      );
      assert.ok(
        stdFindings.some((f) => f.line === 11 && /unclosed/i.test(f.message)),
        `Missing unclosed fence in docs/standards/: ${JSON.stringify(stdFindings)}`,
      );
    },
  );
});

test("validates README.md and docs/onboarding/*.md relative links, Mermaid, unclosed fences, and VERIFY-TODO without ADR prose bans", () => {
  withFixture(
    {
      ...VALID_BASE,
      "README.md": [
        "# ChromoSphere",
        "",
        "Start at [How we work](docs/onboarding/01-how-we-work.md) and [GLOSSARY.md](GLOSSARY.md).",
        "Human prose can mention ADR-0001, HITL vs. AFK, ranges (1\u20135), em-dashes \u2014 or semicolons; tutorials stay natural.",
        "",
      ].join("\n"),
      "docs/onboarding/01-how-we-work.md": [
        "# How ChromoSphere works",
        "",
        "Back to [README](../../README.md) or [Vision](../VISION.md).",
        "Friendly examples (e.g., HITL vs. AFK; 1\u20135 \u2014 ADR-0001) are not blocked by ADR-only prose bans.",
        "",
        "```mermaid",
        "flowchart TD",
        '    Start["Idea"] --> Grill["/grill-with-docs"]',
        "```",
        "",
      ].join("\n"),
    },
    (dir) => {
      assert.deepEqual(validateDomainDocs(dir), []);
    },
  );

  withFixture(
    {
      ...VALID_BASE,
      "README.md": [
        "# Chromosphere",
        "",
        "Broken [link](docs/onboarding/missing.md) and VERIFY-TODO marker.",
        "",
      ].join("\n"),
      "docs/onboarding/01-broken.md": [
        "# Chromosphere onboarding",
        "",
        "Broken [doc](../agents/nope.md) and VERIFY-TODO placeholder.",
        "",
        "```mermaid",
        "flowchart TD",
        "    A[Line 1<br>Line 2] --> B",
        "```",
        "",
        "```bash",
        "echo unclosed",
        "",
      ].join("\n"),
    },
    (dir) => {
      const findings = validateDomainDocs(dir);
      const readmeFindings = findings.filter((f) => f.file === "README.md");
      const onboardingFindings = findings.filter((f) => f.file === "docs/onboarding/01-broken.md");

      assert.ok(
        readmeFindings.some((f) => f.line === 3 && f.message.includes("docs/onboarding/missing.md")),
        `Missing broken relative link in README.md: ${JSON.stringify(readmeFindings)}`,
      );
      assert.ok(
        readmeFindings.some((f) => f.line === 3 && /VERIFY-TODO/.test(f.message)),
        `Missing VERIFY-TODO finding in README.md: ${JSON.stringify(readmeFindings)}`,
      );

      assert.ok(
        onboardingFindings.some((f) => f.line === 3 && f.message.includes("../agents/nope.md")),
        `Missing broken relative link in docs/onboarding/: ${JSON.stringify(onboardingFindings)}`,
      );
      assert.ok(
        onboardingFindings.some((f) => f.line === 3 && /VERIFY-TODO/.test(f.message)),
        `Missing VERIFY-TODO finding in docs/onboarding/: ${JSON.stringify(onboardingFindings)}`,
      );
      assert.ok(
        onboardingFindings.some((f) => f.line === 7 && /Mermaid/i.test(f.message)),
        `Missing Mermaid finding in docs/onboarding/: ${JSON.stringify(onboardingFindings)}`,
      );
      assert.ok(
        onboardingFindings.some((f) => f.line === 10 && /unclosed/i.test(f.message)),
        `Missing unclosed fence finding in docs/onboarding/: ${JSON.stringify(onboardingFindings)}`,
      );
    },
  );
});
