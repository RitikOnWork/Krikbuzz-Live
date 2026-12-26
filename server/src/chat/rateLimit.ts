import { checkSlidingWindowRateLimit, resetMemoryRateLimits } from '../lib/rateLimiter.js';

const WINDOW_MS = 10_000;
const MAX_MESSAGES = 5;

export function checkChatRateLimit(
  userId: string,
  now = Date.now(),
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  return checkSlidingWindowRateLimit('chat', userId, MAX_MESSAGES, WINDOW_MS, now);
}

export function resetChatRateLimits(): void {
  resetMemoryRateLimits('chat');
}
