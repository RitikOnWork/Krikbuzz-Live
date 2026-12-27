import { memo } from 'react';
import type { PublicUser } from '@krikbuzz/shared';
import type { ConnectionStatus } from '../hooks/useMatchSocket';

interface HeaderBarProps {
  status: ConnectionStatus;
  user: PublicUser | null;
  onOpenAuth: (mode: 'login' | 'signup') => void;
  onLogout: () => void;
  vapidKey: string | null;
  pushSubscribed: boolean;
  pushBusy: boolean;
  onTogglePush: () => void;
  fxEnabled: boolean;
  onToggleFx: () => void;
}

export const HeaderBar = memo(function HeaderBar({
  status,
  user,
  onOpenAuth,
  onLogout,
  vapidKey,
  pushSubscribed,
  pushBusy,
  onTogglePush,
  fxEnabled,
  onToggleFx,
}: HeaderBarProps) {
  const statusClass =
    status === 'Live'
      ? 'conn-live'
      : status === 'Reconnecting'
        ? 'conn-reconnecting'
        : 'conn-offline';

  return (
    <header className="top-header">
      <div className="brand-group">
        <h1 className="brand">Krikbuzz Live</h1>
        <span className="live-pill">
          <span className="live-dot" aria-hidden="true" />
          LIVE
        </span>
        <span className={`conn-badge ${statusClass}`} data-testid="connection-status">
          {status}
        </span>
      </div>

      <div className="auth-controls">
        <button
          type="button"
          className="btn"
          onClick={onToggleFx}
          aria-pressed={fxEnabled}
          title="Toggle sound and vibration effects"
        >
          {fxEnabled ? 'Sound On' : 'Muted'}
        </button>
        {vapidKey && (
          <button
            type="button"
            className="btn"
            onClick={onTogglePush}
            disabled={pushBusy}
            aria-pressed={pushSubscribed}
          >
            {pushBusy ? 'Updating…' : pushSubscribed ? 'Alerts On' : 'Wicket Alerts'}
          </button>
        )}
        {user ? (
          <>
            <span className="user-pill">{user.name}</span>
            <button type="button" className="btn" onClick={onLogout}>
              Log out
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={() => onOpenAuth('login')}>
              Log in
            </button>
            <button type="button" className="btn btn-primary" onClick={() => onOpenAuth('signup')}>
              Sign up
            </button>
          </>
        )}
      </div>
    </header>
  );
});
