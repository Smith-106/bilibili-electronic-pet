import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockPrisma = {
  bilibiliCredential: {
    findFirst: vi.fn(),
  },
};

vi.mock('../src/lib/prisma.js', () => ({
  getPrisma: () => mockPrisma,
}));

const mockDecrypt = vi.fn((ciphertext: string) => ciphertext);

vi.mock('../src/services/credential-crypto.js', () => ({
  decrypt: (ciphertext: string) => mockDecrypt(ciphertext),
  encrypt: vi.fn(),
  isEncryptionAvailable: vi.fn(),
}));

const { loadBilibiliRuntimeConfig } = await import('../src/services/bilibili-runtime-config.js');

const trackedEnvKeys = [
  'BILIBILI_SESSDATA',
  'BILIBILI_BILI_JCT',
  'BILIBILI_BUVID3',
  'BILIBILI_BUVID4',
  'BILIBILI_DEDEUSERID',
  'BILIBILI_BASE_URL',
  'BILIBILI_USER_AGENT',
  'BILIBILI_TIMEOUT',
  'BILIBILI_RETRIES',
  'CREDENTIAL_ENCRYPTION_KEY',
] as const;

const originalEnv = Object.fromEntries(trackedEnvKeys.map((key) => [key, process.env[key]])) as Record<
  (typeof trackedEnvKeys)[number],
  string | undefined
>;

function clearCredentialEnv(): void {
  for (const key of trackedEnvKeys) {
    delete process.env[key];
  }
}

function restoreCredentialEnv(): void {
  clearCredentialEnv();
  for (const key of trackedEnvKeys) {
    if (originalEnv[key] !== undefined) {
      process.env[key] = originalEnv[key];
    }
  }
}

beforeEach(() => {
  mockPrisma.bilibiliCredential.findFirst.mockReset();
  clearCredentialEnv();
});

afterAll(() => {
  restoreCredentialEnv();
});

