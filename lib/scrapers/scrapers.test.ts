import { describe, expect, it, afterEach } from 'vitest';
import { PLATFORMS, scrapersEnabledFor } from './index';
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
  it('maps keywords to the technology pages that exist', () => {
    expect(devjobsTech('React Developer')).toBe('react');
    expect(devjobsTech('Next.js engineer')).toBe('react');
    expect(devjobsTech('TypeScript')).toBe('typescript');
    expect(devjobsTech('frontend developer')).toBe('javascript');
    expect(devjobsSalary('Ab 80k €')).toEqual({ min: 80000, max: undefined });
    expect(devjobsSalary('Vollzeit')).toEqual({});
  });
});
