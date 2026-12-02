import Anthropic from '@anthropic-ai/sdk';
import { getPrisma } from '@/lib/db/prisma';
import { isUnlimited } from './quota';
import { getAnthropicKey } from '@/lib/data/keys';

/**
 * Claude for users who added their own Anthropic key in Settings, and for the owner (OWNER_TELEGRAM_ID) with
 * ANTHROPIC_API_KEY. Everyone else stays on Gemini.
 * runAi (lib/ai/run.ts) is the only caller; features never import this file.
 *
 * - Scoring and parsing use CLAUDE_MODEL_SCORE (default Haiku 5.5, effort low); writing uses
 *   CLAUDE_MODEL_WRITE (default Sonnet 5.5, effort medium). No temperature/top_p: current models reject them.
 * - Thinking is adaptive and its tokens count against max_tokens, so max_tokens is generous and the call
 *   streams (finalMessage) to stay clear of HTTP timeouts.
 * - JSON comes from structured outputs (output_config.format) when the caller passes a schema.
 * - Spend control is the hard limit set in the Anthropic Console. Any API error (billing, auth, rate limit,
 *   overload, network) and refusals throw ClaudeUnavailableError, and runAi falls back to Gemini; billing and
 *   auth errors also pause Claude for an hour (CronJob "claude-backoff"), 429 for a minute.
 */

export type ClaudePurpose = 'score' | 'write';
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export const claudeModel = (purpose: ClaudePurpose) =>
  (purpose === 'score' ? process.env.CLAUDE_MODEL_SCORE : process.env.CLAUDE_MODEL_WRITE)?.trim() || (purpose === 'score' ? 'claude-haiku-5-5' : 'claude-sonnet-5-5');

export function claudeEffort(purpose: ClaudePurpose, bump = 0): Effort {
  const raw = (purpose === 'score' ? process.env.CLAUDE_EFFORT_SCORE : process.env.CLAUDE_EFFORT_WRITE)?.trim().toLowerCase();
  const base = EFFORTS.indexOf((raw as Effort) || (purpose === 'score' ? 'low' : 'medium'));
  return EFFORTS[Math.min(EFFORTS.length - 1, Math.max(0, (base < 0 ? (purpose === 'score' ? 0 : 1) : base) + bump))];
}

/** Models that accept the server-side refusal fallback (`fallbacks: "default"`); Haiku has none. */
const HAS_SERVER_FALLBACK = /^claude-(sonnet-5-5|opus-5-5|opus-5|fable-5-[12])$/;

export class ClaudeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaudeUnavailableError';
  }
}

const BACKOFF_ROW = 'claude-backoff';
/** The pause row for a key: the shared env key, or one user's own key. */
const backoffRow = (userId?: string) => (userId ? `${BACKOFF_ROW}:${userId}` : BACKOFF_ROW);
let testClient: Anthropic | null = null;
const clients = new Map<string, Anthropic>();
function client(apiKey?: string) {
  if (testClient) return testClient;
  const id = apiKey || 'env';
  if (!clients.has(id)) clients.set(id, new Anthropic({ maxRetries: 1, ...(apiKey ? { apiKey } : {}) }));
  return clients.get(id)!;
}

/** Test hook: swap the SDK client. */
export function setClaudeClient(c: Anthropic | null) {
  testClient = c;
}

/** Whose Claude a user runs on: their own key (Settings), else the owner's ANTHROPIC_API_KEY. */
export interface ClaudeAccess {
  /** The user's own key; undefined = the env key. */
  apiKey?: string;
  own: boolean;
  /** Pause row owner for billing/auth errors. */
  pauseFor?: string;
}

async function paused(row: string) {
  const r = await getPrisma().cronJob.findUnique({ where: { name: row } }).catch(() => null);
  return Boolean(r?.lastRunAt && r.lastRunAt > new Date());
}

/** Claude for this user now, or null: their own key, else the owner with ANTHROPIC_API_KEY; not while that key is paused. */
export async function claudeAccess(userId: string): Promise<ClaudeAccess | null> {
  const own = await getAnthropicKey(userId).catch(() => null);
  if (own) return (await paused(backoffRow(userId))) ? null : { apiKey: own, own: true, pauseFor: userId };
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  if (!(await isUnlimited(userId))) return null;
  return (await paused(backoffRow())) ? null : { own: false };
}

/** Whether this user's AI work goes to Claude now (see claudeAccess). */
export async function claudeFor(userId: string): Promise<boolean> {
  return Boolean(await claudeAccess(userId));
}

