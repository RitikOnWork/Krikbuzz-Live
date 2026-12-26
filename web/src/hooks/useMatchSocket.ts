import { useEffect, useRef, useState } from 'react';
import type {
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
  leaderboard: LeaderboardEntry[];
  chatMessages: ChatMessage[];
  setInitialData: (data: {
    match?: MatchSummary | null;
    leaderboard?: LeaderboardEntry[];
    chatMessages?: ChatMessage[];
  }) => void;
}

export function useMatchSocket(matchId: string): UseMatchSocketResult {
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'Offline' : 'Reconnecting',
  );
  const [balls, setBalls] = useState<BallRecord[]>([]);
  const [latestBall, setLatestBall] = useState<BallRecord | null>(null);
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const retryAttemptRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let unmounted = false;
    lastSeqRef.current = 0;
    seenSeqsRef.current.clear();
    setBalls([]);
    setLatestBall(null);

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
          }
          setLatestBall(msg.ball);
          setBalls((prev) => {
            const next = [...prev, msg.ball];
            next.sort((a, b) => b.seq - a.seq);
            return next.slice(0, 120);
          });
        } else if (msg.type === 'commentary') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.text } : b)),
          );
        } else if (msg.type === 'score') {
          setMatch(msg.match);
        } else if (msg.type === 'leaderboard') {
          setLeaderboard(msg.entries);
        } else if (msg.type === 'chat') {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-100);
          });
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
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
    leaderboard?: LeaderboardEntry[];
    chatMessages?: ChatMessage[];
  }) => {
    if (data.match !== undefined) setMatch(data.match);
    if (data.leaderboard !== undefined) setLeaderboard(data.leaderboard);
    if (data.chatMessages !== undefined) setChatMessages(data.chatMessages);
  };

  return {
    status,
    balls,
    latestBall,
    match,
    leaderboard,
    chatMessages,
    setInitialData,
  };
}
