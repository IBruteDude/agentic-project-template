import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateQualityFloor } from "./quality-floor-check.mts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_PATH = join(REPO_ROOT, "scripts", "quality-floor-check.mts");
const NOW = "2026-12-24";

const EMPTY_SUPPRESSIONS = JSON.stringify({ schemaVersion: 1, suppressions: [] }, null, 2);

function withFixture(files: Record<string, string>, fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "quality-floor-check-"));
  try {
    const allFiles = { "suppressions.json": EMPTY_SUPPRESSIONS, ...files };
    for (const [rel, content] of Object.entries(allFiles)) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runCli(root: string, extra: string[] = []): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [CLI_PATH, "--root", root, "--now", NOW, ...extra], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
}

test("passes on the live repository with the approved empty suppressions baseline", () => {
  const result = validateQualityFloor(REPO_ROOT, { now: NOW });
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.equal(result.entries.length, 0);
  assert.ok(result.filesScanned > 0, "expected live repository files to be scanned");
});

test("accepts expanded but valid suppression entries paired with inline suppress(<id>) pointers", () => {
  const entry = {
    id: "QF-001",
    file: "scripts/example.mts",
    rule: "CA2254",
    issue: "#132",
    reason: "Demonstrates a valid paired pointer for the quality-floor fixture.",
    compensating_evidence: "Unit test asserts the paired suppression and expiry handling.",
    owner: "IBruteDude",
    expires: "2027-06-30",
  };
  withFixture(
    {
      "suppressions.json": JSON.stringify({ schemaVersion: 1, suppressions: [entry] }, null, 2),
      "scripts/example.mts": "// suppress(QF-001)\n// @ts-ignore\nexport const value = 1;\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.deepEqual(result.findings, []);
      assert.equal(result.ok, true);
      assert.equal(result.entries.length, 1);
    },
  );
});

test("rejects malformed suppressions.json schema, missing files, and duplicate entries", () => {
  withFixture(
    {
      "suppressions.json": JSON.stringify({ schemaVersion: 2, suppressions: [] }),
      "scripts/example.mts": "export const value = 1;\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "suppressions-schema"),
        `Expected schema finding, got ${JSON.stringify(result.findings)}`,
      );
    },
  );

  const baseEntry = {
    id: "QF-DUP",
    file: "scripts/example.mts",
    rule: "CA2254",
    issue: "#132",
    reason: "Reason text.",
    compensating_evidence: "Evidence text.",
    owner: "IBruteDude",
    expires: "2027-06-30",
  };
  withFixture(
    {
      "suppressions.json": JSON.stringify({
        schemaVersion: 1,
        suppressions: [baseEntry, { ...baseEntry, issue: "#131" }],
      }),
      "scripts/example.mts": "// suppress(QF-DUP)\nexport const value = 1;\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(result.findings.some((f) => f.rule === "suppressions-schema" && /duplicate/i.test(f.message)));
    },
  );

  withFixture(
    {
      "suppressions.json": JSON.stringify({
        schemaVersion: 1,
        suppressions: [{ ...baseEntry, id: "QF-MISSING-FILE", file: "scripts/missing.mts" }],
      }),
      "scripts/example.mts": "export const value = 1;\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some(
          (f) => f.rule === "suppressions-schema" && /does not exist|missing/i.test(f.message),
        ),
      );
    },
  );

  withFixture(
    {
      "suppressions.json": JSON.stringify({
        schemaVersion: 1,
        suppressions: [{ ...baseEntry, id: "QF-BLANK", reason: "   " }],
      }),
      "scripts/example.mts": "export const value = 1;\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(result.findings.some((f) => f.rule === "suppressions-schema"));
    },
  );
});

test("fails closed on every unregistered inline warning suppression family", () => {
  const violations: Array<[string, string, string]> = [
    ["backend/src/ChromoSphere.Core/Example.cs", "#pragma warning disable CA2254\nexport? public static class Example {}\n", "pragma warning disable"],
    ["backend/src/ChromoSphere.Core/IndentedExample.cs", "    # pragma warning disable CA2254\npublic static class IndentedExample {}\n", "indented pragma warning disable"],
    [
      "backend/src/ChromoSphere.Core/Example.cs",
      "using System.Diagnostics.CodeAnalysis;\n[SuppressMessage(\"Category\", \"CA2254\")]\npublic static class Example {}\n",
      "SuppressMessage",
    ],
    [
      "backend/src/ChromoSphere.Core/ChromoSphere.Core.csproj",
      "<Project><PropertyGroup><NoWarn>CA2254</NoWarn></PropertyGroup></Project>\n",
      "NoWarn",
    ],
    ["frontend/app/src/example.ts", "// @ts-ignore\nexport const value = 1;\n", "@ts-ignore"],
    ["frontend/app/src/example.ts", "// @ts-expect-error\nexport const value = 1;\n", "@ts-expect-error"],
    ["frontend/app/src/example.tsx", "// oxlint-disable-next-line no-restricted-imports\nexport const value = 1;\n", "oxlint-disable"],
    ["workers/example.py", "value = 1  # noqa\n", "noqa"],
    ["workers/example.py", "value: int = 1  # type: ignore\n", "type: ignore"],
  ];

  for (const [file, content, expected] of violations) {
    withFixture({ [file]: content }, (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "unregistered-suppression" && f.file === file),
        `Expected unregistered suppression finding for ${expected} in ${file}, got ${JSON.stringify(result.findings)}`,
      );
    });
  }

  // C# preprocessor directives only exist when '#' is the first non-whitespace token on a line;
  // an inline string literal quoting the JasperFx header text is not a warning suppression.
  withFixture(
    {
      "backend/tests/ChromoSphere.Tests/Example.cs":
        'public static class Example { public const string Header = "// <auto-generated/>\\n#pragma warning disable\\n"; }\n',
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.deepEqual(result.findings, []);
      assert.equal(result.ok, true);
    },
  );
});

