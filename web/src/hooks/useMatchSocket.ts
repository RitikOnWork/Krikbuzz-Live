import { useEffect, useRef, useState } from 'react';
import type {
  AiPredictionState,
  BallRecord,
  ChatMessage,
  LeaderboardEntry,
  MatchSummary,
  WsEvent,
} from '@krikbuzz/shared';

export type ConnectionStatus = 'Live' | 'Reconnecting' | 'Offline';

export interface UseMatchSocketResult {
  status: ConnectionStatus;
  balls: BallRecord[];
  latestBall: BallRecord | null;
  match: MatchSummary | null;
  lastUpdatedAt: string | null;
  catchupSince: number | null;
  clearCatchup: () => void;
  leaderboard: LeaderboardEntry[];
  chatMessages: ChatMessage[];
  aiPrediction: AiPredictionState | null;
  setInitialData: (data: {
    match?: MatchSummary | null;
    balls?: BallRecord[];
    leaderboard?: LeaderboardEntry[];
    chatMessages?: ChatMessage[];
    aiPrediction?: AiPredictionState | null;
  }) => void;
}

function loadStoredLastSeq(matchId: string): number {
  try {
    const raw = localStorage.getItem(`krikbuzz_last_seq_${matchId}`);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function saveStoredLastSeq(matchId: string, seq: number): void {
  try {
    localStorage.setItem(`krikbuzz_last_seq_${matchId}`, String(seq));
  } catch {
    // Ignore storage quota errors
  }
}

interface CachedScorecard {
  match: MatchSummary | null;
  balls: BallRecord[];
  updatedAt: string;
}

function loadCachedScorecard(matchId: string): CachedScorecard | null {
  try {
    const raw = localStorage.getItem(`krikbuzz_last_scorecard_${matchId}`);
    if (!raw) return null;
    return JSON.parse(raw) as CachedScorecard;
  } catch {
    return null;
  }
}

function saveCachedScorecard(matchId: string, match: MatchSummary | null, balls: BallRecord[]): string {
  const updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(
      `krikbuzz_last_scorecard_${matchId}`,
      JSON.stringify({ match, balls: balls.slice(0, 20), updatedAt }),
    );
  } catch {
    // Ignore storage quota errors
  }
  return updatedAt;
}

export function useMatchSocket(matchId: string): UseMatchSocketResult {
  const initialCache = loadCachedScorecard(matchId);
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'Offline' : 'Reconnecting',
  );
  const [balls, setBalls] = useState<BallRecord[]>(() => initialCache?.balls ?? []);
  const [latestBall, setLatestBall] = useState<BallRecord | null>(
    () => initialCache?.balls[0] ?? null,
  );
  const [match, setMatch] = useState<MatchSummary | null>(() => initialCache?.match ?? null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(
    () => initialCache?.updatedAt ?? null,
  );
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [aiPrediction, setAiPrediction] = useState<AiPredictionState | null>(null);
  const [catchupSince, setCatchupSince] = useState<number | null>(null);

  const initialStoredSeqRef = useRef<number>(loadStoredLastSeq(matchId));
  const lastSeqRef = useRef(0);
  const seqBeforeDisconnectRef = useRef<number | null>(null);
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const matchRef = useRef<MatchSummary | null>(initialCache?.match ?? null);
  const ballsRef = useRef<BallRecord[]>(initialCache?.balls ?? []);
  const retryAttemptRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let unmounted = false;
    lastSeqRef.current = 0;
    seenSeqsRef.current.clear();

    const clearRetry = () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };

    const connect = () => {
      if (unmounted) return;
      clearRetry();

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setStatus('Offline');
        return;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(
        matchId,
      )}&since=${lastSeqRef.current}`;

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (unmounted) {
          ws.close();
          return;
        }
        retryAttemptRef.current = 0;
        setStatus('Live');
      };

      ws.onmessage = (evt) => {
        if (unmounted) return;
        let msg: WsEvent;
        try {
          msg = JSON.parse(String(evt.data)) as WsEvent;
        } catch {
          return;
        }

        if (msg.type === 'ball') {
          if (seenSeqsRef.current.has(msg.seq)) {
            return;
          }
          seenSeqsRef.current.add(msg.seq);
          if (msg.seq > lastSeqRef.current) {
            lastSeqRef.current = msg.seq;
            saveStoredLastSeq(matchId, msg.seq);
          }
          if (
            seqBeforeDisconnectRef.current !== null &&
            msg.seq - seqBeforeDisconnectRef.current >= 6
          ) {
            setCatchupSince(seqBeforeDisconnectRef.current);
            seqBeforeDisconnectRef.current = null;
          }
          setLatestBall(msg.ball);
          setBalls((prev) => {
            const next = [...prev, msg.ball];
            next.sort((a, b) => b.seq - a.seq);
            const sliced = next.slice(0, 120);
            ballsRef.current = sliced;
            setLastUpdatedAt(saveCachedScorecard(matchId, matchRef.current, sliced));
            return sliced;
          });
        } else if (msg.type === 'commentary') {
          setBalls((prev) => {
            const updated = prev.map((b) =>
              b.seq === msg.seq ? { ...b, commentary: msg.text } : b,
            );
            ballsRef.current = updated;
            return updated;
          });
        } else if (msg.type === 'score') {
          matchRef.current = msg.match;
          setMatch(msg.match);
          setLastUpdatedAt(saveCachedScorecard(matchId, msg.match, ballsRef.current));
        } else if (msg.type === 'leaderboard') {
          setLeaderboard(msg.entries);
        } else if (msg.type === 'ai_prediction') {
          setAiPrediction(msg.state);
        } else if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-100);
          });
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        if (lastSeqRef.current > 0 && seqBeforeDisconnectRef.current === null) {
          seqBeforeDisconnectRef.current = lastSeqRef.current;
        }
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          setStatus('Offline');
          return;
        }
        setStatus('Reconnecting');
        const attempt = retryAttemptRef.current;
        retryAttemptRef.current = attempt + 1;
        const baseDelay = Math.min(15_000, 500 * 2 ** attempt);
        const jitter = 0.7 + Math.random() * 0.6;
        const delay = Math.round(baseDelay * jitter);
        retryTimerRef.current = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    const handleOffline = () => {
      clearRetry();
      if (lastSeqRef.current > 0 && seqBeforeDisconnectRef.current === null) {
        seqBeforeDisconnectRef.current = lastSeqRef.current;
      }
      setStatus('Offline');
      wsRef.current?.close();
    };

    const handleOnline = () => {
      retryAttemptRef.current = 0;
      setStatus('Reconnecting');
      connect();
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    connect();

    return () => {
      unmounted = true;
      clearRetry();
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      wsRef.current?.close();
    };
  }, [matchId]);

  const setInitialData = (data: {
    match?: MatchSummary | null;
    balls?: BallRecord[];
    leaderboard?: LeaderboardEntry[];
    chatMessages?: ChatMessage[];
    aiPrediction?: AiPredictionState | null;
  }) => {
    if (data.balls !== undefined && data.balls.length > 0) {
      const sorted = [...data.balls].sort((a, b) => b.seq - a.seq);
      for (const b of sorted) {
        seenSeqsRef.current.add(b.seq);
        if (b.seq > lastSeqRef.current) {
          lastSeqRef.current = b.seq;
          saveStoredLastSeq(matchId, b.seq);
        }
      }
      if (
        initialStoredSeqRef.current > 0 &&
        lastSeqRef.current - initialStoredSeqRef.current >= 6
      ) {
        setCatchupSince(initialStoredSeqRef.current);
        initialStoredSeqRef.current = 0;
      }
      const sliced = sorted.slice(0, 120);
      ballsRef.current = sliced;
      setBalls(sliced);
      setLatestBall(sliced[0] ?? null);
    }
    if (data.match !== undefined) {
      matchRef.current = data.match;
      setMatch(data.match);
      setLastUpdatedAt(saveCachedScorecard(matchId, data.match, ballsRef.current));
      if (
        data.match &&
        initialStoredSeqRef.current > 0 &&
        data.match.lastSeq - initialStoredSeqRef.current >= 6
      ) {
        setCatchupSince(initialStoredSeqRef.current);
        initialStoredSeqRef.current = 0;
      }
    }
    if (data.leaderboard !== undefined) setLeaderboard(data.leaderboard);
    if (data.chatMessages !== undefined) setChatMessages(data.chatMessages);
    if (data.aiPrediction !== undefined) setAiPrediction(data.aiPrediction);
  };

  return {
    status,
    balls,
    latestBall,
    match,
    lastUpdatedAt,
    catchupSince,
    clearCatchup: () => setCatchupSince(null),
    leaderboard,
    chatMessages,
    aiPrediction,
    setInitialData,
  };
}
