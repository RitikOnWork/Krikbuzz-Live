import type { Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import type { BallRecord, ExtraType, WsEvent } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { publishMatchEvent, registerLocalEventHandler } from './pubsub.js';

const MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const SINCE_RE = /^\d+$/;
const MAX_BUFFERED_BYTES = 512 * 1024;
const HEARTBEAT_INTERVAL_MS = 30_000;

interface BufferedEvent {
  seq?: number;
  payload: string;
}

interface ClientState {
  ws: WebSocket;
  matchId: string;
  mode: 'buffering' | 'live';
  lastSentSeq: number;
  buffer: BufferedEvent[];
  isAlive: boolean;
}

const matchClients = new Map<string, Set<ClientState>>();
const deliveryQueues = new Map<string, Promise<void>>();

function serializeDelivery(matchId: string, fn: () => Promise<void>): Promise<void> {
  const prev = deliveryQueues.get(matchId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  deliveryQueues.set(matchId, next.catch(() => undefined));
  return next;
}

function addClient(client: ClientState): void {
  let set = matchClients.get(client.matchId);
  if (!set) {
    set = new Set();
    matchClients.set(client.matchId, set);
  }
  set.add(client);
}

function removeClient(client: ClientState): void {
  const set = matchClients.get(client.matchId);
  if (!set) return;
  set.delete(client);
  if (set.size === 0) {
    matchClients.delete(client.matchId);
  }
}

function sendWithBackpressure(client: ClientState, payload: string): boolean {
  if (client.ws.readyState !== WebSocket.OPEN) {
    removeClient(client);
    return false;
  }
  if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
    removeClient(client);
    client.ws.close(4008, 'Slow consumer: reconnect with since');
    return false;
  }
  client.ws.send(payload);
  return true;
}

export function getMatchClientCount(matchId: string): number {
  return matchClients.get(matchId)?.size ?? 0;
}

export function serializeBallEvent(matchId: string, ball: BallRecord, serverTs = Date.now()): string {
  const event: WsEvent = {
    type: 'ball',
    seq: ball.seq,
    matchId,
    serverTs,
    ball,
  };
  return JSON.stringify(event);
}

interface BallQueryRow {
  id: string | number;
  match_id: string;
  game_no: number;
  seq: number;
  innings: number;
  over: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_batter: number;
  runs_extras: number;
  total_runs: number;
  extra_type: ExtraType | null;
  is_wicket: boolean;
  wicket_type: string | null;
  batsman: string;
  bowler: string;
  commentary: string | null;
  created_at: Date;
}

function mapBallRow(row: BallQueryRow): BallRecord {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    gameNo: row.game_no,
    seq: row.seq,
    innings: row.innings,
    over: row.over,
    ballInOver: row.ball_in_over,
    isLegal: row.is_legal,
    runsBatter: row.runs_batter,
    runsExtras: row.runs_extras,
    totalRuns: row.total_runs,
    extraType: row.extra_type,
    isWicket: row.is_wicket,
    wicketType: row.wicket_type,
    batsman: row.batsman,
    bowler: row.bowler,
    commentary: row.commentary,
    createdAt: row.created_at.toISOString(),
  };
}

async function fetchMissingBalls(
  matchId: string,
  afterSeq: number,
  beforeSeq: number,
): Promise<Array<{ seq: number; payload: string }>> {
  const res = await pool.query<BallQueryRow>(
    `SELECT id, match_id, game_no, seq, innings, over, ball_in_over, is_legal,
            runs_batter, runs_extras, total_runs, extra_type, is_wicket,
            wicket_type, batsman, bowler, commentary, created_at
     FROM balls
     WHERE match_id = $1 AND seq > $2 AND seq < $3
     ORDER BY seq ASC`,
    [matchId, afterSeq, beforeSeq],
  );
  return res.rows.map((row) => {
    const ball = mapBallRow(row);
    return { seq: ball.seq, payload: serializeBallEvent(matchId, ball) };
  });
}

export async function deliverLocalMatchEvent(matchId: string, event: WsEvent): Promise<void> {
  await serializeDelivery(matchId, async () => {
    const set = matchClients.get(matchId);
    if (!set || set.size === 0) return;

    // Serialize once per broadcast.
    const payload = JSON.stringify(event);
    const seq = event.type === 'ball' ? event.seq : undefined;

    // If any live client has a seq gap (lastSentSeq > 0 && seq > lastSentSeq + 1), fill from DB first.
    let gapPayloads: Array<{ seq: number; payload: string }> | null = null;
    if (seq !== undefined) {
      let minLastSeq = Infinity;
      for (const client of set) {
        if (
          client.mode === 'live' &&
          client.lastSentSeq > 0 &&
          seq > client.lastSentSeq + 1 &&
          client.lastSentSeq < minLastSeq
        ) {
          minLastSeq = client.lastSentSeq;
        }
      }
      if (minLastSeq < Infinity) {
        gapPayloads = await fetchMissingBalls(matchId, minLastSeq, seq);
      }
    }

    for (const client of Array.from(set)) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        continue;
      }

      if (client.mode === 'buffering') {
        if (gapPayloads) {
          for (const g of gapPayloads) {
            client.buffer.push({ seq: g.seq, payload: g.payload });
          }
        }
        client.buffer.push({ seq, payload });
        continue;
      }

      if (gapPayloads && seq !== undefined && client.lastSentSeq > 0 && seq > client.lastSentSeq + 1) {
        for (const g of gapPayloads) {
          if (g.seq > client.lastSentSeq) {
            if (!sendWithBackpressure(client, g.payload)) break;
            client.lastSentSeq = g.seq;
          }
        }
      }

      if (seq !== undefined && seq <= client.lastSentSeq) {
        continue;
      }

      if (sendWithBackpressure(client, payload) && seq !== undefined) {
        client.lastSentSeq = seq;
      }
    }
  });
}

