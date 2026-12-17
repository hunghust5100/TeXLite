# ---- Stage 1: Build Frontend ----
FROM node:24-bookworm-slim AS client-build
WORKDIR /app/client
ENV NODE_OPTIONS="--max-old-space-size=768"
COPY client/package*.json ./
RUN npm ci --no-audit --no-fund
COPY client/ ./
RUN npm run build

# ---- Stage 2: Build Backend ----
FROM node:24-bookworm-slim AS server-build
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --no-audit --no-fund
COPY server/ ./
RUN npm run build && npm prune --omit=dev

# ---- Stage 3: Runtime (Node 24 + Optimized Vietnamese TeX Live) ----
FROM node:24-bookworm-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    texlive-xetex \
    texlive-luatex \
    texlive-latex-recommended \
    texlive-latex-extra \
    texlive-fonts-recommended \
    texlive-bibtex-extra \
    texlive-lang-other \
    texlive-science \
    texlive-pictures \
    latexmk \
    biber \
    fonts-liberation \
    fonts-dejavu \
    fonts-noto-core \
    fonts-cmu \
    fonts-texgyre \
    fontconfig \
    ca-certificates \
  && fc-cache -fv \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

WORKDIR /app

COPY --from=server-build /app/server/package.json ./server/package.json
COPY --from=server-build /app/server/node_modules ./server/node_modules
COPY --from=server-build /app/server/dist ./server/dist
COPY --from=client-build /app/client/dist ./client/dist

RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data
ENV CLIENT_DIST_DIR=/app/client/dist

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/dist/index.js"]
