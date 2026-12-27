import { memo, useMemo } from 'react';
import type { BallRecord, MatchSummary } from '@krikbuzz/shared';

interface MatchStoryProps {
  match: MatchSummary | null;
  balls: BallRecord[];
}

interface OverPoint {
  over: number;
  runs: number;
  wickets: number;
  cumRunRate: number;
}

export const MatchStory = memo(function MatchStory({ match, balls }: MatchStoryProps) {
  const story = useMemo(() => {
    if (!match) return null;

    const inningsBalls = balls
      .filter((b) => b.gameNo === match.currentGameNo && b.innings === match.currentInnings)
      .sort((a, b) => a.seq - b.seq);

    if (inningsBalls.length === 0) {
      return { overs: [] as OverPoint[], partnership: null, last5: [] as OverPoint[] };
    }

    const byOver = new Map<number, { runs: number; wickets: number; legal: number }>();
    for (const b of inningsBalls) {
      const cur = byOver.get(b.over) ?? { runs: 0, wickets: 0, legal: 0 };
      cur.runs += b.totalRuns;
      if (b.isWicket) cur.wickets += 1;
      if (b.isLegal) cur.legal += 1;
      byOver.set(b.over, cur);
    }

    const sortedOvers = Array.from(byOver.keys()).sort((a, b) => a - b);
    let cumRuns = 0;
    let cumLegal = 0;
    const overs: OverPoint[] = sortedOvers.map((over) => {
      const d = byOver.get(over)!;
      cumRuns += d.runs;
      cumLegal += d.legal;
      return {
        over,
        runs: d.runs,
        wickets: d.wickets,
        cumRunRate: cumLegal > 0 ? Number(((cumRuns * 6) / cumLegal).toFixed(2)) : 0,
      };
    });

    // Partnership is valid only if we have the last wicket OR the very first ball of the innings.
    let lastWicketIdx = -1;
    for (let i = inningsBalls.length - 1; i >= 0; i -= 1) {
      if (inningsBalls[i].isWicket) {
        lastWicketIdx = i;
        break;
      }
    }
    const hasInningsStart = inningsBalls[0].over === 1 && inningsBalls[0].ballInOver <= 1;
    let partnership: { runs: number; balls: number } | null = null;
    if (lastWicketIdx >= 0 || hasInningsStart) {
      const slice = lastWicketIdx >= 0 ? inningsBalls.slice(lastWicketIdx + 1) : inningsBalls;
      partnership = {
        runs: slice.reduce((sum, b) => sum + b.totalRuns, 0),
        balls: slice.filter((b) => b.isLegal).length,
      };
    }

    return {
      overs,
      partnership,
      last5: overs.slice(-5),
    };
  }, [match?.currentGameNo, match?.currentInnings, balls]);

  if (!story || story.overs.length === 0) {
    return null;
  }

  const maxRuns = Math.max(12, ...story.overs.map((o) => o.runs));
  const maxRR = Math.max(12, ...story.overs.map((o) => o.cumRunRate));
  const chartW = 340;
  const chartH = 120;
  const padX = 16;
  const padTop = 18;
  const padBottom = 20;
  const plotW = chartW - padX * 2;
  const plotH = chartH - padTop - padBottom;
  const stepX = plotW / Math.max(1, story.overs.length);
  const barW = Math.max(6, Math.min(20, stepX * 0.62));

  const rrPoints = story.overs
    .map((o, idx) => {
      const x = padX + idx * stepX + stepX / 2;
      const y = padTop + plotH - (o.cumRunRate / maxRR) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <section className="card stack" aria-label="Match story chart">
      <div className="section-header" style={{ marginBottom: 0 }}>
        <h2 className="section-title">Match Story</h2>
        <span className="ball-meta">Runs/over • RR line</span>
      </div>

      <svg
        viewBox={`0 0 ${chartW} ${chartH}`}
        className="story-svg"
        role="img"
        aria-label="Runs per over bar chart with wicket markers and run rate line"
      >
        {story.overs.map((o, idx) => {
          const x = padX + idx * stepX + (stepX - barW) / 2;
          const h = (o.runs / maxRuns) * plotH;
          const y = padTop + plotH - h;
          const cx = x + barW / 2;
          return (
            <g key={o.over}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={Math.max(2, h)}
                rx={2}
                fill={o.wickets > 0 ? '#ef4444' : '#38bdf8'}
                opacity={0.82}
              />
              {o.wickets > 0 && (
                <circle cx={cx} cy={Math.max(7, y - 6)} r={3.5} fill="#ef4444" />
              )}
              {(story.overs.length <= 10 || o.over % 2 === 1) && (
                <text
                  x={cx}
                  y={chartH - 5}
                  textAnchor="middle"
                  fontSize="8.5"
                  fill="#94a3b8"
                >
                  {o.over}
                </text>
              )}
            </g>
          );
        })}
        {story.overs.length > 1 && (
          <polyline
            fill="none"
            stroke="#a3e635"
            strokeWidth="2"
            points={rrPoints}
          />
        )}
      </svg>

      <div className="story-meta-row">
        {story.partnership && (
          <span className="stat-chip">
            Partnership:{' '}
            <strong>
              {story.partnership.runs} ({story.partnership.balls})
            </strong>
          </span>
        )}
        <div className="last5-wrap">
          <span className="ball-meta">Last 5 overs:</span>
          {story.last5.map((o) => (
            <span key={`l5-${o.over}`} className="stat-chip">
              Ov {o.over}: <strong>{o.runs}</strong>
              {o.wickets > 0 ? `/${o.wickets}W` : ''}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
});
