/**
 * Bilibili video and credential database queries.
 */

import type {
  BilibiliVideo as PrismaBilibiliVideo,
  BilibiliCredential as PrismaBilibiliCredential,
} from '@prisma/client';
import { getPrisma } from '../lib/prisma.js';

export async function getBilibiliVideoById(id: number): Promise<PrismaBilibiliVideo | null> {
  const prisma = getPrisma();
  return prisma.bilibiliVideo.findUnique({ where: { id } });
}

export async function updateBilibiliVideoPollEnabled(id: number, pollEnabled: boolean): Promise<void> {
  const prisma = getPrisma();
  await prisma.bilibiliVideo.update({ where: { id }, data: { poll_enabled: pollEnabled } });
}

export async function deleteBilibiliVideo(id: number): Promise<void> {
  const prisma = getPrisma();
  await prisma.bilibiliVideo.delete({ where: { id } });
}

export async function countCommentsByVideoId(videoId: string): Promise<number> {
  const prisma = getPrisma();
  return prisma.comment.count({ where: { video_id: videoId } });
}

export async function listBilibiliCredentials(limit: number): Promise<PrismaBilibiliCredential[]> {
  const prisma = getPrisma();
  return prisma.bilibiliCredential.findMany({ orderBy: { updated_at: 'desc' }, take: limit });
}

export async function countBilibiliCredentials(): Promise<number> {
  const prisma = getPrisma();
  return prisma.bilibiliCredential.count();
}

export async function getBilibiliCredentialById(id: number): Promise<PrismaBilibiliCredential | null> {
  const prisma = getPrisma();
  return prisma.bilibiliCredential.findUnique({ where: { id } });
}

export async function createBilibiliCredential(data: {
  name: string;
  sessdata: string;
  bili_jct: string;
  buvid3: string;
  buvid4: string | null;
  is_active: boolean;
  expires_at: Date | null;
}): Promise<PrismaBilibiliCredential> {
  const prisma = getPrisma();
  return prisma.bilibiliCredential.create({ data });
}

export async function activateBilibiliCredential(id: number): Promise<PrismaBilibiliCredential | null> {
  const prisma = getPrisma();
  return prisma.$transaction(async (tx) => {
    const existing = await tx.bilibiliCredential.findUnique({ where: { id } });
    if (!existing) {
      return null;
    }
    await tx.bilibiliCredential.updateMany({ data: { is_active: false } });
    return tx.bilibiliCredential.update({ where: { id }, data: { is_active: true } });
  });
}

export async function deleteBilibiliCredential(id: number): Promise<void> {
  const prisma = getPrisma();
  await prisma.bilibiliCredential.delete({ where: { id } });
}
