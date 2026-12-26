# Krikbuzz Live — Implementation Plan

Reference: [PROBLEM.md](PROBLEM.md) and [AGENTS.md](../AGENTS.md).

---

## 1. Data Model (PostgreSQL Plain SQL Migrations)

All tables live in PostgreSQL with plain SQL migrations in `server/db/migrations/`:

1. **`users`**
   - `id` `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `email` `TEXT NOT NULL UNIQUE`
   - `password_hash` `TEXT NOT NULL`
   - `name` `TEXT NOT NULL`
   - `role` `TEXT NOT NULL CHECK (role IN ('fan', 'admin')) DEFAULT 'fan'`
   - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`

2. **`matches`**
   - `id` `TEXT PRIMARY KEY` (e.g. `'demo'`)
   - `title` `TEXT NOT NULL`
   - `team_a` `TEXT NOT NULL`
   - `team_b` `TEXT NOT NULL`
   - `status` `TEXT NOT NULL CHECK (status IN ('live', 'completed')) DEFAULT 'live'`
   - `current_innings` `INT NOT NULL DEFAULT 1`
   - `current_over` `INT NOT NULL DEFAULT 1` (1-indexed active over for predictions/display)
   - `legal_balls_in_over` `INT NOT NULL DEFAULT 0` (0..5)
   - `runs` `INT NOT NULL DEFAULT 0`
   - `wickets` `INT NOT NULL DEFAULT 0`
   - `next_seq` `INT NOT NULL DEFAULT 1` (strictly increasing per match; never reset on `demo` loop)
   - `loop_count` `INT NOT NULL DEFAULT 1` (increments when `demo` loops)
   - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`

3. **`balls`**
   - `id` `BIGSERIAL PRIMARY KEY`
   - `match_id` `TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
   - `seq` `INT NOT NULL`
   - `loop_count` `INT NOT NULL DEFAULT 1`
   - `innings` `INT NOT NULL`
   - `over_num` `INT NOT NULL` (1-indexed over number)
   - `ball_in_over` `INT NOT NULL` (legal ball index 1..6, or current legal count for extras)
   - `is_legal` `BOOLEAN NOT NULL` (`false` for `wide` and `noball`)
   - `runs_batter` `INT NOT NULL DEFAULT 0`
   - `runs_extras` `INT NOT NULL DEFAULT 0`
   - `total_runs` `INT NOT NULL` (`runs_batter + runs_extras`)
   - `extra_type` `TEXT CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye'))`
   - `is_wicket` `BOOLEAN NOT NULL DEFAULT false`
   - `wicket_type` `TEXT`
   - `batsman` `TEXT NOT NULL`
   - `bowler` `TEXT NOT NULL`
   - `commentary` `TEXT` (populated asynchronously by LLM)
   - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Constraints & Indexes:
     - `UNIQUE (match_id, seq)`
     - `INDEX idx_balls_match_seq ON balls (match_id, seq)`
     - `INDEX idx_balls_match_loop_innings_over ON balls (match_id, loop_count, innings, over_num)`

4. **`predictions`**
   - `id` `BIGSERIAL PRIMARY KEY`
   - `match_id` `TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
   - `user_id` `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `loop_count` `INT NOT NULL DEFAULT 1`
   - `innings` `INT NOT NULL`
   - `over_num` `INT NOT NULL`
   - `bucket` `TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+'))`
   - `points` `INT` (`NULL` until over completes; `10` exact, `3` adjacent, `0` otherwise)
   - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Constraints:
     - `UNIQUE (match_id, user_id, loop_count, innings, over_num)` (prevents double predictions)

5. **`chat_messages`**
   - `id` `BIGSERIAL PRIMARY KEY`
   - `match_id` `TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
   - `user_id` `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
   - `text` `TEXT NOT NULL`
   - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
   - Index: `INDEX idx_chat_match_created ON chat_messages (match_id, created_at DESC)`

6. **`innings_summaries`** (for G2)
   - `id` `BIGSERIAL PRIMARY KEY`
   - `match_id` `TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE`
   - `loop_count` `INT NOT NULL DEFAULT 1`
   - `innings` `INT NOT NULL`
   - `highlights` `JSONB NOT NULL` (3 AI-generated highlights)
   - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `UNIQUE (match_id, loop_count, innings)`

---

## 2. Request & Realtime Flows

