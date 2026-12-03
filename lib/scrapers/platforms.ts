import * as cheerio from 'cheerio';
import type { RawJob } from '@/lib/sources/types';
import { jobFromJsonLd, pageText } from '@/lib/jobs/extract';
import { bestRoleSimilarity } from '@/lib/jobs/prefilter';
import { politeGet, scrubPersonal, slug } from './polite';

/**
 * Owner-only scrapers for Austrian job platforms. Public, no-login search pages
 * only; each entry documents its robots.txt / blocking status (checked 2026-10-11).
 */

export interface Platform {
  id: string;
  name: string;
  status: 'enabled' | 'robots' | 'blocked';
  note: string;
  searchUrl?: (keyword: string, city: string) => string;
  /** Sites with fixed pages (one per technology): the page a keyword reads, so keywords on one page share one source. */
  pageKey?: (keyword: string) => string;
  /** The page doesn't depend on the city (Austria-wide), so every city shares one source. */
  anyCity?: boolean;
  parseList?: (html: string, base: string) => RawJob[];
  /** Optional: fetch the list through the site's own public search JSON instead of parsing HTML. */
  fetchList?: (keyword: string, city: string) => Promise<RawJob[]>;
  /** Fills the description from the job page (also a public page). */
  detail?: (html: string) => string;
  /** The address to read a job page from, when it isn't the job's link (e.g. its Markdown version). */
  detailUrl?: (url: string) => string;
}

/** Titles that look like the searched kind of role (tech keywords) — only these get a detail page. */
const ROLE_TITLE = /front[\s-]?end|full[\s-]?stack|web|react|next|typescript|javascript|software|developer|engineer|entwickler|programmier/i;
const DETAILS_PER_RUN = Number(process.env.SCRAPER_DETAILS_PER_RUN || 4);
const textOf = ($: cheerio.CheerioAPI, el: cheerio.Cheerio<any>) => {
  el.find('style,script').remove();
  return el.text().replace(/\s+/g, ' ').trim();
};
const daysAgo = (s: string) => {
  const t = s.toLowerCase();
  if (/heute|today|stunde|minute/.test(t)) return new Date();
  if (/gestern|yesterday/.test(t)) return new Date(Date.now() - 864e5);
  const m = t.match(/(\d+)\s*(tag|day|woche|week|monat|month)/);
  if (!m) return undefined;
  const n = Number(m[1]) * (/woche|week/.test(m[2]) ? 7 : /monat|month/.test(m[2]) ? 30 : 1);
  return new Date(Date.now() - n * 864e5);
};
const remoteish = (s: string) => /home[- ]?office|remote|homeoffice/i.test(s);

function mainText(html: string, selectors: string[]) {
  const ld = jobFromJsonLd(html);
  if (ld && ld.description.length > 300) return ld.description;
  return pageText(html, selectors);
}

/** DEVjobs.at has pages per technology only (no role or city pages): the keyword's technology, else JavaScript. */
export function devjobsTech(keyword: string) {
  const k = keyword.toLowerCase();
  if (/react|next/.test(k)) return 'react';
  if (/typescript|\bts\b/.test(k)) return 'typescript';
  if (/python/.test(k)) return 'python';
  if (/java\b/.test(k)) return 'java';
  return 'javascript';
}

/** "Ab 80k €", "50k - 70k €", "60.000 €" → yearly EUR. */
export function devjobsSalary(text: string): { min?: number; max?: number } {
  const nums = [...text.matchAll(/(\d{1,3}(?:[.,]\d{3})*|\d+)\s*(k)?/gi)].map((m) => Number(m[1].replace(/[.,]/g, '')) * (m[2] ? 1000 : 1)).filter((n) => n >= 10_000 && n < 500_000);
  if (!nums.length || !/€|eur/i.test(text)) return {};
  return { min: nums[0], max: nums[1] };
}

