import { z } from 'zod';
import { pool } from '../db/pool.js';
import { computeRunRate } from '../engine/cricket.js';
import { callLlmJson } from './llm.js';

const SummaryResponseSchema = z.object({
  highlights: z.array(z.string().min(1).max(200)).length(3),
});

export interface InningsFacts {
  innings: number;
  runs: number;
  wickets: number;
  oversStr: string;
  runRate: number;
  topBatter: { name: string; runs: number; balls: number } | null;
  bestBowler: { name: string; wickets: number; runsConceded: number } | null;
  fours: number;
  sixes: number;
}

export function extractAllowedNumbers(facts: InningsFacts): Set<string> {
  const nums = new Set<string>([
    String(facts.innings),
    String(facts.runs),
    String(facts.wickets),
    String(facts.runRate),
    String(facts.fours),
    String(facts.sixes),
  ]);
  for (const part of facts.oversStr.split('.')) {
    nums.add(part);
  }
  nums.add(facts.oversStr);
  if (facts.topBatter) {
    nums.add(String(facts.topBatter.runs));
    nums.add(String(facts.topBatter.balls));
  }
  if (facts.bestBowler) {
    nums.add(String(facts.bestBowler.wickets));
    nums.add(String(facts.bestBowler.runsConceded));
  }
  return nums;
}

export function verifySummaryNumbers(
  highlights: string[],
  allowedNumbers: Set<string>,
): boolean {
  for (const line of highlights) {
    const matches = line.match(/\d+(?:\.\d+)?/g);
    if (!matches) continue;
    for (const num of matches) {
      if (!allowedNumbers.has(num)) {
        return false;
      }
    }
  }
  return true;
}

export function buildTemplateHighlights(facts: InningsFacts): [string, string, string] {
  const h1 = `Innings ${facts.innings} finished at ${facts.runs}/${facts.wickets} in ${facts.oversStr} overs (RR ${facts.runRate}).`;
  const h2 = facts.topBatter
    ? `Top batter: ${facts.topBatter.name} scored ${facts.topBatter.runs} runs off ${facts.topBatter.balls} balls.`
    : `Batting unit struck ${facts.fours} fours and ${facts.sixes} sixes.`;
  const h3 = facts.bestBowler
    ? `Best bowler: ${facts.bestBowler.name} took ${facts.bestBowler.wickets}/${facts.bestBowler.runsConceded}.`
    : `Boundaries tallied ${facts.fours} fours and ${facts.sixes} sixes.`;
  return [h1, h2, h3];
}

export async function generateInningsSummary(
  matchId: string,
  gameNo: number,
  innings: number,
): Promise<[string, string, string]> {
  const totalsRes = await pool.query<{
    runs: number;
    wickets: number;
    legal_balls: number;
    fours: number;
    sixes: number;
  }>(
    `SELECT
       COALESCE(SUM(total_runs), 0)::int AS runs,
       COUNT(*) FILTER (WHERE is_wicket)::int AS wickets,
       COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls,
       COUNT(*) FILTER (WHERE runs_batter = 4)::int AS fours,
       COUNT(*) FILTER (WHERE runs_batter = 6)::int AS sixes
     FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3`,
    [matchId, gameNo, innings],
  );
  const t = totalsRes.rows[0] ?? { runs: 0, wickets: 0, legal_balls: 0, fours: 0, sixes: 0 };

  const batRes = await pool.query<{ name: string; runs: number; balls: number }>(
    `SELECT
       batsman AS name,
       COALESCE(SUM(runs_batter), 0)::int AS runs,
       COUNT(*) FILTER (WHERE extra_type IS DISTINCT FROM 'wide')::int AS balls
     FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3
     GROUP BY batsman
     ORDER BY runs DESC, balls ASC, batsman ASC
     LIMIT 1`,
    [matchId, gameNo, innings],
  );

  const bowlRes = await pool.query<{ name: string; wickets: number; runs_conceded: number }>(
    `SELECT
       bowler AS name,
       COUNT(*) FILTER (WHERE is_wicket)::int AS wickets,
       COALESCE(SUM(CASE WHEN extra_type IN ('bye', 'legbye') THEN 0 ELSE total_runs END), 0)::int AS runs_conceded
     FROM balls
     WHERE match_id = $1 AND game_no = $2 AND innings = $3
     GROUP BY bowler
     ORDER BY wickets DESC, runs_conceded ASC, bowler ASC
     LIMIT 1`,
    [matchId, gameNo, innings],
  );

  const facts: InningsFacts = {
    innings,
    runs: t.runs,
    wickets: t.wickets,
    oversStr: `${Math.floor(t.legal_balls / 6)}.${t.legal_balls % 6}`,
    runRate: computeRunRate(t.runs, t.legal_balls),
    topBatter: batRes.rows[0] ?? null,
    bestBowler: bowlRes.rows[0]
      ? {
          name: bowlRes.rows[0].name,
          wickets: bowlRes.rows[0].wickets,
          runsConceded: bowlRes.rows[0].runs_conceded,
        }
      : null,
    fours: t.fours,
    sixes: t.sixes,
  };

  const templates = buildTemplateHighlights(facts);
  const allowedNumbers = extractAllowedNumbers(facts);
  let finalHighlights: [string, string, string] = templates;

  try {
    const llmRes = await callLlmJson(
      {
        systemPrompt:
          'Write 3 crisp one-line cricket innings highlights from the provided JSON facts. Use ONLY the exact numbers in the facts. Return ONLY JSON: {"highlights": [string, string, string]}.',
        userPrompt: JSON.stringify(facts),
        timeoutMs: 3000,
        jsonMode: true,
      },
      SummaryResponseSchema,
    );

    if (verifySummaryNumbers(llmRes.highlights, allowedNumbers)) {
      finalHighlights = [
        llmRes.highlights[0],
        llmRes.highlights[1],
        llmRes.highlights[2],
      ];
    }
  } catch (err) {
    console.warn(
      'Innings summary LLM failed; using template highlights:',
      err instanceof Error ? err.message : String(err),
    );
  }

  await pool.query(
    `INSERT INTO innings_summaries (match_id, game_no, innings, highlights)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (match_id, game_no, innings) DO NOTHING`,
    [matchId, gameNo, innings, JSON.stringify(finalHighlights)],
  );

  return finalHighlights;
}