### A. Auth & Roles (`POST /api/auth/signup`, `POST /api/auth/login`)
1. Validate `{ email, password, name }` (signup) or `{ email, password }` (login) with Zod from `shared/`.
2. Hash password with `bcryptjs` / `argon2`; always assign `role = 'fan'` on signup (admin user seeded via migration/startup env).
3. Issue signed JWT Bearer token (`{ sub: user.id, role: user.role, name: user.name }`), return `{ token, user }`.
4. Auth middleware verifies `Authorization: Bearer <token>`; `requireAdmin` enforces `user.role === 'admin'` (`403` otherwise).

### B. Ball Ingestion, Simulator & `POST /api/matches/:id/simulate`
1. `demo` simulator ticks every 2.5s (< 3s requirement); `POST /api/matches/:id/simulate` (admin-only) triggers an immediate delivery.
2. Inside a single Postgres transaction (`BEGIN ... COMMIT`):
   - `SELECT ... FROM matches WHERE id = $1 FOR UPDATE` to serialize concurrent ball writes.
   - Assign `seq = match.next_seq`, increment `next_seq = next_seq + 1`.
   - Compute cricket state:
     - `is_legal = extra_type NOT IN ('wide', 'noball')`.
     - If `is_legal`, increment `legal_balls_in_over`; when it reaches `6`, mark over complete, reset `legal_balls_in_over = 0`, increment `current_over`.
     - Update `runs` and `wickets`.
   - Insert into `balls` and update `matches`.
   - If an over just completed, score all `predictions` for `(match_id, loop_count, innings, completed_over)`.
   - If an innings/match ends on `demo`, increment `loop_count`, reset innings/over/runs/wickets to start next loop, **preserving `next_seq`**.
3. Commit transaction, then **immediately** broadcast `{ type: "ball", seq, ...ballData }` to all `/ws` clients subscribed to `matchId` (and optionally publish to Redis pub/sub for G1).
4. **Async AI Commentary (non-blocking)**: Fire-and-forget async job passes only the ball's structured data to the LLM, updates `balls.commentary`, and broadcasts `{ type: "commentary", matchId, seq, commentary }` over `/ws`.

### C. WebSocket Hub (`/ws?matchId=<id>&since=<seq>`)
1. Parse `matchId` and `since` (default `0`).
2. Attach a temporary per-socket event buffer and subscribe the socket to the match's live broadcast channel **before** querying Postgres.
3. Query `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`.
4. Send each historical ball as JSON `{ "type": "ball", ... }` and track `lastSentSeq`.
5. Drain buffered live events with `seq > lastSentSeq` in ascending `seq` order, then switch socket to direct live streaming.

### D. Predictions & Leaderboard (`POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`)
1. Validate `{ innings, over, bucket }` (`'0-5' | '6-10' | '11+'`) with Zod.
2. Check match state: lock if `innings < current_innings` or (`innings === current_innings` and `over <= current_over` when `legal_balls_in_over > 0` or over already started; specifically, predictions are allowed only for upcoming overs before their first ball). Return `400`/`409` if locked.
3. Insert into `predictions`; catch unique violation (`23505`) and return `409` (no double predictions).
4. On over completion: sum `total_runs` of all balls in `(match_id, loop_count, innings, over_num)`, map to actual bucket index (`0` = `0-5`, `1` = `6-10`, `2` = `11+`), award `10` if `diff === 0`, `3` if `diff === 1`, `0` otherwise.
5. `GET /api/matches/:id/leaderboard` aggregates `SUM(points)` per user for the match (`loop_count` or overall match) and returns ranked entries.

### E. Fan Chat (`POST /api/matches/:id/chat`)
1. Enforce rate limit: max **5 messages per 10 seconds** per user (sliding window). Return `429` if exceeded.
2. Moderate `text` via LLM (with fast deterministic profanity/abuse fallback if LLM times out): if abusive, return `422` and do not persist or broadcast.
3. Persist to `chat_messages` and broadcast `{ type: "chat", matchId, message }` over `/ws`.

### F. Ask the Match (`POST /api/matches/:id/ask`)
1. Validate `{ question }` with Zod.
2. Query Postgres for grounded match facts: current scorecard, batting/bowling aggregates from `balls` (top scorers, wicket-takers, run rates, recent overs) for the current match/loop.
3. Prompt LLM with strict grounding instructions: answer **only** from the provided JSON stats, never invent numbers, and explicitly refuse if the data cannot answer the question.
4. Return `{ "answer": "..." }`.

---

## 3. Open Spec Choices & Assumptions

