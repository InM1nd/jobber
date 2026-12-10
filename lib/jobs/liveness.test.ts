import { describe, expect, it } from 'vitest';
import { pageLiveness, parseChecked, redirectedToGeneric, shouldAutoClose, showsTitle } from './liveness';

const url = 'https://www.karriere.at/jobs/7712345';
const live = '<html><body><h1>Frontend Developer (m/w/d)</h1><p>React, TypeScript, Wien.</p></body></html>';
const page = (over: Partial<Parameters<typeof pageLiveness>[0]>) => pageLiveness({ requestedUrl: url, url, status: 200, text: live, title: 'Frontend Developer (m/w/d)', ...over });

describe('pageLiveness', () => {
  it('reads 404 and 410 as dead', () => {
    expect(page({ status: 404, text: '' })).toBe('dead');
    expect(page({ status: 410, text: '' })).toBe('dead');
  });

  it('never calls blocked, failing or bot-checked pages dead', () => {
    for (const status of [401, 403, 429, 500, 503]) expect(page({ status })).toBe('unknown');
    expect(page({ text: '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script>' })).toBe('unknown');
    expect(page({ text: '<div class="g-recaptcha"></div> This position is no longer available' })).toBe('unknown');
  });

  it('finds closed markers in English and German', () => {
    expect(page({ text: '<h1>Frontend Developer</h1><p>This job is no longer available.</p>' })).toBe('dead');
    expect(page({ text: '<p>The position has been filled.</p>' })).toBe('dead');
    expect(page({ text: '<p>No longer accepting applications</p>' })).toBe('dead');
    expect(page({ text: '<p>Diese Stellenanzeige ist nicht mehr verfügbar.</p>' })).toBe('dead');
    expect(page({ text: '<p>Die Stelle ist bereits besetzt.</p>' })).toBe('dead');
    expect(page({ text: '<p>Die Anzeige ist abgelaufen.</p>' })).toBe('dead');
  });

  it('ignores closed markers inside scripts and hidden elements', () => {
    const shell = `${live}<script>window.i18n={"closed":"This job is no longer available"}</script><div style="display:none">Diese Stelle ist nicht mehr verfügbar</div>`;
    expect(page({ text: shell })).toBe('alive');
  });

  it('reads a redirect from the posting to a careers, search or home page as dead', () => {
    expect(page({ url: 'https://www.karriere.at/jobs' })).toBe('dead');
    expect(page({ url: 'https://www.karriere.at/' })).toBe('dead');
    expect(page({ requestedUrl: 'https://jobs.acme.com/de/job/123-frontend', url: 'https://jobs.acme.com/de/search/' })).toBe('dead');
  });

  it('keeps an alive page alive and an empty shell unknown', () => {
    expect(page({})).toBe('alive');
    expect(page({ text: `${live}<p>${'About the role. '.repeat(120)}</p><div class="g-recaptcha"></div>` })).toBe('alive');
    expect(page({ text: '<div id="root"></div>' })).toBe('unknown');
    expect(page({ text: '<p>Sign in to see this job</p>' })).toBe('unknown');
  });
});

describe('redirectedToGeneric', () => {
  it('needs a specific link that lands on a generic page', () => {
    expect(redirectedToGeneric('https://acme.com/careers', 'https://acme.com/')).toBe(false); // the link was generic already
    expect(redirectedToGeneric('https://acme.com/jobs/1', 'https://www.acme.com/jobs/1')).toBe(false);
    expect(redirectedToGeneric('https://acme.com/jobs/1', 'https://acme.com/jobs/1-frontend')).toBe(false);
    expect(redirectedToGeneric('https://acme.com/jobs/1', 'https://acme.com/en/careers')).toBe(true);
    expect(redirectedToGeneric('not a url', 'https://acme.com/')).toBe(false);
  });
});

describe('showsTitle', () => {
  it('ignores gender markers and accents', () => {
    expect(showsTitle('Senior Software Engineer – Frontend in Wien', 'Software Engineer Frontend (m/w/d)')).toBe(true);
    expect(showsTitle('Softwareentwickler für Webanwendungen', 'Softwareentwickler fur Webanwendungen (w/m/x)')).toBe(true);
    expect(showsTitle('Our team is hiring', 'Backend Developer Java')).toBe(false);
  });
});

describe('shouldAutoClose', () => {
  const now = new Date('2026-12-10T10:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 864e5);
  const base = { updatedAt: daysAgo(22), createdAt: daysAgo(50), postedAt: daysAgo(46), sourceType: 'scrape:karriere', sourceLastSuccessAt: daysAgo(1) };

  it('closes an old scraper job its source stopped showing', () => {
    expect(shouldAutoClose(base, now)).toBe(true);
  });

  it('keeps it while any condition is missing', () => {
    expect(shouldAutoClose({ ...base, updatedAt: daysAgo(20) }, now)).toBe(false); // seen recently
    expect(shouldAutoClose({ ...base, sourceLastSuccessAt: daysAgo(23) }, now)).toBe(false); // source failing since
    expect(shouldAutoClose({ ...base, sourceLastSuccessAt: null }, now)).toBe(false);
    expect(shouldAutoClose({ ...base, postedAt: daysAgo(40) }, now)).toBe(false); // posted recently
  });

  it('uses createdAt when the board gave no date', () => {
    expect(shouldAutoClose({ ...base, postedAt: null }, now)).toBe(true);
    expect(shouldAutoClose({ ...base, postedAt: null, createdAt: daysAgo(30) }, now)).toBe(false);
  });

  it('closes JSearch jobs on age alone', () => {
    const js = { ...base, sourceType: 'jsearch', updatedAt: daysAgo(2), sourceLastSuccessAt: null };
    expect(shouldAutoClose({ ...js, postedAt: daysAgo(31) }, now)).toBe(true);
    expect(shouldAutoClose({ ...js, postedAt: daysAgo(29) }, now)).toBe(false);
  });

  it('never closes hand-added, agent or careers-page jobs by age', () => {
    for (const sourceType of ['manual', 'agent', 'careers']) expect(shouldAutoClose({ ...base, sourceType }, now)).toBe(false);
  });
});

describe('parseChecked', () => {
  it('keeps unknown checks from the last 3 days and survives junk', () => {
    const now = Date.parse('2026-12-10T10:00:00Z');
    expect(parseChecked(JSON.stringify({ a: now - 864e5, b: now - 4 * 864e5, c: 'x' }), now)).toEqual({ a: now - 864e5 });
    expect(parseChecked('not json', now)).toEqual({});
    expect(parseChecked(null, now)).toEqual({});
  });
});
