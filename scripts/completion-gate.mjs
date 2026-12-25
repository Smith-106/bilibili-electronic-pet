#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRootFromScript = resolve(scriptDir, '..');

export const COVERAGE_TIERS = {
  sidecar: { statements: 90, branches: 85, functions: 90, lines: 90 },
  backend: { statements: 85, branches: 75, functions: 85, lines: 85 },
  companion: { statements: 80, branches: 70, functions: 80, lines: 80 },
  frontend: { statements: 70, branches: 60, functions: 65, lines: 70 },
  docs: { statements: 70, branches: 60, functions: 65, lines: 70 },
  default: { statements: 85, branches: 75, functions: 85, lines: 85 },
};

export const DEFAULT_COVERAGE_PROJECTS = [
  {
    name: 'backend-ts',
    tier: 'backend',
    coveragePath: 'backend-ts/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.backend,
  },
  {
    name: 'frontend',
    tier: 'frontend',
    coveragePath: 'frontend/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.frontend,
  },
  {
    name: 'pet-companion-web',
    tier: 'companion',
    coveragePath: 'pet-companion-web/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.companion,
  },
  {
    name: 'docs-site',
    tier: 'docs',
    coveragePath: 'docs-site/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.docs,
  },
  {
    name: 'sidecar-kit',
    tier: 'sidecar',
    coveragePath: 'sidecar-kit/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.sidecar,
  },
  {
    name: 'douyin-sidecar',
    tier: 'sidecar',
    coveragePath: 'douyin-sidecar/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.sidecar,
  },
  {
    name: 'qq-sidecar',
    tier: 'sidecar',
    coveragePath: 'qq-sidecar/coverage/coverage-final.json',
    thresholds: COVERAGE_TIERS.sidecar,
  },
];

const REQUIRED_REMOTE_PLATFORMS = ['douyin', 'qq'];
const METRIC_KEYS = ['statements', 'branches', 'functions', 'lines'];
const MOCK_MODE_KEYS = new Set([
  'mode',
  'driver_mode',
  'drivermode',
  'adapter_mode',
  'adaptermode',
  'publisher_mode',
  'publishermode',
  'provider',
  'effective_publish_mode',
  'effectivepublishmode',
]);

function parseArgs(argv) {
  const options = {
    scope: 'production',
    repoRoot: repoRootFromScript,
    artifactsDir: '.artifacts/staging',
    reportPath: null,
    json: false,
    requireCleanGit: null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    const next = argv[index + 1];

    if (current === '--scope' && next) {
      options.scope = next;
      index += 1;
      continue;
    }
    if (current.startsWith('--scope=')) {
      options.scope = current.slice('--scope='.length);
      continue;
    }
    if (current === '--artifacts-dir' && next) {
      options.artifactsDir = next;
      index += 1;
      continue;
    }
    if (current.startsWith('--artifacts-dir=')) {
      options.artifactsDir = current.slice('--artifacts-dir='.length);
      continue;
    }
    if (current === '--report' && next) {
      options.reportPath = next;
      index += 1;
      continue;
    }
    if (current.startsWith('--report=')) {
      options.reportPath = current.slice('--report='.length);
      continue;
    }
    if (current === '--json') {
      options.json = true;
      continue;
    }
    if (current === '--require-clean-git') {
      options.requireCleanGit = true;
      continue;
    }
    if (current === '--allow-dirty') {
      options.requireCleanGit = false;
      continue;
    }
    if (current === '--help' || current === '-h') {
      options.help = true;
    }
  }

  return options;
}

