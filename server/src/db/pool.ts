import { Pool } from 'pg';
import { env } from '../config/env.js';

const needsSsl =
  !env.databaseUrl.includes('localhost') &&
  !env.databaseUrl.includes('127.0.0.1') &&
  (env.databaseUrl.includes('sslmode=require') ||
    env.databaseUrl.includes('supabase.com') ||
    env.databaseUrl.includes('neon.tech') ||
    env.databaseUrl.includes('render.com'));

export const pool = new Pool({
  connectionString: env.databaseUrl,
  ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
});
