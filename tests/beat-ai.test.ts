import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  type AiPickFacts,
  buildTemplateAiReason,
  computeAiPredictionMath,
  ensureAiPredictionForOver,
  scoreAiPredictions,
  verifyAiReason,
} from '../server/src/ai/beatAi.js';
import { setLlmClientForTest } from '../server/src/ai/llm.js';
import { createApp } from '../server/src/app.js';
import { runMigrations } from '../server/src/db/migrate.js';
import { pool } from '../server/src/db/pool.js';
import { createInitialMatchState } from '../server/src/engine/cricket.js';
import { ingestBall } from '../server/src/engine/ingest.js';

describe('Pure Beat the AI Math, Verification & Fallback', () => {
  const sampleFacts: AiPickFacts = {
    recentRunRate: 9.5,
    wicketsFallen: 1,
    batsman: 'Aarav Sharma',
    batterRuns: 34,
    batterStrikeRate: 145,
    bowler: 'Yashwant Acharya',
    bowlerEconomy: 8.5,
    bowlerWickets: 1,
  };

  it('computes normalized confidences summing to 100 and picks the highest bucket', () => {
    const res = computeAiPredictionMath(sampleFacts);
    const sum = res.confidences['0-5'] + res.confidences['6-10'] + res.confidences['11+'];
    expect(sum).toBe(100);
    expect(['0-5', '6-10', '11+']).toContain(res.bucket);

    // High wicket pressure & low RR shifts toward '0-5'
    const lowRes = computeAiPredictionMath({
      recentRunRate: 3.5,
      wicketsFallen: 7,
      batsman: 'Aarav Sharma',
      batterRuns: 4,
      batterStrikeRate: 50,
      bowler: 'Yashwant Acharya',
      bowlerEconomy: 4.0,
      bowlerWickets: 3,
    });
    expect(lowRes.bucket).toBe('0-5');
  });

  it('verifies numbers and player names in AI reason and falls back on hallucination', () => {
    const conf = { '0-5': 15, '6-10': 55, '11+': 30 };
    expect(
      verifyAiReason(
        'Aarav Sharma has 34 runs at 9.5 RR against Yashwant Acharya.',
        sampleFacts,
        conf,
      ),
    ).toBe(true);

    // Hallucinated player or number -> rejected
    expect(
      verifyAiReason('Virat Kohli has 99 runs.', sampleFacts, conf),
    ).toBe(false);
    expect(
      verifyAiReason('Aarav Sharma scored 88 runs.', sampleFacts, conf),
    ).toBe(false);

    const fallback = buildTemplateAiReason(sampleFacts, '6-10');
    expect(fallback).toContain('6-10');
    expect(fallback).toContain('Aarav Sharma');
  });
});

describe('Beat the AI Locking, Scoring & Leaderboard Isolation Integration', () => {
  const app = createApp();
  const matchId = `beatai-test-${Date.now()}`;

  beforeAll(async () => {
    await runMigrations();
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, status, current_game_no, current_innings, current_over, legal_balls_in_over, runs, wickets, last_seq, next_seq)
       VALUES ($1, 'Beat AI Match', 'T1', 'T2', 'live', 1, 1, 1, 0, 0, 0, 0, 1)`,
      [matchId],
    );
  });

  afterEach(() => {
    setLlmClientForTest(null);
  });

  afterAll(async () => {
    await pool.query('DELETE FROM matches WHERE id = $1', [matchId]);
    await pool.end();
  });

  it('locks AI pick before over 1 starts, refuses retroactive pick, scores 10/3/0, and keeps leaderboard clean', async () => {
    const initState = createInitialMatchState();
    const locked = await ensureAiPredictionForOver(matchId, 1, 1, 1, initState);
    expect(locked).not.toBeNull();
    expect(locked!.over).toBe(1);

    // Play over 1 (6 legal balls = 8 runs -> '6-10')
    await ingestBall(matchId, { runsBatter: 4 });
    // Attempting to create an AI pick for over 1 AFTER it started must return null
    const retroactive = await ensureAiPredictionForOver(matchId, 1, 1, 1, initState);
    expect(retroactive).toBeNull();

    await ingestBall(matchId, { runsBatter: 4 });
    for (let i = 0; i < 4; i += 1) {
      await ingestBall(matchId, { runsBatter: 0 });
    }

    // Scoring is idempotent on second call
    const secondScore = await scoreAiPredictions(matchId, 1, 1, 1);
    expect(secondScore).toBe(0);

    const aiRes = await request(app).get(`/api/matches/${matchId}/ai-prediction`);
    expect(aiRes.status).toBe(200);
    expect(aiRes.body.lastSettled).not.toBeNull();
    expect(aiRes.body.lastSettled.actualRuns).toBe(8);
    expect([0, 3, 10]).toContain(aiRes.body.lastSettled.points);

    // Existing leaderboard must NOT contain the AI
    const lbRes = await request(app).get(`/api/matches/${matchId}/leaderboard`);
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toEqual([]);
  });
});
