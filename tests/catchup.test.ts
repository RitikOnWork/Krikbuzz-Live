import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  buildTemplateCatchup,
  type CatchupFacts,
  verifyCatchupText,
} from '../server/src/ai/catchup.js';
import { setLlmClientForTest } from '../server/src/ai/llm.js';
import { createApp } from '../server/src/app.js';
import { runMigrations } from '../server/src/db/migrate.js';
import { pool } from '../server/src/db/pool.js';
import { ingestBall } from '../server/src/engine/ingest.js';

describe('Pure Catch-Me-Up Facts, Verification & Fallback', () => {
  const sampleFacts: CatchupFacts = {
    missedBalls: 8,
    fromSeq: 10,
    toSeq: 18,
    runs: 19,
    fours: 2,
    sixes: 1,
    wickets: [
      {
        batsman: 'Aarav Sharma',
        bowler: 'Yashwant Acharya',
        gameNo: 1,
        innings: 1,
        over: 3,
        ballInOver: 2,
      },
    ],
    scoreThen: '20/0',
    scoreNow: '39/1',
    scoreThenRuns: 20,
    scoreThenWickets: 0,
    scoreNowRuns: 39,
    scoreNowWickets: 1,
    gamesSpanned: 1,
    inningsSpanned: 1,
    truncatedHistory: false,
  };

  it('accepts grounded summaries with at most 3 sentences and valid numbers/names', () => {
    const valid =
      'In 8 balls, 19 runs were scored with 2 fours and 1 six. Yashwant Acharya dismissed Aarav Sharma. The score moved from 20/0 to 39/1.';
    expect(verifyCatchupText(valid, sampleFacts)).toBe(true);
  });

  it('rejects summaries with > 3 sentences, hallucinated numbers, or hallucinated player names', () => {
    const fourSentences =
      'In 8 balls, 19 runs were scored. Aarav Sharma fell to Yashwant Acharya. Score went from 20/0 to 39/1. What a match!';
    expect(verifyCatchupText(fourSentences, sampleFacts)).toBe(false);

    const badNumber = 'In 8 balls, 99 runs were scored. Score moved from 20/0 to 39/1.';
    expect(verifyCatchupText(badNumber, sampleFacts)).toBe(false);

    const badPlayer =
      'In 8 balls, 19 runs were scored. Virat Kohli hit a six. Score moved from 20/0 to 39/1.';
    expect(verifyCatchupText(badPlayer, sampleFacts)).toBe(false);
  });

  it('builds deterministic template fallback including cross-innings/game notes', () => {
    const crossInnings: CatchupFacts = {
      ...sampleFacts,
      inningsSpanned: 2,
      gamesSpanned: 2,
    };
    const text = buildTemplateCatchup(crossInnings);
    expect(text).toContain('8 balls');
    expect(text).toContain('across 2 games');
    expect(text).toContain('Aarav Sharma');
    expect(text).toContain('20/0 to 39/1');
  });
});

describe('GET /api/matches/:id/catchup Integration', () => {
  const app = createApp();
  const matchId = `catchup-test-${Date.now()}`;

  beforeAll(async () => {
    await runMigrations();
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, status, current_game_no, current_innings, current_over, legal_balls_in_over, runs, wickets, last_seq, next_seq)
       VALUES ($1, 'Catchup Test Match', 'T1', 'T2', 'live', 1, 1, 1, 0, 0, 0, 0, 1)`,
      [matchId],
    );
    for (let i = 0; i < 6; i += 1) {
      await ingestBall(matchId, { runsBatter: i === 0 ? 4 : 1 });
    }
  });

  afterEach(() => {
    setLlmClientForTest(null);
  });

  afterAll(async () => {
    await pool.query('DELETE FROM matches WHERE id = $1', [matchId]);
    await pool.end();
  });

  it('rejects invalid since, caches by (match, from, to), and falls back on bad LLM output', async () => {
    const badSince = await request(app).get(`/api/matches/${matchId}/catchup?since=-5`);
    expect(badSince.status).toBe(400);

    // Fake LLM invents a player -> rejected and template used
    setLlmClientForTest(async () =>
      JSON.stringify({ summary: 'Virat Kohli hit 999 runs in 6 balls.' }),
    );

    const first = await request(app).get(`/api/matches/${matchId}/catchup?since=0`);
    expect(first.status).toBe(200);
    expect(first.body.missedBalls).toBe(6);
    expect(first.body.cached).toBe(false);
    expect(first.body.summary).toContain('6 balls');
    expect(first.body.summary).toContain('9 runs');

    const second = await request(app).get(`/api/matches/${matchId}/catchup?since=0`);
    expect(second.status).toBe(200);
    expect(second.body.cached).toBe(true);
    expect(second.body.summary).toBe(first.body.summary);
  });
});
