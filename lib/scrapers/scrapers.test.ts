import { describe, expect, it, afterEach } from 'vitest';
import { PLATFORMS, scraperSpecs, scrapersEnabledFor } from './index';
import { scrubPersonal } from './polite';
import { devjobsSalary, devjobsTech, parseDevjobs } from './platforms';
import { makeDedupeKey } from '@/lib/jobs/dedupe';

describe('owner scrapers', () => {
  afterEach(() => { delete process.env.OWNER_SCRAPERS; delete process.env.OWNER_TELEGRAM_ID; delete process.env.SCRAPER_TELEGRAM_IDS; delete process.env.SCRAPER_ALLOW_ALL; });
  it('only enables for the owner with the flag on', () => {
    process.env.OWNER_TELEGRAM_ID = '42';
    expect(scrapersEnabledFor({ telegramId: '42' })).toBe(false);
    process.env.OWNER_SCRAPERS = 'true';
    expect(scrapersEnabledFor({ telegramId: '42' })).toBe(true);
    expect(scrapersEnabledFor({ telegramId: '7' })).toBe(false);
    expect(scrapersEnabledFor(null)).toBe(false);
    process.env.SCRAPER_TELEGRAM_IDS = ' 7, 8 ,';
    expect(scrapersEnabledFor({ telegramId: '7' })).toBe(true);
    expect(scrapersEnabledFor({ telegramId: '9' })).toBe(false);
    process.env.SCRAPER_ALLOW_ALL = 'true';
    expect(scrapersEnabledFor({ telegramId: '9' })).toBe(true);
    expect(scrapersEnabledFor({ telegramId: null })).toBe(true);
  });
  it('scrubs personal data', () => {
    const t = scrubPersonal('Apply now\nIhre Ansprechperson: Maria Muster\nmail jobs.x@firma.at or +43 1 234 56 78');
    expect(t).not.toMatch(/Maria|@firma|234 56/);
  });
  it('parses a karriere list item', () => {
    const p = PLATFORMS.find((x) => x.id === 'karriere')!;
    const html = `<div class="m-jobsListItem"><h2 class="m-jobsListItem__title"><a class="m-jobsListItem__titleLink" href="https://www.karriere.at/jobs/123">Frontend Dev</a></h2><a class="m-jobsListItem__companyName">ACME</a><li class="m-jobsListItem__location">Wien,</li><span class="m-jobsListItem__date">Gestern veröffentlicht</span></div>`;
    const [j] = p.parseList!(html, '');
    expect(j).toMatchObject({ externalId: 'karriere:123', company: 'ACME', title: 'Frontend Dev', location: 'Wien' });
  });
  it('dedupes gendered titles across platforms', () => {
    expect(makeDedupeKey('ACME GmbH', 'Frontend Entwickler*in (m/w/d)', 'Wien, Linz')).toBe(makeDedupeKey('ACME', 'Frontend Entwickler', 'Wien'));
  });
  it('documents blocked/robots platforms', () => {
    expect(PLATFORMS.filter((p) => p.status !== 'enabled').map((p) => p.id).sort()).toEqual(['ams', 'indeed', 'willhaben']);
  });
});

