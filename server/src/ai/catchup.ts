import { z } from 'zod';
import type { CatchupResponse } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { callLlmJson } from './llm.js';

export interface CatchupWicket {
  batsman: string;
  bowler: string;
  gameNo: number;
  innings: number;
  over: number;
  ballInOver: number;
}

export interface CatchupFacts {
  missedBalls: number;
  fromSeq: number;
  toSeq: number;
  runs: number;
  fours: number;
  sixes: number;
  wickets: CatchupWicket[];
  scoreThen: string;
  scoreNow: string;
  scoreThenRuns: number;
  scoreThenWickets: number;
  scoreNowRuns: number;
  scoreNowWickets: number;
  gamesSpanned: number;
  inningsSpanned: number;
  truncatedHistory: boolean;
}

const CatchupLlmSchema = z.object({
  summary: z.string().min(1).max(600),
});

export function countSentences(text: string): number {
  const parts = text
    .trim()
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length;
}

export function extractCatchupAllowedNumbers(facts: CatchupFacts): Set<string> {
  const nums = new Set<string>([
    String(facts.missedBalls),
    String(facts.runs),
    String(facts.fours),
    String(facts.sixes),
    String(facts.wickets.length),
    String(facts.scoreThenRuns),
    String(facts.scoreThenWickets),
    String(facts.scoreNowRuns),
    String(facts.scoreNowWickets),
    String(facts.gamesSpanned),
    String(facts.inningsSpanned),
  ]);
  for (const w of facts.wickets) {
    nums.add(String(w.gameNo));
    nums.add(String(w.innings));
    nums.add(String(w.over));
    nums.add(String(w.ballInOver));
  }
  return nums;
}

export function verifyCatchupText(text: string, facts: CatchupFacts): boolean {
  const trimmed = text.trim();
  if (!trimmed || countSentences(trimmed) > 3) {
    return false;
  }

  const allowedNumbers = extractCatchupAllowedNumbers(facts);
  const foundNumbers = trimmed.match(/\d+/g) ?? [];
  for (const num of foundNumbers) {
    if (!allowedNumbers.has(num)) {
      return false;
    }
  }

  const allowedNames = new Set<string>();
  for (const w of facts.wickets) {
    allowedNames.add(w.batsman.toLowerCase());
    allowedNames.add(w.bowler.toLowerCase());
  }

  // Verify any Title-Case multi-word player name in the output exists in facts.wickets.
  const nameMatches = trimmed.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\b/g) ?? [];
  for (const candidate of nameMatches) {
    const lower = candidate.toLowerCase();
    if (!allowedNames.has(lower)) {
      return false;
    }
  }

  return true;
}

export function buildTemplateCatchup(facts: CatchupFacts): string {
  if (facts.missedBalls === 0) {
    return 'You are all caught up — no new deliveries have been bowled since your last update.';
  }

  const spanNote =
    facts.gamesSpanned > 1
      ? ` across ${facts.gamesSpanned} games`
      : facts.inningsSpanned > 1
        ? ` across ${facts.inningsSpanned} innings`
        : '';

  const s1 = `In the ${facts.missedBalls} balls you missed${spanNote}, ${facts.runs} runs were scored (${facts.fours} fours, ${facts.sixes} sixes) and ${facts.wickets.length} wicket${facts.wickets.length === 1 ? '' : 's'} fell.`;

  const s2 =
    facts.wickets.length > 0
      ? `Wickets: ${facts.wickets
          .slice(0, 3)
          .map((w) => `${w.batsman} (b ${w.bowler})`)
          .join(', ')}.`
      : `Score moved from ${facts.scoreThen} to ${facts.scoreNow}.`;

  const s3 =
    facts.wickets.length > 0
      ? `Score moved from ${facts.scoreThen} to ${facts.scoreNow}.`
      : '';

  return [s1, s2, s3].filter(Boolean).join(' ');
}

