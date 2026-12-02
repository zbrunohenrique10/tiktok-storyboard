import { defineAgent } from "@grok/agent-sdk";

export default defineAgent({
  name: "tiktok-storyboard",
  description:
    "Cola um link do TikTok e recebe storyboard de imagens âncora (image→vídeo), contexto e transcrição exata.",
  model: {
    id: "grok-4.7",
    params: [
      { id: "reasoning_effort", value: "high" },
      { id: "fast", value: "true" },
    ],
  },
  hosting: {
    // TikTok + CDNs usados pelo yt-dlp. Ajuste se o download falhar por host novo.
    egressDomains: [
      "tiktok.com",
      "*.tiktok.com",
      "vm.tiktok.com",
      "vt.tiktok.com",
      "*.tiktokv.com",
      "*.tiktokcdn.com",
      "*.tiktokcdn-us.com",
      "*.musical.ly",
      "*.byteoversea.com",
      "*.ibyteimg.com",
    ],
  },
});
