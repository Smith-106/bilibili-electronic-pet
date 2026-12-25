import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const backendPublicRoot = path.resolve(repoRoot, 'backend-ts/public');
const adminBundleIndex = path.resolve(backendPublicRoot, 'admin/index.html');
const adminStaticDistModule = path.resolve(repoRoot, 'backend-ts/dist/routes/admin-static.js');
const fastifySetupDistModule = path.resolve(repoRoot, 'backend-ts/dist/server/fastify-setup.js');

const jsonHeaders = {
  'content-type': 'application/json',
};

function fulfillJson(route, body, status = 200) {
  return route.fulfill({
    status,
    headers: jsonHeaders,
    body: JSON.stringify(body),
  });
}

const adminFixtures = {
  overview: {
    ok: true,
    total_comments: 12,
    total_jobs: 7,
    total_published: 3,
    pending_review: 2,
    total_failed: 1,
  },
  jobs: {
    ok: true,
    items: [
      {
        id: 'job-12345678',
        status: 'published',
        comment_text: 'Browser smoke comment',
        reply_text: 'Browser smoke reply',
        route_context: { platform: 'bilibili' },
        risk_flags: [],
        created_at: '2026-04-10T03:30:00.000Z',
      },
      {
        id: 'job-pending-01',
        status: 'pending_review',
        comment_text: 'Pending review smoke comment',
        reply_text: 'Pending review smoke reply',
        route_context: { platform: 'bilibili' },
        risk_flags: ['manual_review'],
        created_at: '2026-04-10T03:35:00.000Z',
      },
    ],
  },
  gatewayLogs: {
    ok: true,
    total: 24,
    items: [
      {
        id: 1,
        platform: 'bilibili',
        status: 'published',
        source: 'gateway',
        comment_id: 'c-smoke-1',
        created_at: '2026-04-10T03:30:00.000Z',
      },
    ],
  },
  auditSummary: {
    ok: true,
    total: 10,
    ok_count: 8,
    failed_count: 2,
  },
  auditLogs: {
    ok: true,
    total: 1,
    items: [
      {
        id: 101,
        action: 'job_approve',
        target_type: 'reply_job',
        target_id: 'job-12345678',
        ok: true,
        trace_id: 'trace-smoke-101',
        created_at: '2026-04-10T03:30:00.000Z',
      },
    ],
  },
  dailyMetrics: {
    ok: true,
    days: 7,
    items: [
      {
        date: '2026-04-10',
        comments: 12,
        jobs: 7,
        published: 3,
        failed: 1,
      },
    ],
  },
  metricsOverview: {
    llm_provider: 'openai',
    search_provider: 'serpapi',
    publisher_mode: 'native_bilibili',
    llm_api_key_configured: true,
    search_api_key_configured: true,
    bilibili_enabled: true,
    bilibili_publish_enabled: true,
    kill_switch: false,
  },
  observabilitySummary: {
    ok: true,
    summary: {
      window_minutes: 120,
      published_count: 3,
      failed_count: 1,
      latency_ms_p95: 420,
    },
  },
  readiness: {
    ready: true,
    product_ready: true,
    foundation_ready: true,
    delivery_ready: true,
    kill_switch: false,
    config: {
      llm_provider: 'openai',
      search_provider: 'serpapi',
      llm_api_key_configured: true,
      search_api_key_configured: true,
    },
    publish: {
      mode: 'native_bilibili',
      webhook_url_configured: false,
      bilibili_enabled: true,
      bilibili_publish_enabled: true,
    },
    foundation_blockers: [],
    delivery_blockers: [],
    delivery_capability_blockers: [],
    delivery_capabilities: {
      summary: [
        {
          capability: 'llm_generation',
          status: 'configured',
          mode: 'openai',
          missing_inputs: [],
        },
      ],
    },
    bilibili_diagnostics: {
      ready: true,
      effective_publish_mode: 'native_bilibili',
      release_gates: {
        real_auth_ready: true,
        credential_present: true,
        credential_complete: true,
      },
    },
  },
  bilibiliStatus: {
    enabled: true,
    polling_enabled: true,
    publish_enabled: true,
    video_count: 1,
    videos: {
      poll_enabled_count: 1,
    },
    credential: {
      id: 1,
      name: 'Browser smoke credential',
      is_active: true,
      buvid3: '****1234',
      updated_at: '2026-04-10T03:30:00.000Z',
    },
    diagnostics: {
      ready: true,
      effective_publish_mode: 'native_bilibili',
      blocking_reasons: [],
      release_gates: {
        real_auth_ready: true,
        credential_present: true,
        credential_complete: true,
      },
      signals: {
        real_auth_ready: true,
        credential_present: true,
        credential_complete: true,
        auth_probe_reason: 'verified',
      },
    },
    config: {
      poll_interval_seconds: 300,
      rate_limit_per_minute: 30,
    },
  },
  bilibiliVideos: {
    ok: true,
    total: 1,
    items: [
      {
        id: 1,
        bvid: 'BV1BrowserSmoke',
        title: 'Browser smoke video',
        poll_enabled: true,
        last_polled_at: '2026-04-10T03:30:00.000Z',
        last_poll_status: 'ok',
        last_poll_error: null,
        comment_count: 12,
      },
    ],
  },
  bilibiliCredentials: {
    ok: true,
    items: [
      {
        id: 1,
        name: 'Browser smoke credential',
        is_active: true,
        buvid3: '****1234',
        expires_at: '2026-12-31T00:00:00.000Z',
        updated_at: '2026-04-10T03:30:00.000Z',
      },
    ],
  },
  petOverview: {
    ok: true,
    item: {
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
        needs: [{ key: 'energy', label: 'Energy', value: '76%' }],
        proactiveSignals: [{ key: 'pulse', label: 'Pulse', detail: 'Browser smoke signal' }],
      },
      companion: {
        petName: 'Mochi',
        loopMode: 'Backend V2',
        adapterLabel: 'Backend V2',
        statusLine: 'Browser smoke companion status',
        mood: {
          label: 'Curious',
          note: 'Browser smoke mood note',
        },
        memoryTitle: 'Browser smoke memory',
        memorySummary: 'Browser smoke memory summary',
        vitals: [{ label: 'Energy', value: '76%' }],
        recentSignals: ['Browser smoke signal'],
        recentInteractions: [
          {
            kind: 'pat',
            title: 'Browser smoke pat',
            detail: 'Browser smoke interaction detail',
            timestamp: '2026-04-10T03:30:00.000Z',
            source: 'pet-core',
          },
        ],
      },
    },
  },
  roleCards: {
    ok: true,
    active_role_card_key: 'doro-default',
    items: [
      {
        id: 1,
        key: 'doro-default',
        name: 'Doro Default',
        enabled: true,
        is_active: true,
        system_prompt: 'Gentle Doro persona',
        tone: { warm: true },
        constraints: {},
      },
    ],
  },
  platforms: {
    ok: true,
    items: [
      {
        platform: 'bilibili',
        enabled: true,
        configured: true,
        status: 'ready',
        lastError: null,
        capabilities: [],
      },
    ],
  },
  knowledge: {
    ok: true,
    items: [],
  },
  memorySpaces: {
    ok: true,
    items: [],
  },
  styleProfile: {
    ok: true,
    style_profile: 'doro',
  },
  roleProfile: {
    ok: true,
    role_profile: 'default',
  },
  comments: {
    ok: true,
    total: 0,
    items: [],
  },
};