export function parseDevjobs(html: string): RawJob[] {
  const $ = cheerio.load(html);
  return $('a[data-cy="jobSearchResultLink"]')
    .map((_, e) => {
      const a = $(e);
      const href = a.attr('href') || '';
      const id = href.match(/\/job\/([0-9a-f]{16,})/)?.[1];
      if (!id) return null;
      const card = a.closest('[data-slot="list-item"], li, article').length ? a.closest('[data-slot="list-item"], li, article') : a.parent().parent().parent();
      const meta = card.find('[data-slot="list-item-meta"]').first();
      const company = meta.find('[data-slot="text"]').first().text().trim();
      const place = meta.clone().children().remove().end().text().replace(/·/g, '').trim();
      const facts = card.find('[data-slot="fact-line"] li').map((_, li) => $(li).text().trim()).get().filter(Boolean);
      const pay = devjobsSalary(facts.find((f) => /€/.test(f)) || '');
      const blurb = card.find('[data-slot="stack"] p').first().text().replace(/\s+/g, ' ').trim();
      return {
        externalId: `devjobs:${id}`,
        company: company || 'Unknown',
        title: a.text().trim(),
        location: place,
        remote: facts.some(remoteish),
        description: [facts.join(' · '), blurb].filter(Boolean).join('\n'),
        salaryMin: pay.min,
        salaryMax: pay.max,
        currency: pay.min ? 'EUR' : undefined,
        url: `https://devjobs.at/job/${id}`,
      } satisfies RawJob;
    })
    .get()
    .filter(Boolean) as RawJob[];
}

