# Krikbuzz Live

Real-time cricket match centre with live ball-by-ball updates, WebSocket replay-to-live streaming, predictions, fan chat, and AI commentary.

## Stack
- **Backend**: Node.js, Express 5, `ws`, PostgreSQL (plain SQL migrations)
- **Frontend**: React 19 + Vite (built and served by Express on a single origin)
- **Shared**: TypeScript (`strict: true`) + Zod schemas in `shared/`
- **Tests**: Vitest, Supertest, and `tests/load.ts` (50-client WS load & reconnect test)

## Project Layout
- `shared/` — Shared TypeScript types and Zod schemas
- `server/` — Express API, `/ws` WebSocket hub, pure cricket engine, T20 simulator, SQL migrations
- `web/` — React + Vite frontend
- `tests/` — Unit, integration, and WebSocket load tests
- `docs/` — Specification ([PROBLEM.md](docs/PROBLEM.md)), architecture ([PLAN.md](docs/PLAN.md)), and deployment ([DEPLOY.md](docs/DEPLOY.md))

## Quickstart

1. Copy `.env.example` to `.env` and fill in your PostgreSQL `DATABASE_URL` and secrets:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run database migrations and seed the admin user + `demo` match:
   ```bash
   npm run migrate
   npm run seed
   ```
4. Build and start (or run in dev mode):
   ```bash
   npm run build
   npm start
   ```
5. Run tests:
   ```bash
   npm test
   ```

## Deployment
See [docs/DEPLOY.md](docs/DEPLOY.md) for Render (`render.yaml`) and Docker (`Dockerfile`) instructions.
