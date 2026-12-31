#!/usr/bin/env node
/**
 * scripts/diff-preview.mts — deterministic single-card HTML and safe-fenced
 * Markdown word-level diff preview generator for agent sessions.
 *
 * Runs natively on Node 26 LTS (compatible with Node 22+; zero npm dependencies).
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export type WordSpan = {
  kind: "eq" | "del" | "ins";
  text: string;
};

export type HunkRow =
  | { kind: "ctx"; oldLine: number; newLine: number; text: string }
  | { kind: "del"; oldLine: number; text: string }
  | { kind: "add"; newLine: number; text: string }
  | { kind: "inline"; oldLine: number; newLine: number; spans: WordSpan[] };

export type LineHunk = {
  index: number;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  rows: HunkRow[];
};

export type FileStatus = "modified" | "added" | "deleted";

export type FileDiff = {
  path: string;
  status: FileStatus;
  binary: boolean;
  oversized: boolean;
  oversizedReason?: string;
  hunks: LineHunk[];
  verbatimLines: string[];
  addedLines: number;
  removedLines: number;
  addedWords: number;
  removedWords: number;
};

export type BuildFileDiffLimits = {
  maxFileBytes?: number;
  maxLineChars?: number;
};

export type ProposalEdit = {
  old: string;
  new: string;
  replaceAll?: boolean;
};

export type ProposalEntry = {
  path: string;
  edits?: ProposalEdit[];
  after?: string;
  create?: string;
  delete?: boolean;
};

export type ProposalManifest = ProposalEntry[] | { files: ProposalEntry[] };

export type DiffSummary = {
  fileCount: number;
  totalAddedLines: number;
  totalRemovedLines: number;
  totalChangedLines: number;
  exceedsInlineThreshold: boolean;
};

export const INLINE_MAX_FILES = 5;
export const INLINE_MAX_CHANGED_LINES = 200;

const WORD_TOKEN_RE = /(\s+|[\p{L}\p{N}_-]+|[^\s\p{L}\p{N}_-])/gu;
const WORD_CHAR_RE = /[\p{L}\p{N}_-]/u;
const MAX_LCS_CELLS = 2_000_000;
const PAIR_SIMILARITY_THRESHOLD = 0.25;
export const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
export const DEFAULT_MAX_LINE_CHARS = 20_000;

function tokenizeWords(text: string): string[] {
  if (text.length === 0) return [];
  return text.match(WORD_TOKEN_RE) ?? [text];
}

function mergeSpans(raw: WordSpan[]): WordSpan[] {
  const merged: WordSpan[] = [];
  for (const span of raw) {
    if (span.text.length === 0) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === span.kind) {
      prev.text += span.text;
    } else {
      merged.push({ kind: span.kind, text: span.text });
    }
  }
  return merged;
}

type SequenceOp<T> = { kind: "eq" | "del" | "ins"; item: T };

function diffSequence<T>(a: readonly T[], b: readonly T[]): SequenceOp<T>[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  const out: SequenceOp<T>[] = [];
  for (let i = 0; i < start; i++) {
    out.push({ kind: "eq", item: a[i]! });
  }

  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;

  if (n === 0) {
    for (const item of midB) out.push({ kind: "ins", item });
  } else if (m === 0) {
    for (const item of midA) out.push({ kind: "del", item });
  } else if (n * m > MAX_LCS_CELLS) {
    for (const item of midA) out.push({ kind: "del", item });
    for (const item of midB) out.push({ kind: "ins", item });
  } else {
    const stride = m + 1;
    const dp = new Uint32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i--) {
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      const ai = midA[i];
      for (let j = m - 1; j >= 0; j--) {
        if (ai === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1;
        } else {
          const down = dp[nextRowOffset + j]!;
          const right = dp[rowOffset + j + 1]!;
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        out.push({ kind: "eq", item: midA[i]! });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
        out.push({ kind: "del", item: midA[i]! });
        i++;
      } else {
        out.push({ kind: "ins", item: midB[j]! });
        j++;
      }
    }
    while (i < n) out.push({ kind: "del", item: midA[i++]! });
    while (j < m) out.push({ kind: "ins", item: midB[j++]! });
  }

  for (let i = endA; i < a.length; i++) {
    out.push({ kind: "eq", item: a[i]! });
  }
  return out;
}

function boundaryScore(left: string, right: string): number {
  if (left.length === 0 || right.length === 0) return 5;
  // Strongest: sentence boundary (. / ! / ? followed by whitespace)
  if (/[.!?]["')\]`]*\s+$/.test(left)) return 5;
  // Also prefer keeping a trailing space inside the inserted sentence when preceded by sentence end
  if (/[.!?]["')\]`]*$/.test(left) && /^\s+/.test(right)) return 4;
  // Balanced backticks penalty: avoid landing right after an opening backtick
  const leftTicks = (left.match(/`/g) ?? []).length;
  if (leftTicks % 2 === 1) return 0;
  // Punctuation + whitespace (clause boundary)
  if (/[,;:]\s+$/.test(left)) return 3;
  // Clean whitespace boundary
  if (/\s$/.test(left) || /^\s/.test(right)) return 2;
  // Non-word boundary
  if (/[^\p{L}\p{N}_]$/u.test(left) || /^[^\p{L}\p{N}_]/u.test(right)) return 1;
  return 0;
}

function alignSemanticBoundaries(spans: WordSpan[]): WordSpan[] {
  const result = mergeSpans(spans);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < result.length - 1; i++) {
      const prev = result[i - 1]!;
      const cur = result[i]!;
      const next = result[i + 1]!;
      if (prev.kind !== "eq" || next.kind !== "eq" || cur.kind === "eq") continue;

      // Collect all valid slide positions: slide left while prev ends with same char as cur,
      // and slide right while next starts with same char as cur.
      type Candidate = { prev: string; cur: string; next: string; score: number };
      const candidates: Candidate[] = [];
      const scoreOf = (p: string, c: string, n: string): number =>
        boundaryScore(p, c) + boundaryScore(c, n);

      candidates.push({ prev: prev.text, cur: cur.text, next: next.text, score: scoreOf(prev.text, cur.text, next.text) });

      let lp = prev.text;
      let lc = cur.text;
      let ln = next.text;
      while (lp.length > 0 && lc.length > 0 && lp[lp.length - 1] === lc[lc.length - 1]) {
        const ch = lp[lp.length - 1]!;
        lp = lp.slice(0, -1);
        lc = ch + lc.slice(0, -1);
        ln = ch + ln;
        candidates.push({ prev: lp, cur: lc, next: ln, score: scoreOf(lp, lc, ln) });
      }

      let rp = prev.text;
      let rc = cur.text;
      let rn = next.text;
      while (rn.length > 0 && rc.length > 0 && rn[0] === rc[0]) {
        const ch = rn[0]!;
        rp = rp + ch;
        rc = rc.slice(1) + ch;
        rn = rn.slice(1);
        candidates.push({ prev: rp, cur: rc, next: rn, score: scoreOf(rp, rc, rn) });
      }

      let best = candidates[0]!;
      for (const cand of candidates) {
        if (cand.score > best.score) {
          best = cand;
        }
      }
      if (best.prev !== prev.text) {
        prev.text = best.prev;
        cur.text = best.cur;
        next.text = best.next;
        changed = true;
      }
    }
  }
  return mergeSpans(result);
}

function normalizeChangeRuns(spans: WordSpan[]): WordSpan[] {
  const out: WordSpan[] = [];
  let i = 0;
  while (i < spans.length) {
    if (spans[i]!.kind === "eq") {
      out.push({ kind: "eq", text: spans[i]!.text });
      i++;
      continue;
    }
    let delText = "";
    let insText = "";
    while (i < spans.length && spans[i]!.kind !== "eq") {
      if (spans[i]!.kind === "del") delText += spans[i]!.text;
      else insText += spans[i]!.text;
      i++;
    }
    if (delText.length > 0 && insText.length > 0) {
      let prefixLen = 0;
      const maxPrefix = Math.min(delText.length, insText.length);
      while (prefixLen < maxPrefix && delText[prefixLen] === insText[prefixLen]) {
        prefixLen++;
      }
      // Snap prefix back to a non-word boundary whenever the cut lands inside a word
      if (prefixLen > 0) {
        const prevIsWord = WORD_CHAR_RE.test(delText[prefixLen - 1]!);
        const delNextIsWord = prefixLen < delText.length && WORD_CHAR_RE.test(delText[prefixLen]!);
        const insNextIsWord = prefixLen < insText.length && WORD_CHAR_RE.test(insText[prefixLen]!);
        if (prevIsWord && (delNextIsWord || insNextIsWord)) {
          const prefix = delText.slice(0, prefixLen);
          const m = /^([\s\S]*[^\p{L}\p{N}_-])/u.exec(prefix);
          prefixLen = m ? m[1]!.length : 0;
        }
      }
      if (prefixLen > 0) {
        out.push({ kind: "eq", text: delText.slice(0, prefixLen) });
        delText = delText.slice(prefixLen);
        insText = insText.slice(prefixLen);
      }

      let suffixLen = 0;
      const maxSuffix = Math.min(delText.length, insText.length);
      while (
        suffixLen < maxSuffix &&
        delText[delText.length - 1 - suffixLen] === insText[insText.length - 1 - suffixLen]
      ) {
        suffixLen++;
      }
      if (suffixLen > 0) {
        const nextIsWord = WORD_CHAR_RE.test(delText[delText.length - suffixLen]!);
        const delPrevIsWord =
          delText.length - suffixLen > 0 && WORD_CHAR_RE.test(delText[delText.length - suffixLen - 1]!);
        const insPrevIsWord =
          insText.length - suffixLen > 0 && WORD_CHAR_RE.test(insText[insText.length - suffixLen - 1]!);
        if (nextIsWord && (delPrevIsWord || insPrevIsWord)) {
          const suffix = delText.slice(delText.length - suffixLen);
          const m = /^[\p{L}\p{N}_-]*([^\p{L}\p{N}_-][\s\S]*)$/u.exec(suffix);
          suffixLen = m ? m[1]!.length : 0;
        }
      }
      const trailingEq = suffixLen > 0 ? delText.slice(delText.length - suffixLen) : "";
      if (suffixLen > 0) {
        delText = delText.slice(0, delText.length - suffixLen);
        insText = insText.slice(0, insText.length - suffixLen);
      }

      if (delText.length > 0) out.push({ kind: "del", text: delText });
      if (insText.length > 0) out.push({ kind: "ins", text: insText });
      if (trailingEq.length > 0) out.push({ kind: "eq", text: trailingEq });
    } else {
      if (delText.length > 0) out.push({ kind: "del", text: delText });
      if (insText.length > 0) out.push({ kind: "ins", text: insText });
    }
  }
  return mergeSpans(out);
}

type DiffChunk =
  | { kind: "eq"; text: string }
  | { kind: "change"; del: string; ins: string };

function toChunks(spans: WordSpan[]): DiffChunk[] {
  const chunks: DiffChunk[] = [];
  let i = 0;
  while (i < spans.length) {
    if (spans[i]!.kind === "eq") {
      chunks.push({ kind: "eq", text: spans[i]!.text });
      i++;
      continue;
    }
    let del = "";
    let ins = "";
    while (i < spans.length && spans[i]!.kind !== "eq") {
      if (spans[i]!.kind === "del") del += spans[i]!.text;
      else ins += spans[i]!.text;
      i++;
    }
    chunks.push({ kind: "change", del, ins });
  }
  return chunks;
}

function fromChunks(chunks: DiffChunk[]): WordSpan[] {
  const spans: WordSpan[] = [];
  for (const chunk of chunks) {
    if (chunk.kind === "eq") {
      spans.push({ kind: "eq", text: chunk.text });
    } else {
      if (chunk.del.length > 0) spans.push({ kind: "del", text: chunk.del });
      if (chunk.ins.length > 0) spans.push({ kind: "ins", text: chunk.ins });
    }
  }
  return mergeSpans(spans);
}

function shouldCoalesceEquality(left: { del: string; ins: string }, eq: string, right: { del: string; ins: string }): boolean {
  const eqWords = countNonSpaceWords(eq);
  // Never leave bare punctuation or lone whitespace gluing two adjacent edits into choppy fragments
  if (eqWords === 0) {
    const leftBoth = left.del.length > 0 && left.ins.length > 0;
    const rightBoth = right.del.length > 0 && right.ins.length > 0;
    const samePolarity =
      (left.del.length > 0 && right.del.length > 0) || (left.ins.length > 0 && right.ins.length > 0);
    if (leftBoth || rightBoth || samePolarity) return true;
  }

  const leftLen = Math.max(left.del.length, left.ins.length);
  const rightLen = Math.max(right.del.length, right.ins.length);
  // Neil Fraser semantic cleanup: short equality flanked by larger edits on both sides
  if (eqWords <= 2 && eq.length <= Math.min(leftLen, rightLen)) {
    return true;
  }
  // Single coincidental word (e.g. "the", "and") sandwiched between two full replacements
  if (
    eqWords <= 1 &&
    left.del.length > 0 &&
    left.ins.length > 0 &&
    right.del.length > 0 &&
    right.ins.length > 0 &&
    eq.length <= Math.max(leftLen, rightLen)
  ) {
    return true;
  }
  return false;
}

function cleanupSemantic(spans: WordSpan[]): WordSpan[] {
  let chunks = toChunks(normalizeChangeRuns(spans));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < chunks.length - 1; i++) {
      const prev = chunks[i - 1]!;
      const cur = chunks[i]!;
      const next = chunks[i + 1]!;
      if (cur.kind !== "eq" || prev.kind !== "change" || next.kind !== "change") continue;
      if (shouldCoalesceEquality(prev, cur.text, next)) {
        chunks.splice(i - 1, 3, {
          kind: "change",
          del: prev.del + cur.text + next.del,
          ins: prev.ins + cur.text + next.ins,
        });
        changed = true;
        break;
      }
    }
  }
  return alignSemanticBoundaries(normalizeChangeRuns(fromChunks(chunks)));
}

export function diffWords(oldLine: string, newLine: string): WordSpan[] {
  if (oldLine === newLine) {
    return oldLine.length === 0 ? [] : [{ kind: "eq", text: oldLine }];
  }
  const a = tokenizeWords(oldLine);
  const b = tokenizeWords(newLine);
  const ops = diffSequence(a, b);
  return cleanupSemantic(ops.map((op) => ({ kind: op.kind, text: op.item })));
}

function lineSimilarity(a: string, b: string): number {
  const ta = tokenizeWords(a).filter((t) => t.trim().length > 0);
  const tb = tokenizeWords(b).filter((t) => t.trim().length > 0);
  if (ta.length === 0 && tb.length === 0) return 1;
  if (ta.length === 0 || tb.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const tok of ta) counts.set(tok, (counts.get(tok) ?? 0) + 1);
  let shared = 0;
  for (const tok of tb) {
    const left = counts.get(tok) ?? 0;
    if (left > 0) {
      shared++;
      counts.set(tok, left - 1);
    }
  }
  return (2 * shared) / (ta.length + tb.length);
}

type NumberedLine = { lineNo: number; text: string };

function pairChangeRun(dels: readonly NumberedLine[], adds: readonly NumberedLine[]): HunkRow[] {
  if (dels.length === 0) {
    return adds.map((a) => ({ kind: "add", newLine: a.lineNo, text: a.text }));
  }
  if (adds.length === 0) {
    return dels.map((d) => ({ kind: "del", oldLine: d.lineNo, text: d.text }));
  }
  if (dels.length * adds.length > 4000) {
    return [
      ...dels.map((d): HunkRow => ({ kind: "del", oldLine: d.lineNo, text: d.text })),
      ...adds.map((a): HunkRow => ({ kind: "add", newLine: a.lineNo, text: a.text })),
    ];
  }

  const n = dels.length;
  const m = adds.length;
  const scores: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: m }, (_, j) => lineSimilarity(dels[i]!.text, adds[j]!.text)),
  );
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const choice: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));

  // choice: 1 = pair (i,j), 2 = skip del i, 3 = skip add j
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      let best = dp[i + 1]![j]!;
      let bestChoice = 2;
      if (dp[i]![j + 1]! > best) {
        best = dp[i]![j + 1]!;
        bestChoice = 3;
      }
      const sim = scores[i]![j]!;
      if (sim >= PAIR_SIMILARITY_THRESHOLD) {
        const paired = sim + dp[i + 1]![j + 1]!;
        if (paired > best) {
          best = paired;
          bestChoice = 1;
        }
      }
      dp[i]![j] = best;
      choice[i]![j] = bestChoice;
    }
  }

  const rows: HunkRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const c = choice[i]![j]!;
    if (c === 1) {
      rows.push({
        kind: "inline",
        oldLine: dels[i]!.lineNo,
        newLine: adds[j]!.lineNo,
        spans: diffWords(dels[i]!.text, adds[j]!.text),
      });
      i++;
      j++;
    } else if (c === 2) {
      rows.push({ kind: "del", oldLine: dels[i]!.lineNo, text: dels[i]!.text });
      i++;
    } else {
      rows.push({ kind: "add", newLine: adds[j]!.lineNo, text: adds[j]!.text });
      j++;
    }
  }
  while (i < n) {
    rows.push({ kind: "del", oldLine: dels[i]!.lineNo, text: dels[i]!.text });
    i++;
  }
  while (j < m) {
    rows.push({ kind: "add", newLine: adds[j]!.lineNo, text: adds[j]!.text });
    j++;
  }
  return rows;
}

export function splitLinesNormalized(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

type IndexedOp =
  | { kind: "eq"; oldLine: number; newLine: number; text: string }
  | { kind: "del"; oldLine: number; text: string }
  | { kind: "add"; newLine: number; text: string };

export function diffLines(before: string, after: string, contextLines = 2): LineHunk[] {
  const oldLines = splitLinesNormalized(before);
  const newLines = splitLinesNormalized(after);
  const seq = diffSequence(oldLines, newLines);

  const ops: IndexedOp[] = [];
  let oldNo = 1;
  let newNo = 1;
  for (const step of seq) {
    if (step.kind === "eq") {
      ops.push({ kind: "eq", oldLine: oldNo++, newLine: newNo++, text: step.item });
    } else if (step.kind === "del") {
      ops.push({ kind: "del", oldLine: oldNo++, text: step.item });
    } else {
      ops.push({ kind: "add", newLine: newNo++, text: step.item });
    }
  }

  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i]!.kind !== "eq") changeIndices.push(i);
  }
  if (changeIndices.length === 0) return [];

  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  return ranges.map((range, hunkIdx) => {
    const slice = ops.slice(range.start, range.end + 1);
    const rows: HunkRow[] = [];
    let k = 0;
    while (k < slice.length) {
      const op = slice[k]!;
      if (op.kind === "eq") {
        rows.push({ kind: "ctx", oldLine: op.oldLine, newLine: op.newLine, text: op.text });
        k++;
        continue;
      }
      const dels: NumberedLine[] = [];
      const adds: NumberedLine[] = [];
      while (k < slice.length && slice[k]!.kind !== "eq") {
        const cur = slice[k]!;
        if (cur.kind === "del") dels.push({ lineNo: cur.oldLine, text: cur.text });
        else if (cur.kind === "add") adds.push({ lineNo: cur.newLine, text: cur.text });
        k++;
      }
      rows.push(...pairChangeRun(dels, adds));
    }

    let oldStart = 0;
    let oldCount = 0;
    let newStart = 0;
    let newCount = 0;
    for (const op of slice) {
      if (op.kind === "eq" || op.kind === "del") {
        if (oldStart === 0) oldStart = op.oldLine;
        oldCount++;
      }
      if (op.kind === "eq" || op.kind === "add") {
        if (newStart === 0) newStart = op.newLine;
        newCount++;
      }
    }

    return {
      index: hunkIdx + 1,
      oldStart,
      oldCount,
      newStart,
      newCount,
      rows,
    };
  });
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function countNonSpaceWords(text: string): number {
  const matches = text.match(/[\p{L}\p{N}_-]+/gu);
  return matches ? matches.length : 0;
}

function formatKb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function buildFileDiff(
  filePath: string,
  status: FileStatus,
  before: string | Buffer | null,
  after: string | Buffer | null,
  contextLines = 2,
  limits: BuildFileDiffLimits = {},
): FileDiff {
  const normalizedPath = filePath.split(sep).join("/");
  const beforeBuf = before === null ? null : typeof before === "string" ? Buffer.from(before, "utf8") : before;
  const afterBuf = after === null ? null : typeof after === "string" ? Buffer.from(after, "utf8") : after;
  const maxFileBytes = limits.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxLineChars = limits.maxLineChars ?? DEFAULT_MAX_LINE_CHARS;

  if ((beforeBuf && isBinaryBuffer(beforeBuf)) || (afterBuf && isBinaryBuffer(afterBuf))) {
    return {
      path: normalizedPath,
      status,
      binary: true,
      oversized: false,
      hunks: [],
      verbatimLines: [],
      addedLines: 0,
      removedLines: 0,
      addedWords: 0,
      removedWords: 0,
    };
  }

  const maxObservedBytes = Math.max(beforeBuf?.length ?? 0, afterBuf?.length ?? 0);
  if (maxObservedBytes > maxFileBytes) {
    return {
      path: normalizedPath,
      status,
      binary: false,
      oversized: true,
      oversizedReason: `${formatKb(maxObservedBytes)} exceeds ${formatKb(maxFileBytes)} preview cap`,
      hunks: [],
      verbatimLines: [],
      addedLines: 0,
      removedLines: 0,
      addedWords: 0,
      removedWords: 0,
    };
  }

  const beforeText = beforeBuf ? beforeBuf.toString("utf8") : "";
  const afterText = afterBuf ? afterBuf.toString("utf8") : "";
  const beforeLines = splitLinesNormalized(beforeText);
  const afterLines = splitLinesNormalized(afterText);
  let longestLine = 0;
  for (const line of beforeLines) {
    if (line.length > longestLine) longestLine = line.length;
  }
  for (const line of afterLines) {
    if (line.length > longestLine) longestLine = line.length;
  }
  if (longestLine > maxLineChars) {
    return {
      path: normalizedPath,
      status,
      binary: false,
      oversized: true,
      oversizedReason: `line length ${longestLine} exceeds ${maxLineChars}-char preview cap`,
      hunks: [],
      verbatimLines: [],
      addedLines: status === "added" ? afterLines.length : 0,
      removedLines: status === "deleted" ? beforeLines.length : 0,
      addedWords: 0,
      removedWords: 0,
    };
  }

  if (status === "added") {
    return {
      path: normalizedPath,
      status,
      binary: false,
      oversized: false,
      hunks: [],
      verbatimLines: afterLines,
      addedLines: afterLines.length,
      removedLines: 0,
      addedWords: countNonSpaceWords(afterText),
      removedWords: 0,
    };
  }

  if (status === "deleted") {
    return {
      path: normalizedPath,
      status,
      binary: false,
      oversized: false,
      hunks: [],
      verbatimLines: beforeLines,
      addedLines: 0,
      removedLines: beforeLines.length,
      addedWords: 0,
      removedWords: countNonSpaceWords(beforeText),
    };
  }

  const hunks = diffLines(beforeText, afterText, contextLines);
  let addedLines = 0;
  let removedLines = 0;
  let addedWords = 0;
  let removedWords = 0;

  for (const hunk of hunks) {
    for (const row of hunk.rows) {
      if (row.kind === "add") {
        addedLines++;
        addedWords += countNonSpaceWords(row.text);
      } else if (row.kind === "del") {
        removedLines++;
        removedWords += countNonSpaceWords(row.text);
      } else if (row.kind === "inline") {
        addedLines++;
        removedLines++;
        for (const span of row.spans) {
          if (span.kind === "ins") addedWords += countNonSpaceWords(span.text);
          else if (span.kind === "del") removedWords += countNonSpaceWords(span.text);
        }
      }
    }
  }

  return {
    path: normalizedPath,
    status,
    binary: false,
    oversized: false,
    hunks,
    verbatimLines: [],
    addedLines,
    removedLines,
    addedWords,
    removedWords,
  };
}

function canonicalizePath(targetPath: string): string {
  if (existsSync(targetPath)) {
    return realpathSync(targetPath);
  }
  const missingTail: string[] = [];
  let cursor = targetPath;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    missingTail.unshift(relative(parent, cursor));
    cursor = parent;
  }
  const baseReal = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return join(baseReal, ...missingTail);
}

function isInsideCanonicalRoot(realRoot: string, candidate: string): boolean {
  const rel = relative(realRoot, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function resolveInsideRoot(rootDir: string, entryPath: string): { absPath: string; relPath: string } {
  if (!entryPath || entryPath.trim().length === 0) {
    throw new Error("Proposal entry is missing a non-empty 'path'.");
  }
  const resolvedRoot = resolve(rootDir);
  const realRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot;
  const lexicalTarget = resolve(realRoot, entryPath);
  if (!isInsideCanonicalRoot(realRoot, lexicalTarget)) {
    throw new Error(`Proposal path '${entryPath}' escapes repository root '${realRoot}'.`);
  }
  // Reject dangling or external symlinks targeting outside the repository root
  try {
    const lst = lstatSync(lexicalTarget);
    if (lst.isSymbolicLink() && !existsSync(lexicalTarget)) {
      throw new Error(`Proposal path '${entryPath}' is a dangling symlink and cannot be safely previewed.`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes("dangling symlink")) throw err;
  }
  const canonicalTarget = canonicalizePath(lexicalTarget);
  if (!isInsideCanonicalRoot(realRoot, canonicalTarget)) {
    throw new Error(`Proposal path '${entryPath}' escapes repository root '${realRoot}'.`);
  }
  const rel = relative(realRoot, lexicalTarget);
  return { absPath: canonicalTarget, relPath: rel.split(sep).join("/") };
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function applyProposalEdits(filePath: string, content: string, edits: readonly ProposalEdit[]): string {
  if (edits.length === 0) {
    throw new Error(`Proposal for '${filePath}' has an empty 'edits' array.`);
  }
  let current = content;
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i]!;
    if (typeof edit.old !== "string" || edit.old.length === 0) {
      throw new Error(`Proposal for '${filePath}' edit #${i + 1}: 'old' must be a non-empty string.`);
    }
    if (typeof edit.new !== "string") {
      throw new Error(`Proposal for '${filePath}' edit #${i + 1}: 'new' must be a string.`);
    }
    const matches = countOccurrences(current, edit.old);
    if (matches === 0) {
      throw new Error(`Proposal for '${filePath}' edit #${i + 1}: target snippet not found in file.`);
    }
    if (matches > 1 && !edit.replaceAll) {
      throw new Error(
        `Proposal for '${filePath}' edit #${i + 1}: target snippet matched ${matches} times; include more surrounding context or set replaceAll: true.`,
      );
    }
    current = edit.replaceAll
      ? current.split(edit.old).join(edit.new)
      : current.replace(edit.old, () => edit.new);
  }
  return current;
}

export function buildProposalDiffs(rootDir: string, manifest: ProposalManifest): FileDiff[] {
  const entries = Array.isArray(manifest) ? manifest : manifest?.files;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("Proposal manifest must be a non-empty array or { files: [...] }.");
  }

  const seen = new Set<string>();
  const diffs: FileDiff[] = [];

  for (const entry of entries) {
    const { absPath, relPath } = resolveInsideRoot(rootDir, entry.path);
    if (seen.has(relPath)) {
      throw new Error(`Duplicate proposal entry for '${relPath}'; combine sequential edits into one entry.`);
    }
    seen.add(relPath);

    const modes = [
      entry.edits !== undefined ? "edits" : null,
      entry.after !== undefined ? "after" : null,
      entry.create !== undefined ? "create" : null,
      entry.delete === true ? "delete" : null,
    ].filter((m): m is string => m !== null);

    if (modes.length !== 1) {
      throw new Error(
        `Proposal for '${relPath}' must specify exactly one of 'edits', 'after', 'create', or 'delete: true' (got ${modes.length === 0 ? "none" : modes.join(", ")}).`,
      );
    }

    const exists = existsSync(absPath);
    if (entry.create !== undefined) {
      if (exists) {
        throw new Error(`Proposal for '${relPath}' uses 'create', but the file already exists on disk.`);
      }
      diffs.push(buildFileDiff(relPath, "added", null, entry.create));
      continue;
    }

    if (!exists) {
      throw new Error(`Proposal for '${relPath}' targets an existing file, but it does not exist on disk.`);
    }

    const beforeBuf = readFileSync(absPath);
    if (entry.delete === true) {
      diffs.push(buildFileDiff(relPath, "deleted", beforeBuf, null));
      continue;
    }

    if (isBinaryBuffer(beforeBuf)) {
      throw new Error(`Proposal for '${relPath}' cannot apply text edits to a binary file.`);
    }
    const beforeText = beforeBuf.toString("utf8");
    const afterText =
      entry.after !== undefined
        ? entry.after
        : applyProposalEdits(relPath, beforeText, entry.edits!);
    const diff = buildFileDiff(relPath, "modified", beforeText, afterText);
    if (!diff.oversized && diff.hunks.length === 0) {
      throw new Error(`Proposal for '${relPath}' produced no changes.`);
    }
    diffs.push(diff);
  }

  return diffs;
}

export function summarizeDiffs(files: readonly FileDiff[]): DiffSummary {
  let totalAddedLines = 0;
  let totalRemovedLines = 0;
  for (const file of files) {
    totalAddedLines += file.addedLines;
    totalRemovedLines += file.removedLines;
  }
  const totalChangedLines = totalAddedLines + totalRemovedLines;
  return {
    fileCount: files.length,
    totalAddedLines,
    totalRemovedLines,
    totalChangedLines,
    exceedsInlineThreshold:
      files.length > INLINE_MAX_FILES || totalChangedLines > INLINE_MAX_CHANGED_LINES,
  };
}

export type RenderOptions = {
  title?: string;
  maxVerbatimLines?: number;
  maxRenderedRows?: number;
};

const DEFAULT_MAX_VERBATIM_LINES = 250;
const DEFAULT_MAX_RENDERED_ROWS = 250;
const MD_LONG_LINE_THRESHOLD = 100;
const MD_CONTEXT_SNIPPET_CHARS = 64;

function statusGlyph(status: FileStatus): string {
  if (status === "added") return "+";
  if (status === "deleted") return "-";
  return "±";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function computeTabLabels(files: readonly FileDiff[]): string[] {
  const parts = files.map((f) => f.path.split("/"));
  const depths = files.map(() => 1);

  while (true) {
    const labels = parts.map((p, i) => p.slice(Math.max(0, p.length - depths[i]!)).join("/"));
    const counts = new Map<string, number[]>();
    for (let i = 0; i < labels.length; i++) {
      const list = counts.get(labels[i]!) ?? [];
      list.push(i);
      counts.set(labels[i]!, list);
    }
    let expanded = false;
    for (const indices of counts.values()) {
      if (indices.length <= 1) continue;
      for (const idx of indices) {
        if (depths[idx]! < parts[idx]!.length) {
          depths[idx] = depths[idx]! + 1;
          expanded = true;
        }
      }
    }
    if (!expanded) return labels;
  }
}

function formatCompactStat(file: FileDiff): string {
  if (file.binary) return "bin";
  if (file.oversized) return "large";
  if (file.status === "added") return `+${file.addedLines}L`;
  if (file.status === "deleted") return `-${file.removedLines}L`;
  const hasInlineOnly = file.hunks.every((h) => h.rows.every((r) => r.kind === "ctx" || r.kind === "inline"));
  if (hasInlineOnly && file.addedLines <= 3 && file.removedLines <= 3 && (file.addedWords > 0 || file.removedWords > 0)) {
    const chunks: string[] = [];
    if (file.addedWords > 0) chunks.push(`+${file.addedWords}w`);
    if (file.removedWords > 0) chunks.push(`-${file.removedWords}w`);
    return chunks.join(" ");
  }
  const chunks: string[] = [];
  if (file.addedLines > 0) chunks.push(`+${file.addedLines}`);
  if (file.removedLines > 0) chunks.push(`-${file.removedLines}`);
  return chunks.join(" ") || "0";
}

function minMax(values: readonly number[]): [number, number] {
  let first = values[0]!;
  let last = values[0]!;
  for (let i = 1; i < values.length; i++) {
    const v = values[i]!;
    if (v < first) first = v;
    if (v > last) last = v;
  }
  return [first, last];
}

function formatHunkAnchor(hunk: LineHunk): string {
  const newLines = hunk.rows
    .filter((r): r is Extract<HunkRow, { kind: "add" | "inline" }> => r.kind === "add" || r.kind === "inline")
    .map((r) => r.newLine);
  if (newLines.length > 0) {
    const [first, last] = minMax(newLines);
    return last > first ? `#${hunk.index} · L${first}–L${last}` : `#${hunk.index} · L${first}`;
  }
  const delLines = hunk.rows
    .filter((r): r is Extract<HunkRow, { kind: "del" }> => r.kind === "del")
    .map((r) => r.oldLine);
  if (delLines.length > 0) {
    const [first, last] = minMax(delLines);
    return last > first ? `#${hunk.index} · L${first}–L${last} (del)` : `#${hunk.index} · L${first} (del)`;
  }
  const start = hunk.newStart || hunk.oldStart || 1;
  return `#${hunk.index} · L${start}`;
}

function renderInlineSpansHtml(spans: readonly WordSpan[]): string {
  return spans
    .map((span) => {
      const escaped = escapeHtml(span.text);
      if (span.kind === "ins") return `<ins class="add">${escaped}</ins>`;
      if (span.kind === "del") return `<del class="rem">${escaped}</del>`;
      return `<span class="ctx">${escaped}</span>`;
    })
    .join("");
}

function renderFilePaneBodyHtml(file: FileDiff, maxVerbatimLines: number, maxRenderedRows: number): string {
  if (file.binary) {
    return `<div class="notice">Binary file changed</div>`;
  }
  if (file.oversized) {
    const detail = file.oversizedReason ? ` (${escapeHtml(file.oversizedReason)})` : "";
    return `<div class="notice">Oversized file changed${detail}; inspect in the native diff viewer.</div>`;
  }

  if (file.status === "added" || file.status === "deleted") {
    const rowClass = file.status === "added" ? "row-add" : "row-del";
    const total = file.verbatimLines.length;
    if (total === 0) {
      return `<div class="notice">Empty file (${file.status})</div>`;
    }
    const visible = file.verbatimLines.slice(0, maxVerbatimLines);
    const rowsHtml = visible
      .map(
        (line, idx) =>
          `<div class="line-row ${rowClass}"><span class="ln">${idx + 1}</span><span class="code">${line.length === 0 ? " " : escapeHtml(line)}</span></div>`,
      )
      .join("");
    const truncated =
      total > maxVerbatimLines
        ? `<div class="notice">… ${total - maxVerbatimLines} more lines truncated (view file directly)</div>`
        : "";
    return `<div class="verbatim-block">${rowsHtml}${truncated}</div>`;
  }

  if (file.hunks.length === 0) {
    return `<div class="notice">No textual changes</div>`;
  }

  const totalRows = file.hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0);
  let remaining = maxRenderedRows;
  const parts: string[] = [];

  for (const hunk of file.hunks) {
    if (remaining <= 0) break;
    const anchor = escapeHtml(formatHunkAnchor(hunk));
    const slice = hunk.rows.slice(0, remaining);
    remaining -= slice.length;
    const rowsHtml = slice
      .map((row) => {
        if (row.kind === "ctx") {
          return `<div class="line-row row-ctx"><span class="ln">${row.newLine}</span><span class="code ctx">${row.text.length === 0 ? " " : escapeHtml(row.text)}</span></div>`;
        }
        if (row.kind === "add") {
          return `<div class="line-row row-add"><span class="ln">${row.newLine}</span><span class="code">${row.text.length === 0 ? " " : escapeHtml(row.text)}</span></div>`;
        }
        if (row.kind === "del") {
          return `<div class="line-row row-del"><span class="ln">${row.oldLine}</span><span class="code">${row.text.length === 0 ? " " : escapeHtml(row.text)}</span></div>`;
        }
        return `<div class="line-row row-inline"><span class="ln">${row.newLine}</span><span class="code">${renderInlineSpansHtml(row.spans)}</span></div>`;
      })
      .join("");
    parts.push(`<div class="hunk"><div class="hunk-head">${anchor}</div>${rowsHtml}</div>`);
  }

  if (totalRows > maxRenderedRows) {
    parts.push(
      `<div class="notice">… ${totalRows - maxRenderedRows} more diff rows truncated (inspect in the native diff viewer)</div>`,
    );
  }
  return parts.join("");
}

export function renderHtml(files: readonly FileDiff[], options: RenderOptions = {}): string {
  const maxVerbatimLines = options.maxVerbatimLines ?? DEFAULT_MAX_VERBATIM_LINES;
  const maxRenderedRows = options.maxRenderedRows ?? DEFAULT_MAX_RENDERED_ROWS;
  const title = escapeHtml(options.title ?? "Diff preview");
  const showTabs = files.length > 1;
  const tabLabels = computeTabLabels(files);

  const tabsHtml = showTabs
    ? `<div class="tab-bar" role="tablist" aria-label="Changed files">${files
        .map((file, idx) => {
          const glyph = statusGlyph(file.status);
          const stat = escapeHtml(formatCompactStat(file));
          const label = escapeHtml(tabLabels[idx]!);
          const active = idx === 0;
          return `<button type="button" class="tab${active ? " active" : ""}" role="tab" aria-selected="${active ? "true" : "false"}" data-tab="${idx}"><span class="glyph glyph-${file.status}">${glyph}</span><span class="tab-name">${label}</span><span class="tab-stat">${stat}</span></button>`;
        })
        .join("")}</div>`
    : "";

  const panesHtml = files
    .map((file, idx) => {
      const glyph = statusGlyph(file.status);
      const stat = escapeHtml(formatCompactStat(file));
      const metaExtra =
        file.status === "modified" && !file.binary && !file.oversized && file.hunks.length > 0
          ? ` · ${file.hunks.length} ${file.hunks.length === 1 ? "hunk" : "hunks"}`
          : "";
      const body = renderFilePaneBodyHtml(file, maxVerbatimLines, maxRenderedRows);
      return `<section class="pane${idx === 0 ? "" : " hidden"}" role="tabpanel" data-pane="${idx}"><div class="pane-head"><span class="glyph glyph-${file.status}">${glyph}</span><span class="pane-path">${escapeHtml(file.path)}</span><span class="pane-stat">${stat}${metaExtra}</span></div><div class="pane-body">${body}</div></section>`;
    })
    .join("");

  const scriptHtml = showTabs
    ? `<script>
(() => {
  const tabs = Array.from(document.querySelectorAll('[data-tab]'));
  const panes = Array.from(document.querySelectorAll('[data-pane]'));
  const activate = (idx) => {
    tabs.forEach((t, i) => {
      const on = i === idx;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    panes.forEach((p, i) => p.classList.toggle('hidden', i !== idx));
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => activate(i));
    t.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); const n = (i + 1) % tabs.length; activate(n); tabs[n].focus(); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); const n = (i - 1 + tabs.length) % tabs.length; activate(n); tabs[n].focus(); }
    });
  });
})();
</script>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: var(--foreground);
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 1.5;
  }
  .diff-card {
    background: var(--code-background, var(--card));
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
  }
  .tab-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--card);
  }
  .tab {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: calc(var(--radius) - 2px);
    background: transparent;
    color: var(--muted-foreground);
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.3;
    cursor: pointer;
    max-width: 100%;
  }
  .tab:hover {
    color: var(--foreground);
    border-color: var(--muted-foreground);
  }
  .tab.active {
    background: var(--secondary);
    color: var(--secondary-foreground, var(--foreground));
    border-color: var(--ring, var(--accent));
    font-weight: 600;
  }
  .tab-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .tab-stat {
    font-size: 10.5px;
    color: var(--muted-foreground);
    font-weight: 400;
  }
  .glyph {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 14px;
    font-family: var(--font-mono);
    font-weight: 700;
    font-size: 12px;
  }
  .glyph-added { color: var(--success); }
  .glyph-deleted { color: var(--destructive); }
  .glyph-modified { color: var(--warning, var(--accent)); }
  .pane-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--card);
    font-size: 12px;
  }
  .pane-path {
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--foreground);
    overflow-wrap: anywhere;
    flex: 1 1 auto;
  }
  .pane-stat {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--muted-foreground);
    white-space: nowrap;
  }
  .pane-body {
    max-height: 560px;
    overflow-y: auto;
  }
  .hunk + .hunk {
    border-top: 1px solid var(--border);
  }
  .hunk-head {
    padding: 4px 12px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--muted-foreground);
    background: color-mix(in srgb, var(--secondary) 55%, transparent);
    border-bottom: 1px solid var(--border);
  }
  .line-row {
    display: grid;
    grid-template-columns: 3.2em minmax(0, 1fr);
    align-items: baseline;
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.65;
    border-left: 3px solid transparent;
  }
  .ln {
    padding: 1px 8px 1px 6px;
    text-align: right;
    color: var(--muted-foreground);
    opacity: 0.65;
    font-size: 11px;
    user-select: none;
  }
  .code {
    padding: 1px 12px 1px 4px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .ctx { color: var(--muted-foreground); }
  .row-inline {
    padding-top: 2px;
    padding-bottom: 2px;
  }
  .row-add {
    border-left-color: var(--success);
    background: color-mix(in srgb, var(--success) 10%, transparent);
    color: var(--foreground);
  }
  .row-del {
    border-left-color: var(--destructive);
    background: var(--destructive-surface, color-mix(in srgb, var(--destructive) 12%, transparent));
    color: var(--destructive);
  }
  ins.add {
    text-decoration: none;
    background: color-mix(in srgb, var(--success) 20%, transparent);
    color: var(--foreground);
    border-bottom: 2px solid var(--success);
    border-radius: 3px;
    padding: 1px 4px;
    font-weight: 500;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  del.rem {
    text-decoration: line-through;
    background: var(--destructive-surface, color-mix(in srgb, var(--destructive) 22%, transparent));
    color: var(--destructive);
    border-radius: 3px;
    padding: 1px 4px;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  del.rem + ins.add {
    margin-left: 3px;
  }
  .notice {
    padding: 12px 14px;
    font-family: var(--font-sans);
    font-size: 12px;
    color: var(--muted-foreground);
    font-style: italic;
  }
  .hidden { display: none; }
</style>
</head>
<body>
<div class="diff-card">${tabsHtml}${panesHtml}</div>${scriptHtml}
</body>
</html>`;
}

export function safeMarkdownFence(content: string): string {
  let maxTicks = 0;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > maxTicks) maxTicks = match[0].length;
  }
  return "`".repeat(Math.max(3, maxTicks + 1));
}

function trimContextTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(text.length - maxChars);
  const firstSpace = slice.indexOf(" ");
  const clean = firstSpace > 0 && firstSpace < maxChars / 2 ? slice.slice(firstSpace + 1) : slice;
  return `…${clean}`;
}

function trimContextHead(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(" ");
  const clean = lastSpace > maxChars / 2 ? slice.slice(0, lastSpace) : slice;
  return `${clean}…`;
}

function renderInlineRowMarkdown(spans: readonly WordSpan[]): string[] {
  const oldFull = spans.filter((s) => s.kind !== "ins").map((s) => s.text).join("");
  const newFull = spans.filter((s) => s.kind !== "del").map((s) => s.text).join("");

  if (oldFull.length <= MD_LONG_LINE_THRESHOLD && newFull.length <= MD_LONG_LINE_THRESHOLD) {
    return [`-${oldFull}`, `+${newFull}`];
  }

  const lines: string[] = [];
  let i = 0;
  while (i < spans.length) {
    const span = spans[i]!;
    if (span.kind === "eq") {
      const isFirst = i === 0;
      const isLast = i === spans.length - 1;
      const text = span.text.trim();
      if (text.length > 0) {
        if (isFirst) {
          lines.push(` ${trimContextTail(text, MD_CONTEXT_SNIPPET_CHARS)}`);
        } else if (isLast) {
          lines.push(` ${trimContextHead(text, MD_CONTEXT_SNIPPET_CHARS)}`);
        } else if (text.length <= MD_CONTEXT_SNIPPET_CHARS * 2) {
          lines.push(` ${text}`);
        } else {
          lines.push(` ${trimContextHead(text, MD_CONTEXT_SNIPPET_CHARS)}`);
          lines.push(` ${trimContextTail(text, MD_CONTEXT_SNIPPET_CHARS)}`);
        }
      }
      i++;
      continue;
    }

    let delText = "";
    let insText = "";
    while (i < spans.length && spans[i]!.kind !== "eq") {
      const cur = spans[i]!;
      if (cur.kind === "del") delText += cur.text;
      else if (cur.kind === "ins") insText += cur.text;
      i++;
    }
    if (delText.trim().length > 0) lines.push(`-${delText.trim()}`);
    if (insText.trim().length > 0) lines.push(`+${insText.trim()}`);
  }
  return lines;
}

export function renderMarkdown(files: readonly FileDiff[], options: RenderOptions = {}): string {
  const maxVerbatimLines = options.maxVerbatimLines ?? DEFAULT_MAX_VERBATIM_LINES;
  const maxRenderedRows = options.maxRenderedRows ?? DEFAULT_MAX_RENDERED_ROWS;
  const sections: string[] = [];

  for (const file of files) {
    const glyph = statusGlyph(file.status);
    const stat = formatCompactStat(file);
    const header = `#### ${glyph} \`${file.path}\` (${stat})`;

    if (file.binary) {
      sections.push(`${header}\n\n_Binary file changed._`);
      continue;
    }

    if (file.oversized) {
      const detail = file.oversizedReason ? ` (${file.oversizedReason})` : "";
      sections.push(`${header}\n\n_Oversized file changed${detail}; inspect in the native diff viewer._`);
      continue;
    }

    if (file.status === "added" || file.status === "deleted") {
      const prefix = file.status === "added" ? "+" : "-";
      const visible = file.verbatimLines.slice(0, maxVerbatimLines).map((l) => `${prefix}${l}`);
      if (file.verbatimLines.length > maxVerbatimLines) {
        visible.push(`# … ${file.verbatimLines.length - maxVerbatimLines} more lines truncated`);
      }
      const body = visible.join("\n");
      const fence = safeMarkdownFence(body);
      sections.push(`${header}\n\n${fence}diff\n${body}\n${fence}`);
      continue;
    }

    const totalRows = file.hunks.reduce((sum, hunk) => sum + hunk.rows.length, 0);
    let remaining = maxRenderedRows;
    const diffLinesOut: string[] = [];
    for (const hunk of file.hunks) {
      if (remaining <= 0) break;
      if (diffLinesOut.length > 0) diffLinesOut.push("");
      diffLinesOut.push(`@@ ${formatHunkAnchor(hunk)} @@`);
      const slice = hunk.rows.slice(0, remaining);
      remaining -= slice.length;
      for (const row of slice) {
        if (row.kind === "ctx") diffLinesOut.push(` ${row.text}`);
        else if (row.kind === "add") diffLinesOut.push(`+${row.text}`);
        else if (row.kind === "del") diffLinesOut.push(`-${row.text}`);
        else diffLinesOut.push(...renderInlineRowMarkdown(row.spans));
      }
    }
    if (totalRows > maxRenderedRows) {
      diffLinesOut.push(`# … ${totalRows - maxRenderedRows} more diff rows truncated (inspect in the native diff viewer)`);
    }
    const body = diffLinesOut.join("\n");
    const fence = safeMarkdownFence(body);
    sections.push(`${header}\n\n${fence}diff\n${body}\n${fence}`);
  }

  return sections.join("\n\n");
}

export type GitDiffMode =
  | { kind: "staged" }
  | { kind: "working" }
  | { kind: "base"; ref: string };

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const GIT_EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function runGitBuffer(cwd: string, args: readonly string[]): { ok: boolean; stdout: Buffer; stderr: string } {
  const res = spawnSync("git", ["--no-optional-locks", ...args], {
    cwd,
    maxBuffer: GIT_MAX_BUFFER,
  });
  return {
    ok: !res.error && res.status === 0,
    stdout: res.stdout ?? Buffer.alloc(0),
    stderr: res.error ? res.error.message : (res.stderr?.toString("utf8") ?? ""),
  };
}

function gitShowBuffer(cwd: string, spec: string): Buffer {
  const res = runGitBuffer(cwd, ["show", spec]);
  if (!res.ok) {
    throw new Error(`git show '${spec}' failed: ${res.stderr.trim()}`);
  }
  return res.stdout;
}

function parseNameStatusZ(buf: Buffer): Array<{ code: string; path: string }> {
  const raw = buf.toString("utf8");
  if (raw.length === 0) return [];
  const tokens = raw.split("\0");
  if (tokens[tokens.length - 1] === "") tokens.pop();
  const entries: Array<{ code: string; path: string }> = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const code = tokens[i]!;
    const filePath = tokens[i + 1]!;
    entries.push({ code, path: filePath });
  }
  return entries;
}

export function buildGitDiffs(rootDir: string, mode: GitDiffMode): FileDiff[] {
  const resolvedCwd = resolve(rootDir);
  const topRes = runGitBuffer(resolvedCwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok) {
    throw new Error(`Unable to locate git repository root from '${resolvedCwd}': ${topRes.stderr.trim()}`);
  }
  const repoRoot = topRes.stdout.toString("utf8").trim();

  let diffArgs: string[];
  let beforeSpecPrefix: string | null = null;
  let afterSource: "index" | "worktree";

  if (mode.kind === "staged") {
    const hasHead = runGitBuffer(repoRoot, ["rev-parse", "--verify", "-q", "HEAD"]).ok;
    diffArgs = hasHead
      ? ["diff", "--cached", "--name-status", "-z", "--no-renames", "--"]
      : ["diff", "--cached", "--name-status", "-z", "--no-renames", GIT_EMPTY_TREE, "--"];
    beforeSpecPrefix = hasHead ? "HEAD:" : null;
    afterSource = "index";
  } else if (mode.kind === "working") {
    diffArgs = ["diff", "--name-status", "-z", "--no-renames", "--"];
    beforeSpecPrefix = ":";
    afterSource = "worktree";
  } else {
    if (!mode.ref || mode.ref.startsWith("-")) {
      throw new Error(`Invalid git base ref '${mode.ref}': ref must not start with '-'.`);
    }
    const verify = runGitBuffer(repoRoot, ["rev-parse", "--verify", "-q", `${mode.ref}^{commit}`]);
    if (!verify.ok) {
      throw new Error(`Git base ref '${mode.ref}' could not be resolved: ${verify.stderr.trim()}`);
    }
    const verifiedOid = verify.stdout.toString("utf8").trim();
    diffArgs = ["diff", "--name-status", "-z", "--no-renames", verifiedOid, "--"];
    beforeSpecPrefix = `${verifiedOid}:`;
    afterSource = "worktree";
  }

  const listed = runGitBuffer(repoRoot, diffArgs);
  if (!listed.ok) {
    throw new Error(`git ${diffArgs.join(" ")} failed: ${listed.stderr.trim()}`);
  }

  const entries = parseNameStatusZ(listed.stdout);
  const diffs: FileDiff[] = [];

  for (const entry of entries) {
    const kindChar = entry.code[0];
    if (kindChar === "A") {
      const afterBuf =
        afterSource === "index"
          ? gitShowBuffer(repoRoot, `:${entry.path}`)
          : readFileSync(join(repoRoot, entry.path));
      diffs.push(buildFileDiff(entry.path, "added", null, afterBuf));
    } else if (kindChar === "D") {
      const beforeBuf = beforeSpecPrefix ? gitShowBuffer(repoRoot, `${beforeSpecPrefix}${entry.path}`) : null;
      diffs.push(buildFileDiff(entry.path, "deleted", beforeBuf, null));
    } else {
      const beforeBuf = beforeSpecPrefix ? gitShowBuffer(repoRoot, `${beforeSpecPrefix}${entry.path}`) : null;
      const afterBuf =
        afterSource === "index"
          ? gitShowBuffer(repoRoot, `:${entry.path}`)
          : readFileSync(join(repoRoot, entry.path));
      diffs.push(buildFileDiff(entry.path, "modified", beforeBuf, afterBuf));
    }
  }

  return diffs;
}

const USAGE = `Usage: node scripts/diff-preview.mts <mode> [options]

Modes (pick exactly one):
  --proposal [file|-]   Read a JSON proposal manifest (file or stdin '-') and diff in memory (zero disk writes)
  --staged              Diff staged git changes (git diff --cached)
  --working             Diff unstaged working-tree changes (git diff)
  --base <ref>          Diff working tree against a git commit/ref

Options:
  --format <html|md>    Output format (default: html)
  --out <path>          Write output to file and print summary metadata to stdout
  --title <text>        HTML document title (default: "Diff preview")
  --cwd <dir>           Repository root directory (default: process.cwd())
  -h, --help            Show this help

Proposal JSON shape:
  [
    { "path": "AGENTS.md", "edits": [{ "old": "...", "new": "...", "replaceAll": false }] },
    { "path": "docs/new.md", "create": "file contents..." },
    { "path": "docs/old.md", "delete": true },
    { "path": "docs/full.md", "after": "full replacement..." }
  ]`;

type ParsedCli = {
  help: boolean;
  mode: { kind: "proposal"; source: string } | GitDiffMode | null;
  format: "html" | "md";
  outPath?: string;
  title?: string;
  cwd: string;
};

function normalizeProposalArg(argv: readonly string[]): string[] {
  const normalized: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--proposal") {
      const next = argv[i + 1];
      if (!next || (next.startsWith("-") && next !== "-")) {
        normalized.push("--proposal=-");
      } else {
        normalized.push("--proposal", next);
        i++;
      }
    } else if (arg === "--proposal=") {
      normalized.push("--proposal=-");
    } else {
      normalized.push(arg);
    }
  }
  return normalized;
}

function parseCli(argv: readonly string[]): ParsedCli {
  const parsed = parseArgs({
    args: normalizeProposalArg(argv),
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: "boolean", short: "h", default: false },
      staged: { type: "boolean", default: false },
      working: { type: "boolean", default: false },
      base: { type: "string" },
      proposal: { type: "string" },
      format: { type: "string", default: "html" },
      out: { type: "string" },
      title: { type: "string" },
      cwd: { type: "string" },
    },
  });

  const v = parsed.values;
  const modes: Array<NonNullable<ParsedCli["mode"]>> = [];
  if (v.staged) modes.push({ kind: "staged" });
  if (v.working) modes.push({ kind: "working" });
  if (v.base !== undefined) {
    if (v.base.length === 0 || v.base.startsWith("-")) {
      throw new Error("--base requires a valid git ref not starting with '-'.");
    }
    modes.push({ kind: "base", ref: v.base });
  }
  if (v.proposal !== undefined) {
    modes.push({ kind: "proposal", source: v.proposal || "-" });
  }
  if (modes.length > 1) {
    throw new Error("Specify only one input mode (--proposal, --staged, --working, or --base).");
  }

  if (v.format !== "html" && v.format !== "md") {
    throw new Error(`Invalid --format '${v.format}'; use 'html' or 'md'.`);
  }
  if (v.out !== undefined && v.out.length === 0) {
    throw new Error("--out requires a non-empty file path.");
  }
  if (v.title !== undefined && v.title.length === 0) {
    throw new Error("--title requires non-empty text.");
  }
  if (v.cwd !== undefined && v.cwd.length === 0) {
    throw new Error("--cwd requires a non-empty directory path.");
  }

  return {
    help: Boolean(v.help),
    mode: modes[0] ?? null,
    format: v.format,
    cwd: v.cwd ?? process.cwd(),
    ...(v.out ? { outPath: v.out } : {}),
    ...(v.title ? { title: v.title } : {}),
  };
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
  try {
    const cli = parseCli(process.argv.slice(2));
    if (cli.help) {
      console.log(USAGE);
      process.exit(0);
    }
    if (!cli.mode) {
      throw new Error("Missing input mode. Pass --proposal, --staged, --working, or --base <ref>. Run with --help.");
    }

    let files: FileDiff[];
    if (cli.mode.kind === "proposal") {
      const rawJson =
        cli.mode.source === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(cli.mode.source), "utf8");
      let manifest: ProposalManifest;
      try {
        manifest = JSON.parse(rawJson) as ProposalManifest;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid proposal JSON: ${detail}`);
      }
      files = buildProposalDiffs(cli.cwd, manifest);
    } else {
      files = buildGitDiffs(cli.cwd, cli.mode);
    }

    if (files.length === 0) {
      throw new Error("No changes found to preview.");
    }

    const summary = summarizeDiffs(files);
    const output =
      cli.format === "html"
        ? renderHtml(files, cli.title ? { title: cli.title } : {})
        : renderMarkdown(files);

    const inlineTag = summary.exceedsInlineThreshold ? "exceeds-threshold" : "ok";
    const metaLine = `files=${summary.fileCount} added=${summary.totalAddedLines} removed=${summary.totalRemovedLines} changed=${summary.totalChangedLines} inline=${inlineTag}`;

    if (cli.outPath) {
      const absOut = resolve(cli.outPath);
      mkdirSync(dirname(absOut), { recursive: true });
      writeFileSync(absOut, output, "utf8");
      console.log(`Wrote ${absOut} (${metaLine})`);
    } else {
      process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
      console.error(metaLine);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`diff-preview FAILED: ${message}`);
    process.exit(1);
  }
}
