import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import * as z from "zod/v4";
import {
  ensureJobDir,
  isTikTokUrl,
  jobIdFromUrl,
  probeDurationSec,
  runCommand,
  which,
  writeMeta,
  type VideoMeta,
} from "../lib/media.js";

export default defineTool({
  description: prompt`
    Download a TikTok video (and any available captions) from a public share URL.
    Call this first when the user pastes a TikTok link. Returns jobId + local videoPath
    for extract_anchor_frames and transcribe_video.
  `,
  effect: "idempotent",
  inputSchema: z.object({
    url: z.string().url().describe("Public TikTok share URL"),
  }),
  async execute({ url }, ctx) {
    if (!isTikTokUrl(url)) {
      return {
        content: [
          {
            type: "text",
            text: "URL rejected: only public tiktok.com / vm.tiktok.com / vt.tiktok.com links are supported.",
          },
        ],
        isError: true,
      };
    }

    const ytdlp = await which("yt-dlp");
    if (!ytdlp) {
      return {
        content: [
          {
            type: "text",
            text: "yt-dlp is not installed on PATH. Install yt-dlp (and ffmpeg) in the runtime image.",
          },
        ],
        isError: true,
      };
    }

    const jobId = jobIdFromUrl(url);
    const jobDir = await ensureJobDir(ctx.workspaceDir, jobId);
    const outTemplate = path.join(jobDir, "video.%(ext)s");

    const result = await runCommand(
      ytdlp,
      [
        "--no-playlist",
        "--no-warnings",
        "--write-info-json",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs",
        "en.*,pt.*,es.*,a.*",
        "--convert-subs",
        "srt",
        "-f",
        "bv*+ba/b",
        "--merge-output-format",
        "mp4",
        "-o",
        outTemplate,
        url,
      ],
      { timeoutMs: 240_000 },
    );

    if (result.code !== 0) {
      return {
        content: [
          {
            type: "text",
            text: `yt-dlp failed (code ${result.code}). stderr:\n${result.stderr.slice(-2000)}`,
          },
        ],
        isError: true,
        structuredContent: { ok: false, jobId, url },
      };
    }

    const entries = await readdir(jobDir);
    const videoName = entries.find((f) => /\.(mp4|webm|mkv|mov)$/i.test(f));
    if (!videoName) {
      return {
        content: [{ type: "text", text: "Download finished but no video file was found." }],
        isError: true,
      };
    }

    const videoPath = path.join(jobDir, videoName);
    const subtitlePaths = entries
      .filter((f) => /\.(srt|vtt)$/i.test(f))
      .map((f) => path.join(jobDir, f));

    let title: string | undefined;
    let description: string | undefined;
    let uploader: string | undefined;
    const infoName = entries.find((f) => f.endsWith(".info.json"));
    if (infoName) {
      try {
        const info = JSON.parse(await readFile(path.join(jobDir, infoName), "utf8")) as {
          title?: string;
          description?: string;
          uploader?: string;
          creator?: string;
        };
        title = info.title;
        description = info.description;
        uploader = info.uploader ?? info.creator;
      } catch {
        // ignore malformed info json
      }
    }

    const durationSec = await probeDurationSec(videoPath);
    const meta: VideoMeta = {
      jobId,
      sourceUrl: url,
      videoPath,
      title,
      durationSec,
      description,
      uploader,
      subtitlePaths,
    };
    await writeMeta(jobDir, meta);

    const relativeVideo = path.relative(ctx.workspaceDir, videoPath);
    const payload = {
      ok: true,
      jobId,
      videoPath: relativeVideo,
      absoluteVideoPath: videoPath,
      title: title ?? null,
      uploader: uploader ?? null,
      durationSec: durationSec ?? null,
      description: description ?? null,
      subtitleCount: subtitlePaths.length,
      next: "Call extract_anchor_frames with jobId, then transcribe_video with jobId.",
    };

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(payload, null, 2),
        },
      ],
      structuredContent: payload,
    };
  },
});
