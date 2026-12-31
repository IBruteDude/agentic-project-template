import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildEncodeFilterScript,
  ClipError,
  computeKeptSegments,
  makeClip,
  parseCliArgs,
  parseSceneScores,
  runCli,
  type CommandResult,
  type MakeClipOptions,
} from "./make-clip.mts";

function makeTempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "make-clip-test-"));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function baseOptions(recording: string, overrides: Partial<MakeClipOptions> = {}): MakeClipOptions {
  const parsed = parseCliArgs([recording]);
  assert.equal(parsed.help, false);
  return { ...parsed, ...overrides };
}

function okResult(stdout = "", stderr = ""): CommandResult {
  return { ok: true, status: 0, stdout, stderr };
}

test("parseCliArgs applies defaults for a bare recording path", () => {
  const parsed = parseCliArgs(["/tmp/raw.webm"]);
  if (parsed.help) assert.fail("expected recording options, not help");
  assert.equal(parsed.recording, "/tmp/raw.webm");
  assert.equal(parsed.output, undefined);
  assert.equal(parsed.holdMs, 400);
  assert.equal(parsed.endHoldMs, 1000);
  assert.equal(parsed.leadMs, 350);
  assert.equal(parsed.threshold, 0.0003);
  assert.equal(parsed.fps, 30);
  assert.equal(parsed.maxWidth, 1280);
  assert.equal(parsed.crf, 28);
  assert.equal(parsed.preset, "slow");
  assert.equal(parsed.tune, undefined);
  assert.equal(parsed.maxBytes, 1_500_000);
  assert.equal(parsed.maxSeconds, 12);
  assert.equal(parsed.poster, false);
  assert.equal(parsed.posterAt, undefined);
  assert.equal(parsed.posterFormat, "webp");
  assert.equal(parsed.gif, false);
  assert.equal(parsed.gifWidth, 800);
  assert.equal(parsed.gifFps, 15);
  assert.equal(parsed.dryRun, false);
  assert.equal(parsed.json, false);
});

test("parseCliArgs enables implied poster and gif flags and parses optional tune", () => {
  const posterOnly = parseCliArgs(["raw.mp4", "--poster-format", "png", "--poster-at", "2.5"]);
  if (posterOnly.help) assert.fail("expected poster options");
  assert.equal(posterOnly.poster, true);
  assert.equal(posterOnly.posterFormat, "png");
  assert.equal(posterOnly.posterAt, 2.5);
  assert.equal(posterOnly.gif, false);

  const gifOnly = parseCliArgs(["raw.mp4", "--gif-width", "720", "--gif-fps", "12", "--tune", "animation"]);
  if (gifOnly.help) assert.fail("expected gif options");
  assert.equal(gifOnly.gif, true);
  assert.equal(gifOnly.gifWidth, 720);
  assert.equal(gifOnly.gifFps, 12);
  assert.equal(gifOnly.tune, "animation");
  assert.equal(gifOnly.poster, false);
});

test("parseCliArgs rejects missing recording, non-mp4 output, bad crf, and bad poster format", () => {
  assert.throws(() => parseCliArgs([]), /recording/i);
  assert.throws(() => parseCliArgs(["a.mp4", "b.mp4"]), /exactly one/i);
  assert.throws(() => parseCliArgs(["raw.webm", "--output", "out.mov"]), /\.mp4/i);
  assert.throws(() => parseCliArgs(["raw.webm", "--crf", "60"]), /crf/i);
  assert.throws(() => parseCliArgs(["raw.webm", "--poster-format", "jpg"]), /poster-format/i);
  assert.throws(() => parseCliArgs(["raw.webm", "--threshold", "0"]), /threshold/i);
});

test("parseCliArgs recognizes --help without requiring a recording", () => {
  const parsed = parseCliArgs(["--help"]);
  assert.equal(parsed.help, true);
});

test("parseSceneScores extracts [ptsSeconds, score] pairs from ffmpeg metadata output", () => {
  const log = [
    "frame:0    pts:0       pts_time:0",
    "lavfi.scene_score=0.000000",
    "frame:30   pts:30      pts_time:1.000000",
    "lavfi.scene_score=0.000100",
    "frame:90   pts:90      pts_time:3.0",
    "lavfi.scene_score=0.004215",
    "noise line without metadata",
    "frame:240  pts:240     pts_time:8.000",
    "lavfi.scene_score=0.001100",
  ].join("\n");

  const scores = parseSceneScores(log);
  assert.deepEqual(scores, [
    [0, 0],
    [1, 0.0001],
    [3, 0.004215],
    [8, 0.0011],
  ]);
});

