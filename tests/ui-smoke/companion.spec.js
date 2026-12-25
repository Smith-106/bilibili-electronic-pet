import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const backendPublicRoot = path.resolve(repoRoot, 'backend-ts/public');
const companionBundleIndex = path.resolve(backendPublicRoot, 'companion/index.html');
const adminStaticDistModule = path.resolve(repoRoot, 'backend-ts/dist/routes/admin-static.js');

const companionStateV2 = {
  version: 'v2',
  snapshot: {
    profile: {
      petName: 'Mochi',
      species: 'Doro',
      archetype: 'Gentle Companion',
    },
    relationship: {
      level: 'Growing',
      note: 'Browser smoke relationship note',
    },
    progress: {
      stage: 'starter',
      progressLabel: 'Starter loop',
      nextMilestone: 'Next smoke milestone',
    },
    needs: [
      { key: 'energy', label: 'Energy', value: '76%' },
      { key: 'hunger', label: 'Hunger', value: '82%' },
    ],
    proactiveSignals: [
      {
        key: 'pulse',
        label: 'Pulse check',
        detail: 'Browser smoke proactive ritual',
      },
    ],
  },
  companion: {
    petName: 'Mochi',
    statusLine: 'Browser smoke companion status',
    loopMode: 'Backend V2',
    lastCheckIn: '2026-04-10 03:30',
    adapterLabel: 'Backend V2',
    loopHint: 'Browser smoke loop hint',
    mood: {
      label: 'Curious',
      note: 'Browser smoke mood note',
    },
    memoryTitle: 'Browser smoke memory',
    memorySummary: 'Browser smoke memory summary',
    vitals: [
      { label: 'Energy', value: '76%' },
      { label: 'Bond', value: 'Growing' },
    ],
    recentSignals: ['Browser smoke signal'],
    recentInteractions: [
      {
        kind: 'pat',
        title: 'Browser smoke pat',
        detail: 'Browser smoke interaction detail',
        timestamp: '2026-04-10T03:30:00.000Z',
        source: 'Backend V2',
      },
      {
        kind: 'signal',
        title: 'Browser smoke signal',
        detail: 'Browser smoke signal detail',
        timestamp: '2026-04-10T03:31:00.000Z',
        source: 'Backend V2',
      },
    ],
  },
};

async function installCompanionRoutes(page, { stateStatus = 200, stateBody = companionStateV2 } = {}) {
  const recordedActions = [];

  await page.addInitScript(() => {
    window.sessionStorage.setItem('admin_session_token', 'ui-smoke-session');
  });

  await page.route('**/companion/state-v2', (route) =>
    route.fulfill({
      status: stateStatus,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(stateBody),
    }),
  );

  await page.route('**/companion/actions', async (route) => {
    const payload = route.request().postDataJSON?.() ?? {};
    recordedActions.push(payload);
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ok: true,
        action: payload.action ?? 'pat',
        item_key: `smoke-${recordedActions.length}`,
      }),
    });
  });

  return recordedActions;
}

