/**
 * Credential encryption/decryption service
 * Migrated from Python: app/services/platforms/bilibili.py (CredentialEncryption)
 *
 * Uses AES-256-GCM for encrypting sensitive Bilibili credentials before
 * database storage. Fail-closed: when no encryption key is configured,
 * encrypt/decrypt throw and the backend refuses to boot.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const STRICT_HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const MISSING_KEY_ERROR = 'CREDENTIAL_ENCRYPTION_KEY not configured (run scripts/generate-encryption-key.ts and set CREDENTIAL_ENCRYPTION_KEY)';

function parseStrictHexKey(rawKeyHex: string | undefined): Buffer | null {
  const keyHex = rawKeyHex?.trim();
  if (!keyHex || !STRICT_HEX_KEY_PATTERN.test(keyHex)) {
    return null;
  }
  try {
    const buf = Buffer.from(keyHex, 'hex');
    return buf.length === 32 ? buf : null;
  } catch {
    return null;
  }
}

function getEncryptionKey(): Buffer | null {
  const keyHex = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim() || process.env.BILIBILI_COOKIE_ENCRYPTION_KEY?.trim();
  return parseStrictHexKey(keyHex);
}

function getPreviousEncryptionKey(): Buffer | null {
  return parseStrictHexKey(process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS);
}

function decryptWithKey(raw: Buffer, key: Buffer): string {
  const iv = raw.subarray(0, IV_LENGTH);
  const authTag = raw.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const encrypted = raw.subarray(IV_LENGTH + AUTH_TAG_LENGTH);

  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(authTag);
  return decipher.update(encrypted).toString('utf8') + decipher.final('utf8');
}

export function isEncryptionAvailable(): boolean {
  return getEncryptionKey() !== null;
}

export function encrypt(plaintext: string): string {
  const key = getEncryptionKey();
  if (!key) throw new Error(MISSING_KEY_ERROR);

  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Format: base64(iv + authTag + ciphertext)
  return Buffer.concat([iv, authTag, encrypted]).toString('base64');
}

export function decrypt(ciphertext: string): string {
  const primaryKey = getEncryptionKey();
  if (!primaryKey) throw new Error(MISSING_KEY_ERROR);

  const raw = Buffer.from(ciphertext, 'base64');
  if (raw.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error('Invalid encrypted credential payload');
  }

  try {
    return decryptWithKey(raw, primaryKey);
  } catch (primaryError) {
    const previousKey = getPreviousEncryptionKey();
    if (previousKey && !previousKey.equals(primaryKey)) {
      return decryptWithKey(raw, previousKey);
    }
    throw primaryError;
  }
}
