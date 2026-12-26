import { Redis } from 'ioredis';
import type { WsEvent } from '@krikbuzz/shared';
import { env } from '../config/env.js';

const EVENTS_CHANNEL = 'krikbuzz:events';

let pubClient: Redis | null = null;
let subClient: Redis | null = null;
let localHandler: ((matchId: string, event: WsEvent) => void | Promise<void>) | null = null;

export function getRedisCommandClient(): Redis | null {
  if (!env.redisUrl) return null;
  if (!pubClient) {
    pubClient = new Redis(env.redisUrl, {
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
    pubClient.on('error', (err) => {
      console.error('Redis pub/command error:', err.message);
    });
  }
  return pubClient;
}

export function registerLocalEventHandler(
  handler: (matchId: string, event: WsEvent) => void | Promise<void>,
): void {
  localHandler = handler;
}

export async function startRedisPubSub(): Promise<void> {
  if (!env.redisUrl) return;

  getRedisCommandClient();
  if (!subClient) {
    subClient = new Redis(env.redisUrl, {
      maxRetriesPerRequest: 2,
    });
    subClient.on('error', (err) => {
      console.error('Redis sub error:', err.message);
    });
    subClient.on('message', (_channel, raw) => {
      if (!localHandler) return;
      try {
        const event = JSON.parse(raw) as WsEvent;
        void localHandler(event.matchId, event);
      } catch (err) {
        console.error('Failed to parse Redis pub/sub event:', err);
      }
    });
    await subClient.subscribe(EVENTS_CHANNEL);
  }
}

export async function publishMatchEvent(matchId: string, event: WsEvent): Promise<void> {
  const client = getRedisCommandClient();
  if (!client) {
    if (localHandler) {
      await localHandler(matchId, event);
    }
    return;
  }

  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    await client.publish(EVENTS_CHANNEL, JSON.stringify(event));
  } catch (err) {
    console.error('Redis publish failed, delivering locally:', err);
    if (localHandler) {
      await localHandler(matchId, event);
    }
  }
}

export async function closeRedisPubSub(): Promise<void> {
  if (subClient) {
    await subClient.quit().catch(() => subClient?.disconnect());
    subClient = null;
  }
  if (pubClient) {
    await pubClient.quit().catch(() => pubClient?.disconnect());
    pubClient = null;
  }
}
