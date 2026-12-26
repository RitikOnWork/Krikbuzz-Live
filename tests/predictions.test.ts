import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/src/app.js';
import { runMigrations } from '../server/src/db/migrate.js';
import { pool } from '../server/src/db/pool.js';
import { createInitialMatchState } from '../server/src/engine/cricket.js';
import { ingestBall } from '../server/src/engine/ingest.js';
import {
  getNextPredictableOver,
  runsToBucket,
  scoreOverPredictions,
  scorePrediction,
} from '../server/src/engine/predictions.js';

describe('Pure Prediction Scoring & Boundaries', () => {
  it('maps bucket boundaries 5 / 6 / 10 / 11 accurately', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');
    expect(runsToBucket(24)).toBe('11+');
  });

  it('scores 10 for exact bucket, 3 for adjacent, 0 otherwise', () => {
    expect(scorePrediction('0-5', 5)).toEqual({ points: 10, isExact: true });
    expect(scorePrediction('0-5', 6)).toEqual({ points: 3, isExact: false });
    expect(scorePrediction('0-5', 11)).toEqual({ points: 0, isExact: false });

    expect(scorePrediction('6-10', 5)).toEqual({ points: 3, isExact: false });
    expect(scorePrediction('6-10', 6)).toEqual({ points: 10, isExact: true });
    expect(scorePrediction('6-10', 10)).toEqual({ points: 10, isExact: true });
    expect(scorePrediction('6-10', 11)).toEqual({ points: 3, isExact: false });

    expect(scorePrediction('11+', 5)).toEqual({ points: 0, isExact: false });
    expect(scorePrediction('11+', 10)).toEqual({ points: 3, isExact: false });
    expect(scorePrediction('11+', 11)).toEqual({ points: 10, isExact: true });
  });

  it('opens over 1 before first ball and innings 2 over 1 during innings_break', () => {
    const preMatch = createInitialMatchState();
    expect(getNextPredictableOver(preMatch, false)).toEqual({ innings: 1, over: 1 });
    expect(getNextPredictableOver(preMatch, true)).toEqual({ innings: 1, over: 2 });

    const midOver = { ...preMatch, legalBalls: 2, ballsInOver: 2, overNumber: 1 };
    expect(getNextPredictableOver(midOver, true)).toEqual({ innings: 1, over: 2 });

    const inningsBreak = { ...preMatch, status: 'innings_break' as const };
    expect(getNextPredictableOver(inningsBreak, false)).toEqual({ innings: 2, over: 1 });
  });
});

describe('Predictions & Leaderboard Integration', () => {
  const app = createApp();
  const matchId = `pred-test-${Date.now()}`;
  const createdEmails: string[] = [];

  async function signupFan(label: string) {
    const email = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
    createdEmails.push(email.toLowerCase());
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!', name: label });
    return { token: res.body.token as string, userId: res.body.user.id as string };
  }

  beforeAll(async () => {
    await runMigrations();
    await pool.query(
      `INSERT INTO matches (id, title, team_a, team_b, status, current_game_no, current_innings, current_over, legal_balls_in_over, runs, wickets, last_seq, next_seq)
       VALUES ($1, 'Pred Test Match', 'T1', 'T2', 'live', 1, 1, 1, 0, 0, 0, 0, 1)`,
      [matchId],
    );
  });

  afterAll(async () => {
    await pool.query('DELETE FROM matches WHERE id = $1', [matchId]);
    if (createdEmails.length > 0) {
      await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [createdEmails]);
    }
    await pool.end();
  });

  it('allows predicting over 1 before first ball, rejects late submit, and rejects two parallel submits', async () => {
    const fan1 = await signupFan('fan-one');
    const fan2 = await signupFan('fan-two');

    // Parallel submits by fan1 for (innings: 1, over: 1) before first ball
    const [p1, p2] = await Promise.all([
      request(app)
        .post(`/api/matches/${matchId}/predictions`)
        .set('Authorization', `Bearer ${fan1.token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' }),
      request(app)
        .post(`/api/matches/${matchId}/predictions`)
        .set('Authorization', `Bearer ${fan1.token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' }),
    ]);

    const statuses = [p1.status, p2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Bowl 1st ball of over 1 -> over 1 is now locked
    await ingestBall(matchId, { runsBatter: 4 });

    // Late submit for over 1 must fail with 409 OVER_LOCKED
    const late = await request(app)
      .post(`/api/matches/${matchId}/predictions`)
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('OVER_LOCKED');

    // Over 2 is now open for fan2
    const nextOver = await request(app)
      .post(`/api/matches/${matchId}/predictions`)
      .set('Authorization', `Bearer ${fan2.token}`)
      .send({ innings: 1, over: 2, bucket: '0-5' });
    expect(nextOver.status).toBe(201);
  });

  it('scores over completion idempotently (even when run twice) and updates leaderboard', async () => {
    // Finish over 1 (5 more legal balls + 1 wide = total 4 + 1(wide) + 2 = 7 runs -> '6-10')
    await ingestBall(matchId, { extraType: 'wide', runsExtras: 1 });
    await ingestBall(matchId, { runsBatter: 2 });
    for (let i = 0; i < 4; i += 1) {
      await ingestBall(matchId, { runsBatter: 0 });
    }

    // Running scoreOverPredictions a second time must update 0 rows (idempotent)
    const secondRunCount = await scoreOverPredictions(matchId, 1, 1, 1);
    expect(secondRunCount).toBe(0);

    const lbRes = await request(app).get(`/api/matches/${matchId}/leaderboard`);
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard.length).toBe(1);
    expect(lbRes.body.leaderboard[0]).toMatchObject({
      rank: 1,
      points: 10,
      correctCount: 1,
    });
  });
});
