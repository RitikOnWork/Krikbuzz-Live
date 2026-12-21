# 🏏 Krikbuzz Live
### Real-Time Cricket Match Centre Powered by AI

**Krikbuzz Live** is an AI-powered, real-time cricket match centre designed to bring fans closer to the game. It delivers live ball-by-ball updates, intelligent commentary, match predictions, fan leaderboards, interactive chat, and AI-powered match insights — all in one platform.

> Every ball matters. Every second counts. Experience cricket in real time.

---

## 🚀 Overview

Cricket fans expect instant score updates, uninterrupted match experiences, and meaningful insights while watching a match.

Krikbuzz Live aims to solve this by combining real-time communication, scalable backend architecture, persistent data storage, and AI capabilities into a single interactive experience.

The platform includes:

- ⚡ **Live Scoreboard:** Real-time runs, wickets, overs, and run rate.
- 🏏 **Ball-by-Ball Commentary:** Instant delivery updates with AI-generated commentary.
- 🔮 **Match Predictions:** Predict the runs scored in the upcoming over.
- 🏆 **Live Leaderboard:** Compete with other fans based on prediction accuracy.
- 💬 **Fan Chat:** Real-time match discussions with AI-powered moderation.
- 🤖 **Ask the Match:** Ask questions about match statistics and get data-grounded answers.
- 🔄 **Seamless Reconnection:** Recover missed deliveries after network interruptions.

---

## ✨ Key Features

### 1. Real-Time Match Centre
- Live scoreboard updates.
- Ball-by-ball match feed.
- Automatic score calculation.
- Legal-ball-based over calculation.
- Live run rate.
- WebSocket-based real-time communication.

### 2. AI-Powered Commentary
- Generates a short commentary line for every delivery.
- Uses ball data as the source of truth.
- Runs asynchronously without delaying live score updates.

### 3. Smart Match Predictions
- Predict runs scored in the next over.
- Three prediction buckets:
  - 0–5 runs
  - 6–10 runs
  - 11+ runs
- Predictions lock when the over begins.
- One prediction per fan per over.
- Automatic scoring:
  - 10 points for the correct bucket.
  - 3 points for an adjacent bucket.
- Live leaderboard.

### 4. Interactive Fan Chat
- Match-specific chat rooms.
- Real-time message delivery.
- Rate limiting: 5 messages per 10 seconds.
- AI-powered content moderation.
- Inappropriate messages are rejected.

### 5. Ask the Match 🤖
Ask questions such as:
- Who is the top scorer?
- How many wickets have fallen?
- What is the current run rate?
- Which bowler has taken the most wickets?

Answers are generated using stored match data to avoid fabricated statistics.

### 6. Authentication & Authorization
- User registration and login.
- Secure password hashing.
- Bearer-token authentication.
- Fan and admin roles.
- Server-side role enforcement.

---

## 🏗️ System Architecture

```mermaid
flowchart TD
    A[Mobile / Web Client] --> B[API Gateway]
    A <-->|WebSocket| C[WebSocket Hub]

    B --> D[Authentication]
    B --> E[Match API]
    B --> F[Prediction API]
    B --> G[Chat API]
    B --> H[Ask the Match API]

    I[Ball Simulator] --> J[Match Engine]
    J --> K[(Database)]
    J --> C

    C --> A

    J --> L[AI Commentary]
    G --> M[AI Moderation]
    H --> N[LLM + Match Statistics]

    K --> E
    K --> F
    K --> G
    K --> N
```

---

## 🛠️ Tech Stack

The following technologies represent the intended implementation stack. Update this section to match the actual tools used in the final implementation.

| Layer | Technology |
|---|---|
| Frontend | React / Next.js |
| Styling | Tailwind CSS |
| Backend | Node.js / Express or FastAPI |
| Database | PostgreSQL |
| Real-time Communication | WebSockets / Socket.IO |
| Caching & Pub/Sub | Redis |
| AI Integration | Gemini / Groq / OpenRouter |
| Authentication | JWT |
| Deployment | Vercel / Render |

---

## 📡 API Documentation

Base URL:

```text
http://localhost:5000
```

### Health Check

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/health` | Check server status |

Response:

```json
{
  "status": "ok"
}
```

### Authentication

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/signup` | Register a user |
| POST | `/api/auth/login` | Login a user |

Signup request:

```json
{
  "name": "Ritik",
  "email": "fan@example.com",
  "password": "your_password"
}
```

### Matches

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/matches` | Get available matches |
| GET | `/api/matches/:id/balls?since=:seq` | Get balls after a sequence number |
| POST | `/api/matches/:id/simulate` | Start simulation (admin only) |

### WebSocket

Connection:

```text
ws://localhost:5000/ws?matchId=demo&since=0
```

Every delivery is broadcast as a JSON event:

```json
{
  "type": "ball",
  "seq": 1
}
```

### Predictions

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/matches/:id/predictions` | Submit prediction |
| GET | `/api/matches/:id/leaderboard` | Get leaderboard |