export const PLATFORMS: Platform[] = [
  {
    id: 'karriere',
    name: 'karriere.at',
    status: 'enabled',
    note: 'robots.txt allows all paths for *; server-rendered list.',
    searchUrl: (k, c) => `https://www.karriere.at/jobs/${slug(k)}/${slug(c)}`,
    parseList(html) {
      const $ = cheerio.load(html);
      return $('.m-jobsListItem')
        .map((_, e) => {
          const x = $(e);
          const a = x.find('a.m-jobsListItem__titleLink, .m-jobsListItem__title a').first();
          const url = a.attr('href') || '';
          const id = url.match(/\/jobs\/(\d+)/)?.[1];
          if (!id) return null;
          const loc = x.find('.m-jobsListItem__location').map((_, l) => $(l).text().replace(/,\s*$/, '').trim()).get().join(', ');
          return {
            externalId: `karriere:${id}`,
            company: x.find('.m-jobsListItem__companyName').first().text().trim() || 'Unknown',
            title: a.text().trim(),
            location: loc,
            remote: remoteish(x.text()),
            description: '',
            url: url.startsWith('http') ? url : `https://www.karriere.at${url}`,
            postedAt: daysAgo(x.find('.m-jobsListItem__date').text()),
          } satisfies RawJob;
        })
        .get()
        .filter(Boolean) as RawJob[];
    },
    fetchList: (k, c) => fetchKarriere(k, c),
    detail: (html) => mainText(html, ['iframe.m-jobContent__iFrame', '.m-jobContent__jobText', '.m-jobContent']),
  },
  {
    id: 'stepstone',
    name: 'StepStone.at',
    status: 'enabled',
    note: 'robots.txt disallows /jobs/*?* (query URLs) — we use the allowed path form /jobs/{keyword}/in-{city}. Never answers Vercel (every fetch timed out, 2026-12-03), so the local runner fetches it (LOCAL_SCRAPE_TYPES).',
    searchUrl: (k, c) => `https://www.stepstone.at/jobs/${slug(k)}/in-${slug(c)}`,
    parseList(html) {
      const $ = cheerio.load(html);
      return $('article[data-at="job-item"], article[id^="job-item"]')
        .map((_, e) => {
          const x = $(e);
          const t = x.find('[data-at="job-item-title"]').first();
          const a = t.is('a') ? t : t.find('a').first().length ? t.find('a').first() : t.closest('a');
          const href = a.attr('href') || '';
          const id = (x.attr('id') || '').replace('job-item-', '') || href.match(/--(\d+)-inline/)?.[1];
          if (!href || !id) return null;
          return {
            externalId: `stepstone:${id}`,
            company: textOf($, x.find('[data-at="job-item-company-name"]').first()) || 'Unknown',
            title: textOf($, t),
            location: textOf($, x.find('[data-at="job-item-location"]').first()),
            remote: x.find('[data-at="job-item-work-from-home"]').length > 0,
            description: textOf($, x.find('[data-at="jobcard-content"], [data-at="job-item-middle"]').first()),
            url: (href.startsWith('http') ? href : `https://www.stepstone.at${href}`).split('?')[0],
            postedAt: daysAgo(textOf($, x.find('[data-at="job-item-timeago"]').first())),
          } satisfies RawJob;
        })
        .get()
        .filter(Boolean) as RawJob[];
    },
    detail: (html) => mainText(html, ['[data-at="job-ad-content"]', '[data-genesis-element="CARD"] article', 'main']),
  },
  {
    id: 'derstandard',
    name: 'derStandard Karriere',
    status: 'enabled',
    note: 'robots.txt for * only disallows /wp-admin/ and /jobsuche/c/job/; list data is embedded page state.',
    searchUrl: (k, c) => `https://jobs.derstandard.at/suche/${slug(c)}/${slug(k)}`,
    parseList(html) {
      const s = html.replace(/\\"/g, '"');
      const parts = s.split('"__typename":"JobListingResponse"').slice(1);
      const out: RawJob[] = [];
      for (const p of parts) {
        const id = p.match(/"id":"([0-9a-f-]{36})"/)?.[1];
        const title = p.match(/"title":"([^"]{2,200})","employmentTypes"/)?.[1] || p.match(/"title":"([^"]{2,200})"/)?.[1];
        if (!id || !title) continue;
        const org = p.match(/"hiringOrganization":\{[^}]*?"name":"([^"]+)"/)?.[1];
        const locs = p.match(/"jobLocationsRaw":\[([^\]]*)\]/)?.[1]?.match(/"([^"]+)"/g)?.map((x) => x.slice(1, -1)) || [];
        const tags = p.match(/"tags":\[([^\]]*)\]/)?.[1]?.match(/"([^"]+)"/g)?.map((x) => x.slice(1, -1)) || [];
        const date = p.match(/"displayDate":"([^"]+)"/)?.[1];
        out.push({
          externalId: `derstandard:${id}`,
          company: org || 'Unknown',
          title: JSON.parse(`"${title.replace(/\\u/g, '\\u')}"`),
          location: locs.filter((l) => !/home-office/i.test(l)).join(', '),
          remote: locs.some(remoteish),
          description: tags.join(' · '),
          url: `https://jobs.derstandard.at/detail/${id}`,
          postedAt: date ? new Date(date) : undefined,
        });
      }
      return [...new Map(out.map((j) => [j.externalId, j])).values()];
    },
    detail: (html) => mainText(html, ['[class*="JobDetail"]', 'article', 'main']),
  },
  {
    id: 'devjobs',
    name: 'DEVjobs.at',
    status: 'enabled',
    note: 'robots.txt (checked 2026-12-02) allows path pages for *, disallows /api/ and /jobs/search?. Technology pages (/jobs/react) list Austria-wide cards; job pages carry JobPosting JSON-LD.',
    searchUrl: (k) => `https://devjobs.at/jobs/${devjobsTech(k)}`,
    pageKey: devjobsTech,
    anyCity: true,
    parseList: parseDevjobs,
    detail: (html) => mainText(html, ['main', 'article']),
  },
  {
    id: 'wearedevelopers',
    name: 'WeAreDevelopers',
    status: 'enabled',
    note: 'robots.txt (checked 2026-12-03) only disallows /admin and /auth; /agents.md invites agents to read the Markdown pages (/jobs.md?q=…&country=AT, /jobs/<id>.md). Many are re-posts of other boards: careerjet ones are skipped, the rest dedupe.',
    searchUrl: (k) => wadListUrl(k),
    parseList: parseWeAreDevelopers,
    fetchList: async (k) => {
      const out: RawJob[] = [];
      for (let page = 1; page <= WAD_PAGES; page++) {
        const md = await politeGet('wearedevelopers', wadListUrl(k, page));
        out.push(...parseWeAreDevelopers(md));
        if (!md.includes(`page=${page + 1}`)) break;
      }
      return [...new Map(out.map((j) => [j.externalId, j])).values()];
    },
    detail: wadDetail,
    detailUrl: (u) => `${u.split(/[?#]/)[0].replace(/\/$/, '')}.md`,
  },
  // Checked 2026-12-02 and left out: hokify.at (allowed by robots.txt, but about 6 web-developer ads Austria-wide; mostly non-tech roles).
  { id: 'ams', name: 'AMS alle jobs / eJob-Room', status: 'robots', note: 'jobs.ams.at robots.txt disallows /public/emps/ for all bots except LinkedInBot; www.ams.at disallows /arbeitssuchende/suche. Search API also needs login.' },
  { id: 'willhaben', name: 'willhaben Jobs', status: 'robots', note: 'robots.txt disallows /jobs/suche?* and /jobs/webapi/ — no allowed search path.' },
  { id: 'indeed', name: 'Indeed AT', status: 'blocked', note: 'Search returns HTTP 403 with a captcha for non-browser clients.' },
];