describe('loadBilibiliRuntimeConfig', () => {
  it('prefers the active database credential over environment variables', async () => {
    process.env.BILIBILI_SESSDATA = 'env-sess';
    process.env.BILIBILI_BILI_JCT = 'env-jct';
    process.env.BILIBILI_BUVID3 = 'env-buvid';

    mockPrisma.bilibiliCredential.findFirst.mockResolvedValue({
      id: 7,
      name: '主账号',
      sessdata: 'db-sess',
      bili_jct: 'db-jct',
      buvid3: 'db-buvid',
      buvid4: 'db-buvid4',
    });

    const config = await loadBilibiliRuntimeConfig();

    expect(mockPrisma.bilibiliCredential.findFirst).toHaveBeenCalledWith({
      where: { is_active: true },
      orderBy: [{ updated_at: 'desc' }, { id: 'desc' }],
    });
    expect(config).toMatchObject({
      source: 'database',
      credentialId: 7,
      credentialName: '主账号',
      sessdata: 'db-sess',
      biliJct: 'db-jct',
      buvid: 'db-buvid',
      buvid4: 'db-buvid4',
      baseUrl: 'https://api.bilibili.com',
      timeout: 30000,
      retries: 3,
    });
  });

  it('falls back to environment variables when the active database credential is incomplete', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.BILIBILI_SESSDATA = 'env-sess';
    process.env.BILIBILI_BILI_JCT = 'env-jct';
    process.env.BILIBILI_BUVID3 = 'env-buvid';
    process.env.BILIBILI_TIMEOUT = '15000';
    process.env.BILIBILI_RETRIES = '5';

    mockPrisma.bilibiliCredential.findFirst.mockResolvedValue({
      id: 8,
      name: '半残凭证',
      sessdata: '',
      bili_jct: 'db-jct',
      buvid3: '',
      buvid4: null,
    });

    const config = await loadBilibiliRuntimeConfig();

    expect(config).toMatchObject({
      source: 'environment',
      credentialId: null,
      credentialName: null,
      sessdata: 'env-sess',
      biliJct: 'env-jct',
      buvid: 'env-buvid',
      timeout: 15000,
      retries: 5,
    });
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });

  it('uses a fully configured environment credential when no active database credential exists', async () => {
    process.env.BILIBILI_SESSDATA = 'env-sess';
    process.env.BILIBILI_BILI_JCT = 'env-jct';
    process.env.BILIBILI_BUVID3 = 'env-buvid3';
    process.env.BILIBILI_BUVID4 = 'env-buvid4';
    process.env.BILIBILI_DEDEUSERID = '10086';
    process.env.BILIBILI_BASE_URL = 'https://custom.bilibili.test';
    process.env.BILIBILI_USER_AGENT = 'RuntimeConfigTest/1.0';
    process.env.BILIBILI_TIMEOUT = '45000';
    process.env.BILIBILI_RETRIES = '6';

    mockPrisma.bilibiliCredential.findFirst.mockResolvedValue(null);

    const config = await loadBilibiliRuntimeConfig();

    expect(config).toMatchObject({
      source: 'environment',
      credentialId: null,
      credentialName: null,
      sessdata: 'env-sess',
      biliJct: 'env-jct',
      buvid: 'env-buvid3',
      buvid4: 'env-buvid4',
      dedeuserid: '10086',
      baseUrl: 'https://custom.bilibili.test',
      userAgent: 'RuntimeConfigTest/1.0',
      timeout: 45000,
      retries: 6,
    });
  });

  it('falls back to environment variables when the database lookup fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.BILIBILI_SESSDATA = 'env-sess';
    process.env.BILIBILI_BILI_JCT = 'env-jct';
    process.env.BILIBILI_BUVID3 = 'env-buvid';

    mockPrisma.bilibiliCredential.findFirst.mockRejectedValue(new Error('db unavailable'));

    const config = await loadBilibiliRuntimeConfig();

    expect(config).toMatchObject({
      source: 'environment',
      sessdata: 'env-sess',
      biliJct: 'env-jct',
      buvid: 'env-buvid',
    });
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });

  it('normalizes nullish database credential fields before falling back to environment variables', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.BILIBILI_SESSDATA = 'env-sess';
    process.env.BILIBILI_BILI_JCT = 'env-jct';
    process.env.BILIBILI_BUVID3 = 'env-buvid';

    mockPrisma.bilibiliCredential.findFirst.mockResolvedValue({
      id: 9,
      name: 'nullish credential',
      sessdata: null,
      bili_jct: null,
      buvid3: null,
      buvid4: undefined,
    });

    const config = await loadBilibiliRuntimeConfig();

    expect(config).toMatchObject({
      source: 'environment',
      sessdata: 'env-sess',
      biliJct: 'env-jct',
      buvid: 'env-buvid',
    });
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[bilibili] Active credential 9 is incomplete; falling back to environment variables'),
    );
    warnSpy.mockRestore();
  });

  it('includes non-Error database failure messages in fallback warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.BILIBILI_SESSDATA = 'env-sess';
    process.env.BILIBILI_BILI_JCT = 'env-jct';
    process.env.BILIBILI_BUVID3 = 'env-buvid';

    mockPrisma.bilibiliCredential.findFirst.mockRejectedValue('string failure');

    await expect(loadBilibiliRuntimeConfig()).resolves.toMatchObject({
      source: 'environment',
    });
    expect(warnSpy.mock.calls[0][0]).toContain('string failure');
    warnSpy.mockRestore();
  });

  it('returns null when database lookup fails and environment credentials are incomplete', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.BILIBILI_SESSDATA = 'env-sess';
    delete process.env.BILIBILI_BILI_JCT;
    process.env.BILIBILI_BUVID3 = 'env-buvid';

    mockPrisma.bilibiliCredential.findFirst.mockRejectedValue(new Error('db unavailable'));

    const config = await loadBilibiliRuntimeConfig();

    expect(config).toBeNull();
    expect(warnSpy).toHaveBeenCalledOnce();
    warnSpy.mockRestore();
  });

  it('returns null when neither the database nor the environment provides a usable credential', async () => {
    mockPrisma.bilibiliCredential.findFirst.mockResolvedValue(null);

    const config = await loadBilibiliRuntimeConfig();

    expect(config).toBeNull();
  });

  it('refuses to fall back to environment variables when the active credential cannot be decrypted', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.BILIBILI_SESSDATA = 'env-sess';
    process.env.BILIBILI_BILI_JCT = 'env-jct';
    process.env.BILIBILI_BUVID3 = 'env-buvid';

    // BUG-006: a decrypt failure (rotated key / corrupted ciphertext) MUST NOT silently fall
    // back to env — that would mask the credential-store failure and publish with the wrong
    // persona. Simulate decrypt throwing (the real behavior on GCM authTag mismatch).
    mockDecrypt.mockImplementation(() => {
      throw new Error('Unsupported state or unable to authenticate data');
    });

    mockPrisma.bilibiliCredential.findFirst.mockResolvedValue({
      id: 10,
      name: '加密凭证',
      sessdata: 'encrypted-sessdata',
      bili_jct: 'encrypted-bili-jct',
      buvid3: 'db-buvid',
      buvid4: null,
    });

    const config = await loadBilibiliRuntimeConfig();

    // Returns null (not env fallback) so postReply throws NotConfiguredError and the
    // operator sees the real root cause (credential_decrypt_failed) instead of a silent
    // env swap that publishes with the wrong persona.
    expect(config).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('could not be decrypted'));
    errorSpy.mockRestore();
  });
});
