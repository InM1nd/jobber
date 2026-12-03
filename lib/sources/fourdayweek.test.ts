import { describe, expect, it } from 'vitest';
import { fourDayWeekLocation, parseFourDayWeek } from './fourdayweek';
import { viaOf } from './via';
import { locationTier } from '@/lib/jobs/prefilter';

// Trimmed from https://4dayweek.io/api/v2/jobs?country=Austria (2026-12-03).
const reply = {
  data: [
    {
      id: 'a1', title: 'Senior Fullstack Software Engineer', description: 'Build React and TypeScript apps.',
      url: 'https://4dayweek.io/job/senior-fullstack-at-prewave-1', schedule_type: '4_day_week', hours_per_week_min: 32, hours_per_week_max: 32,
      work_arrangement: 'hybrid', locations: [{ city: 'Vienna', country: 'Austria', continent: 'Europe', is_primary: true }],
      salary_min: 7_000_000, salary_max: 8_500_000, salary_currency: 'EUR', salary_period: 'year',
      stack: [{ name: 'React' }, { name: 'TypeScript' }], tools: [], posted_at: '2026-11-23T16:58:25Z', company: { name: 'Prewave' },
    },
    {
      id: 'a2', title: 'Staff Forward Deployed Engineer, EMEA', description: '', url: 'https://4dayweek.io/job/x-2', work_arrangement: 'remote',
      locations: [{ country: 'Ireland', continent: 'Europe' }, { country: 'Austria', continent: 'Europe' }], company: { name: 'GitLab' },
    },
    { id: 'a3', title: 'Storage Platform Engineer', url: 'https://4dayweek.io/job/x-3', work_arrangement: 'remote', company: { name: 'Supabase' } },
    { id: 'a4', title: 'Backend Engineer', url: 'https://4dayweek.io/job/x-4', work_arrangement: 'remote', locations: [{ country: 'Germany' }, { country: 'Poland' }], company: { name: 'Acme' } },
  ],
  has_more: false,
};

const owner = { location: 'Vienna, Austria', openTo: ['city', 'country', 'remote'] } as never;

describe('4dayweek.io', () => {
  it('maps jobs with schedule, stack, salary in cents and the credit line', () => {
    const [j] = parseFourDayWeek(reply, 'Austria');
    expect(j).toMatchObject({
      externalId: '4dw:a1', company: 'Prewave', location: 'Vienna, Austria · Hybrid', remote: false,
      salaryMin: 70_000, salaryMax: 85_000, currency: 'EUR', url: 'https://4dayweek.io/job/senior-fullstack-at-prewave-1',
    });
    expect(j.description).toContain('Schedule: 4-day week, 32 h/week');
    expect(j.description).toContain('Stack: React, TypeScript');
    expect(viaOf(j.description)).toBe('4dayweek.io');
  });
  it('puts the searched country first in a remote restriction, plain "Remote" when open anywhere', () => {
    const jobs = parseFourDayWeek(reply, 'Austria');
    expect(jobs[1].location).toBe('Remote (Austria, Ireland)');
    expect(jobs[2].location).toBe('Remote');
    expect(fourDayWeekLocation('remote', [{ continent: 'Europe' }])).toBe('Remote (Europe)');
  });
  it('lets the pre-filter keep remote roles open to Austria and drop the rest', () => {
    const jobs = parseFourDayWeek(reply, 'Austria');
    expect(locationTier(owner, jobs[0] as never).tier).toBe('city');
    expect(locationTier(owner, jobs[1] as never).tier).toBe('remote');
    expect(locationTier(owner, jobs[2] as never).tier).toBe('remote');
    expect(locationTier(owner, jobs[3] as never).tier).toBe('other');
  });
});
