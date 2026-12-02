import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { claude: true, claudeFails: false };
const gemini = vi.fn(async () => 'from gemini');
const claude = vi.fn(async () => {
  if (state.claudeFails) throw new (await import('./claude')).ClaudeUnavailableError('down');
  return 'from claude';
});
vi.mock('./claude', async () => {
  class ClaudeUnavailableError extends Error {}
  return { ClaudeUnavailableError, claudeFor: async () => state.claude, claude: (...a: unknown[]) => claude(...(a as [])) };
});
vi.mock('./gemini', () => ({ gemini: (...a: unknown[]) => gemini(...(a as [])) }));
vi.mock('./quota', () => ({ assertQuota: async () => {}, addUsage: async () => {} }));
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
});
