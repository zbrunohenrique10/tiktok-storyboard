# Custom runtime for Cursor-managed hosting (ffmpeg + yt-dlp).
# Build: docker build -t tiktok-storyboard-runtime .
# Push:  npx @grok/agent-sdk@0.7.6 image push tiktok-storyboard-runtime --name tiktok-storyboard-runtime
# Then set hosting.image = "tiktok-storyboard-runtime" in bot/agent.ts and redeploy.
FROM node:22.14-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates \
  && pip3 install --no-cache-dir --break-system-packages yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
