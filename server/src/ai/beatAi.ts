import type { PoolClient } from 'pg';
import { z } from 'zod';
import type {
  AiPredictionRecord,
  AiPredictionState,
  MatchState,
  PredictionBucket,
} from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { computeRunRate, createInitialMatchState } from '../engine/cricket.js';
import { getNextPredictableOver, runsToBucket } from '../engine/predictions.js';
import { getMatchClientCount } from '../ws/hub.js';
import { callLlmJson } from './llm.js';

export interface AiPickFacts {
  recentRunRate: number;
  wicketsFallen: number;
  batsman: string;
  batterRuns: number;
  batterStrikeRate: number;
  bowler: string;
  bowlerEconomy: number;
  bowlerWickets: number;
}

const AiReasonSchema = z.object({
  reason: z.string().min(1).max(180),
});

export function computeAiPredictionMath(facts: AiPickFacts): {
  bucket: PredictionBucket;
  confidences: { '0-5': number; '6-10': number; '11+': number };
} {
  const expected = Math.max(
    2,
    Math.min(
      16,
      facts.recentRunRate * 0.65 +
        (facts.batterStrikeRate / 100) * 6 * 0.25 +
        facts.bowlerEconomy * 0.1 -
        facts.wicketsFallen * 0.35,
    ),
  );

  const w05 = Math.exp(-((expected - 3) ** 2) / 14);
  const w610 = Math.exp(-((expected - 8) ** 2) / 14);
  const w11 = Math.exp(-((expected - 13) ** 2) / 14);
  const total = w05 + w610 + w11;

  let c05 = Math.round((w05 / total) * 100);
  let c610 = Math.round((w610 / total) * 100);
  let c11 = 100 - c05 - c610;
  if (c11 < 0) {
    c11 = 0;
    c610 = 100 - c05;
  }

  const confidences = { '0-5': c05, '6-10': c610, '11+': c11 };
  let bucket: PredictionBucket = '6-10';
  if (c05 >= c610 && c05 >= c11) bucket = '0-5';
  else if (c11 >= c05 && c11 >= c610) bucket = '11+';

  return { bucket, confidences };
}

export function buildTemplateAiReason(
  facts: AiPickFacts,
  bucket: PredictionBucket,
): string {
  return `Picking ${bucket} based on ${facts.recentRunRate} recent RR, ${facts.wicketsFallen} wickets down, ${facts.batsman} (${facts.batterRuns} runs) vs ${facts.bowler} (${facts.bowlerWickets} wkts).`;
}

export function verifyAiReason(
  reason: string,
  facts: AiPickFacts,
  confidences: { '0-5': number; '6-10': number; '11+': number },
): boolean {
  const trimmed = reason.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.length > 180) {
    return false;
  }

  const allowedNumbers = new Set<string>([
    String(facts.recentRunRate),
    String(facts.wicketsFallen),
    String(facts.batterRuns),
    String(facts.bowlerWickets),
    String(confidences['0-5']),
    String(confidences['6-10']),
    String(confidences['11+']),
    '0',
    '5',
    '6',
    '10',
    '11',
  ]);

  const foundNums = trimmed.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const num of foundNums) {
    if (!allowedNumbers.has(num)) {
      return false;
    }
  }

  const allowedNames = new Set([
    facts.batsman.toLowerCase(),
    facts.bowler.toLowerCase(),
  ]);
  const nameMatches = trimmed.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g) ?? [];
  for (const candidate of nameMatches) {
    if (!allowedNames.has(candidate.toLowerCase())) {
      return false;
    }
  }

  return true;
}