const WAD_PAGES = Number(process.env.SCRAPER_WAD_PAGES || 2);
const wadListUrl = (k: string, page = 1) => `https://www.wearedevelopers.com/jobs.md?q=${encodeURIComponent(k.trim())}&country=AT${page > 1 ? `&page=${page}` : ''}`;
/** Re-posts whose apply link goes to careerjet only: no employer link, and the same ad arrives from other boards. */
const WAD_SKIP_APPLY = /^https?:\/\/(?:[\w-]+\.)*careerjet\./i;

/** WeAreDevelopers job list (Markdown, /jobs.md): "## Title" blocks with Company, Location, Salary, Published, View job, Apply. */
export function parseWeAreDevelopers(md: string): RawJob[] {
  const out: RawJob[] = [];
  for (const block of md.split(/^## /m).slice(1)) {
    const field = (name: string) => block.match(new RegExp(`^- \\*\\*${name}:\\*\\*\\s*(.+)$`, 'mi'))?.[1].trim();
    const company = field('Company');
    const view = block.match(/\[View job\]\((https:\/\/www\.wearedevelopers\.com\/jobs\/[^)\s]+)\)/)?.[1];
    const id = view?.match(/\/jobs\/(?:ext\/)?(\d+)/)?.[1];
    const apply = block.match(/\[Apply\]\(([^)\s]+)\)/)?.[1];
    if (!company || !view || !id || (apply && WAD_SKIP_APPLY.test(apply))) continue;
    const place = field('Location') || '';
    const pay = (field('Salary') || '').match(/€\s*([\d,.]+)(?:\s*-\s*€\s*([\d,.]+))?/);
    const num = (v?: string) => (v ? Number(v.replace(/[,.]/g, '')) : undefined);
    const published = field('Published');
    out.push({
      externalId: `wearedevelopers:${id}`,
      company,
      title: block.split('\n')[0].trim(),
      location: place.replace(/\s*\(remote available\)/i, '').trim() || undefined,
      remote: /remote/i.test(place),
      description: [field('Experience'), field('Contract'), field('Salary'), apply ? `Apply: ${apply}` : ''].filter(Boolean).join(' · '),
      salaryMin: num(pay?.[1]),
      salaryMax: num(pay?.[2]),
      currency: pay ? 'EUR' : undefined,
      postedAt: published && !Number.isNaN(Date.parse(published)) ? new Date(published) : undefined,
      url: view.split('?')[0],
    });
  }
  return out;
}

