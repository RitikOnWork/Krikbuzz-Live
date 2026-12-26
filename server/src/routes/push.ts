import { Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';

export const pushRouter = Router();

const SubscribeBodySchema = z.object({
  matchId: z.string().min(1).max(64).default('demo'),
  subscription: z.object({
    endpoint: z.string().url(),
    keys: z.object({
      p256dh: z.string().min(1),
      auth: z.string().min(1),
    }),
  }),
});

const UnsubscribeBodySchema = z.object({
  endpoint: z.string().url(),
});

pushRouter.get('/vapid-public-key', (_req, res) => {
  res.status(200).json({ publicKey: env.vapidPublicKey || null });
});

pushRouter.post('/subscribe', requireAuth, async (req, res, next) => {
  try {
    if (!env.vapidPublicKey || !env.vapidPrivateKey) {
      throw new AppError(503, 'PUSH_UNAVAILABLE', 'Web Push VAPID keys are not configured');
    }

    const body = SubscribeBodySchema.parse(req.body);
    const userId = req.user!.sub;

    await pool.query(
      `INSERT INTO push_subscriptions (user_id, match_id, endpoint, p256dh, auth)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE
         SET user_id = EXCLUDED.user_id,
             match_id = EXCLUDED.match_id,
             p256dh = EXCLUDED.p256dh,
             auth = EXCLUDED.auth`,
      [
        userId,
        body.matchId,
        body.subscription.endpoint,
        body.subscription.keys.p256dh,
        body.subscription.keys.auth,
      ],
    );

    res.status(201).json({ subscribed: true });
  } catch (err) {
    next(err);
  }
});

pushRouter.post('/unsubscribe', requireAuth, async (req, res, next) => {
  try {
    const body = UnsubscribeBodySchema.parse(req.body);
    await pool.query(
      'DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2',
      [body.endpoint, req.user!.sub],
    );
    res.status(200).json({ subscribed: false });
  } catch (err) {
    next(err);
  }
});
