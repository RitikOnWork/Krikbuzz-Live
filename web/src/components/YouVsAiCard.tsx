import { memo, useState } from 'react';
import type { AiPredictionState, PredictionBucket } from '@krikbuzz/shared';

export interface FanOverResult {
  gameNo: number;
  innings: number;
  over: number;
  points: number;
}

interface YouVsAiCardProps {
  aiState: AiPredictionState | null;
  targetGameNo: number;
  targetInnings: number;
  targetOver: number;
  fanPredictedCurrent: boolean;
  fanTotalPoints: number;
  fanLastResult: FanOverResult | null;
  winStreak: number;
}

const BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export const YouVsAiCard = memo(function YouVsAiCard({
  aiState,
  targetGameNo,
  targetInnings,
  targetOver,
  fanPredictedCurrent,
  fanTotalPoints,
  fanLastResult,
  winStreak,
}: YouVsAiCardProps) {
  const [hideUntilPredicted, setHideUntilPredicted] = useState(false);

  const current = aiState?.current ?? null;
  const lastSettled = aiState?.lastSettled ?? null;
  const isHidden =
    hideUntilPredicted &&
    !fanPredictedCurrent &&
    current !== null &&
    current.gameNo === targetGameNo &&
    current.innings === targetInnings &&
    current.over === targetOver;

  let duelBanner: { text: string; tone: 'win' | 'loss' | 'tie' } | null = null;
  if (
    lastSettled &&
    lastSettled.points !== null &&
    fanLastResult &&
    fanLastResult.gameNo === lastSettled.gameNo &&
    fanLastResult.innings === lastSettled.innings &&
    fanLastResult.over === lastSettled.over
  ) {
    if (fanLastResult.points > lastSettled.points) {
      duelBanner = { text: 'You beat the AI!', tone: 'win' };
    } else if (fanLastResult.points < lastSettled.points) {
      duelBanner = { text: 'AI wins', tone: 'loss' };
    } else {
      duelBanner = { text: 'Tie', tone: 'tie' };
    }
  }

  return (
    <section className="card stack" aria-label="You vs AI prediction duel">
      <div className="section-header" style={{ marginBottom: 0 }}>
        <h2 className="section-title">You vs AI</h2>
        <button
          type="button"
          className="btn btn-chip"
          aria-pressed={hideUntilPredicted}
          onClick={() => setHideUntilPredicted((v) => !v)}
        >
          {hideUntilPredicted ? 'Blind Mode: On' : 'Hide AI Pick'}
        </button>
      </div>

      <div className="vs-scoreboard">
        <span className="stat-chip">
          You: <strong>{fanTotalPoints} pts</strong>
        </span>
        <span className="stat-chip">
          AI: <strong>{aiState?.aiTotalPoints ?? 0} pts</strong>
        </span>
        <span className="stat-chip">
          Win streak: <strong>{winStreak}</strong>
        </span>
      </div>

      {duelBanner && (
        <div
          className={`alert ${
            duelBanner.tone === 'win'
              ? 'alert-success'
              : duelBanner.tone === 'loss'
                ? 'alert-error'
                : 'alert-info'
          }`}
          role="status"
        >
          Over {lastSettled?.over}: <strong>{duelBanner.text}</strong> (You {fanLastResult?.points}{' '}
          vs AI {lastSettled?.points})
        </div>
      )}

      {!current ? (
        <p className="ball-meta">AI pick will lock before the next over opens.</p>
      ) : isHidden ? (
        <p className="ball-meta">
          AI pick for Inn {current.innings}, Ov {current.over} is hidden until you lock your own
          prediction.
        </p>
      ) : (
        <div className="stack" style={{ gap: '0.45rem' }}>
          <p className="ball-meta">
            AI Pick (Inn {current.innings}, Ov {current.over}):{' '}
            <strong style={{ color: '#a3e635' }}>{current.bucket}</strong>
          </p>

          <div className="stack" style={{ gap: '0.3rem' }}>
            {BUCKETS.map((b) => {
              const pct = current.confidences[b];
              return (
                <div key={b} className="conf-row">
                  <span className="conf-label">{b}</span>
                  <div className="conf-bar-track" aria-hidden="true">
                    <div
                      className={`conf-bar-fill ${b === current.bucket ? 'conf-bar-top' : ''}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="conf-pct">{pct}%</span>
                </div>
              );
            })}
          </div>

          <p className="ball-text" style={{ margin: 0, fontSize: '0.84rem' }}>
            {current.reason}
          </p>
        </div>
      )}
    </section>
  );
});