/** A WeAreDevelopers job page (Markdown): the facts list and the ad, without the site note and the salary widget. */
export function wadDetail(md: string): string {
  const body = md.split(/\n---\n/).slice(1).join('\n---\n') || md;
  return body.replace(/^# .*$/m, '').split(/,?\s*(?:Nationaler\s+Durchschnitt|National\s+average)/i)[0].replace(/\n{3,}/g, '\n\n').trim();
}

/** karriere.at search JSON (same endpoint its "load more" button uses): /jobs/<keyword>/<location>?page=N. */
export function parseKarriereJson(body: string, opts: { remoteOnly?: boolean } = {}): { jobs: RawJob[]; total: number; hasNext: boolean } {
  const data = JSON.parse(body)?.data?.jobsSearchList || {};
  const items: any[] = data.activeItems?.items || [];
  const jobs = items
    .map((x) => x.jobsItem)
    .filter((j) => j?.id && j.title && (!opts.remoteOnly || j.isHomeOffice))
    .map((j) => {
      const sal = String(j.salary || '').match(/([\d.]+)(?:,\d+)?\s*€\s*(jährlich|monatlich)?/);
      const amount = sal ? Number(sal[1].replace(/\./g, '')) * (sal[2] === 'monatlich' ? 14 : 1) : undefined;
      return {
        externalId: `karriere:${j.id}`,
        company: j.company?.isChiffre ? 'Confidential' : j.company?.name || 'Unknown',
        title: String(j.title),
        location: (j.locations || []).map((l: any) => l.name).join(', ') || j.company?.mainLocation,
        remote: Boolean(j.isHomeOffice),
        description: [j.summary, j.employmentTypes, j.salary].filter(Boolean).join('\n'),
        salaryMin: amount && amount > 10000 ? amount : undefined,
        currency: amount ? 'EUR' : undefined,
        url: String(j.link || `https://www.karriere.at/jobs/${j.id}`),
        postedAt: daysAgo(String(j.date || '')),
      } satisfies RawJob;
    });
  return { jobs, total: Number(data.jobsListHeader?.count || 0), hasNext: Boolean(data.loadMoreJobsButton?.active && items.length) };
}

const KARRIERE_PAGES = Number(process.env.SCRAPER_KARRIERE_PAGES || 2);
async function fetchKarriere(keyword: string, city: string): Promise<RawJob[]> {
  // "oesterreich" = whole of Austria, home-office jobs only (remote from Austria).
  const remoteOnly = /^(oesterreich|österreich|austria|remote)$/i.test(city.trim());
  const loc = remoteOnly ? 'oesterreich' : slug(city.split(',')[0]).replace(/^vienna$/, 'wien');
  const out: RawJob[] = [];
  for (let page = 1; page <= KARRIERE_PAGES; page++) {
    const url = `https://www.karriere.at/jobs/${slug(keyword)}/${loc}${page > 1 ? `?page=${page}` : ''}`;
    const { jobs, hasNext } = parseKarriereJson(await politeGet('karriere', url, { json: true }), { remoteOnly });
    out.push(...jobs);
    if (!hasNext) break;
  }
  return [...new Map(out.map((j) => [j.externalId, j])).values()];
}

const PERSONAL_SAFE = (j: RawJob): RawJob => ({ ...j, description: scrubPersonal(j.description) });

/** Description for one job page (public). Used lazily, only for jobs that are about to be AI-scored. */
export async function scrapeDetail(id: string, url: string): Promise<string> {
  const p = PLATFORMS.find((x) => x.id === id);
  if (!p?.detail || p.status !== 'enabled') return '';
  return scrubPersonal(p.detail(await politeGet(p.id, p.detailUrl ? p.detailUrl(url) : url))).slice(0, 15000);
}

/** One list page + (optionally) a few detail pages. Search runs pass details: 0 and enrich lazily. */
export async function scrapePlatform(id: string, keyword: string, city: string, opts: { details?: number } = {}): Promise<RawJob[]> {
  const p = PLATFORMS.find((x) => x.id === id);
  if (!p || p.status !== 'enabled' || !p.searchUrl || !p.parseList) return [];
  const url = p.searchUrl(keyword, city);
  const jobs = p.fetchList ? await p.fetchList(keyword, city) : p.parseList(await politeGet(p.id, url), url);
  // Detail pages only for titles that look like the searched role (cheap check; saves 2.5s per skipped page).
  const rank = (title: string) => bestRoleSimilarity([keyword], title) + (ROLE_TITLE.test(title) ? 0.5 : 0);
  const thin = jobs.filter((j) => j.description.trim().length < 300);
  const ranked = thin.map((j) => ({ j, r: rank(j.title) })).filter((x) => x.r > 0).sort((a, b) => b.r - a.r).map((x) => x.j);
  const wanted = ranked.length ? ranked : thin;
  const n = Math.min(opts.details ?? DETAILS_PER_RUN, wanted.length);
  for (const job of wanted.slice(0, n)) {
    if (!p.detail) break;
    try {
      const text = p.detail(await politeGet(p.id, p.detailUrl ? p.detailUrl(job.url) : job.url));
      if (text.length > job.description.length) job.description = text.slice(0, 15000);
    } catch (e) {
      if ((e as Error).message.includes('budget') || (e as Error).message.includes('blocked')) break;
    }
  }
  return jobs.map(PERSONAL_SAFE);
}