async function installAdminRoutes(page, { authenticated = true, validApiKey = 'smoke-admin-key' } = {}) {
  const requests = {
    logins: [],
    logouts: 0,
    approvedJobIds: [],
    petActions: [],
  };

  if (authenticated) {
    await page.addInitScript(() => {
      window.sessionStorage.setItem('admin_session_token', 'ui-smoke-session');
    });
  }

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;

    if (pathname === '/api/admin/session/login' && request.method() === 'POST') {
      const body = request.postDataJSON?.() ?? {};
      requests.logins.push(body);
      if (body.api_key === validApiKey) {
        return fulfillJson(route, {
          ok: true,
          session_token: 'ui-smoke-session',
          expires_at: '2026-12-31T23:59:59.000Z',
        });
      }
      return fulfillJson(route, { detail: 'unauthorized' }, 401);
    }

    if (pathname === '/api/admin/session/logout' && request.method() === 'POST') {
      requests.logouts += 1;
      return fulfillJson(route, { ok: true, revoked: true });
    }

    if (pathname === '/api/admin/overview') return fulfillJson(route, adminFixtures.overview);
    if (pathname === '/api/admin/jobs') return fulfillJson(route, adminFixtures.jobs);
    if (pathname.startsWith('/api/jobs/') && pathname.endsWith('/approve') && request.method() === 'POST') {
      const jobId = pathname.split('/')[3];
      requests.approvedJobIds.push(jobId);
      return fulfillJson(route, { ok: true, job_id: jobId, status: 'published' });
    }
    if (pathname.startsWith('/api/jobs/') && pathname.endsWith('/retry') && request.method() === 'POST') {
      return fulfillJson(route, { ok: true });
    }
    if (pathname === '/api/admin/gateway/logs') return fulfillJson(route, adminFixtures.gatewayLogs);
    if (pathname === '/api/admin/audit/summary') return fulfillJson(route, adminFixtures.auditSummary);
    if (pathname === '/api/audit-logs') return fulfillJson(route, adminFixtures.auditLogs);
    if (pathname === '/api/metrics/daily') return fulfillJson(route, adminFixtures.dailyMetrics);
    if (pathname === '/api/admin/metrics/overview') return fulfillJson(route, adminFixtures.metricsOverview);
    if (pathname === '/api/admin/observability/summary') return fulfillJson(route, adminFixtures.observabilitySummary);
    if (pathname === '/readiness') return fulfillJson(route, adminFixtures.readiness);
    if (pathname === '/api/admin/bilibili/status') return fulfillJson(route, adminFixtures.bilibiliStatus);
    if (pathname === '/api/admin/bilibili/videos') return fulfillJson(route, adminFixtures.bilibiliVideos);
    if (pathname === '/api/admin/bilibili/credentials') return fulfillJson(route, adminFixtures.bilibiliCredentials);
    if (pathname === '/api/admin/pet/overview') return fulfillJson(route, adminFixtures.petOverview);
    if (pathname === '/api/admin/pet/actions' && request.method() === 'POST') {
      requests.petActions.push(request.postDataJSON?.() ?? {});
      return fulfillJson(route, { ok: true, action: 'pat', item_key: 'smoke-action-1' });
    }
    if (pathname === '/api/admin/role-cards') return fulfillJson(route, adminFixtures.roleCards);
    if (pathname === '/api/admin/platforms') return fulfillJson(route, adminFixtures.platforms);
    if (pathname === '/api/admin/knowledge') return fulfillJson(route, adminFixtures.knowledge);
    if (pathname === '/api/admin/memory/spaces') return fulfillJson(route, adminFixtures.memorySpaces);
    if (pathname === '/api/admin/memory/grants') return fulfillJson(route, { ok: true, items: [] });
    if (pathname === '/api/admin/memory/identity-links') return fulfillJson(route, { ok: true, items: [] });
    if (pathname === '/api/admin/style-profile') return fulfillJson(route, adminFixtures.styleProfile);
    if (pathname === '/api/admin/role-profile') return fulfillJson(route, adminFixtures.roleProfile);
    if (pathname === '/comments') return fulfillJson(route, adminFixtures.comments);

    return route.continue();
  });

  return requests;
}

