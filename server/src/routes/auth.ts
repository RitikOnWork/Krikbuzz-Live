import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { LoginBodySchema, SignupBodySchema, type PublicUser } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { signToken } from '../middleware/auth.js';

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 60_000,
  limit: 200,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many authentication requests, please try again shortly.',
      },
    });
  },
});

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: 'fan' | 'admin';
  created_at: Date;
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at.toISOString(),
  };
}

authRouter.post('/signup', authLimiter, async (req, res, next) => {
  try {
    const parsed = SignupBodySchema.parse(req.body);
    const email = parsed.email.toLowerCase();
    const passwordHash = await bcrypt.hash(parsed.password, 10);

    // Signup always creates role 'fan' and ignores any role supplied in req.body.
    const result = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'fan')
       RETURNING id, email, password_hash, name, role, created_at`,
      [email, passwordHash, parsed.name],
    );

    const row = result.rows[0];
    const user = toPublicUser(row);
    const token = signToken({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });

    res.status(201).json({ token, user });
  } catch (err: unknown) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    ) {
      next(new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists'));
      return;
    }
    next(err);
  }
});

authRouter.post('/login', authLimiter, async (req, res, next) => {
  try {
    const parsed = LoginBodySchema.parse(req.body);
    const email = parsed.email.toLowerCase();

    const result = await pool.query<UserRow>(
      `SELECT id, email, password_hash, name, role, created_at
       FROM users
       WHERE email = $1`,
      [email],
    );

    const row = result.rows[0];
    if (!row) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const valid = await bcrypt.compare(parsed.password, row.password_hash);
    if (!valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const user = toPublicUser(row);
    const token = signToken({
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });

    res.status(200).json({ token, user });
  } catch (err) {
    next(err);
  }
});
