import { memo, useEffect, useState } from 'react';
import type { BallRecord, MatchSummary } from '@krikbuzz/shared';

interface ThisOverStripProps {
  match: MatchSummary | null;
  balls: BallRecord[];
  latestBall: BallRecord | null;
  onQuickPredict?: () => void;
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

export const ThisOverStrip = memo(function ThisOverStrip({
  match,
  balls,
  latestBall,
  onQuickPredict,
}: ThisOverStripProps) {
  const [banner, setBanner] = useState<{ kind: 'wicket' | 'six' | 'four'; text: string } | null>(
    null,
  );

  useEffect(() => {
    if (!latestBall) return;
    const ageMs = Date.now() - Date.parse(latestBall.createdAt);
    if (Number.isFinite(ageMs) && ageMs > 8000) {
      return;
    }
    if (latestBall.isWicket) {
      setBanner({
        kind: 'wicket',
        text: `WICKET! ${latestBall.batsman} out off ${latestBall.bowler}`,
      });
    } else if (latestBall.runsBatter === 6) {
      setBanner({ kind: 'six', text: `SIX! ${latestBall.batsman} clears the rope!` });
    } else if (latestBall.runsBatter === 4) {
      setBanner({ kind: 'four', text: `FOUR! ${latestBall.batsman} finds the boundary!` });
    } else {
      setBanner(null);
      return;
    }

    const timer = window.setTimeout(() => setBanner(null), 2600);
    return () => window.clearTimeout(timer);
  }, [latestBall?.seq]);

  const overBalls = match
    ? balls
        .filter(
          (b) =>
            b.gameNo === match.currentGameNo &&
            b.innings === match.currentInnings &&
            b.over === match.currentOver,
        )
        .sort((a, b) => a.seq - b.seq)
    : [];

  return (
    <section className="this-over-section" aria-label="This over deliveries">
      <div className="this-over-bar">
        <div className="this-over-row">
          <span className="this-over-label">Over {match ? match.currentOver : 1}</span>
          {overBalls.length === 0 ? (
            <span className="ball-meta">Waiting for first ball…</span>
          ) : (
            overBalls.map((b, idx) => (
              <span
                key={b.seq}
                className={`over-ball-circle ${getBallStyleClass(b)} ${
                  idx === overBalls.length - 1 ? 'over-ball-new' : ''
                }`}
                title={`Ov ${b.over}.${b.ballInOver}: ${b.batsman} off ${b.bowler}`}
              >
                {formatShortBall(b)}
              </span>
            ))
          )}
        </div>
        {onQuickPredict && (
          <button
            type="button"
            className="btn btn-primary btn-chip mobile-predict-cta"
            onClick={onQuickPredict}
          >
            Predict Over
          </button>
        )}
      </div>

      {banner && (
        <div className={`event-banner event-banner-${banner.kind}`} role="status">
          {banner.text}
        </div>
      )}
    </section>
  );
});
