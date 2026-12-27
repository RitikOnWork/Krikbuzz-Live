import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type { PublicUser } from '@krikbuzz/shared';
import {
  fetchAiPrediction,
  fetchBalls,
  fetchCatchup,
  fetchChatHistory,
  fetchLeaderboard,
  fetchMatches,
  fetchVapidPublicKey,
  loadStoredAuth,
  loginUser,
  saveStoredAuth,
  signupUser,
  subscribeWicketPush,
  unsubscribeWicketPush,
} from './api';
import { AskPanel } from './components/AskPanel';
import { BigMomentOverlay } from './components/BigMomentOverlay';
import { CommentaryCenter } from './components/CommentaryCenter';
import { HeaderBar } from './components/HeaderBar';
import { HeroScoreboard } from './components/HeroScoreboard';
import { MatchStory } from './components/MatchStory';
import { ChatPanel, LeaderboardPanel, PredictPanel, type SettledFanPrediction } from './components/SidePanels';
import { ThisOverStrip } from './components/ThisOverStrip';
import { YouVsAiCard } from './components/YouVsAiCard';
import { useMatchSocket } from './hooks/useMatchSocket';

type MobileTabId = 'live' | 'ask' | 'predict' | 'leaderboard' | 'chat';
const MOBILE_TABS: Array<{ id: MobileTabId; label: string }> = [
  { id: 'live', label: 'Live AI' },
  { id: 'ask', label: 'Ask AI' },
  { id: 'predict', label: 'Predict' },
  { id: 'leaderboard', label: 'Ranks' },
  { id: 'chat', label: 'Chat' },
];

