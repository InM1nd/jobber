import { describe, expect, it } from 'vitest';
import { claudeCostUsd, sumSpend } from './cost';

describe('Claude cost estimate', () => {
  it('prices tokens per model and web searches at $10 per 1,000', () => {
    const u = { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0, searches: 0 };
    expect(claudeCostUsd({ ...u, model: 'claude-haiku-5-5' })).toBeCloseTo(0.6, 6);
    expect(claudeCostUsd({ ...u, model: 'claude-sonnet-5-5' })).toBeCloseTo(12, 6);
    expect(claudeCostUsd({ ...u, model: 'claude-opus-5-5' })).toBeCloseTo(24, 6);
    expect(claudeCostUsd({ model: 'claude-sonnet-5-5', input: 0, output: 0, cacheRead: 1_000_000, cacheWrite: 0, searches: 10 })).toBeCloseTo(0.2 + 0.1, 6);
  });
  it('sums today and this month per feature from micro-dollar rows', () => {
    const now = new Date('2026-12-03T12:00:00Z');
    const s = sumSpend([
      { day: '2026-12-03', kind: 'usd:scoring', count: 120_000 },
      { day: '2026-12-03', kind: 'usd:discovery', count: 250_000 },
      { day: '2026-12-01', kind: 'usd:writing', count: 1_000_000 },
      { day: '2026-11-30', kind: 'usd:writing', count: 9_000_000 },
      { day: '2026-12-03', kind: 'score', count: 40 },
    ], now);
    expect(s.today.total).toBeCloseTo(0.37, 6);
    expect(s.month.total).toBeCloseTo(1.37, 6);
    expect(s.month.byFeature).toMatchObject({ scoring: 0.12, writing: 1, discovery: 0.25, research: 0 });
  });
});
