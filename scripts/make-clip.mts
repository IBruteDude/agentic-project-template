#!/usr/bin/env node
/**
 * scripts/make-clip.mts — trims static idle pauses from browser recordings
 * (MP4/WebM) with ffmpeg/ffprobe into a compact H.264 MP4 plus optional
 * poster (WebP/PNG) and GIF.
 *
 * Runs natively on Node 26 LTS (compatible with Node 22+; zero npm dependencies).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse as parsePath, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export type PosterFormat = "webp" | "png";

export type ClipErrorCode =
  | "INVALID_ARGS"
  | "INPUT_MISSING"
  | "OUTPUT_COLLISION"
  | "TOOL_MISSING"
  | "NO_VIDEO_FRAMES"
  | "COMMAND_FAILED"
  | "OVER_BUDGET";

export class ClipError extends Error {
  readonly code: ClipErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: ClipErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ClipError";
    this.code = code;
    this.details = details;
  }
}

export type MakeClipOptions = {
  recording: string;
  output?: string;
  holdMs: number;
  endHoldMs: number;
  leadMs: number;
  threshold: number;
  fps: number;
  maxWidth: number;
  crf: number;
  preset: string;
  tune?: string;
  maxBytes: number;
  maxSeconds: number;
  poster: boolean;
  posterAt?: number;
  posterFormat: PosterFormat;
  gif: boolean;
  gifWidth: number;
  gifFps: number;
  dryRun: boolean;
  json: boolean;
};

export type ParsedCliArgs =
  | { help: true }
  | ({ help: false } & MakeClipOptions);

export const DEFAULT_HOLD_MS = 400;
export const DEFAULT_END_HOLD_MS = 1000;
export const DEFAULT_LEAD_MS = 350;
export const DEFAULT_THRESHOLD = 0.0003;
export const DEFAULT_FPS = 30;
export const DEFAULT_MAX_WIDTH = 1280;
export const DEFAULT_CRF = 28;
export const DEFAULT_PRESET = "slow";
export const DEFAULT_MAX_BYTES = 1_500_000;
export const DEFAULT_MAX_SECONDS = 12;
export const DEFAULT_POSTER_FORMAT: PosterFormat = "webp";
export const DEFAULT_GIF_WIDTH = 800;
export const DEFAULT_GIF_FPS = 15;
export const DEFAULT_GIF_SOFT_WARN_BYTES = 5_000_000;
export const ANALYSIS_WIDTH = 640;

export type CommandResult = {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
  errorCode?: string;
  errorMessage?: string;
};

export type CommandRunner = (command: string, args: readonly string[]) => CommandResult;

export type MakeClipDeps = {
  runCommand?: CommandRunner;
};

export type ClipReport = {
  ok: boolean;
  dryRun: boolean;
  recording: string;
  sourceSeconds: number;
  sourceBytes: number;
  segments: readonly Segment[];
  segmentCount: number;
  fallbackKeptWhole: boolean;
  predictedSeconds: number;
  trimmedSeconds: number;
  output: string | null;
  clipSeconds: number | null;
  clipBytes: number | null;
  poster: string | null;
  posterBytes: number | null;
  gif: string | null;
  gifBytes: number | null;
  warnings: string[];
};

export type SceneScore = readonly [seconds: number, score: number];
export type Segment = readonly [start: number, end: number];

export type SegmentPlan = {
  segments: readonly Segment[];
  fallbackKeptWhole: boolean;
  predictedSeconds: number;
};

export function parseSceneScores(log: string): readonly SceneScore[] {
  const scores: SceneScore[] = [];
  let currentSeconds: number | null = null;
  for (const line of log.split(/\r?\n/)) {
    const timeMatch = /pts_time:(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(line);
    if (timeMatch) {
      currentSeconds = Number(timeMatch[1]);
    }
    const scoreMatch = /lavfi\.scene_score=(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(line);
    if (scoreMatch && currentSeconds !== null) {
      scores.push([currentSeconds, Number(scoreMatch[1])]);
      currentSeconds = null;
    }
  }
  return scores;
}

export function computeKeptSegments(
  scores: readonly SceneScore[],
  params: {
    sourceSeconds: number;
    threshold: number;
    leadSeconds: number;
    holdSeconds: number;
    endHoldSeconds: number;
  },
): SegmentPlan {
  const activeTimes: number[] = [];
  for (const [seconds, score] of scores) {
    if (score >= params.threshold) {
      activeTimes.push(seconds);
    }
  }

  if (activeTimes.length === 0) {
    return {
      segments: [],
      fallbackKeptWhole: true,
      predictedSeconds: Math.max(0, params.sourceSeconds),
    };
  }

  const kept: Array<[number, number]> = [];
  const lastIndex = activeTimes.length - 1;
  for (let i = 0; i <= lastIndex; i++) {
    const seconds = activeTimes[i]!;
    const tail = i === lastIndex ? params.endHoldSeconds : params.holdSeconds;
    const start = Math.max(0, seconds - params.leadSeconds);
    const end = Math.min(params.sourceSeconds, seconds + tail);
    if (end <= start) continue;
    const prev = kept.at(-1);
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      kept.push([start, end]);
    }
  }

  if (kept.length === 0) {
    return {
      segments: [],
      fallbackKeptWhole: true,
      predictedSeconds: Math.max(0, params.sourceSeconds),
    };
  }

  const predictedSeconds = kept.reduce((sum, [start, end]) => sum + (end - start), 0);
  return {
    segments: kept,
    fallbackKeptWhole: false,
    predictedSeconds,
  };
}

export function buildEncodeFilterScript(
  segments: readonly Segment[],
  fps: number,
  maxWidth: number,
): string {
  const selectExpr =
    segments.length > 0
      ? segments.map(([start, end]) => `between(t,${start.toFixed(3)},${end.toFixed(3)})`).join("+")
      : "1";
  return [
    `fps=${fps}`,
    `select='${selectExpr}'`,
    `setpts=N/${fps}/TB`,
    `scale='trunc(min(${maxWidth},iw)/2)*2':-2:flags=lanczos`,
  ].join(",");
}

function parseIntFlag(raw: string | undefined, name: string, fallback: number, min: number, max?: number): number {
  if (raw === undefined) return fallback;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new ClipError("INVALID_ARGS", `Invalid --${name} value '${raw}': expected an integer.`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (value < min || (max !== undefined && value > max)) {
    const bounds = max === undefined ? `>= ${min}` : `between ${min} and ${max}`;
    throw new ClipError("INVALID_ARGS", `Invalid --${name} value '${raw}': must be ${bounds}.`);
  }
  return value;
}

function parseNumberFlag(
  raw: string | undefined,
  name: string,
  fallback: number,
  options: { min?: number; minExclusive?: number; max?: number } = {},
): number {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (trimmed.length === 0 || !Number.isFinite(value)) {
    throw new ClipError("INVALID_ARGS", `Invalid --${name} value '${raw}': expected a finite number.`);
  }
  if (options.min !== undefined && value < options.min) {
    throw new ClipError("INVALID_ARGS", `Invalid --${name} value '${raw}': must be >= ${options.min}.`);
  }
  if (options.minExclusive !== undefined && value <= options.minExclusive) {
    throw new ClipError("INVALID_ARGS", `Invalid --${name} value '${raw}': must be > ${options.minExclusive}.`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new ClipError("INVALID_ARGS", `Invalid --${name} value '${raw}': must be <= ${options.max}.`);
  }
  return value;
}

function parseOptionalNonNegativeNumber(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  return parseNumberFlag(raw, name, 0, { min: 0 });
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: "boolean", short: "h", default: false },
        output: { type: "string", short: "o" },
        "hold-ms": { type: "string" },
        "end-hold-ms": { type: "string" },
        "lead-ms": { type: "string" },
        threshold: { type: "string" },
        fps: { type: "string" },
        "max-width": { type: "string" },
        crf: { type: "string" },
        preset: { type: "string" },
        tune: { type: "string" },
        "max-bytes": { type: "string" },
        "max-seconds": { type: "string" },
        poster: { type: "boolean", default: false },
        "poster-at": { type: "string" },
        "poster-format": { type: "string" },
        gif: { type: "boolean", default: false },
        "gif-width": { type: "string" },
        "gif-fps": { type: "string" },
        "dry-run": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ClipError("INVALID_ARGS", message);
  }

  const values = parsed.values;
  if (values.help === true) {
    return { help: true };
  }

  if (parsed.positionals.length === 0) {
    throw new ClipError("INVALID_ARGS", "Missing required <recording> path. Run with --help for usage.");
  }
  if (parsed.positionals.length > 1) {
    throw new ClipError(
      "INVALID_ARGS",
      `Expected exactly one <recording> path, got ${parsed.positionals.length}.`,
    );
  }

  const recording = parsed.positionals[0]!;
  const outputRaw = typeof values.output === "string" ? values.output : undefined;
  if (outputRaw !== undefined && !/\.mp4$/i.test(outputRaw)) {
    throw new ClipError("INVALID_ARGS", `Invalid --output '${outputRaw}': output path must end in .mp4.`);
  }

  const posterFormatRaw = typeof values["poster-format"] === "string" ? values["poster-format"].toLowerCase() : undefined;
  if (posterFormatRaw !== undefined && posterFormatRaw !== "webp" && posterFormatRaw !== "png") {
    throw new ClipError(
      "INVALID_ARGS",
      `Invalid --poster-format '${posterFormatRaw}': expected 'webp' or 'png'.`,
    );
  }
  const posterFormat: PosterFormat = posterFormatRaw ?? DEFAULT_POSTER_FORMAT;
  const posterAt = parseOptionalNonNegativeNumber(
    typeof values["poster-at"] === "string" ? values["poster-at"] : undefined,
    "poster-at",
  );
  const poster = values.poster === true || posterAt !== undefined || posterFormatRaw !== undefined;

  const gifWidthRaw = typeof values["gif-width"] === "string" ? values["gif-width"] : undefined;
  const gifFpsRaw = typeof values["gif-fps"] === "string" ? values["gif-fps"] : undefined;
  const gif = values.gif === true || gifWidthRaw !== undefined || gifFpsRaw !== undefined;

  const presetRaw = typeof values.preset === "string" ? values.preset.trim() : DEFAULT_PRESET;
  if (presetRaw.length === 0) {
    throw new ClipError("INVALID_ARGS", "Invalid --preset: must not be empty.");
  }

  const tuneRaw = typeof values.tune === "string" ? values.tune.trim() : undefined;
  if (tuneRaw !== undefined && tuneRaw.length === 0) {
    throw new ClipError("INVALID_ARGS", "Invalid --tune: must not be empty.");
  }

  return {
    help: false,
    recording,
    ...(outputRaw !== undefined ? { output: outputRaw } : {}),
    holdMs: parseIntFlag(typeof values["hold-ms"] === "string" ? values["hold-ms"] : undefined, "hold-ms", DEFAULT_HOLD_MS, 0),
    endHoldMs: parseIntFlag(
      typeof values["end-hold-ms"] === "string" ? values["end-hold-ms"] : undefined,
      "end-hold-ms",
      DEFAULT_END_HOLD_MS,
      0,
    ),
    leadMs: parseIntFlag(typeof values["lead-ms"] === "string" ? values["lead-ms"] : undefined, "lead-ms", DEFAULT_LEAD_MS, 0),
    threshold: parseNumberFlag(
      typeof values.threshold === "string" ? values.threshold : undefined,
      "threshold",
      DEFAULT_THRESHOLD,
      { minExclusive: 0, max: 1 },
    ),
    fps: parseIntFlag(typeof values.fps === "string" ? values.fps : undefined, "fps", DEFAULT_FPS, 1, 120),
    maxWidth: parseIntFlag(
      typeof values["max-width"] === "string" ? values["max-width"] : undefined,
      "max-width",
      DEFAULT_MAX_WIDTH,
      16,
    ),
    crf: parseIntFlag(typeof values.crf === "string" ? values.crf : undefined, "crf", DEFAULT_CRF, 0, 51),
    preset: presetRaw,
    ...(tuneRaw !== undefined ? { tune: tuneRaw } : {}),
    maxBytes: parseIntFlag(
      typeof values["max-bytes"] === "string" ? values["max-bytes"] : undefined,
      "max-bytes",
      DEFAULT_MAX_BYTES,
      1,
    ),
    maxSeconds: parseNumberFlag(
      typeof values["max-seconds"] === "string" ? values["max-seconds"] : undefined,
      "max-seconds",
      DEFAULT_MAX_SECONDS,
      { minExclusive: 0 },
    ),
    poster,
    ...(posterAt !== undefined ? { posterAt } : {}),
    posterFormat,
    gif,
    gifWidth: parseIntFlag(gifWidthRaw, "gif-width", DEFAULT_GIF_WIDTH, 16),
    gifFps: parseIntFlag(gifFpsRaw, "gif-fps", DEFAULT_GIF_FPS, 1, 60),
    dryRun: values["dry-run"] === true,
    json: values.json === true,
  };
}

function defaultRunCommand(command: string, args: readonly string[]): CommandResult {
  const res = spawnSync(command, [...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  const err = res.error as NodeJS.ErrnoException | undefined;
  return {
    ok: !err && res.status === 0,
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? (err ? err.message : ""),
    ...(err?.code ? { errorCode: err.code } : {}),
    ...(err?.message ? { errorMessage: err.message } : {}),
  };
}

function invokeTool(runCommand: CommandRunner, tool: string, args: readonly string[]): CommandResult {
  const result = runCommand(tool, args);
  if (result.errorCode === "ENOENT") {
    throw new ClipError(
      "TOOL_MISSING",
      `${tool} was not found on PATH. Install ffmpeg (which includes ffprobe): Debian/Ubuntu: 'sudo apt-get install ffmpeg', macOS: 'brew install ffmpeg'.`,
      { tool },
    );
  }
  if (!result.ok) {
    const tail = (result.stderr || result.errorMessage || result.stdout || "")
      .trim()
      .split(/\r?\n/)
      .slice(-12)
      .join("\n")
      .slice(-2000);
    throw new ClipError(
      "COMMAND_FAILED",
      `${tool} exited with code ${result.status ?? 1}.\n${tail}`,
      { tool, exitCode: result.status ?? 1, outputTail: tail },
    );
  }
  return result;
}

function defaultOutputPath(recordingPath: string): string {
  const parsed = parsePath(recordingPath);
  return join(parsed.dir, `${parsed.name}.clip.mp4`);
}

function isSamePath(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  if (existsSync(a) && existsSync(b)) {
    try {
      return realpathSync(a) === realpathSync(b);
    } catch {
      return false;
    }
  }
  return false;
}

function analyzeSceneScores(
  runCommand: CommandRunner,
  recording: string,
  fps: number,
): readonly SceneScore[] {
  const analysis = invokeTool(runCommand, "ffmpeg", [
    "-hide_banner",
    "-v",
    "error",
    "-i",
    recording,
    "-map",
    "0:v:0",
    "-an",
    "-vf",
    `fps=${fps},scale=${ANALYSIS_WIDTH}:-2,select='gte(scene,0)',metadata=print:file=-`,
    "-f",
    "null",
    "-",
  ]);
  const scores = parseSceneScores(analysis.stdout);
  if (scores.length === 0) {
    throw new ClipError(
      "NO_VIDEO_FRAMES",
      `No video frames were decoded from ${recording}. Verify the input is a valid video file.`,
      { path: recording },
    );
  }
  return scores;
}

function encodeMp4(
  runCommand: CommandRunner,
  recording: string,
  output: string,
  segments: readonly Segment[],
  options: MakeClipOptions,
): void {
  mkdirSync(dirname(output), { recursive: true });
  const filterScriptDir = mkdtempSync(join(tmpdir(), "make-clip-"));
  const filterScriptPath = join(filterScriptDir, "filter.txt");
  try {
    writeFileSync(
      filterScriptPath,
      buildEncodeFilterScript(segments, options.fps, options.maxWidth),
      "utf8",
    );
    invokeTool(runCommand, "ffmpeg", [
      "-hide_banner",
      "-y",
      "-i",
      recording,
      "-map",
      "0:v:0",
      "-an",
      "-filter_script:v",
      filterScriptPath,
      "-r",
      String(options.fps),
      "-c:v",
      "libx264",
      "-preset",
      options.preset,
      ...(options.tune ? ["-tune", options.tune] : []),
      "-crf",
      String(options.crf),
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      output,
    ]);
  } finally {
    rmSync(filterScriptDir, { recursive: true, force: true });
  }
}

function probeDuration(runCommand: CommandRunner, output: string): number {
  const probe = invokeTool(runCommand, "ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    output,
  ]);
  const rawDuration = probe.stdout.trim();
  const clipSeconds = Number(rawDuration);
  if (rawDuration.length === 0 || !Number.isFinite(clipSeconds) || clipSeconds <= 0) {
    throw new ClipError(
      "COMMAND_FAILED",
      `ffprobe returned an invalid duration '${rawDuration}' for ${output}.`,
      { tool: "ffprobe", output, rawDuration },
    );
  }
  return clipSeconds;
}

function extractPoster(
  runCommand: CommandRunner,
  output: string,
  posterPath: string,
  clipSeconds: number,
  options: MakeClipOptions,
): number {
  const defaultPosterAt = Math.max(0, clipSeconds - 0.1);
  const requestedAt = options.posterAt ?? defaultPosterAt;
  const maxSeek = Math.max(0, clipSeconds - 1 / options.fps);
  const clampedAt = Math.min(Math.max(0, requestedAt), maxSeek);
  const posterCodecArgs =
    options.posterFormat === "webp" ? ["-c:v", "libwebp", "-quality", "85"] : ["-c:v", "png"];
  invokeTool(runCommand, "ffmpeg", [
    "-hide_banner",
    "-y",
    "-i",
    output,
    "-ss",
    clampedAt.toFixed(3),
    "-frames:v",
    "1",
    ...posterCodecArgs,
    posterPath,
  ]);
  return statSync(posterPath).size;
}

function encodeGif(
  runCommand: CommandRunner,
  output: string,
  gifPath: string,
  options: MakeClipOptions,
): number {
  invokeTool(runCommand, "ffmpeg", [
    "-hide_banner",
    "-y",
    "-i",
    output,
    "-vf",
    `fps=${options.gifFps},scale='min(${options.gifWidth},iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
    "-loop",
    "0",
    gifPath,
  ]);
  return statSync(gifPath).size;
}

export function makeClip(options: MakeClipOptions, deps: MakeClipDeps = {}): ClipReport {
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const recording = resolve(options.recording);
  if (!existsSync(recording)) {
    throw new ClipError("INPUT_MISSING", `No recording found at ${recording}.`, { path: recording });
  }

  const output = resolve(options.output ?? defaultOutputPath(recording));
  if (isSamePath(recording, output)) {
    throw new ClipError(
      "OUTPUT_COLLISION",
      `Output path (${output}) matches the input recording. Choose a different --output path to avoid overwriting the source.`,
      { recording, output },
    );
  }

  invokeTool(runCommand, "ffmpeg", ["-version"]);
  invokeTool(runCommand, "ffprobe", ["-version"]);

  const sourceBytes = statSync(recording).size;
  const scores = analyzeSceneScores(runCommand, recording, options.fps);
  const sourceSeconds = Math.max(0, (scores.at(-1)?.[0] ?? 0) + 1 / options.fps);
  const plan = computeKeptSegments(scores, {
    sourceSeconds,
    threshold: options.threshold,
    leadSeconds: options.leadMs / 1000,
    holdSeconds: options.holdMs / 1000,
    endHoldSeconds: options.endHoldMs / 1000,
  });
  const trimmedSeconds = Math.max(0, sourceSeconds - plan.predictedSeconds);

  if (options.dryRun) {
    return {
      ok: true,
      dryRun: true,
      recording,
      sourceSeconds,
      sourceBytes,
      segments: plan.segments,
      segmentCount: plan.segments.length,
      fallbackKeptWhole: plan.fallbackKeptWhole,
      predictedSeconds: plan.predictedSeconds,
      trimmedSeconds,
      output: null,
      clipSeconds: null,
      clipBytes: null,
      poster: null,
      posterBytes: null,
      gif: null,
      gifBytes: null,
      warnings: [],
    };
  }

  encodeMp4(runCommand, recording, output, plan.segments, options);
  const clipSeconds = probeDuration(runCommand, output);
  const clipBytes = statSync(output).size;

  // Enforce strict fail-fast MP4 budget before spending time on optional poster/GIF passes.
  if (clipBytes > options.maxBytes || clipSeconds > options.maxSeconds) {
    const failedReport: ClipReport = {
      ok: false,
      dryRun: false,
      recording,
      sourceSeconds,
      sourceBytes,
      segments: plan.segments,
      segmentCount: plan.segments.length,
      fallbackKeptWhole: plan.fallbackKeptWhole,
      predictedSeconds: plan.predictedSeconds,
      trimmedSeconds,
      output,
      clipSeconds,
      clipBytes,
      poster: null,
      posterBytes: null,
      gif: null,
      gifBytes: null,
      warnings: [],
    };
    throw new ClipError(
      "OVER_BUDGET",
      `${output} is ${formatBytes(clipBytes)} and ${clipSeconds.toFixed(2)} s; budget is ${formatBytes(options.maxBytes)} and ${options.maxSeconds} s. Record fewer steps, or tune --crf / --max-width / --max-bytes / --max-seconds.`,
      {
        report: failedReport,
        sizeBytes: clipBytes,
        seconds: clipSeconds,
        maxBytes: options.maxBytes,
        maxSeconds: options.maxSeconds,
      },
    );
  }

  const base = output.replace(/\.mp4$/i, "");
  const warnings: string[] = [];

  let posterPath: string | null = null;
  let posterBytes: number | null = null;
  if (options.poster) {
    posterPath = `${base}.${options.posterFormat}`;
    posterBytes = extractPoster(runCommand, output, posterPath, clipSeconds, options);
  }

  let gifPath: string | null = null;
  let gifBytes: number | null = null;
  if (options.gif) {
    gifPath = `${base}.gif`;
    gifBytes = encodeGif(runCommand, output, gifPath, options);
    if (gifBytes > DEFAULT_GIF_SOFT_WARN_BYTES) {
      warnings.push(
        `GIF ${gifPath} is ${formatBytes(gifBytes)} (above ${formatBytes(DEFAULT_GIF_SOFT_WARN_BYTES)} soft limit); consider lowering --gif-width or --gif-fps.`,
      );
    }
  }

  return {
    ok: true,
    dryRun: false,
    recording,
    sourceSeconds,
    sourceBytes,
    segments: plan.segments,
    segmentCount: plan.segments.length,
    fallbackKeptWhole: plan.fallbackKeptWhole,
    predictedSeconds: plan.predictedSeconds,
    trimmedSeconds,
    output,
    clipSeconds,
    clipBytes,
    poster: posterPath,
    posterBytes,
    gif: gifPath,
    gifBytes,
    warnings,
  };
}

export function formatBytes(bytes: number): string {
  return bytes >= 1_000_000
    ? `${(bytes / 1_000_000).toFixed(2)} MB`
    : `${Math.round(bytes / 1_000)} KB`;
}

export function formatUsage(): string {
  return [
    "Usage: node scripts/make-clip.mts <recording> [options]",
    "",
    "Trim static idle pauses from a browser recording (MP4/WebM) using ffmpeg/ffprobe",
    "into a silent, compact H.264 MP4 (audio stripped) plus optional poster (WebP/PNG) and GIF.",
    "",
    "Options:",
    "  -o, --output <path.mp4>     Output MP4 path (default: <recording>.clip.mp4)",
    `  --hold-ms <int>             Pause kept after each mid-clip change (default: ${DEFAULT_HOLD_MS})`,
    `  --end-hold-ms <int>         Trailing pause kept after the final change (default: ${DEFAULT_END_HOLD_MS})`,
    `  --lead-ms <int>             Lead-in kept before each change for cursor glide (default: ${DEFAULT_LEAD_MS})`,
    `  --threshold <num>           Per-frame scene score threshold in (0, 1] (default: ${DEFAULT_THRESHOLD})`,
    `  --fps <int>                 Output framerate (default: ${DEFAULT_FPS})`,
    `  --max-width <int>           Max output width in pixels (default: ${DEFAULT_MAX_WIDTH})`,
    `  --crf <int>                 H.264 CRF quality 0..51; higher is smaller (default: ${DEFAULT_CRF})`,
    `  --preset <name>             H.264 x264 preset (default: ${DEFAULT_PRESET})`,
    "  --tune <name>               Optional x264 -tune (e.g. animation; unset by default)",
    `  --max-bytes <int>           Hard MP4 byte budget (default: ${DEFAULT_MAX_BYTES})`,
    `  --max-seconds <num>         Hard MP4 duration budget in seconds (default: ${DEFAULT_MAX_SECONDS})`,
    "  --poster                    Also write a poster frame (default: final settled frame)",
    "  --poster-at <sec>           Clip timestamp in seconds for poster (implies --poster)",
    `  --poster-format <webp|png>  Poster image format (default: ${DEFAULT_POSTER_FORMAT}; implies --poster)`,
    "  --gif                       Also write a palette-optimized GIF",
    `  --gif-width <int>           Max GIF width in pixels (default: ${DEFAULT_GIF_WIDTH}; implies --gif)`,
    `  --gif-fps <int>             GIF framerate (default: ${DEFAULT_GIF_FPS}; implies --gif)`,
    "  --dry-run                   Run Pass 1 only and print detected segments without encoding",
    "  --json                      Emit machine-readable JSON on stdout",
    "  -h, --help                  Show this help message",
  ].join("\n");
}

function formatReportLines(report: ClipReport): string[] {
  const lines: string[] = [];
  const trimSummary = report.fallbackKeptWhole
    ? `kept whole (no frames crossed threshold)`
    : `trimmed ${report.sourceSeconds.toFixed(2)} s -> ${report.predictedSeconds.toFixed(2)} s across ${report.segmentCount} segment(s)`;
  lines.push(
    `recording ${report.recording}  ${report.sourceSeconds.toFixed(2)} s  ${formatBytes(report.sourceBytes)}`,
  );
  lines.push(`segments  ${trimSummary}`);
  if (report.output !== null && report.clipSeconds !== null && report.clipBytes !== null) {
    lines.push(`clip      ${report.output}  ${report.clipSeconds.toFixed(2)} s  ${formatBytes(report.clipBytes)}`);
  }
  if (report.poster !== null && report.posterBytes !== null) {
    lines.push(`poster    ${report.poster}  ${formatBytes(report.posterBytes)}`);
  }
  if (report.gif !== null && report.gifBytes !== null) {
    lines.push(`gif       ${report.gif}  ${formatBytes(report.gifBytes)}`);
  }
  for (const warning of report.warnings) {
    lines.push(`warning   ${warning}`);
  }
  return lines;
}

export type CliIo = MakeClipDeps & {
  writeStdout?: (chunk: string) => void;
  writeStderr?: (chunk: string) => void;
};

export function runCli(argv: readonly string[], io: CliIo = {}): number {
  const writeStdout = io.writeStdout ?? ((chunk: string) => process.stdout.write(chunk));
  const writeStderr = io.writeStderr ?? ((chunk: string) => process.stderr.write(chunk));
  const wantsJson = argv.includes("--json");

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.help) {
      writeStdout(`${formatUsage()}\n`);
      return 0;
    }
    const report = makeClip(parsed, io.runCommand ? { runCommand: io.runCommand } : {});
    if (parsed.json) {
      writeStdout(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      writeStdout(`${formatReportLines(report).join("\n")}\n`);
    }
    return 0;
  } catch (err) {
    const clipError =
      err instanceof ClipError
        ? err
        : new ClipError("COMMAND_FAILED", err instanceof Error ? err.message : String(err));
    const attachedReport =
      clipError.details.report && typeof clipError.details.report === "object"
        ? (clipError.details.report as ClipReport)
        : undefined;

    if (wantsJson) {
      writeStdout(
        `${JSON.stringify(
          {
            ok: false,
            error: {
              code: clipError.code,
              message: clipError.message,
            },
            ...(attachedReport ? { report: attachedReport } : {}),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      if (attachedReport) {
        writeStdout(`${formatReportLines(attachedReport).join("\n")}\n`);
      }
      writeStderr(`make-clip FAILED [${clipError.code}]: ${clipError.message}\n`);
    }
    return 1;
  }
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
  process.exitCode = runCli(process.argv.slice(2));
}
