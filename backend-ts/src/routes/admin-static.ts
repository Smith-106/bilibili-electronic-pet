import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply } from 'fastify';

const INITIAL_CWD = process.cwd();
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MODULE_PUBLIC_ROOT = path.resolve(MODULE_DIR, '..', '..', 'public');

const HTML_CACHE_CONTROL = 'no-cache';
const IMMUTABLE_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';

const STATIC_MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

export interface AdminStaticRouteOptions {
  /** 可选覆盖静态资源根目录（默认为相对 import.meta.url 的 backend-ts/public） */
  publicRoot?: string;
}

function resolveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
}

function resolveCacheControl(relativePath: string, filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') {
    return HTML_CACHE_CONTROL;
  }
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.startsWith('assets/')) {
    return IMMUTABLE_ASSET_CACHE_CONTROL;
  }
  return null;
}

/**
 * 解析静态产物 `public` 根目录：
 * - 显式传入 `publicRoot` 时直接使用；
 * - 若调用方在运行期通过 `process.chdir()` 主动切换过工作目录（如单测隔离临时目录），尊重当前 `process.cwd()/public`；
 * - 正常服务启动默认优先使用相对 `import.meta.url` 的 `backend-ts/public`，不存在时安全回退到 `process.cwd()/public`。
 */
export function resolveStaticPublicRoot(options: {
  publicRoot?: string;
  modulePublicRoot?: string;
  cwd?: string;
  initialCwd?: string;
} = {}): string {
  if (options.publicRoot) {
    return path.resolve(options.publicRoot);
  }
  const cwd = options.cwd ?? process.cwd();
  const initialCwd = options.initialCwd ?? INITIAL_CWD;
  const cwdPublic = path.resolve(cwd, 'public');
  if (cwd !== initialCwd) {
    return cwdPublic;
  }
  const modulePublic = path.resolve(options.modulePublicRoot ?? MODULE_PUBLIC_ROOT);
  if (existsSync(modulePublic)) {
    return modulePublic;
  }
  return cwdPublic;
}

async function serveStaticAsset(
  reply: FastifyReply,
  publicRoot: string,
  surface: 'admin' | 'companion',
  relativePath: string,
) {
  const root = path.resolve(publicRoot, surface);
  const assetPath = path.resolve(root, ...relativePath.split('/').filter(Boolean));
  // path containment guard: reject any traversal that escapes the public/<surface> root (CWE-22)
  if (assetPath !== root && !assetPath.startsWith(root + path.sep)) {
    return reply.code(404).send({ error: 'Asset not found' });
  }
  try {
    const content = await fs.readFile(assetPath);
    const cacheControl = resolveCacheControl(relativePath, assetPath);
    if (cacheControl) {
      reply.header('Cache-Control', cacheControl);
    }
    return reply.type(resolveMimeType(assetPath)).send(content);
  } catch {
    return reply.code(404).send({ error: 'Asset not found' });
  }
}

async function serveStaticIndex(
  reply: FastifyReply,
  publicRoot: string,
  surface: 'admin' | 'companion',
  notFoundMessage: string,
) {
  const indexPath = path.join(publicRoot, surface, 'index.html');
  try {
    const html = await fs.readFile(indexPath, 'utf-8');
    return reply
      .header('Cache-Control', HTML_CACHE_CONTROL)
      .type('text/html; charset=utf-8')
      .send(html);
  } catch {
    return reply.code(404).send({ error: notFoundMessage });
  }
}

export function registerAdminStaticRoutes(app: FastifyInstance, options: AdminStaticRouteOptions = {}): void {
  const getPublicRoot = () => resolveStaticPublicRoot({ publicRoot: options.publicRoot });

  app.get('/admin', async (_request, reply) => {
    return serveStaticIndex(reply, getPublicRoot(), 'admin', 'Admin SPA not found');
  });

  app.get('/admin/', async (_request, reply) => {
    return serveStaticIndex(reply, getPublicRoot(), 'admin', 'Admin SPA not found');
  });

  app.get('/admin/assets/*', async (request, reply) =>
    serveStaticAsset(reply, getPublicRoot(), 'admin', `assets/${(request.params as Record<string, string>)['*']}`),
  );

  app.get('/admin/*', async (request, reply) => {
    const relativePath = (request.params as Record<string, string>)['*'] || '';
    // File-extension paths that aren't SPA routes should resolve as static assets (404 if missing)
    if (path.extname(relativePath)) {
      return serveStaticAsset(reply, getPublicRoot(), 'admin', relativePath);
    }
    return serveStaticIndex(reply, getPublicRoot(), 'admin', 'Admin SPA not found');
  });

  app.get('/assets/*', async (request, reply) =>
    serveStaticAsset(reply, getPublicRoot(), 'admin', `assets/${(request.params as Record<string, string>)['*']}`),
  );

  app.get('/static/admin/*', async (request, reply) => {
    const relativePath = (request.params as Record<string, string>)['*'];
    return serveStaticAsset(reply, getPublicRoot(), 'admin', relativePath);
  });

  app.get('/companion', async (_request, reply) => {
    return serveStaticIndex(reply, getPublicRoot(), 'companion', 'Companion SPA not found');
  });

  app.get('/companion/', async (_request, reply) => {
    return serveStaticIndex(reply, getPublicRoot(), 'companion', 'Companion SPA not found');
  });

  app.get('/companion/assets/*', async (request, reply) =>
    serveStaticAsset(reply, getPublicRoot(), 'companion', `assets/${(request.params as Record<string, string>)['*']}`),
  );

  app.get('/static/companion/*', async (request, reply) => {
    const relativePath = (request.params as Record<string, string>)['*'];
    return serveStaticAsset(reply, getPublicRoot(), 'companion', relativePath);
  });
}
