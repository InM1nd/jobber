import { describe, expect, it } from 'vitest';
import { parseJoinJob, parseJoinPage } from './join';

// The shape join.com company and job pages embed since late 2026 (checked 2026-12-03).
const island = (pageData: unknown) =>
  `<html><script type="application/json" id="island-page-data">${JSON.stringify({ pageData, intl: {} })}</script></html>`;

const item = {
  idParam: '16992216-frontend-developer-m-w-d',
  id: 16846295,
  remoteType: null,
  title: 'Frontend Developer (m/w/d)',
  createdAt: '2026-10-19T07:29:45.782Z',
  workplaceType: 'HYBRID',
  city: { cityName: 'Vienna', countryName: 'Austria' },
  employmentType: { name: 'Employee' },
  category: { name: 'Software Development' },
  occupationField: null,
  country: { iso3166: 'AT' },
};

describe('parseJoinPage', () => {
  it('maps the island-page-data job list', () => {
    const { jobs, pageCount } = parseJoinPage(
      island({ job: null, jobs: { items: [item], pagination: { page: 1, pageCount: 2, pageSize: 5, perPage: 5, total: 6 }, filters: {}, aggregations: [] }, company: { domain: 'acme' } }),
      'acme',
    );
    expect(pageCount).toBe(2);
    expect(jobs[0]).toMatchObject({
      externalId: '16846295',
      title: 'Frontend Developer (m/w/d)',
      location: 'Vienna, Austria · Hybrid',
      remote: false,
      url: 'https://join.com/companies/acme/16992216-frontend-developer-m-w-d',
      description: 'Frontend Developer (m/w/d) · Software Development · Employee · HYBRID',
    });
    expect(jobs[0].postedAt?.toISOString()).toBe('2026-10-19T07:29:45.782Z');
  });
  it('reads a company with no open jobs as an empty page', () => {
    expect(parseJoinPage(island({ jobs: { items: [], pagination: { pageCount: 0, total: 0 } } }), 'x')).toEqual({ jobs: [], pageCount: 0 });
  });
  it('returns nothing for the old __NEXT_DATA__ layout or a page without data', () => {
    expect(parseJoinPage('<html><script id="__NEXT_DATA__">{}</script></html>', 'x').jobs).toEqual([]);
    expect(parseJoinPage('<html></html>', 'x').pageCount).toBe(0);
  });
});

describe('parseJoinJob', () => {
  it('reads the description and salary from a job page', () => {
    const job = parseJoinJob(
      island({
        job: {
          ...item,
          description: '<p><strong>Your tasks</strong><br />Build React &amp; TypeScript UIs</p>',
          city: { cityName: 'Wien', countryName: 'Österreich' },
          salaryFrequency: 'PER_YEAR',
          salaryAmountFrom: { amount: 5_700_000, currency: 'EUR' },
          salaryAmountTo: { amount: 6_500_000, currency: 'EUR' },
        },
      }),
      'acme',
    );
    expect(job).toMatchObject({ externalId: '16846295', salaryMin: 57_000, salaryMax: 65_000, currency: 'EUR' });
    expect(job?.description).toBe('Your tasks\nBuild React & TypeScript UIs');
  });
  it('converts a monthly salary to 14 payments a year', () => {
    const job = parseJoinJob(island({ job: { ...item, salaryFrequency: 'PER_MONTH', salaryAmountFrom: { amount: 400_000, currency: 'EUR' } } }), 'acme');
    expect(job?.salaryMin).toBe(56_000);
  });
  it('returns null without a job', () => {
    expect(parseJoinJob(island({ job: null }), 'acme')).toBeNull();
  });
});
