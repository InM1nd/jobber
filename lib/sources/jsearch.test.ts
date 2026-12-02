import { describe, expect, it } from 'vitest';
import { jsearchParams, jsearchRotatingUrl, jsearchSourceUrl, parseJSearch, usedThisMonth, viaOf } from './jsearch';

const reply = {
  status: 'OK',
  data: [
    {
      job_id: 'abc==', job_title: 'Frontend Engineer (m/w/d)', employer_name: 'Bitpanda', job_publisher: 'LinkedIn',
      job_apply_link: 'https://www.linkedin.com/jobs/view/123', apply_options: [
        { publisher: 'LinkedIn', apply_link: 'https://www.linkedin.com/jobs/view/123', is_direct: false },
        { publisher: 'Bitpanda', apply_link: 'https://careers.bitpanda.com/jobs/42', is_direct: true },
      ],
      job_description: 'React and TypeScript.', job_is_remote: false, job_city: 'Wien', job_country: 'AT', job_location: 'Wien, Österreich',
      job_posted_at_datetime_utc: '2026-10-25T08:00:00.000Z', job_min_salary: 60000, job_max_salary: 75000, job_salary_currency: 'EUR', job_salary_period: 'YEAR',
    },
    { job_id: 'hourly', job_title: 'Contract dev', job_apply_link: 'https://indeed.com/x', job_min_salary: 40, job_salary_period: 'HOUR', job_publisher: 'Indeed' },
    { job_id: 'nolink', job_title: 'No link' },
    { nonsense: true },
  ],
};

describe('JSearch', () => {
  it('reads jobs, prefers the employer’s own apply link, keeps yearly salaries only', () => {
    const jobs = parseJSearch(reply);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({
      externalId: 'jsearch:abc==', company: 'Bitpanda', title: 'Frontend Engineer (m/w/d)', location: 'Wien, Österreich',
      url: 'https://careers.bitpanda.com/jobs/42', salaryMin: 60000, salaryMax: 75000, remote: false,
    });
    expect(viaOf(jobs[0].description)).toBe('LinkedIn');
    expect(jobs[1].salaryMin).toBeUndefined();
    expect(viaOf(jobs[1].description)).toBe('Indeed');
  });

  it('builds one source URL per user and keyword', () => {
    const url = jsearchSourceUrl('u1', 'React Developer', { city: 'Vienna', country: 'Austria', remote: true });
    const [base, frag] = url.split('#');
    const q = new URL(base).searchParams;
    expect(q.get('query')).toBe('react developer in Vienna, Austria');
    expect(q.get('country')).toBe('at');
    expect(q.get('date_posted')).toBe('week');
    expect(frag).toBe('user=u1');
  });

  it('counts requests per calendar month', () => {
    const now = new Date('2026-10-28T10:00:00Z');
    expect(usedThisMonth('2026-10:37', now)).toBe(37);
    expect(usedThisMonth('2026-09:180', now)).toBe(0);
    expect(usedThisMonth(null, now)).toBe(0);
  });

  it('without a direct option, prefers the employer\'s ATS or karriere.at over aggregators', () => {
    const [job] = parseJSearch({ data: [{
      job_id: 'agg', job_title: 'Frontend Developer', employer_name: 'Acme', job_apply_link: 'https://www.jobleads.com/at/job/1',
      apply_options: [
        { publisher: 'Jobleads', apply_link: 'https://www.jobleads.com/at/job/1', is_direct: false },
        { publisher: 'Talent.com', apply_link: 'https://at.talent.com/view?id=2', is_direct: false },
        { publisher: 'Acme', apply_link: 'https://acme.jobs.personio.de/job/3', is_direct: false },
      ],
    }] });
    expect(job.url).toBe('https://acme.jobs.personio.de/job/3');
    const [k] = parseJSearch({ data: [{ job_id: 'k', job_title: 'Dev', job_apply_link: 'https://www.jobijoba.at/x', apply_options: [{ apply_link: 'https://www.karriere.at/jobs/9' }] }] });
    expect(k.url).toBe('https://www.karriere.at/jobs/9');
  });

  it('rotates keywords daily across two slots and asks remote jobs open to the country', () => {
    const kws = ['frontend developer', 'react developer', 'product engineer', 'full stack developer'];
    const place = { city: 'Vienna', country: 'Austria' };
    const day = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 864e5);
    const asked = (slot: number, n: number) => jsearchParams(jsearchRotatingUrl('u1', kws, { index: slot, of: 2 }, place).split('#')[0], day(n)).get('query');
    const seen = new Set([0, 1].flatMap((n) => [asked(0, n), asked(1, n)]));
    expect(seen.size).toBe(4);
    expect(asked(0, 0)).toMatch(/ in Vienna, Austria$/);
    const remote = jsearchParams(jsearchRotatingUrl('u1', kws, { index: 0, of: 1, remote: true }, place).split('#')[0], day(0));
    expect(remote.get('work_from_home')).toBe('true');
    expect(remote.get('country')).toBe('at');
    expect(remote.get('query')).toMatch(/ remote$/);
    expect(jsearchRotatingUrl('u1', kws, { index: 0, of: 2 }, place).endsWith('#user=u1')).toBe(true);
  });

  it('uses a plain keyword URL as is', () => {
    const url = jsearchSourceUrl('u1', 'React Developer', { city: 'Vienna', country: 'Austria' }).split('#')[0];
    expect(jsearchParams(url).get('query')).toBe('react developer in Vienna, Austria');
  });
});
