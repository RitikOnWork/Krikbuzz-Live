import { memo, useState, type FormEvent } from 'react';
import type { ChatMessage, LeaderboardEntry, PredictionBucket } from '@krikbuzz/shared';
import { ApiError, postChatMessage, submitPrediction } from '../api';

interface PredictPanelProps {
  matchId: string;
  token: string | null;
  targetInnings: number;
  targetOver: number;
}

export const PredictPanel = memo(function PredictPanel({
  matchId,
  token,
  targetInnings,
  targetOver,
}: PredictPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!token) {
      setMessage({ type: 'error', text: 'Please log in to submit a prediction (401).' });
      return;
    }
    setSubmitting(true);
    try {
      await submitPrediction(matchId, token, {
        innings: targetInnings,
        over: targetOver,
        bucket: selectedBucket,
      });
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

  return (
    <section className="card stack" aria-label="Predict next over">
      <h2 className="section-title">Predict Next Over</h2>
      <p className="ball-meta">
        Inn {targetInnings}, Over {targetOver} • 10 pts exact, 3 pts adjacent
      </p>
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
}

export const ChatPanel = memo(function ChatPanel({
  matchId,
  token,
  messages,
  loading,
}: ChatPanelProps) {
  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!token) {
      setError('Please log in to join fan chat (401).');
      return;
    }
    const trimmed = input.trim();
    if (!trimmed) {
      setError('Message cannot be empty.');
      return;
    }
    setSubmitting(true);
    try {
      await postChatMessage(matchId, token, trimmed);
      setInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setSubmitting(false);
    }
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