test("rejects expired suppressions.json entries even when referenced by a pointer", () => {
  const entry = {
    id: "QF-EXPIRED",
    file: "scripts/example.mts",
    rule: "CA2254",
    issue: "#132",
    reason: "Expired fixture entry.",
    compensating_evidence: "Prove-It expired entry rejects.",
    owner: "IBruteDude",
    expires: "2026-12-23",
  };
  withFixture(
    {
      "suppressions.json": JSON.stringify({ schemaVersion: 1, suppressions: [entry] }),
      "scripts/example.mts": "// suppress(QF-EXPIRED)\n// @ts-ignore\nexport const value = 1;\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "expired-suppression" && f.file === "suppressions.json"),
        `Expected expired finding, got ${JSON.stringify(result.findings)}`,
      );
      assert.ok(
        result.findings.some((f) => f.rule === "unregistered-suppression" && f.file === "scripts/example.mts"),
        "Expired entry must not authorize an inline suppression",
      );
    },
  );
});

test("rejects stale suppressions.json entries with no matching inline pointer", () => {
  const entry = {
    id: "QF-STALE",
    file: "scripts/example.mts",
    rule: "CA2254",
    issue: "#132",
    reason: "Unreferenced fixture entry.",
    compensating_evidence: "Prove-It stale entry rejects.",
    owner: "IBruteDude",
    expires: "2027-06-30",
  };
  withFixture(
    {
      "suppressions.json": JSON.stringify({ schemaVersion: 1, suppressions: [entry] }),
      "scripts/example.mts": "export const value = 1;\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "stale-suppression" && /QF-STALE/.test(f.message)),
        `Expected stale finding, got ${JSON.stringify(result.findings)}`,
      );
    },
  );
});

test("scans .devbox Python files for unregistered suppressions and skipped tests while passing clean files", () => {
  const violations: Array<[string, string, string]> = [
    [".devbox/example.py", "value = 1  # noqa\n", "unregistered-suppression"],
    [".devbox/example.py", "value: int = 1  # type: ignore\n", "unregistered-suppression"],
    [
      ".devbox/test_example.py",
      "@unittest.skip(\"temporary\")\ndef test_example():\n    pass\n",
      "skipped-focused-test",
    ],
  ];

  for (const [file, content, expectedRule] of violations) {
    withFixture({ [file]: content }, (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.equal(result.ok, false);
      assert.ok(
        result.findings.some((f) => f.rule === expectedRule && f.file === file),
        `Expected ${expectedRule} finding for ${file}, got ${JSON.stringify(result.findings)}`,
      );
    });
  }

  withFixture(
    {
      ".devbox/clean.py": "def add(a: int, b: int) -> int:\n    return a + b\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.deepEqual(result.findings, []);
      assert.equal(result.ok, true);
      assert.ok(result.filesScanned >= 1);
    },
  );
});

test("rejects skipped or focused tests across C#, JS/TS, and Python without flagging LINQ .Skip()", () => {
  const violations: Array<[string, string]> = [
    ["backend/tests/ChromoSphere.Tests/ExampleTests.cs", "[Fact(Skip = \"temporary\")]\npublic void Example() {}\n"],
    ["backend/tests/ChromoSphere.Tests/ExampleTests.cs", "[Theory(Skip = \"temporary\")]\npublic void Example() {}\n"],
    ["frontend/app/tests/example.test.ts", "test.skip(\"example\", () => {});\n"],
    ["frontend/app/tests/example.test.ts", "it.only(\"example\", () => {});\n"],
    ["frontend/app/tests/example.test.ts", "describe.skip(\"example\", () => {});\n"],
    ["frontend/app/tests/example.test.ts", "suite.only(\"example\", () => {});\n"],
    ["frontend/app/tests/example.test.ts", "function f(items: number[]) { return items.skip(1); }\n"],
    ["workers/tests/test_example.py", "@pytest.mark.skip(reason=\"temporary\")\ndef test_example():\n    pass\n"],
  ];

  for (const [file, content] of violations) {
    withFixture({ [file]: content }, (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "skipped-focused-test" && f.file === file),
        `Expected skipped/focused finding for ${content} in ${file}, got ${JSON.stringify(result.findings)}`,
      );
    });
  }

  withFixture(
    {
      "backend/src/ChromoSphere.Shared/PageRequest.cs":
        "public sealed class PageRequest { public int Skip => 1; public int Take() => Args.Skip(1).Count(); }\n",
      "frontend/app/src/example.ts": "export const value = [1, 2, 3].map((v) => v * 2);\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.deepEqual(result.findings, []);
    },
  );
});

