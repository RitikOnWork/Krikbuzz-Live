import { memo } from 'react';
import type { BallRecord } from '@krikbuzz/shared';

interface CommentaryCenterProps {
  balls: BallRecord[];
  initialLoading: boolean;
  slowWakeup: boolean;
  initialError: string | null;
  onRetryInitial: () => void;
  showFirstVisitHint: boolean;
  onDismissHint: () => void;
  catchupSummary: { summary: string; missedBalls: number } | null;
  onDismissCatchup: () => void;
}

function formatShortBall(ball: BallRecord): string {
  if (ball.isWicket) return 'W';
  if (ball.extraType === 'wide') return `${ball.runsExtras}wd`;
  if (ball.extraType === 'noball') return `${ball.totalRuns}nb`;
  if (ball.extraType === 'bye') return `${ball.runsExtras}b`;
  if (ball.extraType === 'legbye') return `${ball.runsExtras}lb`;
  return String(ball.runsBatter);
}

function getBallStyleClass(ball: BallRecord): string {
  if (ball.isWicket) return 'ball-wicket';
  if (ball.runsBatter === 6) return 'ball-six';
  if (ball.runsBatter === 4) return 'ball-four';
  return '';
}

export const CommentaryCenter = memo(function CommentaryCenter({
  balls,
  initialLoading,
  slowWakeup,
  initialError,
  onRetryInitial,
  showFirstVisitHint,
  onDismissHint,
  catchupSummary,
  onDismissCatchup,
}: CommentaryCenterProps) {
  const latest = balls[0] ?? null;
  const older = balls.slice(1);

  return (
    <div className="stack">
      {showFirstVisitHint && (
        <aside className="card stack" style={{ borderColor: '#a3e635' }} aria-label="How to play">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <h2 className="section-title">How to Play</h2>
            <button
              type="button"
              className="btn"
              onClick={onDismissHint}
              aria-label="Dismiss how to play hint"
            >
              Got it
            </button>
          </div>
          <p className="ball-text" style={{ margin: 0 }}>
            Predict the next over&apos;s runs (<strong>0–5</strong>, <strong>6–10</strong>, or{' '}
            <strong>11+</strong>) before it starts — earn <strong>10 pts</strong> for exact and{' '}
            <strong>3 pts</strong> if adjacent!
          </p>
        </aside>
      )}

      {catchupSummary && (
        <section
          className="card stack"
          style={{ borderColor: '#38bdf8' }}
          role="region"
          aria-label="Catch me up summary"
        >
          <div className="section-header" style={{ marginBottom: 0 }}>
            <h2 className="section-title">
              Catch Me Up ({catchupSummary.missedBalls} balls missed)
            </h2>
            <button
              type="button"
              className="btn"
              onClick={onDismissCatchup}
              aria-label="Dismiss catch me up summary"
            >
              Dismiss
            </button>
          </div>
          <p className="ball-text" style={{ margin: 0 }}>
            {catchupSummary.summary}
          </p>
        </section>
      )}

      <section className="card featured-commentary" aria-label="Latest AI commentary">
        <div className="section-header">
          <h2 className="section-title">Latest Delivery</h2>
          <span className="ai-badge">AI commentary</span>
        </div>

        {initialLoading && !latest ? (
          <p className="featured-line writing-state">
            {slowWakeup
              ? 'Waking up live match server (cold start can take ~15s)…'
              : 'Loading live commentary…'}
          </p>
        ) : initialError && !latest ? (
          <div className="stack">
            <div className="alert alert-error" role="alert">
              {initialError}
            </div>
            <button type="button" className="btn" onClick={onRetryInitial}>
              Retry
            </button>
          </div>
        ) : !latest ? (
          <p className="featured-line">Waiting for the next delivery…</p>
        ) : (
          <>
            <p className="ball-meta">
              <strong>
                Ov {latest.over}.{latest.ballInOver}
              </strong>{' '}
              • {latest.bowler} to {latest.batsman}
            </p>
            <p className={`featured-line ${latest.commentary ? '' : 'writing-state'}`}>
              {latest.commentary ?? 'writing...'}
            </p>
          </>
        )}
      </section>

      <section className="stack" aria-label="Ball-by-ball commentary feed">
        {older.map((b) => (
          <article key={b.seq} className="card commentary-item">
            <span className={`over-ball-circle ${getBallStyleClass(b)}`}>
              {formatShortBall(b)}
            </span>
            <div>
              <p className="ball-meta">
                <strong>
                  Ov {b.over}.{b.ballInOver}
                </strong>{' '}
                • {b.bowler} to {b.batsman}
              </p>
              <p className={`ball-text ${b.commentary ? '' : 'writing-state'}`}>
                {b.commentary ?? 'writing...'}
              </p>
            </div>
          </article>
        ))}
      </section>
    </div>
  );
});
