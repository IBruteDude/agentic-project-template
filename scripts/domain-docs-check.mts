#!/usr/bin/env node
/**
 * scripts/domain-docs-check.mts — deterministic validator for
 * domain documents (GLOSSARY.md, docs/adr/NNNN-*.md, docs/VISION.md),
 * standards documents (CODING_STANDARDS.md, docs/standards/*.md),
 * and human onboarding documents (README.md, docs/onboarding/*.md).
 *
 * Runs natively on Node 26 LTS (compatible with Node 22+; no tsx or node_modules required).
 * Exit 0 on pass, 1 on fail with actionable file:rule:fix lines.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type DomainDocFinding = {
  file: string;
  line?: number;
  message: string;
};

export type DomainDocValidationResult = {
  findings: DomainDocFinding[];
  warnings: DomainDocFinding[];
};

type FenceBlock = {
  lang: string;
  openLine: number;
  startContentLine: number;
  lines: string[];
  closed: boolean;
};

type DocFile = {
  rel: string;
  absPath: string;
  lines: string[];
  nonFence: boolean[];
  fences: FenceBlock[];
};

const IGNORED_ADR_FILES = new Set(["README.md", "0000-template.md"]);
const ADR_FILENAME_RE = /^(\d{4})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const ADR_STATUS_RE = /^Status:\s*(proposed|accepted|deprecated|superseded(?:\s+\S.*)?)$/;
const ADR_SUPERSEDED_STATUS_RE = /^Status:\s*superseded(?:\s|$)/;
const ADR_SUPERSEDED_BY_PREFIX_RE = /^Status:\s*superseded by\s+/;
const ADR_REPLACEMENT_LINK_RE =
  /\[ADR-(\d{4})\]\((\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md)(?:[?#\s][^)]*)?\)/g;
const REQUIRED_ADR_SECTIONS = ["## Context", "## Decision", "## Consequences"] as const;
const MARKDOWN_LINK_RE = /\[[^\]]*\]\(([^)]+)\)/g;
const BARE_ADR_RE = /\bADR-\d{4}\b/g;
const GLOSSARY_TERM_RE = /^\*\*([^*]+?)\*\*:(?:\s+(.*))?$/;
const GLOSSARY_COLON_INSIDE_BOLD_RE = /^\*\*([^*]+?):\*\*(?:\s+(.*))?$/;
const GLOSSARY_AVOID_RE = /^_Avoid_:(.*)$/;
const GLOSSARY_MAX_AVOID_ITEMS = 3;
const GLOSSARY_MAX_SENTENCES = 2;
const GLOSSARY_MAX_WORDS = 45;
const ADR_LIST_BOLD_COLON_RE = /^\s*(?:[-*]|\d+\.)\s+\*\*[^*]+?(?::\*\*|\*\*:)\s+\S/;
const ADR_LATIN_ABBREV_RE = /\b(?:e\.g\.|i\.e\.|etc\.)(?![A-Za-z0-9_])/gi;
const STANDARDS_VS_RE = /\bvs\.(?![A-Za-z0-9_])/gi;
const HTML_ENTITY_RE = /&(?:[A-Za-z][A-Za-z0-9]+|#[0-9]+|#x[0-9a-fA-F]+);/g;
const ADR_FANCY_IS_RE = /\b(?:serves|stands)\s+as\b/gi;
const GRILLING_CUT_SHORTHAND_RE = /\bCut\s+(?:[A-Z]|[1-9])\b/g;
const MERMAID_FLOWCHART_HEADER_RE = /^(?:flowchart|graph)(?:\s+(?:TB|TD|BT|RL|LR))?\s*$/;
const MERMAID_FIXED_HEADER_RE = /^(?:sequenceDiagram|stateDiagram-v2|stateDiagram|classDiagram|erDiagram|xychart-beta)\s*$/;
const MERMAID_HTML_TAG_RE =
  /<\/?(?:br|b|i|u|s|em|strong|small|sub|sup|div|span|p|a|hr|code|pre|ul|ol|li|table|tr|td|th|img|font|h[1-6])(?:\s[^>]*)?\/?>/i;
const MERMAID_ER_REVERSED_RE = /(?:--|\.\.)(?:\|o|\}o|\}\|)|(?:o\||o\{|\|\{)(?:--|\.\.)/;
const MERMAID_SEQ_BLOCK_OPEN_RE = /^(?:alt|opt|loop|par|critical|break|rect|box)(?:\s|$)/;
const MERMAID_SUBGRAPH_OPEN_RE = /^subgraph(?:\s|$)/;
const MERMAID_END_RE = /^end\s*$/;
const MERMAID_FLOW_EDGE_SEP_RE =
  /-->|---|--o|--x|==>|===|-\.->|-\.-|\s-\.|-\.\s|\.\->|~~~|<--|o--|x--|:::|;|\s+&\s+/;

function parseFences(lines: string[]): { nonFence: boolean[]; fences: FenceBlock[] } {
  const nonFence: boolean[] = new Array(lines.length).fill(true);
  const fences: FenceBlock[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let activeFence: FenceBlock | null = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    if (fenceChar === null) {
      const open = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
        fenceChar = open[1][0] as "`" | "~";
        fenceLen = open[1].length;
        nonFence[i] = false;
        const lang = (open[2].trim().split(/\s+/)[0] ?? "").toLowerCase();
        activeFence = {
          lang,
          openLine: i + 1,
          startContentLine: i + 2,
          lines: [],
          closed: false,
        };
        fences.push(activeFence);
      }
    } else {
      nonFence[i] = false;
      const close = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      if (close.test(trimmed)) {
        if (activeFence) activeFence.closed = true;
        fenceChar = null;
        fenceLen = 0;
        activeFence = null;
      } else if (activeFence) {
        activeFence.lines.push(lines[i]);
      }
    }
  }
  return { nonFence, fences };
}

function loadDocFile(rel: string, absPath: string): DocFile {
  const lines = readFileSync(absPath, "utf8").split(/\r?\n/);
  const { nonFence, fences } = parseFences(lines);
  return { rel, absPath, lines, nonFence, fences };
}

function findInlineCodeClose(line: string, start: number): { ticks: number; close: number } {
  let ticks = 0;
  while (start + ticks < line.length && line[start + ticks] === "`") ticks++;
  const delimiter = "`".repeat(ticks);
  let close = line.indexOf(delimiter, start + ticks);
  while (close !== -1) {
    const before = close > 0 && line[close - 1] === "`";
    const after = close + ticks < line.length && line[close + ticks] === "`";
    if (!before && !after) break;
    close = line.indexOf(delimiter, close + 1);
  }
  return { ticks, close };
}

function stripInlineCode(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      out += line[i++];
      continue;
    }
    const { ticks, close } = findInlineCodeClose(line, i);
    if (close === -1) {
      out += "`".repeat(ticks);
      i += ticks;
    } else {
      i = close + ticks;
    }
  }
  return out;
}

function extractLinkTarget(rawInsideParens: string): string {
  const trimmed = rawInsideParens.trim();
  if (trimmed.startsWith("<")) {
    const end = trimmed.indexOf(">");
    return end === -1 ? trimmed.slice(1) : trimmed.slice(1, end);
  }
  return trimmed.split(/\s+/)[0] ?? "";
}

function checkRelativeLinks(doc: DocFile, findings: DomainDocFinding[]): void {
  const baseDir = dirname(doc.absPath);
  for (let i = 0; i < doc.lines.length; i++) {
    if (!doc.nonFence[i]) continue;
    const withoutCode = stripInlineCode(doc.lines[i]);
    for (const match of withoutCode.matchAll(MARKDOWN_LINK_RE)) {
      const rawTarget = extractLinkTarget(match[1]);
      if (!rawTarget || /^(https?:\/\/|mailto:|#)/i.test(rawTarget)) continue;
      const filePart = rawTarget.split(/[?#]/)[0];
      if (!filePart) continue;
      const targetPath = resolve(baseDir, filePart);
      if (!existsSync(targetPath)) {
        findings.push({
          file: doc.rel,
          line: i + 1,
          message: `Broken relative link '${rawTarget}'; point to an existing repository file.`,
        });
      }
    }
  }
}

function checkUnlinkedAdrRefs(
  doc: DocFile,
  findings: DomainDocFinding[],
  adrLinkPrefix = "",
  skipInlineCode = false,
): void {
  for (let i = 0; i < doc.lines.length; i++) {
    if (!doc.nonFence[i]) continue;
    if (/^#\s+/.test(doc.lines[i])) continue;
    const withoutLinks = doc.lines[i].replace(MARKDOWN_LINK_RE, "");
    const target = skipInlineCode ? stripInlineCode(withoutLinks) : withoutLinks;
    for (const match of target.matchAll(BARE_ADR_RE)) {
      findings.push({
        file: doc.rel,
        line: i + 1,
        message: `Unlinked reference '${match[0]}'; link it as [${match[0]}](${adrLinkPrefix}NNNN-<slug>.md).`,
      });
    }
  }
}

function countDefinitionSentences(text: string): number {
  const visible = stripMarkdownLinkTargets(stripInlineCode(text)).trim();
  if (visible.length === 0) return 0;
  const matches = visible.match(/[.!?]+(?:["')\]]+)?(?=\s|$)/g);
  return matches ? matches.length : 1;
}

function matchGlossaryTermLine(
  trimmedLine: string,
): { term: string; inlineDef: string; colonInsideBold: boolean } | null {
  const canonical = GLOSSARY_TERM_RE.exec(trimmedLine);
  if (canonical) {
    return {
      term: canonical[1].trim(),
      inlineDef: (canonical[2] ?? "").trim(),
      colonInsideBold: false,
    };
  }
  const colonInside = GLOSSARY_COLON_INSIDE_BOLD_RE.exec(trimmedLine);
  if (colonInside) {
    return {
      term: colonInside[1].trim(),
      inlineDef: (colonInside[2] ?? "").trim(),
      colonInsideBold: true,
    };
  }
  return null;
}

function checkGlossaryShape(
  doc: DocFile,
  findings: DomainDocFinding[],
  warnings: DomainDocFinding[],
): void {
  const hasH1 = doc.lines.some((line, idx) => doc.nonFence[idx] && /^#\s+\S/.test(line));
  const hasH2 = doc.lines.some((line, idx) => doc.nonFence[idx] && /^##\s+\S/.test(line));
  if (!hasH1) {
    findings.push({
      file: doc.rel,
      message: "Missing top-level '# <Context>' heading (see GLOSSARY-FORMAT.md).",
    });
  }
  if (!hasH2) {
    findings.push({
      file: doc.rel,
      message: "Missing '## <Section>' heading (see GLOSSARY-FORMAT.md).",
    });
  }

  const seenTerms = new Map<string, number>();
  let i = 0;
  while (i < doc.lines.length) {
    if (!doc.nonFence[i]) {
      i++;
      continue;
    }
    const parsedTerm = matchGlossaryTermLine(doc.lines[i].trim());
    if (!parsedTerm) {
      i++;
      continue;
    }
    const { term, inlineDef, colonInsideBold } = parsedTerm;
    const termLine = i + 1;
    if (colonInsideBold) {
      findings.push({
        file: doc.rel,
        line: termLine,
        message: `Use '**${term}**:' (colon outside bold) instead of '**${term}:**' (see GLOSSARY-FORMAT.md).`,
      });
    }
    const key = term.toLowerCase();
    const prevLine = seenTerms.get(key);
    if (prevLine !== undefined) {
      findings.push({
        file: doc.rel,
        line: termLine,
        message: `Duplicate glossary term '${term}' (already defined at line ${prevLine}); merge into one canonical entry.`,
      });
    } else {
      seenTerms.set(key, termLine);
    }

    const blockLines: string[] = [];
    let j = i + 1;
    while (j < doc.lines.length) {
      if (!doc.nonFence[j]) break;
      const trimmed = doc.lines[j].trim();
      if (trimmed === "" || /^##\s+/.test(trimmed) || matchGlossaryTermLine(trimmed) !== null) break;
      blockLines.push(trimmed);
      j++;
    }

    const avoidMatches = blockLines
      .map((line) => GLOSSARY_AVOID_RE.exec(line))
      .filter((m): m is RegExpExecArray => m !== null);
    const defLines = blockLines.filter((line) => !GLOSSARY_AVOID_RE.test(line));

    if (inlineDef.length === 0 && defLines.length === 0) {
      findings.push({
        file: doc.rel,
        line: termLine,
        message: `Glossary term '${term}' is missing a definition body immediately below the heading.`,
      });
    } else {
      const fullDef = [inlineDef, ...defLines].filter(Boolean).join(" ").trim();
      const visibleDef = stripMarkdownLinkTargets(stripInlineCode(fullDef)).trim();
      const wordCount = visibleDef.length === 0 ? 0 : visibleDef.split(/\s+/).filter(Boolean).length;
      const sentences = countDefinitionSentences(fullDef);
      if (sentences > GLOSSARY_MAX_SENTENCES || wordCount > GLOSSARY_MAX_WORDS) {
        warnings.push({
          file: doc.rel,
          line: termLine,
          message: `Glossary term '${term}' definition is ${sentences} sentence(s) / ${wordCount} words (recommended 1-2 sentences, <= ${GLOSSARY_MAX_WORDS} words).`,
        });
      }
    }

    if (avoidMatches.length > 0) {
      const parsedAvoidLists = avoidMatches.map((m) =>
        m[1]
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      );
      if (parsedAvoidLists.some((items) => items.length === 0)) {
        findings.push({
          file: doc.rel,
          line: termLine,
          message: `Glossary term '${term}' has an empty '_Avoid_:' line; list avoided synonyms or omit the line.`,
        });
      }
      const totalAvoidItems = parsedAvoidLists.reduce((sum, items) => sum + items.length, 0);
      if (totalAvoidItems > GLOSSARY_MAX_AVOID_ITEMS) {
        warnings.push({
          file: doc.rel,
          line: termLine,
          message: `Glossary term '${term}' lists ${totalAvoidItems} '_Avoid_:' items (recommended max ${GLOSSARY_MAX_AVOID_ITEMS} genuine confusion traps).`,
        });
      }
    }

    i = j;
  }
}

function checkAdrListLeadIns(doc: DocFile, findings: DomainDocFinding[]): void {
  for (let i = 0; i < doc.lines.length; i++) {
    if (!doc.nonFence[i]) continue;
    if (ADR_LIST_BOLD_COLON_RE.test(doc.lines[i])) {
      findings.push({
        file: doc.rel,
        line: i + 1,
        message: "Use a period lead-in ('**Label.**') or prose instead of an inline bold-colon header ('**Label:** text') in ADR list items (unslop rule 16).",
      });
    }
  }
}

function stripMarkdownLinkTargets(line: string): string {
  return line.replace(/\[([^\]]*)\]\([^)]+\)/g, "[$1]");
}

function stripMarkdownLinks(line: string): string {
  return line.replace(MARKDOWN_LINK_RE, "");
}

function stripHtmlEntities(line: string): string {
  return line.replace(HTML_ENTITY_RE, "");
}

function extractRawVisibleLine(
  line: string,
  state: { inHtmlComment: boolean },
): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (state.inHtmlComment) {
      const closeIdx = line.indexOf("-->", i);
      if (closeIdx === -1) {
        return out;
      }
      state.inHtmlComment = false;
      i = closeIdx + 3;
      continue;
    }
    if (line.startsWith("<!--", i)) {
      state.inHtmlComment = true;
      i += 4;
      continue;
    }
    if (line[i] === "`") {
      const { ticks, close } = findInlineCodeClose(line, i);
      if (close === -1) {
        out += "`".repeat(ticks);
        i += ticks;
      } else {
        i = close + ticks;
      }
      continue;
    }
    out += line[i++];
  }
  return out;
}

function forEachRawVisibleLine(
  doc: DocFile,
  visit: (rawVisible: string, lineNo: number) => void,
): void {
  const commentState = { inHtmlComment: false };
  for (let i = 0; i < doc.lines.length; i++) {
    if (!doc.nonFence[i]) continue;
    visit(extractRawVisibleLine(doc.lines[i], commentState), i + 1);
  }
}

function forEachVisibleProseLine(
  doc: DocFile,
  visit: (prose: string, lineNo: number) => void,
): void {
  forEachRawVisibleLine(doc, (rawVisible, lineNo) => {
    visit(stripMarkdownLinkTargets(rawVisible), lineNo);
  });
}

function checkSharedProseStyle(
  docRel: string,
  line: number,
  prose: string,
  docLabel: "ADR" | "standards",
  findings: DomainDocFinding[],
): void {
  for (const match of prose.matchAll(ADR_LATIN_ABBREV_RE)) {
    findings.push({
      file: docRel,
      line,
      message: `Latin abbreviation '${match[0]}' found in ${docLabel} prose; write plain English ('for example', 'that is', or say the list is partial) instead (technical-writing).`,
    });
  }
  if (stripHtmlEntities(prose).includes(";")) {
    const targetLabel = docLabel === "ADR" ? "ADR" : "standards doc";
    findings.push({
      file: docRel,
      line,
      message: `Prose semicolon (;) found in ${targetLabel}; use periods instead (technical-writing).`,
    });
  }
}

function checkAdrProseStyle(doc: DocFile, findings: DomainDocFinding[]): void {
  forEachVisibleProseLine(doc, (prose, line) => {
    checkSharedProseStyle(doc.rel, line, prose, "ADR", findings);
    for (const match of prose.matchAll(ADR_FANCY_IS_RE)) {
      findings.push({
        file: doc.rel,
        line,
        message: `Avoid '${match[0]}' in ADR prose; use 'is' or a direct verb instead (unslop rule 8).`,
      });
    }
  });
}

function checkStandardsProseStyle(doc: DocFile, findings: DomainDocFinding[]): void {
  forEachRawVisibleLine(doc, (rawVisible, line) => {
    const prose = stripMarkdownLinkTargets(rawVisible);
    checkSharedProseStyle(doc.rel, line, prose, "standards", findings);
    const proseWithoutLinks = stripMarkdownLinks(rawVisible);
    for (const match of proseWithoutLinks.matchAll(STANDARDS_VS_RE)) {
      findings.push({
        file: doc.rel,
        line,
        message: `Latin abbreviation '${match[0]}' found in standards prose; write 'versus' instead (technical-writing).`,
      });
    }
  });
}

function checkGrillingShorthand(doc: DocFile, findings: DomainDocFinding[]): void {
  forEachVisibleProseLine(doc, (prose, line) => {
    for (const match of prose.matchAll(GRILLING_CUT_SHORTHAND_RE)) {
      findings.push({
        file: doc.rel,
        line,
        message: `Grilling shorthand '${match[0]}' found in domain doc prose; name the concept directly in plain English.`,
      });
    }
  });
}

function stripDoubleQuotedStrings(line: string): string {
  return line.replace(/"(?:\\.|[^"\\])*"/g, '""');
}

function hasUnquotedFlowchartBracketSpecials(line: string): boolean {
  const trimmed = line.trim();
  if (/^(?:classDef|class|style|linkStyle|click)(?:\s|$)/.test(trimmed)) return false;

  let i = 0;
  let inQuote = false;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '"') {
      inQuote = !inQuote;
      i++;
      continue;
    }
    if (inQuote) {
      i++;
      continue;
    }
    if (ch === "[" && i > 0 && /[A-Za-z0-9_-]/.test(line[i - 1])) {
      if (line[i + 1] === '"') {
        i++;
        continue;
      }
      const rest = line.slice(i + 1);
      const edgeMatch = MERMAID_FLOW_EDGE_SEP_RE.exec(rest);
      const segmentEnd = edgeMatch ? i + 1 + edgeMatch.index : line.length;
      const closeIdx = line.lastIndexOf("]", segmentEnd - 1);
      if (closeIdx <= i) {
        i++;
        continue;
      }
      const rawBody = line.slice(i + 1, closeIdx);
      let inner = rawBody;
      if (
        (rawBody.startsWith("(") && rawBody.endsWith(")") && rawBody.length >= 2) ||
        (rawBody.startsWith("[") && rawBody.endsWith("]") && rawBody.length >= 2) ||
        ((rawBody.startsWith("/") || rawBody.startsWith("\\")) &&
          (rawBody.endsWith("/") || rawBody.endsWith("\\")) &&
          rawBody.length >= 2)
      ) {
        inner = rawBody.slice(1, -1);
      }
      const isQuotedInner = inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2;
      if (!isQuotedInner && /[()[\]]/.test(inner)) {
        return true;
      }
      i = closeIdx + 1;
      continue;
    }
    i++;
  }
  return false;
}

function closeMermaidBlock(
  blockOpenLines: number[],
  file: string,
  lineNo: number,
  label: string,
  findings: DomainDocFinding[],
): void {
  if (blockOpenLines.length === 0) {
    findings.push({
      file,
      line: lineNo,
      message: `Unmatched 'end' in Mermaid ${label} block.`,
    });
  } else {
    blockOpenLines.pop();
  }
}

function validateMermaidBlock(
  file: string,
  openLine: number,
  startContentLine: number,
  lines: string[],
  findings: DomainDocFinding[],
): void {
  let headerIdx = -1;
  let header = "";
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length === 0 || trimmed.startsWith("%%")) continue;
    headerIdx = i;
    header = trimmed;
    break;
  }

  if (headerIdx === -1) {
    findings.push({
      file,
      line: openLine,
      message: "Empty Mermaid diagram block; add a supported diagram header (flowchart, sequenceDiagram, stateDiagram-v2, erDiagram, classDiagram, or xychart-beta).",
    });
    return;
  }

  type DiagramKind = "flowchart" | "sequence" | "state" | "er" | "other";
  let kind: DiagramKind | null = null;
  if (MERMAID_FLOWCHART_HEADER_RE.test(header)) {
    kind = "flowchart";
  } else if (MERMAID_FIXED_HEADER_RE.test(header)) {
    if (header === "sequenceDiagram") kind = "sequence";
    else if (header === "stateDiagram" || header === "stateDiagram-v2") kind = "state";
    else if (header === "erDiagram") kind = "er";
    else kind = "other";
  }

  if (kind === null) {
    findings.push({
      file,
      line: startContentLine + headerIdx,
      message: `Unsupported Mermaid diagram header '${header}'; use flowchart, graph, sequenceDiagram, stateDiagram-v2, stateDiagram, classDiagram, erDiagram, or xychart-beta.`,
    });
    return;
  }

  const blockOpenLines: number[] = [];
  let braceDepth = 0;
  let firstUnclosedBraceLine = openLine;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lineNo = startContentLine + i;
    if (trimmed.length === 0 || trimmed.startsWith("%%")) continue;

    if (MERMAID_HTML_TAG_RE.test(trimmed)) {
      findings.push({
        file,
        line: lineNo,
        message: "Raw HTML tag found inside Mermaid diagram; use plain text instead of HTML tags.",
      });
    }

    if ((kind === "sequence" || kind === "state") && trimmed.includes(";")) {
      findings.push({
        file,
        line: lineNo,
        message: `Semicolon (;) found in Mermaid ${header} line; replace with a comma or period to avoid parser breaks.`,
      });
    }

    if (kind === "er") {
      const noQuotes = stripDoubleQuotedStrings(trimmed);
      if (MERMAID_ER_REVERSED_RE.test(noQuotes)) {
        findings.push({
          file,
          line: lineNo,
          message: "Reversed erDiagram cardinality token; use left-side |o/||/}o/}| and right-side o|/||/o{/|{.",
        });
      }
    }

    if (kind === "flowchart") {
      if (hasUnquotedFlowchartBracketSpecials(raw)) {
        findings.push({
          file,
          line: lineNo,
          message: 'Unquoted parentheses or brackets in flowchart node label; wrap the label in double quotes, e.g. id["Label (Extra)"].',
        });
      }
      if (MERMAID_SUBGRAPH_OPEN_RE.test(trimmed)) {
        blockOpenLines.push(lineNo);
      } else if (MERMAID_END_RE.test(trimmed)) {
        closeMermaidBlock(blockOpenLines, file, lineNo, "flowchart subgraph", findings);
      }
    }

    if (kind === "sequence") {
      if (MERMAID_SEQ_BLOCK_OPEN_RE.test(trimmed)) {
        blockOpenLines.push(lineNo);
      } else if (MERMAID_END_RE.test(trimmed)) {
        closeMermaidBlock(blockOpenLines, file, lineNo, "sequenceDiagram", findings);
      }
    }

    if (kind === "state") {
      const noQuotes = stripDoubleQuotedStrings(trimmed);
      for (const ch of noQuotes) {
        if (ch === "{") {
          if (braceDepth === 0) firstUnclosedBraceLine = lineNo;
          braceDepth++;
        } else if (ch === "}") {
          braceDepth--;
          if (braceDepth < 0) {
            findings.push({
              file,
              line: lineNo,
              message: "Unmatched '}' in Mermaid stateDiagram block.",
            });
            braceDepth = 0;
          }
        }
      }
    }
  }

  for (const unclosedLine of blockOpenLines) {
    findings.push({
      file,
      line: unclosedLine,
      message:
        kind === "flowchart"
          ? "Unclosed Mermaid flowchart 'subgraph' block; add a matching 'end'."
          : "Unclosed Mermaid sequenceDiagram block; add a matching 'end'.",
    });
  }

  if (kind === "state" && braceDepth > 0) {
    findings.push({
      file,
      line: firstUnclosedBraceLine,
      message: "Unclosed '{' in Mermaid stateDiagram block; add a matching '}'.",
    });
  }
}

function checkMermaidFences(doc: DocFile, findings: DomainDocFinding[]): void {
  for (const fence of doc.fences) {
    if (fence.lang !== "mermaid" || !fence.closed) continue;
    validateMermaidBlock(doc.rel, fence.openLine, fence.startContentLine, fence.lines, findings);
  }
}

function checkUnclosedFences(doc: DocFile, findings: DomainDocFinding[]): void {
  for (const fence of doc.fences) {
    if (!fence.closed) {
      findings.push({
        file: doc.rel,
        line: fence.openLine,
        message: "Unclosed fenced code block; add a matching closing fence so downstream checks stay active.",
      });
    }
  }
}

function checkVerifyTodo(doc: DocFile, docKind: string, findings: DomainDocFinding[]): void {
  for (let i = 0; i < doc.lines.length; i++) {
    if (doc.lines[i].includes("VERIFY-TODO")) {
      findings.push({
        file: doc.rel,
        line: i + 1,
        message: `Unresolved 'VERIFY-TODO' marker in ${docKind}; resolve or remove it before committing.`,
      });
    }
  }
}

function checkHygiene(doc: DocFile, findings: DomainDocFinding[]): void {
  checkUnclosedFences(doc, findings);
  checkVerifyTodo(doc, "normative domain doc", findings);
  for (let i = 0; i < doc.lines.length; i++) {
    const line = doc.lines[i];
    if (doc.nonFence[i] && line.includes("\u2014")) {
      findings.push({
        file: doc.rel,
        line: i + 1,
        message: "Em-dash (\u2014) found in domain doc; rewrite with commas, parentheses, or a period.",
      });
    }
    if (doc.nonFence[i] && stripInlineCode(line).includes("\u2013")) {
      findings.push({
        file: doc.rel,
        line: i + 1,
        message: "En-dash (\u2013) found in domain doc; use a hyphen, 'to', commas, or a period (unslop rule 13).",
      });
    }
  }
}

function checkSupersededTombstoneStub(
  doc: DocFile,
  prefix: string,
  statusLineIdx: number,
  statusLine: string,
  findings: DomainDocFinding[],
): void {
  const visibleStatus = extractRawVisibleLine(statusLine, { inHtmlComment: false }).trim();
  const replacementMatches = ADR_SUPERSEDED_BY_PREFIX_RE.test(visibleStatus)
    ? [...visibleStatus.matchAll(ADR_REPLACEMENT_LINK_RE)]
    : [];
  if (replacementMatches.length === 0) {
    findings.push({
      file: doc.rel,
      line: statusLineIdx + 1,
      message: "Superseded ADR tombstone stub must use 'Status: superseded by [ADR-NNNN](NNNN-slug.md)' linking its replacement ADR (see docs/adr/README.md).",
    });
    return;
  }
  for (const m of replacementMatches) {
    if (m[1] === "0000") {
      findings.push({
        file: doc.rel,
        line: statusLineIdx + 1,
        message: "Superseded ADR tombstone stub cannot reference template ADR-0000 as its replacement.",
      });
    }
    if (m[1] !== m[2].slice(0, 4)) {
      findings.push({
        file: doc.rel,
        line: statusLineIdx + 1,
        message: `Replacement link '[ADR-${m[1]}](${m[2]})' mismatches its target ADR prefix.`,
      });
    }
    if (m[1] === prefix) {
      findings.push({
        file: doc.rel,
        line: statusLineIdx + 1,
        message: `Superseded ADR-${prefix} cannot point to itself as its replacement.`,
      });
    }
  }

  const commentState = { inHtmlComment: false };
  let hasSummaryProse = false;
  for (let i = statusLineIdx + 1; i < doc.lines.length; i++) {
    if (!doc.nonFence[i]) continue;
    const visible = extractRawVisibleLine(doc.lines[i], commentState).trim();
    if (visible.length > 0) {
      hasSummaryProse = true;
      break;
    }
  }
  if (!hasSummaryProse) {
    findings.push({
      file: doc.rel,
      line: statusLineIdx + 1,
      message: "Superseded ADR tombstone stub must include a short pointer summary after 'Status:' (see docs/adr/README.md).",
    });
  }
}

function checkAdrNygardShape(doc: DocFile, prefix: string, findings: DomainDocFinding[]): void {
  const firstHeading = doc.lines[0]?.trim() ?? "";
  const expectedH1Prefix = `# ADR-${prefix}: `;
  if (!firstHeading.startsWith(expectedH1Prefix) || firstHeading.slice(expectedH1Prefix.length).trim().length === 0) {
    findings.push({
      file: doc.rel,
      line: 1,
      message: `H1 must match '# ADR-${prefix}: <Title>' (see docs/adr/0000-template.md).`,
    });
  }

  const firstH2Idx = doc.lines.findIndex((line, idx) => doc.nonFence[idx] && /^##\s+/.test(line));
  const preambleEnd = firstH2Idx === -1 ? doc.lines.length : firstH2Idx;
  let statusLineIdx = -1;
  let statusLine = "";
  for (let i = 0; i < preambleEnd; i++) {
    if (doc.nonFence[i] && ADR_STATUS_RE.test(doc.lines[i].trim())) {
      statusLineIdx = i;
      statusLine = doc.lines[i].trim();
      break;
    }
  }
  if (statusLineIdx === -1) {
    findings.push({
      file: doc.rel,
      message: "Missing or invalid 'Status:' line before the first '##' heading (use proposed, accepted, deprecated, or superseded ...; see docs/adr/0000-template.md).",
    });
  }

  // Phase 3 tombstone stub (docs/adr/README.md): once superseded and zero live dependencies
  // remain, an ADR may omit '## ' sections if Status links a replacement ADR and a short
  // pointer summary follows Status:. Any ADR retaining '## ' headings stays under full Nygard checks.
  if (firstH2Idx === -1 && ADR_SUPERSEDED_STATUS_RE.test(statusLine)) {
    checkSupersededTombstoneStub(doc, prefix, statusLineIdx, statusLine, findings);
    return;
  }

  for (const heading of REQUIRED_ADR_SECTIONS) {
    const idx = doc.lines.findIndex((line, i) => doc.nonFence[i] && line.trim() === heading);
    if (idx === -1) {
      findings.push({
        file: doc.rel,
        message: `Missing required Nygard section '${heading}' (see docs/adr/0000-template.md).`,
      });
      continue;
    }
    let hasBody = false;
    for (let i = idx + 1; i < doc.lines.length; i++) {
      if (doc.nonFence[i] && /^##\s+/.test(doc.lines[i])) break;
      if (doc.lines[i].trim().length > 0) {
        hasBody = true;
        break;
      }
    }
    if (!hasBody) {
      findings.push({
        file: doc.rel,
        line: idx + 1,
        message: `Required section '${heading}' has no body text (see docs/adr/0000-template.md).`,
      });
    }
  }
}

function validateOnboardingDoc(doc: DocFile, findings: DomainDocFinding[]): void {
  checkUnclosedFences(doc, findings);
  checkVerifyTodo(doc, "onboarding doc", findings);
  checkRelativeLinks(doc, findings);
  checkMermaidFences(doc, findings);
}

function validateStandardsDoc(
  doc: DocFile,
  adrLinkPrefix: string,
  findings: DomainDocFinding[],
): void {
  checkStandardsProseStyle(doc, findings);
  checkGrillingShorthand(doc, findings);
  checkRelativeLinks(doc, findings);
  checkUnlinkedAdrRefs(doc, findings, adrLinkPrefix, true);
  checkMermaidFences(doc, findings);
  checkHygiene(doc, findings);
}

export function validateDomainDocsWithWarnings(rootDir: string): DomainDocValidationResult {
  const findings: DomainDocFinding[] = [];
  const warnings: DomainDocFinding[] = [];
  const adrDir = join(rootDir, "docs", "adr");

  if (existsSync(adrDir)) {
    const entries = readdirSync(adrDir)
      .filter((name) => name.endsWith(".md") && !IGNORED_ADR_FILES.has(name))
      .sort();

    const seenPrefixes = new Map<string, string>();
    for (const name of entries) {
      const rel = `docs/adr/${name}`;
      const match = ADR_FILENAME_RE.exec(name);
      if (!match || match[1] === "0000") {
        findings.push({
          file: rel,
          message: "ADR filename must match NNNN-<kebab-slug>.md (with NNNN >= 0001; see docs/adr/README.md).",
        });
        continue;
      }
      const prefix = match[1];
      const existing = seenPrefixes.get(prefix);
      if (existing) {
        findings.push({
          file: rel,
          message: `Duplicate ADR prefix ${prefix} (already used by ${existing}); renumber to the next unused 4-digit prefix.`,
        });
      } else {
        seenPrefixes.set(prefix, rel);
      }

      const doc = loadDocFile(rel, join(adrDir, name));
      checkAdrNygardShape(doc, prefix, findings);
      checkAdrListLeadIns(doc, findings);
      checkAdrProseStyle(doc, findings);
      checkGrillingShorthand(doc, findings);
      checkRelativeLinks(doc, findings);
      checkUnlinkedAdrRefs(doc, findings);
      checkMermaidFences(doc, findings);
      checkHygiene(doc, findings);
    }
  }

  for (const rel of ["GLOSSARY.md", "docs/VISION.md"]) {
    const absPath = join(rootDir, rel);
    if (!existsSync(absPath)) continue;
    const doc = loadDocFile(rel, absPath);
    if (rel === "GLOSSARY.md") checkGlossaryShape(doc, findings, warnings);
    checkGrillingShorthand(doc, findings);
    checkRelativeLinks(doc, findings);
    checkMermaidFences(doc, findings);
    checkHygiene(doc, findings);
  }

  const codingStandardsAbs = join(rootDir, "CODING_STANDARDS.md");
  if (existsSync(codingStandardsAbs)) {
    const doc = loadDocFile("CODING_STANDARDS.md", codingStandardsAbs);
    validateStandardsDoc(doc, "docs/adr/", findings);
  }

  const standardsDir = join(rootDir, "docs", "standards");
  if (existsSync(standardsDir)) {
    const standardsMarkdownFiles = readdirSync(standardsDir)
      .filter((name) => name.endsWith(".md"))
      .sort();
    for (const name of standardsMarkdownFiles) {
      const rel = `docs/standards/${name}`;
      const doc = loadDocFile(rel, join(standardsDir, name));
      validateStandardsDoc(doc, "../adr/", findings);
    }
  }

  const readmeAbs = join(rootDir, "README.md");
  if (existsSync(readmeAbs)) {
    const doc = loadDocFile("README.md", readmeAbs);
    validateOnboardingDoc(doc, findings);
  }

  const onboardingDir = join(rootDir, "docs", "onboarding");
  if (existsSync(onboardingDir)) {
    const onboardingMarkdownFiles = readdirSync(onboardingDir)
      .filter((name) => name.endsWith(".md"))
      .sort();
    for (const name of onboardingMarkdownFiles) {
      const rel = `docs/onboarding/${name}`;
      const doc = loadDocFile(rel, join(onboardingDir, name));
      validateOnboardingDoc(doc, findings);
    }
  }

  return { findings, warnings };
}

export function validateDomainDocs(rootDir: string): DomainDocFinding[] {
  return validateDomainDocsWithWarnings(rootDir).findings;
}

export function validateMermaidInput(content: string, sourceLabel = "stdin"): DomainDocFinding[] {
  const findings: DomainDocFinding[] = [];
  if (content.trim().length === 0) {
    findings.push({
      file: sourceLabel,
      message: "Empty Mermaid input; pass a Markdown file with a ```mermaid fence or raw Mermaid syntax.",
    });
    return findings;
  }

  const lines = content.split(/\r?\n/);
  const { fences } = parseFences(lines);

  if (fences.length === 0) {
    validateMermaidBlock(sourceLabel, 1, 1, lines, findings);
    return findings;
  }

  let mermaidCount = 0;
  for (const fence of fences) {
    if (!fence.closed) {
      findings.push({
        file: sourceLabel,
        line: fence.openLine,
        message: "Unclosed fenced code block; add a matching closing fence.",
      });
    }
    if (fence.lang === "mermaid") {
      mermaidCount++;
      if (fence.closed) {
        validateMermaidBlock(sourceLabel, fence.openLine, fence.startContentLine, fence.lines, findings);
      }
    }
  }

  if (mermaidCount === 0) {
    findings.push({
      file: sourceLabel,
      message: `No Mermaid fence found in '${sourceLabel}'; add a \`\`\`mermaid block or pass raw Mermaid syntax.`,
    });
  }

  return findings;
}

function isDirectInvocation(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

function failAndExit(findings: DomainDocFinding[]): never {
  console.error(`domain-docs-check FAILED (${findings.length}):`);
  for (const f of findings) {
    const loc = f.line !== undefined ? `${f.file}:${f.line}` : f.file;
    console.error(`  ${loc}: ${f.message}`);
  }
  process.exit(1);
}

if (isDirectInvocation()) {
  const args = process.argv.slice(2);
  const firstArg = args[0];

  if (firstArg === "--mermaid" || firstArg?.startsWith("--mermaid=")) {
    const inlineTarget = firstArg.startsWith("--mermaid=") ? firstArg.slice("--mermaid=".length) : undefined;
    if (
      inlineTarget === "" ||
      (inlineTarget !== undefined && args.length > 1) ||
      (inlineTarget === undefined && args.length > 2)
    ) {
      failAndExit([
        {
          file: "cli",
          message: "Usage: node scripts/domain-docs-check.mts [--mermaid [file|-] | <rootDir>]",
        },
      ]);
    }
    const target = inlineTarget ?? args[1];
    if (target && target.startsWith("-") && target !== "-") {
      failAndExit([
        {
          file: "cli",
          message: `Unknown flag '${target}'. Usage: node scripts/domain-docs-check.mts [--mermaid [file|-] | <rootDir>]`,
        },
      ]);
    }
    let sourceLabel = "stdin";
    let content = "";
    try {
      if (!target || target === "-") {
        content = readFileSync(0, "utf8");
      } else {
        sourceLabel = target;
        const abs = resolve(target);
        if (!existsSync(abs)) {
          failAndExit([{ file: sourceLabel, message: "File not found." }]);
        }
        content = readFileSync(abs, "utf8");
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      failAndExit([{ file: sourceLabel, message: `Unable to read input (${detail}).` }]);
    }
    const findings = validateMermaidInput(content, sourceLabel);
    if (findings.length > 0) failAndExit(findings);
    console.log(`domain-docs-check PASS: Mermaid input (${sourceLabel}) clean.`);
    process.exit(0);
  }

  if (firstArg?.startsWith("-") || args.length > 1) {
    failAndExit([
      {
        file: "cli",
        message: `Unknown flag or extra arguments '${args.join(" ")}'. Usage: node scripts/domain-docs-check.mts [--mermaid [file|-] | <rootDir>]`,
      },
    ]);
  }

  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const rootDir = resolve(firstArg ?? defaultRoot);
  const { findings, warnings } = validateDomainDocsWithWarnings(rootDir);
  if (warnings.length > 0) {
    console.warn(`domain-docs-check WARNING (${warnings.length}):`);
    for (const w of warnings) {
      const loc = w.line !== undefined ? `${w.file}:${w.line}` : w.file;
      console.warn(`  ${loc}: ${w.message}`);
    }
  }
  if (findings.length > 0) failAndExit(findings);
  console.log(
    "domain-docs-check PASS: GLOSSARY.md, docs/adr/, docs/VISION.md, CODING_STANDARDS.md, docs/standards/, README.md, and docs/onboarding/ clean.",
  );
}
