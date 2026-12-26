# AGENTS.md

Rules for all agents and contributors working on **Krikbuzz Live**:

1. **TypeScript & Layout**
   - TypeScript `strict: true` everywhere.
   - Top-level folders: `server/`, `web/`, `shared/` (shared TypeScript types and Zod schemas), `tests/`, `docs/`.

2. **Stack & Single Origin**
   - Backend: Node.js, Express, `ws`, PostgreSQL with plain SQL migrations (`server/db/migrations/`).
   - Frontend: React + Vite (`web/`).
   - The Express server serves the built `web/` app so API, WebSocket (`/ws`), and UI share one origin.

3. **Fixed Contract**
   - The **Required contract** in [docs/PROBLEM.md](docs/PROBLEM.md) is fixed. Never rename paths, query parameters, or JSON fields.

4. **Monotonic `seq`**
   - `seq` is a per-match integer that strictly increases (`seq > prev_seq`), including across `demo` match loops. Never reset `seq`.

5. **Cricket Scoring**
   - Overs count **legal balls only**. Wides and no-balls add runs, not legal balls.

6. **Non-Blocking AI**
   - No LLM call may block or delay the ball feed or WebSocket broadcast. Generate commentary asynchronously after persisting and broadcasting the ball.

7. **Test Integrity**
   - Never change a test expectation without first showing the user the exact calculation.

8. **Secrets & Git Discipline**
   - Store all secrets only in `.env` (never commit `.env` or hardcode credentials).
   - Commit after each working step with a clear, descriptive message.
