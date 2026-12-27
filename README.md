# Krikbuzz Live

Real-time cricket match centre with live ball-by-ball updates, WebSocket replay-to-live streaming, over-by-over predictions, fan chat, and grounded AI features.

- **Live Deployment**: https://krikbuzz-live-hgaw.onrender.com

## Screenshots

> **Pending**: Mobile (`360px`/`390px`) and desktop (`1280px`) screenshots have not been captured yet because Chrome DevTools remote debugging (`DevToolsActivePort`) was unavailable during verification.

## Features & Requirement Status

| ID | Requirement | Status | Notes |
| --- | --- | --- | --- |
| **M1** | Auth & roles (`fan`, `admin`) | **Done** | Verified on Render (`401`/`403`/`409`). |
| **M2** | Live feed, `seq`, scorecard math | **Done** | Verified on Render including wides & no-balls. |
| **M3** | Realtime `/ws` + `since=<seq>` replay | **Done** | Verified with 50-client `tests/load.ts` (`max=0ms` on warm run). |
| **M4** | Predictions & leaderboard | **Done** | Pure unit tests pass; DB integration tests need local Postgres credentials. |
| **M5** | Fan chat, 5/10s rate limit, moderation (`422`) | **Done** | Pure unit tests pass; DB integration tests need local Postgres credentials. |
| **M6** | AI commentary & Ask the match | **Done** | Falls back to templates / keyword router when `GEMINI_API_KEY` & `GROQ_API_KEY` are unset. |
| **M7** | Mobile-first UI & accessibility | **Partial** | Built with `npm run build -w web`; browser visual & Lighthouse audits not yet run. |
| **G1** | 2-instance WS hub with Redis pub/sub | **Partial** | Implemented (`pubsub.ts`, `docker-compose.yml`, `nginx.conf`); not run locally (no `docker`) or on Render free tier (`REDIS_URL` unset). |
| **G2** | AI innings summary (3 highlights) | **Partial** | Persisted to `innings_summaries` on innings end; no public HTTP GET route yet. |
| **Bonus** | PWA, Wicket Push, Voice Ask, Catch Me Up, Beat the AI | **Done** | PWA offline scorecard, `/api/push/*` (needs `VAPID_*` keys), SpeechRecognition Voice Ask, `GET /catchup`, `GET /ai-prediction`. |

## Tech Stack

