import { beforeEach, describe, expect, it, vi } from 'vitest';
import { safeFetchText } from '@/lib/net/safe-fetch';
import { extractJobFromUrl } from './add-by-link';

vi.mock('@/lib/net/safe-fetch', () => ({ safeFetchText: vi.fn(), UnsafeUrlError: class extends Error {} }));
const apiJob = {
  id: 'target', title: 'Product Engineer', location: 'Paris', isRemote: true,
  address: { postalAddress: { addressCountry: 'France' } },
  secondaryLocations: [{ address: { postalAddress: { addressCountry: 'Austria' } } }],
  descriptionHtml: '<p>Work from anywhere. Experience with React, TypeScript, Python, FastAPI, or similar technologies.</p>',
};
const url = new URL('https://jobs.ashbyhq.com/The-Flex/target?utm_source=test');
const page = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Fallback role', hiringOrganization: { name: 'Flex' }, description: 'Work with React and TypeScript building product features. '.repeat(4) })}</script>`;
const response = (text: string, ok = true) => ({ text, ok, status: ok ? 200 : 500, url: '' });
beforeEach(() => vi.resetAllMocks());

describe('Ashby add by link', () => {
  it('finds the requested ID and keeps API secondary locations', async () => {
    vi.mocked(safeFetchText).mockResolvedValue(response(JSON.stringify({ jobs: [{ ...apiJob, id: 'other' }, apiJob] })));
    expect(await extractJobFromUrl('u', url)).toMatchObject({ title: 'Product Engineer', company: 'The Flex', remote: true, location: 'Remote (France, Austria)' });
    expect(safeFetchText).toHaveBeenCalledWith('https://api.ashbyhq.com/posting-api/job-board/The-Flex', { timeoutMs: 8000 });
    expect(safeFetchText).toHaveBeenCalledTimes(1);
  });
  it.each(['error', 'http', 'json', 'missing'])('falls back to page extraction on %s', async (kind) => {
    const mock = vi.mocked(safeFetchText);
    if (kind === 'error') mock.mockRejectedValueOnce(new Error('offline'));
    else mock.mockResolvedValueOnce(response(kind === 'json' ? 'invalid' : '{"jobs":[]}', kind !== 'http'));
    mock.mockResolvedValueOnce(response(page));
    expect(await extractJobFromUrl('u', url)).toMatchObject({ title: 'Fallback role', company: 'Flex' });
  });
  it('uses page extraction directly for other hosts', async () => {
    vi.mocked(safeFetchText).mockResolvedValue(response(page));
    await extractJobFromUrl('u', new URL('https://example.com/jobs/target'));
    expect(safeFetchText).toHaveBeenCalledTimes(1);
  });
});
