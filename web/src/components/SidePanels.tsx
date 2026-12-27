import { memo, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  BallRecord,
  ChatMessage,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
} from '@krikbuzz/shared';
import { ApiError, postChatMessage, submitPrediction } from '../api';

const BUCKET_ORDER: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];

function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function scoreLocalBucket(predicted: PredictionBucket, actualRuns: number): 10 | 3 | 0 {
  const actual = runsToBucket(actualRuns);
  const diff = Math.abs(BUCKET_ORDER.indexOf(predicted) - BUCKET_ORDER.indexOf(actual));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

interface StoredPrediction {
  gameNo: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
}

export interface SettledFanPrediction {
  gameNo: number;
  innings: number;
  over: number;
  points: number;
}

interface PredictPanelProps {
  matchId: string;
  token: string | null;
  userId: string | null;
  match: MatchSummary | null;
  balls: BallRecord[];
  leaderboard: LeaderboardEntry[];
  targetInnings: number;
  targetOver: number;
  onRequireAuth: (reason: string, afterAuth: (newToken: string) => void) => void;
  onPredsChange?: (info: {
    predictedCurrent: boolean;
    totalPoints: number;
    lastSettled: SettledFanPrediction | null;
    settledList: SettledFanPrediction[];
  }) => void;
}

export const PredictPanel = memo(function PredictPanel({
  matchId,
  token,
  userId,
  match,
  balls,
  leaderboard,
  targetInnings,
  targetOver,
  onRequireAuth,
  onPredsChange,
}: PredictPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [myPreds, setMyPreds] = useState<StoredPrediction[]>([]);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [rankAnim, setRankAnim] = useState(false);
  const prevRankRef = useRef<number | null>(null);

  const ballsUntilLock = useMemo(() => {
    if (!match) return 6;
    if (match.status === 'innings_break') return 1;
    if (targetInnings === match.currentInnings && targetOver === match.currentOver) {
      return 1;
    }
    return Math.max(1, 6 - match.legalBallsInOver);
  }, [match?.status, match?.currentInnings, match?.currentOver, match?.legalBallsInOver, targetInnings, targetOver]);

  const scoredHistory = useMemo(() => {
    return myPreds.map((p) => {
      const overBalls = balls.filter(
        (b) => b.gameNo === p.gameNo && b.innings === p.innings && b.over === p.over,
      );
      const legalCount = overBalls.filter((b) => b.isLegal).length;
      const movedPast =
        match !== null &&
        (match.currentGameNo > p.gameNo ||
          (match.currentGameNo === p.gameNo && match.currentInnings > p.innings) ||
          (match.currentGameNo === p.gameNo &&
            match.currentInnings === p.innings &&
            match.currentOver > p.over));

      if (overBalls.length > 0 && (legalCount >= 6 || movedPast)) {
        const totalRuns = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
        const pts = scoreLocalBucket(p.bucket, totalRuns);
        return { ...p, settled: true as const, points: pts, actualRuns: totalRuns };
      }
      return { ...p, settled: false as const, points: 0, actualRuns: null };
    });
  }, [myPreds, balls, match?.currentGameNo, match?.currentInnings, match?.currentOver]);

  const latestSettled = useMemo(() => {
    for (let i = scoredHistory.length - 1; i >= 0; i -= 1) {
      if (scoredHistory[i].settled) return scoredHistory[i];
    }
    return null;
  }, [scoredHistory]);

  const streak = useMemo(() => {
    let s = 0;
    for (let i = scoredHistory.length - 1; i >= 0; i -= 1) {
      const item = scoredHistory[i];
      if (!item.settled) continue;
      if (item.points > 0) s += 1;
      else break;
    }
    return s;
  }, [scoredHistory]);

  const myLbEntry = userId ? leaderboard.find((e) => e.userId === userId) ?? null : null;
  const myRank = myLbEntry?.rank ?? null;
  const myPoints =
    myLbEntry?.points ??
    scoredHistory.filter((s) => s.settled).reduce((sum, s) => sum + s.points, 0);

  useEffect(() => {
    if (!onPredsChange) return;
    const targetGame = match?.currentGameNo ?? 1;
    const predictedCurrent = myPreds.some(
      (p) => p.gameNo === targetGame && p.innings === targetInnings && p.over === targetOver,
    );
    const settledList: SettledFanPrediction[] = scoredHistory
      .filter((s) => s.settled)
      .map((s) => ({
        gameNo: s.gameNo,
        innings: s.innings,
        over: s.over,
        points: s.points,
      }));
    onPredsChange({
      predictedCurrent,
      totalPoints: myPoints,
      lastSettled: settledList[settledList.length - 1] ?? null,
      settledList,
    });
  }, [myPreds, scoredHistory, myPoints, targetInnings, targetOver, match?.currentGameNo, onPredsChange]);

  useEffect(() => {
    if (myRank !== null && prevRankRef.current !== null && myRank < prevRankRef.current) {
      setRankAnim(true);
      const t = window.setTimeout(() => setRankAnim(false), 1200);
      prevRankRef.current = myRank;
      return () => window.clearTimeout(t);
    }
    prevRankRef.current = myRank;
  }, [myRank]);

  const submitWithToken = async (authToken: string) => {
    setMessage(null);
    setSubmitting(true);
    try {
      await submitPrediction(matchId, authToken, {
        innings: targetInnings,
        over: targetOver,
        bucket: selectedBucket,
      });
      setMyPreds((prev) => [
        ...prev,
        {
          gameNo: match?.currentGameNo ?? 1,
          innings: targetInnings,
          over: targetOver,
          bucket: selectedBucket,
        },
      ]);
      setMessage({
        type: 'success',
        text: `Locked "${selectedBucket}" for Inn ${targetInnings}, Ov ${targetOver}!`,
      });
    } catch (err) {
      setMessage({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Could not submit prediction.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!token) {
      onRequireAuth('Log in to lock your over prediction', (newToken) => {
        void submitWithToken(newToken);
      });
      return;
    }
    await submitWithToken(token);
  };

  const handleShare = async () => {
    setShareNote(null);
    const rankText = myRank ? `Rank #${myRank}` : 'Unranked';
    const text = `Krikbuzz Live: ${myPoints} pts, ${streak} streak, ${rankText}!`;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({ title: 'Krikbuzz Live Score', text });
        setShareNote('Shared!');
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        setShareNote('Copied!');
      }
    } catch {
      // User cancelled share or clipboard blocked
    }
  };

  const revealText = latestSettled
    ? latestSettled.points === 10
      ? '+10, spot on!'
      : latestSettled.points === 3
        ? '+3, close!'
        : 'Missed'
    : null;

  return (
    <section className="card stack sticky-predict-card" aria-label="Predict next over">
      <div className="section-header" style={{ marginBottom: 0 }}>
        <h2 className="section-title">Predict Next Over</h2>
        <span className="countdown-pill">
          Locks in {ballsUntilLock} ball{ballsUntilLock === 1 ? '' : 's'}
        </span>
      </div>

      <p className="ball-meta">
        Inn {targetInnings}, Over {targetOver} • 10 pts exact, 3 pts adjacent
      </p>

      <div className="my-stats-row">
        <span className="stat-chip">
          Points: <strong>{myPoints}</strong>
        </span>
        <span className="stat-chip">
          Streak: <strong>{streak}</strong>
        </span>
        <span className={`stat-chip ${rankAnim ? 'rank-improved' : ''}`}>
          Rank: <strong>{myRank ? `#${myRank}` : '—'}</strong>
        </span>
        <button type="button" className="btn btn-chip" onClick={handleShare}>
          {shareNote ?? 'Share'}
        </button>
      </div>

      {revealText && latestSettled && (
        <div
          className={`alert ${latestSettled.points > 0 ? 'alert-success' : 'alert-error'}`}
          role="status"
        >
          Over {latestSettled.over} ({latestSettled.actualRuns} runs): <strong>{revealText}</strong>
        </div>
      )}

      <form className="stack" onSubmit={handleSubmit}>
        <div className="bucket-grid" role="group" aria-label="Runs bucket">
          {(['0-5', '6-10', '11+'] as PredictionBucket[]).map((bucket) => (
            <button
              key={bucket}
              type="button"
              className="bucket-btn"
              aria-pressed={selectedBucket === bucket}
              onClick={() => setSelectedBucket(bucket)}
            >
              {bucket}
            </button>
          ))}
        </div>

        {message && (
          <div
            className={`alert ${message.type === 'error' ? 'alert-error' : 'alert-success'}`}
            role="alert"
          >
            {message.text}
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {submitting ? 'Submitting…' : 'Lock Prediction'}
        </button>
      </form>
    </section>
  );
});

interface LeaderboardPanelProps {
  leaderboard: LeaderboardEntry[];
  loading: boolean;
}

export const LeaderboardPanel = memo(function LeaderboardPanel({
  leaderboard,
  loading,
}: LeaderboardPanelProps) {
  return (
    <section className="card stack" aria-label="Prediction leaderboard">
      <h2 className="section-title">Leaderboard</h2>
      {loading ? (
        <p className="ball-meta">Loading leaderboard…</p>
      ) : leaderboard.length === 0 ? (
        <p className="ball-meta">No scored predictions yet.</p>
      ) : (
        <table className="lb-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Fan</th>
              <th>Pts</th>
              <th>Exact</th>
            </tr>
          </thead>
          <tbody>
            {leaderboard.slice(0, 10).map((entry) => (
              <tr key={entry.userId}>
                <td>#{entry.rank}</td>
                <td>{entry.name}</td>
                <td>{entry.points}</td>
                <td>{entry.correctCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
});

interface ChatPanelProps {
  matchId: string;
  token: string | null;
  messages: ChatMessage[];
  loading: boolean;
  onRequireAuth: (reason: string, afterAuth: (newToken: string) => void) => void;
}

const QUICK_EMOJIS = ['🔥', '🏏', '👏', '😮', '🎉'];

export const ChatPanel = memo(function ChatPanel({
  matchId,
  token,
  messages,
  loading,
  onRequireAuth,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendWithToken = async (trimmed: string, authToken: string) => {
    setError(null);
    setSubmitting(true);
    try {
      await postChatMessage(matchId, authToken, trimmed);
      setInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSubmitting(false);
    }
  };

  const sendText = async (textToSend: string) => {
    setError(null);
    const trimmed = textToSend.trim();
    if (!trimmed) {
      setError('Message cannot be empty.');
      return;
    }
    if (!token) {
      onRequireAuth('Log in to join fan chat', (newToken) => {
        void sendWithToken(trimmed, newToken);
      });
      return;
    }
    await sendWithToken(trimmed, token);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await sendText(input);
  };

  return (
    <section className="card stack" aria-label="Fan chat">
      <h2 className="section-title">Fan Chat</h2>
      <div className="chat-list" aria-label="Chat messages">
        {loading ? (
          <p className="ball-meta">Loading chat…</p>
        ) : messages.length === 0 ? (
          <p className="ball-meta">No messages yet. Say hello!</p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="chat-item">
              <div className="chat-author">{m.userName}</div>
              <p className="chat-text">{m.text}</p>
            </div>
          ))
        )}
      </div>

      <div className="quick-chips" aria-label="Quick emoji reactions">
        {QUICK_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className="btn btn-chip"
            disabled={submitting}
            onClick={() => void sendText(emoji)}
            aria-label={`Send ${emoji} reaction`}
          >
            {emoji}
          </button>
        ))}
      </div>

      <form className="stack" onSubmit={handleSubmit}>
        <div className="form-field">
          <label htmlFor="chat-input" className="form-label">
            Message ({input.length}/300)
          </label>
          <input
            id="chat-input"
            type="text"
            className="input"
            maxLength={300}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Cheer for your team…"
          />
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <button type="submit" className="btn btn-primary" disabled={submitting}>
          {submitting ? 'Sending…' : 'Send'}
        </button>
      </form>
    </section>
  );
});