export async function computeCatchupFacts(
  matchId: string,
  since: number,
): Promise<CatchupFacts | null> {
  const matchRes = await pool.query<{
    id: string;
    current_game_no: number;
    current_innings: number;
    runs: number;
    wickets: number;
    last_seq: number;
  }>(
    `SELECT id, current_game_no, current_innings, runs, wickets, last_seq
     FROM matches
     WHERE id = $1`,
    [matchId],
  );
  const match = matchRes.rows[0];
  if (!match) return null;

  if (since >= match.last_seq) {
    return {
      missedBalls: 0,
      fromSeq: match.last_seq,
      toSeq: match.last_seq,
      runs: 0,
      fours: 0,
      sixes: 0,
      wickets: [],
      scoreThen: `${match.runs}/${match.wickets}`,
      scoreNow: `${match.runs}/${match.wickets}`,
      scoreThenRuns: match.runs,
      scoreThenWickets: match.wickets,
      scoreNowRuns: match.runs,
      scoreNowWickets: match.wickets,
      gamesSpanned: 1,
      inningsSpanned: 1,
      truncatedHistory: false,
    };
  }

  const ballsRes = await pool.query<{
    seq: number;
    game_no: number;
    innings: number;
    over: number;
    ball_in_over: number;
    runs_batter: number;
    total_runs: number;
    is_wicket: boolean;
    batsman: string;
    bowler: string;
  }>(
    `SELECT seq, game_no, innings, over, ball_in_over, runs_batter, total_runs,
            is_wicket, batsman, bowler
     FROM balls
     WHERE match_id = $1 AND seq > $2 AND seq <= $3
     ORDER BY seq ASC`,
    [matchId, since, match.last_seq],
  );

  const rows = ballsRes.rows;
  if (rows.length === 0) {
    return {
      missedBalls: 0,
      fromSeq: match.last_seq,
      toSeq: match.last_seq,
      runs: 0,
      fours: 0,
      sixes: 0,
      wickets: [],
      scoreThen: `${match.runs}/${match.wickets}`,
      scoreNow: `${match.runs}/${match.wickets}`,
      scoreThenRuns: match.runs,
      scoreThenWickets: match.wickets,
      scoreNowRuns: match.runs,
      scoreNowWickets: match.wickets,
      gamesSpanned: 1,
      inningsSpanned: 1,
      truncatedHistory: false,
    };
  }

  const first = rows[0];
  const last = rows[rows.length - 1];
  const truncatedHistory = first.seq > since + 1;

  // Score right before the first missed ball in its (game_no, innings).
  const thenRes = await pool.query<{ runs: number; wickets: number }>(
    `SELECT
       COALESCE(SUM(total_runs), 0)::int AS runs,
       COUNT(*) FILTER (WHERE is_wicket)::int AS wickets
     FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND seq < $4`,
    [matchId, first.game_no, first.innings, first.seq],
  );
  const scoreThenRuns = thenRes.rows[0]?.runs ?? 0;
  const scoreThenWickets = thenRes.rows[0]?.wickets ?? 0;

  let runs = 0;
  let fours = 0;
  let sixes = 0;
  const wickets: CatchupWicket[] = [];
  const games = new Set<number>();
  const inningsPairs = new Set<string>();

  for (const r of rows) {
    runs += r.total_runs;
    if (r.runs_batter === 4) fours += 1;
    if (r.runs_batter === 6) sixes += 1;
    if (r.is_wicket) {
      wickets.push({
        batsman: r.batsman,
        bowler: r.bowler,
        gameNo: r.game_no,
        innings: r.innings,
        over: r.over,
        ballInOver: r.ball_in_over,
      });
    }
    games.add(r.game_no);
    inningsPairs.add(`${r.game_no}:${r.innings}`);
  }

  return {
    missedBalls: rows.length,
    fromSeq: first.seq - 1,
    toSeq: last.seq,
    runs,
    fours,
    sixes,
    wickets,
    scoreThen: `${scoreThenRuns}/${scoreThenWickets}`,
    scoreNow: `${match.runs}/${match.wickets}`,
    scoreThenRuns,
    scoreThenWickets,
    scoreNowRuns: match.runs,
    scoreNowWickets: match.wickets,
    gamesSpanned: games.size,
    inningsSpanned: inningsPairs.size,
    truncatedHistory,
  };
}

export async function generateCatchup(
  matchId: string,
  since: number,
): Promise<CatchupResponse | null> {
  const facts = await computeCatchupFacts(matchId, since);
  if (!facts) return null;

  if (facts.missedBalls === 0) {
    return {
      summary: buildTemplateCatchup(facts),
      missedBalls: 0,
      fromSeq: facts.fromSeq,
      toSeq: facts.toSeq,
      cached: false,
    };
  }

  const cacheKey = `catchup:${matchId}:${facts.fromSeq}:${facts.toSeq}`;
  const cachedRes = await pool.query<{ commentary: string }>(
    'SELECT commentary FROM commentary_cache WHERE cache_key = $1',
    [cacheKey],
  );
  if (cachedRes.rows[0]) {
    return {
      summary: cachedRes.rows[0].commentary,
      missedBalls: facts.missedBalls,
      fromSeq: facts.fromSeq,
      toSeq: facts.toSeq,
      cached: true,
    };
  }

  let summary = buildTemplateCatchup(facts);
  try {
    const llmRes = await callLlmJson(
      {
        systemPrompt: [
          'Summarize the missed cricket action in AT MOST 3 short sentences using ONLY the provided JSON facts.',
          'Use ONLY the exact numbers and player names present in the JSON.',
          'Do not invent any stats, players, or predictions.',
          'Return ONLY JSON: {"summary": string}.',
        ].join(' '),
        userPrompt: JSON.stringify({
          missedBalls: facts.missedBalls,
          runs: facts.runs,
          fours: facts.fours,
          sixes: facts.sixes,
          wickets: facts.wickets.map((w) => ({ batsman: w.batsman, bowler: w.bowler })),
          scoreThen: facts.scoreThen,
          scoreNow: facts.scoreNow,
          gamesSpanned: facts.gamesSpanned,
          inningsSpanned: facts.inningsSpanned,
        }),
        timeoutMs: 2500,
        jsonMode: true,
      },
      CatchupLlmSchema,
    );

    if (verifyCatchupText(llmRes.summary, facts)) {
      summary = llmRes.summary.trim();
    }
  } catch (err) {
    console.warn(
      'Catchup LLM failed; using template:',
      err instanceof Error ? err.message : String(err),
    );
  }

  await pool.query(
    `INSERT INTO commentary_cache (cache_key, commentary)
     VALUES ($1, $2)
     ON CONFLICT (cache_key) DO NOTHING`,
    [cacheKey, summary],
  );

  return {
    summary,
    missedBalls: facts.missedBalls,
    fromSeq: facts.fromSeq,
    toSeq: facts.toSeq,
    cached: false,
  };
}
