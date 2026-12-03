FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    binutils \
    binwalk \
    bubblewrap \
    build-essential \
    bzip2 \
    ca-certificates \
    curl \
    file \
    john \
    jq \
    libimage-exiftool-perl \
    p7zip-full \
    pngcheck \
    poppler-utils \
    python3 \
    python3-cryptodome \
    qpdf \
    ruby \
    ruby-dev \
    sleuthkit \
    sox \
    sqlite3 \
    steghide \
    tshark \
    unrar-free \
    unzip \
    upx-ucl \
    xxd \
    xz-utils \
    zbar-tools \
  && gem install zsteg --no-document \
  && rm -rf /var/lib/apt/lists/* /var/lib/gems/*/cache

WORKDIR /app
RUN chown -R node:node /app

USER node

COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node client/package.json ./client/package.json
COPY --chown=node:node server/package.json ./server/package.json

RUN npm ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund \
  && npm_major="$(npm --version | cut -d. -f1)" \
  && if [ "${npm_major}" -ge 12 ] 2>/dev/null; then \
       (npm install-scripts approve node-pty esbuild || true); \
       npm rebuild --allow-scripts=esbuild,node-pty --ignore-scripts=false esbuild; \
       npm rebuild --allow-scripts=esbuild,node-pty --ignore-scripts=false node-pty || true; \
     else \
       npm rebuild --ignore-scripts=false esbuild; \
       npm rebuild --ignore-scripts=false node-pty || true; \
     fi

COPY --chown=node:node . .

RUN bash ./scripts/setup-vm.sh --cyberchef-only \
  && npm run build

ENV NODE_ENV=production \
    ANVIL_DOCKER_BRIDGE=1 \
    ANVIL_SERVER_PORT=4173 \
    ANVIL_UI_PORT=5173

EXPOSE 5173 4173

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4173/api/bootstrap').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["node", "scripts/docker-entrypoint.mjs"]
