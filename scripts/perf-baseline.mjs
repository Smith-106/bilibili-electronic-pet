#!/usr/bin/env node
/**
 * Performance baseline orchestrator (PERF-BASE-001).
 *
 * One command reruns the baseline and writes a timestamped, comparable
 * result file under perf/baseline/:
 *
 *   npm run perf:baseline                                   # backend bench + frontend build-size
 *   node scripts/perf-baseline.mjs --skip-frontend          # backend DB key paths only
 *   node scripts/perf-baseline.mjs --http --api-key "$KEY"  # also probe live HTTP endpoints on :3000
 *
 * Sections:
 *   backend  — backend-ts/scripts/perf-baseline.ts (key data-access paths,
 *              p50/p95/mean + per-run query count on a seeded temp SQLite DB).
 *   frontend — `vite build` output chunk sizes (raw + gzip) for the admin SPA,
 *              plus the configured manualChunks split (react-vendor, query-vendor, ui-vendor).
 *   http     — Optional live API probe against /health, /readiness (with x-api-key),
 *              and /companion/state-v2 (default base URL: http://127.0.0.1:3000).
 *
 * Output: perf/baseline/baseline-<ISO-ts>.json  (and perf/baseline/latest.json).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const backendDir = path.join(root, 'backend-ts');
const frontendDir = path.join(root, 'frontend');
const outDir = path.join(root, 'perf', 'baseline');

export const DEFAULT_HTTP_BASE_URL = 'http://127.0.0.1:3000';
export const FRONTEND_MANUAL_CHUNKS = ['react-vendor', 'query-vendor', 'ui-vendor'];
export const HTTP_ENDPOINTS = [
  { name: 'http.health', path: '/health', auth: false },
  { name: 'http.readiness', path: '/readiness', auth: true },
  { name: 'http.companion_state_v2', path: '/companion/state-v2', auth: false },
];

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

export function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const options = {
    skipFrontend: false,
    skipBackend: false,
    skipHttp: false,
    enableHttp: Boolean(env.PERF_BASE_URL),
    baseUrl: String(env.PERF_BASE_URL || DEFAULT_HTTP_BASE_URL).trim(),
    apiKey: String(env.API_KEY || env.ADMIN_API_KEY || '').trim(),
    sessionToken: String(env.ADMIN_SESSION_TOKEN || '').trim(),
    runs: 40,
    seed: 2000,
    httpRuns: 10,
    httpTimeoutMs: 10_000,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const current = argv[i];
    const next = argv[i + 1];

    if (current === '--help' || current === '-h') {
      options.help = true;
      continue;
    }
    if (current === '--skip-frontend') {
      options.skipFrontend = true;
      continue;
    }
    if (current === '--skip-backend') {
      options.skipBackend = true;
      continue;
    }
    if (current === '--skip-http') {
      options.skipHttp = true;
      options.enableHttp = false;
      continue;
    }
    if (current === '--http') {
      options.enableHttp = true;
      continue;
    }
    if (current === '--base-url' && next) {
      options.baseUrl = next.trim();
      options.enableHttp = true;
      i += 1;
      continue;
    }
    if (current.startsWith('--base-url=')) {
      options.baseUrl = current.slice('--base-url='.length).trim();
      options.enableHttp = true;
      continue;
    }
    if (current === '--api-key' && next) {
      options.apiKey = next.trim();
      i += 1;
      continue;
    }
    if (current.startsWith('--api-key=')) {
      options.apiKey = current.slice('--api-key='.length).trim();
      continue;
    }
    if (current === '--session-token' && next) {
      options.sessionToken = next.trim();
      i += 1;
      continue;
    }
    if (current.startsWith('--session-token=')) {
      options.sessionToken = current.slice('--session-token='.length).trim();
      continue;
    }
    if (current === '--runs' && next) {
      const parsed = Number.parseInt(next, 10);
      if (Number.isFinite(parsed) && parsed > 0) options.runs = parsed;
      i += 1;
      continue;
    }
    if (current.startsWith('--runs=')) {
      const parsed = Number.parseInt(current.slice('--runs='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.runs = parsed;
      continue;
    }
    if (current === '--seed' && next) {
      const parsed = Number.parseInt(next, 10);
      if (Number.isFinite(parsed) && parsed > 0) options.seed = parsed;
      i += 1;
      continue;
    }
    if (current.startsWith('--seed=')) {
      const parsed = Number.parseInt(current.slice('--seed='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.seed = parsed;
      continue;
    }
    if (current === '--http-runs' && next) {
      const parsed = Number.parseInt(next, 10);
      if (Number.isFinite(parsed) && parsed > 0) options.httpRuns = parsed;
      i += 1;
      continue;
    }
    if (current.startsWith('--http-runs=')) {
      const parsed = Number.parseInt(current.slice('--http-runs='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.httpRuns = parsed;
      continue;
    }
    if (current === '--http-timeout-ms' && next) {
      const parsed = Number.parseInt(next, 10);
      if (Number.isFinite(parsed) && parsed > 0) options.httpTimeoutMs = parsed;
      i += 1;
      continue;
    }
    if (current.startsWith('--http-timeout-ms=')) {
      const parsed = Number.parseInt(current.slice('--http-timeout-ms='.length), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.httpTimeoutMs = parsed;
    }
  }

  return options;
}

function usage() {
  return `Usage:
  node scripts/perf-baseline.mjs [options]

Options:
  --skip-backend             Skip SQLite backend key-path benchmark.
  --skip-frontend            Skip admin frontend build-size measurement.
  --http                     Enable live HTTP probe (/health, /readiness, /companion/state-v2).
  --skip-http                Disable live HTTP probe even when PERF_BASE_URL is set.
  --base-url <url>           Live API base URL (default: ${DEFAULT_HTTP_BASE_URL}; implies --http).
  --api-key <key>            API key sent as x-api-key for /readiness (or API_KEY / ADMIN_API_KEY env).
  --session-token <token>    Optional x-admin-session header for /readiness.
  --runs <number>            Backend DB benchmark iterations (default: 40).
  --seed <number>            Backend DB seeded rows per table (default: 2000).
  --http-runs <number>       HTTP probe samples per endpoint (default: 10).
  --http-timeout-ms <ms>     Per-request HTTP timeout in ms (default: 10000).
`;
}

function run(cmd, args, cwd, extraEnv = {}) {
  return spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
}

function formatSpawnFailure(res, label) {
  if (res.error) {
    return `${label} spawn error: ${res.error.message}`;
  }
  const detail = (res.stderr || res.stdout || '').trim().slice(-2000);
  return `${label} exited with code ${String(res.status ?? 'unknown')}${detail ? `: ${detail}` : ''}`;
}

function parseJsonFromStdout(stdout) {
  const trimmed = String(stdout ?? '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const startIndex = trimmed.indexOf('{');
    const endIndex = trimmed.lastIndexOf('}');
    if (startIndex !== -1 && endIndex > startIndex) {
      return JSON.parse(trimmed.slice(startIndex, endIndex + 1));
    }
    throw new Error('stdout did not contain a valid JSON object');
  }
}

export function buildHttpHeaders({ auth = false, apiKey = '', sessionToken = '' } = {}) {
  const headers = {
    Accept: 'application/json',
  };
  if (auth) {
    if (apiKey) headers['x-api-key'] = apiKey;
    if (sessionToken) headers['x-admin-session'] = sessionToken;
  }
  return headers;
}

export function summarizeSamples(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { runs: 0, min_ms: 0, p50_ms: 0, p95_ms: 0, max_ms: 0, mean_ms: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pct = (p) => {
    const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[Math.max(0, idx)];
  };
  const mean = sorted.reduce((acc, value) => acc + value, 0) / sorted.length;
  return {
    runs: sorted.length,
    min_ms: Number(sorted[0].toFixed(3)),
    p50_ms: Number(pct(50).toFixed(3)),
    p95_ms: Number(pct(95).toFixed(3)),
    max_ms: Number(sorted[sorted.length - 1].toFixed(3)),
    mean_ms: Number(mean.toFixed(3)),
  };
}

// ── Backend key-path bench ──
function benchBackend(options) {
  const res = run(
    npxCmd,
    ['tsx', 'scripts/perf-baseline.ts', '--runs', String(options.runs), '--seed', String(options.seed)],
    backendDir,
  );
  if (res.error || res.status !== 0) {
    return { ok: false, error: formatSpawnFailure(res, 'backend perf-baseline') };
  }
  try {
    return { ok: true, report: parseJsonFromStdout(res.stdout) };
  } catch (error) {
    return {
      ok: false,
      error: `backend JSON parse failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// ── Frontend build + bundle size ──
function benchFrontend() {
  const distDir = path.join(backendDir, 'public', 'admin');
  const build = run(npmCmd, ['run', 'build'], frontendDir, { BUILD_OUT_DIR: distDir });
  if (build.error || build.status !== 0) {
    return { ok: false, error: formatSpawnFailure(build, 'frontend build') };
  }
  const assetsDir = path.join(distDir, 'assets');
  const hasAssetsDir = existsSync(assetsDir);
  const dir = hasAssetsDir ? assetsDir : distDir;
  const files = [];
  let totalRaw = 0;
  let totalGzip = 0;
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).filter((f) => /\.(js|css)$/.test(f))) {
      const fp = path.join(dir, name);
      const buf = readFileSync(fp);
      const raw = buf.length;
      const gz = gzipSync(buf).length;
      totalRaw += raw;
      totalGzip += gz;
      files.push({
        file: hasAssetsDir ? `assets/${name}` : name,
        bytes: raw,
        gzip_bytes: gz,
      });
    }
    files.sort((a, b) => b.gzip_bytes - a.gzip_bytes);
  }
  const indexHtml = path.join(distDir, 'index.html');
  const entry = files.find((f) => f.file.endsWith('.js')) ?? null;
  return {
    ok: true,
    report: {
      kind: 'frontend-build-size',
      out_dir: path.relative(root, distDir),
      manual_chunks: [...FRONTEND_MANUAL_CHUNKS],
      largest_entry_js: entry,
      totals: { files: files.length, raw_bytes: totalRaw, gzip_bytes: totalGzip },
      index_html_bytes: existsSync(indexHtml) ? statSync(indexHtml).size : null,
      files,
    },
  };
}

// ── Optional live HTTP endpoint latency probe ──
export async function benchHttpEndpoints(options, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: 'global fetch is unavailable in this Node runtime' };
  }

  let baseUrl;
  try {
    baseUrl = new URL(options.baseUrl || DEFAULT_HTTP_BASE_URL);
  } catch (error) {
    return {
      ok: false,
      error: `invalid base URL "${options.baseUrl}": ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const results = [];
  const errors = [];

  for (const endpoint of HTTP_ENDPOINTS) {
    const targetUrl = new URL(endpoint.path, baseUrl).toString();
    const headers = buildHttpHeaders({
      auth: endpoint.auth,
      apiKey: options.apiKey,
      sessionToken: options.sessionToken,
    });
    const samples = [];
    let lastStatus = null;
    let endpointError = null;

    for (let runIndex = 0; runIndex < options.httpRuns; runIndex += 1) {
      const started = performance.now();
      try {
        const response = await fetchImpl(targetUrl, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(options.httpTimeoutMs),
        });
        await response.text();
        const elapsed = performance.now() - started;
        lastStatus = response.status;
        if (!response.ok) {
          const authHint =
            endpoint.auth && (response.status === 401 || response.status === 403)
              ? ' (pass --api-key or set API_KEY for x-api-key header)'
              : '';
          endpointError = `HTTP ${response.status} from ${endpoint.path}${authHint}`;
          break;
        }
        samples.push(elapsed);
      } catch (error) {
        endpointError = `${endpoint.path} request failed: ${error instanceof Error ? error.message : String(error)}`;
        break;
      }
    }

    if (endpointError) {
      errors.push(`${endpoint.name}: ${endpointError}`);
      results.push({
        name: endpoint.name,
        url: targetUrl,
        ok: false,
        http_status: lastStatus,
        error: endpointError,
      });
    } else {
      results.push({
        name: endpoint.name,
        url: targetUrl,
        ok: true,
        http_status: lastStatus,
        ...summarizeSamples(samples),
      });
    }
  }

  return {
    ok: errors.length === 0,
    error: errors.length > 0 ? errors.join('; ') : undefined,
    report: {
      kind: 'http-endpoint-baseline',
      base_url: baseUrl.toString().replace(/\/+$/, ''),
      auth_header_configured: Boolean(options.apiKey || options.sessionToken),
      runs: options.httpRuns,
      results,
    },
  };
}

function resolveGitCommit() {
  const res = run('git', ['rev-parse', '--short', 'HEAD'], root);
  if (res.error || res.status !== 0) return null;
  return res.stdout?.trim() || null;
}

async function main() {
  const options = parseArgs();
  if (options.help) {
    console.log(usage());
    return;
  }

  mkdirSync(outDir, { recursive: true });
  const backend = options.skipBackend ? { ok: true, skipped: true } : benchBackend(options);
  const frontend = options.skipFrontend ? { ok: true, skipped: true } : benchFrontend();
  const http = options.enableHttp && !options.skipHttp
    ? await benchHttpEndpoints(options)
    : {
        ok: true,
        skipped: true,
        reason: `pass --http or --base-url ${DEFAULT_HTTP_BASE_URL} to probe /health, /readiness, and /companion/state-v2`,
      };

  const report = {
    kind: 'perf-baseline',
    generated_at: new Date().toISOString(),
    git_commit: resolveGitCommit(),
    sections: {
      backend: backend.ok ? backend.report ?? backend : { error: backend.error },
      frontend: frontend.ok ? frontend.report ?? frontend : { error: frontend.error },
      http: http.ok ? http.report ?? http : { error: http.error, ...(http.report ? { report: http.report } : {}) },
    },
    comparison_notes: {
      unbounded_query_fix:
        'pollAllVideos 由无界 findMany 改为 id 游标分批 (POLL_VIDEO_BATCH_SIZE 默认200上限1000): ' +
        '全部 enabled 视频仍覆盖, 但单批驻留内存有界 — 见 backend 路径 videos.* 与 changelog PERF-002.',
    },
  };

  const ts = report.generated_at.replace(/[:.]/g, '-');
  const file = path.join(outDir, `baseline-${ts}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(path.join(outDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log(`[perf-baseline] wrote ${path.relative(root, file)}`);
  if (backend.ok && backend.report?.results) {
    console.log('  backend key paths (p50 / p95 ms, queries/run):');
    for (const r of backend.report.results) {
      console.log(
        `    ${r.name.padEnd(46)} p50=${String(r.p50_ms).padStart(8)}  p95=${String(r.p95_ms).padStart(8)}  q=${r.queries_per_run?.p50 ?? '-'}`,
      );
    }
  } else if (!backend.ok) {
    console.error('  backend bench failed:', backend.error);
  }

  if (frontend.ok && frontend.report?.totals) {
    const t = frontend.report.totals;
    console.log(`  frontend admin bundle: ${t.files} files, ${(t.raw_bytes / 1024).toFixed(1)} KiB raw, ${(t.gzip_bytes / 1024).toFixed(1)} KiB gzip`);
    for (const f of frontend.report.files.slice(0, 6)) {
      console.log(`    ${f.file.padEnd(40)} ${(f.gzip_bytes / 1024).toFixed(1)} KiB gzip`);
    }
  } else if (!frontend.ok) {
    console.error('  frontend build failed:', frontend.error);
  }

  if (http.report?.results) {
    console.log(`  live HTTP endpoints (${http.report.base_url}):`);
    for (const r of http.report.results) {
      if (r.ok) {
        console.log(
          `    ${r.name.padEnd(28)} status=${r.http_status}  p50=${String(r.p50_ms).padStart(7)}ms  p95=${String(r.p95_ms).padStart(7)}ms`,
        );
      } else {
        console.error(`    ${r.name.padEnd(28)} FAIL: ${r.error}`);
      }
    }
  } else if (!http.ok) {
    console.error('  http probe failed:', http.error);
  }

  if (!backend.ok || !frontend.ok || !http.ok) process.exitCode = 1;
}

function isDirectExecution() {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectExecution()) {
  main().catch((error) => {
    console.error('[perf-baseline] unexpected failure:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