test("computeKeptSegments trims idle pauses, merges overlaps, applies endHoldMs, and clamps to sourceSeconds", () => {
  const scores: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [3.0, 0.002],
    [3.5, 0.004], // overlaps [2.65, 3.4] via lead 0.35 -> [3.15, 3.9]
    [10.0, 0.003], // separate segment -> [9.65, 10.4], extended by endHold 1.0 -> [9.65, 11.0] clamped to 10.7
    [10.667, 0.00005],
  ];

  const plan = computeKeptSegments(scores, {
    sourceSeconds: 10.7,
    threshold: 0.0003,
    leadSeconds: 0.35,
    holdSeconds: 0.4,
    endHoldSeconds: 1.0,
  });

  assert.equal(plan.fallbackKeptWhole, false);
  assert.equal(plan.segments.length, 2);
  assert.ok(Math.abs(plan.segments[0]![0] - 2.65) < 1e-6);
  assert.ok(Math.abs(plan.segments[0]![1] - 3.9) < 1e-6);
  assert.ok(Math.abs(plan.segments[1]![0] - 9.65) < 1e-6);
  assert.ok(Math.abs(plan.segments[1]![1] - 10.7) < 1e-6);
  assert.ok(Math.abs(plan.predictedSeconds - (1.25 + 1.05)) < 1e-6);
});

test("computeKeptSegments keeps whole recording when no frame crosses threshold", () => {
  const scores: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [1.0, 0.0001],
    [4.0, 0.0002],
  ];

  const plan = computeKeptSegments(scores, {
    sourceSeconds: 4.033,
    threshold: 0.0003,
    leadSeconds: 0.35,
    holdSeconds: 0.4,
    endHoldSeconds: 1.0,
  });

  assert.equal(plan.fallbackKeptWhole, true);
  assert.deepEqual(plan.segments, []);
  assert.ok(Math.abs(plan.predictedSeconds - 4.033) < 1e-6);
});

test("buildEncodeFilterScript formats between expressions or fallback select=1", () => {
  const trimmed = buildEncodeFilterScript(
    [
      [2.65, 3.9],
      [9.65, 10.7],
    ],
    30,
    1280,
  );
  assert.equal(
    trimmed,
    "fps=30,select='between(t,2.650,3.900)+between(t,9.650,10.700)',setpts=N/30/TB,scale='trunc(min(1280,iw)/2)*2':-2:flags=lanczos",
  );

  const whole = buildEncodeFilterScript([], 24, 1024);
  assert.equal(
    whole,
    "fps=24,select='1',setpts=N/24/TB,scale='trunc(min(1024,iw)/2)*2':-2:flags=lanczos",
  );
});

test("makeClip fails fast on missing recording, same-path output collision, and missing ffmpeg/ffprobe", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const missingPath = join(dir, "does-not-exist.mp4");
    assert.throws(
      () => makeClip(baseOptions(missingPath), { runCommand: () => okResult() }),
      (err: unknown) => err instanceof ClipError && err.code === "INPUT_MISSING",
    );

    const existing = join(dir, "demo.mp4");
    writeFileSync(existing, "fake-video-bytes");
    assert.throws(
      () => makeClip(baseOptions(existing, { output: existing }), { runCommand: () => okResult() }),
      (err: unknown) => err instanceof ClipError && err.code === "OUTPUT_COLLISION",
    );

    assert.throws(
      () =>
        makeClip(baseOptions(existing), {
          runCommand: (cmd) =>
            cmd === "ffmpeg"
              ? { ok: false, status: null, stdout: "", stderr: "spawnSync ffmpeg ENOENT", errorCode: "ENOENT" }
              : okResult(),
        }),
      (err: unknown) =>
        err instanceof ClipError &&
        err.code === "TOOL_MISSING" &&
        /apt-get install ffmpeg/i.test(err.message) &&
        /brew install ffmpeg/i.test(err.message),
    );
  } finally {
    cleanup();
  }
});

