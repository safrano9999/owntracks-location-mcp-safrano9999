import { readConfig, LocationError } from './config.js';
import { createService } from './server.js';

try {
  const service = createService(readConfig());
  await service.start();
  console.log('OwnTracks Location MCP ready');
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 10000); deadline.unref();
    await service.close(); process.exit(0);
  };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
} catch (error) {
  console.error(error instanceof LocationError ? error.code : 'startup_failed');
  process.exit(1);
}
