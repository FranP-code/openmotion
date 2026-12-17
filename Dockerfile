# Production image: OpenMotion server + built Studio + the in-app AI agent, on port 8096.
# Same recipe as deploy/Dockerfile (Node per scripts/runtime-lock.json, system Chromium/FFmpeg),
# configured for a reverse-proxied deployment. Build: docker build -t openmotion:local .
ARG NODE_VERSION=26.11.1

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Family deployment: hide studios/providers that need accounts or media APIs (see studio/src/motion/managed.ts).
ENV VITE_OM_MANAGED=1
RUN npm run build:studio

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates chromium ffmpeg fonts-noto-cjk fonts-noto-color-emoji fonts-dejavu-core tini \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY . .
COPY --from=build /app/studio/build ./studio/build
COPY --from=build /app/web/inline-video.html ./web/inline-video.html
COPY --from=build /app/mcp-ui/template-recommendations/build ./mcp-ui/template-recommendations/build

# PORT is the public Studio port; the internal editor sidecar uses PORT+1 inside the container.
# ALLOWED_HOSTS lists the extra Host names (besides loopback) the Studio answers to.
# LLM_BASE_URL / LLM_API_KEY / LLM_MODEL / LLM_MODEL_FALLBACK configure the in-app agent.
ENV PORT=8096 \
    MOTION_BIND_HOST=0.0.0.0 \
    MOTION_DATA_DIR=/data \
    DO_NOT_TRACK=1 \
    HYPERFRAMES_BROWSER_PATH=/usr/bin/chromium \
    HYPERFRAMES_FFMPEG_PATH=/usr/bin/ffmpeg \
    HYPERFRAMES_FFPROBE_PATH=/usr/bin/ffprobe
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8096
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["tini", "--"]
CMD ["node", "--experimental-strip-types", "server.ts"]
