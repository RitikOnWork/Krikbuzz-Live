import type { BallInput, ExtraType, MatchState } from '@krikbuzz/shared';

export const FICTIONAL_TEAM_A = 'Mumbai Mavericks';
export const FICTIONAL_TEAM_B = 'Bengaluru Blazers';

export const FICTIONAL_PLAYERS_A = [
  'Aarav Sharma',
  'Rohan Verma',
  'Kabir Nair',
  'Devansh Patel',
  'Ishaan Rao',
  'Siddharth Iyer',
  'Vikramaditya Joshi',
  'Kunal Kulkarni',
  'Pranav Deshmukh',
  'Arjun Malhotra',
  'Nikhil Menon',
];

export const FICTIONAL_PLAYERS_B = [
  'Vivaan Reddy',
  'Aditya Hegde',
  'Karthik Gowda',
  'Reyansh Bhat',
  'Tanmay Shetty',
  'Harshvardhan Kamath',
  'Yashwant Acharya',
  'Varun Pai',
  'Surya Prakash',
  'Deepak Shenoy',
  'Manish Alva',
];

export interface AppliedBall {
  gameNo: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  totalRuns: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: string | null;
  batsman: string;
  bowler: string;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) {
    return 0;
  }
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

function initBatterStats(lineup: string[]) {
  return {
    [lineup[0]]: { runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
    [lineup[1]]: { runs: 0, balls: 0, fours: 0, sixes: 0, out: false },
  };
}

export function createInitialMatchState(options?: {
  gameNo?: number;
  teamA?: string;
  teamB?: string;
  teamAPlayers?: string[];
  teamBPlayers?: string[];
  maxOvers?: number;
  maxWickets?: number;
}): MatchState {
  const teamA = options?.teamA ?? FICTIONAL_TEAM_A;
  const teamB = options?.teamB ?? FICTIONAL_TEAM_B;
  const teamAPlayers = options?.teamAPlayers ?? FICTIONAL_PLAYERS_A;
  const teamBPlayers = options?.teamBPlayers ?? FICTIONAL_PLAYERS_B;
  const maxOvers = options?.maxOvers ?? 20;
  const maxWickets = options?.maxWickets ?? 10;
  const gameNo = options?.gameNo ?? 1;

  const initialBowler = teamBPlayers[6] ?? teamBPlayers[teamBPlayers.length - 1];

  return {
    format: 'T20',
    maxOvers,
    maxWickets,
    gameNo,
    innings: 1,
    teamA,
    teamB,
    teamAPlayers,
    teamBPlayers,
    battingTeam: teamA,
    bowlingTeam: teamB,
    battingLineup: teamAPlayers,
    bowlingLineup: teamBPlayers,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: 0,
    ballsInOver: 0,
    overNumber: 1,
    runRate: 0,
    target: null,
    result: null,
    status: 'live',
    striker: teamAPlayers[0],
    nonStriker: teamAPlayers[1],
    bowler: initialBowler,
    nextBatsmanIndex: 2,
    nextBowlerIndex: 7,
    batterStats: initBatterStats(teamAPlayers),
    bowlerStats: {
      [initialBowler]: { runs: 0, legalBalls: 0, wickets: 0 },
    },
  };
}

export function startSecondInnings(state: MatchState): MatchState {
  const battingLineup = state.teamBPlayers;
  const bowlingLineup = state.teamAPlayers;
  const initialBowler = bowlingLineup[6] ?? bowlingLineup[bowlingLineup.length - 1];

  return {
    ...state,
    innings: 2,
    battingTeam: state.teamB,
    bowlingTeam: state.teamA,
    battingLineup,
    bowlingLineup,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: 0,
    ballsInOver: 0,
    overNumber: 1,
    runRate: 0,
    status: 'live',
    striker: battingLineup[0],
    nonStriker: battingLineup[1],
    bowler: initialBowler,
    nextBatsmanIndex: 2,
    nextBowlerIndex: 7,
    batterStats: initBatterStats(battingLineup),
    bowlerStats: {
      [initialBowler]: { runs: 0, legalBalls: 0, wickets: 0 },
    },
  };
}

export function startNextGame(state: MatchState): MatchState {
  return createInitialMatchState({
    gameNo: state.gameNo + 1,
    teamA: state.teamA,
    teamB: state.teamB,
    teamAPlayers: state.teamAPlayers,
    teamBPlayers: state.teamBPlayers,
    maxOvers: state.maxOvers,
    maxWickets: state.maxWickets,
  });
}

function getNextBowler(bowlingLineup: string[], nextBowlerIndex: number): {
  bowler: string;
  nextIndex: number;
} {
  const poolStart = Math.min(6, Math.max(0, bowlingLineup.length - 5));
  const bowlers = bowlingLineup.slice(poolStart);
  const idx = nextBowlerIndex % bowlers.length;
  return {
    bowler: bowlers[idx],
    nextIndex: nextBowlerIndex + 1,
  };
}

export function applyBall(
  prevState: MatchState,
  rawInput: Partial<BallInput>,
): { nextState: MatchState; appliedBall: AppliedBall } {
  let s: MatchState = prevState;
  if (s.status === 'completed') {
    s = startNextGame(s);
  } else if (s.status === 'innings_break') {
    s = startSecondInnings(s);
  }

  const extraType: ExtraType | null = rawInput.extraType ?? null;
  const isLegal = extraType !== 'wide' && extraType !== 'noball';

  let runsBatter = 0;
  let runsExtras = 0;
  let shouldSwapStrike = false;

  if (extraType === 'wide') {
    runsExtras = Math.max(1, rawInput.runsExtras ?? 1);
    shouldSwapStrike = (runsExtras - 1) % 2 === 1;
  } else if (extraType === 'noball') {
    runsBatter = rawInput.runsBatter ?? 0;
    runsExtras = Math.max(1, rawInput.runsExtras ?? 1);
    shouldSwapStrike = runsBatter % 2 === 1;
  } else if (extraType === 'bye' || extraType === 'legbye') {
    runsExtras = Math.max(1, rawInput.runsExtras ?? 1);
    shouldSwapStrike = runsExtras % 2 === 1;
  } else {
    runsBatter = rawInput.runsBatter ?? 0;
    shouldSwapStrike = runsBatter % 2 === 1;
  }

  const totalRuns = runsBatter + runsExtras;
  const deliveryOver = Math.floor(s.legalBalls / 6) + 1;
  const newLegalBalls = isLegal ? s.legalBalls + 1 : s.legalBalls;
  const ballInOver = isLegal ? (s.legalBalls % 6) + 1 : s.legalBalls % 6;

  const overs = Math.floor(newLegalBalls / 6);
  const ballsInOver = newLegalBalls % 6;
  const overCompleted = isLegal && newLegalBalls > 0 && newLegalBalls % 6 === 0;

  const strikerAtDelivery = s.striker;
  const bowlerAtDelivery = s.bowler;

  const isWicket = Boolean(rawInput.isWicket);
  const wicketType = isWicket ? (rawInput.wicketType ?? 'caught') : null;

  const newRuns = s.runs + totalRuns;
  const newWickets = isWicket ? Math.min(s.maxWickets, s.wickets + 1) : s.wickets;

  const batterStats = { ...s.batterStats };
  const curBatter = batterStats[strikerAtDelivery] ?? {
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    out: false,
  };
  batterStats[strikerAtDelivery] = {
    runs: curBatter.runs + runsBatter,
    balls: curBatter.balls + (extraType === 'wide' ? 0 : 1),
    fours: curBatter.fours + (runsBatter === 4 ? 1 : 0),
    sixes: curBatter.sixes + (runsBatter === 6 ? 1 : 0),
    out: curBatter.out || isWicket,
  };

  const bowlerStats = { ...s.bowlerStats };
  const curBowler = bowlerStats[bowlerAtDelivery] ?? {
    runs: 0,
    legalBalls: 0,
    wickets: 0,
  };
  const bowlerRunsConceded =
    extraType === 'bye' || extraType === 'legbye' ? 0 : totalRuns;
  bowlerStats[bowlerAtDelivery] = {
    runs: curBowler.runs + bowlerRunsConceded,
    legalBalls: curBowler.legalBalls + (isLegal ? 1 : 0),
    wickets: curBowler.wickets + (isWicket ? 1 : 0),
  };

  let striker = s.striker;
  let nonStriker = s.nonStriker;
  let nextBatsmanIndex = s.nextBatsmanIndex;

  if (isWicket && newWickets < s.maxWickets && nextBatsmanIndex < s.battingLineup.length) {
    striker = s.battingLineup[nextBatsmanIndex];
    nextBatsmanIndex += 1;
    if (!batterStats[striker]) {
      batterStats[striker] = { runs: 0, balls: 0, fours: 0, sixes: 0, out: false };
    }
  }

  if (shouldSwapStrike) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  let status: MatchState['status'] = 'live';
  let target = s.target;
  let result = s.result;
  let bowler = s.bowler;
  let nextBowlerIndex = s.nextBowlerIndex;

  const maxBalls = s.maxOvers * 6;

  if (s.innings === 1) {
    if (newWickets >= s.maxWickets || newLegalBalls >= maxBalls) {
      status = 'innings_break';
      target = newRuns + 1;
    }
  } else {
    const chaseCompleted = target !== null && newRuns >= target;
    const inningsEnded = newWickets >= s.maxWickets || newLegalBalls >= maxBalls;

    if (chaseCompleted) {
      status = 'completed';
      result = `${s.battingTeam} won by ${s.maxWickets - newWickets} wickets`;
    } else if (inningsEnded) {
      status = 'completed';
      if (target !== null && newRuns === target - 1) {
        result = 'Match tied';
      } else if (target !== null) {
        result = `${s.bowlingTeam} won by ${target - 1 - newRuns} runs`;
      }
    }
  }

  if (overCompleted && status === 'live') {
    [striker, nonStriker] = [nonStriker, striker];
    const rotated = getNextBowler(s.bowlingLineup, nextBowlerIndex);
    bowler = rotated.bowler;
    nextBowlerIndex = rotated.nextIndex;
    if (!bowlerStats[bowler]) {
      bowlerStats[bowler] = { runs: 0, legalBalls: 0, wickets: 0 };
    }
  }

  const overNumber = Math.min(s.maxOvers, overs + 1);

  const nextState: MatchState = {
    ...s,
    runs: newRuns,
    wickets: newWickets,
    legalBalls: newLegalBalls,
    overs,
    ballsInOver,
    overNumber,
    runRate: computeRunRate(newRuns, newLegalBalls),
    target,
    result,
    status,
    striker,
    nonStriker,
    bowler,
    nextBatsmanIndex,
    nextBowlerIndex,
    batterStats,
    bowlerStats,
  };

  const appliedBall: AppliedBall = {
    gameNo: s.gameNo,
    innings: s.innings,
    over: deliveryOver,
    ballInOver,
    isLegal,
    runsBatter,
    runsExtras,
    totalRuns,
    extraType,
    isWicket,
    wicketType,
    batsman: strikerAtDelivery,
    bowler: bowlerAtDelivery,
  };

  return { nextState, appliedBall };
}

export function generateRandomBallInput(rng: () => number = Math.random): BallInput {
  const roll = rng();
  if (roll < 0.32) return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: false };
  if (roll < 0.66) return { runsBatter: 1, runsExtras: 0, extraType: null, isWicket: false };
  if (roll < 0.76) return { runsBatter: 2, runsExtras: 0, extraType: null, isWicket: false };
  if (roll < 0.78) return { runsBatter: 3, runsExtras: 0, extraType: null, isWicket: false };
  if (roll < 0.89) return { runsBatter: 4, runsExtras: 0, extraType: null, isWicket: false };
  if (roll < 0.94) return { runsBatter: 6, runsExtras: 0, extraType: null, isWicket: false };
  if (roll < 0.97) return { runsBatter: 0, runsExtras: 1, extraType: 'wide', isWicket: false };
  if (roll < 0.98) return { runsBatter: 0, runsExtras: 1, extraType: 'noball', isWicket: false };
  return { runsBatter: 0, runsExtras: 0, extraType: null, isWicket: true, wicketType: 'caught' };
}
