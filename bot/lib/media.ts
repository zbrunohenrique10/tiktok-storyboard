import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

export type RunResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export async function runCommand(
  cmd: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<RunResult> {
  const timeoutMs = opts?.timeoutMs ?? 180_000;
  return await new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts?.cwd,
      env: { ...process.env, ...opts?.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH ?? ""}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export async function which(bin: string): Promise<string | null> {
  const result = await runCommand("bash", ["-lc", `command -v ${bin}`], {
    timeoutMs: 10_000,
  });
  const found = result.stdout.trim();
  return result.code === 0 && found.length > 0 ? found : null;
}

export function jobIdFromUrl(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 16);
}

export function isTikTokUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    return (
      host === "tiktok.com" ||
      host.endsWith(".tiktok.com") ||
      host === "vm.tiktok.com" ||
      host === "vt.tiktok.com"
    );
  } catch {
    return false;
  }
}

export type VideoMeta = {
  jobId: string;
  sourceUrl: string;
  videoPath: string;
  title?: string;
  durationSec?: number;
  description?: string;
  uploader?: string;
  subtitlePaths: string[];
};

export async function ensureJobDir(workspaceDir: string, jobId: string): Promise<string> {
  const dir = path.join(workspaceDir, "media", jobId);
  await mkdir(dir, { recursive: true });
  return dir;
}

export async function writeMeta(dir: string, meta: VideoMeta): Promise<void> {
  await writeFile(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
}

export async function readMeta(dir: string): Promise<VideoMeta | null> {
  try {
    const raw = await readFile(path.join(dir, "meta.json"), "utf8");
    return JSON.parse(raw) as VideoMeta;
  } catch {
    return null;
  }
}

export async function resolveVideoPath(
  workspaceDir: string,
  videoPathOrJobId: string,
): Promise<{ videoPath: string; jobDir: string; meta: VideoMeta | null }> {
  const abs = path.isAbsolute(videoPathOrJobId)
    ? videoPathOrJobId
    : path.join(workspaceDir, videoPathOrJobId);

  try {
    await access(abs);
    const jobDir = path.dirname(abs);
    const meta = await readMeta(jobDir);
    return { videoPath: abs, jobDir, meta };
  } catch {
    // treat as jobId
  }

  const jobDir = path.join(workspaceDir, "media", videoPathOrJobId);
  const meta = await readMeta(jobDir);
  if (meta?.videoPath) {
    await access(meta.videoPath);
    return { videoPath: meta.videoPath, jobDir, meta };
  }

  const entries = await readdir(jobDir).catch(() => [] as string[]);
  const video = entries.find((f) => /\.(mp4|webm|mov|mkv)$/i.test(f));
  if (!video) {
    throw new Error(`Video not found for "${videoPathOrJobId}". Run fetch_tiktok_video first.`);
  }
  const videoPath = path.join(jobDir, video);
  return { videoPath, jobDir, meta };
}

export async function probeDurationSec(videoPath: string): Promise<number | undefined> {
  const result = await runCommand("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "csv=p=0",
    videoPath,
  ]);
  if (result.code !== 0) return undefined;
  const n = Number.parseFloat(result.stdout.trim());
  return Number.isFinite(n) ? n : undefined;
}

export function parseVttOrSrt(raw: string): string {
  const lines = raw.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t === "WEBVTT") continue;
    if (/^\d+$/.test(t)) continue;
    if (/-->/.test(t)) continue;
    if (/^NOTE\b/.test(t)) continue;
    if (/^STYLE\b/.test(t)) continue;
    out.push(t.replace(/<[^>]+>/g, ""));
  }
  // de-dupe consecutive identical cue text
  const deduped: string[] = [];
  for (const line of out) {
    if (deduped[deduped.length - 1] === line) continue;
    deduped.push(line);
  }
  return deduped.join("\n").trim();
}