describe('DEVjobs.at', () => {
  const card = (id: string, title: string, company: string, place: string, facts: string[]) =>
    `<li data-slot="list-item"><h2><a data-cy="jobSearchResultLink" href="/job/${id}">${title}</a></h2>` +
    `<p data-slot="list-item-meta"><span data-slot="text">${company}</span><span data-slot="text-separator" aria-hidden="true">·</span>${place}</p>` +
    `<div data-slot="fact-line"><ul>${facts.map((f) => `<li><span>${f}</span></li>`).join('')}</ul></div>` +
    `<div data-slot="stack"><p data-slot="text">Du baust Interfaces mit React.</p></div></li>`;
  it('reads cards from a technology page', () => {
    const html = `<ul>${card('73e8bad7db41405889541f7886151b0b', 'Product Engineer', 'Ketryx', 'Wien', ['Ab 80k €', 'Hybrid', 'Vollzeit'])}${card('281f56a9076a43a6fc0e663a340c4693', 'Frontend Developer', 'Acme GmbH', 'Linz', ['50k – 70k €', 'Remote'])}<a href="/job/nothex">x</a></ul>`;
    const jobs = parseDevjobs(html);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ externalId: 'devjobs:73e8bad7db41405889541f7886151b0b', title: 'Product Engineer', company: 'Ketryx', location: 'Wien', remote: false, salaryMin: 80000, currency: 'EUR', url: 'https://devjobs.at/job/73e8bad7db41405889541f7886151b0b' });
    expect(jobs[1]).toMatchObject({ remote: true, salaryMin: 50000, salaryMax: 70000 });
    expect(jobs[0].description).toContain('React');
  });
  it('reads a card as the live page has it (devjobs.at/jobs/javascript, 2026-12-03)', () => {
    // Trimmed copy of one card: logo tile, icons, tag row and buttons as served, SVGs left out.
    const html = '<ul><li data-slot="list-item" data-interactive=""><div><span data-slot="logo-tile" data-tone="default"></span></div><div><h2 data-slot="list-item-title">' +
      '<a data-cy="jobSearchResultLink" data-track="job_card" data-track-mode="navigation" data-track-position="2" data-slot="list-item-link" href="/job/e7479e4d2c27e170dbd5e999705dedef">Lead Fullstack Engineer</a></h2>' +
      '<p data-slot="list-item-meta"><span data-slot="text">SQUER </span><span data-slot="text-separator" aria-hidden="true">·</span>Wien</p><div><div data-slot="fact-line"><ul>' +
      '<li><span aria-hidden="true"><span></span></span><span>Easy Apply</span></li><li><span aria-hidden="true"><span></span></span><span>Ab 70k €</span></li>' +
      '<li><span aria-hidden="true"><span></span></span><span>Hybrid</span></li><li><span aria-hidden="true"><span></span></span><span>Vollzeit</span></li><li><span aria-hidden="true"><span></span></span><span>Lead</span></li></ul></div>' +
      '<div data-slot="stack"><p data-slot="text">Develop, design, test, deploy, maintain and improve software. As Lead Fullstack Engineer (f/m/x) at SQUER it’s your job to independently lead your team.</p>' +
      '<ul data-slot="tag-row"><li data-slot="tag-row-item"><span data-slot="tag"><span data-slot="tag-label">JavaScript</span></span></li><li data-slot="more-tag" title="TypeScript, React"><span>+8</span></li></ul></div></div>' +
      '<div data-slot="list-item-actions"><div data-slot="stack"><button type="button" data-slot="button"><span>Merken</span></button><button type="button" data-slot="button" data-track="job.apply"><span>Bewerben</span></button></div></div></div></li></ul>';
    const [job, ...rest] = parseDevjobs(html);
    expect(rest).toHaveLength(0);
    expect(job).toMatchObject({
      externalId: 'devjobs:e7479e4d2c27e170dbd5e999705dedef', title: 'Lead Fullstack Engineer', company: 'SQUER', location: 'Wien',
      remote: false, salaryMin: 70000, currency: 'EUR', url: 'https://devjobs.at/job/e7479e4d2c27e170dbd5e999705dedef',
    });
    expect(job.description).toContain('Hybrid');
    expect(job.description).toContain('independently lead your team');
  });
  it('maps keywords to the technology pages that exist', () => {
    expect(devjobsTech('React Developer')).toBe('react');
    expect(devjobsTech('Next.js engineer')).toBe('react');
    expect(devjobsTech('TypeScript')).toBe('typescript');
    expect(devjobsTech('frontend developer')).toBe('javascript');
    expect(devjobsSalary('Ab 80k €')).toEqual({ min: 80000, max: undefined });
    expect(devjobsSalary('Vollzeit')).toEqual({});
  });
  it('gives each DEVjobs.at page one source: frontend and javascript share the JavaScript page, in every city', () => {
    const dev = (kws: string[], city = 'wien') => scraperSpecs(kws, city, false).filter((s) => s.sourceType === 'scrape:devjobs');
    expect(dev(['frontend', 'javascript', 'typescript'])).toEqual([
      { company: 'DEVjobs.at · javascript · oesterreich', sourceType: 'scrape:devjobs', sourceUrl: 'https://devjobs.at/jobs/javascript#scrape', sector: 'scrape' },
      { company: 'DEVjobs.at · typescript · oesterreich', sourceType: 'scrape:devjobs', sourceUrl: 'https://devjobs.at/jobs/typescript#scrape', sector: 'scrape' },
    ]);
    expect(dev(['Frontend Developer', 'web developer'], 'linz').map((s) => s.company)).toEqual(['DEVjobs.at · javascript · oesterreich']);
    // The label's keyword reads the same page again (ScraperSource takes it from the label).
    for (const s of dev(['frontend', 'react', 'python'])) expect(`https://devjobs.at/jobs/${devjobsTech(s.company.split(' · ')[1])}#scrape`).toBe(s.sourceUrl);
    // Keyword sites keep one row per keyword and city; no two rows share a page.
    const all = scraperSpecs(['frontend', 'javascript', 'react'], 'wien', true);
    expect(new Set(all.map((s) => s.sourceUrl)).size).toBe(all.length);
    expect(all.filter((s) => s.sourceType === 'scrape:karriere').map((s) => s.company)).toEqual(['karriere.at · frontend · wien', 'karriere.at · javascript · wien', 'karriere.at · react · wien', 'karriere.at · frontend · oesterreich', 'karriere.at · javascript · oesterreich']);
  });
});