function usage() {
  return `Usage:
  node scripts/completion-gate.mjs [--scope repo|production] [--artifacts-dir .artifacts/staging] [--report path] [--json]

Scopes:
  repo        Checks repo-controlled completion evidence: tiered coverage thresholds, expanded preflight, strict product smoke.
  production  Checks repo scope plus Bilibili native real-chain and remote QQ/Douyin signoff evidence.

Coverage tiers (statements / branches / functions / lines):
  - sidecar (sidecar-kit, douyin-sidecar, qq-sidecar): 90% / 85% / 90% / 90%
  - backend (backend-ts):                              85% / 75% / 85% / 85%
  - companion (pet-companion-web):                     80% / 70% / 80% / 80%
  - frontend / docs (frontend, docs-site):             70% / 60% / 65% / 70%

Evidence conventions:
  - Coverage must exist at each */coverage/coverage-final.json and meet its tier thresholds.
  - Expanded preflight must be a JSON report with status=preflight_ready and expanded_scope_trial=true.
  - Strict product smoke must be a JSON report with status=passed, strict=true, and a strict_product passed check.
  - Real-chain must be a JSON report with status=passed, pre_release_real_chain=true, and a pre_release_real_chain passed check.
  - QQ/Douyin remote reports must be status=passed, reject mock mode, reject loopback/RFC1918/link-local/CGNAT/.local targets, and target a real remote endpoint.
`;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function percent(covered, total) {
  if (total === 0) return 100;
  return Number(((covered / total) * 100).toFixed(2));
}

function countMapValues(values = {}) {
  const entries = Object.values(values);
  return {
    covered: entries.filter((value) => Number(value) > 0).length,
    total: entries.length,
  };
}

function countBranchValues(values = {}) {
  const branchCounts = Object.values(values).flatMap((value) => (Array.isArray(value) ? value : []));
  return {
    covered: branchCounts.filter((value) => Number(value) > 0).length,
    total: branchCounts.length,
  };
}

function countLineValues(fileCoverage) {
  const lines = new Map();
  for (const [statementId, location] of Object.entries(fileCoverage.statementMap ?? {})) {
    const line = location?.start?.line;
    if (!Number.isFinite(line)) continue;
    const current = lines.get(line) ?? { covered: false };
    current.covered = current.covered || Number(fileCoverage.s?.[statementId] ?? 0) > 0;
    lines.set(line, current);
  }

  return {
    covered: [...lines.values()].filter((entry) => entry.covered).length,
    total: lines.size,
  };
}

function resolveProjectThresholds(project) {
  const tierThresholds = COVERAGE_TIERS[project?.tier] ?? COVERAGE_TIERS.default;
  const overrides = project?.thresholds ?? {};
  return {
    statements: Number.isFinite(overrides.statements) ? overrides.statements : tierThresholds.statements,
    branches: Number.isFinite(overrides.branches) ? overrides.branches : tierThresholds.branches,
    functions: Number.isFinite(overrides.functions) ? overrides.functions : tierThresholds.functions,
    lines: Number.isFinite(overrides.lines) ? overrides.lines : tierThresholds.lines,
  };
}

export function summarizeCoveragePayload(payload) {
  const totals = {
    statements: { covered: 0, total: 0 },
    branches: { covered: 0, total: 0 },
    functions: { covered: 0, total: 0 },
    lines: { covered: 0, total: 0 },
  };

  for (const fileCoverage of Object.values(payload)) {
    const statements = countMapValues(fileCoverage.s);
    const branches = countBranchValues(fileCoverage.b);
    const functions = countMapValues(fileCoverage.f);
    const lines = countLineValues(fileCoverage);

    for (const [key, value] of Object.entries({ statements, branches, functions, lines })) {
      totals[key].covered += value.covered;
      totals[key].total += value.total;
    }
  }

  return Object.fromEntries(
    Object.entries(totals).map(([key, value]) => [
      key,
      {
        ...value,
        percent: percent(value.covered, value.total),
        complete: value.covered === value.total,
      },
    ]),
  );
}

export function collectCoverageSummary(repoRoot, projects = DEFAULT_COVERAGE_PROJECTS) {
  return projects.map((project) => {
    const absolutePath = resolve(repoRoot, project.coveragePath);
    const thresholds = resolveProjectThresholds(project);
    const tier = project.tier ?? 'default';

    if (!existsSync(absolutePath)) {
      return {
        name: project.name,
        tier,
        path: absolutePath,
        ok: false,
        missing: true,
        thresholds,
        metrics: null,
        failures: [],
      };
    }

    const metrics = summarizeCoveragePayload(readJson(absolutePath));
    const failures = [];
    for (const metricKey of METRIC_KEYS) {
      const metric = metrics[metricKey];
      const required = thresholds[metricKey];
      if (metric.percent < required) {
        failures.push({
          metric: metricKey,
          actual: metric.percent,
          required,
          covered: metric.covered,
          total: metric.total,
        });
      }
    }

    return {
      name: project.name,
      tier,
      path: absolutePath,
      ok: failures.length === 0,
      missing: false,
      thresholds,
      metrics,
      failures,
    };
  });
}

function listJsonFiles(directory) {
  if (!existsSync(directory)) return [];

  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => {
      const path = resolve(directory, entry.name);
      return {
        name: entry.name,
        path,
        mtimeMs: statSync(path).mtimeMs,
      };
    })
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
}

