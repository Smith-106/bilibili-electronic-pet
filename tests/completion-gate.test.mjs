import { mkdtempSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COVERAGE_TIERS,
  DEFAULT_COVERAGE_PROJECTS,
  collectCoverageSummary,
  findCompletionEvidence,
  hasMockModeEvidence,
  isExternalUrl,
  runCompletionGate,
  summarizeCoveragePayload,
} from '../scripts/completion-gate.mjs';

function coveredPayload({
  statements = [1, 1],
  functions = [1],
  branchCounts = [1, 1],
} = {}) {
  const statementMap = {};
  const s = {};
  statements.forEach((hits, index) => {
    statementMap[index] = {
      start: { line: index + 1, column: 0 },
      end: { line: index + 1, column: 10 },
    };
    s[index] = hits;
  });

  const fnMap = {};
  const f = {};
  functions.forEach((hits, index) => {
    fnMap[index] = { name: `fn_${index}`, decl: {}, loc: {}, line: index + 1 };
    f[index] = hits;
  });

  return {
    '/repo/src/example.js': {
      path: '/repo/src/example.js',
      statementMap,
      fnMap,
      branchMap: {
        0: { type: 'if', locations: branchCounts.map(() => ({})), line: 1 },
      },
      s,
      f,
      b: { 0: branchCounts },
    },
  };
}

async function writeJson(path, payload) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

test('summarizeCoveragePayload requires every branch to be covered for complete=true', () => {
  const summary = summarizeCoveragePayload(coveredPayload({ branchCounts: [1, 0] }));

  assert.equal(summary.statements.complete, true);
  assert.equal(summary.functions.complete, true);
  assert.equal(summary.lines.complete, true);
  assert.equal(summary.branches.complete, false);
  assert.equal(summary.branches.percent, 50);
});

test('collectCoverageSummary reports missing coverage-final.json', () => {
  const root = mkdtempSync(join(tmpdir(), 'completion-gate-'));
  const summary = collectCoverageSummary(root, [{ name: 'missing-project', coveragePath: 'missing/coverage-final.json' }]);

  assert.equal(summary.length, 1);
  assert.equal(summary[0].ok, false);
  assert.equal(summary[0].missing, true);
});

test('collectCoverageSummary enforces tiered thresholds so realistic frontend coverage passes while sidecars stay strict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'completion-gate-tiers-'));
  // 8/10 statements (80%), 7/10 branches (70%), 7/10 functions (70%), 8/10 lines (80%)
  const mediumPayload = coveredPayload({
    statements: [1, 1, 1, 1, 1, 1, 1, 1, 0, 0],
    functions: [1, 1, 1, 1, 1, 1, 1, 0, 0, 0],
    branchCounts: [1, 1, 1, 1, 1, 1, 1, 0, 0, 0],
  });

  const frontendProject = DEFAULT_COVERAGE_PROJECTS.find((p) => p.name === 'frontend');
  const sidecarProject = DEFAULT_COVERAGE_PROJECTS.find((p) => p.name === 'sidecar-kit');
  assert.ok(frontendProject);
  assert.ok(sidecarProject);
  assert.deepEqual(frontendProject.thresholds, COVERAGE_TIERS.frontend);
  assert.deepEqual(sidecarProject.thresholds, COVERAGE_TIERS.sidecar);

  await writeJson(join(root, frontendProject.coveragePath), mediumPayload);
  await writeJson(join(root, sidecarProject.coveragePath), mediumPayload);

  const summary = collectCoverageSummary(root, [frontendProject, sidecarProject]);
  assert.equal(summary[0].name, 'frontend');
  assert.equal(summary[0].ok, true);
  assert.equal(summary[0].failures.length, 0);

  assert.equal(summary[1].name, 'sidecar-kit');
  assert.equal(summary[1].ok, false);
  assert.ok(summary[1].failures.some((f) => f.metric === 'statements' && f.required === 90));
  assert.ok(summary[1].failures.some((f) => f.metric === 'branches' && f.required === 85));
});

