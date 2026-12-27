import type { BallInput, BallRecord, ExtraType, MatchState, MatchSummary } from '@krikbuzz/shared';
import { pool } from '../db/pool.js';
import { getAiPredictionState, scoreAiPredictions } from '../ai/beatAi.js';
import { enqueueCommentary } from '../ai/commentary.js';
import { generateInningsSummary } from '../ai/summary.js';
import { AppError } from '../lib/errors.js';
import { sendWicketPushNotifications } from '../push/webPush.js';
import { broadcastMatchEvent } from '../ws/hub.js';
import { applyBall, createInitialMatchState, generateRandomBallInput } from './cricket.js';
import { getLeaderboard, scoreOverPredictions } from './predictions.js';

const matchQueues = new Map<string, Promise<unknown>>();

function serializeForMatch<T>(matchId: string, fn: () => Promise<T>): Promise<T> {
  const prev = matchQueues.get(matchId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tracked = next.catch(() => undefined);
  matchQueues.set(matchId, tracked);
  return next;
}

interface MatchDbRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: 'live' | 'innings_break' | 'completed';
  current_game_no: number;
  current_innings: number;
  current_over: number;
  legal_balls_in_over: number;
  runs: number;
  wickets: number;
  last_seq: number;
  next_seq: number;
  target: number | null;
  result: string | null;
  state_json: MatchState | null;
}

interface BallDbRow {
  id: string | number;
  match_id: string;
  game_no: number;
  seq: number;
  innings: number;
  over: number;
  ball_in_over: number;
  is_legal: boolean;
  runs_batter: number;
  runs_extras: number;
  total_runs: number;
  extra_type: ExtraType | null;
  is_wicket: boolean;
  wicket_type: string | null;
  batsman: string;
  bowler: string;
  commentary: string | null;
  created_at: Date;
}

export function toBallRecord(row: BallDbRow): BallRecord {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    gameNo: row.game_no,
    seq: row.seq,
    innings: row.innings,
    over: row.over,
    ballInOver: row.ball_in_over,
    isLegal: row.is_legal,
    runsBatter: row.runs_batter,
    runsExtras: row.runs_extras,
    totalRuns: row.total_runs,
    extraType: row.extra_type,
    isWicket: row.is_wicket,
    wicketType: row.wicket_type,
    batsman: row.batsman,
    bowler: row.bowler,
    commentary: row.commentary,
    createdAt: row.created_at.toISOString(),
  };
}

export function toMatchSummary(row: MatchDbRow): MatchSummary {
  return {
    id: row.id,
    title: row.title,
    teamA: row.team_a,
    teamB: row.team_b,
    status: row.status,
    currentGameNo: row.current_game_no,
    currentInnings: row.current_innings,
    currentOver: row.current_over,
    legalBallsInOver: row.legal_balls_in_over,
    runs: row.runs,
    wickets: row.wickets,
    lastSeq: row.last_seq,
    nextSeq: row.next_seq,
    target: row.target,
    result: row.result,
  };
}

export interface IngestBallResult {
  match: MatchSummary;
  ball: BallRecord;
  state: MatchState;
}

