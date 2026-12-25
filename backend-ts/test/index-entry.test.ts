import { beforeEach, describe, expect, it, vi } from 'vitest';

const listenMock = vi.fn();
const createServerMock = vi.fn(() => ({
  listen: listenMock,
}));
const disconnectPrismaMock = vi.fn(async () => undefined);
const closeCommentEventQueueMock = vi.fn(async () => undefined);
const isEncryptionAvailableMock = vi.fn(() => true);

vi.mock('../src/main.js', () => ({
  createServer: createServerMock,
}));

vi.mock('../src/lib/prisma.js', () => ({
  disconnectPrisma: () => disconnectPrismaMock(),
}));

vi.mock('../src/services/credential-crypto.js', () => ({
  isEncryptionAvailable: () => isEncryptionAvailableMock(),
}));

vi.mock('../src/services/backoff-decision.js', () => ({
  // Fire-and-forget at boot; the test only asserts createServer + listen ran.
  // The rebuild itself is exercised in backoff-decision.test.ts.
  rebuildBackoffFromDb: () => Promise.resolve(),
}));

vi.mock('../src/services/probe-scheduler.js', () => ({
  // F5: index.ts fires an immediate probe at boot + schedules it. The probe itself is
  // exercised in probe-scheduler.test.ts; here we stub it so the boot test does not
  // touch getPrisma (which this test does not mock).
  probeBilibiliAuthScheduler: () => Promise.resolve(),
}));

vi.mock('../src/server/comment-ingest.js', () => ({
  closeCommentEventQueue: () => closeCommentEventQueueMock(),
}));

