import { ingestBall } from './ingest.js';

let timer: NodeJS.Timeout | null = null;
let inFlight = false;

export function startDemoSimulator(intervalMs = 2500): void {
  if (timer) {
    return;
  }

  timer = setInterval(async () => {
    if (inFlight) {
      return;
    }
    inFlight = true;
    try {
      await ingestBall('demo');
    } catch (err) {
      console.error('Demo simulator tick failed:', err);
    } finally {
      inFlight = false;
    }
  }, intervalMs);
}

export function stopDemoSimulator(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
