import { readConfig, LocationError } from './config.js';
import { createService } from './server.js';

try {
  const service = createService(readConfig(), () => { console.error('mqtt_broker_stopped'); void stop(1); });
  let stopping = false;
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 10000); deadline.unref();
    await service.close(); process.exit(code);
  };
  process.on('SIGTERM', () => stop()); process.on('SIGINT', () => stop());
  await service.start();
  console.log('OwnTracks Location MCP ready');
} catch (error) {
  console.error(error instanceof LocationError ? error.code : 'startup_failed');
  process.exit(1);
}