export async function generateAiReason(
  matchId: string,
  facts: AiPickFacts,
  bucket: PredictionBucket,
  confidences: { '0-5': number; '6-10': number; '11+': number },
): Promise<string> {
  const template = buildTemplateAiReason(facts, bucket);
  if (getMatchClientCount(matchId) === 0) {
    return template;
  }

  try {
    const llmRes = await callLlmJson(
      {
        systemPrompt: [
          'Write ONE short sentence (no newlines, <= 160 chars) explaining why the AI picked this runs bucket.',
          'Use ONLY the exact numbers and player names from the JSON.',
          'Return ONLY JSON: {"reason": string}.',
        ].join(' '),
        userPrompt: JSON.stringify({
          bucket,
          recentRunRate: facts.recentRunRate,
          wicketsFallen: facts.wicketsFallen,
          batsman: facts.batsman,
          batterRuns: facts.batterRuns,
          bowler: facts.bowler,
          bowlerWickets: facts.bowlerWickets,
        }),
        timeoutMs: 1500,
        jsonMode: true,
      },
      AiReasonSchema,
    );

    if (verifyAiReason(llmRes.reason, facts, confidences)) {
      return llmRes.reason.trim();
    }
  } catch (err) {
    console.warn(
      'AI prediction reason LLM failed; using template:',
      err instanceof Error ? err.message : String(err),
    );
  }
  return template;
}

export async function ensureAiPredictionForOver(
  matchId: string,
  gameNo: number,
  innings: number,
  over: number,
  state: MatchState,
): Promise<AiPredictionRecord | null> {
  const existing = await pool.query(
    `SELECT 1 FROM ai_predictions
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over = $4`,
    [matchId, gameNo, innings, over],
  );
  if ((existing.rowCount ?? 0) > 0) {
    return null;
  }

  // Must lock BEFORE the over starts — refuse if any ball already exists in this over.
  const ballExists = await pool.query(
    `SELECT 1 FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over = $4
     LIMIT 1`,
    [matchId, gameNo, innings, over],
  );
  if ((ballExists.rowCount ?? 0) > 0) {
    return null;
  }

  // Compute facts from stored balls strictly before this over.
  const recentRes = await pool.query<{ runs: number; legal: number; wickets: number }>(
    `SELECT
       COALESCE(SUM(total_runs), 0)::int AS runs,
       COUNT(*) FILTER (WHERE is_legal)::int AS legal,
       COUNT(*) FILTER (WHERE is_wicket)::int AS wickets
     FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over >= $4 AND over < $5`,
    [matchId, gameNo, innings, Math.max(1, over - 3), over],
  );
  const recent = recentRes.rows[0] ?? { runs: 0, legal: 0, wickets: 0 };
  const recentRunRate = recent.legal > 0 ? computeRunRate(recent.runs, recent.legal) : 7.5;

  const batsman = state.striker;
  const bowler = state.bowler;
  const bStat = state.batterStats[batsman] ?? { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
  const bwStat = state.bowlerStats[bowler] ?? { runs: 0, legalBalls: 0, wickets: 0 };

  const facts: AiPickFacts = {
    recentRunRate,
    wicketsFallen: state.wickets,
    batsman,
    batterRuns: bStat.runs,
    batterStrikeRate: bStat.balls > 0 ? Math.round((bStat.runs / bStat.balls) * 100) : 120,
    bowler,
    bowlerEconomy: bwStat.legalBalls > 0 ? computeRunRate(bwStat.runs, bwStat.legalBalls) : 7.5,
    bowlerWickets: bwStat.wickets,
  };

  const { bucket, confidences } = computeAiPredictionMath(facts);
  const reason = await generateAiReason(matchId, facts, bucket, confidences);

  // Re-verify no ball started in this over while generating reason.
  const recheckBall = await pool.query(
    `SELECT 1 FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over = $4
     LIMIT 1`,
    [matchId, gameNo, innings, over],
  );
  if ((recheckBall.rowCount ?? 0) > 0) {
    return null;
  }

  const insertRes = await pool.query<AiPredRow>(
    `INSERT INTO ai_predictions (
       match_id, game_no, innings, over, bucket,
       conf_0_5, conf_6_10, conf_11_plus, reason
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (match_id, game_no, innings, over) DO NOTHING
     RETURNING match_id, game_no, innings, over, bucket, conf_0_5, conf_6_10, conf_11_plus, reason, points, actual_runs`,
    [
      matchId,
      gameNo,
      innings,
      over,
      bucket,
      confidences['0-5'],
      confidences['6-10'],
      confidences['11+'],
      reason,
    ],
  );

  return insertRes.rows[0] ? mapAiPredRow(insertRes.rows[0]) : null;
}

export async function scoreAiPredictions(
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
    const order: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];
    const actualIdx = order.indexOf(actualBucket);
    const exactBucket = order[actualIdx];
    const adjacentBuckets = order.filter((_, idx) => Math.abs(idx - actualIdx) === 1);

    const updateRes = await client.query(
      `UPDATE ai_predictions
       SET points = CASE
         WHEN bucket = $5 THEN 10
         WHEN bucket = ANY($6::text[]) THEN 3
         ELSE 0
       END,
       actual_runs = $7
       WHERE match_id = $1
         AND game_no = $2
         AND innings = $3
         AND over = $4
         AND points IS NULL`,
      [matchId, gameNo, innings, over, exactBucket, adjacentBuckets, actualRuns],
    );

    return updateRes.rowCount ?? 0;
  } finally {
    if (!externalClient) {
      client.release();
    }
  }
}

