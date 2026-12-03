import { describe, expect, it } from 'vitest';
import { countryCode, datePostedFor, jsearchParams, jsearchRotatingUrl, jsearchSlotCount, jsearchSourceUrl, paceAllows, parseJSearch, usedThisMonth, viaOf } from './jsearch';
import { urlRank } from '@/lib/jobs/hosts';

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

  it('turns a bare skill keyword into a role query', () => {
    const place = { city: 'Vienna', country: 'Austria' };
    const q = (kw: string) => jsearchParams(jsearchRotatingUrl('u1', [kw], { index: 0, of: 1 }, place).split('#')[0], new Date(Date.UTC(2026, 11, 2))).get('query')!;
    expect(q('react')).toMatch(/^react developer in /);
    expect(q('next.js')).toMatch(/^next\.js developer in /);
    expect(q('frontend entwickler')).toMatch(/^frontend entwickler in /);
    expect(q('product engineer')).toMatch(/^product engineer in /);
  });

  it('rotates keywords daily across two slots and asks remote jobs open to the country', () => {
    const kws = ['frontend developer', 'react developer', 'product engineer', 'full stack developer'];
    const place = { city: 'Vienna', country: 'Austria' };
    const day = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 864e5);
    const asked = (slot: number, n: number) => jsearchParams(jsearchRotatingUrl('u1', kws, { index: slot, of: 2 }, place).split('#')[0], day(n)).get('query');
    const seen = new Set([0, 1].flatMap((n) => [asked(0, n), asked(1, n)]).map((q) => q!.replace(/ in .*$/, '')));
    expect(seen.size).toBe(4);
    expect(asked(0, 0)).toMatch(/ in (Vienna, )?Austria$/);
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

  // Shaped like the 2026-12-03 probe: /search-v2 answers {data: {jobs, cursor}}; Google lists mirror sites
  // (jobs.lilylifestyle.co.uk, jobs.womenforhire.com, at.jooble.org) first, the real boards after them.
  const probe = {
    status: 'OK',
    data: {
      cursor: 'abc',
      jobs: [
        { job_id: 'p1', job_title: 'Frontend Developer (m/w/d)', employer_name: 'Dynatrace', job_publisher: 'Lily Lifestyle', job_apply_link: 'https://jobs.lilylifestyle.co.uk/job/frontend-developer-vienna-123?utm_source=google_jobs_apply',
          apply_options: [
            { publisher: 'Lily Lifestyle', apply_link: 'https://jobs.lilylifestyle.co.uk/job/frontend-developer-vienna-123?utm_source=google_jobs_apply', is_direct: false },
            { publisher: 'LinkedIn', apply_link: 'https://at.linkedin.com/jobs/view/frontend-developer-at-dynatrace-4100', is_direct: false },
          ], job_city: 'Wien', job_country: 'AT' },
        { job_id: 'p2', job_title: 'React Engineer', employer_name: 'Storyblok', job_publisher: 'Women For Hire', job_apply_link: 'https://jobs.womenforhire.com/job/react-engineer-555',
          apply_options: [
            { publisher: 'Women For Hire', apply_link: 'https://jobs.womenforhire.com/job/react-engineer-555', is_direct: false },
            { publisher: 'StepStone', apply_link: 'https://www.stepstone.at/stellenangebote--React-Engineer-Wien-Storyblok--1010-inline.html', is_direct: false },
          ], job_city: 'Linz' },
        { job_id: 'p3', job_title: 'Full Stack Developer', employer_name: 'Ketryx', job_publisher: 'Jooble', job_apply_link: 'https://at.jooble.org/jdp/-777',
          apply_options: [{ publisher: 'Jooble', apply_link: 'https://at.jooble.org/jdp/-777' }, { publisher: 'DEVjobs.at', apply_link: 'https://devjobs.at/job/73e8bad7db41405889541f7886151b0b' }] },
        { job_id: 'p4', job_title: 'Web Developer', employer_name: 'Kleinfirma', job_publisher: 'Jooble', job_apply_link: 'https://at.jooble.org/jdp/-888' },
        ...Array.from({ length: 6 }, (_, i) => ({ job_id: `l${i}`, job_title: `Software Engineer ${i}`, employer_name: `Firma ${i}`, job_publisher: 'LinkedIn', job_apply_link: `https://at.linkedin.com/jobs/view/${9000 + i}` })),
      ],
    },
  };

  it('keeps every posting of a probe-shaped reply and prefers a real board over mirror sites', () => {
    const jobs = parseJSearch(probe);
    expect(jobs).toHaveLength(10);
    expect(jobs.map((j) => j.url)).toEqual(expect.arrayContaining([
      'https://at.linkedin.com/jobs/view/frontend-developer-at-dynatrace-4100',
      'https://www.stepstone.at/stellenangebote--React-Engineer-Wien-Storyblok--1010-inline.html',
      'https://devjobs.at/job/73e8bad7db41405889541f7886151b0b',
    ]));
    // A mirror is the only link: the posting stays, with that link.
    expect(jobs.find((j) => j.externalId === 'jsearch:p4')?.url).toBe('https://at.jooble.org/jdp/-888');
    // Before: an unknown mirror host ranked as "the employer's own site" (2) and beat LinkedIn (1).
    expect(urlRank('https://jobs.lilylifestyle.co.uk/job/1')).toBe(0);
    expect(urlRank('https://at.jooble.org/jdp/-1')).toBe(0);
    expect(urlRank('https://at.linkedin.com/jobs/view/1')).toBe(1);
  });

  it('spreads the monthly requests evenly', () => {
    const dec = (d: number) => new Date(Date.UTC(2026, 11, d, 9));
    expect(paceAllows(0, 180, dec(1))).toBe(true);
    expect(paceAllows(6, 180, dec(1))).toBe(false); // ceil(180 × 1/31) = 6 by the end of day 1
    expect(paceAllows(5, 180, dec(1))).toBe(true);
    expect(paceAllows(5, 180, dec(1), 2)).toBe(false);
    expect(paceAllows(170, 180, dec(30))).toBe(true);
    expect(paceAllows(179, 180, dec(31))).toBe(true);
    expect(paceAllows(180, 180, dec(31))).toBe(false);
    // Five fetches a day for a whole month always fit.
    expect(Array.from({ length: 31 }, (_, i) => i + 1).every((d) => paceAllows((d - 1) * 5 + 4, 180, dec(d)))).toBe(true);
  });

  it('sizes the keyword slots from the monthly limit unless JSEARCH_KEYWORDS sets them', () => {
    expect(jsearchSlotCount(7, true, undefined, 180, 1)).toBe(4);
    expect(jsearchSlotCount(7, false, undefined, 180, 1)).toBe(5);
    expect(jsearchSlotCount(7, true, undefined, 100, 1)).toBe(2);
    expect(jsearchSlotCount(7, true, undefined, 180, 2)).toBe(1);
    expect(jsearchSlotCount(3, true, undefined, 10_000, 1)).toBe(3);
    expect(jsearchSlotCount(7, true, '2', 180, 1)).toBe(2);
    expect(jsearchSlotCount(0, true, undefined, 180, 1)).toBe(0);
  });

  it('matches date_posted to how often a keyword comes round, alternates city and country, cleans keywords', () => {
    expect(datePostedFor(2)).toBe('week');
    expect(datePostedFor(7)).toBe('week');
    expect(datePostedFor(8)).toBe('month');
    const kws = ['frontend engineer', 'product designer + frontend', 'design engineer', 'full stack engineer', 'frontend developer', 'full-stack developer', 'product engineer'];
    const place = { city: 'Vienna', country: 'Austria' };
    const url = (i: number, of: number) => jsearchRotatingUrl('u1', kws, { index: i, of }, place).split('#')[0];
    expect(new URL(url(0, 4)).searchParams.has('date_posted')).toBe(false);
    const day = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 864e5);
    const all = Array.from({ length: 14 }, (_, n) => [0, 1, 2, 3].map((i) => jsearchParams(url(i, 4), day(n)))).flat();
    expect(new Set(all.map((p) => p.get('date_posted')))).toEqual(new Set(['week']));
    const queries = all.map((p) => p.get('query')!);
    expect(queries).toContain('frontend engineer in Vienna, Austria');
    expect(queries).toContain('frontend engineer in Austria');
    expect(queries.some((q) => q.includes('+'))).toBe(false);
    expect(queries).toContain('product designer frontend in Austria');
    const remote = jsearchParams(jsearchRotatingUrl('u1', kws, { index: 0, of: 1, remote: true }, place).split('#')[0], day(0));
    expect(remote.get('date_posted')).toBe('week');
    expect(countryCode('Austria')).toBe('at');
    expect(countryCode('Österreich')).toBe('at');
    expect(countryCode('AT')).toBe('at');
    expect(countryCode('Narnia')).toBe('');
  });
});
