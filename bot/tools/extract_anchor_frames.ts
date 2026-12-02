import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as z from "zod/v4";
import { resolveVideoPath, runCommand, which } from "../lib/media.js";

type AnchorFrame = {
  index: number;
  timestampSec: number;
  fileName: string;
  relativePath: string;
};

function parsePtsTimes(metaText: string): number[] {
  const times: number[] = [];
  for (const line of metaText.split("\n")) {
    const m = line.match(/pts_time:([0-9.]+)/);
    if (m?.[1]) times.push(Number.parseFloat(m[1]));
  }
  return times;
}

export default defineTool({
  description: prompt`
    Detect image-to-video anchor frames (scene-change keyframes) from a downloaded
    TikTok video. Pass the jobId from fetch_tiktok_video (or a relative video path).
    Returns numbered frames with timestamps plus the images for visual storyboard mapping.
  `,
  effect: "idempotent",
  inputSchema: z.object({
    jobIdOrVideoPath: z
      .string()
      .describe("jobId from fetch_tiktok_video, or relative/absolute path to an mp4"),
    sceneThreshold: z
      .number()
      .min(0.05)
      .max(0.9)
      .optional()
      .describe("ffmpeg scene score threshold; lower = more frames. Default 0.28"),
    maxFrames: z
      .number()
      .int()
      .min(2)
      .max(24)
      .optional()
      .describe("Hard cap on returned anchor frames (default 16)"),
    includeImages: z
      .boolean()
      .optional()
      .describe("If true (default), attach JPEG images in the tool result for vision"),
  }),
  async execute({ jobIdOrVideoPath, sceneThreshold, maxFrames, includeImages }, ctx) {
    const ffmpeg = await which("ffmpeg");
    if (!ffmpeg) {
      return {
        content: [{ type: "text", text: "ffmpeg is not installed on PATH." }],
        isError: true,
      };
    }

    const threshold = sceneThreshold ?? 0.28;
    const cap = maxFrames ?? 16;
    const withImages = includeImages ?? true;

    const { videoPath, jobDir } = await resolveVideoPath(ctx.workspaceDir, jobIdOrVideoPath);
    const framesDir = path.join(jobDir, "anchors");
    await rm(framesDir, { recursive: true, force: true });
    await mkdir(framesDir, { recursive: true });

    const metaFile = path.join(jobDir, "anchor-meta.txt");
    const framePattern = path.join(framesDir, "anchor_%03d.jpg");

    // Always keep the first frame, then scene-change frames; scale for vision payload size.
    const vf = `select='eq(n\\,0)+gt(scene\\,${threshold})',scale='min(720\\,iw)':-2,metadata=print:file=${metaFile}`;
    const extract = await runCommand(
      ffmpeg,
      ["-y", "-i", videoPath, "-vf", vf, "-vsync", "vfr", "-q:v", "3", framePattern],
      { timeoutMs: 180_000 },
    );

    if (extract.code !== 0) {
      return {
        content: [
          {
            type: "text",
            text: `ffmpeg scene extract failed:\n${extract.stderr.slice(-2000)}`,
          },
        ],
        isError: true,
      };
    }

    let files = (await readdir(framesDir))
      .filter((f) => /\.jpe?g$/i.test(f))
      .sort();

    // Fallback: even spacing if scene detection found only the first frame.
    if (files.length < 2) {
      await rm(framesDir, { recursive: true, force: true });
      await mkdir(framesDir, { recursive: true });
      const fps = Math.max(1, Math.min(cap, 8));
      const fallback = await runCommand(
        ffmpeg,
        [
          "-y",
          "-i",
          videoPath,
          "-vf",
          `fps=${fps},scale='min(720\\,iw)':-2`,
          "-q:v",
          "3",
          "-frames:v",
          String(cap),
          framePattern,
        ],
        { timeoutMs: 180_000 },
      );
      if (fallback.code !== 0) {
        return {
          content: [
            {
              type: "text",
              text: `ffmpeg fallback extract failed:\n${fallback.stderr.slice(-2000)}`,
            },
          ],
          isError: true,
        };
      }
      files = (await readdir(framesDir)).filter((f) => /\.jpe?g$/i.test(f)).sort();
    }

    if (files.length > cap) {
      // Keep first, last, and evenly spaced middle frames.
      const keep = new Set<number>();
      keep.add(0);
      keep.add(files.length - 1);
      const middle = cap - 2;
      for (let i = 1; i <= middle; i++) {
        const idx = Math.round((i * (files.length - 1)) / (middle + 1));
        keep.add(idx);
      }
      const selected = [...keep].sort((a, b) => a - b).map((i) => files[i]!);
      for (const f of files) {
        if (!selected.includes(f)) {
          await rm(path.join(framesDir, f), { force: true });
        }
      }
      files = selected;
    }

    let pts = parsePtsTimes(await readFile(metaFile, "utf8").catch(() => ""));
    if (pts.length < files.length) {
      // Approximate timestamps by index when metadata is incomplete.
      pts = files.map((_, i) => i);
    }

    const anchors: AnchorFrame[] = [];
    for (let i = 0; i < files.length; i++) {
      const fileName = files[i]!;
      const absolute = path.join(framesDir, fileName);
      const rel = path.relative(ctx.workspaceDir, absolute);
      const relativePath = rel.startsWith("..") ? absolute : rel;
      anchors.push({
        index: i + 1,
        timestampSec: Number((pts[i] ?? i).toFixed(3)),
        fileName,
        relativePath,
      });
    }

    await writeFile(
      path.join(jobDir, "anchors.json"),
      JSON.stringify({ threshold, count: anchors.length, anchors }, null, 2),
      "utf8",
    );

    const summary = {
      ok: true,
      count: anchors.length,
      sceneThreshold: threshold,
      anchors,
      note: "Each frame is a candidate image-to-video anchor. Describe visual identity, wardrobe, setting, and on-screen text per frame.",
    };

    const content: Array<
      { type: "text"; text: string } | { type: "image"; data: string; mimeType: string }
    > = [{ type: "text", text: JSON.stringify(summary, null, 2) }];

    if (withImages) {
      for (const anchor of anchors) {
        const bytes = await readFile(path.join(framesDir, anchor.fileName));
        content.push({
          type: "text",
          text: `Anchor #${anchor.index} @ ${anchor.timestampSec}s (${anchor.relativePath})`,
        });
        content.push({
          type: "image",
          data: bytes.toString("base64"),
          mimeType: "image/jpeg",
        });
      }
    }

    return { content, structuredContent: summary };
  },
});
