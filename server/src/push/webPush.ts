import * as webpush from 'web-push';
import type { BallRecord } from '@krikbuzz/shared';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { checkSlidingWindowRateLimit } from '../lib/rateLimiter.js';

let vapidConfigured = false;

function ensureVapidConfigured(): boolean {
  if (!env.vapidPublicKey || !env.vapidPrivateKey) {
    return false;
  }
  if (!vapidConfigured) {
    webpush.setVapidDetails(env.vapidSubject, env.vapidPublicKey, env.vapidPrivateKey);
    vapidConfigured = true;
  }
  return true;
}

export async function sendWicketPushNotifications(
  matchId: string,
  ball: BallRecord,
): Promise<void> {
  if (!ball.isWicket || !ensureVapidConfigured()) {
    return;
  }

  const subsRes = await pool.query<{
    id: string;
    user_id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }>(
    `SELECT id, user_id, endpoint, p256dh, auth
     FROM push_subscriptions
     WHERE match_id = $1`,
    [matchId],
  );

  if (subsRes.rows.length === 0) {
    return;
  }

  const payload = JSON.stringify({
    title: 'WICKET! Krikbuzz Live',
    body: `${ball.batsman} out off ${ball.bowler} (Ov ${ball.over}.${ball.ballInOver})`,
    matchId,
    seq: ball.seq,
  });

  // At most one push per minute per user for the demo match (and per match).
  const allowedUsers = new Map<string, boolean>();

  await Promise.all(
    subsRes.rows.map(async (sub) => {
      let allowed = allowedUsers.get(sub.user_id);
      if (allowed === undefined) {
        const rl = await checkSlidingWindowRateLimit(
          'push_wicket',
          `${matchId}:${sub.user_id}`,
          1,
          60_000,
        );
        allowed = rl.allowed;
        allowedUsers.set(sub.user_id, allowed);
      }

      if (!allowed) {
        return;
      }

      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
        );
        await pool.query(
          'UPDATE push_subscriptions SET last_pushed_at = now() WHERE id = $1',
          [sub.id],
        );
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? (err as { statusCode?: number }).statusCode
            : undefined;
        if (statusCode === 404 || statusCode === 410) {
          await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [sub.id]);
        } else {
          console.warn('Web push send failed:', err instanceof Error ? err.message : String(err));
        }
      }
    }),
  );
}
