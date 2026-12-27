import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { BallRecord, PredictionBucket, PublicUser } from '@krikbuzz/shared';
import {
  ApiError,
  askMatchQuestion,
  fetchBalls,
  fetchCatchup,
  fetchChatHistory,
  fetchLeaderboard,
  fetchMatches,
  fetchVapidPublicKey,
  loadStoredAuth,
  loginUser,
  postChatMessage,
  saveStoredAuth,
  signupUser,
  submitPrediction,
  subscribeWicketPush,
  unsubscribeWicketPush,
} from './api';
import { useMatchSocket } from './hooks/useMatchSocket';

type TabId = 'live' | 'predict' | 'leaderboard' | 'chat' | 'ask';
const TABS: Array<{ id: TabId; label: string }> = [
  { id: 'live', label: 'Live' },
  { id: 'predict', label: 'Predict' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
];

const MATCH_ID = 'demo';

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as Record<string, unknown>;
  const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as new () => SpeechRecognitionLike) : null;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function getBallClass(ball: BallRecord, prefix: 'ball-badge' | 'mini-ball'): string {
  if (ball.isWicket) return `${prefix}-wicket`;
  if (ball.runsBatter === 6) return `${prefix}-six`;
  if (ball.runsBatter === 4) return `${prefix}-four`;
  return '';
}

function formatBallBadge(ball: BallRecord): string {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return `${ball.runsExtras}wd`;
  if (ball.extraType === 'noball') return `${ball.totalRuns}nb`;
  if (ball.extraType === 'bye') return `${ball.runsExtras}b`;
  if (ball.extraType === 'legbye') return `${ball.runsExtras}lb`;
  return String(ball.runsBatter);
}

function formatAnnouncement(ball: BallRecord | null): string {
  if (!ball) return '';
  if (ball.isWicket) {
    return `Over ${ball.over}.${ball.ballInOver}: WICKET! ${ball.batsman} out off ${ball.bowler}.`;
  }
  return `Over ${ball.over}.${ball.ballInOver}: ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}, ${ball.batsman} off ${ball.bowler}.`;
}