| Open Question in `PROBLEM.md` | Choice Made |
| --- | --- |
| **Auth token format & admin seeding** | Stateless JWT Bearer tokens (`HS256`, secret in `.env`). Signup always creates `fan`; `admin` account is seeded via `.env` (`ADMIN_EMAIL`, `ADMIN_PASSWORD`) on startup/migration. |
| **Over numbering & prediction lock boundary** | Overs are **1-indexed** (`1, 2, ...`). An over is considered "started" as soon as its 1st delivery is recorded (or `over <= current_over` once `current_over` begins; specifically predictions are accepted only for `over > current_over` or `over === current_over` when 0 balls have been bowled in `current_over` — we will enforce `over > current_over` once any ball in `current_over` is bowled, or simpler: `over > current_over` at all times so fans predict the *next* over before it starts). |
| **"Next one" bucket scoring** | Buckets ordered `['0-5', '6-10', '11+']` (indices 0, 1, 2). Exact match (`|pred - actual| == 0`) = **10 pts**; adjacent (`|pred - actual| == 1`) = **3 pts**; `0-5` vs `11+` (`diff == 2`) = **0 pts**. |
| **`demo` loop & `seq` / predictions** | `demo` simulates a 5-over or 20-over innings at 1 ball every 2.5s. On loop reset, `loop_count` increments and scorecard/overs reset, while `seq` **strictly continues incrementing**. |
| **Async commentary over `/ws`** | `"type": "ball"` is broadcast immediately without waiting for the LLM; commentary arrives as a follow-up `"type": "commentary"` event (`{ type: "commentary", matchId, seq, commentary }`) and is stored on `balls.commentary`. |
| **LLM resilience in tests/offline** | Use Gemini API (`GEMINI_API_KEY` in `.env`) with short timeouts; if key is absent or provider fails, fall back gracefully (template commentary, keyword moderation, explicit refusal/stat lookup) so ball feed and contract tests never hang. |
| **`/simulate` payload** | `POST /api/matches/:id/simulate` (admin only) accepts optional `{ count?: number }` (default `1`) to advance simulated balls immediately for testing/demo control. |
| **Single-origin serving** | Express serves `web/dist` static assets and SPA fallback on the same port as `/api/*` and `/ws`; Vite dev server proxies `/api` and `/ws` in dev. |

---

## 4. Evaluation Checklist Mapping

| Evaluation Area | Points | Planned Tasks |
| --- | --- | --- |
| **Auth and roles** | 10 | • SQL `users` table + admin seed<br>• `POST /api/auth/signup` & `POST /api/auth/login` with bcrypt/argon2 + JWT<br>• `requireAuth` & `requireAdmin` middleware (`401`/`403`) |
| **Live feed and data model** | 12 | • SQL migrations (`matches`, `balls`, `predictions`, `chat_messages`)<br>• Transactional `seq` assignment + `demo` loop (`seq` monotonic)<br>• Cricket scoring engine (legal balls only for overs, wides/no-balls add runs only, run rate)<br>• `GET /api/matches` & `GET /api/matches/:id/balls?since=<seq>` |
| **Realtime** | 20 | • `ws` hub at `/ws?matchId=<id>&since=<seq>`<br>• Buffer-before-query replay-to-live handoff (0 missed/duplicate balls)<br>• <1s fan-out verified with 50 concurrent WS clients load test |
| **Predictions and leaderboard** | 15 | • `POST /api/matches/:id/predictions` with Zod bucket validation<br>• Over-start lock check + DB `UNIQUE` constraint (no double predictions)<br>• Over-completion scoring (10 / 3 / 0) + `GET /api/matches/:id/leaderboard` |
| **Fan chat** | 10 | • `POST /api/matches/:id/chat` + WS `"type": "chat"` broadcast<br>• Sliding-window rate limit (5 msgs / 10s → `429`)<br>• AI moderation blocking abuse with HTTP `422` |
| **AI features** | 18 | • Non-blocking async 1-line commentary from ball data only<br>• `POST /api/matches/:id/ask` grounded in Postgres `balls`/scorecard aggregates with strict refusal guardrail |
| **Engineering** | 15 | • `shared/` Zod schemas & strict TS types<br>• Unit tests (scoring, predictions, seq, rate limit) + contract tests (`contract-check`)<br>• Responsive mobile-first React UI (loading, empty, error states, a11y/keyboard basics)<br>• Docs (`AGENTS.md`, `docs/PLAN.md`), `.env.example`, clean per-step git commits |
| **Bonus & Good-to-have** | +30 | • **G2**: AI innings summary with 3 highlights on innings end<br>• **G1** (if needed): Redis pub/sub WS scaling across 2 instances<br>• **Bonus**: Offline PWA scorecard + wicket push notifications / voice Ask the match |
