import { startSidecarService } from '@bili-pet/sidecar-kit';

import { createServer } from './server.js';

startSidecarService({
  servicePrefix: 'douyin_sidecar',
  createServer: () => createServer(),
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