test('admin login flow enforces POST /api/admin/session/login, rejects invalid key, and logs in cleanly', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const requests = await installAdminRoutes(page, { authenticated: false, validApiKey: 'valid-smoke-key' });
  await page.goto('/');

  await expect(page.getByRole('heading', { level: 1, name: 'Bili Pet 管理面板' })).toBeVisible();
  const keyInput = page.getByLabel('API Key', { exact: true });
  const submitButton = page.getByRole('button', { name: '登录' });
  await expect(keyInput).toBeVisible();
  await expect(submitButton).toBeDisabled();

  // Invalid API key surfaces 401 error without falling back to unauthenticated dashboard
  await keyInput.fill('wrong-key');
  await expect(submitButton).toBeEnabled();
  await submitButton.click();
  await expect(page.getByRole('alert')).toContainText('API Key 无效或未授权');

  // Valid API key authenticates via POST /api/admin/session/login and opens Dashboard
  await keyInput.fill('valid-smoke-key');
  await submitButton.click();
  await expect(page.getByRole('heading', { level: 1, name: '系统概览' })).toBeVisible();
  expect(requests.logins).toEqual([{ api_key: 'wrong-key' }, { api_key: 'valid-smoke-key' }]);

  // Logout calls POST /api/admin/session/logout and returns to LoginPage
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bili Pet 管理面板' })).toBeVisible();
  expect(requests.logouts).toBeGreaterThanOrEqual(1);
  expect(pageErrors).toEqual([]);
});

