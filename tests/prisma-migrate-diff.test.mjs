import test from 'node:test';
import assert from 'node:assert/strict';

import { filterKnownPrismaMigrateDiffSql } from '../scripts/check-prisma-migrate-diff.mjs';

test('filterKnownPrismaMigrateDiffSql strips ONLY the 3 known historical SQLite RedefineIndex blocks', () => {
  const knownOnly = [
    'Loaded Prisma config from prisma.config.ts.',
    '',
    '-- RedefineIndex',
    'DROP INDEX "uq_identity_links_platform_external";',
    'CREATE UNIQUE INDEX "identity_links_platform_external_id_key" ON "identity_links"("platform", "external_id");',
    '',
    '-- RedefineIndex',
    'DROP INDEX "uq_memory_grants_subject";',
    'CREATE UNIQUE INDEX "memory_grants_space_id_subject_type_subject_id_key" ON "memory_grants"("space_id", "subject_type", "subject_id");',
    '',
    '-- RedefineIndex',
    'DROP INDEX "uq_memory_items_space_key";',
    'CREATE UNIQUE INDEX "memory_items_space_id_item_key_key" ON "memory_items"("space_id", "item_key");',
  ].join('\n');

  assert.equal(filterKnownPrismaMigrateDiffSql(knownOnly), '');
  assert.equal(filterKnownPrismaMigrateDiffSql('-- This is an empty migration.\n'), '');
});

test('filterKnownPrismaMigrateDiffSql preserves any unexpected schema drift DDL', () => {
  const drifted = [
    '-- RedefineIndex',
    'DROP INDEX "uq_identity_links_platform_external";',
    'CREATE UNIQUE INDEX "identity_links_platform_external_id_key" ON "identity_links"("platform", "external_id");',
    '',
    '-- AlterTable',
    'ALTER TABLE "comments" ADD COLUMN "unexpected_col" TEXT;',
  ].join('\n');

  const remaining = filterKnownPrismaMigrateDiffSql(drifted);
  assert.match(remaining, /ALTER TABLE "comments" ADD COLUMN "unexpected_col" TEXT;/);
});
