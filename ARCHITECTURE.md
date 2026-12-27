# Krikbuzz Live — Architecture

## 1. System Architecture

```mermaid
flowchart LR
  Fan["Web Client (React + Vite PWA)"] -->|HTTP /api/*| Express["Express API (server/src/app.ts)"]
  Fan -->|WS /ws?matchId=...&since=...| Hub["WS Hub (server/src/ws/hub.ts)"]
  Express --> PG["PostgreSQL (pg.Pool)"]
  Sim["Demo Simulator (advisory lock)"] --> Ingest["ingestBall() (ingest.ts)"]
  Ingest --> PG
  Ingest -->|POST-COMMIT| PubSub["Redis Pub/Sub or Local (pubsub.ts)"]
  PubSub --> Hub
  Ingest -->|Async Queue| Comm["Commentary Worker (commentary.ts)"]
  Ingest -->|Async| BeatAI["Beat the AI (beatAi.ts)"]
  Ingest -->|Wicket Push| Push["Web Push (webPush.ts)"]
  Comm --> LLM["LLM Client (Gemini -> Groq)"]
  BeatAI --> LLM
  Express --> LLM
```

---

## 2. Sequence Diagrams

### Ball Ingest to Fan

```mermaid
sequenceDiagram
  participant Sim as "Simulator / Admin"
  participant Ingest as "ingestBall()"
  participant DB as "PostgreSQL"
  participant Pub as "Pub/Sub (pubsub.ts)"
  participant Hub as "WS Hub (hub.ts)"
  participant AI as "Commentary & BeatAI"

  Sim->>Ingest: ingestBall(matchId, input?)
  Ingest->>DB: BEGIN + SELECT matches FOR UPDATE
  Ingest->>DB: Increment last_seq, INSERT balls, UPDATE matches
  Ingest->>DB: COMMIT
  Ingest->>Pub: publishMatchEvent("ball" & "score")
  Pub->>Hub: deliverLocalMatchEvent()
  Hub-->>Sim: WS frames to connected fans
  Ingest--)AI: enqueueCommentary() & getAiPredictionState()
  AI->>DB: UPDATE balls.commentary / INSERT ai_predictions
  AI->>Pub: publishMatchEvent("commentary" & "ai_prediction")
```

### Reconnect with `since=<seq>`

```mermaid
sequenceDiagram
  participant Client as "useMatchSocket.ts"
  participant Hub as "WS Hub (hub.ts)"
  participant DB as "PostgreSQL"

  Client->>Hub: Connect /ws?matchId=demo&since=42
  Hub->>Hub: Register client in mode="buffering" (lastSentSeq=42)
  Hub->>DB: SELECT * FROM balls WHERE match_id=$1 AND seq > 42 ORDER BY seq ASC
  DB-->>Hub: Rows seq 43..45
  Hub-->>Client: Send seq 43, 44, 45
  Hub->>Hub: Flush client.buffer skipping seq <= 45
  Hub->>Hub: Switch client to mode="live"
```

### Prediction Lock and Scoring

```mermaid
sequenceDiagram
  participant Fan as "Fan Client"
  participant API as "POST /predictions"
  participant DB as "PostgreSQL"
  participant Ingest as "ingestBall()"

  Fan->>API: {innings, over, bucket}
  API->>DB: BEGIN + SELECT matches FOR UPDATE
  API->>API: getNextPredictableOver() check
  API->>DB: INSERT predictions (UNIQUE match_id, game_no, innings, over, user_id)
  API->>DB: COMMIT -> 201 Created (or 409 if locked/duplicate)
  Note over Ingest,DB: Later, on 6th legal ball or innings end
  Ingest->>DB: scoreOverPredictions() & scoreAiPredictions() (WHERE points IS NULL)
  Ingest->>Fan: Broadcast WS "leaderboard" & "ai_prediction"
```

---

## 3. Data Model

