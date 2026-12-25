FROM node:22-alpine AS builder
WORKDIR /workspace
COPY sidecar-kit/package*.json ./sidecar-kit/
RUN npm --prefix sidecar-kit ci
COPY sidecar-kit ./sidecar-kit
RUN npm --prefix sidecar-kit run build

COPY douyin-sidecar/package*.json ./douyin-sidecar/
RUN npm --prefix douyin-sidecar ci
COPY douyin-sidecar ./douyin-sidecar
RUN npm --prefix douyin-sidecar run build

FROM node:22-alpine AS runner
WORKDIR /workspace
RUN apk add --no-cache dumb-init
COPY --from=builder --chown=node:node /workspace/sidecar-kit/package.json ./sidecar-kit/package.json
COPY --from=builder --chown=node:node /workspace/sidecar-kit/dist ./sidecar-kit/dist
COPY --chown=node:node douyin-sidecar/package*.json ./douyin-sidecar/
RUN npm --prefix douyin-sidecar ci --omit=dev && npm cache clean --force && chown -R node:node /workspace
COPY --from=builder --chown=node:node /workspace/douyin-sidecar/dist ./douyin-sidecar/dist
WORKDIR /workspace/douyin-sidecar
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz', (r) => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/index.js"]