Example:

```json
{
  "innings": 1,
  "over": 5,
  "bucket": "6-10"
}
```

### Fan Chat & AI

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/matches/:id/chat` | Send chat message |
| POST | `/api/matches/:id/ask` | Ask a match-related question |

Ask the Match request:

```json
{
  "question": "Who is the top scorer?"
}
```

Response:

```json
{
  "answer": "Based on the current match statistics..."
}
```

---

## ⚡ Live Match Simulator

Krikbuzz Live includes a built-in ball simulator to power an always-live demonstration match.

- Match ID: `demo`
- Generates at least one delivery every 3 seconds.
- Runs continuously.
- Assigns an increasing sequence number to every delivery.
- Persists every delivery.
- Broadcasts updates to connected clients.
- Supports missed-ball recovery through sequence-based replay.

---

## 🔄 Reconnection & Reliability

Krikbuzz Live uses sequence-based event recovery to ensure fans never miss a delivery.

1. Client connects with its last received sequence number.
2. Server identifies missing deliveries.
3. Missing deliveries are replayed in order.
4. Live events are delivered after replay.
5. Client updates its last processed sequence number.

This approach helps maintain a consistent match experience even during temporary network interruptions.

---

## 📂 Project Structure

```text
krikbuzz-live/
│
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   ├── pages/
│   │   ├── hooks/
│   │   ├── services/
│   │   └── styles/
│   └── package.json
│
├── backend/
│   ├── src/
│   │   ├── routes/
│   │   ├── controllers/
│   │   ├── middleware/
│   │   ├── services/
│   │   ├── websocket/
│   │   ├── simulator/
│   │   ├── ai/
│   │   └── models/
│   └── package.json
│
├── database/
├── tests/
├── docs/
├── .env.example
└── README.md
```

*The structure is illustrative and can be adjusted to the actual implementation.*

---

## ⚙️ Getting Started

### Prerequisites

- Node.js 20+
- PostgreSQL
- Redis (optional for multi-instance scaling)
- AI provider API key

### 1. Clone the Repository

```bash
git clone https://github.com/RitikOnWork/krikbuzz-live.git

cd krikbuzz-live
```

### 2. Install Dependencies

```bash
cd backend
npm install

cd ../frontend
npm install
```

### 3. Configure Environment Variables

Create `.env` files using the provided `.env.example`.

```env
PORT=5000
DATABASE_URL=your_database_url
JWT_SECRET=your_secure_secret
REDIS_URL=your_redis_url
AI_API_KEY=your_ai_api_key
```

Never commit real credentials or API keys.

### 4. Start the Backend

```bash
cd backend
npm run dev
```

### 5. Start the Frontend

```bash
cd frontend
npm run dev
```

### 6. Open the Application

```text
http://localhost:3000
```

*Adjust commands and ports according to the actual project configuration.*

---

## 🧪 Testing

The project should include tests covering:

- Authentication and authorization.
- Ball sequence generation.
- Scoreboard calculations.
- WebSocket broadcasting.
- Reconnection and missed-ball replay.
- Prediction locking and scoring.
- Chat rate limiting.
- AI moderation.
- Grounded AI responses.

---

## 🌟 Future Enhancements

- 📲 Progressive Web App (PWA).
- 🔔 Push notifications for wickets.
- 🎙️ Voice-enabled Ask the Match.
- 📊 Advanced match analytics.
- 🤝 Multi-instance WebSocket scaling with Redis Pub/Sub.
- 🧠 AI-generated innings summaries with three key highlights.
- 🏟️ Support for multiple simultaneous matches.

---

## 🎯 Project Goals

Krikbuzz Live focuses on demonstrating practical engineering concepts:

- Real-time distributed systems.
- WebSocket architecture.
- Event sequencing and replay.
- Database design and persistence.
- Authentication and authorization.
- AI integration and grounded generation.
- Scalable backend engineering.
- Responsive frontend development.

---

## 🤝 Contributing

Contributions, suggestions, and bug reports are welcome.

1. Fork the repository.
2. Create a feature branch.
3. Commit your changes.
4. Open a Pull Request.

---

## 👨‍💻 Author

**Ritik Raj**

- GitHub: [@RitikOnWork](https://github.com/RitikOnWork)
- LinkedIn: [@ritikonwork](https://www.linkedin.com/in/ritikonwork/)

---

<p align="center">
  <b>🏏 Krikbuzz Live — Cricket Never Stops. Neither Do We.</b>
</p>