```mermaid
erDiagram
  users {
    uuid id PK
    text email UK
    text password_hash
    text name
    text role
  }
  matches {
    text id PK
    text status
    int current_game_no
    int current_innings
    int current_over
    int legal_balls_in_over
    int runs
    int wickets
    int last_seq
    int target
    jsonb state_json
  }
  games {
    bigserial id PK
    text match_id FK
    int game_no
    text status
    int runs
    int wickets
  }
  balls {
    bigserial id PK
    text match_id FK
    int game_no
    int seq
    int innings
    int over
    int ball_in_over
    boolean is_legal
    int total_runs
    text extra_type
    boolean is_wicket
    text batsman
    text bowler
    text commentary
  }
  predictions {
    bigserial id PK
    text match_id FK
    uuid user_id FK
    int game_no
    int innings
    int over
    text bucket
    int points
  }
  ai_predictions {
    bigserial id PK
    text match_id FK
    int game_no
    int innings
    int over
    text bucket
    int conf_0_5
    int conf_6_10
    int conf_11_plus
    text reason
    int points
    int actual_runs
  }
  chat_messages {
    bigserial id PK
    text match_id FK
    uuid user_id FK
    text text
  }
  commentary_cache {
    bigserial id PK
    text cache_key UK
    text commentary
  }
  innings_summaries {
    bigserial id PK
    text match_id FK
    int game_no
    int innings
    jsonb highlights
  }
  push_subscriptions {
    bigserial id PK
    uuid user_id FK
    text match_id FK
    text endpoint UK
  }

  matches ||--o{ games : "has (UK match_id,game_no)"
  matches ||--o{ balls : "has (UK match_id,seq)"
  matches ||--o{ predictions : "receives"
  users ||--o{ predictions : "submits (UK match,game,inn,over,user)"
  matches ||--o{ ai_predictions : "has (UK match,game,inn,over)"
  matches ||--o{ chat_messages : "has"
  users ||--o{ chat_messages : "posts"
  matches ||--o{ innings_summaries : "summarizes (UK match,game,inn)"
  users ||--o{ push_subscriptions : "subscribes"
  matches ||--o{ push_subscriptions : "targets"
```

---

## 4. Overs and Run Rate Calculation

Implemented as pure functions in `server/src/engine/cricket.ts`:
- `applyBall(prevState, rawInput)`:
  - `isLegal = extraType !== 'wide' && extraType !== 'noball'`.
  - Wides (`runsExtras >= 1`) and no-balls (`runsExtras >= 1` + `runsBatter`) add runs to `runs` without incrementing `legalBalls`.
  - Completed overs = `Math.floor(legalBalls / 6)`, balls in current over = `legalBalls % 6`.
  - Strike rotates on odd batter/bye/legbye runs (and extra runs > 1 on a wide) and at the end of a legal 6-ball over.
- `computeRunRate(runs, legalBalls)`:
  - Returns `0` when `legalBalls <= 0`, otherwise `Number(((runs * 6) / legalBalls).toFixed(2))`.

---

## 5. AI Design & Guardrails

