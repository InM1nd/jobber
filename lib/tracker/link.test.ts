import { describe, expect, it } from 'vitest';
import { filterTracked, trackerVerdict, type TrackerApp } from './link';

const app = (company: string, role: string, status: string, extra: Partial<TrackerApp> = {}): TrackerApp => ({ company, role, status, url: null, updatedAt: new Date('2026-10-14T09:00:00Z'), ...extra });
const row = (id: string, company: string, title: string, url = `https://example.com/${id}`) => ({ id, job: { url, title, company, source: { company: 'Board' } } });

describe('trackerVerdict', () => {
  it('hides the same company + exact role in any status, also skip and rejected', () => {
    for (const status of ['rejected', 'skip', 'to_apply', 'applied']) {
      expect(trackerVerdict([app('Rankscale GmbH', 'Frontend Engineer (m/w/d)', status)], { url: 'https://jobs.ashbyhq.com/rankscale/1', title: 'Frontend Engineer', company: 'Rankscale' }).hide).toBe(true);
    }
  });
  it('hides a close role only when it was already sent', () => {
    const job = { url: 'https://x.com/1', title: 'Senior Frontend Engineer, Growth', company: 'PostHog' };
    expect(trackerVerdict([app('PostHog', 'Senior Frontend Engineer', 'applied')], job).hide).toBe(true);
    expect(trackerVerdict([app('PostHog', 'Senior Frontend Engineer', 'to_apply')], job)).toEqual({ hide: false, note: 'in tracker: to apply 14.10' });
  });
  it('keeps another role at the same company visible with a note', () => {
    expect(trackerVerdict([app('Maze', 'Product Designer', 'rejected')], { url: 'https://x.com/2', title: 'Frontend Engineer', company: 'Maze' })).toEqual({ hide: false, note: 'in tracker: rejected 14.10' });
    expect(trackerVerdict([app('Maze', 'Product Designer', 'rejected')], { url: 'https://x.com/3', title: 'Frontend Engineer', company: 'Ashby' })).toEqual({ hide: false, note: null });
  });
});

describe('filterTracked', () => {
  it('hides every board copy of a tracked job and collapses the rest', () => {
    const rows = [
      row('a', 'Restate', 'Frontend Engineer (m/f/x)', 'https://www.jobleads.com/1'),
      row('b', 'Restate GmbH', 'Frontend Engineer – Remote', 'https://jobs.ashbyhq.com/restate/1'),
      row('c', 'Polar', 'Product Engineer', 'https://jobicy.com/jobs/9'),
      row('d', 'Polar', 'Product Engineer', 'https://jobs.ashbyhq.com/polar/9'),
      row('e', 'Restate', 'Developer Advocate'),
    ];
    const out = filterTracked([app('Restate', 'Frontend Engineer', 'rejected')], rows);
    expect(out.map((r) => [r.id, r.trackerNote])).toEqual([['d', null], ['e', 'in tracker: rejected 14.10']]);
  });
});