test("makeClip fails with NO_VIDEO_FRAMES when pass 1 decodes zero frames", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "empty.webm");
    writeFileSync(recording, "fake");
    assert.throws(
      () =>
        makeClip(baseOptions(recording), {
          runCommand: () => okResult(""),
        }),
      (err: unknown) => err instanceof ClipError && err.code === "NO_VIDEO_FRAMES",
    );
  } finally {
    cleanup();
  }
});

test("makeClip --dry-run runs only version checks and pass 1 without writing output files", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "walkthrough.webm");
    writeFileSync(recording, "x".repeat(4096));
    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    const scoreLog = [
      "frame:0 pts:0 pts_time:0.000",
      "lavfi.scene_score=0.000000",
      "frame:150 pts:150 pts_time:5.000",
      "lavfi.scene_score=0.005000",
      "frame:300 pts:300 pts_time:10.000",
      "lavfi.scene_score=0.000000",
    ].join("\n");

    const report = makeClip(baseOptions(recording, { dryRun: true }), {
      runCommand: (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === "ffmpeg" && args.includes("null")) {
          return okResult(scoreLog);
        }
        return okResult("ffmpeg version 7.0");
      },
    });

    assert.equal(report.ok, true);
    assert.equal(report.dryRun, true);
    assert.equal(report.output, null);
    assert.equal(report.poster, null);
    assert.equal(report.gif, null);
    assert.equal(report.segmentCount, 1);
    assert.equal(report.fallbackKeptWhole, false);
    assert.ok(Math.abs(report.predictedSeconds - 1.35) < 1e-3);
    assert.ok(report.trimmedSeconds > 8.5);
    assert.equal(calls.length, 3); // ffmpeg -version, ffprobe -version, pass 1 null
    assert.equal(existsSync(join(dir, "walkthrough.clip.mp4")), false);
  } finally {
    cleanup();
  }
});

test("makeClip encodes MP4 only by default via cleaned-up -filter_script:v and passes optional --tune", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "rtl-flow.webm");
    writeFileSync(recording, "x".repeat(8000));
    let observedFilterScriptPath = "";
    let observedFilterScriptContent = "";
    let encodeArgs: readonly string[] = [];

    const scoreLog = [
      "frame:0 pts:0 pts_time:0.000",
      "lavfi.scene_score=0.000000",
      "frame:90 pts:90 pts_time:3.000",
      "lavfi.scene_score=0.004000",
      "frame:240 pts:240 pts_time:8.000",
      "lavfi.scene_score=0.000000",
    ].join("\n");

    const report = makeClip(baseOptions(recording, { tune: "animation" }), {
      runCommand: (cmd, args) => {
        if (cmd === "ffmpeg" && args.includes("-version")) return okResult("ffmpeg 7");
        if (cmd === "ffprobe" && args.includes("-version")) return okResult("ffprobe 7");
        if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
        if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
          encodeArgs = args;
          const idx = args.indexOf("-filter_script:v");
          observedFilterScriptPath = args[idx + 1]!;
          observedFilterScriptContent = readFileSync(observedFilterScriptPath, "utf8");
          const outPath = args.at(-1)!;
          writeFileSync(outPath, "m".repeat(250_000));
          return okResult();
        }
        if (cmd === "ffprobe" && args.includes("format=duration")) {
          return okResult("1.350000\n");
        }
        throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
      },
    });

    assert.equal(report.ok, true);
    assert.equal(report.dryRun, false);
    assert.equal(report.output, join(dir, "rtl-flow.clip.mp4"));
    assert.equal(report.clipBytes, 250_000);
    assert.ok(Math.abs((report.clipSeconds ?? 0) - 1.35) < 1e-6);
    assert.equal(report.poster, null);
    assert.equal(report.gif, null);
    assert.deepEqual(report.warnings, []);
    assert.ok(observedFilterScriptContent.includes("between(t,2.650,4.000)"));
    assert.equal(existsSync(observedFilterScriptPath), false, "temp filter script must be cleaned up");
    assert.ok(encodeArgs.includes("-tune"));
    assert.equal(encodeArgs[encodeArgs.indexOf("-tune") + 1], "animation");
    assert.ok(encodeArgs.includes("yuv420p"));
    assert.ok(encodeArgs.includes("+faststart"));
  } finally {
    cleanup();
  }
});