function normalizeCheckName(check) {
  if (typeof check === 'string') return check.split(':')[0];
  return String(check?.name ?? '').trim();
}

function checkPassed(report, name) {
  return Array.isArray(report?.checks)
    && report.checks.some((check) => {
      const checkName = normalizeCheckName(check);
      const status = typeof check === 'string' ? 'passed' : String(check?.status ?? '').trim();
      return checkName === name && status === 'passed';
    });
}

function hasNoPreflightBlockers(report) {
  const blockers = report?.delivery_preflight?.blockers;
  return Array.isArray(blockers) && blockers.length === 0;
}

function stringifySmallEvidence(report, fileName) {
  return [
    fileName,
    report?.mode,
    report?.platform,
    report?.target_platform,
    report?.service,
    report?.scope,
    report?.target_scope,
    report?.evidence_scope,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function collectStringValues(value, output = []) {
  if (typeof value === 'string') {
    output.push(value);
    return output;
  }
  if (!value || typeof value !== 'object') return output;
  if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, output);
    return output;
  }
  for (const item of Object.values(value)) collectStringValues(item, output);
  return output;
}

function normalizeHostname(rawHostname) {
  let host = String(rawHostname ?? '').trim().toLowerCase();
  // Strip IPv6 brackets preserved by Node.js URL.hostname (e.g. "[::1]" -> "::1")
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  // Strip IPv6 zone identifier if present (e.g. "fe80::1%eth0" -> "fe80::1")
  const zoneIndex = host.indexOf('%');
  if (zoneIndex !== -1) {
    host = host.slice(0, zoneIndex);
  }
  // Strip trailing DNS root dot(s)
  return host.replace(/\.+$/, '');
}

function parseIpv4Octets(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number.parseInt(part, 10);
    if (num < 0 || num > 255) return null;
    octets.push(num);
  }
  return octets;
}

function isNonPublicIpv4Octets(octets) {
  if (!octets || octets.length !== 4) return true;
  const [a, b, c] = octets;
  // 0.0.0.0/8 (unspecified / current network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (RFC6598 CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 168) return true;
  // 192.0.0.0/24, 192.0.2.0/24, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  if (a >= 224) return true;
  return false;
}