test('isExternalUrl blocks bracketed IPv6 loopback/ULA/link-local, IPv4-mapped IPv6, RFC1918, CGNAT, link-local, and .local hosts', () => {
  const blockedUrls = [
    'http://[::1]:8081/publish',
    'http://[::ffff:127.0.0.1]:8081/publish',
    'http://[::ffff:10.0.0.5]:8081/publish',
    'http://[::ffff:192.168.1.10]:8081/publish',
    'http://[fe80::1]:8081/publish',
    'http://[fc00::1]:8081/publish',
    'http://[fd00::1]:8081/publish',
    'http://127.0.0.1:8081/publish',
    'http://127.10.20.30:8081/publish',
    'http://10.0.0.1:8081/publish',
    'http://172.16.0.1:8081/publish',
    'http://172.31.255.254:8081/publish',
    'http://192.168.1.20:8081/publish',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1:8081/publish',
    'http://100.127.255.254:8081/publish',
    'http://localhost:8081/publish',
    'http://localhost.:8081/publish',
    'http://sidecar.local:8081/publish',
    'http://host.docker.internal:8081/publish',
    'http://douyin-sidecar:8080/publish',
    'https://example.invalid/publish',
  ];

  for (const url of blockedUrls) {
    assert.equal(isExternalUrl(url), false, `expected ${url} to be blocked`);
  }

  const allowedUrls = [
    'https://douyin-remote-signoff.internal/publish',
    'https://qq-sidecar.prod.myorg.com/publish',
    'https://172.32.0.1/publish',
    'https://100.128.0.1/publish',
    'https://[2606:4700:4700::1111]/publish',
  ];

  for (const url of allowedUrls) {
    assert.equal(isExternalUrl(url), true, `expected ${url} to be allowed`);
  }
});

test('hasMockModeEvidence detects top-level and nested sidecar/adapter mock modes', () => {
  assert.equal(hasMockModeEvidence({ mode: 'mock' }), true);
  assert.equal(hasMockModeEvidence({ health: { body: { ok: true, mode: 'mock' } } }), true);
  assert.equal(hasMockModeEvidence({ publish: { body: { published: true, driver_mode: 'mock' } } }), true);
  assert.equal(hasMockModeEvidence({ mode: 'remote-platform-smoke', simulated: true }), true);
  assert.equal(
    hasMockModeEvidence({
      mode: 'remote-platform-smoke',
      health: { body: { ok: true, mode: 'webhook_proxy' } },
      publish: { body: { published: true, reason: 'remote_ok' } },
    }),
    false,
  );
});

test('findCompletionEvidence accepts valid remote reports and rejects local, [::1], RFC1918, and mock reports', async () => {
  const root = mkdtempSync(join(tmpdir(), 'completion-gate-'));
  const artifacts = join(root, '.artifacts', 'staging');
  await mkdir(artifacts, { recursive: true });

  await writeJson(join(artifacts, 'expanded.json'), {
    status: 'preflight_ready',
    preflight_only: true,
    expanded_scope_trial: true,
    delivery_preflight: { blockers: [] },
  });
  await writeJson(join(artifacts, 'strict.json'), {
    status: 'passed',
    strict: true,
    checks: [{ name: 'strict_product', status: 'passed' }],
  });
  // Spoofed local/internal/mock QQ reports must all be rejected even if production_signoff=true
  await writeJson(join(artifacts, 'qq-ipv6-loopback.json'), {
    status: 'passed',
    platform: 'qq',
    remote: true,
    production_signoff: true,
    target_url: 'http://[::1]:8082/publish',
  });
  await writeJson(join(artifacts, 'qq-rfc1918.json'), {
    status: 'passed',
    platform: 'qq',
    remote: true,
    production_signoff: true,
    target_url: 'http://192.168.1.50:8082/publish',
  });
  await writeJson(join(artifacts, 'qq-mock.json'), {
    status: 'passed',
    platform: 'qq',
    remote: true,
    production_signoff: true,
    mode: 'mock',
    target_url: 'https://qq-remote-signoff.internal/publish',
  });
  await writeJson(join(artifacts, 'qq-nested-mock.json'), {
    status: 'passed',
    platform: 'qq',
    remote: true,
    production_signoff: true,
    target_url: 'https://qq-remote-signoff.internal/publish',
    health: { http_status: 200, body: { ok: true, mode: 'mock' } },
  });
  await writeJson(join(artifacts, 'douyin-remote.json'), {
    status: 'passed',
    platform: 'douyin',
    target_url: 'https://douyin-remote-signoff.internal/publish',
    health: { http_status: 200, body: { ok: true, mode: 'webhook_proxy' } },
  });

  const evidence = findCompletionEvidence(root);

  assert.ok(evidence.expanded_preflight);
  assert.ok(evidence.strict_product);
  assert.equal(evidence.remote_platforms.qq, null);
  assert.ok(evidence.remote_platforms.douyin);
});