interface AiPredRow {
  match_id: string;
  game_no: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  conf_0_5: number;
  conf_6_10: number;
  conf_11_plus: number;
  reason: string;
  points: number | null;
  actual_runs: number | null;
}

function mapAiPredRow(row: AiPredRow): AiPredictionRecord {
  return {
    matchId: row.match_id,
    gameNo: row.game_no,
    innings: row.innings,
    over: row.over,
    bucket: row.bucket,
    confidences: {
      '0-5': row.conf_0_5,
      '6-10': row.conf_6_10,
      '11+': row.conf_11_plus,
    },
    reason: row.reason,
    points: row.points,
    actualRuns: row.actual_runs,
  };
}

export async function getAiPredictionState(matchId: string): Promise<AiPredictionState | null> {
  const matchRes = await pool.query<{
    id: string;
    team_a: string;
    team_b: string;
    current_game_no: number;
    state_json: MatchState | null;
  }>(
    `SELECT id, team_a, team_b, current_game_no, state_json
     FROM matches
     WHERE id = $1`,
    [matchId],
  );
  const matchRow = matchRes.rows[0];
  if (!matchRow) return null;

  const state =
    matchRow.state_json ??
    createInitialMatchState({
      gameNo: matchRow.current_game_no,
      teamA: matchRow.team_a,
      teamB: matchRow.team_b,
    });

  const ballCheck = await pool.query(
    `SELECT 1 FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over = $4
     LIMIT 1`,
    [matchId, state.gameNo, state.innings, state.overNumber],
  );

  const target = getNextPredictableOver(state, (ballCheck.rowCount ?? 0) > 0);
  if (target) {
    await ensureAiPredictionForOver(matchId, state.gameNo, target.innings, target.over, state);
  }

  const currentRes = target
    ? await pool.query<AiPredRow>(
        `SELECT match_id, game_no, innings, over, bucket, conf_0_5, conf_6_10, conf_11_plus, reason, points, actual_runs
         FROM ai_predictions
         WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over = $4`,
        [matchId, state.gameNo, target.innings, target.over],
      )
    : { rows: [] as AiPredRow[] };

  const settledRes = await pool.query<AiPredRow>(
    `SELECT match_id, game_no, innings, over, bucket, conf_0_5, conf_6_10, conf_11_plus, reason, points, actual_runs
     FROM ai_predictions
     WHERE match_id = $1 AND points IS NOT NULL
     ORDER BY game_no DESC, innings DESC, over DESC
     LIMIT 1`,
    [matchId],
  );

  const totalRes = await pool.query<{ total: number }>(
    `SELECT COALESCE(SUM(points), 0)::int AS total
     FROM ai_predictions
     WHERE match_id = $1 AND points IS NOT NULL`,
    [matchId],
  );

  return {
    current: currentRes.rows[0] ? mapAiPredRow(currentRes.rows[0]) : null,
    lastSettled: settledRes.rows[0] ? mapAiPredRow(settledRes.rows[0]) : null,
    aiTotalPoints: totalRes.rows[0]?.total ?? 0,
  };
}
