import WebSocket from 'ws';

interface BallWsMsg {
  type: 'ball';
  seq: number;
  matchId: string;
  serverTs: number;
}

function toWsBase(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : url.protocol === 'http:' ? 'ws:' : url.protocol;
  return url.toString().replace(/\/$/, '');
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

interface ClientTracker {
  id: number;
  ws: WebSocket;
  seqs: number[];
  delaysMs: number[];
  lastSeq: number;
}

function connectClient(wsBase: string, id: number, since: number): Promise<ClientTracker> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${since}`);
    const tracker: ClientTracker = {
      id,
      ws,
      seqs: [],
      delaysMs: [],
      lastSeq: since,
    };

    ws.on('open', () => resolve(tracker));
    ws.on('error', (err) => reject(err));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; seq?: number; serverTs?: number };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        const ballMsg = msg as BallWsMsg;
        if (ballMsg.seq <= tracker.lastSeq) {
          throw new Error(
            `Client ${tracker.id} received out-of-order/duplicate seq ${ballMsg.seq} after ${tracker.lastSeq}`,
          );
        }
        if (tracker.seqs.length > 0 && ballMsg.seq !== tracker.lastSeq + 1) {
          throw new Error(
            `Client ${tracker.id} missed seq between ${tracker.lastSeq} and ${ballMsg.seq}`,
          );
        }
        tracker.seqs.push(ballMsg.seq);
        tracker.lastSeq = ballMsg.seq;
        if (typeof ballMsg.serverTs === 'number') {
          tracker.delaysMs.push(Math.max(0, Date.now() - ballMsg.serverTs));
        }
      }
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const baseUrl = (process.argv[2] ?? 'http://localhost:4000').replace(/\/$/, '');
  const wsBase = toWsBase(baseUrl);
  const TOTAL_CLIENTS = 50;
  const DROP_COUNT = 10;

  const matchesRes = await fetch(`${baseUrl}/api/matches`);
  const matchesJson = (await matchesRes.json()) as {
    matches?: Array<{ id: string; lastSeq?: number }>;
  };
  const demo = matchesJson.matches?.find((m) => m.id === 'demo');
  const startSince = Math.max(0, (demo?.lastSeq ?? 0) - 3);

  console.log(
    `Connecting ${TOTAL_CLIENTS} WebSocket clients to ${wsBase}/ws?matchId=demo&since=${startSince} ...`,
  );
  const clients = await Promise.all(
    Array.from({ length: TOTAL_CLIENTS }, (_, i) => connectClient(wsBase, i, startSince)),
  );

  // Wait up to 15s for every client to receive at least 3 balls (replay + live).
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (clients.every((c) => c.seqs.length >= 3)) {
      break;
    }
    await sleep(250);
  }

  const allDelays: number[] = [];
  for (const c of clients) {
    if (c.seqs.length === 0) {
      throw new Error(`Client ${c.id} received 0 balls during live window`);
    }
    allDelays.push(...c.delaysMs);
  }

  allDelays.sort((a, b) => a - b);
  const p50 = percentile(allDelays, 50);
  const p95 = percentile(allDelays, 95);
  const max = allDelays[allDelays.length - 1] ?? 0;

  console.log(
    `All ${TOTAL_CLIENTS} clients received ordered balls. Delivery delay (ms): p50=${p50}, p95=${p95}, max=${max}`,
  );

  // Drop 10 clients and record their lastSeq.
  const dropped = clients.slice(0, DROP_COUNT).map((c) => {
    const lastSeq = c.lastSeq;
    c.ws.close();
    return { id: c.id, lastSeq };
  });

  // Wait for ~2 more balls to be emitted while the 10 clients are offline.
  await sleep(6000);

  // Reconnect the 10 dropped clients with their lastSeq.
  console.log(`Reconnecting ${DROP_COUNT} dropped clients with since=<lastSeq> ...`);
  const reconnected = await Promise.all(
    dropped.map((d) => connectClient(wsBase, d.id, d.lastSeq)),
  );

  // Wait for replay + at least 1 live ball.
  await sleep(4500);

  const referenceSeq = clients[DROP_COUNT].lastSeq;
  for (const rc of reconnected) {
    if (rc.seqs.length === 0) {
      throw new Error(`Reconnected client ${rc.id} received 0 replay/live balls`);
    }
    if (rc.lastSeq < referenceSeq) {
      throw new Error(
        `Reconnected client ${rc.id} behind live tip (${rc.lastSeq} < ${referenceSeq})`,
      );
    }
  }

  for (const c of [...clients.slice(DROP_COUNT), ...reconnected]) {
    c.ws.close();
  }

  console.log('Load test & reconnect replay PASSED.');
}

main().catch((err) => {
  console.error('Load test FAILED:', err);
  process.exit(1);
});
