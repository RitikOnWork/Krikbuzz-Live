# Krikbuzz Live

Real-time cricket match centre with live ball-by-ball updates, WebSocket replay-to-live streaming, over-by-over predictions, fan chat with hybrid moderation, and grounded AI commentary/Q&A.

## Architecture

```mermaid
flowchart LR
  Client["Web Client (React + Vite PWA)"] -->|HTTP /api/*| Proxy["Nginx / Express"]
  Client -->|WS /ws?matchId=...&since=...| Hub["WS Hub (hub.ts)"]
  Proxy --> API["Express API (app.ts)"]
  API --> PG["PostgreSQL (matches, balls, predictions, chat)"]
  Sim["Demo Simulator (advisory lock)"] --> Ingest["ingestBall()"]
  Ingest --> PG
  Ingest -->|POST-COMMIT| PubSub["Redis Pub/Sub (pubsub.ts)"]
  PubSub --> Hub
  Ingest -->|Async Queue| AI["AI Worker (Gemini -> Groq fallback)"]
  AI --> PG
  AI --> PubSub
```

## Setup

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure environment**:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` with your PostgreSQL `DATABASE_URL` and `JWT_SECRET`.
3. **Run migrations and seed**:
   ```bash
   npm run migrate
   npm run seed
   ```
4. **Build and start (single origin)**:
   ```bash
   npm run build
   npm start
   ```
   Or run in development mode (`server` on `:4000`, `web` Vite dev server on `:5173` proxying `/api` and `/ws`):
   ```bash
   npm run dev
   ```
5. **Run tests**:
   ```bash
   npm test
   ```
   Load test (50 WS clients + 10-client drop/reconnect):
   ```bash
   npx tsx tests/load.ts http://localhost:4000
   ```
   Multi-instance Docker Compose (2 app instances, Redis, Postgres, Nginx):
   ```bash
   docker compose up --build -d
   npx tsx tests/multi-instance.ts http://localhost:4001 http://localhost:4002
   ```

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `4000` | HTTP & WebSocket server port |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `JWT_SECRET` | Yes | — | Secret for signing Bearer JWTs |
| `JWT_EXPIRES_IN` | No | `7d` | JWT expiration duration |
| `ADMIN_EMAIL` | No | `admin@krikbuzz.live` | Seeded admin account email |
| `ADMIN_PASSWORD` | No | `AdminPassword123!` | Seeded admin account password |
| `ADMIN_NAME` | No | `Admin` | Seeded admin display name |
| `GEMINI_API_KEY` | No | `""` | Primary LLM provider key (Gemini) |
| `GEMINI_MODEL` | No | `gemini-2.0-flash` | Gemini model name |
| `GROQ_API_KEY` | No | `""` | Fallback LLM provider key (Groq) |
| `GROQ_MODEL` | No | `llama-3.1-8b-instant` | Groq model name |
| `REDIS_URL` | No | `""` | Redis URL for multi-instance pub/sub & rate limits |
| `VAPID_PUBLIC_KEY` | No | `""` | Web Push VAPID public key |
| `VAPID_PRIVATE_KEY` | No | `""` | Web Push VAPID private key |
| `VAPID_SUBJECT` | No | `mailto:admin@krikbuzz.live` | Web Push VAPID subject |

## API & WebSocket Contract

- `GET /api/health` → `{"status":"ok"}`
- `POST /api/auth/signup` `{email, password, name}` → `201` `{"token","user"}` (always creates `fan`)
- `POST /api/auth/login` `{email, password}` → `200` `{"token","user"}`
- `GET /api/matches` → `200` `{"matches":[...]}` (includes `demo`)
- `GET /api/matches/:id/balls?since=<seq>` → `200` `{"balls":[...]}`
- `POST /api/matches/:id/simulate` (admin Bearer token) → `200` `{"ok":true,"matchId","match","ball"}`
- `POST /api/matches/:id/predictions` (Bearer token) `{innings, over, bucket}` (`0-5` | `6-10` | `11+`) → `201`
- `GET /api/matches/:id/leaderboard` → `200` `{"leaderboard":[...]}`
- `GET /api/matches/:id/chat?limit=50` → `200` `{"messages":[...]}`
- `POST /api/matches/:id/chat` (Bearer token) `{text}` → `201` (`422` blocked, `429` rate limited)
- `POST /api/matches/:id/ask` (Bearer token) `{question}` → `200` `{"answer":"..."}`
- `GET /api/push/vapid-public-key`, `POST /api/push/subscribe`, `POST /api/push/unsubscribe`
- `WS /ws?matchId=<id>&since=<seq>` → JSON events with `"type": "ball" | "commentary" | "score" | "chat" | "leaderboard"`

## Assumptions & Limits

- **Format & Demo Retention**: T20 format (20 overs/innings, 10 wickets). `demo` loops continuously at 1 delivery every 2.5s while keeping `last_seq` strictly monotonic and retaining only the last 10 `game_no`s.
- **Over Indexing & Predictions**: Overs are 1-indexed (`1..20`). Only the next unstarted over is open for prediction, locked inside a `FOR UPDATE` transaction on `matches`. Scoring awards `10` (exact), `3` (adjacent), `0` (other).
- **Rate Limits**: Auth endpoints `200 req/min/IP`; Chat `5 msgs/10s/user`; Ask `10 req/min/user`; Wicket Push `1 push/min/user/match`.
- **WebSocket Backpressure**: Slow clients exceeding `512 KB` `bufferedAmount` are closed with code `4008` so they can reconnect using `since=<lastSeq>`.
