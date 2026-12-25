import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockPrismaClient, mockPrismaLibSql } = vi.hoisted(() => ({
  mockPrismaClient: vi.fn(),
  mockPrismaLibSql: vi.fn(),
}));

vi.mock('@prisma/client', () => ({
  PrismaClient: mockPrismaClient,
}));

vi.mock('@prisma/adapter-libsql', () => ({
  PrismaLibSql: mockPrismaLibSql,
}));

const prismaModule = await import('../src/lib/prisma.js');
const { createMemoryService } = await import('../src/app/memory/memory-service.js');
const { createMemoryRepository, safeParseMetadata } = await import(
  '../src/infra/db/repositories/memory-repository.js'
);
const { isDomainHttpError } = await import('../src/lib/domain-errors.js');

afterEach(async () => {
  await prismaModule.disconnectPrisma();
  vi.restoreAllMocks();
  mockPrismaClient.mockReset();
  mockPrismaLibSql.mockReset();
  delete process.env.DATABASE_URL;
});

describe('prisma lib coverage branches', () => {
  it('resolves non-file, in-memory, relative, and env-backed database urls', () => {
    expect(prismaModule.resolveDatabaseUrl('libsql://remote.example/db')).toBe('libsql://remote.example/db');
    expect(prismaModule.resolveDatabaseUrl('file::memory:')).toBe('file::memory:');
    expect(prismaModule.resolveDatabaseUrl('file:./relative.db')).toMatch(/^file:.*relative\.db$/);

    process.env.DATABASE_URL = 'file:./from-env.db';
    expect(prismaModule.resolveDatabaseUrl()).toMatch(/^file:.*from-env\.db$/);
  });

  it('creates prisma clients with a libsql adapter and reuses the singleton until disconnect', async () => {
    const disconnect = vi.fn();
    const firstClient = { $disconnect: disconnect, marker: 'first' };
    mockPrismaLibSql.mockImplementation(function prismaLibSqlMock(args) {
      return { adapterArgs: args };
    });
    mockPrismaClient.mockImplementation(function prismaClientMock(args) {
      return { ...firstClient, ctorArgs: args };
    });

    const explicit = prismaModule.createPrismaClient('file::memory:');
    expect(mockPrismaLibSql).toHaveBeenLastCalledWith({ url: 'file::memory:' });
    expect(mockPrismaClient).toHaveBeenLastCalledWith({ adapter: { adapterArgs: { url: 'file::memory:' } } });
    expect(explicit).toMatchObject({ marker: 'first' });

    const singletonA = prismaModule.getPrisma();
    const singletonB = prismaModule.getPrisma();
    expect(singletonA).toBe(singletonB);

    await prismaModule.disconnectPrisma();
    expect(disconnect).toHaveBeenCalledTimes(1);

    await prismaModule.disconnectPrisma();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('memory service wrapper coverage branches', () => {
  function buildRepository() {
    return {
      listSpaces: vi.fn(async (filters) => [{ id: 1, filters }]),
      createSpace: vi.fn(async (input) => ({ id: 2, ...input })),
      listItems: vi.fn(async (filters) => [{ id: 3, filters }]),
      upsertItem: vi.fn(async (input) => ({ id: 4, ...input })),
      listGrants: vi.fn(async (filters) => [
        { id: 5, space_id: 9, filters },
        { id: 6, space_id: 9, filters },
      ]),
      upsertGrant: vi.fn(async (input) => ({ id: 7, ...input })),
      listIdentityLinks: vi.fn(async (filters) => [{ id: 8, filters }]),
      upsertIdentityLink: vi.fn(async (input) => ({ id: 9, ...input })),
    };
  }

  it('delegates all memory repository methods with normalized filters', async () => {
    const repository = buildRepository();
    const service = createMemoryService(repository as never);

    await expect(service.listSpaces({ limit: 5 })).resolves.toEqual([{ id: 1, filters: { limit: 5 } }]);
    await expect(service.listAccessibleSpaces('operator', 'alice')).resolves.toEqual([
      { id: 1, filters: { ids: [9] } },
    ]);
    await expect(service.createSpace({ space_key: 's', title: 'Space' })).resolves.toMatchObject({ space_key: 's' });
    await expect(service.listItems({ spaceId: 1 })).resolves.toEqual([{ id: 3, filters: { spaceId: 1 } }]);
    await expect(service.listSpaceItems(2)).resolves.toEqual([{ id: 3, filters: { spaceId: 2 } }]);
    await expect(service.upsertItem({ space_id: 1, item_key: 'i', content: 'body' })).resolves.toMatchObject({
      item_key: 'i',
    });
    await expect(service.listGrants({ subjectType: 'operator' })).resolves.toHaveLength(2);
    await expect(service.listSpaceGrants(3)).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ filters: { spaceId: 3 } })]),
    );
    await expect(service.listSubjectGrants('operator', 'bob')).resolves.toEqual(
      expect.arrayContaining([expect.objectContaining({ filters: { subjectType: 'operator', subjectId: 'bob' } })]),
    );
    await expect(
      service.grantSpaceAccess({ space_id: 1, subject_type: 'operator', subject_id: 'bob' }),
    ).resolves.toMatchObject({
      subject_id: 'bob',
    });
    await expect(service.listIdentityLinks({ platform: 'bilibili' })).resolves.toEqual([
      { id: 8, filters: { platform: 'bilibili' } },
    ]);
    await expect(
      service.linkIdentity({ subject_type: 'operator', subject_id: 'bob', external_id: 'uid' }),
    ).resolves.toMatchObject({
      external_id: 'uid',
    });

    expect(repository.listSpaces).toHaveBeenCalledWith({ ids: [9] });
    expect(repository.listGrants).toHaveBeenCalledWith({ subjectType: 'operator', subjectId: 'alice' });
  });

  it('returns no accessible spaces when there are no matching grants', async () => {
    const repository = buildRepository();
    repository.listGrants.mockResolvedValueOnce([]);
    const service = createMemoryService(repository as never);

    await expect(service.listAccessibleSpaces('operator', 'missing')).resolves.toEqual([]);

    expect(repository.listSpaces).not.toHaveBeenCalled();
  });
});