test("makeClip generates optional settled-end poster (webp/png) and gif with >5MB soft warning", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "demo.mp4");
    const output = join(dir, "out", "feature.mp4");
    writeFileSync(recording, "x".repeat(5000));
    let posterArgs: readonly string[] = [];
    let gifArgs: readonly string[] = [];

    const scoreLog = [
      "frame:0 pts:0 pts_time:0.000",
      "lavfi.scene_score=0.000000",
      "frame:60 pts:60 pts_time:2.000",
      "lavfi.scene_score=0.005000",
      "frame:150 pts:150 pts_time:5.000",
      "lavfi.scene_score=0.000000",
    ].join("\n");

    const report = makeClip(
      baseOptions(recording, {
        output,
        poster: true,
        posterFormat: "png",
        gif: true,
        gifWidth: 720,
        gifFps: 12,
      }),
      {
        runCommand: (cmd, args) => {
          if (args.includes("-version")) return okResult("7.0");
          if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
          if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
            writeFileSync(args.at(-1)!, "m".repeat(400_000));
            return okResult();
          }
          if (cmd === "ffprobe") return okResult("4.500\n");
          if (cmd === "ffmpeg" && args.includes("-frames:v")) {
            posterArgs = args;
            writeFileSync(args.at(-1)!, "p".repeat(12_000));
            return okResult();
          }
          if (cmd === "ffmpeg" && args.some((a) => a.includes("palettegen=stats_mode=diff"))) {
            gifArgs = args;
            writeFileSync(args.at(-1)!, "g".repeat(5_200_000));
            return okResult();
          }
          throw new Error(`Unexpected command: ${cmd} ${args.join(" ")}`);
        },
      },
    );

    assert.equal(report.poster, join(dir, "out", "feature.png"));
    assert.equal(report.posterBytes, 12_000);
    assert.equal(report.gif, join(dir, "out", "feature.gif"));
    assert.equal(report.gifBytes, 5_200_000);
    assert.equal(report.warnings.length, 1);
    assert.match(report.warnings[0]!, /GIF/i);

    // -ss must come AFTER -i for accurate short-clip seek, defaulting to clipSeconds - 0.1 = 4.4
    const inputIdx = posterArgs.indexOf("-i");
    const seekIdx = posterArgs.indexOf("-ss");
    assert.ok(inputIdx >= 0 && seekIdx > inputIdx);
    assert.equal(posterArgs[seekIdx + 1], "4.400");
    assert.ok(gifArgs.some((a) => a.includes("fps=12,scale='min(720,iw)':-2:flags=lanczos")));
    assert.ok(gifArgs.some((a) => a.includes("paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle")));
  } finally {
    cleanup();
  }
});

test("makeClip fails strict over-budget while keeping output file on disk, and runCli emits clean --json", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "big.webm");
    writeFileSync(recording, "x".repeat(5000));
    const scoreLog = [
      "frame:0 pts:0 pts_time:0.000",
      "lavfi.scene_score=0.000000",
      "frame:60 pts:60 pts_time:2.000",
      "lavfi.scene_score=0.005000",
    ].join("\n");

    const runner = (cmd: string, args: readonly string[]): CommandResult => {
      if (args.includes("-version")) return okResult("7.0");
      if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
      if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
        writeFileSync(args.at(-1)!, "b".repeat(1_800_000));
        return okResult();
      }
      if (cmd === "ffprobe") return okResult("9.250\n");
      return okResult();
    };

    let stdout = "";
    let stderr = "";
    const exitCode = runCli([recording, "--json"], {
      runCommand: runner,
      writeStdout: (chunk) => {
        stdout += chunk;
      },
      writeStderr: (chunk) => {
        stderr += chunk;
      },
    });

    assert.equal(exitCode, 1);
    assert.equal(stderr, "");
    const payload = JSON.parse(stdout) as {
      ok: boolean;
      error?: { code: string; message: string };
      report?: { output: string; clipBytes: number; clipSeconds: number };
    };
    assert.equal(payload.ok, false);
    assert.equal(payload.error?.code, "OVER_BUDGET");
    assert.match(payload.error?.message ?? "", /1\.80 MB/);
    assert.match(payload.error?.message ?? "", /budget is 1\.50 MB/);
    assert.match(payload.error?.message ?? "", /--crf/);
    assert.equal(payload.report?.clipBytes, 1_800_000);
    assert.equal(existsSync(join(dir, "big.clip.mp4")), true, "over-budget file must remain on disk");
  } finally {
    cleanup();
  }
});

