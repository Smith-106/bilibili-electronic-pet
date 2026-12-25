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

    // W0-07: 补齐 PERF-001 / PERF-002 与热路径时间索引，清理 role_cards.key 冗余非唯一索引
    expect(indexNames.has('comments_created_at_idx')).toBe(true);
    expect(indexNames.has('observability_events_error_subclass_created_at_idx')).toBe(true);
    expect(indexNames.has('observability_events_event_type_created_at_idx')).toBe(true);
    expect(indexNames.has('publish_logs_source_status_published_at_idx')).toBe(true);
    expect(indexNames.has('role_cards_key_idx')).toBe(false);
    expect(indexNames.has('role_cards_key_key')).toBe(true);

    // W0-02: bilibili_videos aid / owner_mid / last_rpid 升级为 64-bit BIGINT，支持 > Int32 与大 rpid
    const videoCols = db.prepare(`PRAGMA table_info('bilibili_videos')`).all() as Array<{
      name: string;
      type: string;
    }>;
    const colTypes = new Map(videoCols.map((c) => [c.name, c.type.toUpperCase()]));
    expect(colTypes.get('aid')).toBe('BIGINT');
    expect(colTypes.get('owner_mid')).toBe('BIGINT');
    expect(colTypes.get('last_rpid')).toBe('BIGINT');
    db.prepare(
      `INSERT INTO bilibili_videos (bvid, aid, owner_mid, last_rpid) VALUES (?, ?, ?, ?)`
    ).run('BV1BigIntTest01', 112233445566n, 35467890123456n, 287654321098765n);
    const inserted = db
      .prepare(`SELECT aid, owner_mid, last_rpid FROM bilibili_videos WHERE bvid = ?`)
      .get('BV1BigIntTest01') as { aid: number | bigint; owner_mid: number | bigint; last_rpid: number | bigint };
    expect(BigInt(inserted.aid)).toBe(112233445566n);
    expect(BigInt(inserted.owner_mid)).toBe(35467890123456n);
    expect(BigInt(inserted.last_rpid)).toBe(287654321098765n);

    // entries/legacy-d46aa5c2: 确认无关表的历史唯一索引原名未被 RedefineIndex 破坏
    expect(indexNames.has('uq_memory_items_space_key')).toBe(true);
    expect(indexNames.has('uq_memory_grants_subject')).toBe(true);
    expect(indexNames.has('uq_identity_links_platform_external')).toBe(true);

    db.close();
  });
});
