import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCAL_TYPES, needsLocalFetch, parseLocalBatch } from './local-sources';

describe('local sources', () => {
  it('offers DEVjobs always and other scrapers or careers pages only when blocked', () => {
    expect(needsLocalFetch({ sourceType: 'scrape:devjobs', lastError: null }, ['scrape:devjobs'])).toBe(true);
    expect(needsLocalFetch({ sourceType: 'careers', lastError: 'careers page answered 403' }, [])).toBe(true);
    expect(needsLocalFetch({ sourceType: 'scrape:stepstone', lastError: 'stepstone: HTTP 403' }, [])).toBe(true);
    expect(needsLocalFetch({ sourceType: 'careers', lastError: 'careers page answered 404' }, [])).toBe(false);
    expect(needsLocalFetch({ sourceType: 'greenhouse', lastError: 'HTTP 403' }, [])).toBe(false);
  });

  it('fetches StepStone locally by default: it never answers Vercel', () => {
    const types = DEFAULT_LOCAL_TYPES.split(',');
    expect(types).toEqual(['scrape:devjobs', 'scrape:stepstone']);
    expect(needsLocalFetch({ sourceType: 'scrape:stepstone', lastError: 'The operation was aborted due to timeout' }, types)).toBe(true);
    expect(needsLocalFetch({ sourceType: 'scrape:karriere', lastError: null }, types)).toBe(false);
  });

  it('validates the runner batch and scrubs contact details', () => {
    const r = parseLocalBatch({ sourceId: 's1', jobs: [{ externalId: 'devjobs:1', title: 'Product Engineer', company: 'Ketryx', remote: false, description: 'Mail jobs@ketryx.com', url: 'https://devjobs.at/job/1', postedAt: '2026-12-01' }] });
    expect('error' in r).toBe(false);
    if ('error' in r) return;
    expect(r.jobs[0]).toMatchObject({ title: 'Product Engineer', description: 'Mail [email removed]' });
    expect(r.jobs[0].postedAt).toBeInstanceOf(Date);
    expect(parseLocalBatch({ sourceId: 's1', jobs: [{ externalId: 'x', title: 'T', url: 'javascript:alert(1)' }] })).toHaveProperty('error');
    expect(parseLocalBatch({ jobs: [] })).toHaveProperty('error');
  });
});