test("makeClip fails fast on duration over budget before running poster/gif passes, rejects empty/zero ffprobe duration, and covers clean GIF + JSON/human CLI paths", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "long.webm");
    writeFileSync(recording, "x".repeat(4000));
    const scoreLog = [
      "frame:0 pts:0 pts_time:-0.033",
      "lavfi.scene_score=0.000000",
      "frame:3 pts:3 pts_time:0.100",
      "lavfi.scene_score=0.004000",
      "lavfi.scene_score=0.009000", // duplicate score without pts_time must be ignored
    ].join("\n");
    const parsedScores = parseSceneScores(scoreLog);
    assert.equal(parsedScores.length, 2);
    assert.equal(parsedScores[0]![0], -0.033);
    const earlyPlan = computeKeptSegments(parsedScores, {
      sourceSeconds: 2.0,
      threshold: 0.0003,
      leadSeconds: 0.35,
      holdSeconds: 0.4,
      endHoldSeconds: 1.0,
    });
    assert.equal(earlyPlan.segments[0]![0], 0); // lead clamp at t=0

    // Duration > maxSeconds (bytes under budget) fails OVER_BUDGET and skips poster/gif encodes.
    let posterOrGifCalled = false;
    let observedEncodeArgs: readonly string[] = [];
    let humanStdout = "";
    let humanStderr = "";
    const durationFailCode = runCli([recording, "--poster", "--gif"], {
      runCommand: (cmd, args) => {
        if (args.includes("-version")) return okResult("7.0");
        if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
        if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
          observedEncodeArgs = args;
          writeFileSync(args.at(-1)!, "m".repeat(500_000));
          return okResult();
        }
        if (cmd === "ffprobe") return okResult("14.500\n");
        posterOrGifCalled = true;
        return okResult();
      },
      writeStdout: (c) => {
        humanStdout += c;
      },
      writeStderr: (c) => {
        humanStderr += c;
      },
    });
    assert.equal(durationFailCode, 1);
    assert.equal(posterOrGifCalled, false, "poster and gif must not run when MP4 is already over budget");
    assert.equal(observedEncodeArgs.includes("-tune"), false, "-tune must be omitted when unset");
    assert.match(humanStdout, /clip\s+/);
    assert.match(humanStderr, /OVER_BUDGET/);
    assert.match(humanStderr, /14\.50 s/);

    // Empty and zero ffprobe durations fail cleanly instead of silently passing budget checks.
    for (const badProbe of ["", "0\n", "N/A\n"]) {
      assert.throws(
        () =>
          makeClip(baseOptions(recording), {
            runCommand: (cmd, args) => {
              if (args.includes("-version")) return okResult("7.0");
              if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
              if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
                writeFileSync(args.at(-1)!, "m".repeat(50_000));
                return okResult();
              }
              if (cmd === "ffprobe") return okResult(badProbe);
              return okResult();
            },
          }),
        (err: unknown) =>
          err instanceof ClipError && err.code === "COMMAND_FAILED" && /invalid duration/i.test(err.message),
      );
    }

    // Under-5MB GIF produces zero warnings and --json success emits valid JSON on stdout.
    let jsonStdout = "";
    let jsonStderr = "";
    const okCode = runCli([recording, "--gif", "--json"], {
      runCommand: (cmd, args) => {
        if (args.includes("-version")) return okResult("7.0");
        if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
        if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
          writeFileSync(args.at(-1)!, "m".repeat(300_000));
          return okResult();
        }
        if (cmd === "ffprobe") return okResult("3.000\n");
        if (cmd === "ffmpeg" && args.some((a) => a.includes("palettegen=stats_mode=diff"))) {
          writeFileSync(args.at(-1)!, "g".repeat(1_200_000));
          return okResult();
        }
        return okResult();
      },
      writeStdout: (c) => {
        jsonStdout += c;
      },
      writeStderr: (c) => {
        jsonStderr += c;
      },
    });
    assert.equal(okCode, 0);
    assert.equal(jsonStderr, "");
    const okPayload = JSON.parse(jsonStdout) as { ok: boolean; gifBytes: number; warnings: string[] };
    assert.equal(okPayload.ok, true);
    assert.equal(okPayload.gifBytes, 1_200_000);
    assert.deepEqual(okPayload.warnings, []);
  } finally {
    cleanup();
  }
});