test('runCompletionGate passes production only when tiered coverage and valid non-mock external signoff evidence exist', async () => {
  const root = mkdtempSync(join(tmpdir(), 'completion-gate-'));
  const frontendProject = {
    name: 'frontend',
    tier: 'frontend',
    coveragePath: 'frontend/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.frontend,
  };
  await mkdir(join(root, 'frontend', 'coverage'), { recursive: true });
  writeFileSync(
    join(root, frontendProject.coveragePath),
    `${JSON.stringify(
      coveredPayload({
        statements: [1, 1, 1, 1, 1, 1, 1, 1, 0, 0],
        functions: [1, 1, 1, 1, 1, 1, 1, 0, 0, 0],
        branchCounts: [1, 1, 1, 1, 1, 1, 0, 0, 0, 0],
      }),
    )}\n`,
    'utf8',
  );

  const artifacts = join(root, '.artifacts', 'staging');
  await mkdir(artifacts, { recursive: true });
  await writeJson(join(artifacts, 'expanded.json'), {
    status: 'preflight_ready',
    preflight_only: true,
    expanded_scope_trial: true,
    delivery_preflight: { blockers: [] },
  });
  await writeJson(join(artifacts, 'strict.json'), {
    status: 'passed',
    strict: true,
    checks: [{ name: 'strict_product', status: 'passed' }],
  });
  await writeJson(join(artifacts, 'real-chain.json'), {
    status: 'passed',
    strict: true,
    pre_release_real_chain: true,
    checks: [{ name: 'pre_release_real_chain', status: 'passed' }],
  });
  await writeJson(join(artifacts, 'qq-remote.json'), {
    status: 'passed',
    platform: 'qq',
    production_signoff: true,
    target_url: 'https://qq-remote-signoff.internal/publish',
    health: { http_status: 200, body: { ok: true, mode: 'onebot_http' } },
  });
  await writeJson(join(artifacts, 'douyin-remote.json'), {
    status: 'passed',
    platform: 'douyin',
    remote: true,
    target_url: 'https://douyin-remote-signoff.internal/publish',
    health: { http_status: 200, body: { ok: true, mode: 'webhook_proxy' } },
  });

  const result = runCompletionGate({
    repoRoot: root,
    scope: 'production',
    projects: [frontendProject],
    requireCleanGit: false,
  });

  assert.equal(result.status, 'passed');
  assert.equal(result.blockers.length, 0);
});

test('runCompletionGate fails with coverage_below_threshold when coverage drops below tier minimum', async () => {
  const root = mkdtempSync(join(tmpdir(), 'completion-gate-fail-'));
  const frontendProject = {
    name: 'frontend',
    tier: 'frontend',
    coveragePath: 'frontend/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.frontend,
  };
  await mkdir(join(root, 'frontend', 'coverage'), { recursive: true });
  writeFileSync(
    join(root, frontendProject.coveragePath),
    `${JSON.stringify(
      coveredPayload({
        statements: [1, 1, 0, 0],
        functions: [1, 0],
        branchCounts: [1, 0],
      }),
    )}\n`,
    'utf8',
  );

  const result = runCompletionGate({
    repoRoot: root,
    scope: 'repo',
    projects: [frontendProject],
    requireCleanGit: false,
  });

  assert.equal(result.status, 'failed');
  assert.ok(result.blockers.some((b) => b.code === 'coverage_below_threshold'));
});