// Register local fan-out handler immediately so single-instance and pub/sub both work.
registerLocalEventHandler(deliverLocalMatchEvent);

export function broadcastMatchEvent(matchId: string, event: WsEvent): void {
  void publishMatchEvent(matchId, event);
}

export function validateWsParams(rawUrl: string): { matchId: string; since: number } | null {
  let url: URL;
  try {
    url = new URL(rawUrl, 'http://localhost');
  } catch {
    return null;
  }

  if (url.pathname !== '/ws') {
    return null;
  }

  const matchId = url.searchParams.get('matchId');
  if (!matchId || !MATCH_ID_RE.test(matchId)) {
    return null;
  }

  const rawSince = url.searchParams.get('since') ?? '0';
  if (!SINCE_RE.test(rawSince)) {
    return null;
  }
  const since = Number(rawSince);
  if (!Number.isSafeInteger(since) || since < 0) {
    return null;
  }

  return { matchId, since };
}

function rejectUpgrade(socket: Duplex, statusCode: number, message: string): void {
  socket.write(`HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export interface WsHubHandle {
  wss: WebSocketServer;
  close: () => Promise<void>;
}

export function attachWsHub(
  server: HttpServer,
  options?: { heartbeatMs?: number },
): WsHubHandle {
  const wss = new WebSocketServer({ noServer: true });
  const heartbeatMs = options?.heartbeatMs ?? HEARTBEAT_INTERVAL_MS;

  const heartbeatTimer = setInterval(() => {
    for (const set of matchClients.values()) {
      for (const client of Array.from(set)) {
        if (!client.isAlive) {
          removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
    }
  }, heartbeatMs);

  server.on('upgrade', (req, socket, head) => {
    const rawUrl = req.url ?? '';
    let pathname = '';
    try {
      pathname = new URL(rawUrl, 'http://localhost').pathname;
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    if (pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const params = validateWsParams(rawUrl);
    if (!params) {
      rejectUpgrade(socket, 400, 'Invalid matchId or since');
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      void handleConnection(ws, params.matchId, params.since);
    });
  });

  async function handleConnection(ws: WebSocket, matchId: string, since: number): Promise<void> {
    const client: ClientState = {
      ws,
      matchId,
      mode: 'buffering',
      lastSentSeq: since,
      buffer: [],
      isAlive: true,
    };

    ws.on('pong', () => {
      client.isAlive = true;
    });
    ws.on('close', () => {
      removeClient(client);
    });
    ws.on('error', () => {
      removeClient(client);
    });

    addClient(client);

    try {
      const matchCheck = await pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
      if (!matchCheck.rowCount) {
        removeClient(client);
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(4004, 'Match not found');
        }
        return;
      }

      const res = await pool.query<BallQueryRow>(
        `SELECT id, match_id, game_no, seq, innings, over, ball_in_over, is_legal,
                runs_batter, runs_extras, total_runs, extra_type, is_wicket,
                wicket_type, batsman, bowler, commentary, created_at
         FROM balls
         WHERE match_id = $1 AND seq > $2
         ORDER BY seq ASC`,
        [matchId, since],
      );

      if (ws.readyState !== WebSocket.OPEN) {
        removeClient(client);
        return;
      }

      for (const row of res.rows) {
        const ball = mapBallRow(row);
        const payload = serializeBallEvent(matchId, ball);
        if (!sendWithBackpressure(client, payload)) {
          return;
        }
        client.lastSentSeq = ball.seq;
      }

      for (const buffered of client.buffer) {
        if (buffered.seq !== undefined && buffered.seq <= client.lastSentSeq) {
          continue;
        }
        if (!sendWithBackpressure(client, buffered.payload)) {
          return;
        }
        if (buffered.seq !== undefined) {
          client.lastSentSeq = buffered.seq;
        }
      }
      client.buffer = [];

      client.mode = 'live';
    } catch (err) {
      console.error('WS connection setup failed:', err);
      removeClient(client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Internal server error');
      }
    }
  }

  return {
    wss,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeatTimer);
        for (const set of matchClients.values()) {
          for (const client of Array.from(set)) {
            client.ws.terminate();
          }
        }
        matchClients.clear();
        wss.close(() => resolve());
      }),
  };
}