test("makeClip defaults --poster to WebP, clamps explicit --poster-at, and cleans up temp filter script on ffmpeg failure", () => {
  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "clip-src.mp4");
    writeFileSync(recording, "x".repeat(4000));
    const scoreLog = "frame:0 pts:0 pts_time:0.0\nlavfi.scene_score=0.002\n";

    let webpArgs: readonly string[] = [];
    const okReport = makeClip(baseOptions(recording, { poster: true, posterAt: 99 }), {
      runCommand: (cmd, args) => {
        if (args.includes("-version")) return okResult("7.0");
        if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
        if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
          writeFileSync(args.at(-1)!, "m".repeat(50_000));
          return okResult();
        }
        if (cmd === "ffprobe") return okResult("1.000\n");
        if (cmd === "ffmpeg" && args.includes("-frames:v")) {
          webpArgs = args;
          writeFileSync(args.at(-1)!, "w".repeat(8000));
          return okResult();
        }
        return okResult();
      },
    });
    assert.equal(okReport.poster, join(dir, "clip-src.clip.webp"));
    assert.ok(webpArgs.includes("libwebp"));
    assert.equal(webpArgs[webpArgs.indexOf("-ss") + 1], (1 - 1 / 30).toFixed(3));

    // Failure during Pass 2 still removes the temp filter script file.
    let failedScriptPath = "";
    assert.throws(
      () =>
        makeClip(baseOptions(recording), {
          runCommand: (cmd, args) => {
            if (args.includes("-version")) return okResult("7.0");
            if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
            if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
              failedScriptPath = args[args.indexOf("-filter_script:v") + 1]!;
              return { ok: false, status: 1, stdout: "", stderr: "libx264 encoder error" };
            }
            return okResult();
          },
        }),
      (err: unknown) =>
        err instanceof ClipError &&
        err.code === "COMMAND_FAILED" &&
        /libx264 encoder error/.test(err.message),
    );
    assert.ok(failedScriptPath.length > 0);
    assert.equal(existsSync(failedScriptPath), false);

    // Invalid ffprobe duration fails cleanly instead of silently passing budget checks.
    assert.throws(
      () =>
        makeClip(baseOptions(recording), {
          runCommand: (cmd, args) => {
            if (args.includes("-version")) return okResult("7.0");
            if (cmd === "ffmpeg" && args.includes("null")) return okResult(scoreLog);
            if (cmd === "ffmpeg" && args.includes("-filter_script:v")) {
              writeFileSync(args.at(-1)!, "m".repeat(50_000));
              return okResult();
            }
            if (cmd === "ffprobe") return okResult("N/A\n");
            return okResult();
          },
        }),
      (err: unknown) => err instanceof ClipError && err.code === "COMMAND_FAILED" && /invalid duration/i.test(err.message),
    );
  } finally {
    cleanup();
  }
});

test("runCli prints usage on --help and human-readable summary on success", () => {
  let helpOut = "";
  const helpCode = runCli(["--help"], {
    writeStdout: (c) => {
      helpOut += c;
    },
    writeStderr: () => {},
  });
  assert.equal(helpCode, 0);
  assert.match(helpOut, /Usage: node scripts\/make-clip\.mts/);
  assert.match(helpOut, /--end-hold-ms/);

  const { dir, cleanup } = makeTempDir();
  try {
    const recording = join(dir, "ok.webm");
    writeFileSync(recording, "x".repeat(2048));
    let out = "";
    let err = "";
    const code = runCli([recording, "--dry-run"], {
      runCommand: (cmd, args) => {
        if (cmd === "ffmpeg" && args.includes("null")) {
          return okResult("frame:0 pts:0 pts_time:0.0\nlavfi.scene_score=0.0\n");
        }
        return okResult("7.0");
      },
      writeStdout: (c) => {
        out += c;
      },
      writeStderr: (c) => {
        err += c;
      },
    });
    assert.equal(code, 0);
    assert.equal(err, "");
    assert.match(out, /kept whole/);
  } finally {
    cleanup();
  }
});
