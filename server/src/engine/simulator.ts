import { Client } from 'pg';
import { env } from '../config/env.js';
import { ingestBall } from './ingest.js';

const SIMULATOR_LOCK_ID = 88421001;

let timer: NodeJS.Timeout | null = null;
let inFlight = false;
let lockClient: Client | null = null;
let isLeader = false;

function createLockClient(): Client {
  const needsSsl =
    !env.databaseUrl.includes('localhost') &&
    !env.databaseUrl.includes('127.0.0.1') &&
    (env.databaseUrl.includes('sslmode=require') ||
      env.databaseUrl.includes('supabase.com') ||
      env.databaseUrl.includes('neon.tech') ||
      env.databaseUrl.includes('render.com'));

  const client = new Client({
    connectionString: env.databaseUrl,
    ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
  });

  client.on('error', (err) => {
    console.error('Simulator lock client error:', err.message);
    isLeader = false;
    lockClient = null;
  });

  client.on('end', () => {
    isLeader = false;
    lockClient = null;
  });

  return client;
}

async function ensureLeaderLock(): Promise<boolean> {
  if (!lockClient) {
    lockClient = createLockClient();
    await lockClient.connect();
    isLeader = false;
  }

  if (isLeader) {
    // Verify the session is still alive.
    await lockClient.query('SELECT 1');
    return true;
  }

  const res = await lockClient.query<{ acquired: boolean }>(
    'SELECT pg_try_advisory_lock($1) AS acquired',
    [SIMULATOR_LOCK_ID],
  );
  isLeader = Boolean(res.rows[0]?.acquired);
  if (isLeader) {
    console.log('Demo simulator acquired Postgres advisory lock (leader).');
  }
  return isLeader;
}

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
      const leader = await ensureLeaderLock();
      if (leader) {
        await ingestBall('demo');
      }
    } catch (err) {
      console.error('Demo simulator tick failed:', err);
      isLeader = false;
      if (lockClient) {
        await lockClient.end().catch(() => undefined);
        lockClient = null;
      }
    } finally {
      inFlight = false;
    }
  }, intervalMs);
}

export async function stopDemoSimulator(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (lockClient) {
    if (isLeader) {
      await lockClient
        .query('SELECT pg_advisory_unlock($1)', [SIMULATOR_LOCK_ID])
        .catch(() => undefined);
    }
    await lockClient.end().catch(() => undefined);
    lockClient = null;
  }
  isLeader = false;
}
