import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Prisma schema index migration (ISS-007)', () => {
  it('applies clean additive/drop index DDL without RedefineIndex side effects', () => {
    const db = new DatabaseSync(':memory:');
    const migrationsDir = path.resolve(__dirname, '../prisma/migrations');
    const dirs = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    for (const dir of dirs) {
      const sql = readFileSync(path.join(migrationsDir, dir, 'migration.sql'), 'utf8');
      db.exec(sql);
    }

    const rows = db
      .prepare(`SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'`)
      .all() as Array<{ name: string; tbl_name: string }>;
    const indexNames = new Set(rows.map((r) => r.name));

    // ISS-007: 新建复合索引生效，冗余索引移除，唯一索引保留
    expect(indexNames.has('comments_video_id_created_at_idx')).toBe(true);
    expect(indexNames.has('publish_logs_status_created_at_idx')).toBe(true);
    expect(indexNames.has('comments_canonical_comment_id_idx')).toBe(false);
    expect(indexNames.has('comments_canonical_comment_id_key')).toBe(true);

    // entries/legacy-d46aa5c2: 确认无关表的历史唯一索引原名未被 RedefineIndex 破坏
    expect(indexNames.has('uq_memory_items_space_key')).toBe(true);
    expect(indexNames.has('uq_memory_grants_subject')).toBe(true);
    expect(indexNames.has('uq_identity_links_platform_external')).toBe(true);

    db.close();
  });
});
