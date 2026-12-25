import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { registerAdminStaticRoutes, resolveStaticPublicRoot } from '../src/routes/admin-static.js';

let previousCwd: string;
let tempDir: string;

function writePublicFile(relativePath: string, content: string): void {
  const path = join(tempDir, 'public', ...relativePath.split('/'));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

describe('admin static route coverage', () => {
  beforeEach(() => {
    previousCwd = process.cwd();
    tempDir = mkdtempSync(join(tmpdir(), 'bili-pet-static-'));
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(previousCwd);
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('serves companion slash index, static aliases, and binary fallback content type', async () => {
    writePublicFile('companion/index.html', '<main>Companion Shell</main>');
    writePublicFile('companion/assets/app.js', 'window.__companion = true;');
    writePublicFile('admin/assets/app.css', 'body { color: red; }');
    writePublicFile('admin/assets/payload.bin', 'raw-bytes');

    const app = Fastify();
    registerAdminStaticRoutes(app);

    const companionIndex = await app.inject({ method: 'GET', url: '/companion/' });
    const companionScript = await app.inject({ method: 'GET', url: '/static/companion/assets/app.js' });
    const companionAssetAlias = await app.inject({ method: 'GET', url: '/companion/assets/app.js' });
    const adminStylesheet = await app.inject({ method: 'GET', url: '/static/admin/assets/app.css' });
    const binaryAsset = await app.inject({ method: 'GET', url: '/admin/assets/payload.bin' });

    expect(companionIndex.statusCode).toBe(200);
    expect(companionIndex.headers['content-type']).toContain('text/html');
    expect(companionIndex.body).toContain('Companion Shell');
    expect(companionScript.statusCode).toBe(200);
    expect(companionScript.headers['content-type']).toContain('application/javascript');
    expect(companionScript.body).toBe('window.__companion = true;');
    expect(companionAssetAlias.statusCode).toBe(200);
    expect(companionAssetAlias.headers['content-type']).toContain('application/javascript');
    expect(companionAssetAlias.body).toBe('window.__companion = true;');
    expect(adminStylesheet.statusCode).toBe(200);
    expect(adminStylesheet.headers['content-type']).toContain('text/css');
    expect(adminStylesheet.body).toBe('body { color: red; }');
    expect(binaryAsset.statusCode).toBe(200);
    expect(binaryAsset.headers['content-type']).toContain('application/octet-stream');
    expect(binaryAsset.body).toBe('raw-bytes');

    await app.close();
  });

  it('returns surface-specific 404 payloads for missing indexes and assets', async () => {
    const app = Fastify();
    registerAdminStaticRoutes(app);

    const missingAdmin = await app.inject({ method: 'GET', url: '/admin' });
    const missingCompanion = await app.inject({ method: 'GET', url: '/companion' });
    const missingAsset = await app.inject({ method: 'GET', url: '/assets/missing.css' });

    expect(missingAdmin.statusCode).toBe(404);
    expect(missingAdmin.json()).toEqual({ error: 'Admin SPA not found' });
    expect(missingCompanion.statusCode).toBe(404);
    expect(missingCompanion.json()).toEqual({ error: 'Companion SPA not found' });
    expect(missingAsset.statusCode).toBe(404);
    expect(missingAsset.json()).toEqual({ error: 'Asset not found' });

    await app.close();
  });

  it('serves admin slash, SPA deep-link fallback, and extended static MIME types', async () => {
    writePublicFile('admin/index.html', '<div id="root">Admin SPA</div>');
    writePublicFile('admin/assets/icon.svg', '<svg></svg>');
    writePublicFile('admin/assets/font.woff2', 'woff2-bytes');
    writePublicFile('admin/assets/manifest.json', '{"name":"admin"}');

    const app = Fastify();
    registerAdminStaticRoutes(app);

    const adminSlash = await app.inject({ method: 'GET', url: '/admin/' });
    const adminDeepLink = await app.inject({ method: 'GET', url: '/admin/jobs' });
    const svgAsset = await app.inject({ method: 'GET', url: '/admin/assets/icon.svg' });
    const fontAsset = await app.inject({ method: 'GET', url: '/admin/assets/font.woff2' });
    const jsonAsset = await app.inject({ method: 'GET', url: '/admin/assets/manifest.json' });

    expect(adminSlash.statusCode).toBe(200);
    expect(adminSlash.headers['content-type']).toContain('text/html');
    expect(adminSlash.headers['cache-control']).toBe('no-cache');
    expect(adminDeepLink.statusCode).toBe(200);
    expect(adminDeepLink.headers['cache-control']).toBe('no-cache');
    expect(adminDeepLink.body).toContain('Admin SPA');
    expect(svgAsset.statusCode).toBe(200);
    expect(svgAsset.headers['content-type']).toContain('image/svg+xml');
    expect(svgAsset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(fontAsset.statusCode).toBe(200);
    expect(fontAsset.headers['content-type']).toContain('font/woff2');
    expect(fontAsset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(jsonAsset.statusCode).toBe(200);
    expect(jsonAsset.headers['content-type']).toContain('application/json');
    expect(jsonAsset.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    await app.close();
  });

  it('sets no-cache on companion HTML, immutable cache on /assets/*, and decouples default root via import.meta.url', async () => {
    writePublicFile('companion/index.html', '<main>Companion Cache Test</main>');
    writePublicFile('admin/assets/index-abc123.js', 'export const ok = true;');
    writePublicFile('companion/assets/style-def456.css', 'body {}');

    const explicitRoot = join(tempDir, 'public');
    const app = Fastify();
    registerAdminStaticRoutes(app, { publicRoot: explicitRoot });

    const companionHtml = await app.inject({ method: 'GET', url: '/companion' });
    const adminAsset = await app.inject({ method: 'GET', url: '/assets/index-abc123.js' });
    const companionAsset = await app.inject({ method: 'GET', url: '/companion/assets/style-def456.css' });

    expect(companionHtml.statusCode).toBe(200);
    expect(companionHtml.headers['cache-control']).toBe('no-cache');
    expect(adminAsset.statusCode).toBe(200);
    expect(adminAsset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(companionAsset.statusCode).toBe(200);
    expect(companionAsset.headers['cache-control']).toBe('public, max-age=31536000, immutable');

    await app.close();

    // 当未切换 cwd 且模块相对 public 存在时，优先使用相对 import.meta.url 的路径而非 cwd
    const resolvedFromModule = resolveStaticPublicRoot({
      modulePublicRoot: explicitRoot,
      cwd: '/unrelated/working/dir',
      initialCwd: '/unrelated/working/dir',
    });
    expect(resolvedFromModule).toBe(explicitRoot);

    // 当模块相对 public 不存在时，安全回退到 cwd/public
    const missingModuleRoot = join(tempDir, 'missing-module-public');
    const fallbackToCwd = resolveStaticPublicRoot({
      modulePublicRoot: missingModuleRoot,
      cwd: tempDir,
      initialCwd: tempDir,
    });
    expect(fallbackToCwd).toBe(join(tempDir, 'public'));
  });
});
