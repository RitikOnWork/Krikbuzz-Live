import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../server/src/app.js';
import { runMigrations } from '../server/src/db/migrate.js';
import { runSeed } from '../server/src/db/seed.js';
import { pool } from '../server/src/db/pool.js';
import { ingestBall } from '../server/src/engine/ingest.js';
import { attachWsHub, validateWsParams } from '../server/src/ws/hub.js';

describe('WebSocket Parameter Validation', () => {
  it('accepts valid matchId and since values', () => {
    expect(validateWsParams('/ws?matchId=demo&since=0')).toEqual({ matchId: 'demo', since: 0 });
    expect(validateWsParams('/ws?matchId=match_1-a')).toEqual({ matchId: 'match_1-a', since: 0 });
    expect(validateWsParams('/ws?matchId=demo&since=42')).toEqual({ matchId: 'demo', since: 42 });
  });

  it('rejects missing/invalid matchId or negative/non-integer since', () => {
    expect(validateWsParams('/ws?since=0')).toBeNull();
    expect(validateWsParams('/ws?matchId=bad$id&since=0')).toBeNull();
    expect(validateWsParams('/ws?matchId=demo&since=-1')).toBeNull();
    expect(validateWsParams('/ws?matchId=demo&since=abc')).toBeNull();
    expect(validateWsParams('/other?matchId=demo&since=0')).toBeNull();
  });
});

describe('WebSocket No-Gap Reconnect Integration', () => {
  let server: http.Server;
  let closeHub: () => Promise<void>;
  let wsBase: string;

  beforeAll(async () => {
    await runMigrations();
    await runSeed();

    const app = createApp();
    server = http.createServer(app);
    const hub = attachWsHub(server, { heartbeatMs: 60_000 });
    closeHub = hub.close;

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          wsBase = `ws://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (closeHub) await closeHub();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
  });

  it('replays missed balls and streams concurrent arriving balls with zero gaps or duplicates', async () => {
    const first = await ingestBall('demo', { runsBatter: 1 });
    const second = await ingestBall('demo', { runsBatter: 4 });
    const reconnectSince = first.ball.seq;

    const receivedSeqs: number[] = [];
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${reconnectSince}`);

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        receivedSeqs.push(msg.seq);
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });

    // Trigger balls concurrently while the socket is replaying/transitioning to live.
    const third = await ingestBall('demo', { runsBatter: 2 });
    const fourth = await ingestBall('demo', { runsBatter: 6 });

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        if (receivedSeqs.includes(fourth.ball.seq)) {
          resolve();
        } else if (Date.now() > deadline) {
          reject(new Error(`Timed out waiting for seq ${fourth.ball.seq}; got ${receivedSeqs.join(',')}`));
        } else {
          setTimeout(check, 25);
        }
      };
      check();
    });

    ws.close();

    expect(receivedSeqs).toEqual([second.ball.seq, third.ball.seq, fourth.ball.seq]);
  });
});