test('companion V2 surface renders Live link and submits pat, feed, and wake actions', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const recordedActions = await installCompanionRoutes(page);
  await page.goto('/');

  await expect(page.locator('[data-surface="pet-companion"]')).toBeVisible();
  await expect(page.locator('#companion-name')).toHaveText('Mochi');
  await expect(page.locator('[data-role="content"]')).toContainText('Live link');
  await expect(page.locator('[data-role="content"]')).toContainText('Starter loop');
  await expect(page.locator('[data-role="content"]')).toContainText('Browser smoke proactive ritual');
  await expect(page.locator('[data-role="content"]')).toContainText('Browser smoke companion status');
  await expect(page.locator('[data-role="content"]')).toContainText('Browser smoke interaction detail');
  await expect(page.locator('[data-role="adapter-status"]')).not.toHaveClass(/is-degraded/);
  await expect(page.locator('.panel-degraded')).toHaveCount(0);

  // Submit pat with a note, then feed and wake
  await page.locator('[data-role="action-note"]').fill('Gentle smoke pat');
  await page.locator('[data-role="action-buttons"] [data-action="pat"]').click();
  await expect(page.locator('[data-role="action-note-status-label"]')).toBeVisible();
  await expect.poll(() => recordedActions.length).toBe(1);
  expect(recordedActions[0]).toEqual({ action: 'pat', note: 'Gentle smoke pat' });

  await page.locator('[data-role="action-buttons"] [data-action="feed"]').click();
  await expect.poll(() => recordedActions.length).toBe(2);
  expect(recordedActions[1].action).toBe('feed');

  await page.locator('[data-role="action-buttons"] [data-action="wake"]').click();
  await expect.poll(() => recordedActions.length).toBe(3);
  expect(recordedActions[2].action).toBe('wake');

  const contentBox = await page.locator('[data-role="content"]').boundingBox();
  expect(contentBox?.width ?? 0).toBeGreaterThan(250);
  expect(contentBox?.height ?? 0).toBeGreaterThan(200);
  expect(pageErrors).toEqual([]);
});

test('companion surface shows labeled degraded mode instead of Live link when backend state fails or degrades', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await installCompanionRoutes(page, {
    stateStatus: 503,
    stateBody: { detail: 'backend_unavailable' },
  });
  await page.goto('/');

  await expect(page.locator('.panel-degraded')).toBeVisible();
  await expect(page.locator('.panel-degraded')).toContainText('Degraded mode');
  await expect(page.locator('[data-role="content"]')).toContainText('Degraded');
  await expect(page.locator('[data-role="content"]')).not.toContainText('Live link');
  await expect(page.locator('[data-role="adapter-status"]')).toHaveClass(/is-degraded/);
  await expect(page.locator('[data-role="avatar-pat"]')).toHaveAttribute('data-degraded', 'true');
  expect(pageErrors).toEqual([]);
});

test('fastify static server serves built /companion SPA bundle with cache headers and zero asset 404s', async ({ page }) => {
  test.skip(
    !existsSync(companionBundleIndex) || !existsSync(adminStaticDistModule),
    'Built backend-ts/dist/routes/admin-static.js or backend-ts/public/companion/index.html not present',
  );

  const requireFromBackend = createRequire(path.resolve(repoRoot, 'backend-ts/package.json'));
  const Fastify = requireFromBackend('fastify');
  const { registerAdminStaticRoutes } = await import(pathToFileURL(adminStaticDistModule).href);

  const app = Fastify({ logger: false });
  registerAdminStaticRoutes(app, { publicRoot: backendPublicRoot });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });

  const pageErrors = [];
  const failedAssetUrls = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.url().includes('/companion/assets/') && res.status() >= 400) {
      failedAssetUrls.push(`${res.status()} ${res.url()}`);
    }
  });

  try {
    const htmlRes = await fetch(`${address}/companion`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    expect(htmlRes.headers.get('cache-control')).toBe('no-cache');

    const assetsDir = path.resolve(backendPublicRoot, 'companion/assets');
    if (existsSync(assetsDir)) {
      const jsAsset = readdirSync(assetsDir).find((file) => file.endsWith('.js'));
      if (jsAsset) {
        const assetRes = await fetch(`${address}/companion/assets/${jsAsset}`);
        expect(assetRes.status).toBe(200);
        expect(assetRes.headers.get('cache-control')).toContain('immutable');
      }
    }

    await installCompanionRoutes(page);
    await page.goto(`${address}/companion`);
    await expect(page.locator('[data-surface="pet-companion"]')).toBeVisible();
    await expect(page.locator('#companion-name')).toHaveText('Mochi');
    await expect(page.locator('[data-role="content"]')).toContainText('Live link');
    expect(failedAssetUrls).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
  }
});
