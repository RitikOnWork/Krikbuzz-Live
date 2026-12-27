import { memo, useState, type FormEvent } from 'react';
import { askMatchQuestion } from '../api';

interface AskPanelProps {
  matchId: string;
  token: string | null;
  onRequireAuth: (reason: string, afterAuth: (newToken: string) => void) => void;
}

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as Record<string, unknown>;
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as new () => SpeechRecognitionLike) : null;
}

const SUGGESTIONS = ['Top scorer?', 'Best bowler?', 'Last over?'];

export const AskPanel = memo(function AskPanel({
  matchId,
  token,
  onRequireAuth,
}: AskPanelProps) {
  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<{ id: number; q: string; a: string }>>([]);
  const [listening, setListening] = useState(false);
  const speechCtor = getSpeechRecognitionCtor();

  const submitQuestionWithToken = async (questionText: string, authToken: string) => {
    setError(null);
    const trimmed = questionText.trim();
    if (!trimmed) {
      setError('Please enter a question.');
      return;
    }
    setSubmitting(true);
    try {
      const answer = await askMatchQuestion(matchId, authToken, trimmed);
      setHistory((prev) => [...prev, { id: Date.now(), q: trimmed, a: answer }]);
      setInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to get an answer.');
    } finally {
      setSubmitting(false);
    }
  };

  const submitQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed) {
      setError('Please enter a question.');
      return;
    }
    if (!token) {
      onRequireAuth('Log in to ask the match', (newToken) => {
        void submitQuestionWithToken(trimmed, newToken);
      });
      return;
    }
    await submitQuestionWithToken(trimmed, token);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await submitQuestion(input);
  };

  const handleVoiceAsk = () => {
    if (!speechCtor || listening) return;
    setError(null);
    const recognition = new speechCtor();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim() ?? '';
      if (transcript) {
        setInput(transcript);
        void submitQuestion(transcript);
      }
    };
    recognition.onerror = (event) => {
      setError(`Voice input error: ${event.error}`);
      setListening(false);
    };
    recognition.onend = () => {
      setListening(false);
    };

    setListening(true);
    recognition.start();
  };

  return (
    <section className="card stack" aria-label="Ask the match">
      <div className="section-header" style={{ marginBottom: 0 }}>
        <h2 className="section-title">Ask the Match</h2>
        <span className="ai-badge">AI</span>
      </div>
      <p className="ask-note">Answers come from match data only</p>

      <div className="quick-chips" aria-label="Suggested questions">
        {SUGGESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            className="btn btn-chip"
            onClick={() => {
              setInput(q);
              void submitQuestion(q);
            }}
          >
            {q}
          </button>
        ))}
      </div>

      {history.length > 0 && (
        <div className="ask-thread" aria-label="Ask conversation">
          {history.map((item) => (
            <div key={item.id} className="stack" style={{ gap: '0.35rem' }}>
              <div className="ask-bubble-user">{item.q}</div>
              <div className="ask-bubble-ai">{item.a}</div>
            </div>
          ))}
        </div>
      )}

      <form className="stack" onSubmit={handleSubmit}>
        <div className="form-field">
          <label htmlFor="ask-input" className="form-label">
            Ask a question
          </label>
          <input
            id="ask-input"
            type="text"
            className="input"
            maxLength={300}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="e.g. Who is the top scorer?"
          />
        </div>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Asking…' : 'Ask'}
          </button>
          {speechCtor && (
            <button
              type="button"
              className="btn"
              onClick={handleVoiceAsk}
              disabled={listening || submitting}
              aria-pressed={listening}
            >
              {listening ? 'Listening…' : 'Voice Ask'}
            </button>
          )}
        </div>
      </form>
    </section>
  );
});
