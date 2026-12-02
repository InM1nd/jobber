import { describe, expect, it } from 'vitest';
import { collapseDuplicates, hiringCompany, jobUrlKey, makeDedupeKey } from './dedupe';
import { urlRank } from './hosts';

describe('dedupe keys', () => {
  it('treats punctuation and case as the same vacancy', () => {
    const left = makeDedupeKey('Bitpanda', 'Front-end Engineer', 'Vienna, Austria');
    const right = makeDedupeKey('bitpanda', 'Front end Engineer', 'vienna austria');
    expect(left).toBe(right);
  });

  it('keeps a different title', () => {
    expect(makeDedupeKey('Bitpanda', 'Backend Engineer', 'Vienna')).not.toBe(
      makeDedupeKey('Bitpanda', 'Frontend Engineer', 'Vienna'),
    );
  });
});

describe('link dedupe', () => {
  it('drops tracking params and www, keeps the posting path', () => {
    expect(jobUrlKey('https://www.acme.com/jobs/123-frontend?utm_source=jobicy&gclid=x')).toBe(jobUrlKey('https://acme.com/jobs/123-frontend/'));
    expect(jobUrlKey('https://acme.com/jobs/123?id=5')).not.toBe(jobUrlKey('https://acme.com/jobs/123?id=6'));
  });
  it('ignores links that are not one posting', () => {
    expect(jobUrlKey('https://acme.com/careers')).toBeNull();
    expect(jobUrlKey('https://news.ycombinator.com/item?id=1', 'hackernews')).toBeNull();
    expect(jobUrlKey('https://board.example/search?q=react')).toBeNull();
    expect(jobUrlKey('not a url')).toBeNull();
  });
  it('treats accents as the same company', () => {
    expect(makeDedupeKey('Café Zürich GmbH', 'Frontend Engineer', 'Wien')).toBe(makeDedupeKey('cafe zurich', 'Frontend Engineer', 'Wien'));
  });
});

describe('dedupe keys across boards (real duplicates from the owner\'s matches)', () => {
  it('BOC: Group vs Products & Services AG, gender markers, Wien/Vienna/postcode', () => {
    const a = makeDedupeKey('BOC Group', '(Junior) Frontend Developer with UI/UX Focus (m/w/d)', 'Wien');
    const b = makeDedupeKey('BOC Products & Services AG', '(Junior) Frontend Developer with UI/UX Focus', '1010 Wien');
    const c = makeDedupeKey('BOC Products & Services AG', '(Junior) Frontend Developer with UI/UX Focus (all genders)', 'Vienna, Austria');
    expect(b).toBe(a);
    expect(c).toBe(a);
  });
  it('Formunauts: title tails with place, remote and gender without parentheses', () => {
    const a = makeDedupeKey('Formunauts GmbH', 'Senior Frontend Developer (m/w/d) – Wien', 'Wien');
    const b = makeDedupeKey('Formunauts', 'Senior Frontend Developer m/f/x | Remote', 'Vienna');
    const c = makeDedupeKey('formunauts', 'Senior Frontend Developer - Vienna (Hybrid)', 'Wien, Österreich');
    expect(b).toBe(a);
    expect(c).toBe(a);
  });
  it('CHECK24: company name as a title tail, Österreich in the company', () => {
    const a = makeDedupeKey('CHECK24 Vergleichsportal GmbH', 'Frontend Developer (w/m/d) – CHECK24 Vergleichsportal', 'Wien');
    const b = makeDedupeKey('CHECK24 Vergleichsportal Österreich GmbH', 'Frontend Developer', 'Wien');
    expect(b).toBe(a);
  });
  it('Canonical: the same title stays one job; a different stack tail stays a different job', () => {
    expect(makeDedupeKey('Canonical', 'Web Engineer - JS, TS, Flutter', 'Remote')).toBe(makeDedupeKey('Canonical Ltd', 'Web Engineer - JS, TS, Flutter', 'Remote'));
    expect(makeDedupeKey('Canonical', 'Web Engineer - Python', 'Remote')).not.toBe(makeDedupeKey('Canonical', 'Web Engineer - JS, TS, Flutter', 'Remote'));
  });
  it('keeps seniority and real title words', () => {
    expect(makeDedupeKey('Acme', 'Senior Frontend Engineer', 'Wien')).not.toBe(makeDedupeKey('Acme', 'Frontend Engineer', 'Wien'));
    expect(makeDedupeKey('Acme', 'Frontend Engineer - React', 'Wien')).not.toBe(makeDedupeKey('Acme', 'Frontend Engineer', 'Wien'));
  });
});