describe('memory repository hardening (W1-03)', () => {
  function createMockMemoryPrisma() {
    const ts = new Date('2026-12-25T00:00:00.000Z');
    return {
      ts,
      memorySpace: {
        findMany: vi.fn(async () => []),
        create: vi.fn(),
      },
      memoryItem: {
        findMany: vi.fn(async () => []),
        upsert: vi.fn(async (args) => ({
          id: 10,
          space_id: args.create.space_id,
          item_key: args.create.item_key,
          content: args.create.content,
          content_type: args.create.content_type,
          source: args.create.source,
          item_metadata: args.update.item_metadata ?? '{"preserved":true}',
          created_at: ts,
          updated_at: ts,
        })),
        findFirst: vi.fn(),
        delete: vi.fn(),
      },
      memoryGrant: {
        findMany: vi.fn(async () => []),
        upsert: vi.fn(async (args) => ({
          id: 20,
          space_id: args.create.space_id,
          subject_type: args.create.subject_type,
          subject_id: args.create.subject_id,
          access_level: args.create.access_level,
          created_at: ts,
          updated_at: ts,
        })),
        findFirst: vi.fn(),
        delete: vi.fn(),
      },
      identityLink: {
        findMany: vi.fn(async () => []),
        findUnique: vi.fn(async () => null),
        upsert: vi.fn(async (args) => ({
          id: 30,
          subject_type: args.create.subject_type,
          subject_id: args.create.subject_id,
          platform: args.create.platform,
          external_id: args.create.external_id,
          display_name: args.create.display_name,
          created_at: ts,
          updated_at: ts,
        })),
      },
    };
  }

  it('pushes skip/take pagination directly into Prisma queries including offset >= 1000', async () => {
    const prisma = createMockMemoryPrisma();
    const repo = createMemoryRepository(prisma as never);

    await repo.listSpaces({ offset: 1200, limit: 25 });
    await repo.listItems({ spaceId: 1, offset: 1500, limit: 50 });
    await repo.listGrants({ spaceId: 1, offset: 1100, limit: 15 });
    await repo.listIdentityLinks({ platform: 'bilibili', offset: 2000, limit: 10 });

    expect(prisma.memorySpace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 1200, take: 25 }),
    );
    expect(prisma.memoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 1500, take: 50 }),
    );
    expect(prisma.memoryGrant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 1100, take: 15 }),
    );
    expect(prisma.identityLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 2000, take: 10 }),
    );
  });

  it('handles corrupt item_metadata JSON safely without crashing reads', async () => {
    const prisma = createMockMemoryPrisma();
    prisma.memoryItem.findMany.mockResolvedValueOnce([
      {
        id: 1,
        space_id: 2,
        item_key: 'corrupt',
        content: 'hello',
        content_type: 'note',
        source: 'operator',
        item_metadata: '{bad-json',
        created_at: prisma.ts,
        updated_at: prisma.ts,
      },
      {
        id: 2,
        space_id: 2,
        item_key: 'array-meta',
        content: 'world',
        content_type: 'note',
        source: 'operator',
        item_metadata: '[1,2,3]',
        created_at: prisma.ts,
        updated_at: prisma.ts,
      },
    ]);
    const repo = createMemoryRepository(prisma as never);

    const items = await repo.listItems({ spaceId: 2 });
    expect(items.map((item) => item.item_metadata)).toEqual([{}, {}]);
    expect(safeParseMetadata('{"confidence":0.9}')).toEqual({ confidence: 0.9 });
  });

  it('preserves existing item_metadata in upsertItem when omitted on update', async () => {
    const prisma = createMockMemoryPrisma();
    const repo = createMemoryRepository(prisma as never);

    const updated = await repo.upsertItem({
      space_id: 1,
      item_key: 'pref',
      content: 'updated text',
    });

    const callArg = prisma.memoryItem.upsert.mock.calls[0]?.[0];
    expect('item_metadata' in callArg.update).toBe(false);
    expect(callArg.create.item_metadata).toBe('{}');
    expect(updated.item_metadata).toEqual({ preserved: true });

    await repo.upsertItem({
      space_id: 1,
      item_key: 'pref',
      content: 'explicit metadata',
      item_metadata: { confidence: 0.95 },
    });
    const secondArg = prisma.memoryItem.upsert.mock.calls[1]?.[0];
    expect(secondArg.update.item_metadata).toBe('{"confidence":0.95}');
  });

  it('validates grant access_level, supports revokeGrant, and blocks cross-subject identity hijack', async () => {
    const prisma = createMockMemoryPrisma();
    const repo = createMemoryRepository(prisma as never);

    // 1. invalid access_level rejected
    await expect(
      repo.upsertGrant({
        space_id: 1,
        subject_type: 'operator',
        subject_id: 'alice',
        access_level: 'root',
      }),
    ).rejects.toSatisfy((error: unknown) => isDomainHttpError(error) && error.statusCode === 400);

    // 2. revokeGrant deletes when present and returns null when absent
    prisma.memoryGrant.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 77,
      space_id: 1,
      subject_type: 'operator',
      subject_id: 'alice',
      access_level: 'write',
      created_at: prisma.ts,
      updated_at: prisma.ts,
    });
    prisma.memoryGrant.delete.mockResolvedValueOnce({
      id: 77,
      space_id: 1,
      subject_type: 'operator',
      subject_id: 'alice',
      access_level: 'write',
      created_at: prisma.ts,
      updated_at: prisma.ts,
    });
    await expect(repo.revokeGrant!({ grantId: 77 })).resolves.toBeNull();
    await expect(repo.revokeGrant!({ grantId: 77, spaceId: 1 })).resolves.toMatchObject({ id: 77, space_id: 1 });

    // 3. cross-subject hijack throws 409 unless allowReassign: true
    prisma.identityLink.findUnique.mockResolvedValue({
      id: 30,
      subject_type: 'operator',
      subject_id: 'owner-a',
      platform: 'bilibili',
      external_id: 'ext-1',
      display_name: 'Owner A',
      created_at: prisma.ts,
      updated_at: prisma.ts,
    });
    await expect(
      repo.upsertIdentityLink({
        subject_type: 'operator',
        subject_id: 'attacker-b',
        platform: 'bilibili',
        external_id: 'ext-1',
      }),
    ).rejects.toSatisfy((error: unknown) => isDomainHttpError(error) && error.statusCode === 409);

    // 同主体更新允许
    await expect(
      repo.upsertIdentityLink({
        subject_type: 'operator',
        subject_id: 'owner-a',
        platform: 'bilibili',
        external_id: 'ext-1',
        display_name: 'Owner A Updated',
      }),
    ).resolves.toMatchObject({ subject_id: 'owner-a' });

    // 显式 allowReassign 允许改绑
    await expect(
      repo.upsertIdentityLink({
        subject_type: 'operator',
        subject_id: 'new-owner-c',
        platform: 'bilibili',
        external_id: 'ext-1',
        allowReassign: true,
      }),
    ).resolves.toMatchObject({ subject_id: 'new-owner-c' });
  });
});