const MATCH_ID = 'demo';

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
    aiPrediction,
    setInitialData,
  } = useMatchSocket(MATCH_ID);

  const [fanDuelInfo, setFanDuelInfo] = useState<{
    predictedCurrent: boolean;
    totalPoints: number;
    lastSettled: SettledFanPrediction | null;
    settledList: SettledFanPrediction[];
  }>({
    predictedCurrent: false,
    totalPoints: 0,
    lastSettled: null,
    settledList: [],
  });

  const [activeTab, setActiveTab] = useState<MobileTabId>('live');
  const [initialLoading, setInitialLoading] = useState(true);
  const [slowWakeup, setSlowWakeup] = useState(false);
  const [initialError, setInitialError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const [auth, setAuth] = useState<{ token: string; user: PublicUser } | null>(() =>
    loadStoredAuth(),
  );
  const [authMode, setAuthMode] = useState<'login' | 'signup' | null>(null);
  const [authReason, setAuthReason] = useState<string | null>(null);
  const pendingActionRef = useRef<((newToken: string) => void) | null>(null);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [showFirstVisitHint, setShowFirstVisitHint] = useState<boolean>(() => {
    try {
      return localStorage.getItem('krikbuzz_hint_seen') !== '1';
    } catch {
      return false;
    }
  });

  const [catchupSummary, setCatchupSummary] = useState<{
    summary: string;
    missedBalls: number;
  } | null>(null);

  const [vapidKey, setVapidKey] = useState<string | null>(null);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [fxEnabled, setFxEnabled] = useState(false);
  const [unreadChat, setUnreadChat] = useState(0);
  const prevChatLenRef = useRef<number | null>(null);

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    let cancelled = false;
    setSlowWakeup(false);
    const slowTimer = window.setTimeout(() => {
      if (!cancelled) setSlowWakeup(true);
    }, 4000);

    async function loadInitial() {
      setInitialLoading(true);
      setInitialError(null);
      try {
        const [matches, lb, chat, initialBalls, aiPred] = await Promise.all([
          fetchMatches(),
          fetchLeaderboard(MATCH_ID),
          fetchChatHistory(MATCH_ID),
          fetchBalls(MATCH_ID, 0),
          fetchAiPrediction(MATCH_ID).catch(() => null),
        ]);
        if (cancelled) return;
        const demoMatch = matches.find((m) => m.id === MATCH_ID) ?? matches[0] ?? null;
        setInitialData({
          match: demoMatch,
          balls: initialBalls,
          leaderboard: lb,
          chatMessages: chat,
          aiPrediction: aiPred,
        });
      } catch (err) {
        if (!cancelled) {
          setInitialError(err instanceof Error ? err.message : 'Failed to load match data.');
        }
      } finally {
        window.clearTimeout(slowTimer);
        if (!cancelled) setInitialLoading(false);
      }
    }
    void loadInitial();
    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
    };
  }, [reloadTick]);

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

  useEffect(() => {
    if (!authMode) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setAuthMode(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authMode]);

  useEffect(() => {
    if (prevChatLenRef.current === null) {
      prevChatLenRef.current = chatMessages.length;
      return;
    }
    if (chatMessages.length > prevChatLenRef.current) {
      const delta = chatMessages.length - prevChatLenRef.current;
      if (activeTab !== 'chat') {
        setUnreadChat((u) => u + delta);
      }
    }
    prevChatLenRef.current = chatMessages.length;
  }, [chatMessages.length, activeTab]);

  useEffect(() => {
    if (activeTab === 'chat') {
      setUnreadChat(0);
    }
  }, [activeTab]);

  const handleToggleFx = useCallback(() => {
    setFxEnabled((v) => !v);
  }, []);

  const handleOpenAuth = useCallback((mode: 'login' | 'signup') => {
    setAuthError(null);
    setAuthReason(null);
    pendingActionRef.current = null;
    setAuthMode(mode);
  }, []);

  const handleRequireAuth = useCallback(
    (reason: string, afterAuth: (newToken: string) => void) => {
      setAuthError(null);
      setAuthReason(reason);
      pendingActionRef.current = afterAuth;
      setAuthMode('login');
    },
    [],
  );

  const handleDismissHint = useCallback(() => {
    setShowFirstVisitHint(false);
    try {
      localStorage.setItem('krikbuzz_hint_seen', '1');
    } catch {
      // Ignore
    }
  }, []);

  const handleQuickPredict = useCallback(() => {
    setActiveTab('predict');
  }, []);

  const handlePredsChange = useCallback(
    (info: {
      predictedCurrent: boolean;
      totalPoints: number;
      lastSettled: SettledFanPrediction | null;
      settledList: SettledFanPrediction[];
    }) => {
      setFanDuelInfo(info);
    },
    [],
  );

  const aiWinStreak = useMemo(() => {
    const lastAi = aiPrediction?.lastSettled;
    if (!lastAi || lastAi.points === null) return 0;
    const matchFan = fanDuelInfo.settledList.find(
      (s) => s.gameNo === lastAi.gameNo && s.innings === lastAi.innings && s.over === lastAi.over,
    );
    return matchFan && matchFan.points > lastAi.points ? 1 : 0;
  }, [aiPrediction?.lastSettled, fanDuelInfo.settledList]);

  const handleLogout = useCallback(() => {
    saveStoredAuth(null);
    setAuth(null);
  }, []);

  const handleDismissCatchup = useCallback(() => {
    setCatchupSummary(null);
    clearCatchup();
  }, [clearCatchup]);

  const handleTogglePush = useCallback(async () => {
    if (!auth) {
      handleOpenAuth('login');
      return;
    }
    if (!vapidKey || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
    setPushBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (existing) {
        await unsubscribeWicketPush(auth.token, existing.endpoint);
        await existing.unsubscribe();
        setPushSubscribed(false);
      } else {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') return;
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey),
        });
        await subscribeWicketPush(MATCH_ID, auth.token, sub.toJSON());
        setPushSubscribed(true);
      }
    } catch {
      // Ignore push errors gracefully
    } finally {
      setPushBusy(false);
    }
  }, [auth, vapidKey, handleOpenAuth]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = index;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % MOBILE_TABS.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + MOBILE_TABS.length) % MOBILE_TABS.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = MOBILE_TABS.length - 1;
    else return;

    e.preventDefault();
    setActiveTab(MOBILE_TABS[nextIndex].id);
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
      setAuthReason(null);
      setAuthEmail('');
      setAuthPassword('');
      setAuthName('');
      const pending = pendingActionRef.current;
      pendingActionRef.current = null;
      if (pending) {
        pending(res.token);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const nextPredictTarget = useMemo(() => {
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
  }, [match?.currentGameNo, match?.currentInnings, match?.currentOver, match?.legalBallsInOver, match?.status, balls.length]);

  const token = auth?.token ?? null;

  return (
    <div className="app-shell">
      <HeaderBar
        status={status}
        user={auth?.user ?? null}
        onOpenAuth={handleOpenAuth}
        onLogout={handleLogout}
        vapidKey={vapidKey}
        pushSubscribed={pushSubscribed}
        pushBusy={pushBusy}
        onTogglePush={handleTogglePush}
        fxEnabled={fxEnabled}
        onToggleFx={handleToggleFx}
      />

      <BigMomentOverlay latestBall={latestBall} fxEnabled={fxEnabled} />

      <HeroScoreboard
        match={match}
        latestBall={latestBall}
        status={status}
        lastUpdatedAt={lastUpdatedAt}
      />

      <ThisOverStrip
        match={match}
        balls={balls}
        latestBall={latestBall}
        onQuickPredict={handleQuickPredict}
      />

      <main className="dashboard-grid">
        {/* Left Column on Desktop / Ask AI Tab on Mobile */}
        <div
          id="panel-ask"
          className={`col-panel ${activeTab === 'ask' ? 'col-active' : ''}`}
          role="region"
          aria-label="Ask the match"
        >
          <AskPanel matchId={MATCH_ID} token={token} onRequireAuth={handleRequireAuth} />
        </div>

        {/* Center Column on Desktop / Live AI Tab on Mobile */}
        <div
          id="panel-live"
          className={`col-panel ${activeTab === 'live' ? 'col-active' : ''}`}
          role="region"
          aria-label="AI commentary"
        >
          <CommentaryCenter
            balls={balls}
            initialLoading={initialLoading}
            slowWakeup={slowWakeup}
            initialError={initialError}
            onRetryInitial={() => setReloadTick((t) => t + 1)}
            showFirstVisitHint={showFirstVisitHint}
            onDismissHint={handleDismissHint}
            catchupSummary={catchupSummary}
            onDismissCatchup={handleDismissCatchup}
          />
          <MatchStory match={match} balls={balls} />
        </div>

        {/* Right Column on Desktop / Predict, Ranks, Chat Tabs on Mobile */}
        <div
          className={`col-panel ${
            activeTab === 'predict' || activeTab === 'leaderboard' || activeTab === 'chat'
              ? 'col-active'
              : ''
          }`}
        >
          <div className={activeTab === 'predict' ? 'stack' : 'desktop-only-sub'}>
            <YouVsAiCard
              aiState={aiPrediction}
              targetGameNo={match?.currentGameNo ?? 1}
              targetInnings={nextPredictTarget.innings}
              targetOver={nextPredictTarget.over}
              fanPredictedCurrent={fanDuelInfo.predictedCurrent}
              fanTotalPoints={fanDuelInfo.totalPoints}
              fanLastResult={fanDuelInfo.lastSettled}
              winStreak={aiWinStreak}
            />
            <PredictPanel
              matchId={MATCH_ID}
              token={token}
              userId={auth?.user.id ?? null}
              match={match}
              balls={balls}
              leaderboard={leaderboard}
              targetInnings={nextPredictTarget.innings}
              targetOver={nextPredictTarget.over}
              onRequireAuth={handleRequireAuth}
              onPredsChange={handlePredsChange}
            />
          </div>
          <div className={activeTab === 'leaderboard' ? 'stack' : 'desktop-only-sub'}>
            <LeaderboardPanel leaderboard={leaderboard} loading={initialLoading} />
          </div>
          <div className={activeTab === 'chat' ? 'stack' : 'desktop-only-sub'}>
            <ChatPanel
              matchId={MATCH_ID}
              token={token}
              messages={chatMessages}
              loading={initialLoading}
              onRequireAuth={handleRequireAuth}
            />
          </div>
        </div>
      </main>

      <nav className="bottom-tablist" role="tablist" aria-label="Match sections">
        {MOBILE_TABS.map((tab, idx) => {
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
              {tab.id === 'chat' && unreadChat > 0 && (
                <span className="unread-badge" aria-label={`${unreadChat} new messages`}>
                  {unreadChat}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {authMode && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-modal-title"
        >
          <form className="modal-card stack" onSubmit={handleAuthSubmit}>
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="auth-modal-title" className="section-title">
                {authMode === 'signup' ? 'Create Fan Account' : 'Log In'}
              </h2>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  pendingActionRef.current = null;
                  setAuthMode(null);
                }}
                aria-label="Close dialog"
              >
                Close
              </button>
            </div>

            {authReason && <p className="ball-meta">{authReason}</p>}

            <div style={{ display: 'flex', gap: '0.45rem' }}>
              <button
                type="button"
                className={`btn btn-chip ${authMode === 'login' ? 'btn-primary' : ''}`}
                onClick={() => setAuthMode('login')}
              >
                Log in
              </button>
              <button
                type="button"
                className={`btn btn-chip ${authMode === 'signup' ? 'btn-primary' : ''}`}
                onClick={() => setAuthMode('signup')}
              >
                Sign up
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
