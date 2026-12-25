# Build context must be the repository root.
# Example: docker build -f backend-ts/Dockerfile -t bilibili-pet-backend:latest .

# Stage 0: Build frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /app
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
ENV BUILD_OUT_DIR=/app/dist
RUN npm run build

# Stage 0b: Build companion surface
FROM node:22-alpine AS companion-builder
WORKDIR /app
COPY pet-companion-web/package*.json ./
RUN npm ci
COPY pet-companion-web/ ./
ENV BUILD_OUT_DIR=/app/dist
ENV BUILD_BASE=/companion/
RUN npm run build

# Stage 1: Build backend
FROM node:22-alpine AS builder
WORKDIR /app
COPY backend-ts/package*.json ./
COPY backend-ts/prisma ./prisma/
RUN npm ci
COPY backend-ts/ ./
RUN npx prisma generate
RUN npm run build

# Stage 1b: Prune devDependencies while keeping lockfile-pinned Prisma CLI
# required by the shared migrate container (`npm run prisma:migrate:prod`).
FROM builder AS prod-deps
WORKDIR /app
RUN node -e "const fs=require('node:fs'); const pkg=JSON.parse(fs.readFileSync('package.json','utf8')); pkg.dependencies={...pkg.dependencies, prisma: pkg.devDependencies.prisma}; delete pkg.devDependencies.prisma; fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2));" \
  && npm prune --omit=dev --offline --ignore-scripts --no-audit --no-fund \
  && npm cache clean --force

# Production stage
FROM node:22-alpine AS runner
WORKDIR /app
RUN apk add --no-cache dumb-init
RUN addgroup -g 1001 -S nodejs
RUN adduser -S nodejs -u 1001
COPY backend-ts/package*.json ./
COPY backend-ts/prisma ./prisma/
COPY backend-ts/prisma.config.ts ./prisma.config.ts
COPY backend-ts/scripts ./scripts
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/dist ./dist
COPY --from=frontend-builder /app/dist ./public/admin
COPY --from=companion-builder /app/dist ./public/companion
COPY config ./config
RUN mkdir -p /app/data /app/.runtime && chown -R nodejs:nodejs /app/data /app/.runtime
ENV NODE_ENV=production
ENV PORT=3000
USER nodejs
# HEALTHCHECK is defined per-role in docker-compose.*.yml (api -> :3000/health,
# worker -> :3100/healthz) because this single image serves both roles with
# different listen ports — a single Dockerfile HEALTHCHECK would probe the wrong
# port for one of them.
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/index.js"]