- **Backend**: Node.js 22, TypeScript (`strict: true`), Express 5, `ws`, `pg`, `ioredis`, `bcryptjs`, `jsonwebtoken`, `web-push`, `zod`
- **Database**: PostgreSQL with plain SQL migrations (`server/db/migrations/`)
- **Frontend**: React 19, Vite 6, custom Stadium Night CSS, Service Worker + Web App Manifest
- **Tests**: Vitest, Supertest, `tsx` load scripts

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy environment template and fill in values (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
3. Run migrations and seed the admin user + `demo` match:
   ```bash
   npm run migrate
   npm run seed
   ```
4. Build and start on one origin (`http://localhost:4000`), or run dev servers (`:4000` + `:5173`):
   ```bash
   npm run build
   npm start
   ```

## Environment Variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | HTTP/WS port (default `4000`) |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `JWT_SECRET` | Yes | Signing secret for Bearer JWTs |
| `JWT_EXPIRES_IN` | No | JWT expiry (default `7d`) |
| `ADMIN_EMAIL` | No | Seeded admin email |
| `ADMIN_PASSWORD` | Prod only | Seeded admin password (required when `NODE_ENV=production`) |
| `ADMIN_NAME` | No | Seeded admin display name |
| `GEMINI_API_KEY` | No | Primary LLM provider key |
| `GEMINI_MODEL` | No | Gemini model name |
| `GROQ_API_KEY` | No | Fallback LLM provider key |
| `GROQ_MODEL` | No | Groq model name |
| `REDIS_URL` | No | Enables Redis pub/sub & Redis rate limiting |
| `VAPID_PUBLIC_KEY` | No | Web Push VAPID public key |
| `VAPID_PRIVATE_KEY` | No | Web Push VAPID private key |
| `VAPID_SUBJECT` | No | Web Push VAPID contact URI |

## Scripts & Tests

- `npm run dev` — Run `server` (`tsx watch`) and `web` (`vite`) concurrently
- `npm run build` — Build `shared/`, `web/`, and `server/`
- `npm start` — Run migrations, seed, and start `server/dist/index.js`
- `npm run migrate` / `npm run seed` — Apply SQL migrations / seed admin & `demo` match
- `npm test` — Run all Vitest suites (`tests/*.test.ts`)
- `npx tsx tests/load.ts https://krikbuzz-live-hgaw.onrender.com` — 50-client WS latency & 10-client reconnect replay test
- `npx tsx tests/multi-instance.ts http://localhost:4001 http://localhost:4002` — Multi-instance Redis pub/sub check

## API & WebSocket Reference

| Method & Path | Auth | Example |
| --- | --- | --- |
| `GET /api/health` | Public | `curl https://krikbuzz-live-hgaw.onrender.com/api/health` → `{"status":"ok"}` |
| `POST /api/auth/signup` | Public | `{"email":"fan@example.com","password":"Password123!","name":"Fan"}` → `201 {"token","user"}` |
| `POST /api/auth/login` | Public | `{"email":"fan@example.com","password":"Password123!"}` → `200 {"token","user"}` |
| `GET /api/matches` | Public | `{"matches":[{"id":"demo","runs":77,"wickets":1,...}]}` |
| `GET /api/matches/:id/balls?since=0` | Public | `{"balls":[{"seq":1,"over":1,"ballInOver":1,...}]}` |
| `POST /api/matches/:id/simulate` | Admin | `POST /api/matches/demo/simulate` (`Authorization: Bearer <admin>`) → `200 {"ok":true,"match","ball"}` |
| `POST /api/matches/:id/predictions` | Fan/Admin | `{"innings":1,"over":8,"bucket":"6-10"}` → `201 {"prediction":{...}}` |
| `GET /api/matches/:id/leaderboard` | Public | `{"leaderboard":[{"rank":1,"name":"Fan","points":10,"correctCount":1}]}` |
| `GET /api/matches/:id/chat?limit=50` | Public | `{"messages":[{"id":1,"userName":"Fan","text":"Six!"}]}` |
| `POST /api/matches/:id/chat` | Fan/Admin | `{"text":"Great shot!"}` → `201` (`422` moderated, `429` >5/10s) |
| `POST /api/matches/:id/ask` | Fan/Admin | `{"question":"Who is the top scorer?"}` → `200 {"answer":"..."}` |
| `GET /api/matches/:id/catchup?since=10` | Public | `{"summary":"...","missedBalls":12,"fromSeq":10,"toSeq":22,"cached":false}` |
| `GET /api/matches/:id/ai-prediction` | Public | `{"current":{...},"lastSettled":{...},"aiTotalPoints":10}` |
| `GET /api/push/vapid-public-key` | Public | `{"publicKey":null}` |
| `POST /api/push/subscribe` & `/unsubscribe` | Fan/Admin | `{"matchId":"demo","subscription":{"endpoint":"...","keys":{...}}}` |
| `WS /ws?matchId=demo&since=0` | Public | Receives `{"type":"ball","seq":1,"matchId":"demo","serverTs":...,"ball":{...}}` plus `commentary`, `score`, `chat`, `leaderboard`, `ai_prediction` |

## Deploy on Render

1. Push to GitHub and create a Blueprint from [render.yaml](render.yaml) (or a Docker Web Service using [Dockerfile](Dockerfile)).
2. Set `DATABASE_URL` (use an IPv4-reachable host such as Supabase Session Pooler or Render Internal Database URL), `JWT_SECRET`, `ADMIN_PASSWORD`, and optional `GROQ_API_KEY` / `GEMINI_API_KEY` / `VAPID_*`.
3. Render builds the multi-stage `Dockerfile`, runs migrations + seed on boot, and checks `GET /api/health`.

## Known Limitations

- **Local DB tests**: DB-backed integration tests in `tests/*.test.ts` require valid PostgreSQL credentials in `.env`.
- **Single-instance free tier**: Render free tier runs 1 instance without Redis (`REDIS_URL` unset) and spins down when idle (~15–20s cold start).
- **Demo retention**: `demo` keeps only the last 10 `game_no` records (`server/src/engine/ingest.ts`).
