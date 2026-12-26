import { describe, expect, it } from 'vitest';
import {
  applyBall,
  computeRunRate,
  createInitialMatchState,
} from '../server/src/engine/cricket.js';

describe('Pure Cricket Ball Engine', () => {
  it('computes run rate as runs * 6 / legal balls and 0 when none', () => {
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(5, 0)).toBe(0);
    expect(computeRunRate(15, 12)).toBe(7.5);
    expect(computeRunRate(10, 6)).toBe(10);
  });

  it('handles wide on the last ball of an over without ending the over', () => {
    let state = createInitialMatchState({ maxOvers: 2, maxWickets: 10 });
    for (let i = 0; i < 5; i += 1) {
      ({ nextState: state } = applyBall(state, { runsBatter: 0 }));
    }

    expect(state.overs).toBe(0);
    expect(state.ballsInOver).toBe(5);
    expect(state.legalBalls).toBe(5);

    const strikerBeforeWide = state.striker;
    const bowlerBeforeWide = state.bowler;

    const wideRes = applyBall(state, { extraType: 'wide', runsExtras: 1 });
    state = wideRes.nextState;

    expect(wideRes.appliedBall.isLegal).toBe(false);
    expect(wideRes.appliedBall.totalRuns).toBe(1);
    expect(state.runs).toBe(1);
    expect(state.legalBalls).toBe(5);
    expect(state.overs).toBe(0);
    expect(state.ballsInOver).toBe(5);
    expect(state.striker).toBe(strikerBeforeWide);
    expect(state.bowler).toBe(bowlerBeforeWide);

    const sixthLegal = applyBall(state, { runsBatter: 2 });
    state = sixthLegal.nextState;

    expect(sixthLegal.appliedBall.isLegal).toBe(true);
    expect(state.legalBalls).toBe(6);
    expect(state.overs).toBe(1);
    expect(state.ballsInOver).toBe(0);
    expect(state.runs).toBe(3);
    // Over-end strike rotation: previous striker is now non-striker
    expect(state.nonStriker).toBe(strikerBeforeWide);
    expect(state.bowler).not.toBe(bowlerBeforeWide);
  });

  it('handles no-ball runs without counting a legal ball and rotates strike on odd bat runs', () => {
    const initial = createInitialMatchState();
    const strikerBefore = initial.striker;
    const nonStrikerBefore = initial.nonStriker;

    // Boundary 4 off a no-ball -> 5 total runs, 0 legal balls, strike stays
    const nbFour = applyBall(initial, { extraType: 'noball', runsBatter: 4 });
    expect(nbFour.appliedBall.isLegal).toBe(false);
    expect(nbFour.appliedBall.runsBatter).toBe(4);
    expect(nbFour.appliedBall.runsExtras).toBe(1);
    expect(nbFour.appliedBall.totalRuns).toBe(5);
    expect(nbFour.nextState.runs).toBe(5);
    expect(nbFour.nextState.legalBalls).toBe(0);
    expect(nbFour.nextState.runRate).toBe(0);
    expect(nbFour.nextState.striker).toBe(strikerBefore);

    // 1 run off a no-ball -> 2 total runs, strike rotates
    const nbSingle = applyBall(nbFour.nextState, { extraType: 'noball', runsBatter: 1 });
    expect(nbSingle.nextState.runs).toBe(7);
    expect(nbSingle.nextState.legalBalls).toBe(0);
    expect(nbSingle.nextState.striker).toBe(nonStrikerBefore);
    expect(nbSingle.nextState.nonStriker).toBe(strikerBefore);
  });

  it('handles all out in innings 1 and innings 2', () => {
    let state = createInitialMatchState({ maxOvers: 5, maxWickets: 2 });
    ({ nextState: state } = applyBall(state, { runsBatter: 6 }));
    ({ nextState: state } = applyBall(state, { isWicket: true }));
    expect(state.wickets).toBe(1);
    expect(state.status).toBe('live');

    // 2nd wicket -> all out in innings 1 -> innings break, target = 7
    ({ nextState: state } = applyBall(state, { isWicket: true }));
    expect(state.wickets).toBe(2);
    expect(state.status).toBe('innings_break');
    expect(state.target).toBe(7);

    // Innings 2: 2 wickets for 4 runs -> all out -> Team A wins by 2 runs
    ({ nextState: state } = applyBall(state, { runsBatter: 4 }));
    expect(state.innings).toBe(2);
    expect(state.runs).toBe(4);
    ({ nextState: state } = applyBall(state, { isWicket: true }));
    ({ nextState: state } = applyBall(state, { isWicket: true }));

    expect(state.status).toBe('completed');
    expect(state.wickets).toBe(2);
    expect(state.result).toBe(`${state.teamA} won by 2 runs`);
  });

  it('completes chase mid-over in innings 2', () => {
    let state = createInitialMatchState({ maxOvers: 1, maxWickets: 10 });
    // Innings 1: 6 dot balls + 4 on 1st ball -> total 10 runs, target 11
    ({ nextState: state } = applyBall(state, { runsBatter: 4 }));
    ({ nextState: state } = applyBall(state, { runsBatter: 6 }));
    for (let i = 0; i < 4; i += 1) {
      ({ nextState: state } = applyBall(state, { runsBatter: 0 }));
    }
    expect(state.status).toBe('innings_break');
    expect(state.target).toBe(11);

    // Innings 2: 6 + 6 in 2 balls -> chase completed mid-over (0.2 overs)
    ({ nextState: state } = applyBall(state, { runsBatter: 6 }));
    expect(state.status).toBe('live');
    ({ nextState: state } = applyBall(state, { runsBatter: 6 }));

    expect(state.status).toBe('completed');
    expect(state.runs).toBe(12);
    expect(state.overs).toBe(0);
    expect(state.ballsInOver).toBe(2);
    expect(state.result).toBe(`${state.teamB} won by 10 wickets`);
  });

  it('handles innings break and transitions cleanly to innings 2', () => {
    let state = createInitialMatchState({ maxOvers: 1, maxWickets: 10 });
    for (let i = 0; i < 6; i += 1) {
      ({ nextState: state } = applyBall(state, { runsBatter: 1 }));
    }

    expect(state.innings).toBe(1);
    expect(state.status).toBe('innings_break');
    expect(state.runs).toBe(6);
    expect(state.target).toBe(7);

    const nextInningsBall = applyBall(state, { runsBatter: 2 });
    expect(nextInningsBall.appliedBall.innings).toBe(2);
    expect(nextInningsBall.nextState.innings).toBe(2);
    expect(nextInningsBall.nextState.status).toBe('live');
    expect(nextInningsBall.nextState.battingTeam).toBe(state.teamB);
    expect(nextInningsBall.nextState.runs).toBe(2);
    expect(nextInningsBall.nextState.legalBalls).toBe(1);
    expect(nextInningsBall.nextState.target).toBe(7);
  });

  it('restarts loop with incremented gameNo after match completion', () => {
    let state = createInitialMatchState({ gameNo: 1, maxOvers: 1, maxWickets: 1 });
    // Innings 1: wicket -> target 1
    ({ nextState: state } = applyBall(state, { isWicket: true }));
    expect(state.status).toBe('innings_break');
    expect(state.target).toBe(1);

    // Innings 2: 4 runs -> chase completed
    ({ nextState: state } = applyBall(state, { runsBatter: 4 }));
    expect(state.status).toBe('completed');
    expect(state.gameNo).toBe(1);

    // Next ball starts gameNo 2
    const restarted = applyBall(state, { runsBatter: 1 });
    expect(restarted.appliedBall.gameNo).toBe(2);
    expect(restarted.appliedBall.innings).toBe(1);
    expect(restarted.nextState.gameNo).toBe(2);
    expect(restarted.nextState.innings).toBe(1);
    expect(restarted.nextState.status).toBe('live');
    expect(restarted.nextState.target).toBeNull();
    expect(restarted.nextState.result).toBeNull();
    expect(restarted.nextState.runs).toBe(1);
    expect(restarted.nextState.wickets).toBe(0);
  });
});
