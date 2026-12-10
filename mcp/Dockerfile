# MCP del video maker en modo HTTP (para n8n). Contexto de build: esta carpeta (mcp/).
#   docker build -t video-maker-mcp ./mcp
FROM node:20-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

# Lo que baja de WhatsApp queda acá; no hace falta que sea persistente.
ENV VIDEO_MAKER_OUT=/tmp/video-maker-mcp \
    MCP_HTTP_PORT=3333
RUN mkdir -p /tmp/video-maker-mcp && chown node:node /tmp/video-maker-mcp

USER node
EXPOSE 3333

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD node -e "fetch('http://localhost:'+process.env.MCP_HTTP_PORT+'/salud').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npx", "tsx", "src/index.ts"]
