import { describe, expect, it } from 'vitest';
import { isCrossSiteWrite } from './csrf';

const base = { method: 'POST', path: '/api/profile', origin: 'https://jobber.example', host: 'jobber.example', fetchSite: 'same-origin' };

describe('isCrossSiteWrite', () => {
  it('allows same-origin writes and reads from anywhere', () => {
    expect(isCrossSiteWrite(base)).toBe(false);
    expect(isCrossSiteWrite({ ...base, method: 'GET', origin: 'https://evil.example' })).toBe(false);
  });
  it('blocks writes from another origin, a null origin, or a cross-site fetch without Origin', () => {
    expect(isCrossSiteWrite({ ...base, origin: 'https://evil.example' })).toBe(true);
    expect(isCrossSiteWrite({ ...base, origin: 'https://jobber.example.evil.example' })).toBe(true);
    expect(isCrossSiteWrite({ ...base, origin: 'null' })).toBe(true);
    expect(isCrossSiteWrite({ ...base, origin: null, fetchSite: 'cross-site' })).toBe(true);
    expect(isCrossSiteWrite({ ...base, method: 'DELETE', path: '/api/cvs/1', origin: 'https://evil.example' })).toBe(true);
  });
  it('lets token-authenticated routes through', () => {
    for (const path of ['/api/telegram', '/api/cron/fetch-jobs', '/api/agent/jobs', '/api/mcp', '/api/mcp/tok']) {
      expect(isCrossSiteWrite({ ...base, path, origin: 'https://claude.ai' })).toBe(false);
    }
    expect(isCrossSiteWrite({ ...base, path: '/api/telegramx', origin: 'https://evil.example' })).toBe(true);
  });
});