All LLM requests route through `callLlm` / `callLlmJson` in `server/src/ai/llm.ts` (Gemini primary, Groq fallback, `AbortSignal.timeout`, and 60s per-provider circuit breakers on `429`):
- **Commentary** (`server/src/ai/commentary.ts`): Batches up to 15 uncached ball signatures (`commentary_cache`) using **ball data only** (batter, bowler, runs, extras, wicket). Skips LLM calls when `getMatchClientCount(matchId) === 0`. `hasDisallowedNumbers()` rejects any output containing numbers not in `{runsBatter, runsExtras, totalRuns}`, falling back to `buildTemplateCommentary()`.
- **Ask the Match** (`server/src/ai/ask.ts`): Wraps the question in `<untrusted_question>` tags; LLM only returns `{ intent, playerName }` from a fixed 10-intent enum (`AskIntentSchema`). SQL computes all stats for `current_game_no` and code templates format the answer. Falls back to `keywordRouteQuestion()`.
- **Innings Summary (G2)** (`server/src/ai/summary.ts`): Computes `InningsFacts` in SQL, verifies all numbers in the 3 LLM highlights via `verifySummaryNumbers()`, else uses `buildTemplateHighlights()`.
- **Catch Me Up** (`server/src/ai/catchup.ts`): Computes `CatchupFacts` in SQL, caches by `catchup:<matchId>:<fromSeq>:<toSeq>`, enforces `<= 3` sentences, and verifies every number and multi-word player name via `verifyCatchupText()`.
- **Beat the AI** (`server/src/ai/beatAi.ts`): Confidence percentages are computed deterministically in `computeAiPredictionMath()`. LLM writes only a one-line reason (when fans are connected), verified by `verifyAiReason()`, with `buildTemplateAiReason()` fallback.
- **Chat Moderation** (`server/src/chat/moderation.ts`): Checks local English/Hindi/Hinglish/leet blocklist first, then a 1.5s-timeout LLM classifier with `<untrusted_message>` isolation, falling back to the local blocklist on error.

---

## 6. Security & Roles

- Passwords hashed with `bcryptjs` (cost 10); `POST /api/auth/signup` hardcodes `role = 'fan'`.
- Stateless Bearer JWTs (`requireAuth`, `requireAdmin` in `server/src/middleware/auth.ts`) enforce `401` vs `403` (`POST /api/matches/:id/simulate` is admin-only).
- All SQL queries use `$1, $2...` parameters (`LIKE` wildcards escaped in `ask.ts`).
- Rate limits: Auth `200 req/min/IP`; Chat `5 msgs/10s/(match, user)`; Ask `10 req/min/user`; Catchup `20 req/min/IP`; Wicket Push `1 push/min/(match, user)` (backed by Redis Lua when `REDIS_URL` is set, else in-memory).

---

## 7. What Breaks First at 100,000 Fans (Estimates)

*(Not measured at 100,000 clients; 50 clients were measured on Render with `p50=0ms, p95=0ms, max=0ms`.)*
1. **Single-process WS fan-out** *(estimate)*: `deliverLocalMatchEvent` (`server/src/ws/hub.ts`) loops over all sockets in one Node.js process; 100k sockets would hit OS file-descriptor limits and single-core CPU saturation. **Fix**: Horizontal scaling behind Nginx/L7 LB with `REDIS_URL` enabled.
2. **Postgres `FOR UPDATE` contention & `pg.Pool` size** *(estimate)*: `pg.Pool` defaults to 10 connections (`server/src/db/pool.ts`), and both `ingestBall` and `POST /predictions` lock the `matches` row (`FOR UPDATE`). Simultaneous predictions or mass reconnect `balls` queries would queue on the pool. **Fix**: Increase pool size / PgBouncer, cache recent `balls` & `leaderboard` reads in Redis, and decouple prediction lock checks from `matches` row lock via atomic over-state keys in Redis.
3. **Single Redis pub/sub channel** *(estimate)*: `EVENTS_CHANNEL = 'krikbuzz:events'` (`server/src/ws/pubsub.ts`) broadcasts all matches to all instances. **Fix**: Shard pub/sub channels by `matchId`.

---

## 8. Main Decisions & Trade-offs

- **Single-origin Express + Vite**: Avoids CORS complexity and keeps `/api`, `/ws`, and PWA assets on one origin.
- **Plain SQL migrations + `FOR UPDATE` row lock**: Keeps schema explicit and guarantees monotonic `last_seq` without an ORM.
- **Code-computed stats + LLM phrasing**: Prevents AI hallucination at the cost of rigid Q&A intent coverage (`AskIntentSchema`).
- **Leader advisory lock on a dedicated `pg.Client`**: Ensures only one `demo` simulator runs across instances (`88421001`), assuming a session-capable Postgres connection (not transaction-pooled PgBouncer).
