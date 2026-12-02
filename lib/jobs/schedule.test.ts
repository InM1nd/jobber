import { describe, expect, it } from 'vitest';
import { dueAfterMs, planRun } from './schedule';
import { countToday } from './cron-lock';

describe('planRun', () => {
  it('puts never-fetched first, oldest next, one StepStone at the front', () => {
    const s = (id: string, t: string, at: string | null) => ({ id, sourceType: t, lastFetchedAt: at ? new Date(at) : null });
    const out = planRun([
      s('a', 'greenhouse', '2026-10-10'),
      s('b', 'ashby', null),
      s('st1', 'scrape:stepstone', '2026-10-12'),
      s('st2', 'scrape:stepstone', '2026-10-11'),
      s('c', 'join', '2026-10-01'),
    ]);
    expect(out.map((x) => x.id)).toEqual(['st2', 'b', 'c', 'a']);
  });
});

describe('fetch cadence', () => {
  it('refetches sources older than the per-run threshold, 4 h by default, 1-48 h', () => {
    expect(dueAfterMs(null, undefined)).toBe(4 * 3600e3);
    expect(dueAfterMs('3', '6')).toBe(3 * 3600e3);
    expect(dueAfterMs(null, '6')).toBe(6 * 3600e3);
    expect(dueAfterMs('0.1', undefined)).toBe(3600e3);
    expect(dueAfterMs('500', undefined)).toBe(48 * 3600e3);
    expect(dueAfterMs('abc', undefined)).toBe(4 * 3600e3);
  });
  it('counts runs per UTC day', () => {
    const now = new Date('2026-12-02T10:00:00Z');
    expect(countToday('2026-12-02:2', now)).toBe(2);
    expect(countToday('2026-12-01:3', now)).toBe(0);
    expect(countToday(null, now)).toBe(0);
  });
});