import { parseWeAreDevelopers, wadDetail } from './platforms';
describe('WeAreDevelopers (Markdown pages)', () => {
  const md = `> Markdown version of [/jobs?country=AT](https://www.wearedevelopers.com/jobs?country=AT).

---

# Developer Jobs

## Frontend-Developer:in - Vue.js/ Next.js

- **Company:** Acme Software GmbH
- **Location:** Wien, Austria (Remote available)
- **Salary:** €52,000 - €60,000
- **Contract:** Permanent contract
- **Published:** November 29, 2026
- [View job](https://www.wearedevelopers.com/jobs/ext/4912508-frontend-developer-in)
- [Apply](https://www.karriere.at/jobs/7914008)

## Electronics Engineer

- **Company:** PIDSO GmbH
- **Location:** Wien, Austria
- [View job](https://www.wearedevelopers.com/jobs/ext/4912507-electronics-engineer)
- [Apply](https://careerjet.at/jobad/at030c3f)

## Filter by Country

- [Austria](https://www.wearedevelopers.com/jobs?country=AT)
`;
  it('parses list blocks, skips careerjet-only re-posts', () => {
    const jobs = parseWeAreDevelopers(md);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      externalId: 'wearedevelopers:4912508', company: 'Acme Software GmbH', title: 'Frontend-Developer:in - Vue.js/ Next.js', location: 'Wien, Austria', remote: true,
      salaryMin: 52000, salaryMax: 60000, currency: 'EUR', url: 'https://www.wearedevelopers.com/jobs/ext/4912508-frontend-developer-in',
    });
    expect(jobs[0].description).toContain('Apply: https://www.karriere.at/jobs/7914008');
  });
  it('reads a job page without the site note and the salary widget', () => {
    const page = '> Markdown version of …\n\n---\n\n# Frontend Dev\n\n- **Company:** Acme\n\n## Description\n\nBuild React apps., Nationaler\nDurchschnitt\nIT-Stellen';
    expect(wadDetail(page)).toBe('- **Company:** Acme\n\n## Description\n\nBuild React apps.');
  });
});