/** Checks a key with a free call (models.list); never stores or logs it. */
export async function checkAnthropicKey(apiKey: string): Promise<boolean> {
  try {
    await (testClient ?? new Anthropic({ apiKey, maxRetries: 0, timeout: 10_000 })).models.list({ limit: 1 });
    return true;
  } catch {
    return false;
  }
}

async function pause(ms: number, reason: string, userId?: string) {
  const until = new Date(Date.now() + ms);
  const name = backoffRow(userId);
  await getPrisma()
    .cronJob.upsert({
      where: { name },
      create: { name, lastRunAt: until, lastStatus: 'backoff', lastError: reason.slice(0, 300) },
      update: { lastRunAt: until, lastStatus: 'backoff', lastError: reason.slice(0, 300) },
    })
    .catch(() => {});
}

export interface ClaudeOptions {
  purpose: ClaudePurpose;
  system?: string;
  /** What the Gemini call would have asked for; Claude gets at least 16k because thinking shares the budget. */
  maxTokens?: number;
  /** JSON schema for structured output (every object needs additionalProperties: false). */
  schema?: Record<string, unknown>;
  /** Allow the web search server tool, up to this many searches. */
  webSearch?: number;
  /** One level more effort than the purpose's default (the score "second look"). */
  moreEffort?: boolean;
  /** For the usage log line. */
  label?: string;
  /** From claudeAccess: the user's own key (else the env key). */
  access?: ClaudeAccess;
  /** Token and search counts per request, for callers that log a cost (discovery). */
  onUsage?: (u: ClaudeUsage) => void;
}

export interface ClaudeUsage {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  searches: number;
}

/** One Claude request; returns the final text (JSON text when a schema was given). */
export async function claude(prompt: string, opts: ClaudeOptions): Promise<string> {
  const model = claudeModel(opts.purpose);
  const serverFallback = HAS_SERVER_FALLBACK.test(model);
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: prompt }];
  const params = {
    model,
    max_tokens: Math.min(64_000, Math.max(16_000, 2 * (opts.maxTokens ?? 0))),
    ...(opts.system ? { system: opts.system } : {}),
    output_config: {
      effort: claudeEffort(opts.purpose, opts.moreEffort ? 1 : 0),
      ...(opts.schema ? { format: { type: 'json_schema' as const, schema: opts.schema } } : {}),
    },
    ...(opts.webSearch ? { tools: [{ type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: opts.webSearch }] } : {}),
    ...(serverFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  };
  try {
    let text = '';
    // A server tool (web search) may pause a long turn; send the partial answer back to let it continue.
    for (let turn = 0; turn < 4; turn++) {
      const msg = await client(opts.access?.apiKey).beta.messages.stream({ ...params, messages }).finalMessage();
      const u = msg.usage;
      console.log(
        `claude ${opts.label || opts.purpose} model=${msg.model} in=${u.input_tokens} out=${u.output_tokens} cache_read=${u.cache_read_input_tokens ?? 0} cache_write=${u.cache_creation_input_tokens ?? 0} searches=${u.server_tool_use?.web_search_requests ?? 0} stop=${msg.stop_reason}`,
      );
      opts.onUsage?.({ model: msg.model, input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, searches: u.server_tool_use?.web_search_requests ?? 0 });
      if (msg.stop_reason === 'refusal') throw new ClaudeUnavailableError(`Claude declined (${msg.stop_details?.category ?? 'refusal'})`);
      text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      if (msg.stop_reason !== 'pause_turn') {
        if (msg.stop_reason === 'max_tokens' && opts.schema) throw new ClaudeUnavailableError('Claude ran out of tokens before finishing the JSON');
        return text;
      }
      messages.push({ role: 'assistant', content: msg.content });
    }
    return text;
  } catch (e) {
    if (e instanceof ClaudeUnavailableError) throw e;
    if (e instanceof Anthropic.APIError) {
      const status = e.status;
      // Billing ("credit balance", spend limit), auth and permission problems won't fix themselves within minutes.
      const billing = e instanceof Anthropic.BadRequestError && /credit|billing|spend|limit/i.test(e.message);
      if (status === 401 || status === 403 || billing) await pause(60 * 60_000, `${status}: ${e.message}`, opts.access?.pauseFor);
      else if (status === 429) await pause(60_000, `429: ${e.message}`, opts.access?.pauseFor);
      console.warn(`claude ${opts.label || opts.purpose} failed (${status ?? 'network'}): ${e.message.slice(0, 200)}`);
      throw new ClaudeUnavailableError(`Claude unavailable (${status ?? 'network'})`);
    }
    throw e;
  }
}
