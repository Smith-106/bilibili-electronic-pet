import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';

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

function resolveMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
}

async function serveStaticAsset(reply: FastifyReply, surface: 'admin' | 'companion', relativePath: string) {
  const root = path.resolve(process.cwd(), 'public', surface);
  const assetPath = path.resolve(root, ...relativePath.split('/').filter(Boolean));
  // path containment guard: reject any traversal that escapes the public/<surface> root (CWE-22)
  if (assetPath !== root && !assetPath.startsWith(root + path.sep)) {
    return reply.code(404).send({ error: 'Asset not found' });
  }
  try {
    const content = await fs.readFile(assetPath);
    return reply.type(resolveMimeType(assetPath)).send(content);
  } catch {
    return reply.code(404).send({ error: 'Asset not found' });
  }
}

async function serveStaticIndex(reply: FastifyReply, surface: 'admin' | 'companion', notFoundMessage: string) {
  const indexPath = path.join(process.cwd(), 'public', surface, 'index.html');
  try {
    const html = await fs.readFile(indexPath, 'utf-8');
    return reply.type('text/html; charset=utf-8').send(html);
  } catch {
    return reply.code(404).send({ error: notFoundMessage });
  }
}

export function registerAdminStaticRoutes(app: FastifyInstance): void {
  app.get('/admin', async (_request, reply) => {
    return serveStaticIndex(reply, 'admin', 'Admin SPA not found');
  });

  app.get('/admin/', async (_request, reply) => {
    return serveStaticIndex(reply, 'admin', 'Admin SPA not found');
  });

  app.get('/admin/assets/*', async (request, reply) =>
    serveStaticAsset(reply, 'admin', `assets/${(request.params as Record<string, string>)['*']}`),
  );

  app.get('/admin/*', async (request, reply) => {
    const relativePath = (request.params as Record<string, string>)['*'] || '';
    // File-extension paths that aren't SPA routes should resolve as static assets (404 if missing)
    if (path.extname(relativePath)) {
      return serveStaticAsset(reply, 'admin', relativePath);
    }
    return serveStaticIndex(reply, 'admin', 'Admin SPA not found');
  });

  app.get('/assets/*', async (request, reply) =>
    serveStaticAsset(reply, 'admin', `assets/${(request.params as Record<string, string>)['*']}`),
  );

  app.get('/static/admin/*', async (request, reply) => {
    const relativePath = (request.params as Record<string, string>)['*'];
    return serveStaticAsset(reply, 'admin', relativePath);
  });

  app.get('/companion', async (_request, reply) => {
    return serveStaticIndex(reply, 'companion', 'Companion SPA not found');
  });

  app.get('/companion/', async (_request, reply) => {
    return serveStaticIndex(reply, 'companion', 'Companion SPA not found');
  });

  app.get('/companion/assets/*', async (request, reply) =>
    serveStaticAsset(reply, 'companion', `assets/${(request.params as Record<string, string>)['*']}`),
  );

  app.get('/static/companion/*', async (request, reply) => {
    const relativePath = (request.params as Record<string, string>)['*'];
    return serveStaticAsset(reply, 'companion', relativePath);
  });
}
