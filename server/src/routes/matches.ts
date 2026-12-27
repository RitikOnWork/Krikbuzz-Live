import { Router } from 'express';
import { z } from 'zod';
import { AskBodySchema, BallInputSchema, ChatBodySchema, PredictionBodySchema, type ChatMessage } from '@krikbuzz/shared';
import { answerMatchQuestion, checkAskRateLimit } from '../ai/ask.js';
import { getAiPredictionState } from '../ai/beatAi.js';
import { generateCatchup } from '../ai/catchup.js';
import { moderateChatMessage, sanitizeChatText } from '../chat/moderation.js';
import { checkChatRateLimit } from '../chat/rateLimit.js';
import { pool } from '../db/pool.js';
import { createInitialMatchState } from '../engine/cricket.js';
import { ingestBall, toBallRecord, toMatchSummary } from '../engine/ingest.js';
import { getLeaderboard, getNextPredictableOver } from '../engine/predictions.js';
import { AppError } from '../lib/errors.js';
import { checkSlidingWindowRateLimit } from '../lib/rateLimiter.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { broadcastMatchEvent } from '../ws/hub.js';

export const matchesRouter = Router();

const SinceQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
});

matchesRouter.get('/', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, title, team_a, team_b, status, current_game_no, current_innings,
              current_over, legal_balls_in_over, runs, wickets, last_seq, next_seq,
              target, result, state_json
       FROM matches
       ORDER BY (id = 'demo') DESC, created_at ASC`,
    );
    res.status(200).json({ matches: result.rows.map(toMatchSummary) });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id/balls', async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { since } = SinceQuerySchema.parse(req.query);

    const matchExists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [id]);
    if (!matchExists.rowCount) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }

    const result = await pool.query(
      `SELECT id, match_id, game_no, seq, innings, over, ball_in_over, is_legal,
              runs_batter, runs_extras, total_runs, extra_type, is_wicket,
              wicket_type, batsman, bowler, commentary, created_at
       FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [id, since],
    );

    res.status(200).json({ balls: result.rows.map(toBallRecord) });
  } catch (err) {
    next(err);
  }
});

matchesRouter.post('/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const hasBody =
      req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0;
    const input = hasBody ? BallInputSchema.partial().parse(req.body) : undefined;

    const result = await ingestBall(id, input);
    res.status(200).json({
      ok: true,
      matchId: id,
      match: result.match,
      ball: result.ball,
    });
  } catch (err) {
    next(err);
  }
});

