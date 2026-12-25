#!/usr/bin/env node
/**
 * 契约单一真源生成器 (ISS: 前后端类型一致)
 *
 * 从后端 wire 契约源 backend-ts/src/server/contracts.ts 抽取导出类型，
 * 生成 frontend/src/lib/contracts.generated.ts 供 admin-api.ts 消费。
 *
 * - 纯类型输出，不含任何后端运行时 import → 前端 bundle 不引入后端依赖。
 * - 同输入同输出：同一 contracts.ts 产出逐字节一致的生成物。
 * - 前端读取的兼容别名字段 (后端 wire 不返回但页面防御性访问, 恒为 undefined)
 *   通过 `& { alias?: ... }` 交叉补充，真源字段仍全部来自后端契约。
 *
 * 用法: node scripts/gen-frontend-contracts.mjs   (或 npm run gen:contracts)
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'backend-ts/src/server/contracts.ts');
const PLATFORM_SRC = join(ROOT, 'backend-ts/src/domain/contracts/platform.ts');
const PET_SRC = join(ROOT, 'backend-ts/src/domain/contracts/pet.ts');
const RUNTIME_SRC = join(ROOT, 'backend-ts/src/domain/contracts/runtime.ts');
const OUT = join(ROOT, 'frontend/src/lib/contracts.generated.ts');

const RUNTIME_WIRE_TYPES = [
  'BilibiliDiagnostics',
];

const PLATFORM_WIRE_TYPES = [
  'PlatformCapabilityStatus',
  'PlatformCapabilityDescriptor',
  'PlatformConnectionSnapshot',
];

// Pet Core 契约类型（PetActionName 从 PET_ACTION_NAMES 提取为纯联合类型）
const PET_WIRE_TYPES = [
  'CompanionInteractionKind',
  'CompanionInteraction',
  'PetNeedSnapshot',
  'PetRelationshipState',
  'PetProgressState',
  'PetProfile',
  'PetProactiveSignal',
  'PetCoreStateSnapshot',
  'CompanionState',
  'CompanionStateV2',
  'CompanionActionEnvelope',
];

// 需要从 backend-ts/src/server/contracts.ts 抽取的完整 14 类 Admin 契约类型
const SERVER_WIRE_TYPES = [
  'RoleCardValue',
  'RoleCard',
  'KnowledgeEntry',
  'MemorySpace',
  'MemoryGrant',
  'MemoryItem',
  'IdentityLink',
  'ReplyJob',
  'BilibiliVideo',
  'AdminJobItem',
  'AdminBilibiliCredential',
  'AdminOverviewResponse',
  'AdminMetricsOverviewResponse',
  'AdminObservabilitySummary',
  'AdminObservabilitySummaryResponse',
  'AdminAuditSummaryResponse',
  'AdminAuditLogItem',
  'AdminAuditLogsResponse',
  'AdminGatewayLogItem',
  'AdminGatewayLogsListResponse',
  'DailyMetricPoint',
  'AdminDailyMetricsResponse',
  'AdminKnowledgeListResponse',
  'AdminKnowledgeItemResponse',
  'StyleProfileResponse',
  'RoleProfileResponse',
  'AdminRoleCardsResponse',
  'AdminRoleCardItemResponse',
  'AdminMemorySpacesResponse',
  'AdminMemorySpaceItemResponse',
  'AdminMemoryItemsResponse',
  'AdminMemoryItemResponse',
  'AdminMemoryGrantsResponse',
  'AdminMemoryGrantItemResponse',
  'AdminMemoryIdentityLinksResponse',
  'AdminMemoryIdentityLinkItemResponse',
  'AdminJobsListResponse',
  'AdminJobDetailResponse',
  'AdminBatchActionItemResult',
  'AdminBatchActionResponse',
  'AdminCommentRecord',
  'AdminCommentsListResponse',
  'AdminCommentDetailResponse',
  'AdminBilibiliStatusResponse',
  'AdminBilibiliVideosResponse',
  'AdminBilibiliCredentialsResponse',
  'AdminPlatformsResponse',
  'AdminPlatformControlResponse',
  'AdminPetOverviewResponse',
  'AdminPetActionResponse',
  'ReadinessStatusResponse',
];

function extractConstStringUnion(source, constName, sourceLabel) {
  const regex = new RegExp(`export const ${constName} = (\\[[^\\]]+\\]) as const;`);
  const match = source.match(regex);
  if (!match) throw new Error(`${constName} not found in ${sourceLabel}`);
  return JSON.parse(match[1].replace(/'/g, '"'))
    .map((name) => `'${name}'`)
    .join(' | ');
}

function extractType(source, name) {
  const match = new RegExp(`(?:^|\\r?\\n)export type ${name} = `).exec(source);
  if (!match) throw new Error(`contract type not found: ${name}`);
  const declStart = match.index + match[0].length;
  const decl = source.slice(declStart);
  // 类型体可能是 `{ ... }` (object) 或 `'a' | 'b'` (union) —— 用括弧配平找语句结尾
  let depth = 0;
  let end = -1;
  for (let j = 0; j < decl.length; j++) {
    const c = decl[j];
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ';' && depth === 0) {
      end = j;
      break;
    }
  }
  if (end === -1) throw new Error(`unterminated contract type: ${name}`);
  return decl.slice(0, end).replace(/\r\n/g, '\n').trim();
}

const source = readFileSync(SRC, 'utf8');
const platformSource = readFileSync(PLATFORM_SRC, 'utf8');
const petSource = readFileSync(PET_SRC, 'utf8');
const runtimeSource = readFileSync(RUNTIME_SRC, 'utf8');
const parts = [];

parts.push(`// GENERATED FILE — DO NOT EDIT.
// 由 scripts/gen-frontend-contracts.mjs 从以下单一真源生成:
// - backend-ts/src/domain/contracts/runtime.ts
// - backend-ts/src/domain/contracts/platform.ts
// - backend-ts/src/domain/contracts/pet.ts
// - backend-ts/src/server/contracts.ts
// 重新生成: npm run gen:contracts
`);

// 1. Runtime domain contracts
for (const contractName of RUNTIME_WIRE_TYPES) {
  parts.push(`export type ${contractName} = ${extractType(runtimeSource, contractName)};\n`);
}

// 2. Platform domain contracts
const platformNamesUnion = extractConstStringUnion(platformSource, 'PLATFORM_NAMES', 'domain/contracts/platform.ts');
parts.push(`export type PlatformName = ${platformNamesUnion};\n`);
for (const contractName of PLATFORM_WIRE_TYPES) {
  parts.push(`export type ${contractName} = ${extractType(platformSource, contractName)};\n`);
}

// 3. Pet Core domain contracts
const petActionNamesUnion = extractConstStringUnion(petSource, 'PET_ACTION_NAMES', 'domain/contracts/pet.ts');
parts.push(`export type PetActionName = ${petActionNamesUnion};\n`);
for (const contractName of PET_WIRE_TYPES) {
  parts.push(`export type ${contractName} = ${extractType(petSource, contractName)};\n`);
}

// 4. Server Admin API wire contracts (14 endpoints)
for (const contractName of SERVER_WIRE_TYPES) {
  parts.push(`export type ${contractName} = ${extractType(source, contractName)};\n`);
}

// 5. 前端消费别名: 后端 wire 字段 + 前端防御性别名 (恒为 undefined 的兼容读) 与语义别名。
parts.push(`/** admin-api Job 视图 = 后端 AdminJobItem wire。 */
export type Job = AdminJobItem;

