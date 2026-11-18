# Stage runtime: the three headless CLIs a settings snapshot can name, git, and the write-mode sensor tools.
# Versions are pinned and were at least 14 days old when chosen (2026-11-16).
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ARG CLAUDE_CODE_VERSION=2.1.316
ARG CODEX_VERSION=0.166.0
ARG OPENCODE_VERSION=1.19.5
# The write-mode sensors' tools (type-check, linter). A stage sandbox has no network to install them and a
# checkout usually has no node_modules; a project's own tsc or eslint in node_modules is preferred when present.
ARG TYPESCRIPT_VERSION=5.9.3
ARG ESLINT_VERSION=9.39.1
RUN npm install -g --omit=dev \
      "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
      "@openai/codex@${CODEX_VERSION}" \
      "opencode-ai@${OPENCODE_VERSION}" \
      "typescript@${TYPESCRIPT_VERSION}" \
      "eslint@${ESLINT_VERSION}" \
 && npm cache clean --force

WORKDIR /opt/stage
COPY package.json tcp-forward.mjs egress-proxy.mjs ./

# Claude Code refuses to skip permission prompts as root, so stages run as the image's node user.
ENV HOME=/home/node \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    DISABLE_AUTOUPDATER=1 \
    DISABLE_TELEMETRY=1 \
    OPENCODE_DISABLE_AUTOUPDATE=1 \
    OPENCODE_DISABLE_MODELS_FETCH=1
USER node
