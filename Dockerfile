# ---------- builder: instala tudo (incl. devDeps), compila nativo + TS ----------
FROM node:22-slim AS builder

# python3 + toolchain p/ módulos nativos (bufferutil, utf-8-validate)
RUN apt-get update && apt-get install -y \
    python3 \
    make \
    g++ \
    && ln -s /usr/bin/python3 /usr/bin/python \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY src ./src
COPY tsconfig.json ./
COPY scripts ./scripts

RUN npm run build && ls -la dist/ \
    && npm prune --omit=dev

# ---------- runtime: node_modules já compilado + dist ----------
FROM node:22-slim

# GramJS precisa de python em runtime (crypto)
RUN apt-get update && apt-get install -y \
    python3 \
    curl \
    && ln -s /usr/bin/python3 /usr/bin/python \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/package.json ./package.json

CMD ["node", "dist/main.js"]
