const WINDOW_MS = 10_000;
const MAX_MESSAGES = 5;

const userTimestamps = new Map<string, number[]>();

export function checkChatRateLimit(
  userId: string,
  now = Date.now(),
): { allowed: boolean; retryAfterSec?: number } {
  const cutoff = now - WINDOW_MS;
  const existing = userTimestamps.get(userId) ?? [];
  const recent = existing.filter((ts) => ts > cutoff);

  if (recent.length >= MAX_MESSAGES) {
    userTimestamps.set(userId, recent);
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSec };
  }

  recent.push(now);
  userTimestamps.set(userId, recent);
  return { allowed: true };
}

export function resetChatRateLimits(): void {
  userTimestamps.clear();
}
