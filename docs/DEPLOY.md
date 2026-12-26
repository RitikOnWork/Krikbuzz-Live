# Deployment Guide

Krikbuzz Live runs as a single-origin Node.js + Express + WebSocket (`/ws`) server serving the built React/Vite frontend (`web/dist`). On startup, `server/src/index.ts` automatically runs SQL migrations (`server/db/migrations/`), seeds the admin user and `demo` match, and starts the `demo` ball simulator.

---

## Option 1: Deploy to Render (via `render.yaml`)

1. Push this repository to GitHub/GitLab.
2. In the Render dashboard, choose **New → Blueprint** and select your repository (`render.yaml` is detected automatically).
3. When prompted for `sync: false` environment variables:
   - `ADMIN_PASSWORD`: set a strong password for the seeded admin account (`admin@krikbuzz.live`).
   - `GEMINI_API_KEY`: set your Gemini API key (optional if using fallback).
4. Click **Apply**. Render provisions the `krikbuzz-db` PostgreSQL database, injects `DATABASE_URL`, builds the `Dockerfile`, runs migrations on boot, and verifies `/api/health`.
5. Run the 50-client load test against your live URL:
   ```bash
   npx tsx tests/load.ts https://<your-service>.onrender.com
   ```

---

## Option 2: Run with Docker Locally / Any Container Host

1. Build the image:
   ```bash
   docker build -t krikbuzz-live .
   ```
2. Run the container with your PostgreSQL `DATABASE_URL` and secrets:
   ```bash
   docker run -p 4000:4000 \
     -e PORT=4000 \
     -e DATABASE_URL="postgres://user:pass@host:5432/krikbuzz_live" \
     -e JWT_SECRET="replace-with-strong-secret" \
     -e ADMIN_EMAIL="admin@krikbuzz.live" \
     -e ADMIN_PASSWORD="StrongAdminPassword123!" \
     krikbuzz-live
   ```
3. Verify health and run the load test:
   ```bash
   curl http://localhost:4000/api/health
   npx tsx tests/load.ts http://localhost:4000
   ```
