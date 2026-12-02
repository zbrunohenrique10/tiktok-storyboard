import { prompt } from "@grok/agent-sdk";
import { defineTool } from "@grok/agent-sdk/tools";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as z from "zod/v4";
import {
  parseVttOrSrt,
  resolveVideoPath,
  runCommand,
  which,
} from "../lib/media.js";

export default defineTool({
  description: prompt`
    Extract an exact transcript for a downloaded TikTok video.
    Prefers sidecar captions from fetch_tiktok_video; otherwise extracts audio
    and runs local whisper when available. Pass the same jobId.
  `,
  effect: "idempotent",
  inputSchema: z.object({
    jobIdOrVideoPath: z
      .string()
      .describe("jobId from fetch_tiktok_video, or relative/absolute path to an mp4"),
    language: z
      .string()
      .optional()
      .describe("Optional language hint for whisper (e.g. pt, en). Default: auto"),
  }),
  async execute({ jobIdOrVideoPath, language }, ctx) {
    const { videoPath, jobDir, meta } = await resolveVideoPath(
      ctx.workspaceDir,
      jobIdOrVideoPath,
    );

    const subtitleCandidates = meta?.subtitlePaths?.length
      ? meta.subtitlePaths
      : [];

    for (const subPath of subtitleCandidates) {
      try {
        const raw = await readFile(subPath, "utf8");
        const transcript = parseVttOrSrt(raw);
        if (transcript.length > 0) {
          const out = {
            ok: true,
            source: "captions" as const,
            subtitlePath: path.relative(ctx.workspaceDir, subPath),
            transcript,
            exact: true,
          };
          await writeFile(
            path.join(jobDir, "transcript.json"),
            JSON.stringify(out, null, 2),
            "utf8",
          );
          return {
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            structuredContent: out,
          };
        }
      } catch {
        // try next
      }
    }

    const ffmpeg = await which("ffmpeg");
    if (!ffmpeg) {
      return {
        content: [{ type: "text", text: "ffmpeg missing; cannot extract audio for ASR." }],
        isError: true,
      };
    }

    const hasAudio = await runCommand(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "a",
        "-show_entries",
        "stream=index",
        "-of",
        "csv=p=0",
        videoPath,
      ],
      { timeoutMs: 30_000 },
    );
    const audioPresent = hasAudio.code === 0 && hasAudio.stdout.trim().length > 0;

    if (!audioPresent) {
      const out = {
        ok: true,
        source: "none" as const,
        transcript: "",
        exact: true,
        guidance: [
          "This video has no audio stream (silent / visuals only).",
          "Transcript is empty on purpose — do not invent dialogue.",
          "OCR any on-screen text from the anchor frames.",
        ],
      };
      await writeFile(
        path.join(jobDir, "transcript.json"),
        JSON.stringify(out, null, 2),
        "utf8",
      );
      return {
        content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
        structuredContent: out,
      };
    }

    const wavPath = path.join(jobDir, "audio.wav");
    const audio = await runCommand(
      ffmpeg,
      ["-y", "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", wavPath],
      { timeoutMs: 120_000 },
    );
    if (audio.code !== 0) {
      return {
        content: [
          {
            type: "text",
            text: `Audio extract failed:\n${audio.stderr.slice(-1500)}`,
          },
        ],
        isError: true,
      };
    }

    const whisper = await which("whisper");
    if (whisper) {
      const whisperArgs = [
        wavPath,
        "--model",
        "base",
        "--output_dir",
        jobDir,
        "--output_format",
        "json",
        "--fp16",
        "False",
      ];
      if (language) whisperArgs.push("--language", language);
      const asr = await runCommand(whisper, whisperArgs, { timeoutMs: 600_000 });
      if (asr.code === 0) {
        const jsonPath = path.join(jobDir, "audio.json");
        try {
          const whisperOut = JSON.parse(await readFile(jsonPath, "utf8")) as {
            text?: string;
            segments?: Array<{ start: number; end: number; text: string }>;
          };
          const segments =
            whisperOut.segments?.map((s) => ({
              startSec: s.start,
              endSec: s.end,
              text: s.text.trim(),
            })) ?? [];
          const out = {
            ok: true,
            source: "whisper" as const,
            transcript: (whisperOut.text ?? segments.map((s) => s.text).join(" ")).trim(),
            segments,
            exact: true,
          };
          await writeFile(
            path.join(jobDir, "transcript.json"),
            JSON.stringify(out, null, 2),
            "utf8",
          );
          return {
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            structuredContent: out,
          };
        } catch (err) {
          return {
            content: [
              {
                type: "text",
                text: `whisper ran but output could not be parsed: ${String(err)}`,
              },
            ],
            isError: true,
          };
        }
      }
    }

    const out = {
      ok: true,
      source: "none" as const,
      transcript: "",
      exact: false,
      audioPath: path.relative(ctx.workspaceDir, wavPath),
      guidance: [
        "No captions and no local whisper binary were available.",
        "Read on-screen text from the anchor frame images (OCR).",
        "If speech is present but unreadable, mark [inaudible] / [speech present, ASR unavailable] rather than inventing dialogue.",
        "Never invent lyrics or spoken lines.",
      ],
    };
    await writeFile(path.join(jobDir, "transcript.json"), JSON.stringify(out, null, 2), "utf8");
    return {
      content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
      structuredContent: out,
    };
  },
});