function expandIpv6Groups(ip) {
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(':');
  const tail = lastColon !== -1 ? normalized.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const full = [
    ...left,
    ...(halves.length === 2 ? Array(missing).fill('0') : []),
    ...right,
  ];
  if (full.length !== 8) return null;

  const groups = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function isNonPublicIpv6(ip) {
  const groups = expandIpv6Groups(ip);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  // :: (unspecified) and ::1 (loopback)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
    return true;
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6 and deprecated ::a.b.c.d IPv4-compatible IPv6
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return isNonPublicIpv4Octets([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
  }
  // fc00::/7 Unique Local Address (fc00:: - fdff::)
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 Link-Local (fe80:: - febf::)
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // fec0::/10 Site-Local (deprecated)
  if ((g0 & 0xffc0) === 0xfec0) return true;
  // ff00::/8 Multicast
  if ((g0 & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 Documentation
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  return false;
}

export function isExternalUrl(value) {
  const raw = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(raw)) return false;
  if (raw.toLowerCase().includes('replace-with')) return false;
  try {
    const url = new URL(raw);
    const host = normalizeHostname(url.hostname);
    if (!host) return false;

    const ipVersion = isIP(host);
    if (ipVersion === 4) {
      return !isNonPublicIpv4Octets(parseIpv4Octets(host));
    }
    if (ipVersion === 6) {
      return !isNonPublicIpv6(host);
    }

    // Bare single-label hostnames (e.g. localhost, douyin-sidecar, qq-sidecar)
    if (!host.includes('.')) return false;

    if (
      host === 'localhost'
      || host.endsWith('.localhost')
      || host.endsWith('.local')
      || host.endsWith('.localdomain')
      || host.endsWith('.home.arpa')
      || host === 'host.docker.internal'
      || host === 'gateway.docker.internal'
      || host === 'metadata.google.internal'
      || host === 'example.com'
      || host === 'example.net'
      || host === 'example.org'
      || host === 'example.invalid'
      || host.endsWith('.example')
      || host.endsWith('.invalid')
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export function hasMockModeEvidence(value, seen = new Set()) {
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((item) => hasMockModeEvidence(item, seen));
  }

  for (const [rawKey, entry] of Object.entries(value)) {
    const key = rawKey.toLowerCase();
    if ((key === 'mock' || key === 'simulated') && entry === true) {
      return true;
    }
    if (MOCK_MODE_KEYS.has(key) && typeof entry === 'string') {
      const normalized = entry.trim().toLowerCase();
      if (normalized === 'mock' || normalized.startsWith('mock_') || normalized.startsWith('mock-')) {
        return true;
      }
    }
    if (key === 'reason' && typeof entry === 'string') {
      const normalized = entry.trim().toLowerCase();
      if (normalized === 'mock' || normalized.startsWith('mock_') || normalized.startsWith('mock-')) {
        return true;
      }
    }
    if (entry && typeof entry === 'object' && hasMockModeEvidence(entry, seen)) {
      return true;
    }
  }

  return false;
}

function hasRemoteMarker(report) {
  const scopeText = [
    report?.target_scope,
    report?.scope,
    report?.evidence_scope,
    report?.environment,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return report?.remote === true
    || report?.production_signoff === true
    || report?.remote_signoff === true
    || scopeText.includes('remote')
    || scopeText.includes('production');
}

function isRemotePlatformReport(report, fileName, platform) {
  if (report?.status !== 'passed') return false;
  if (report?.remote === false || report?.production_signoff === false) return false;
  if (hasMockModeEvidence(report)) return false;

  const platformMentioned = stringifySmallEvidence(report, fileName).includes(platform);
  if (!platformMentioned) return false;

  const httpUrls = collectStringValues(report).filter((value) => /^https?:\/\//i.test(value.trim()));
  // Fail-closed: if any URL in the report points to loopback/private/local/placeholder hosts, reject it
  // even when remote=true or production_signoff=true is claimed.
  if (httpUrls.some((url) => !isExternalUrl(url))) {
    return false;
  }

  const hasExternalTarget = httpUrls.length > 0;
  return hasExternalTarget || hasRemoteMarker(report);
}

function findLatestReport(files, predicate) {
  for (const file of files) {
    try {
      const report = readJson(file.path);
      if (predicate(report, file.name)) {
        return {
          file: file.path,
          status: report.status ?? null,
          completed_at: report.completed_at ?? null,
        };
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function findCompletionEvidence(repoRoot, artifactsDir = '.artifacts/staging') {
  const files = listJsonFiles(resolve(repoRoot, artifactsDir));

  const expandedPreflight = findLatestReport(
    files,
    (report) => report.status === 'preflight_ready'
      && report.preflight_only === true
      && report.expanded_scope_trial === true
      && hasNoPreflightBlockers(report),
  );

  const strictProduct = findLatestReport(
    files,
    (report) => report.status === 'passed'
      && report.strict === true
      && !hasMockModeEvidence(report)
      && checkPassed(report, 'strict_product'),
  );

  const realChain = findLatestReport(
    files,
    (report) => report.status === 'passed'
      && report.strict === true
      && report.pre_release_real_chain === true
      && !hasMockModeEvidence(report)
      && checkPassed(report, 'pre_release_real_chain'),
  );

  const remotePlatforms = Object.fromEntries(
    REQUIRED_REMOTE_PLATFORMS.map((platform) => [
      platform,
      findLatestReport(files, (report, fileName) => isRemotePlatformReport(report, fileName, platform)),
    ]),
  );

  return {
    artifacts_dir: resolve(repoRoot, artifactsDir),
    expanded_preflight: expandedPreflight,
    strict_product: strictProduct,
    real_chain: realChain,
    remote_platforms: remotePlatforms,
  };
}

function collectGitStatus(repoRoot) {
  try {
    const stdout = execFileSync('git', ['status', '--porcelain'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return null;
  }
}

function addBlocker(blockers, code, message, severity = 'P1', details = {}) {
  blockers.push({ severity, code, message, ...details });
}

export function runCompletionGate({
  repoRoot = repoRootFromScript,
  scope = 'production',
  artifactsDir = '.artifacts/staging',
  projects = DEFAULT_COVERAGE_PROJECTS,
  requireCleanGit = null,
} = {}) {
  const normalizedScope = String(scope).trim().toLowerCase() || 'production';
  if (!['repo', 'production'].includes(normalizedScope)) {
    throw new Error(`Unsupported completion scope: ${scope}`);
  }

  const blockers = [];
  const coverage = collectCoverageSummary(repoRoot, projects);
  for (const project of coverage) {
    if (project.missing) {
      addBlocker(blockers, 'coverage_missing', `${project.name} coverage-final.json is missing`, 'P1', {
        path: project.path,
        tier: project.tier,
        thresholds: project.thresholds,
      });
      continue;
    }
    if (!project.ok) {
      const below = project.failures.map(
        (failure) => `${failure.metric}=${failure.actual}% < ${failure.required}% (${failure.covered}/${failure.total})`,
      );
      addBlocker(
        blockers,
        'coverage_below_threshold',
        `${project.name} (${project.tier} tier) coverage is below threshold: ${below.join(', ')}`,
        'P1',
        {
          path: project.path,
          tier: project.tier,
          thresholds: project.thresholds,
          failures: project.failures,
        },
      );
    }
  }

  const evidence = findCompletionEvidence(repoRoot, artifactsDir);
  if (!evidence.expanded_preflight) {
    addBlocker(
      blockers,
      'expanded_preflight_missing',
      'Missing expanded-scope preflight report with status=preflight_ready and no blockers.',
      'P1',
    );
  }
  if (!evidence.strict_product) {
    addBlocker(
      blockers,
      'strict_product_missing',
      'Missing strict staging report with status=passed and strict_product check passed.',
      'P1',
    );
  }

  if (normalizedScope === 'production') {
    if (!evidence.real_chain) {
      addBlocker(
        blockers,
        'real_chain_missing',
        'Missing Bilibili native real-chain report with status=passed and pre_release_real_chain check passed.',
        'P0',
      );
    }

    for (const platform of REQUIRED_REMOTE_PLATFORMS) {
      if (!evidence.remote_platforms[platform]) {
        addBlocker(
          blockers,
          `${platform}_remote_signoff_missing`,
          `Missing ${platform} remote production smoke/signoff report. Local, private-network, or mock reports do not count.`,
          'P0',
        );
      }
    }
  }

  const shouldRequireCleanGit = requireCleanGit ?? normalizedScope === 'production';
  const gitStatus = shouldRequireCleanGit ? collectGitStatus(repoRoot) : null;
  if (shouldRequireCleanGit && Array.isArray(gitStatus) && gitStatus.length > 0) {
    addBlocker(blockers, 'git_dirty', 'Working tree is not clean; create a release commit before production signoff.', 'P1', {
      changed_files: gitStatus.slice(0, 50),
      truncated: gitStatus.length > 50,
    });
  }

  return {
    status: blockers.length === 0 ? 'passed' : 'failed',
    scope: normalizedScope,
    generated_at: new Date().toISOString(),
    coverage,
    evidence,
    git: {
      clean_required: shouldRequireCleanGit,
      status_checked: shouldRequireCleanGit && Array.isArray(gitStatus),
      dirty_count: Array.isArray(gitStatus) ? gitStatus.length : null,
    },
    blockers,
  };
}

function formatMetric(metric, threshold) {
  return `${metric.percent}%/${threshold}% (${metric.covered}/${metric.total})`;
}

function formatConsoleReport(result) {
  const lines = [];
  lines.push(result.status === 'passed' ? '== COMPLETION GATE PASS ==' : '== COMPLETION GATE FAIL ==');
  lines.push(`scope=${result.scope}`);
  lines.push('');
  lines.push('Coverage:');
  for (const project of result.coverage) {
    if (project.missing) {
      lines.push(`  - ${project.name} [${project.tier}]: missing ${project.path}`);
      continue;
    }
    const metrics = project.metrics;
    const thresholds = project.thresholds;
    lines.push(
      `  - ${project.name} [${project.tier}] (${project.ok ? 'PASS' : 'FAIL'}): statements ${formatMetric(metrics.statements, thresholds.statements)}, branches ${formatMetric(metrics.branches, thresholds.branches)}, functions ${formatMetric(metrics.functions, thresholds.functions)}, lines ${formatMetric(metrics.lines, thresholds.lines)}`,
    );
  }
  lines.push('');
  lines.push('Evidence:');
  lines.push(`  - expanded preflight: ${result.evidence.expanded_preflight?.file ?? 'missing'}`);
  lines.push(`  - strict product: ${result.evidence.strict_product?.file ?? 'missing'}`);
  lines.push(`  - Bilibili real-chain: ${result.evidence.real_chain?.file ?? 'missing'}`);
  for (const platform of REQUIRED_REMOTE_PLATFORMS) {
    lines.push(`  - ${platform} remote signoff: ${result.evidence.remote_platforms[platform]?.file ?? 'missing'}`);
  }
  if (result.git.clean_required) {
    lines.push(`  - clean git required: dirty_count=${String(result.git.dirty_count)}`);
  }

  if (result.blockers.length > 0) {
    lines.push('');
    lines.push('Blockers:');
    for (const blocker of result.blockers) {
      lines.push(`  - [${blocker.severity}] ${blocker.code}: ${blocker.message}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

function writeGateReport(reportPath, result) {
  if (!reportPath) return null;
  const outputPath = resolve(process.cwd(), reportPath);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return outputPath;
}

function isDirectExecution() {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(resolve(entry)).href;
}

if (isDirectExecution()) {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    process.exit(0);
  }

  const result = runCompletionGate(options);
  const outputPath = writeGateReport(options.reportPath, result);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    process.stdout.write(formatConsoleReport(result));
    if (outputPath) {
      console.log(`Report written to ${outputPath}`);
    }
  }
  process.exit(result.status === 'passed' ? 0 : 1);
}
