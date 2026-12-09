import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createServer } from '../src/main.js';
import { getPrisma, disconnectPrisma } from '../src/lib/prisma.js';
import { createMemoryRepository } from '../src/infra/db/repositories/memory-repository.js';

describe('DELETE /api/admin/memory/items/:itemId (ISS-004)', () => {
  beforeEach(async () => {
    const prisma = getPrisma();
    await prisma.operationAuditLog.deleteMany();
    await prisma.memoryItem.deleteMany();
    await prisma.memorySpace.deleteMany();
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it('requires authentication, validates params, enforces space ownership, deletes item and writes audit log', async () => {
    const repo = createMemoryRepository();
    const spaceA = await repo.createSpace({ space_key: 'op:space-a', title: 'Space A' });
    const spaceB = await repo.createSpace({ space_key: 'op:space-b', title: 'Space B' });
    const item = await repo.upsertItem({
      space_id: spaceA.id,
      item_key: 'pref-1',
      content: 'prefers concise replies',
    });

    const app = createServer({
      settings: {
        apiKey: 'secret-admin-key',
      },
    });

    try {
      // 1. 未认证返回 401
      const unauth = await app.inject({
        method: 'DELETE',
        url: `/api/admin/memory/items/${item.id}`,
      });
      expect(unauth.statusCode).toBe(401);

      // 2. 非法 itemId 返回 400
      const invalidId = await app.inject({
        method: 'DELETE',
        url: '/api/admin/memory/items/not-a-number',
        headers: { 'x-api-key': 'secret-admin-key' },
      });
      expect(invalidId.statusCode).toBe(400);
      expect(invalidId.json()).toEqual({ detail: 'item_id_invalid' });

      // 3. 非法 space_id 返回 400
      const invalidSpace = await app.inject({
        method: 'DELETE',
        url: `/api/admin/memory/items/${item.id}?space_id=bad`,
        headers: { 'x-api-key': 'secret-admin-key' },
      });
      expect(invalidSpace.statusCode).toBe(400);
      expect(invalidSpace.json()).toEqual({ detail: 'space_id_invalid' });

      // 4. 跨空间删除被拒绝（返回 404，条目仍保留）
      const wrongSpace = await app.inject({
        method: 'DELETE',
        url: `/api/admin/memory/items/${item.id}?space_id=${spaceB.id}`,
        headers: { 'x-api-key': 'secret-admin-key' },
      });
      expect(wrongSpace.statusCode).toBe(404);
      expect(wrongSpace.json()).toEqual({ detail: 'memory_item_not_found' });

      // 5. 正确空间下删除成功并写入审计日志
      const okRes = await app.inject({
        method: 'DELETE',
        url: `/api/admin/memory/items/${item.id}?space_id=${spaceA.id}`,
        headers: { 'x-api-key': 'secret-admin-key' },
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json()).toMatchObject({
        ok: true,
        deleted: true,
        item: {
          id: item.id,
          space_id: spaceA.id,
          item_key: 'pref-1',
        },
      });

      const remaining = await repo.listItems({ spaceId: spaceA.id });
      expect(remaining).toHaveLength(0);

      const audits = await getPrisma().operationAuditLog.findMany({
        where: { action: 'memory_item_delete', target_id: item.id },
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]?.target_type).toBe('memory_item');
      expect(audits[0]?.ok).toBe(true);

      // 6. 重复删除返回 404
      const secondDelete = await app.inject({
        method: 'DELETE',
        url: `/api/admin/memory/items/${item.id}?space_id=${spaceA.id}`,
        headers: { 'x-api-key': 'secret-admin-key' },
      });
      expect(secondDelete.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
