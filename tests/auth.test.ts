import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/src/app.js';
import { runMigrations } from '../server/src/db/migrate.js';
import { runSeed } from '../server/src/db/seed.js';
import { pool } from '../server/src/db/pool.js';
import { env } from '../server/src/config/env.js';

const app = createApp();
const createdEmails: string[] = [];

function uniqueEmail(prefix: string): string {
  const email = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  createdEmails.push(email.toLowerCase());
  return email;
}

describe('Skeleton, Health, Auth & Matches', () => {
  beforeAll(async () => {
    await runMigrations();
    await runSeed();
  });

  afterAll(async () => {
    if (createdEmails.length > 0) {
      await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [createdEmails]);
    }
    await pool.end();
  });

  it('GET /api/health returns exactly {"status":"ok"}', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /api/matches includes match with id "demo"', async () => {
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.matches)).toBe(true);
    const demo = res.body.matches.find((m: { id: string }) => m.id === 'demo');
    expect(demo).toBeDefined();
    expect(demo.id).toBe('demo');
  });

  it('POST /api/auth/signup creates a fan, ignores role in body, and omits password hash', async () => {
    const email = uniqueEmail('fan');
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!', name: 'Test Fan', role: 'admin' });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.token.length).toBeGreaterThan(10);
    expect(res.body.user).toMatchObject({
      email: email.toLowerCase(),
      name: 'Test Fan',
      role: 'fan',
    });
    expect(res.body.user.password_hash).toBeUndefined();
    expect(res.body.user.password).toBeUndefined();
  });

  it('POST /api/auth/signup returns 409 for duplicate email', async () => {
    const email = uniqueEmail('dup');
    const first = await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!', name: 'First' });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post('/api/auth/signup')
      .send({ email: email.toUpperCase(), password: 'Password123!', name: 'Second' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('EMAIL_EXISTS');
  });

  it('POST /api/auth/signup returns 400 with consistent JSON error on invalid input', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'not-an-email', password: '123', name: '' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('POST /api/auth/login returns {token, user} for valid credentials and 401 otherwise', async () => {
    const email = uniqueEmail('login');
    await request(app)
      .post('/api/auth/signup')
      .send({ email, password: 'Password123!', name: 'Login Fan' });

    const okRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'Password123!' });
    expect(okRes.status).toBe(200);
    expect(typeof okRes.body.token).toBe('string');
    expect(okRes.body.user.email).toBe(email.toLowerCase());
    expect(okRes.body.user.password_hash).toBeUndefined();

    const badRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'WrongPassword!' });
    expect(badRes.status).toBe(401);
    expect(badRes.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('requireAuth & requireAdmin enforce 401 vs 403 vs 200 on admin route', async () => {
    const noAuth = await request(app).post('/api/matches/demo/simulate');
    expect(noAuth.status).toBe(401);

    const badAuth = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badAuth.status).toBe(401);

    const fanEmail = uniqueEmail('fan-role');
    const fanSignup = await request(app)
      .post('/api/auth/signup')
      .send({ email: fanEmail, password: 'Password123!', name: 'Fan' });
    const fanToken = fanSignup.body.token as string;

    const fanRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanRes.status).toBe(403);
    expect(fanRes.body.error.code).toBe('FORBIDDEN');

    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: env.adminEmail, password: env.adminPassword });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');

    const adminRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminLogin.body.token}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toMatchObject({ ok: true, matchId: 'demo' });
    expect(adminRes.body.ball.seq).toBeGreaterThanOrEqual(1);
  });

  it('auth rate limiter allows at least 100 requests per minute from one IP', async () => {
    const requests = Array.from({ length: 105 }, (_, i) =>
      request(app)
        .post('/api/auth/login')
        .send({ email: `nonexistent-${i}@example.com`, password: 'Password123!' }),
    );
    const responses = await Promise.all(requests);
    const throttled = responses.filter((r) => r.status === 429);
    expect(throttled.length).toBe(0);
  });
});