matchesRouter.post('/:id/predictions', requireAuth, async (req, res, next) => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const userId = req.user!.sub;

  let body: ReturnType<typeof PredictionBodySchema.parse>;
  try {
    body = PredictionBodySchema.parse(req.body);
  } catch (err) {
    next(err);
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const matchRes = await client.query<{
      id: string;
      team_a: string;
      team_b: string;
      current_game_no: number;
      state_json: ReturnType<typeof createInitialMatchState> | null;
    }>(
      `SELECT id, team_a, team_b, current_game_no, state_json
       FROM matches
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );

    const matchRow = matchRes.rows[0];
    if (!matchRow) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }

    const state =
      matchRow.state_json ??
      createInitialMatchState({
        gameNo: matchRow.current_game_no,
        teamA: matchRow.team_a,
        teamB: matchRow.team_b,
      });

    const ballCheck = await client.query(
      `SELECT 1 FROM balls
       WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over = $4
       LIMIT 1`,
      [id, state.gameNo, state.innings, state.overNumber],
    );

    const target = getNextPredictableOver(state, (ballCheck.rowCount ?? 0) > 0);
    if (!target || target.innings !== body.innings || target.over !== body.over) {
      throw new AppError(
        409,
        'OVER_LOCKED',
        target
          ? `Predictions are currently open only for innings ${target.innings}, over ${target.over}`
          : 'No upcoming over is open for predictions',
      );
    }

    const insertRes = await client.query<{
      id: string | number;
      match_id: string;
      game_no: number;
      innings: number;
      over: number;
      user_id: string;
      bucket: string;
      points: number | null;
      created_at: Date;
    }>(
      `INSERT INTO predictions (match_id, game_no, innings, over, user_id, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, match_id, game_no, innings, over, user_id, bucket, points, created_at`,
      [id, state.gameNo, body.innings, body.over, userId, body.bucket],
    );

    await client.query('COMMIT');

    const row = insertRes.rows[0];
    res.status(201).json({
      prediction: {
        id: Number(row.id),
        matchId: row.match_id,
        gameNo: row.game_no,
        innings: row.innings,
        over: row.over,
        userId: row.user_id,
        bucket: row.bucket,
        points: row.points,
        createdAt: row.created_at.toISOString(),
      },
    });
  } catch (err: unknown) {
    await client.query('ROLLBACK');
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    ) {
      next(new AppError(409, 'DUPLICATE_PREDICTION', 'You have already predicted this over'));
      return;
    }
    next(err);
  } finally {
    client.release();
  }
});

matchesRouter.get('/:id/leaderboard', async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const matchExists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [id]);
    if (!matchExists.rowCount) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }

    const leaderboard = await getLeaderboard(id);
    res.status(200).json({ leaderboard });
  } catch (err) {
    next(err);
  }
});

matchesRouter.get('/:id/ai-prediction', async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const aiState = await getAiPredictionState(id);
    if (!aiState) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }
    res.status(200).json(aiState);
  } catch (err) {
    next(err);
  }
});

const ChatHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

matchesRouter.get('/:id/chat', async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { limit } = ChatHistoryQuerySchema.parse(req.query);

    const matchExists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [id]);
    if (!matchExists.rowCount) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }

    const result = await pool.query<{
      id: string | number;
      match_id: string;
      user_id: string;
      user_name: string;
      text: string;
      created_at: Date;
    }>(
      `SELECT sub.id, sub.match_id, sub.user_id, sub.user_name, sub.text, sub.created_at
       FROM (
         SELECT cm.id, cm.match_id, cm.user_id, u.name AS user_name, cm.text, cm.created_at
         FROM chat_messages cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.match_id = $1
         ORDER BY cm.created_at DESC, cm.id DESC
         LIMIT $2
       ) sub
       ORDER BY sub.created_at ASC, sub.id ASC`,
      [id, limit],
    );

    const messages: ChatMessage[] = result.rows.map((row) => ({
      id: Number(row.id),
      matchId: row.match_id,
      userId: row.user_id,
      userName: row.user_name,
      text: row.text,
      createdAt: row.created_at.toISOString(),
    }));

    res.status(200).json({ messages });
  } catch (err) {
    next(err);
  }
});

matchesRouter.post('/:id/chat', requireAuth, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsed = ChatBodySchema.parse(req.body);
    const cleanText = sanitizeChatText(parsed.text);
    if (cleanText.length < 1) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Message cannot be empty');
    }

    const matchExists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [id]);
    if (!matchExists.rowCount) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }

    const user = req.user!;
    const rl = await checkChatRateLimit(`${id}:${user.sub}`);
    if (!rl.allowed) {
      if (rl.retryAfterSec) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
      }
      throw new AppError(
        429,
        'RATE_LIMITED',
        'You are sending messages too quickly (limit 5 per 10 seconds).',
      );
    }

    const verdict = await moderateChatMessage(cleanText);
    if (!verdict.allowed) {
      throw new AppError(422, 'MODERATION_BLOCKED', verdict.reason);
    }

    const insertRes = await pool.query<{
      id: string | number;
      match_id: string;
      user_id: string;
      text: string;
      created_at: Date;
    }>(
      `INSERT INTO chat_messages (match_id, user_id, text)
       VALUES ($1, $2, $3)
       RETURNING id, match_id, user_id, text, created_at`,
      [id, user.sub, cleanText],
    );

    const row = insertRes.rows[0];
    const message: ChatMessage = {
      id: Number(row.id),
      matchId: row.match_id,
      userId: row.user_id,
      userName: user.name,
      text: row.text,
      createdAt: row.created_at.toISOString(),
    };

    broadcastMatchEvent(id, {
      type: 'chat',
      matchId: id,
      serverTs: Date.now(),
      message,
    });

    res.status(201).json({ message });
  } catch (err) {
    next(err);
  }
});

matchesRouter.post('/:id/ask', requireAuth, async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const parsed = AskBodySchema.parse(req.body);

    const matchExists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [id]);
    if (!matchExists.rowCount) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }

    const rl = await checkAskRateLimit(req.user!.sub);
    if (!rl.allowed) {
      if (rl.retryAfterSec) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
      }
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many Ask requests, please try again shortly.',
      );
    }

    const answer = await answerMatchQuestion(id, parsed.question);
    res.status(200).json({ answer });
  } catch (err) {
    next(err);
  }
});

const CatchupQuerySchema = z.object({
  since: z.coerce.number().int().min(0),
});

matchesRouter.get('/:id/catchup', async (req, res, next) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { since } = CatchupQuerySchema.parse(req.query);

    const rl = await checkSlidingWindowRateLimit(
      'catchup',
      req.ip || 'anonymous',
      20,
      60_000,
    );
    if (!rl.allowed) {
      if (rl.retryAfterSec) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
      }
      throw new AppError(429, 'RATE_LIMITED', 'Too many catchup requests, please try again shortly.');
    }

    const result = await generateCatchup(id, since);
    if (!result) {
      throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${id}' not found`);
    }

    res.status(200).json(result);
  } catch (err) {
    next(err);
  }
});
