---
name: contract-check
description: Starts the Krikbuzz Live server, exercises every Required contract endpoint and the /ws WebSocket from docs/PROBLEM.md, and reports any status, schema, or behavior mismatches.
---

# Contract Check Procedure

Use this procedure to verify that the running application matches the **Required contract** in `docs/PROBLEM.md` without drift.

## Prerequisites
- PostgreSQL is running and `DATABASE_URL` in `.env` is reachable with migrations applied.
- `web/` is built (`npm run build` in `web/` or root) and `server/` is compiled or runnable via `tsx`/`node`.

## Step 1: Start the Server
1. Start the server in the background on a known port (e.g. `PORT=4010` or `.env` `PORT`) and wait until `GET /api/health` responds (timeout 10s).
2. Record the server PID/task so you can terminate it at the end regardless of pass/fail.

## Step 2: Verify HTTP Endpoints
Run checks against `http://127.0.0.1:<PORT>` using a test script or HTTP client and validate every response shape:

1. **Health**
   - `GET /api/health`
   - Expect: `200`, JSON `{ "status": "ok" }`.

2. **Auth (Signup & Login)**
   - `POST /api/auth/signup` with unique `{ "email", "password", "name" }`
   - Expect: `200` or `201`, JSON `{ "token": "<non-empty string>", "user": { "id", "email", "name", "role": "fan" } }`.
   - `POST /api/auth/login` with `{ "email", "password" }`
   - Expect: `200`, JSON `{ "token": "<non-empty string>", "user": { ... } }`.
   - Verify Bearer auth works (`Authorization: Bearer <token>`).

3. **Matches & Balls**
   - `GET /api/matches`
   - Expect: `200`, includes match with `id: "demo"`.
   - `GET /api/matches/demo/balls?since=0`
   - Expect: `200`, JSON `{ "balls": [ ... ] }` where every item has integer `seq > 0` in strictly ascending order.
   - Re-query with `since=<last_seq>` and verify only balls with `seq > last_seq` are returned.

4. **Admin Simulation (`POST /api/matches/:id/simulate`)**
   - Call without token → expect `401`.
   - Call with `fan` token → expect `403`.
   - Call with `admin` token (seeded or configured admin account) → expect `200`/`201`/`202` and verify a new ball is persisted with `seq = prev_seq + 1`.

5. **Predictions & Leaderboard**
   - `POST /api/matches/demo/predictions` with `fan` Bearer token and `{ "innings": <current>, "over": <future_over>, "bucket": "6-10" }` (valid buckets: `"0-5"`, `"6-10"`, `"11+"`)
   - Expect: `200` or `201`.
   - Re-submit for the same `(innings, over)` with the same user → expect `409` or `400` (no double predictions).
   - `GET /api/matches/demo/leaderboard`
   - Expect: `200` with leaderboard entries.

6. **Fan Chat & Moderation**
   - `POST /api/matches/demo/chat` with `fan` Bearer token and `{ "text": "Great shot!" }`
   - Expect: `200` or `201`.
   - Send abusive/profane text → expect `422`.
   - Send >5 messages within 10 seconds → expect `429` on the 6th message.

7. **Ask the Match**
   - `POST /api/matches/demo/ask` with `{ "question": "Who is the top scorer?" }`
   - Expect: `200`, JSON `{ "answer": "<non-empty string>" }`.

## Step 3: Verify WebSocket (`/ws`)
1. Connect to `ws://127.0.0.1:<PORT>/ws?matchId=demo&since=<known_seq>` (where `<known_seq>` is at least 1 ball behind the latest `seq`).
2. Verify:
   - Missed balls (`seq > known_seq`) arrive first in strictly ascending `seq` order.
   - Each ball message is valid JSON with `"type": "ball"` and integer `"seq"`.
   - Trigger or wait for a live ball (`<= 3s` or via `/simulate`) and verify it arrives with `seq > last_received_seq` within 1 second.

## Step 4: Cleanup & Report
1. Stop the server process started in Step 1.
2. Output a concise pass/fail table listing every endpoint + `/ws`, expected vs. actual status and payload fields, and exact details of any mismatch.