test("rejects lowered analyzer and lint thresholds", () => {
  withFixture(
    {
      "backend/Directory.Build.props":
        "<Project><PropertyGroup><TreatWarningsAsErrors>false</TreatWarningsAsErrors></PropertyGroup></Project>\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "lowered-threshold" && /TreatWarningsAsErrors/.test(f.message)),
      );
    },
  );

  withFixture(
    {
      "backend/Directory.Build.props":
        "<Project><PropertyGroup><EnforceCodeStyleInBuild>false</EnforceCodeStyleInBuild></PropertyGroup></Project>\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "lowered-threshold" && /EnforceCodeStyleInBuild/.test(f.message)),
      );
    },
  );

  withFixture(
    {
      "backend/.editorconfig":
        "[*.cs]\ndotnet_diagnostic.CA2254.severity = error\ndotnet_diagnostic.RS0030.severity = none\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "lowered-threshold" && /RS0030/.test(f.message)),
        `Expected RS0030 lowered severity finding, got ${JSON.stringify(result.findings)}`,
      );
    },
  );

  withFixture(
    {
      "backend/.editorconfig":
        "[*.cs]\ndotnet_diagnostic.CA2254.severity = warning\ndotnet_diagnostic.CA1716.severity = none\n",
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "lowered-threshold" && /CA2254/.test(f.message)),
        "CA2254 must stay error",
      );
      assert.ok(
        result.findings.some((f) => f.rule === "lowered-threshold" && /CA1716/.test(f.message)),
        "Disabling analyzer rules via none must fail",
      );
    },
  );

  withFixture(
    {
      "frontend/app/.oxlintrc.json": JSON.stringify({
        options: { typeAware: true, denyWarnings: true, reportUnusedDisableDirectives: "error" },
        rules: { "no-restricted-imports": "off" },
      }),
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "lowered-threshold" && /no-restricted-imports/.test(f.message)),
      );
    },
  );

  withFixture(
    {
      "frontend/app/.oxlintrc.json": JSON.stringify({
        options: { typeAware: true, denyWarnings: true, reportUnusedDisableDirectives: "error" },
        rules: { "no-restricted-imports": ["error", { paths: [{ name: "react-i18next" }] }] },
        overrides: [
          { files: ["src/i18n/useT.ts"], rules: { "no-restricted-imports": "off" } },
          { files: ["src/**/*.ts"], rules: { "no-restricted-imports": "off" } },
        ],
      }),
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some(
          (f) => f.rule === "lowered-threshold" && /override/i.test(f.message) && /no-restricted-imports/.test(f.message),
        ),
        `Expected broad override finding, got ${JSON.stringify(result.findings)}`,
      );
    },
  );

  withFixture(
    {
      "frontend/app/.oxlintrc.json": JSON.stringify({
        options: { typeAware: true, denyWarnings: false, reportUnusedDisableDirectives: "error" },
        rules: { "no-restricted-imports": ["error", { paths: [{ name: "react-i18next" }] }] },
      }),
    },
    (dir) => {
      const result = validateQualityFloor(dir, { now: NOW });
      assert.ok(
        result.findings.some((f) => f.rule === "lowered-threshold" && /denyWarnings/.test(f.message)),
      );
    },
  );
});

test("quality-floor CLI exits 1 on a bad fixture and 0 on a clean fixture", () => {
  withFixture({ "scripts/bad.mts": "// @ts-ignore\nexport const value = 1;\n" }, (dir) => {
    const failed = runCli(dir);
    assert.equal(failed.status, 1, `${failed.stdout}${failed.stderr}`);
    assert.match(`${failed.stdout}${failed.stderr}`, /unregistered-suppression|quality-floor-check FAILED/);
  });

  withFixture({ "scripts/good.mts": "export const value = 1;\n" }, (dir) => {
    const passed = runCli(dir);
    assert.equal(passed.status, 0, `${passed.stdout}${passed.stderr}`);
    assert.match(String(passed.stdout), /quality-floor-check PASS/);
  });
});
