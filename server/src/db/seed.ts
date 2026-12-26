import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { FICTIONAL_TEAM_A, FICTIONAL_TEAM_B } from '../engine/cricket.js';
import { pool } from './pool.js';

export async function runSeed(): Promise<void> {
  const normalizedEmail = env.adminEmail.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(env.adminPassword, 10);

  await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name,
           role = 'admin'`,
    [normalizedEmail, passwordHash, env.adminName],
  );

  await pool.query(
    `INSERT INTO matches (id, title, team_a, team_b, status, current_game_no, current_innings, current_over, legal_balls_in_over, runs, wickets, last_seq, next_seq)
     VALUES ('demo', $1, $2, $3, 'live', 1, 1, 1, 0, 0, 0, 0, 1)
     ON CONFLICT (id) DO NOTHING`,
    [`${FICTIONAL_TEAM_A} vs ${FICTIONAL_TEAM_B} — Live Demo`, FICTIONAL_TEAM_A, FICTIONAL_TEAM_B],
  );

  await pool.query(
    `INSERT INTO games (match_id, game_no, status)
     VALUES ('demo', 1, 'live')
     ON CONFLICT (match_id, game_no) DO NOTHING`,
  );
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runSeed()
    .then(async () => {
      console.log('Seed completed.');
      await pool.end();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await pool.end();
      process.exit(1);
    });
}
