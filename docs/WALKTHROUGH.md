# Krikbuzz Live — Technical Walkthrough

This document explains how key subsystems work, pointing directly to the actual files and functions in the codebase.

---

## 1. How Reconnect Works (Zero-Gap, Zero-Duplicate Replay)

### Client (`web/src/hooks/useMatchSocket.ts`)
- `useMatchSocket(matchId)` maintains `lastSeqRef` (highest `seq` processed) and `seenSeqsRef` (`Set<number>`).
- When `window` emits `offline` (or `navigator.onLine` is `false`), the hook sets `status` to `'Offline'` and closes the socket without spinning retry timers.
- On socket close while online, `ws.onclose` sets `status` to `'Reconnecting'` and schedules a reconnect using exponential backoff with jitter:
  `baseDelay = Math.min(15_000, 500 * 2 ** attempt)` multiplied by `0.7 + Math.random() * 0.6`.
- Every connection opens `/ws?matchId=<id>&since=${lastSeqRef.current}`.
- Incoming `"type": "ball"` messages are deduplicated via `seenSeqsRef.current.has(msg.seq)` before updating `lastSeqRef` and sorting into state.
- The last received scorecard and recent balls are persisted to `localStorage` (`saveCachedScorecard` / `loadCachedScorecard`) so the UI remains readable offline with a `lastUpdatedAt` timestamp.

### Server (`server/src/ws/hub.ts` & `server/src/ws/pubsub.ts`)
- `validateWsParams` validates `matchId` (`/^[a-zA-Z0-9_-]{1,64}$/`) and non-negative integer `since`.
- `handleConnection` executes a 5-step handoff:
  1. Registers the socket in `matchClients` with `mode: 'buffering'` and `lastSentSeq: since` **before** querying Postgres.
  2. Queries `balls` with `match_id = $1 AND seq > $2 ORDER BY seq ASC`.
  3. Sends each historical ball via `sendWithBackpressure` and advances `client.lastSentSeq`.
  4. Flushes `client.buffer` synchronously, skipping any buffered event with `seq <= client.lastSentSeq`.
  5. Sets `client.mode = 'live'`.
- **Gap-filling across instances**: `deliverLocalMatchEvent` serializes per-match delivery via `serializeDelivery`. If any live client has `client.lastSentSeq > 0 && seq > client.lastSentSeq + 1`, `fetchMissingBalls(matchId, minLastSeq, seq)` loads the missing deliveries from Postgres and sends them in order before sending the new ball.
- **Heartbeat & Backpressure**: A 30s `ping`/`pong` interval terminates dead sockets, and `sendWithBackpressure` closes slow consumers whose `ws.bufferedAmount > 512 * 1024` with code `4008` so they can resume via `since`.

---

## 2. How Stat Invention (Hallucination) Is Prevented

All LLM calls pass through `callLlm` / `callLlmJson` in `server/src/ai/llm.ts` (Gemini primary, Groq fallback, per-provider `429` circuit breakers, and `AbortSignal.timeout`).

1. **Ball Commentary (`server/src/ai/commentary.ts`)**:
   - `processBatch` sends **only** single-ball fields (`batsman`, `bowler`, `runsBatter`, `runsExtras`, `extraType`, `isWicket`, `wicketType`) — never match score, overs, or history.
   - `hasDisallowedNumbers(text, ball)` extracts all integers (`/\d+/g`) from the LLM output and rejects any line containing a number not in `{ball.runsBatter, ball.runsExtras, ball.totalRuns}`. Rejected, timed-out, or failed items fall back to `buildTemplateCommentary(ball)`.
2. **Ask the Match (`server/src/ai/ask.ts`)**:
   - `classifyQuestion` wraps the user's question in `<untrusted_question>...</untrusted_question>` and asks the LLM **only** for `{ intent, playerName }` where `intent` is constrained by `AskIntentSchema` (`score`, `top_scorer`, `best_bowler`, `player_stats`, `last_over`, `run_rate`, `required_rate`, `boundaries`, `partnership`, `unknown`). If the LLM fails, `keywordRouteQuestion` routes deterministically.
   - `answerMatchQuestion` never lets the LLM generate numbers or prose answers: it runs parameterized SQL queries against `balls` and `matches` for `match.current_game_no` and formats the response using code templates. `unknown` intent, missing players, or unavailable data (e.g. `required_rate` in innings 1) return an explicit refusal.
3. **Innings Summary (`server/src/ai/summary.ts`)**:
   - `generateInningsSummary` computes `InningsFacts` from SQL, builds a set of allowed numbers with `extractAllowedNumbers(facts)`, and validates every number in the LLM's 3 highlights via `verifySummaryNumbers`. Any mismatch falls back to `buildTemplateHighlights(facts)`.

---

## 3. What Breaks First at 100,000 Fans

1. **Single-Process WebSocket Fan-Out (`deliverLocalMatchEvent` in `server/src/ws/hub.ts`)**:
   - Holding 100,000 open TCP/WebSocket connections on a single Node.js process hits OS file-descriptor limits and event-loop CPU saturation when iterating `matchClients` and calling `ws.send()` 100,000 times every 2.5 seconds.
   - Scaling out requires multiple app instances behind a load balancer with `REDIS_URL` enabled (`server/src/ws/pubsub.ts`).
2. **PostgreSQL `FOR UPDATE` Row Lock & Default Pool Size (`ingestBall` in `server/src/engine/ingest.ts`, `POST /api/matches/:id/predictions` in `server/src/routes/matches.ts`, `pool` in `server/src/db/pool.ts`)**:
   - `pg.Pool` uses the default `max: 10` connections, and both `ingestBall()` and `POST /api/matches/:id/predictions` acquire `SELECT ... FROM matches WHERE id = $1 FOR UPDATE`. If thousands of fans submit predictions simultaneously right before an over starts, they serialize on the `matches` row lock and exhaust the 10-connection pool.
   - `getLeaderboard` (`GROUP BY` over `predictions`) and `handleConnection` (`SELECT ... FROM balls WHERE match_id = $1 AND seq > $2`) on mass reconnects would also create heavy read load without caching or read replicas.
3. **Single Redis Pub/Sub Channel (`EVENTS_CHANNEL = 'krikbuzz:events'` in `server/src/ws/pubsub.ts`)**:
   - All matches publish to one Redis channel, so every app instance receives and JSON-parses every event even for matches with zero local subscribers. At high match/fan counts, sharding channels per `matchId` is needed.
