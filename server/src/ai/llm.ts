import type { ZodSchema } from 'zod';
import { env } from '../config/env.js';

export interface LlmRequest {
  systemPrompt: string;
  userPrompt: string;
  timeoutMs?: number;
  jsonMode?: boolean;
}

export type LlmClientFn = (req: LlmRequest) => Promise<string>;

const DEFAULT_TIMEOUT_MS = 5000;
const CIRCUIT_COOLDOWN_MS = 60_000;

const circuitOpenUntil: Record<'gemini' | 'groq', number> = {
  gemini: 0,
  groq: 0,
};

let testClientOverride: LlmClientFn | null = null;

export function setLlmClientForTest(client: LlmClientFn | null): void {
  testClientOverride = client;
}

export function resetLlmCircuitBreakers(): void {
  circuitOpenUntil.gemini = 0;
  circuitOpenUntil.groq = 0;
}

class ProviderRateLimitError extends Error {
  constructor(provider: string) {
    super(`${provider} rate limited (429)`);
    this.name = 'ProviderRateLimitError';
  }
}

async function callGemini(req: LlmRequest, timeoutMs: number): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    env.geminiModel,
  )}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: req.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: req.userPrompt }],
        },
      ],
      generationConfig: {
        temperature: 0.1,
        ...(req.jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    }),
  });

  if (res.status === 429) {
    throw new ProviderRateLimitError('gemini');
  }
  if (!res.ok) {
    throw new Error(`Gemini HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Gemini returned empty response');
  }
  return text.trim();
}

async function callGroq(req: LlmRequest, timeoutMs: number): Promise<string> {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.groqApiKey}`,
    },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: env.groqModel,
      temperature: 0.1,
      ...(req.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
    }),
  });

  if (res.status === 429) {
    throw new ProviderRateLimitError('groq');
  }
  if (!res.ok) {
    throw new Error(`Groq HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('Groq returned empty response');
  }
  return text.trim();
}

export async function callLlm(req: LlmRequest): Promise<string> {
  if (testClientOverride) {
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return Promise.race([
      testClientOverride(req),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('LLM request timed out')), timeoutMs),
      ),
    ]);
  }

  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = Date.now();
  const errors: string[] = [];

  if (env.geminiApiKey && now >= circuitOpenUntil.gemini) {
    try {
      return await callGemini(req, timeoutMs);
    } catch (err) {
      if (err instanceof ProviderRateLimitError) {
        circuitOpenUntil.gemini = Date.now() + CIRCUIT_COOLDOWN_MS;
      }
      errors.push(`gemini: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (env.groqApiKey && now >= circuitOpenUntil.groq) {
    try {
      return await callGroq(req, timeoutMs);
    } catch (err) {
      if (err instanceof ProviderRateLimitError) {
        circuitOpenUntil.groq = Date.now() + CIRCUIT_COOLDOWN_MS;
      }
      errors.push(`groq: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(
    errors.length > 0
      ? `All LLM providers failed (${errors.join('; ')})`
      : 'No LLM provider configured or all circuit breakers open',
  );
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

export async function callLlmJson<T>(
  req: LlmRequest,
  schema: ZodSchema<T>,
): Promise<T> {
  const raw = await callLlm({ ...req, jsonMode: true });
  const parsed = JSON.parse(extractJsonText(raw)) as unknown;
  return schema.parse(parsed);
}
