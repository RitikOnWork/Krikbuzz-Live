import WebSocket from 'ws';

function toWsBase(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString().replace(/\/$/, '');
}

function collectBalls(wsBase: string, label: string, durationMs: number): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const seqs: number[] = [];
    const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=0`);
    let lastSeq = 0;

    ws.on('error', reject);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        if (msg.seq <= lastSeq) {
          reject(new Error(`[${label}] Out-of-order or duplicate seq ${msg.seq} after ${lastSeq}`));
          ws.close();
          return;
        }
        if (seqs.length > 0 && msg.seq !== lastSeq + 1) {
          reject(new Error(`[${label}] Gap detected between ${lastSeq} and ${msg.seq}`));
          ws.close();
          return;
        }
        lastSeq = msg.seq;
        seqs.push(msg.seq);
      }
    });

    setTimeout(() => {
      ws.close();
      resolve(seqs);
    }, durationMs);
  });
}

async function main() {
  const url1 = process.argv[2] ?? 'http://localhost:4001';
  const url2 = process.argv[3] ?? 'http://localhost:4002';

  const [h1, h2] = await Promise.all([
    fetch(`${url1}/api/health`).then((r) => r.json()),
    fetch(`${url2}/api/health`).then((r) => r.json()),
  ]);
  console.log('Health:', { app1: h1, app2: h2 });

  const [seqs1, seqs2] = await Promise.all([
    collectBalls(toWsBase(url1), 'app1', 8000),
    collectBalls(toWsBase(url2), 'app2', 8000),
  ]);

  if (seqs1.length === 0 || seqs2.length === 0) {
    throw new Error(`Expected live balls on both instances, got app1=${seqs1.length}, app2=${seqs2.length}`);
  }

  const overlap = seqs1.filter((s) => seqs2.includes(s));
  if (overlap.length === 0) {
    throw new Error('Expected overlapping seqs delivered across app1 and app2 via Redis pub/sub');
  }

  console.log(
    `Multi-instance pub/sub PASSED: app1 received ${seqs1.length} balls, app2 received ${seqs2.length} balls, overlap=${overlap.length}.`,
  );
}

main().catch((err) => {
  console.error('Multi-instance test FAILED:', err);
  process.exit(1);
});
