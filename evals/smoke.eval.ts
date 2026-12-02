import { defineEval } from "@grok/agent-sdk/evals";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
);

export default defineEval({
  tags: ["smoke"],
  description:
    "With a local fixture video in the workspace, the agent extracts anchor frames.",
  async test(t) {
    await t.send(
      "Extraia as imagens âncora do vídeo sample-scenes.mp4. Não baixe TikTok. Use a tool extract_anchor_frames com jobIdOrVideoPath=sample-scenes.mp4.",
      { workspaceDir: fixturesDir },
    );
    t.succeeded();
    t.calledTool("extract_anchor_frames");
  },
});