test('admin dashboard, jobs, bilibili, pet-core, and secondary routes align with current API contracts', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const requests = await installAdminRoutes(page, { authenticated: true });
  await page.goto('/');

  const main = page.locator('#main-content');
  await expect(main).toBeVisible();
  await expect(main).toContainText('12');
  await expect(main).toContainText('24');
  await expect(main).toContainText('Browser smoke comment');

  // Dashboard runtime signals tab reads nested /readiness config + publish fields
  await page.getByRole('tab', { name: '系统信号' }).click();
  await expect(main).toContainText('配置发布模式');
  await expect(main).toContainText('生效发布模式');
  await expect(main).toContainText('native_bilibili');

  // Jobs page renders items and dispatches single-job approve
  await page.getByRole('link', { name: /任务管理/ }).click();
  await expect(main).toContainText('Browser smoke reply');
  await expect(main).toContainText('Pending review smoke reply');
  await page.getByRole('button', { name: /审批任务 job-pend/ }).click();
  await expect.poll(() => requests.approvedJobIds).toContain('job-pending-01');

  // Bilibili integration page
  await page.getByRole('link', { name: /B站集成/ }).click();
  await expect(main).toContainText('BV1BrowserSmoke');
  await expect(main).toContainText('Browser smoke credential');

  // Pet Core page + action submission
  await page.getByRole('link', { name: /宠物核心/ }).click();
  await expect(main).toContainText('Mochi');
  await expect(main).toContainText('Browser smoke companion status');
  await page.getByLabel('动作备注').fill('Admin smoke pat note');
  await page.getByRole('button', { name: '摸摸' }).click();
  await expect.poll(() => requests.petActions.length).toBeGreaterThanOrEqual(1);
  expect(requests.petActions[0]).toEqual({ action: 'pat', note: 'Admin smoke pat note' });

  // Secondary operational routes render cleanly without runtime crashes
  for (const label of ['审计日志', '网关', '每日指标', '角色卡', '平台连接']) {
    await page.getByRole('link', { name: new RegExp(label) }).click();
    await expect(main).toBeVisible();
  }

  const mainBox = await main.boundingBox();
  expect(mainBox?.width ?? 0).toBeGreaterThan(300);
  expect(mainBox?.height ?? 0).toBeGreaterThan(200);
  expect(pageErrors).toEqual([]);
});

test('fastify static server serves built /admin SPA bundle under strict CSP with cache headers and zero asset 404s', async ({ page }) => {
  test.skip(
    !existsSync(adminBundleIndex) || !existsSync(adminStaticDistModule) || !existsSync(fastifySetupDistModule),
    'Built backend-ts/dist/routes/admin-static.js, fastify-setup.js, or backend-ts/public/admin/index.html not present',
  );

  const { registerAdminStaticRoutes } = await import(pathToFileURL(adminStaticDistModule).href);
  const { createConfiguredFastifyApp } = await import(pathToFileURL(fastifySetupDistModule).href);

  const app = createConfiguredFastifyApp();
  registerAdminStaticRoutes(app, { publicRoot: backendPublicRoot });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });

  const pageErrors = [];
  const cspViolations = [];
  const failedAssetUrls = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error' && /content security policy|csp/i.test(text)) {
      cspViolations.push(text);
    }
  });
  page.on('response', (res) => {
    if ((res.url().includes('/admin/assets/') || res.url().endsWith('/admin/theme-init.js')) && res.status() >= 400) {
      failedAssetUrls.push(`${res.status()} ${res.url()}`);
    }
  });

  try {
    // Verify HTML no-cache + strict CSP + external theme-init.js + deep-link SPA fallback + immutable asset headers
    const htmlRes = await fetch(`${address}/admin`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    expect(htmlRes.headers.get('cache-control')).toBe('no-cache');
    expect(htmlRes.headers.get('content-security-policy')).toContain("script-src 'self'");
    const htmlBody = await htmlRes.text();
    expect(htmlBody).toContain('theme-init.js');
    expect(htmlBody).not.toMatch(/<script>\s*\(function/);

    const themeInitRes = await fetch(`${address}/admin/theme-init.js`);
    expect(themeInitRes.status).toBe(200);
    expect(themeInitRes.headers.get('content-type')).toContain('application/javascript');

    const deepLinkRes = await fetch(`${address}/admin/jobs`);
    expect(deepLinkRes.status).toBe(200);
    expect(deepLinkRes.headers.get('cache-control')).toBe('no-cache');

    const assetsDir = path.resolve(backendPublicRoot, 'admin/assets');
    if (existsSync(assetsDir)) {
      const jsAsset = readdirSync(assetsDir).find((file) => file.endsWith('.js'));
      if (jsAsset) {
        const assetRes = await fetch(`${address}/admin/assets/${jsAsset}`);
        expect(assetRes.status).toBe(200);
        expect(assetRes.headers.get('cache-control')).toContain('immutable');
      }
    }

    // Boot the real built SPA bundle inside Chromium under /admin basename with stored dark theme
    await page.addInitScript(() => {
      window.localStorage.setItem('admin_theme', 'dark');
    });
    await installAdminRoutes(page, { authenticated: true });
    await page.goto(`${address}/admin`);
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(page.locator('#main-content')).toContainText('系统概览');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(failedAssetUrls).toEqual([]);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
  }
});
