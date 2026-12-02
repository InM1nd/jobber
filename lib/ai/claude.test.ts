import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';

const upsert = vi.fn(async () => ({}));
vi.mock('@/lib/db/prisma', () => ({ getPrisma: () => ({ cronJob: { upsert, findUnique: async () => null } }) }));
vi.mock('./quota', () => ({ isUnlimited: async (id: string) => id === 'owner' }));
const ownKeys: Record<string, string> = { byo: 'sk-ant-own' };
vi.mock('@/lib/data/keys', () => ({ getAnthropicKey: async (id: string) => ownKeys[id] ?? null }));

import { checkAnthropicKey, claude, claudeAccess, claudeEffort, claudeFor, claudeModel, ClaudeUnavailableError, setClaudeClient } from './claude';

type Msg = Partial<Anthropic.Beta.BetaMessage>;
const msg = (over: Msg = {}): Msg => ({
  model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_details: null,
  content: [{ type: 'text', text: '{"results":[]}', citations: null } as Anthropic.Beta.BetaTextBlock],
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } as Anthropic.Beta.BetaUsage,
  ...over,
});
function fake(replies: Array<Msg | Error>) {
  const calls: any[] = [];
  const stream = vi.fn((params: any) => {
    calls.push(structuredClone(params));
    const next = replies.shift()!;
    return { finalMessage: async () => { if (next instanceof Error) throw next; return next; } };
  });
  setClaudeClient({ beta: { messages: { stream } } } as unknown as Anthropic);
  return calls;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  upsert.mockClear();
});
afterEach(() => {
  setClaudeClient(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('claude', () => {
  it('scores on Haiku with low effort, structured output, roomy max_tokens and no sampling params', async () => {
    const calls = fake([msg()]);
    const schema = { type: 'object', additionalProperties: false, required: [], properties: {} };
    expect(await claude('jobs', { purpose: 'score', system: 'rubric', maxTokens: 5680, schema })).toBe('{"results":[]}');
    const p = calls[0];
    expect(p.model).toBe('claude-haiku-5-5');
    expect(p.max_tokens).toBe(16_000);
    expect(p.output_config).toEqual({ effort: 'low', format: { type: 'json_schema', schema } });
    expect(p).not.toHaveProperty('temperature');
    expect(p).not.toHaveProperty('top_p');
    expect(p).not.toHaveProperty('thinking');
    expect(p).not.toHaveProperty('fallbacks'); // Haiku has no server-side fallback
  });

  it('writes on Sonnet with medium effort, the server-side refusal fallback and web search when asked', async () => {
    const calls = fake([msg({ model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Dear team', citations: null } as Anthropic.Beta.BetaTextBlock] })]);
    expect(await claude('letter', { purpose: 'write', webSearch: 5 })).toBe('Dear team');
    expect(calls[0]).toMatchObject({ model: 'claude-sonnet-5-5', output_config: { effort: 'medium' }, fallbacks: 'default', betas: ['server-side-fallback-2026-07-01'] });
    expect(calls[0].tools).toEqual([{ type: 'web_search_20260209', name: 'web_search', max_uses: 5 }]);
  });

  it('continues a paused server-tool turn', async () => {
    const calls = fake([msg({ stop_reason: 'pause_turn', content: [] }), msg({ content: [{ type: 'text', text: 'done', citations: null } as Anthropic.Beta.BetaTextBlock] })]);
    expect(await claude('research', { purpose: 'write', webSearch: 3 })).toBe('done');
    expect(calls).toHaveLength(2);
    expect(calls[1].messages.at(-1).role).toBe('assistant');
  });

  it('turns refusals, truncated JSON and API errors into ClaudeUnavailableError; billing errors pause Claude', async () => {
    fake([msg({ stop_reason: 'refusal' })]);
    await expect(claude('x', { purpose: 'write' })).rejects.toBeInstanceOf(ClaudeUnavailableError);
    fake([msg({ stop_reason: 'max_tokens' })]);
    await expect(claude('x', { purpose: 'score', schema: {} })).rejects.toBeInstanceOf(ClaudeUnavailableError);
    fake([new Anthropic.BadRequestError(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }, 'Your credit balance is too low', new Headers())]);
    await expect(claude('x', { purpose: 'score' })).rejects.toBeInstanceOf(ClaudeUnavailableError);
    expect(upsert).toHaveBeenCalledTimes(1);
    fake([new Anthropic.InternalServerError(529, undefined, 'overloaded', new Headers())]);
    await expect(claude('x', { purpose: 'score' })).rejects.toBeInstanceOf(ClaudeUnavailableError);
    fake([new TypeError('bug')]);
    await expect(claude('x', { purpose: 'score' })).rejects.toBeInstanceOf(TypeError);
  });

  it('reads models and effort from env', () => {
    vi.stubEnv('CLAUDE_MODEL_SCORE', 'claude-sonnet-5-5');
    vi.stubEnv('CLAUDE_EFFORT_WRITE', 'high');
    expect(claudeModel('score')).toBe('claude-sonnet-5-5');
    expect(claudeModel('write')).toBe('claude-sonnet-5-5');
    expect(claudeEffort('write')).toBe('high');
    expect(claudeEffort('score', 1)).toBe('medium');
    vi.stubEnv('CLAUDE_EFFORT_SCORE', 'bogus');
    expect(claudeEffort('score')).toBe('low');
  });

  it('runs on a user\'s own key, else the owner\'s env key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect(await claudeFor('owner')).toBe(false);
    expect(await claudeAccess('byo')).toEqual({ apiKey: 'sk-ant-own', own: true, pauseFor: 'byo' });
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test');
    expect(await claudeAccess('owner')).toEqual({ own: false });
    expect(await claudeFor('someone')).toBe(false);
  });

  it('checks a key with models.list', async () => {
    const list = vi.fn(async () => ({ data: [] }));
    setClaudeClient({ models: { list } } as unknown as Anthropic);
    expect(await checkAnthropicKey('sk-ant-x')).toBe(true);
    list.mockRejectedValueOnce(new Error('401'));
    expect(await checkAnthropicKey('sk-ant-x')).toBe(false);
  });
});