describe('collapseDuplicates', () => {
  const view = (r: { url: string; company: string; title: string }) => r;
  it('keeps one row per vacancy, preferring the ATS link, in the place of the best-scored copy', () => {
    const rows = [
      { id: 'a', url: 'https://www.jobsinaustria.at/job/1', company: 'BOC Group', title: '(Junior) Frontend Developer with UI/UX Focus (m/w/d)' },
      { id: 'x', url: 'https://acme.com/jobs/9', company: 'Acme', title: 'Frontend Engineer' },
      { id: 'b', url: 'https://www.karriere.at/jobs/777', company: 'BOC Products & Services AG', title: '(Junior) Frontend Developer with UI/UX Focus' },
      { id: 'c', url: 'https://boc.jobs.personio.de/job/5', company: 'BOC Products & Services AG', title: '(Junior) Frontend Developer with UI/UX Focus (all genders)' },
      { id: 'd', url: 'https://jobicy.com/jobs/1-web-engineer', company: 'Canonical', title: 'Web Engineer - JS, TS, Flutter' },
      { id: 'e', url: 'https://jobicy.com/jobs/1-web-engineer?utm_source=x', company: 'Canonical Ltd', title: 'Web Engineer – JS, TS, Flutter' },
    ];
    expect(collapseDuplicates(rows, view).map((r) => r.id)).toEqual(['c', 'x', 'd']);
  });
  it('ranks links by closeness to the employer', () => {
    expect(urlRank('https://jobs.ashbyhq.com/acme/1')).toBe(3);
    expect(urlRank('https://www.karriere.at/jobs/1')).toBe(2);
    expect(urlRank('https://careers.acme.com/1')).toBe(2);
    expect(urlRank('https://www.jobleads.com/at/job/1')).toBe(1);
    expect(urlRank('not a url')).toBe(1);
  });
});

describe('hiringCompany (recruiter reposts)', () => {
  it('reads the employer from "Role @ Employer" and recruiter "Role at Employer"', () => {
    expect(hiringCompany('Senior Front End Developer @ Formunauts', 'DEVjobs')).toEqual({ title: 'Senior Front End Developer', company: 'Formunauts' });
    expect(hiringCompany('React Developer at Bitpanda GmbH', 'devjobs.at')).toEqual({ title: 'React Developer', company: 'Bitpanda GmbH' });
    expect(hiringCompany('Frontend Engineer @ Storyblok (m/w/d)', 'Storyblok')).toEqual({ title: 'Frontend Engineer', company: 'Storyblok' });
  });
  it('leaves normal titles alone', () => {
    expect(hiringCompany('Engineer at Scale', 'Acme')).toBeNull();
    expect(hiringCompany('Frontend Developer at Acme', 'Acme')).toBeNull();
    expect(hiringCompany('Frontend Developer @ home', 'DEVjobs')).toBeNull();
    expect(hiringCompany('Frontend Developer', 'DEVjobs')).toBeNull();
  });
  it('makes the repost dedupe with the employer copy', () => {
    const r = hiringCompany('Senior Front End Developer @ Formunauts', 'DEVjobs')!;
    expect(makeDedupeKey(r.company, r.title, 'Vienna')).toBe(makeDedupeKey('Formunauts GmbH', 'Senior Front End Developer (m/w/d)', 'Wien'));
  });
});