export function App() {
  const {
    status,
    balls,
    latestBall,
    match,
    lastUpdatedAt,
    catchupSince,
    clearCatchup,
    leaderboard,
    chatMessages,
    setInitialData,
  } = useMatchSocket(MATCH_ID);

  const [catchupSummary, setCatchupSummary] = useState<{
    summary: string;
    missedBalls: number;
  } | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>('live');
  const [initialLoading, setInitialLoading] = useState(true);
  const [initialError, setInitialError] = useState<string | null>(null);

  const [auth, setAuth] = useState<{ token: string; user: PublicUser } | null>(() =>
    loadStoredAuth(),
  );
  const [authMode, setAuthMode] = useState<'login' | 'signup' | null>(null);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Predict state
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [predSubmitting, setPredSubmitting] = useState(false);
  const [predMessage, setPredMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [chatSubmitting, setChatSubmitting] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Ask state
  const [askInput, setAskInput] = useState('');
  const [askAnswer, setAskAnswer] = useState<string | null>(null);
  const [askSubmitting, setAskSubmitting] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const speechCtor = getSpeechRecognitionCtor();

  // Web Push state
  const [vapidKey, setVapidKey] = useState<string | null>(null);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    let cancelled = false;
    async function loadInitial() {
      setInitialLoading(true);
      setInitialError(null);
      try {
        const [matches, lb, chat, initialBalls] = await Promise.all([
          fetchMatches(),
          fetchLeaderboard(MATCH_ID),
          fetchChatHistory(MATCH_ID),
          fetchBalls(MATCH_ID, 0),
        ]);
        if (cancelled) return;
        const demoMatch = matches.find((m) => m.id === MATCH_ID) ?? matches[0] ?? null;
        setInitialData({
          match: demoMatch,
          balls: initialBalls,
          leaderboard: lb,
          chatMessages: chat,
        });
      } catch (err) {
        if (!cancelled) {
          setInitialError(err instanceof Error ? err.message : 'Failed to load match data.');
        }
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    }
    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (catchupSince === null) return;
    let cancelled = false;
    fetchCatchup(MATCH_ID, catchupSince)
      .then((res) => {
        if (!cancelled && res.missedBalls >= 6) {
          setCatchupSummary({ summary: res.summary, missedBalls: res.missedBalls });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [catchupSince]);

  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    fetchVapidPublicKey()
      .then(async (key) => {
        setVapidKey(key);
        if (!key) return;
        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        setPushSubscribed(Boolean(existing));
      })
      .catch(() => undefined);
  }, []);

  const handleToggleWicketPush = async () => {
    setPushFeedback(null);
    if (!auth) {
      setPushFeedback('Please log in to enable wicket alerts.');
      return;
    }
    if (!vapidKey || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      return;
    }
    setPushBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await unsubscribeWicketPush(auth.token, existing.endpoint);
        await existing.unsubscribe();
        setPushSubscribed(false);
        setPushFeedback('Wicket alerts disabled.');
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          setPushFeedback('Notification permission denied.');
          return;
        }
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey),
        });
        await subscribeWicketPush(MATCH_ID, auth.token, sub.toJSON());
        setPushSubscribed(true);
        setPushFeedback('Wicket alerts enabled (max 1/min).');
      }
    } catch (err) {
      setPushFeedback(err instanceof Error ? err.message : 'Push setup failed.');
    } finally {
      setPushBusy(false);
    }
  };

  useEffect(() => {
    if (!authMode) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setAuthMode(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authMode]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = index;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = TABS.length - 1;
    else return;

    e.preventDefault();
    setActiveTab(TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  const handleAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!authMode) return;
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res =
        authMode === 'signup'
          ? await signupUser(authEmail, authPassword, authName)
          : await loginUser(authEmail, authPassword);
      saveStoredAuth(res);
      setAuth(res);
      setAuthMode(null);
      setAuthEmail('');
      setAuthPassword('');
      setAuthName('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = () => {
    saveStoredAuth(null);
    setAuth(null);
  };

  // Compute upcoming over target for Predict tab
  const nextPredictTarget = (() => {
    if (!match) return { innings: 1, over: 1 };
    if (match.status === 'innings_break') return { innings: 2, over: 1 };
    const overStarted =
      match.legalBallsInOver > 0 ||
      balls.some(
        (b) =>
          b.gameNo === match.currentGameNo &&
          b.innings === match.currentInnings &&
          b.over === match.currentOver,
      );
    if (!overStarted) return { innings: match.currentInnings, over: match.currentOver };
    if (match.currentOver < 20) {
      return { innings: match.currentInnings, over: match.currentOver + 1 };
    }
    return { innings: 2, over: 1 };
  })();

  const handlePredictSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPredMessage(null);
    if (!auth) {
      setPredMessage({ type: 'error', text: 'Please log in to submit a prediction (401).' });
      return;
    }
    setPredSubmitting(true);
    try {
      await submitPrediction(MATCH_ID, auth.token, {
        innings: nextPredictTarget.innings,
        over: nextPredictTarget.over,
        bucket: selectedBucket,
      });
      setPredMessage({
        type: 'success',
        text: `Locked in "${selectedBucket}" for Innings ${nextPredictTarget.innings}, Over ${nextPredictTarget.over}!`,
      });
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Could not submit prediction.';
      setPredMessage({ type: 'error', text: msg });
    } finally {
      setPredSubmitting(false);
    }
  };

  const handleChatSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setChatError(null);
    if (!auth) {
      setChatError('Please log in to join fan chat (401).');
      return;
    }
    const trimmed = chatInput.trim();
    if (!trimmed) {
      setChatError('Message cannot be empty.');
      return;
    }
    setChatSubmitting(true);
    try {
      await postChatMessage(MATCH_ID, auth.token, trimmed);
      setChatInput('');
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      setChatSubmitting(false);
    }
  };

  const submitAskQuery = async (questionText: string) => {
    setAskError(null);
    if (!auth) {
      setAskError('Please log in to ask the match (401).');
      return;
    }
    const trimmed = questionText.trim();
    if (!trimmed) {
      setAskError('Please enter a question.');
      return;
    }
    setAskSubmitting(true);
    try {
      const answer = await askMatchQuestion(MATCH_ID, auth.token, trimmed);
      setAskAnswer(answer);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : 'Failed to get an answer.');
    } finally {
      setAskSubmitting(false);
    }
  };

  const handleAskSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await submitAskQuery(askInput);
  };

  const handleVoiceAsk = () => {
    if (!speechCtor || listening) return;
    setAskError(null);
    const recognition = new speechCtor();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim() ?? '';
      if (transcript) {
        setAskInput(transcript);
        void submitAskQuery(transcript);
      }
    };
    recognition.onerror = (event) => {
      setAskError(`Voice input error: ${event.error}`);
      setListening(false);
    };
    recognition.onend = () => {
      setListening(false);
    };

    setListening(true);
    recognition.start();
  };

  // Compute scoreboard display values
  const completedOvers = match
    ? match.legalBallsInOver === 0 &&
      (match.status === 'innings_break' || match.status === 'completed') &&
      latestBall?.over === 20
      ? 20
      : Math.max(0, match.currentOver - 1)
    : 0;
  const ballsInOver = match ? match.legalBallsInOver : 0;
  const totalLegalBalls = completedOvers * 6 + ballsInOver;
  const runRate =
    match && totalLegalBalls > 0 ? ((match.runs * 6) / totalLegalBalls).toFixed(2) : '0.00';

  const statusClass =
    status === 'Live'
      ? 'conn-live'
      : status === 'Reconnecting'
        ? 'conn-reconnecting'
        : 'conn-offline';

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="brand-wrap">
          <span className="brand-dot" aria-hidden="true" />
          <h1 className="brand">Krikbuzz Live</h1>
        </div>
        <div className="auth-controls">
          {auth ? (
            <>
              <span className="user-pill">{auth.user.name}</span>
              <button type="button" className="btn" onClick={handleLogout}>
                Log out
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setAuthError(null);
                  setAuthMode('login');
                }}
              >
                Log in
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setAuthError(null);
                  setAuthMode('signup');
                }}
              >
                Sign up
              </button>
            </>
          )}
        </div>
      </header>

      <section className="sticky-scoreboard" aria-label="Live scoreboard">
        <div className="score-header-row">
          <p className="match-title">
            {match ? `${match.teamA} vs ${match.teamB}` : 'Loading match…'}
            {match && (
              <span className="game-pill">
                G{match.currentGameNo} • Inn {match.currentInnings}
              </span>
            )}
          </p>
          <span className={`conn-badge ${statusClass}`} data-testid="connection-status">
            {status}
          </span>
        </div>

        <div className="score-main-row">
          <div className="score-big">
            {match ? `${match.runs}/${match.wickets}` : '—/—'}
          </div>
          <div className="score-meta">
            <span className="stat-chip">
              Overs <strong>{completedOvers}.{ballsInOver}</strong>
            </span>
            <span className="stat-chip">
              CRR <strong>{runRate}</strong>
            </span>
            {match?.target !== null && match?.target !== undefined && (
              <span className="stat-chip">
                Target <strong>{match.target}</strong>
              </span>
            )}
          </div>
        </div>
        {balls.length > 0 && (
          <div className="recent-balls-strip" aria-label="Recent deliveries">
            <span className="recent-label">Recent:</span>
            {balls.slice(0, 6).reverse().map((b) => (
              <span
                key={`recent-${b.seq}`}
                className={`mini-ball ${getBallClass(b, 'mini-ball')}`}
                title={`Ov ${b.over}.${b.ballInOver}: ${b.batsman}`}
              >
                {formatBallBadge(b)}
              </span>
            ))}
          </div>
        )}
        {vapidKey && (
          <div style={{ marginTop: '0.45rem', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={handleToggleWicketPush}
              disabled={pushBusy}
              aria-pressed={pushSubscribed}
            >
              {pushBusy
                ? 'Updating…'
                : pushSubscribed
                  ? 'Wicket Alerts: On'
                  : 'Enable Wicket Alerts'}
            </button>
            {pushFeedback && <span className="ball-meta">{pushFeedback}</span>}
          </div>
        )}
        {match?.result && <p className="score-result">{match.result}</p>}
        {status === 'Offline' && lastUpdatedAt && (
          <p className="ball-meta" data-testid="offline-last-updated">
            Offline cached scorecard — Last updated:{' '}
            {new Date(lastUpdatedAt).toLocaleTimeString()}
          </p>
        )}

        {/* Screen-reader live region ONLY for latest ball and wickets */}
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {formatAnnouncement(latestBall)}
        </div>
      </section>

      <nav className="tablist" role="tablist" aria-label="Match sections">
        {TABS.map((tab, idx) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`tab-${tab.id}`}
              role="tab"
              type="button"
              className="tab-btn"
              aria-selected={selected}
              aria-controls={`panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              {tab.label}
            </button>
          );
        })}
      </nav>

      <main>
        {catchupSummary && (
          <section
            className="panel"
            style={{ paddingBottom: 0 }}
            role="region"
            aria-label="Catch me up summary"
          >
            <div className="card stack" style={{ borderColor: '#38bdf8' }}>
              <div className="score-header-row" style={{ marginBottom: 0 }}>
                <h2 className="panel-heading" style={{ margin: 0 }}>
                  Catch Me Up ({catchupSummary.missedBalls} balls missed)
                </h2>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setCatchupSummary(null);
                    clearCatchup();
                  }}
                  aria-label="Dismiss catch me up summary"
                >
                  Dismiss
                </button>
              </div>
              <p className="ball-commentary" style={{ margin: 0 }}>
                {catchupSummary.summary}
              </p>
            </div>
          </section>
        )}
        {activeTab === 'live' && (
          <section
            id="panel-live"
            role="tabpanel"
            aria-labelledby="tab-live"
            className="panel stack"
          >
            <h2 className="panel-heading">Ball-by-Ball Commentary</h2>
            {initialLoading && balls.length === 0 ? (
              <div className="card alert-info">Loading live feed…</div>
            ) : initialError && balls.length === 0 ? (
              <div className="alert alert-error" role="alert">
                {initialError}
              </div>
            ) : balls.length === 0 ? (
              <div className="card alert-info">
                No deliveries bowled yet. Waiting for the next ball…
              </div>
            ) : (
              balls.map((b) => (
                <article key={b.seq} className="card ball-card">
                  <span className={`ball-badge ${getBallClass(b, 'ball-badge')}`}>
                    {formatBallBadge(b)}
                  </span>
                  <div>
                    <p className="ball-meta">
                      <strong>
                        Ov {b.over}.{b.ballInOver}
                      </strong>{' '}
                      • {b.bowler} to {b.batsman}
                    </p>
                    <p
                      className={`ball-commentary ${
                        b.commentary ? '' : 'ball-commentary-pending'
                      }`}
                    >
                      {b.commentary ?? 'Generating commentary…'}
                    </p>
                  </div>
                </article>
              ))
            )}
          </section>
        )}

        {activeTab === 'predict' && (
          <section
            id="panel-predict"
            role="tabpanel"
            aria-labelledby="tab-predict"
            className="panel stack"
          >
            <h2 className="panel-heading">Over Runs Prediction</h2>
            <form className="card stack" onSubmit={handlePredictSubmit}>
              <p className="ball-meta">
                Predicting for{' '}
                <strong>
                  Innings {nextPredictTarget.innings}, Over {nextPredictTarget.over}
                </strong>{' '}
                (10 pts exact, 3 pts adjacent).
              </p>

              <div className="bucket-grid" role="group" aria-label="Runs bucket">
                {(['0-5', '6-10', '11+'] as PredictionBucket[]).map((bucket) => (
                  <button
                    key={bucket}
                    type="button"
                    className="bucket-btn"
                    aria-pressed={selectedBucket === bucket}
                    onClick={() => setSelectedBucket(bucket)}
                  >
                    <span>{bucket}</span>
                    <span className="bucket-sub">runs</span>
                  </button>
                ))}
              </div>

              {predMessage && (
                <div
                  className={`alert ${
                    predMessage.type === 'error' ? 'alert-error' : 'alert-success'
                  }`}
                  role="alert"
                >
                  {predMessage.text}
                </div>
              )}

              <button type="submit" className="btn btn-primary" disabled={predSubmitting}>
                {predSubmitting ? 'Submitting…' : 'Lock Prediction'}
              </button>
            </form>
          </section>
        )}

        {activeTab === 'leaderboard' && (
          <section
            id="panel-leaderboard"
            role="tabpanel"
            aria-labelledby="tab-leaderboard"
            className="panel stack"
          >
            <h2 className="panel-heading">Prediction Leaderboard</h2>
            {initialLoading ? (
              <div className="card alert-info">Loading leaderboard…</div>
            ) : leaderboard.length === 0 ? (
              <div className="card alert-info">
                No scored predictions yet. Predict an over to join the leaderboard!
              </div>
            ) : (
              <div className="card table-wrap">
                <table className="lb-table">
                  <thead>
                    <tr>
                      <th>Rank</th>
                      <th>Fan</th>
                      <th>Points</th>
                      <th>Exact</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leaderboard.map((entry) => (
                      <tr key={entry.userId}>
                        <td>
                          <span className={`rank-badge ${entry.rank === 1 ? 'rank-1' : ''}`}>
                            #{entry.rank}
                          </span>
                        </td>
                        <td>{entry.name}</td>
                        <td>{entry.points}</td>
                        <td>{entry.correctCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {activeTab === 'chat' && (
          <section
            id="panel-chat"
            role="tabpanel"
            aria-labelledby="tab-chat"
            className="panel stack"
          >
            <h2 className="panel-heading">Fan Chat</h2>
            <div className="card chat-list" aria-label="Chat messages">
              {initialLoading ? (
                <p className="ball-meta">Loading chat…</p>
              ) : chatMessages.length === 0 ? (
                <p className="ball-meta">No messages yet. Say hello!</p>
              ) : (
                chatMessages.map((m) => (
                  <div key={m.id} className="chat-item">
                    <div className="chat-author">{m.userName}</div>
                    <p className="chat-text">{m.text}</p>
                  </div>
                ))
              )}
            </div>

            <form className="card stack" onSubmit={handleChatSubmit}>
              <div className="form-field">
                <div className="form-label-row">
                  <label htmlFor="chat-input" className="form-label">
                    Message
                  </label>
                  <span className="ball-meta">{chatInput.length}/300</span>
                </div>
                <input
                  id="chat-input"
                  type="text"
                  className="input"
                  maxLength={300}
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Cheer for your team…"
                />
              </div>

              {chatError && (
                <div className="alert alert-error" role="alert">
                  {chatError}
                </div>
              )}

              <button type="submit" className="btn btn-primary" disabled={chatSubmitting}>
                {chatSubmitting ? 'Sending…' : 'Send Message'}
              </button>
            </form>
          </section>
        )}

        {activeTab === 'ask' && (
          <section
            id="panel-ask"
            role="tabpanel"
            aria-labelledby="tab-ask"
            className="panel stack"
          >
            <h2 className="panel-heading">Ask the Match</h2>
            <form className="card stack" onSubmit={handleAskSubmit}>
              <div className="form-field">
                <label htmlFor="ask-input" className="form-label">
                  Ask a question about the current match
                </label>
                <input
                  id="ask-input"
                  type="text"
                  className="input"
                  maxLength={300}
                  value={askInput}
                  onChange={(e) => setAskInput(e.target.value)}
                  placeholder="e.g. Who is the top scorer?"
                />
              </div>

              <div className="quick-chips" aria-label="Quick questions">
                {['Who is the top scorer?', 'What is the run rate?', 'Who is the best bowler?'].map(
                  (q) => (
                    <button
                      key={q}
                      type="button"
                      className="btn btn-chip"
                      onClick={() => {
                        setAskInput(q);
                        void submitAskQuery(q);
                      }}
                    >
                      {q}
                    </button>
                  ),
                )}
              </div>

              {askError && (
                <div className="alert alert-error" role="alert">
                  {askError}
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button type="submit" className="btn btn-primary" disabled={askSubmitting}>
                  {askSubmitting ? 'Asking…' : 'Ask'}
                </button>
                {speechCtor && (
                  <button
                    type="button"
                    className="btn"
                    onClick={handleVoiceAsk}
                    disabled={listening || askSubmitting}
                    aria-pressed={listening}
                  >
                    {listening ? 'Listening…' : 'Voice Ask'}
                  </button>
                )}
              </div>
            </form>

            {askAnswer && (
              <div className="card" aria-label="Match answer">
                <p className="ball-meta">Answer</p>
                <p className="ball-commentary">{askAnswer}</p>
              </div>
            )}
          </section>
        )}
      </main>

      {authMode && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-modal-title"
        >
          <form className="modal-card stack" onSubmit={handleAuthSubmit}>
            <div className="score-header-row">
              <h2 id="auth-modal-title" className="panel-heading" style={{ margin: 0 }}>
                {authMode === 'signup' ? 'Create Fan Account' : 'Log In'}
              </h2>
              <button
                type="button"
                className="btn"
                onClick={() => setAuthMode(null)}
                aria-label="Close dialog"
              >
                Close
              </button>
            </div>

            {authMode === 'signup' && (
              <div className="form-field">
                <label htmlFor="auth-name" className="form-label">
                  Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  className="input"
                  required
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                />
              </div>
            )}

            <div className="form-field">
              <label htmlFor="auth-email" className="form-label">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                className="input"
                required
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
              />
            </div>

            <div className="form-field">
              <label htmlFor="auth-password" className="form-label">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                className="input"
                required
                minLength={6}
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
              />
            </div>

            {authError && (
              <div className="alert alert-error" role="alert">
                {authError}
              </div>
            )}

            <button type="submit" className="btn btn-primary" disabled={authSubmitting}>
              {authSubmitting
                ? 'Please wait…'
                : authMode === 'signup'
                  ? 'Sign Up'
                  : 'Log In'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
