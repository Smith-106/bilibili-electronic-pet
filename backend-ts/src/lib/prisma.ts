import 'dotenv/config';
import path from 'node:path';

import { PrismaClient } from '@prisma/client';
import { PrismaLibSql } from '@prisma/adapter-libsql';

import type { ConnectionStatus } from '../domain/contracts/runtime.js';
import { parseOptionalEnvInt } from './env-parse.js';
import { createLogger } from './logger.js';

const log = createLogger('prisma');

export const DEFAULT_DATABASE_URL = 'file:./dev.db';

let prismaSingleton: PrismaClient | null = null;

export function resolveDatabaseUrl(databaseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL): string {
  if (!databaseUrl.startsWith('file:')) {
    return databaseUrl;
  }

  const withoutScheme = databaseUrl.slice('file:'.length);
  const suffixIndex = withoutScheme.search(/[?#]/);
  const filePath = suffixIndex === -1 ? withoutScheme : withoutScheme.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? '' : withoutScheme.slice(suffixIndex);

  if (filePath === ':memory:') {
    return databaseUrl;
  }

  return `file:${path.resolve(filePath)}${suffix}`;
}

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  const url = resolveDatabaseUrl(databaseUrl);
  const concurrency = parseOptionalEnvInt(process.env.PRISMA_POOL_SIZE, 1, 128);
  const adapter = new PrismaLibSql({
    url,
    ...(concurrency != null ? { concurrency } : {}),
  });
  return new PrismaClient({ adapter });
}

export function getPrisma(): PrismaClient {
  if (!prismaSingleton) {
    prismaSingleton = createPrismaClient();
  }

  return prismaSingleton;
}

export async function disconnectPrisma(): Promise<void> {
  if (!prismaSingleton) {
    return;
  }

  await prismaSingleton.$disconnect();
  prismaSingleton = null;
}

/**
 * Database connectivity probe for readiness checks (H4 fix).
 *
 * entry (main.ts) 不再直接调 $queryRawUnsafe 越层 — 委派给本 helper.
 * 'SELECT 1' 无插值无 SQL 注入面 (硬编码常量), 仅验证 prisma 连通性.
 */
export async function checkDatabaseConnection(): Promise<ConnectionStatus> {
  try {
    await getPrisma().$queryRawUnsafe('SELECT 1');
    return { connected: true };
  } catch (error) {
    // SEC-003: /readiness 未认证, raw error.message (可含路径/schema/连接串片段) 经 readiness
    // blocker 进入 HTTP body (CWE-209). 服务端 console 保留原始诊断, 返回安全固定 enum.
    log.error('[checkDatabaseConnection] DB probe failed', error);
    return { connected: false, error: 'down' };
  }
}
