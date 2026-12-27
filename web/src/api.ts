import type {
  AiPredictionState,
  AuthResponse,
  BallRecord,
  CatchupResponse,
  ChatMessage,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PublicUser,
} from '@krikbuzz/shared';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const TOKEN_KEY = 'krikbuzz_token';
const USER_KEY = 'krikbuzz_user';

export function loadStoredAuth(): { token: string; user: PublicUser } | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const rawUser = localStorage.getItem(USER_KEY);
    if (!token || !rawUser) return null;
    return { token, user: JSON.parse(rawUser) as PublicUser };
  } catch {
    return null;
  }
}

export function saveStoredAuth(auth: AuthResponse | null): void {
  if (!auth) {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    return;
  }
  localStorage.setItem(TOKEN_KEY, auth.token);
  localStorage.setItem(USER_KEY, JSON.stringify(auth.user));
}

function friendlyErrorMessage(status: number, serverMessage?: string): string {
  if (status === 401) {
    return serverMessage || 'Please log in to perform this action.';
  }
  if (status === 409) {
    return serverMessage || 'This action conflicts with the current match state.';
  }
  if (status === 422) {
    return serverMessage || 'Your message was blocked by chat moderation.';
  }
  if (status === 429) {
    return serverMessage || 'Too many requests. Please wait a few seconds and try again.';
  }
  return serverMessage || `Request failed (${status}).`;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: { code?: string; message?: string };
  };

  if (!res.ok) {
    const code = data.error?.code ?? `HTTP_${res.status}`;
    const message = friendlyErrorMessage(res.status, data.error?.message);
    throw new ApiError(res.status, code, message);
  }

  return data as T;
}

export async function fetchMatches(): Promise<MatchSummary[]> {
  const data = await requestJson<{ matches: MatchSummary[] }>('/api/matches');
  return data.matches;
}

export async function fetchBalls(matchId: string, since = 0): Promise<BallRecord[]> {
  const data = await requestJson<{ balls: BallRecord[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`,
  );
  return data.balls;
}

export async function signupUser(
  email: string,
  password: string,
  name: string,
): Promise<AuthResponse> {
  return requestJson<AuthResponse>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password, name }),
  });
}

export async function loginUser(email: string, password: string): Promise<AuthResponse> {
  return requestJson<AuthResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function submitPrediction(
  matchId: string,
  token: string,
  payload: { innings: number; over: number; bucket: PredictionBucket },
): Promise<void> {
  await requestJson(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

export async function fetchLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const data = await requestJson<{ leaderboard: LeaderboardEntry[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
  );
  return data.leaderboard;
}

export async function fetchChatHistory(matchId: string): Promise<ChatMessage[]> {
  const data = await requestJson<{ messages: ChatMessage[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat?limit=50`,
  );
  return data.messages;
}

export async function postChatMessage(
  matchId: string,
  token: string,
  text: string,
): Promise<ChatMessage> {
  const data = await requestJson<{ message: ChatMessage }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ text }),
    },
  );
  return data.message;
}

export async function askMatchQuestion(
  matchId: string,
  token: string,
  question: string,
): Promise<string> {
  const data = await requestJson<{ answer: string }>(
    `/api/matches/${encodeURIComponent(matchId)}/ask`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ question }),
    },
  );
  return data.answer;
}

export async function fetchVapidPublicKey(): Promise<string | null> {
  const data = await requestJson<{ publicKey: string | null }>('/api/push/vapid-public-key');
  return data.publicKey;
}

export async function subscribeWicketPush(
  matchId: string,
  token: string,
  subscription: PushSubscriptionJSON,
): Promise<void> {
  await requestJson('/api/push/subscribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ matchId, subscription }),
  });
}

export async function unsubscribeWicketPush(token: string, endpoint: string): Promise<void> {
  await requestJson('/api/push/unsubscribe', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ endpoint }),
  });
}

export async function fetchCatchup(matchId: string, since: number): Promise<CatchupResponse> {
  return requestJson<CatchupResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/catchup?since=${since}`,
  );
}

export async function fetchAiPrediction(matchId: string): Promise<AiPredictionState> {
  return requestJson<AiPredictionState>(
    `/api/matches/${encodeURIComponent(matchId)}/ai-prediction`,
  );
}
