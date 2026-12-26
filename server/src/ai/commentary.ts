import { z } from 'zod';
import type { BallRecord } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { broadcastMatchEvent, getMatchClientCount } from '../ws/hub.js';
import { callLlmJson } from './llm.js';

const MAX_BATCH_SIZE = 15;
const BATCH_DELAY_MS = 250;

interface QueuedBall {
  matchId: string;
  ball: BallRecord;
  signature: string;
}

const queue: QueuedBall[] = [];
let flushTimer: NodeJS.Timeout | null = null;
let flushing = false;

export function buildBallSignature(ball: BallRecord): string {
  return [
    ball.batsman,
    ball.bowler,
    ball.runsBatter,
    ball.runsExtras,
    ball.extraType ?? 'none',
    ball.isWicket ? 'W' : '0',
    ball.wicketType ?? 'none',
  ].join('|');
}

export function hasDisallowedNumbers(text: string, ball: BallRecord): boolean {
  const matches = text.match(/\d+/g);
  if (!matches) return false;

  const allowed = new Set<string>([
    String(ball.runsBatter),
    String(ball.runsExtras),
    String(ball.totalRuns),
  ]);

  return matches.some((num) => !allowed.has(num));
}

export function buildTemplateCommentary(ball: BallRecord): string {
  if (ball.isWicket) {
    return `OUT! ${ball.bowler} strikes and removes ${ball.batsman} (${ball.wicketType ?? 'wicket'})!`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${ball.bowler} to ${ball.batsman}, ${ball.runsExtras} extra run${ball.runsExtras === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'noball') {
    return `No-ball by ${ball.bowler}! ${ball.batsman} picks up ${ball.totalRuns} total runs.`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return `${ball.bowler} to ${ball.batsman}, ${ball.runsExtras} ${ball.extraType} run${ball.runsExtras === 1 ? '' : 's'}.`;
  }
  if (ball.runsBatter === 6) {
    return `SIX! ${ball.batsman} launches ${ball.bowler} into the stands for 6!`;
  }
  if (ball.runsBatter === 4) {
    return `FOUR! Crisp boundary by ${ball.batsman} off ${ball.bowler} for 4!`;
  }
  if (ball.runsBatter === 0) {
    return `Dot ball — ${ball.bowler} keeps ${ball.batsman} quiet for 0 runs.`;
  }
  return `${ball.batsman} works ${ball.bowler} away for ${ball.runsBatter} run${ball.runsBatter === 1 ? '' : 's'}.`;
}

const BatchCommentaryResponseSchema = z.object({
  lines: z.array(
    z.object({
      key: z.string(),
      text: z.string().min(1).max(240),
    }),
  ),
});

const COMMENTARY_SYSTEM_PROMPT = [
  'You are a live cricket commentator.',
  'For each delivery item in the JSON array, write exactly ONE short, vivid commentary line using ONLY the provided ball data (batter, bowler, runs, extras, wicket).',
  'Do NOT mention match score, overs, wickets total, match history, or any number not in the ball data.',
  'Return ONLY valid JSON: {"lines": [{"key": string, "text": string}]}.',
].join(' ');

export function enqueueCommentary(matchId: string, ball: BallRecord): void {
  queue.push({
    matchId,
    ball,
    signature: buildBallSignature(ball),
  });

  if (!flushTimer && !flushing) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushCommentaryQueue();
    }, BATCH_DELAY_MS);
  }
}

export async function flushCommentaryQueue(): Promise<void> {
  if (flushing || queue.length === 0) return;
  flushing = true;

  try {
    while (queue.length > 0) {
      const batch = queue.splice(0, MAX_BATCH_SIZE);
      await processBatch(batch);
    }
  } catch (err) {
    console.error('Commentary worker error:', err);
  } finally {
    flushing = false;
    if (queue.length > 0 && !flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushCommentaryQueue();
      }, BATCH_DELAY_MS);
    }
  }
}

async function processBatch(batch: QueuedBall[]): Promise<void> {
  const uniqueSignatures = Array.from(new Set(batch.map((b) => b.signature)));
  const cachedMap = new Map<string, string>();

  const cacheRes = await pool.query<{ cache_key: string; commentary: string }>(
    `SELECT cache_key, commentary FROM commentary_cache WHERE cache_key = ANY($1::text[])`,
    [uniqueSignatures],
  );
  for (const row of cacheRes.rows) {
    cachedMap.set(row.cache_key, row.commentary);
  }

  // Only call LLM for uncached signatures that have at least one connected WS client.
  const uncachedForLlm: QueuedBall[] = [];
  const seenUncached = new Set<string>();
  for (const item of batch) {
    if (cachedMap.has(item.signature) || seenUncached.has(item.signature)) {
      continue;
    }
    if (getMatchClientCount(item.matchId) > 0) {
      seenUncached.add(item.signature);
      uncachedForLlm.push(item);
    }
  }

  if (uncachedForLlm.length > 0) {
    const payload = uncachedForLlm.map((item) => ({
      key: item.signature,
      batsman: item.ball.batsman,
      bowler: item.ball.bowler,
      runsBatter: item.ball.runsBatter,
      runsExtras: item.ball.runsExtras,
      extraType: item.ball.extraType,
      isWicket: item.ball.isWicket,
      wicketType: item.ball.wicketType,
    }));

    try {
      const llmRes = await callLlmJson(
        {
          systemPrompt: COMMENTARY_SYSTEM_PROMPT,
          userPrompt: JSON.stringify(payload),
          timeoutMs: 3000,
          jsonMode: true,
        },
        BatchCommentaryResponseSchema,
      );

      const itemByKey = new Map(uncachedForLlm.map((i) => [i.signature, i.ball]));
      for (const line of llmRes.lines) {
        const ball = itemByKey.get(line.key);
        if (!ball) continue;
        const cleaned = line.text.replace(/\s+/g, ' ').trim();
        if (!cleaned || hasDisallowedNumbers(cleaned, ball)) {
          continue;
        }
        cachedMap.set(line.key, cleaned);
        await pool.query(
          `INSERT INTO commentary_cache (cache_key, commentary)
           VALUES ($1, $2)
           ON CONFLICT (cache_key) DO NOTHING`,
          [line.key, cleaned],
        );
      }
    } catch (err) {
      console.warn(
        'Commentary LLM batch failed; using template fallback:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  for (const item of batch) {
    const text = cachedMap.get(item.signature) ?? buildTemplateCommentary(item.ball);
    await pool.query(
      `UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2`,
      [item.matchId, item.ball.seq, text],
    );

    broadcastMatchEvent(item.matchId, {
      type: 'commentary',
      matchId: item.matchId,
      seq: item.ball.seq,
      text,
      serverTs: Date.now(),
    });
  }
}
