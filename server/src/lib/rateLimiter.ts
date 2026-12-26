import { getRedisCommandClient } from '../ws/pubsub.js';

const memoryBuckets = new Map<string, number[]>();

const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local maxReq = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= maxReq then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestTs = tonumber(oldest[2]) or now
  local retrySec = math.max(1, math.ceil((oldestTs + window - now) / 1000))
  return {0, retrySec}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, 0}
`;

export async function checkSlidingWindowRateLimit(
  namespace: string,
  subject: string,
  maxRequests: number,
  windowMs: number,
  now = Date.now(),
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const redis = getRedisCommandClient();
  if (redis) {
    try {
      if (redis.status === 'wait') {
        await redis.connect();
      }
      const key = `krikbuzz:rl:${namespace}:${subject}`;
      const member = `${now}-${Math.random().toString(36).slice(2, 10)}`;
      const res = (await redis.eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        String(now),
        String(windowMs),
        String(maxRequests),
        member,
      )) as [number, number];

      if (res[0] === 1) {
        return { allowed: true };
      }
      return { allowed: false, retryAfterSec: Number(res[1]) || 1 };
    } catch (err) {
      console.warn(
        'Redis rate limit failed; falling back to in-memory limiter:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const memKey = `${namespace}:${subject}`;
  const cutoff = now - windowMs;
  const recent = (memoryBuckets.get(memKey) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= maxRequests) {
    memoryBuckets.set(memKey, recent);
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    return { allowed: false, retryAfterSec };
  }
  recent.push(now);
  memoryBuckets.set(memKey, recent);
  return { allowed: true };
}

export function resetMemoryRateLimits(namespace?: string): void {
  if (!namespace) {
    memoryBuckets.clear();
    return;
  }
  const prefix = `${namespace}:`;
  for (const k of Array.from(memoryBuckets.keys())) {
    if (k.startsWith(prefix)) {
      memoryBuckets.delete(k);
    }
  }
}
