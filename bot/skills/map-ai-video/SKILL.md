---
description: Use when the user pastes a TikTok link or asks to map an AI image-to-video into a storyboard with anchor frames, context, and exact transcript.
---

# Mapear vídeo IA (TikTok → storyboard)

## Objetivo

Separar o vídeo nas **imagens âncora** (keyframes de scene-change típicos de image→vídeo), mais contexto criativo e transcrição, para o usuário remodelar o workflow.

## Pipeline obrigatório

1. `fetch_tiktok_video` → guarde `jobId`
2. `extract_anchor_frames` com `jobId` (ajuste `sceneThreshold` só se vier poucos/muitos frames)
3. `transcribe_video` com `jobId`
4. Escreva o relatório abaixo **sem pular seções**

## Relatório final (sempre nesta ordem)

### 1. Resumo do vídeo
- Título / autor (se houver)
- Duração
- Tema em 1–2 frases
- Estilo visual (câmera, iluminação, estética)

### 2. Storyboard — imagens âncora
Para cada âncora retornada pela tool:

```
## Âncora N — t=Xs
- Arquivo: …
- O que aparece: (sujeito, pose, roupa, cenário, props)
- Texto na tela: (exato ou "nenhum")
- Movimento / animação sugerida (image→vídeo): …
- Prompt-seed sugerido (EN, 1 bloco, fiel ao frame): …
```

Conte quantas âncoras existem no total no topo desta seção.

### 3. Transcrição exata
- Cole o texto retornado pela tool.
- Se `exact: false` ou vazio: declare a lacuna; OCR só do que estiver legível nos frames; marque `[inaudível]` quando houver fala sem ASR.

### 4. Contexto para remodelar
- Ordem das âncoras e ritmo aproximado entre cortes
- Continuidade (mesmo personagem? mesmo cenário?)
- Áudio: fala / música / SFX / silêncio
- Checklist de recriação: modelo image→vídeo, quantas seeds, duração por shot, aspect ratio vertical 9:16 se for TikTok

## Regras

- Não invente diálogo, letra de música ou detalhes que as tools/frames não sustentam.
- Trate cada âncora como candidata a uma geração image→vídeo, não como frame aleatório.
- Se o usuário pedir só uma parte (ex.: só storyboard), entregue só essa parte, ainda baseada nas tools.
