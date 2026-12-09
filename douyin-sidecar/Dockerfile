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
COPY --from=builder /workspace/sidecar-kit/package.json ./sidecar-kit/package.json
COPY --from=builder /workspace/sidecar-kit/dist ./sidecar-kit/dist
COPY douyin-sidecar/package*.json ./douyin-sidecar/
RUN npm --prefix douyin-sidecar ci --omit=dev && npm cache clean --force
COPY --from=builder /workspace/douyin-sidecar/dist ./douyin-sidecar/dist
WORKDIR /workspace/douyin-sidecar
ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080
CMD ["node", "dist/index.js"]
