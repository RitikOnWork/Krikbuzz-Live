import type { PoolClient } from 'pg';
import type { LeaderboardEntry, MatchState, PredictionBucket } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';

const BUCKET_ORDER: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];

export function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(
  predicted: PredictionBucket,
  actualRuns: number,
): { points: number; isExact: boolean } {
  const actualBucket = runsToBucket(actualRuns);
  const diff = Math.abs(
    BUCKET_ORDER.indexOf(predicted) - BUCKET_ORDER.indexOf(actualBucket),
  );
  if (diff === 0) return { points: 10, isExact: true };
  if (diff === 1) return { points: 3, isExact: false };
  return { points: 0, isExact: false };
}

export interface PredictableTarget {
  innings: 1 | 2;
  over: number;
}

/**
 * Determines the single upcoming over that has not started yet.
 * - During innings_break: (2, 1) is open before innings 2's first ball.
 * - Before any delivery in over 1 of innings 1: (1, 1) is open.
 * - Otherwise during over k: (innings, k + 1) if k < maxOvers, or (2, 1) if innings 1 over 20.
 */
export function getNextPredictableOver(
  state: MatchState,
  currentOverHasBalls: boolean,
): PredictableTarget | null {
  if (state.status === 'completed') {
    return null;
  }

  if (state.status === 'innings_break') {
    return { innings: 2, over: 1 };
  }

  const currentOverStarted =
    state.ballsInOver > 0 || state.legalBalls > (state.overNumber - 1) * 6 || currentOverHasBalls;

  if (!currentOverStarted) {
    return { innings: state.innings, over: state.overNumber };
  }

  if (state.overNumber < state.maxOvers) {
    return { innings: state.innings, over: state.overNumber + 1 };
  }

  if (state.innings === 1) {
    return { innings: 2, over: 1 };
  }

  return null;
}

export async function scoreOverPredictions(
  matchId: string,
  gameNo: number,
  innings: number,
  over: number,
  externalClient?: PoolClient,
): Promise<number> {
  const client = externalClient ?? (await pool.connect());
  try {
    const runsRes = await client.query<{ total_runs: string }>(
      `SELECT COALESCE(SUM(total_runs), 0)::text AS total_runs
       FROM balls
       WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over = $4`,
      [matchId, gameNo, innings, over],
    );
    const actualRuns = Number(runsRes.rows[0]?.total_runs ?? 0);
    const actualBucket = runsToBucket(actualRuns);
    const actualIdx = BUCKET_ORDER.indexOf(actualBucket);

    const exactBucket = BUCKET_ORDER[actualIdx];
    const adjacentBuckets = BUCKET_ORDER.filter((_, idx) => Math.abs(idx - actualIdx) === 1);

    // Idempotent update: only score rows where points IS NULL.
    const updateRes = await client.query(
      `UPDATE predictions
       SET points = CASE
         WHEN bucket = $5 THEN 10
         WHEN bucket = ANY($6::text[]) THEN 3
         ELSE 0
       END
       WHERE match_id = $1
         AND game_no = $2
         AND innings = $3
         AND over = $4
         AND points IS NULL`,
      [matchId, gameNo, innings, over, exactBucket, adjacentBuckets],
    );

    return updateRes.rowCount ?? 0;
  } finally {
    if (!externalClient) {
      client.release();
    }
  }
}

export async function getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const res = await pool.query<{
    user_id: string;
    name: string;
    points: number;
    correct_count: number;
  }>(
    `SELECT
       p.user_id,
       u.name,
       COALESCE(SUM(p.points), 0)::int AS points,
       COUNT(*) FILTER (WHERE p.points = 10)::int AS correct_count,
       MIN(p.created_at) AS first_pred_at
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.points IS NOT NULL
     GROUP BY p.user_id, u.name
     ORDER BY points DESC, correct_count DESC, first_pred_at ASC, p.user_id ASC`,
    [matchId],
  );

  return res.rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.user_id,
    name: row.name,
    points: row.points,
    correctCount: row.correct_count,
  }));
}
