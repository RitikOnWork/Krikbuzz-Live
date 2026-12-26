import http from 'node:http';
import { env } from './config/env.js';
import { createApp } from './app.js';
import { runMigrations } from './db/migrate.js';
import { runSeed } from './db/seed.js';
import { startDemoSimulator, stopDemoSimulator } from './engine/simulator.js';
import { attachWsHub } from './ws/hub.js';
import { closeRedisPubSub, startRedisPubSub } from './ws/pubsub.js';

async function bootstrap() {
  await runMigrations();
  await runSeed();
  await startRedisPubSub();

  const app = createApp();
  const server = http.createServer(app);
  const wsHub = attachWsHub(server);

  server.listen(env.port, () => {
    console.log(`Krikbuzz Live server listening on http://localhost:${env.port}`);
    startDemoSimulator(2500);
  });

  const shutdown = async () => {
    await stopDemoSimulator();
    await wsHub.close();
    await closeRedisPubSub();
    server.close();
  };

  process.on('SIGTERM', () => {
    void shutdown();
  });
  process.on('SIGINT', () => {
    void shutdown();
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start Krikbuzz Live server:', err);
  process.exit(1);
});
