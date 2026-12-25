#!/usr/bin/env node
/**
 * Blocking Prisma schema-vs-migrations drift gate for CI & local verification (SPEC-007).
 *
 * Runs `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script`
 * and strips ONLY the 3 known historical SQLite RedefineIndex blocks (KB entries/legacy-d46aa5c2).
 * Exits non-zero if any other schema drift DDL remains.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const backendDir = path.resolve(repoRoot, 'backend-ts');

const KNOWN_SQLITE_REDEFINE_INDEX_BLOCKS = new Set([
  [
    '-- RedefineIndex',
    'DROP INDEX "uq_identity_links_platform_external";',
    'CREATE UNIQUE INDEX "identity_links_platform_external_id_key" ON "identity_links"("platform", "external_id");',
  ].join('\n'),
  [
    '-- RedefineIndex',
    'DROP INDEX "uq_memory_grants_subject";',
    'CREATE UNIQUE INDEX "memory_grants_space_id_subject_type_subject_id_key" ON "memory_grants"("space_id", "subject_type", "subject_id");',
  ].join('\n'),
  [
    '-- RedefineIndex',
    'DROP INDEX "uq_memory_items_space_key";',
    'CREATE UNIQUE INDEX "memory_items_space_id_item_key_key" ON "memory_items"("space_id", "item_key");',
  ].join('\n'),
]);

export function filterKnownPrismaMigrateDiffSql(rawSql) {
  const normalized = String(rawSql ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const filteredLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed === '-- This is an empty migration.') {
      continue;
    }
    if (trimmed.startsWith('Loaded Prisma config from ')) {
      continue;
    }
    if (trimmed === '-- RedefineIndex' && i + 2 < lines.length) {
      const candidateBlock = [
        lines[i].trim(),
        lines[i + 1].trim(),
        lines[i + 2].trim(),
      ].join('\n');
      if (KNOWN_SQLITE_REDEFINE_INDEX_BLOCKS.has(candidateBlock)) {
        i += 2;
        continue;
      }
    }
    filteredLines.push(lines[i]);
  }

  return filteredLines.join('\n').trim();
}

function runGate() {
  const prismaCliJs = path.resolve(backendDir, 'node_modules', 'prisma', 'build', 'index.js');
  const diffArgs = [
    'migrate',
    'diff',
    '--from-migrations',
    'prisma/migrations',
    '--to-schema',
    'prisma/schema.prisma',
    '--script',
  ];
  const result = existsSync(prismaCliJs)
    ? spawnSync(process.execPath, [prismaCliJs, ...diffArgs], {
        cwd: backendDir,
        encoding: 'utf8',
      })
    : spawnSync('npx', ['--no-install', 'prisma', ...diffArgs], {
        cwd: backendDir,
        encoding: 'utf8',
      });

  if (result.status !== 0) {
    console.error('[prisma-migrate-diff] prisma migrate diff failed:', result.stderr || result.stdout);
    process.exit(result.status ?? 1);
  }

  const remaining = filterKnownPrismaMigrateDiffSql(result.stdout);
  if (remaining) {
    console.error('[prisma-migrate-diff] Detected unmigrated Prisma schema drift:');
    console.error(remaining);
    process.exit(1);
  }

  console.log('[prisma-migrate-diff] PASS: 0 unmigrated schema drift statements.');
}

const isDirectRun = Boolean(process.argv[1]) && import.meta.url === `file://${path.resolve(process.argv[1]).replace(/\\/g, '/')}` ||
  (Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url));

if (isDirectRun) {
  runGate();
}
