import { z } from 'zod';

export const UserRoleSchema = z.enum(['fan', 'admin']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const SignupBodySchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().trim().min(1, 'Name is required').max(100),
});
export type SignupBody = z.infer<typeof SignupBodySchema>;

export const LoginBodySchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});
export type LoginBody = z.infer<typeof LoginBodySchema>;

export const PublicUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  role: UserRoleSchema,
  createdAt: z.string(),
});
export type PublicUser = z.infer<typeof PublicUserSchema>;

export const AuthResponseSchema = z.object({
  token: z.string(),
  user: PublicUserSchema,
});
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const ExtraTypeSchema = z.enum(['wide', 'noball', 'bye', 'legbye']);
export type ExtraType = z.infer<typeof ExtraTypeSchema>;

export const BallInputSchema = z.object({
  runsBatter: z.number().int().min(0).max(6).default(0),
  runsExtras: z.number().int().min(0).max(6).default(0),
  extraType: ExtraTypeSchema.nullable().default(null),
  isWicket: z.boolean().default(false),
  wicketType: z.string().nullable().optional(),
});
export type BallInput = z.infer<typeof BallInputSchema>;

export const BallRecordSchema = z.object({
  id: z.number().int(),
  matchId: z.string(),
  gameNo: z.number().int(),
  seq: z.number().int(),
  innings: z.number().int(),
  over: z.number().int(),
  ballInOver: z.number().int(),
  isLegal: z.boolean(),
  runsBatter: z.number().int(),
  runsExtras: z.number().int(),
  totalRuns: z.number().int(),
  extraType: ExtraTypeSchema.nullable(),
  isWicket: z.boolean(),
  wicketType: z.string().nullable(),
  batsman: z.string(),
  bowler: z.string(),
  commentary: z.string().nullable(),
  createdAt: z.string(),
});
export type BallRecord = z.infer<typeof BallRecordSchema>;

export interface BatterStat {
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
}

export interface BowlerStat {
  runs: number;
  legalBalls: number;
  wickets: number;
}

export interface MatchState {
  format: 'T20';
  maxOvers: number;
  maxWickets: number;
  gameNo: number;
  innings: 1 | 2;
  teamA: string;
  teamB: string;
  teamAPlayers: string[];
  teamBPlayers: string[];
  battingTeam: string;
  bowlingTeam: string;
  battingLineup: string[];
  bowlingLineup: string[];
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: number;
  ballsInOver: number;
  overNumber: number;
  runRate: number;
  target: number | null;
  result: string | null;
  status: 'live' | 'innings_break' | 'completed';
  striker: string;
  nonStriker: string;
  bowler: string;
  nextBatsmanIndex: number;
  nextBowlerIndex: number;
  batterStats: Record<string, BatterStat>;
  bowlerStats: Record<string, BowlerStat>;
}

export const MatchSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  teamA: z.string(),
  teamB: z.string(),
  status: z.enum(['live', 'innings_break', 'completed']),
  currentGameNo: z.number().int(),
  currentInnings: z.number().int(),
  currentOver: z.number().int(),
  legalBallsInOver: z.number().int(),
  runs: z.number().int(),
  wickets: z.number().int(),
  lastSeq: z.number().int(),
  nextSeq: z.number().int(),
  target: z.number().int().nullable(),
  result: z.string().nullable(),
});
export type MatchSummary = z.infer<typeof MatchSummarySchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorSchema>;

export const PredictionBucketSchema = z.enum(['0-5', '6-10', '11+']);
export type PredictionBucket = z.infer<typeof PredictionBucketSchema>;

export const PredictionBodySchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(20),
  bucket: PredictionBucketSchema,
});
export type PredictionBody = z.infer<typeof PredictionBodySchema>;

export const LeaderboardEntrySchema = z.object({
  rank: z.number().int(),
  userId: z.string().uuid(),
  name: z.string(),
  points: z.number().int(),
  correctCount: z.number().int(),
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;

export const ChatBodySchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message must be at least 1 character')
    .max(300, 'Message must be at most 300 characters'),
});
export type ChatBody = z.infer<typeof ChatBodySchema>;

export const ChatMessageSchema = z.object({
  id: z.number().int(),
  matchId: z.string(),
  userId: z.string().uuid(),
  userName: z.string(),
  text: z.string(),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const AskBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, 'Question cannot be empty')
    .max(300, 'Question must be at most 300 characters'),
});
export type AskBody = z.infer<typeof AskBodySchema>;

export const CatchupResponseSchema = z.object({
  summary: z.string(),
  missedBalls: z.number().int(),
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  cached: z.boolean(),
});
export type CatchupResponse = z.infer<typeof CatchupResponseSchema>;

export const AiPredictionRecordSchema = z.object({
  matchId: z.string(),
  gameNo: z.number().int(),
  innings: z.number().int(),
  over: z.number().int(),
  bucket: PredictionBucketSchema,
  confidences: z.object({
    '0-5': z.number().int(),
    '6-10': z.number().int(),
    '11+': z.number().int(),
  }),
  reason: z.string(),
  points: z.number().int().nullable(),
  actualRuns: z.number().int().nullable(),
});
export type AiPredictionRecord = z.infer<typeof AiPredictionRecordSchema>;

export const AiPredictionStateSchema = z.object({
  current: AiPredictionRecordSchema.nullable(),
  lastSettled: AiPredictionRecordSchema.nullable(),
  aiTotalPoints: z.number().int(),
});
export type AiPredictionState = z.infer<typeof AiPredictionStateSchema>;

export type WsEvent =
  | {
      type: 'ball';
      seq: number;
      matchId: string;
      serverTs: number;
      ball: BallRecord;
    }
  | {
      type: 'commentary';
      matchId: string;
      seq: number;
      text: string;
      serverTs: number;
    }
  | {
      type: 'score';
      matchId: string;
      serverTs: number;
      match: MatchSummary;
    }
  | {
      type: 'chat';
      matchId: string;
      serverTs: number;
      message: ChatMessage;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      serverTs: number;
      entries: LeaderboardEntry[];
    }
  | {
      type: 'ai_prediction';
      matchId: string;
      serverTs: number;
      state: AiPredictionState;
    };