export function ingestBall(
  matchId: string,
  input?: Partial<BallInput>,
): Promise<IngestBallResult> {
  return serializeForMatch(matchId, async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const matchRes = await client.query<MatchDbRow>(
        `SELECT id, title, team_a, team_b, status, current_game_no, current_innings,
                current_over, legal_balls_in_over, runs, wickets, last_seq, next_seq,
                target, result, state_json
         FROM matches
         WHERE id = $1
         FOR UPDATE`,
        [matchId],
      );

      const matchRow = matchRes.rows[0];
      if (!matchRow) {
        throw new AppError(404, 'MATCH_NOT_FOUND', `Match '${matchId}' not found`);
      }

      const currentState: MatchState =
        matchRow.state_json ??
        createInitialMatchState({
          gameNo: matchRow.current_game_no,
          teamA: matchRow.team_a,
          teamB: matchRow.team_b,
        });

      const deliveryInput = input ?? generateRandomBallInput();
      const { nextState, appliedBall } = applyBall(currentState, deliveryInput);

      const nextSeq = matchRow.last_seq + 1;

      const ballRes = await client.query<BallDbRow>(
        `INSERT INTO balls (
           match_id, game_no, seq, innings, over, ball_in_over, is_legal,
           runs_batter, runs_extras, total_runs, extra_type, is_wicket,
           wicket_type, batsman, bowler
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING id, match_id, game_no, seq, innings, over, ball_in_over, is_legal,
                   runs_batter, runs_extras, total_runs, extra_type, is_wicket,
                   wicket_type, batsman, bowler, commentary, created_at`,
        [
          matchId,
          appliedBall.gameNo,
          nextSeq,
          appliedBall.innings,
          appliedBall.over,
          appliedBall.ballInOver,
          appliedBall.isLegal,
          appliedBall.runsBatter,
          appliedBall.runsExtras,
          appliedBall.totalRuns,
          appliedBall.extraType,
          appliedBall.isWicket,
          appliedBall.wicketType,
          appliedBall.batsman,
          appliedBall.bowler,
        ],
      );

      if (nextState.gameNo > currentState.gameNo) {
        await client.query(
          `UPDATE games
           SET status = 'completed', ended_at = COALESCE(ended_at, now())
           WHERE match_id = $1 AND game_no = $2`,
          [matchId, currentState.gameNo],
        );

        await client.query(
          `INSERT INTO games (match_id, game_no, status, runs, wickets, overs_completed)
           VALUES ($1, $2, 'live', $3, $4, $5)
           ON CONFLICT (match_id, game_no) DO UPDATE
             SET runs = EXCLUDED.runs,
                 wickets = EXCLUDED.wickets,
                 overs_completed = EXCLUDED.overs_completed`,
          [matchId, nextState.gameNo, nextState.runs, nextState.wickets, nextState.overs],
        );

        if (matchId === 'demo' && nextState.gameNo > 10) {
          const cutoffGameNo = nextState.gameNo - 10;
          await client.query(
            `DELETE FROM balls WHERE match_id = 'demo' AND game_no <= $1`,
            [cutoffGameNo],
          );
          await client.query(
            `DELETE FROM predictions WHERE match_id = 'demo' AND game_no <= $1`,
            [cutoffGameNo],
          );
          await client.query(
            `DELETE FROM ai_predictions WHERE match_id = 'demo' AND game_no <= $1`,
            [cutoffGameNo],
          );
          await client.query(
            `DELETE FROM games WHERE match_id = 'demo' AND game_no <= $1`,
            [cutoffGameNo],
          );
        }
      } else {
        const gameStatus = nextState.status === 'completed' ? 'completed' : 'live';
        await client.query(
          `INSERT INTO games (match_id, game_no, status, runs, wickets, overs_completed, ended_at)
           VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $3 = 'completed' THEN now() ELSE NULL END)
           ON CONFLICT (match_id, game_no) DO UPDATE
             SET status = EXCLUDED.status,
                 runs = EXCLUDED.runs,
                 wickets = EXCLUDED.wickets,
                 overs_completed = EXCLUDED.overs_completed,
                 ended_at = COALESCE(games.ended_at, EXCLUDED.ended_at)`,
          [
            matchId,
            nextState.gameNo,
            gameStatus,
            nextState.runs,
            nextState.wickets,
            nextState.overs,
          ],
        );
      }

      const updatedMatchRes = await client.query<MatchDbRow>(
        `UPDATE matches
         SET status = $2,
             current_game_no = $3,
             current_innings = $4,
             current_over = $5,
             legal_balls_in_over = $6,
             runs = $7,
             wickets = $8,
             last_seq = $9,
             next_seq = $10,
             target = $11,
             result = $12,
             state_json = $13::jsonb,
             updated_at = now()
         WHERE id = $1
         RETURNING id, title, team_a, team_b, status, current_game_no, current_innings,
                   current_over, legal_balls_in_over, runs, wickets, last_seq, next_seq,
                   target, result, state_json`,
        [
          matchId,
          nextState.status,
          nextState.gameNo,
          nextState.innings,
          nextState.overNumber,
          nextState.ballsInOver,
          nextState.runs,
          nextState.wickets,
          nextSeq,
          nextSeq + 1,
          nextState.target,
          nextState.result,
          JSON.stringify(nextState),
        ],
      );

      const overCompleted = appliedBall.isLegal && nextState.ballsInOver === 0;
      const inningsEnded =
        nextState.status === 'innings_break' || nextState.status === 'completed';
      const shouldScoreOver = overCompleted || inningsEnded;

      if (shouldScoreOver) {
        await scoreOverPredictions(
          matchId,
          appliedBall.gameNo,
          appliedBall.innings,
          appliedBall.over,
          client,
        );
        await scoreAiPredictions(
          matchId,
          appliedBall.gameNo,
          appliedBall.innings,
          appliedBall.over,
          client,
        );
      }

      await client.query('COMMIT');

      const match = toMatchSummary(updatedMatchRes.rows[0]);
      const ball = toBallRecord(ballRes.rows[0]);
      const serverTs = Date.now();

      broadcastMatchEvent(matchId, {
        type: 'ball',
        seq: ball.seq,
        matchId,
        serverTs,
        ball,
      });

      broadcastMatchEvent(matchId, {
        type: 'score',
        matchId,
        serverTs,
        match,
      });

      if (shouldScoreOver) {
        const entries = await getLeaderboard(matchId);
        broadcastMatchEvent(matchId, {
          type: 'leaderboard',
          matchId,
          serverTs: Date.now(),
          entries,
        });
      }

      // Non-blocking AI commentary, innings summary, wicket push & Beat-the-AI next-over pick.
      enqueueCommentary(matchId, ball);
      void getAiPredictionState(matchId)
        .then((aiState) => {
          if (aiState) {
            broadcastMatchEvent(matchId, {
              type: 'ai_prediction',
              matchId,
              serverTs: Date.now(),
              state: aiState,
            });
          }
        })
        .catch(() => undefined);
      if (ball.isWicket) {
        void sendWicketPushNotifications(matchId, ball).catch((err) => {
          console.error('Wicket push failed:', err);
        });
      }
      if (inningsEnded) {
        void generateInningsSummary(matchId, appliedBall.gameNo, appliedBall.innings).catch((err) => {
          console.error('Innings summary generation failed:', err);
        });
      }

      return {
        match,
        ball,
        state: nextState,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
}
