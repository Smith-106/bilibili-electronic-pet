#!/usr/bin/env node
/**
 * Prisma 7 + effect (GHSA-7589-6fvf-x4pw) 安全守卫与上游修复追踪脚本 (ISS-010)
 *
 * 1. 阻断 `npm audit fix --force` 等误操作将 Prisma 7 破坏性降级到 Prisma 6
 * 2. 校验 lockfile 中解析到的 `effect` 版本严格高于 3.22.0（修复 ReDoS 漏洞）
 * 3. 检查 `@prisma/config` 上游是否已将 `effect` 依赖升级到 >3.22.0，提示何时可移除本地 override
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_REPO_ROOT = resolve(__dirname, '..');

export function parseSemver(raw) {
  const match = String(raw ?? '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
  };
}

export function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function evaluatePrismaCveGuard(pkg, lockfile) {
  const errors = [];
  const notices = [];
  const packages = lockfile?.packages ?? {};

  const prismaVersion = packages['node_modules/prisma']?.version ?? pkg?.devDependencies?.prisma ?? '';
  const clientVersion = packages['node_modules/@prisma/client']?.version ?? pkg?.dependencies?.['@prisma/client'] ?? '';
  const prismaConfigEntry = packages['node_modules/@prisma/config'];
  const effectEntry = packages['node_modules/effect'];

  const prismaSemver = parseSemver(prismaVersion);
  const clientSemver = parseSemver(clientVersion);
  const effectSemver = parseSemver(effectEntry?.version);
  const patchedFloor = { major: 3, minor: 22, patch: 0 };

  if (!prismaSemver || prismaSemver.major < 7) {
    errors.push(`prisma version "${prismaVersion}" must stay >= 7.0.0 (prevent breaking downgrade to Prisma 6).`);
  }
  if (!clientSemver || clientSemver.major < 7) {
    errors.push(`@prisma/client version "${clientVersion}" must stay >= 7.0.0.`);
  }
  if (!effectSemver || compareSemver(effectSemver, patchedFloor) <= 0) {
    errors.push(
      `Resolved effect version "${effectEntry?.version ?? 'missing'}" is vulnerable to GHSA-7589-6fvf-x4pw (requires > 3.22.0).`
    );
  }

  const upstreamEffectRange = prismaConfigEntry?.dependencies?.effect ?? null;
  const upstreamSemver = upstreamEffectRange ? parseSemver(upstreamEffectRange) : null;
  const hasOverride = Boolean(pkg?.overrides?.effect);
  const upstreamPatched = Boolean(upstreamSemver && compareSemver(upstreamSemver, patchedFloor) > 0);

  if (upstreamPatched && hasOverride) {
    notices.push(
      `Upstream @prisma/config (${prismaConfigEntry?.version ?? 'unknown'}) now requests effect "${upstreamEffectRange}" (>3.22.0); local overrides.effect can be removed.`
    );
  } else if (!upstreamPatched) {
    notices.push(
      `Tracking ISS-010: upstream @prisma/config (${prismaConfigEntry?.version ?? 'unknown'}) still requests effect "${upstreamEffectRange ?? 'unknown'}"; local overrides.effect ("${pkg?.overrides?.effect ?? 'none'}") mitigates GHSA-7589-6fvf-x4pw.`
    );
  }

  return {
    ok: errors.length === 0,
    prismaVersion: prismaVersion || null,
    clientVersion: clientVersion || null,
    prismaConfigVersion: prismaConfigEntry?.version ?? null,
    upstreamEffectRange,
    resolvedEffectVersion: effectEntry?.version ?? null,
    upstreamPatched,
    hasOverride,
    errors,
    notices,
  };
}

export function runPrismaCveGuard(repoRoot = DEFAULT_REPO_ROOT) {
  const pkgPath = resolve(repoRoot, 'backend-ts', 'package.json');
  const lockPath = resolve(repoRoot, 'backend-ts', 'package-lock.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const lockfile = JSON.parse(readFileSync(lockPath, 'utf8'));
  return evaluatePrismaCveGuard(pkg, lockfile);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === __filename;
if (isMain) {
  const result = runPrismaCveGuard();
  for (const notice of result.notices) {
    console.info(`[prisma-cve-guard] ${notice}`);
  }
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`[prisma-cve-guard] FAIL: ${err}`);
    }
    process.exit(1);
  }
  console.info(
    `[prisma-cve-guard] PASS: prisma=${result.prismaVersion}, @prisma/client=${result.clientVersion}, effect=${result.resolvedEffectVersion}`
  );
}
