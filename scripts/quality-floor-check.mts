#!/usr/bin/env node
/**
 * scripts/quality-floor-check.mts — fail-closed quality-floor guard.
 *
 * Validates root `suppressions.json`, rejects unregistered inline warning
 * suppressions, expired or stale registry entries, skipped or focused tests,
 * and lowered analyzer/lint thresholds across the repository. Runs offline on
 * Node 26 LTS with zero external dependencies.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type QualityFloorFinding = {
  file: string;
  line?: number;
  rule: string;
  message: string;
};

export type SuppressionEntry = {
  id: string;
  file: string;
  rule: string;
  issue: string;
  reason: string;
  compensating_evidence: string;
  owner: string;
  expires: string;
};

export type QualityFloorOptions = {
  now?: Date | string;
};

export type QualityFloorResult = {
  ok: boolean;
  findings: QualityFloorFinding[];
  entries: SuppressionEntry[];
  filesScanned: number;
};

const ROOT_SCAN_DIRS = ["src", "apps", "packages", "scripts", "backend", "frontend", "workers", ".devbox"] as const;
const IGNORED_DIRS = new Set([
  "node_modules",
  "bin",
  "obj",
  "dist",
  ".git",
  ".pnpm",
  "coverage",
  "TestResults",
  "__pycache__",
]);
// Scanner harness and Prove-It fixture test files intentionally contain
// forbidden-token literals to exercise this guard.
const SCANNER_SKIP_FILES = new Set([
  "scripts/quality-floor-check.test.mts",
  "scripts/license-check.test.mts",
]);
const CODE_EXTENSIONS = new Set([".cs", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".py"]);
const JS_TS_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const XML_EXTENSIONS = new Set([".csproj", ".props", ".targets", ".fsproj", ".vbproj"]);
const SUPPRESSION_FIELDS = [
  "id",
  "file",
  "rule",
  "issue",
  "reason",
  "compensating_evidence",
  "owner",
  "expires",
] as const;
const ALLOWED_OXLINT_OVERRIDE_FILES = new Set<string>();
const POINTER_PATTERN = /(?:\/\/|#|<!--)\s*suppress\(\s*([A-Za-z0-9._:-]+)\s*\)/g;
const PRAGMA_DISABLE_PATTERN = /^\s*#\s*pragma\s+warning\s+disable\b/;
const SUPPRESS_MESSAGE_PATTERN = /\[\s*(?:assembly\s*:\s*)?SuppressMessage\s*\(/g;
const XUNIT_SKIP_PATTERN = /\[\s*(?:Fact|Theory)\s*\([^\]]*?\bSkip\s*=/g;
const TS_DIRECTIVE_PATTERN = /@ts-(?:ignore|expect-error)\b/;
const OXLINT_DISABLE_PATTERN = /oxlint-(?:disable)\b/;
const JS_SKIP_ONLY_PATTERN =
  /(?:^|[^\w$])(?:test|it|describe|suite|context)\.(?:skip|only|skipIf|todo)\b|\.(?:skip|only)\s*\(/;
const PYTHON_NOQA_PATTERN = /#\s*noqa\b/i;
const PYTHON_TYPE_IGNORE_PATTERN = /#\s*type:\s*ignore\b/;
const PYTHON_SKIP_PATTERN = /@(?:pytest\.mark\.skip\b|unittest\.skip\b)/;
const EDITORCONFIG_DIAGNOSTIC_PATTERN = /^\s*dotnet_diagnostic\.([A-Za-z0-9_]+)\.severity\s*=\s*([A-Za-z]+)\s*$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function toPosixRelative(rootDir: string, absPath: string): string {
  return relative(rootDir, absPath).split(sep).join("/");
}

function extractPointerIds(line: string): string[] {
  const ids: string[] = [];
  POINTER_PATTERN.lastIndex = 0;
  for (const match of line.matchAll(POINTER_PATTERN)) {
    ids.push(match[1]);
  }
  return ids;
}

function resolveNow(now: Date | string | undefined): Date {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  if (typeof now === "string") {
    const parsed = ISO_DATE_PATTERN.test(now) ? new Date(`${now}T00:00:00Z`) : new Date(now);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

function hasPointerInFile(content: string, id: string): boolean {
  for (const line of content.split(/\r?\n/)) {
    if (extractPointerIds(line).includes(id)) return true;
  }
  return false;
}

function isCommentOrBlankLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("<!--")
  );
}

function findAuthorizedEntry(
  fileContent: string,
  line: number,
  relFile: string,
  activeById: ReadonlyMap<string, SuppressionEntry>,
): SuppressionEntry | null {
  const lines = fileContent.split(/\r?\n/);
  const isAuthorizedPointerLine = (pointerLine: string): SuppressionEntry | null => {
    for (const id of extractPointerIds(pointerLine)) {
      const entry = activeById.get(id);
      if (entry && entry.file === relFile) return entry;
    }
    return null;
  };
  if (line >= 1 && line <= lines.length) {
    const sameLine = isAuthorizedPointerLine(lines[line - 1] ?? "");
    if (sameLine) return sameLine;
  }
  for (let candidateLine = line - 1; candidateLine >= 1; candidateLine--) {
    const candidateText = lines[candidateLine - 1] ?? "";
    if (!isCommentOrBlankLine(candidateText)) break;
    const entry = isAuthorizedPointerLine(candidateText);
    if (entry) return entry;
  }
  return null;
}

function parseSuppressions(
  rootDir: string,
  todayUtc: string,
  findings: QualityFloorFinding[],
): { entries: SuppressionEntry[]; activeById: Map<string, SuppressionEntry> } {
  const rel = "suppressions.json";
  const abs = join(rootDir, rel);
  const entries: SuppressionEntry[] = [];
  const activeById = new Map<string, SuppressionEntry>();
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    findings.push({
      file: rel,
      rule: "suppressions-schema",
      message: "Root suppressions.json baseline is missing; expected { schemaVersion: 1, suppressions: [] }.",
    });
    return { entries, activeById };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(abs, "utf8"));
  } catch (error) {
    findings.push({
      file: rel,
      rule: "suppressions-schema",
      message: `suppressions.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { entries, activeById };
  }

  if (!isRecord(parsed)) {
    findings.push({
      file: rel,
      rule: "suppressions-schema",
      message: "suppressions.json root must be a JSON object with schemaVersion and suppressions.",
    });
    return { entries, activeById };
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "schemaVersion" && key !== "suppressions") {
      findings.push({
        file: rel,
        rule: "suppressions-schema",
        message: `Unexpected top-level key '${key}' in suppressions.json.`,
      });
    }
  }
  if (parsed.schemaVersion !== 1) {
    findings.push({
      file: rel,
      rule: "suppressions-schema",
      message: `suppressions.json schemaVersion must be 1 (found ${JSON.stringify(parsed.schemaVersion)}).`,
    });
  }
  if (!Array.isArray(parsed.suppressions)) {
    findings.push({
      file: rel,
      rule: "suppressions-schema",
      message: "suppressions.json 'suppressions' must be an array.",
    });
    return { entries, activeById };
  }

  const seenIds = new Set<string>();
  parsed.suppressions.forEach((rawEntry: unknown, index: number) => {
    if (!isRecord(rawEntry)) {
      findings.push({
        file: rel,
        rule: "suppressions-schema",
        message: `Suppression entry at index ${index} must be an object.`,
      });
      return;
    }
    let entryValid = true;
    for (const key of Object.keys(rawEntry)) {
      if (!(SUPPRESSION_FIELDS as readonly string[]).includes(key)) {
        entryValid = false;
        findings.push({
          file: rel,
          rule: "suppressions-schema",
          message: `Suppression entry at index ${index} has unexpected field '${key}'.`,
        });
      }
    }
    for (const field of SUPPRESSION_FIELDS) {
      const value = rawEntry[field];
      if (typeof value !== "string" || value.trim().length === 0) {
        entryValid = false;
        findings.push({
          file: rel,
          rule: "suppressions-schema",
          message: `Suppression entry at index ${index} requires non-empty string field '${field}'.`,
        });
      }
    }
    if (!entryValid) return;

    const entry: SuppressionEntry = {
      id: (rawEntry.id as string).trim(),
      file: (rawEntry.file as string).trim(),
      rule: (rawEntry.rule as string).trim(),
      issue: (rawEntry.issue as string).trim(),
      reason: (rawEntry.reason as string).trim(),
      compensating_evidence: (rawEntry.compensating_evidence as string).trim(),
      owner: (rawEntry.owner as string).trim(),
      expires: (rawEntry.expires as string).trim(),
    };

    if (seenIds.has(entry.id)) {
      entryValid = false;
      findings.push({
        file: rel,
        rule: "suppressions-schema",
        message: `Duplicate suppression id '${entry.id}'; every entry must have a unique id.`,
      });
    } else {
      seenIds.add(entry.id);
    }

    if (
      entry.file.startsWith("/") ||
      entry.file.includes("\\") ||
      entry.file === ".." ||
      entry.file.startsWith("../") ||
      entry.file.includes("\0")
    ) {
      entryValid = false;
      findings.push({
        file: rel,
        rule: "suppressions-schema",
        message: `Suppression '${entry.id}' file '${entry.file}' must be a repository-relative path.`,
      });
    } else {
      const absFile = resolve(rootDir, entry.file);
      if (!absFile.startsWith(resolve(rootDir) + sep) && absFile !== resolve(rootDir)) {
        entryValid = false;
        findings.push({
          file: rel,
          rule: "suppressions-schema",
          message: `Suppression '${entry.id}' file '${entry.file}' escapes the repository root.`,
        });
      } else if (!existsSync(absFile) || !statSync(absFile).isFile()) {
        entryValid = false;
        findings.push({
          file: rel,
          rule: "suppressions-schema",
          message: `Suppression '${entry.id}' references file '${entry.file}' that does not exist.`,
        });
      }
    }

    if (!isValidIsoDate(entry.expires)) {
      entryValid = false;
      findings.push({
        file: rel,
        rule: "suppressions-schema",
        message: `Suppression '${entry.id}' expires must be a valid ISO date (YYYY-MM-DD).`,
      });
    }

    if (!entryValid) return;

    entries.push(entry);
    if (entry.expires < todayUtc) {
      findings.push({
        file: rel,
        rule: "expired-suppression",
        message: `Suppression '${entry.id}' expired on ${entry.expires} (today is ${todayUtc}); remove it or renew with human approval.`,
      });
      return;
    }
    activeById.set(entry.id, entry);
  });

  for (const entry of entries) {
    const fileAbs = join(rootDir, entry.file);
    if (!existsSync(fileAbs) || !statSync(fileAbs).isFile()) continue;
    const content = readFileSync(fileAbs, "utf8");
    if (!hasPointerInFile(content, entry.id)) {
      findings.push({
        file: rel,
        rule: "stale-suppression",
        message: `Stale suppression entry '${entry.id}' has no matching inline suppress(${entry.id}) pointer in '${entry.file}'.`,
      });
    }
  }

  return { entries, activeById };
}

function severityOfRule(value: unknown): string | null {
  if (typeof value === "string") return value.toLowerCase();
  if (typeof value === "number") return value === 0 ? "off" : value === 1 ? "warn" : value === 2 ? "error" : String(value);
  if (Array.isArray(value) && value.length > 0) return severityOfRule(value[0]);
  return null;
}

function validateOxlintConfig(rel: string, content: string, findings: QualityFloorFinding[]): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    findings.push({
      file: rel,
      rule: "lowered-threshold",
      message: `Invalid .oxlintrc.json (${error instanceof Error ? error.message : String(error)}); lint policy cannot be verified.`,
    });
    return;
  }
  if (!isRecord(parsed)) {
    findings.push({
      file: rel,
      rule: "lowered-threshold",
      message: "Invalid .oxlintrc.json root; expected an object with strict options and rules.",
    });
    return;
  }
  const options = isRecord(parsed.options) ? parsed.options : {};
  if (options.denyWarnings !== true) {
    findings.push({
      file: rel,
      rule: "lowered-threshold",
      message: "oxlint options.denyWarnings must remain true; lowering warnings hides lint regressions.",
    });
  }
  if (options.typeAware !== true) {
    findings.push({
      file: rel,
      rule: "lowered-threshold",
      message: "oxlint options.typeAware must remain true.",
    });
  }
  if (options.reportUnusedDisableDirectives !== "error") {
    findings.push({
      file: rel,
      rule: "lowered-threshold",
      message: "oxlint options.reportUnusedDisableDirectives must remain 'error'.",
    });
  }
  const rules = isRecord(parsed.rules) ? parsed.rules : {};
  if (severityOfRule(rules["no-restricted-imports"]) !== "error") {
    findings.push({
      file: rel,
      rule: "lowered-threshold",
      message: "oxlint rule 'no-restricted-imports' must remain configured as an error.",
    });
  }
  const overrides = Array.isArray(parsed.overrides) ? parsed.overrides : [];
  overrides.forEach((rawOverride: unknown, index: number) => {
    if (!isRecord(rawOverride)) return;
    const overrideRules = isRecord(rawOverride.rules) ? rawOverride.rules : null;
    if (!overrideRules || !Object.prototype.hasOwnProperty.call(overrideRules, "no-restricted-imports")) return;
    const severity = severityOfRule(overrideRules["no-restricted-imports"]);
    if (severity === "error") return;
    const files = Array.isArray(rawOverride.files)
      ? rawOverride.files.filter((item: unknown): item is string => typeof item === "string")
      : [];
    const unauthorized = files.length === 0 || files.some((file) => !ALLOWED_OXLINT_OVERRIDE_FILES.has(file));
    if (unauthorized) {
      findings.push({
        file: rel,
        rule: "lowered-threshold",
        message: `oxlint override #${index} lowers 'no-restricted-imports' to '${severity ?? "unknown"}' for non-allowlisted files (${files.join(", ") || "none"}).`,
      });
    }
  });
}

function validatePackageManifest(rel: string, content: string, findings: QualityFloorFinding[]): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return;
  }
  if (!isRecord(parsed) || !isRecord(parsed.scripts)) return;
  const lint = parsed.scripts.lint;
  if (typeof lint === "string" && lint.includes("oxlint")) {
    if (!lint.includes("--deny-warnings")) {
      findings.push({
        file: rel,
        rule: "lowered-threshold",
        message: "package.json lint script must keep oxlint --deny-warnings.",
      });
    }
    if (!lint.includes("--type-aware")) {
      findings.push({
        file: rel,
        rule: "lowered-threshold",
        message: "package.json lint script must keep oxlint --type-aware.",
      });
    }
  }
}

function validateEditorConfig(
  rel: string,
  content: string,
  findings: QualityFloorFinding[],
): void {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = EDITORCONFIG_DIAGNOSTIC_PATTERN.exec(lines[i]);
    if (!match) continue;
    const ruleId = match[1];
    const severity = match[2].toLowerCase();
    const line = i + 1;
    if (severity === "none" || severity === "silent" || severity === "ignore") {
      findings.push({
        file: rel,
        line,
        rule: "lowered-threshold",
        message: `dotnet_diagnostic.${ruleId}.severity = ${match[2]} disables an analyzer rule.`,
      });
      continue;
    }
    if (ruleId.toUpperCase() === "CA2254" && severity !== "error") {
      findings.push({
        file: rel,
        line,
        rule: "lowered-threshold",
        message: `dotnet_diagnostic.CA2254.severity must stay 'error' (found '${match[2]}').`,
      });
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (/^dotnet_analyzer_diagnostic\.(?:category-)?severity\s*=\s*(?:none|silent|ignore)$/i.test(trimmed)) {
      findings.push({
        file: rel,
        line: i + 1,
        rule: "lowered-threshold",
        message: "Global dotnet_analyzer_diagnostic severity must not be lowered to none/silent/ignore.",
      });
    }
  }
}

function scanXmlFile(
  rel: string,
  content: string,
  findings: QualityFloorFinding[],
): void {
  const noWarnPattern = /<NoWarn(?:\s[^>]*)?>([\s\S]*?)<\/NoWarn>/gi;
  for (const match of content.matchAll(noWarnPattern)) {
    if ((match[1] ?? "").trim().length === 0) continue;
    findings.push({
      file: rel,
      line: lineNumberAt(content, match.index ?? 0),
      rule: "unregistered-suppression",
      message: `MSBuild <NoWarn> widening '${(match[1] ?? "").trim()}' must be fixed at the root cause or registered in suppressions.json with an inline suppress(<id>) pointer.`,
    });
  }
  const literalSuppressionPattern = /<WarningsNotAsErrors(?:\s[^>]*)?>([\s\S]*?)<\/WarningsNotAsErrors>/gi;
  for (const match of content.matchAll(literalSuppressionPattern)) {
    if ((match[1] ?? "").trim().length === 0) continue;
    findings.push({
      file: rel,
      line: lineNumberAt(content, match.index ?? 0),
      rule: "lowered-threshold",
      message: `<WarningsNotAsErrors> weakens TreatWarningsAsErrors (${(match[1] ?? "").trim()}).`,
    });
  }
  const propertyChecks: Array<[string, RegExp, (value: string) => boolean, string]> = [
    [
      "TreatWarningsAsErrors",
      /<TreatWarningsAsErrors(?:\s[^>]*)?>([\s\S]*?)<\/TreatWarningsAsErrors>/gi,
      (v) => v.trim().toLowerCase() === "true",
      "TreatWarningsAsErrors must remain true.",
    ],
    [
      "EnforceCodeStyleInBuild",
      /<EnforceCodeStyleInBuild(?:\s[^>]*)?>([\s\S]*?)<\/EnforceCodeStyleInBuild>/gi,
      (v) => v.trim().toLowerCase() === "true",
      "EnforceCodeStyleInBuild must remain true.",
    ],
    [
      "EnableNETAnalyzers",
      /<EnableNETAnalyzers(?:\s[^>]*)?>([\s\S]*?)<\/EnableNETAnalyzers>/gi,
      (v) => v.trim().toLowerCase() === "true",
      "EnableNETAnalyzers must remain true.",
    ],
    [
      "RunAnalyzers",
      /<RunAnalyzers(?:\s[^>]*)?>([\s\S]*?)<\/RunAnalyzers>/gi,
      (v) => v.trim().toLowerCase() !== "false",
      "RunAnalyzers must not be disabled.",
    ],
    [
      "AnalysisLevel",
      /<AnalysisLevel(?:\s[^>]*)?>([\s\S]*?)<\/AnalysisLevel>/gi,
      (v) => new Set(["latest", "latest-recommended", "latest-all"]).has(v.trim().toLowerCase()),
      "AnalysisLevel must remain latest-recommended or stricter.",
    ],
  ];
  for (const [name, pattern, isValid, message] of propertyChecks) {
    for (const match of content.matchAll(pattern)) {
      const value = (match[1] ?? "").trim();
      if (!isValid(value)) {
        findings.push({
          file: rel,
          line: lineNumberAt(content, match.index ?? 0),
          rule: "lowered-threshold",
          message: `${message} (found ${name}='${value}').`,
        });
      }
    }
  }
}

function scanSourceFile(
  rel: string,
  content: string,
  findings: QualityFloorFinding[],
): void {
  const ext = extname(rel).toLowerCase();
  const base = basename(rel);
  if (base === ".editorconfig") {
    validateEditorConfig(rel, content, findings);
    return;
  }
  if (base === "package.json") {
    validatePackageManifest(rel, content, findings);
    return;
  }
  if (base === ".oxlintrc.json") {
    validateOxlintConfig(rel, content, findings);
    return;
  }
  if (XML_EXTENSIONS.has(ext)) {
    scanXmlFile(rel, content, findings);
    return;
  }
  if (!CODE_EXTENSIONS.has(ext)) return;

  const lines = content.split(/\r?\n/);
  if (ext === ".cs") {
    for (let i = 0; i < lines.length; i++) {
      if (PRAGMA_DISABLE_PATTERN.test(lines[i])) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "unregistered-suppression",
          message: "C# '#pragma warning disable' directive must be replaced by a root-cause fix or registered with a paired inline suppress(<id>) pointer.",
        });
      }
      if (TS_DIRECTIVE_PATTERN.test(lines[i])) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "unregistered-suppression",
          message: "TypeScript suppression directive (@ts-* pragma) is not valid in C# and is rejected.",
        });
      }
    }
    SUPPRESS_MESSAGE_PATTERN.lastIndex = 0;
    for (const match of content.matchAll(SUPPRESS_MESSAGE_PATTERN)) {
      findings.push({
        file: rel,
        line: lineNumberAt(content, match.index ?? 0),
        rule: "unregistered-suppression",
        message: "[SuppressMessage] attribute must be fixed at the root cause or registered with a paired inline suppress(<id>) pointer.",
      });
    }
    XUNIT_SKIP_PATTERN.lastIndex = 0;
    for (const match of content.matchAll(XUNIT_SKIP_PATTERN)) {
      findings.push({
        file: rel,
        line: lineNumberAt(content, match.index ?? 0),
        rule: "skipped-focused-test",
        message: "Skipped xUnit test ([Fact]/[Theory] Skip=...) is forbidden; fix the test and keep it active.",
      });
    }
    return;
  }

  if (JS_TS_EXTENSIONS.has(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (TS_DIRECTIVE_PATTERN.test(line)) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "unregistered-suppression",
          message: "TypeScript suppression directive (@ts-* pragma) is forbidden unless paired with a registered inline suppress(<id>) pointer.",
        });
      }
      if (OXLINT_DISABLE_PATTERN.test(line)) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "unregistered-suppression",
          message: "oxlint disable directive is forbidden unless paired with a registered inline suppress(<id>) pointer.",
        });
      }
      if (JS_SKIP_ONLY_PATTERN.test(line)) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "skipped-focused-test",
          message: "Skipped or focused JS/TS test modifier (skip/only) is forbidden; keep every test active.",
        });
      }
    }
    return;
  }

  if (ext === ".py") {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (PYTHON_NOQA_PATTERN.test(line) || PYTHON_TYPE_IGNORE_PATTERN.test(line)) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "unregistered-suppression",
          message: "Python inline suppression (# noqa / # type: ignore) is forbidden unless paired with a registered inline suppress(<id>) pointer.",
        });
      }
      if (PYTHON_SKIP_PATTERN.test(line)) {
        findings.push({
          file: rel,
          line: i + 1,
          rule: "skipped-focused-test",
          message: "Skipped Python test (@pytest.mark.skip / @unittest.skip) is forbidden; keep every test active.",
        });
      }
    }
  }
}

function collectFiles(rootDir: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (IGNORED_DIRS.has(name)) continue;
        walk(full);
        continue;
      }
      if (!st.isFile()) continue;
      const rel = toPosixRelative(rootDir, full);
      if (SCANNER_SKIP_FILES.has(rel)) continue;
      const ext = extname(name).toLowerCase();
      const base = basename(name);
      if (
        CODE_EXTENSIONS.has(ext) ||
        XML_EXTENSIONS.has(ext) ||
        base === ".editorconfig" ||
        base === "package.json" ||
        base === ".oxlintrc.json"
      ) {
        files.push(full);
      }
    }
  };
  for (const dir of ROOT_SCAN_DIRS) walk(join(rootDir, dir));
  return files;
}

export function validateQualityFloor(
  rootDir: string,
  options: QualityFloorOptions = {},
): QualityFloorResult {
  const root = resolve(rootDir);
  const now = resolveNow(options.now);
  const todayUtc = now.toISOString().slice(0, 10);
  const findings: QualityFloorFinding[] = [];
  const { entries, activeById } = parseSuppressions(root, todayUtc, findings);
  const files = collectFiles(root);

  for (const abs of files) {
    const rel = toPosixRelative(root, abs);
    let content: string;
    try {
      content = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const fileFindings: QualityFloorFinding[] = [];
    scanSourceFile(rel, content, fileFindings);
    for (const finding of fileFindings) {
      if (finding.rule === "unregistered-suppression" && finding.line !== undefined) {
        const authorized = findAuthorizedEntry(content, finding.line, rel, activeById);
        if (authorized) continue;
      }
      findings.push(finding);
    }
  }

  findings.sort((a, b) => {
    const file = a.file.localeCompare(b.file);
    if (file !== 0) return file;
    const line = (a.line ?? 0) - (b.line ?? 0);
    if (line !== 0) return line;
    const rule = a.rule.localeCompare(b.rule);
    if (rule !== 0) return rule;
    return a.message.localeCompare(b.message);
  });

  return {
    ok: findings.length === 0,
    findings,
    entries,
    filesScanned: files.length,
  };
}

type CliOptions = { root: string; now?: string };

function parseCliArgs(argv: readonly string[], defaultRoot: string): CliOptions {
  let root = defaultRoot;
  let now: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--root") {
      const value = argv[++i];
      if (!value) throw new Error("--root requires a directory path");
      root = resolve(value);
    } else if (arg === "--now") {
      const value = argv[++i];
      if (!value) throw new Error("--now requires an ISO date (YYYY-MM-DD)");
      now = value;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/quality-floor-check.mts [--root <dir>] [--now YYYY-MM-DD]");
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return now === undefined ? { root } : { root, now };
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
  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let options: CliOptions;
  try {
    options = parseCliArgs(process.argv.slice(2), defaultRoot);
  } catch (error) {
    console.error(`quality-floor-check FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const result = validateQualityFloor(options.root, options.now === undefined ? {} : { now: options.now });
  if (!result.ok) {
    console.error(`quality-floor-check FAILED (${result.findings.length}):`);
    for (const finding of result.findings) {
      const loc = finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file;
      console.error(`  ${loc}: ${finding.rule}: ${finding.message}`);
    }
    process.exit(1);
  }
  console.log(
    `quality-floor-check PASS: ${result.entries.length} approved suppression(s), ${result.filesScanned} file(s) scanned.`,
  );
}
