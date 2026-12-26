import { Router } from 'express';
import { z } from 'zod';
import { BallInputSchema, PredictionBodySchema } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { createInitialMatchState } from '../engine/cricket.js';
import { ingestBall, toBallRecord, toMatchSummary } from '../engine/ingest.js';
import { getLeaderboard, getNextPredictableOver } from '../engine/predictions.js';
import { AppError } from '../lib/errors.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';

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
