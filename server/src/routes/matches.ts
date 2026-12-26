import { Router } from 'express';
import { z } from 'zod';
import { BallInputSchema } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { ingestBall, toBallRecord, toMatchSummary } from '../engine/ingest.js';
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
