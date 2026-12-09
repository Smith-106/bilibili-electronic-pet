import { createServer } from './server.js';

async function main(): Promise<void> {
  const app = createServer();
  const portRaw = Number.parseInt(process.env.PORT ?? '8080', 10);
  const port = Number.isFinite(portRaw) && portRaw >= 1 && portRaw <= 65535 ? portRaw : 8080;
  const host = process.env.HOST ?? '0.0.0.0';

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'douyin_sidecar_shutting_down');
    try {
      await app.close();
    } catch (error) {
      app.log.error({ err: error }, 'douyin_sidecar_close_failed');
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port, host });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