describe('backend entrypoint', () => {
  beforeEach(() => {
    vi.resetModules();
    listenMock.mockReset();
    createServerMock.mockClear();
    disconnectPrismaMock.mockReset();
    closeCommentEventQueueMock.mockReset();
    isEncryptionAvailableMock.mockReset();
    isEncryptionAvailableMock.mockReturnValue(true);
  });

  it('starts the server with env port and host', async () => {
    const previousPort = process.env.PORT;
    const previousHost = process.env.HOST;
    const previousExit = process.exit;
    const previousError = console.error;
    const exitMock = vi.fn();
    const errorMock = vi.fn();

    process.env.PORT = '8123';
    process.env.HOST = '127.0.0.1';
    process.exit = exitMock as unknown as typeof process.exit;
    console.error = errorMock;

    try {
      await import('../src/index.js');
      await Promise.resolve();
      await Promise.resolve();

      expect(createServerMock).toHaveBeenCalledTimes(1);
      expect(listenMock).toHaveBeenCalledWith({ port: 8123, host: '127.0.0.1' });
      expect(exitMock).not.toHaveBeenCalled();
      expect(errorMock).not.toHaveBeenCalled();
    } finally {
      if (previousPort === undefined) delete process.env.PORT;
      else process.env.PORT = previousPort;
      if (previousHost === undefined) delete process.env.HOST;
      else process.env.HOST = previousHost;
      process.exit = previousExit;
      console.error = previousError;
    }
  });

  it('exits with code 1 when CREDENTIAL_ENCRYPTION_KEY is missing (boot guard fail-closed)', async () => {
    const previousExit = process.exit;
    const previousError = console.error;
    const exitMock = vi.fn((() => {
      throw new Error('process.exit:1');
    }) as never);
    const errorMock = vi.fn();
    isEncryptionAvailableMock.mockReturnValue(false);

    process.exit = exitMock as unknown as typeof process.exit;
    console.error = errorMock;

    try {
      await import('../src/index.js');
      await Promise.resolve();
      await Promise.resolve();

      expect(errorMock).toHaveBeenCalledWith(expect.stringContaining('[boot] CREDENTIAL_ENCRYPTION_KEY not configured'));
      expect(exitMock).toHaveBeenCalledWith(1);
      expect(createServerMock).not.toHaveBeenCalled();
    } finally {
      process.exit = previousExit;
      console.error = previousError;
    }
  });

  it('exits with code 1 when startup fails', async () => {
    const previousExit = process.exit;
    const previousError = console.error;
    const exitMock = vi.fn();
    const errorMock = vi.fn();
    listenMock.mockRejectedValueOnce(new Error('listen_failed'));

    process.exit = exitMock as unknown as typeof process.exit;
    console.error = errorMock;

    try {
      await import('../src/index.js');
      await Promise.resolve();
      await Promise.resolve();

      expect(errorMock).toHaveBeenCalledWith(expect.stringContaining('listen_failed'));
      expect(exitMock).toHaveBeenCalledWith(1);
    } finally {
      process.exit = previousExit;
      console.error = previousError;
    }
  });

  it('logs unhandled rejections', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await import('../src/index.js');

    process.emit('unhandledRejection', new Error('test rejection'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[server] Unhandled rejection'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('test rejection'));

    errorSpy.mockRestore();
  });

  it('exits with code 1 on uncaught exception', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitMock = vi.fn();
    const originalExit = process.exit;
    process.exit = exitMock as unknown as typeof process.exit;

    await import('../src/index.js');

    process.emit('uncaughtException', new Error('fatal crash'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[server] Uncaught exception'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('fatal crash'));
    expect(exitMock).toHaveBeenCalledWith(1);

    process.exit = originalExit;
    errorSpy.mockRestore();
  });

  it('disconnects Prisma on SIGTERM and exits', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const exitMock = vi.fn();
    const originalExit = process.exit;
    process.exit = exitMock as unknown as typeof process.exit;

    await import('../src/index.js');

    process.emit('SIGTERM');
    // Allow async gracefulShutdown to run
    await new Promise((resolve) => setImmediate(resolve));

    expect(closeCommentEventQueueMock).toHaveBeenCalled();
    expect(disconnectPrismaMock).toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('[server] Received SIGTERM, shutting down gracefully...'));
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('[server] Prisma disconnected successfully'));
    expect(exitMock).toHaveBeenCalledWith(0);

    process.exit = originalExit;
    infoSpy.mockRestore();
  });

  it('disconnects Prisma on SIGINT and exits', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const exitMock = vi.fn();
    const originalExit = process.exit;
    process.exit = exitMock as unknown as typeof process.exit;

    await import('../src/index.js');

    process.emit('SIGINT');
    await new Promise((resolve) => setImmediate(resolve));

    expect(closeCommentEventQueueMock).toHaveBeenCalled();
    expect(disconnectPrismaMock).toHaveBeenCalled();
    expect(exitMock).toHaveBeenCalledWith(0);

    process.exit = originalExit;
    infoSpy.mockRestore();
  });

  it('handles Prisma disconnection errors gracefully during shutdown', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitMock = vi.fn();
    const originalExit = process.exit;
    process.exit = exitMock as unknown as typeof process.exit;
    disconnectPrismaMock.mockRejectedValueOnce(new Error('disconnect failed'));

    await import('../src/index.js');

    process.emit('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[server] Error disconnecting Prisma'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('disconnect failed'));
    expect(exitMock).toHaveBeenCalledWith(0);

    process.exit = originalExit;
    errorSpy.mockRestore();
  });

  it('ignores duplicate SIGTERM signals (shuttingDown guard)', async () => {
    const exitMock = vi.fn();
    const originalExit = process.exit;
    process.exit = exitMock as unknown as typeof process.exit;

    await import('../src/index.js');

    process.emit('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));

    const callCount = disconnectPrismaMock.mock.calls.length;
    process.emit('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));

    // Second SIGTERM should be ignored (shuttingDown guard)
    expect(disconnectPrismaMock.mock.calls.length).toBe(callCount);

    process.exit = originalExit;
  });

  it('registers setStageReadyResolver at startup so API/Gateway evaluates stage readiness (W0-02)', async () => {
    const tracked = [
      'STAGE_REAL_PUBLISH_READY',
      'ANTIRISK_BACKOFF_ENABLED',
      'TIMING_ENGINE_ENABLED',
      'PASSIVE_RESPONSE_GATE_ENABLED',
      'ANTIRISK_C_RATE_LIMIT_ENABLED',
    ] as const;
    const saved = new Map<string, string | undefined>();
    for (const key of tracked) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }

    try {
      await import('../src/index.js');
      await Promise.resolve();
      await Promise.resolve();

      const { isStageRealPublishReady, __resetStageReadyResolverForTest } = await import(
        '../src/services/publisher-mode.js'
      );

      expect(isStageRealPublishReady()).toBe(false);
      process.env.STAGE_REAL_PUBLISH_READY = 'true';
      expect(isStageRealPublishReady()).toBe(true);
      process.env.ANTIRISK_BACKOFF_ENABLED = 'false';
      expect(isStageRealPublishReady()).toBe(false);

      __resetStageReadyResolverForTest();
    } finally {
      for (const key of tracked) {
        const previous = saved.get(key);
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    }
  });

  it('calls closeIdleConnections and enforces bounded SHUTDOWN_DRAIN_TIMEOUT_MS on hanging Fastify close (W1-02)', async () => {
    const trackedEnvKeys = ['SHUTDOWN_DRAIN_TIMEOUT_MS'] as const;
    const saved = Object.fromEntries(trackedEnvKeys.map((k) => [k, process.env[k]]));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const exitMock = vi.fn();
    const originalExit = process.exit;
    const closeIdleConnections = vi.fn();
    const closeAllConnections = vi.fn();
    const hangingClose = vi.fn(() => new Promise<void>(() => {}));

    process.env.SHUTDOWN_DRAIN_TIMEOUT_MS = '100';
    process.exit = exitMock as unknown as typeof process.exit;
    createServerMock.mockReturnValueOnce({
      listen: listenMock,
      close: hangingClose,
      server: { closeIdleConnections, closeAllConnections },
    } as never);

    try {
      await import('../src/index.js');
      await Promise.resolve();

      process.emit('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 180));

      expect(closeIdleConnections).toHaveBeenCalledOnce();
      expect(hangingClose).toHaveBeenCalledOnce();
      expect(closeAllConnections).toHaveBeenCalledOnce();
      expect(disconnectPrismaMock).toHaveBeenCalled();
      expect(exitMock).toHaveBeenCalledWith(0);
    } finally {
      process.exit = originalExit;
      for (const key of trackedEnvKeys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      warnSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });
});
