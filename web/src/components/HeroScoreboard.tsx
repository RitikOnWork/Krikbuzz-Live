import { memo } from 'react';
import type { BallRecord, MatchSummary } from '@krikbuzz/shared';
import type { ConnectionStatus } from '../hooks/useMatchSocket';

interface HeroScoreboardProps {
  match: MatchSummary | null;
  latestBall: BallRecord | null;
  status: ConnectionStatus;
  lastUpdatedAt: string | null;
}

function teamInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function formatAnnouncement(ball: BallRecord | null): string {
  if (!ball) return '';
  if (ball.isWicket) {
    return `Over ${ball.over}.${ball.ballInOver}: WICKET! ${ball.batsman} out off ${ball.bowler}.`;
  }
  return `Over ${ball.over}.${ball.ballInOver}: ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'}, ${ball.batsman} off ${ball.bowler}.`;
}

export const HeroScoreboard = memo(function HeroScoreboard({
  match,
  latestBall,
  status,
  lastUpdatedAt,
}: HeroScoreboardProps) {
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

  let requiredRate: string | null = null;
  if (match && match.target !== null && match.currentInnings === 2) {
    const runsNeeded = Math.max(0, match.target - match.runs);
    const ballsRemaining = Math.max(0, 120 - totalLegalBalls);
    if (runsNeeded > 0 && ballsRemaining > 0) {
      requiredRate = ((runsNeeded * 6) / ballsRemaining).toFixed(2);
    }
  }

  return (
    <section className="hero-scoreboard" aria-label="Live scoreboard">
      <div className="hero-top">
        <div className="teams-row">
          <span className="team-badge-wrap">
            <span className="team-initials" aria-hidden="true">
              {match ? teamInitials(match.teamA) : 'T1'}
            </span>
            <span className="team-name">{match ? match.teamA : 'Loading…'}</span>
          </span>
          <span className="vs-sep">vs</span>
          <span className="team-badge-wrap">
            <span className="team-initials" aria-hidden="true">
              {match ? teamInitials(match.teamB) : 'T2'}
            </span>
            <span className="team-name">{match ? match.teamB : '…'}</span>
          </span>
        </div>

        {match && (
          <span className="stat-chip">
            Game {match.currentGameNo} • Inn {match.currentInnings}
          </span>
        )}
      </div>

      <div className="hero-score-row">
        <div className="huge-score">{match ? `${match.runs}/${match.wickets}` : '—/—'}</div>
        <div className="score-chips">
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
          {requiredRate !== null && (
            <span className="stat-chip">
              RRR <strong>{requiredRate}</strong>
            </span>
          )}
        </div>
      </div>

      {latestBall && (
        <div className="players-strip">
          <span>
            Batter: <strong>{latestBall.batsman}</strong>
          </span>
          <span>
            Bowler: <strong>{latestBall.bowler}</strong>
          </span>
        </div>
      )}

      {match?.result && <p className="score-result">{match.result}</p>}

      {status === 'Offline' && lastUpdatedAt && (
        <p className="ball-meta" data-testid="offline-last-updated" style={{ marginTop: '0.4rem' }}>
          Offline cached scorecard — Last updated: {new Date(lastUpdatedAt).toLocaleTimeString()}
        </p>
      )}

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {formatAnnouncement(latestBall)}
      </div>
    </section>
  );
});