/** admin-api BilibiliVideo 视图 = 后端 wire + 兼容别名 (video_id/enabled 恒为 undefined)。 */
export type BilibiliVideoView = BilibiliVideo & { video_id?: number; enabled?: boolean };

/** admin-api BilibiliCredential 视图 = 后端 wire + 兼容别名 (credential_id/active 恒为 undefined)。 */
export type BilibiliCredentialView = AdminBilibiliCredential & { credential_id?: number; active?: boolean };

/** admin-api RoleCard 视图 = 后端 wire + 兼容别名 (active 为 is_active 别名)。 */
export type RoleCardView = RoleCard & { active?: boolean };

/** admin-api MemorySpace 视图 = 后端 wire。 */
export type MemorySpaceView = MemorySpace;

/** admin-api MemoryItem 视图 = 后端 wire。 */
export type MemoryItemView = MemoryItem;

/** admin-api MemoryIdentityLink 视图 = 后端 IdentityLink wire。 */
export type MemoryIdentityLink = IdentityLink;

/** admin-api KnowledgeDocument 视图 = 后端 KnowledgeEntry wire。 */
export type KnowledgeDocument = KnowledgeEntry;

/** admin-api AuditLog 视图 = 后端 AdminAuditLogItem wire。 */
export type AuditLog = AdminAuditLogItem;

/** admin-api AuditLogSummary 视图 = 后端 AdminAuditSummaryResponse wire。 */
export type AuditLogSummary = AdminAuditSummaryResponse;

/** admin-api GatewayPublishLog 视图 = 后端 AdminGatewayLogItem wire。 */
export type GatewayPublishLog = AdminGatewayLogItem;

/** admin-api PetOverview 视图 = 后端 AdminPetOverviewResponse wire。 */
export type PetOverview = AdminPetOverviewResponse;

/** admin-api PlatformConnection 视图 = 后端 PlatformConnectionSnapshot wire。 */
export type PlatformConnection = PlatformConnectionSnapshot;
`);

writeFileSync(OUT, parts.join('\n'), 'utf8');
console.log(`generated ${OUT}`);
