import { memo, useEffect, useRef, useState } from 'react';
import type { BallRecord } from '@krikbuzz/shared';
import { triggerBigMomentFeedback } from '../utils/feedback';

interface BigMomentOverlayProps {
  latestBall: BallRecord | null;
  fxEnabled: boolean;
}

type MomentState =
  | { kind: 'four'; seq: number }
  | { kind: 'six'; seq: number }
  | { kind: 'wicket'; seq: number; batsman: string; bowler: string }
  | null;

const CONFETTI_PIECES = Array.from({ length: 12 }, (_, i) => i);

export const BigMomentOverlay = memo(function BigMomentOverlay({
  latestBall,
  fxEnabled,
}: BigMomentOverlayProps) {
  const [moment, setMoment] = useState<MomentState>(null);
  const lastSeenSeqRef = useRef<number | null>(null);

  useEffect(() => {
    if (!latestBall) return;

    if (lastSeenSeqRef.current === null) {
      lastSeenSeqRef.current = latestBall.seq;
      return;
    }
    if (latestBall.seq <= lastSeenSeqRef.current) {
      return;
    }
    lastSeenSeqRef.current = latestBall.seq;

    // Never replay celebrations for historical/missed balls on reconnect.
    const ageMs = Date.now() - Date.parse(latestBall.createdAt);
    if (Number.isFinite(ageMs) && ageMs > 8000) {
      return;
    }

    let next: MomentState = null;
    if (latestBall.isWicket) {
      next = {
        kind: 'wicket',
        seq: latestBall.seq,
        batsman: latestBall.batsman,
        bowler: latestBall.bowler,
      };
      triggerBigMomentFeedback('wicket', fxEnabled);
    } else if (latestBall.runsBatter === 6) {
      next = { kind: 'six', seq: latestBall.seq };
      triggerBigMomentFeedback('six', fxEnabled);
    } else if (latestBall.runsBatter === 4) {
      next = { kind: 'four', seq: latestBall.seq };
      triggerBigMomentFeedback('four', fxEnabled);
    }

    if (!next) return;
    setMoment(next);
    const timer = window.setTimeout(() => {
      setMoment((cur) => (cur?.seq === next?.seq ? null : cur));
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [latestBall?.seq, fxEnabled]);

  if (!moment) return null;

  return (
    <div className="big-moment-layer" aria-hidden="true">
      {moment.kind === 'four' && (
        <div key={`four-${moment.seq}`} className="moment-four-sweep">
          <span className="moment-four-text">FOUR!</span>
        </div>
      )}

      {moment.kind === 'six' && (
        <div key={`six-${moment.seq}`} className="moment-six-stage">
          <div className="moment-six-text">SIX!</div>
          {CONFETTI_PIECES.map((i) => (
            <span
              key={i}
              className={`confetti-piece confetti-${i % 4}`}
              style={{ left: `${8 + i * 7.8}%` }}
            />
          ))}
        </div>
      )}

      {moment.kind === 'wicket' && (
        <div key={`wicket-${moment.seq}`} className="moment-wicket-stage">
          <div className="moment-wicket-flash" />
          <div className="moment-wicket-card">
            <div className="moment-wicket-title">WICKET!</div>
            <div className="moment-wicket-sub">
              {moment.batsman} • b {moment.bowler}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
