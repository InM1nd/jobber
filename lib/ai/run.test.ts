import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { claude: true, claudeFails: false };
const gemini = vi.fn(async () => 'from gemini');
const claude = vi.fn(async (_p?: string, o?: { onUsage?: (u: object) => void }) => {
  o?.onUsage?.({ model: 'claude-haiku-5-5', input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, searches: 0 });
  if (state.claudeFails) throw new (await import('./claude')).ClaudeUnavailableError('down');
  return 'from claude';
});
const addSpend = vi.fn(async () => {});
vi.mock('./cost', async (orig) => ({ ...(await orig<typeof import('./cost')>()), addSpend: (...a: unknown[]) => addSpend(...(a as [])) }));
vi.mock('./claude', async () => {
  class ClaudeUnavailableError extends Error {}
  return { ClaudeUnavailableError, claudeAccess: async (id: string) => (state.claude ? { own: id === 'byo', ...(id === 'byo' ? { apiKey: 'k' } : {}) } : null), claude: (...a: unknown[]) => claude(...(a as [string, object])) };
});
vi.mock('./gemini', () => ({ gemini: (...a: unknown[]) => gemini(...(a as [])) }));
const assertQuota = vi.fn(async () => {});
vi.mock('./quota', () => ({ assertQuota: (...a: unknown[]) => assertQuota(...(a as [])), addUsage: async () => {} }));
vi.mock('./budget', () => ({ takeShared: async () => {} }));
vi.mock('@/lib/data/keys', () => ({ getGeminiKey: async () => null }));

import { runAi } from './run';

beforeEach(() => {
  state.claude = true;
  state.claudeFails = false;
  gemini.mockClear();
  claude.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('runAi', () => {
  it('sends the owner to Claude: scoring on the score model, writing on the write model', async () => {
    expect(await runAi('owner', 'score', 'p', { tier: 'lite', system: 's', maxTokens: 900, schema: { type: 'object' } })).toBe('from claude');
    expect(claude).toHaveBeenCalledWith('p', expect.objectContaining({ purpose: 'score', system: 's', maxTokens: 900, schema: { type: 'object' }, moreEffort: false }));
    await runAi('owner', 'write', 'p', { tier: 'smart' });
    expect(claude).toHaveBeenLastCalledWith('p', expect.objectContaining({ purpose: 'write' }));
    expect(gemini).not.toHaveBeenCalled();
  });
  it('falls back to Gemini when Claude is unavailable, and keeps everyone else on Gemini', async () => {
    state.claudeFails = true;
    expect(await runAi('owner', 'score', 'p', { tier: 'lite' })).toBe('from gemini');
    state.claude = false;
    expect(await runAi('user', 'write', 'p', { tier: 'smart', schema: { type: 'object' }, webSearch: 3 })).toBe('from gemini');
    expect(gemini).toHaveBeenLastCalledWith('p', expect.not.objectContaining({ schema: expect.anything() }));
  });
  it('requireClaude never falls back', async () => {
    state.claudeFails = true;
    await expect(runAi('owner', 'write', 'p', { tier: 'smart', requireClaude: true })).rejects.toThrow('down');
    state.claude = false;
    await expect(runAi('user', 'write', 'p', { tier: 'smart', requireClaude: true })).rejects.toThrow();
    expect(gemini).not.toHaveBeenCalled();
  });
  it('a user\'s own Anthropic key goes to Claude with that key and the own-key quota', async () => {
    assertQuota.mockClear();
    await runAi('byo', 'write', 'p', { tier: 'smart' });
    expect(claude).toHaveBeenLastCalledWith('p', expect.objectContaining({ access: { own: true, apiKey: 'k' } }));
    expect(assertQuota).toHaveBeenCalledWith('byo', 'write', true);
    assertQuota.mockClear();
    await runAi('owner', 'write', 'p', { tier: 'smart' });
    expect(assertQuota).not.toHaveBeenCalled();
  });
  it('records the estimated Claude spend per feature, also when the call fails', async () => {
    addSpend.mockClear();
    await runAi('owner', 'score', 'p', { tier: 'lite' });
    expect(addSpend).toHaveBeenLastCalledWith('owner', 'scoring', 0.1);
    await runAi('owner', 'write', 'p', { tier: 'smart', feature: 'research' });
    expect(addSpend).toHaveBeenLastCalledWith('owner', 'research', 0.1);
    state.claudeFails = true;
    await runAi('owner', 'write', 'p', { tier: 'smart' });
    expect(addSpend).toHaveBeenLastCalledWith('owner', 'writing', 0.1);
  });
});
