import { z } from 'zod';
import { getPrisma } from '@/lib/db/prisma';
import { decryptApiKey, encryptApiKey } from '@/lib/crypto/encryption';
import type { JobSource, JobSourceConfig, RawJob } from './types';
import { urlRank } from '@/lib/jobs/hosts';

/**
 * JSearch: Google for Jobs as an API (LinkedIn, Indeed, Glassdoor, StepStone, karriere.at and
 * company sites, as Google indexes them), through OpenWeb Ninja or RapidAPI. The free plan gives
 * 200 requests a month, hard-capped, so each user brings their own key (the owner may use JSEARCH_API_KEY),
 * a few rotating keyword slots, one request per fetch, fetched at most once a day, a monthly cap and an
 * even daily pace. Idea from AienTech/dossier (job-search/jsearch), written for Jobber.
 */

export type JSearchHost = 'openwebninja' | 'rapidapi';

const HOSTS: Record<JSearchHost, { base: string; headers: (key: string) => Record<string, string> }> = {
  openwebninja: { base: 'https://api.openwebninja.com/jsearch', headers: (key) => ({ 'x-api-key': key }) },
  rapidapi: { base: 'https://jsearch.p.rapidapi.com', headers: (key) => ({ 'x-rapidapi-key': key, 'x-rapidapi-host': 'jsearch.p.rapidapi.com' }) },
};

/**
 * Requests per user per calendar month (UTC). OpenWeb Ninja's and RapidAPI's free plan: "200 Requests / Month, Hard limit"
 * (openwebninja.com/api/jsearch, checked 2026-12-03); 180 leaves room for a manual check. A paid plan is an env change.
 */
export const MONTHLY_LIMIT = () => Number(process.env.JSEARCH_MONTHLY_LIMIT || 180);
/**
 * Pages per fetch (num_pages on /search-v2). "Each page (containing up to 10 results) returned by the API consumes one
 * request credit" (OpenWeb Ninja docs), so a second page costs as much as another keyword: 1 unless the plan is large.
 */
export const PAGES = () => Math.min(20, Math.max(1, Math.floor(Number(process.env.JSEARCH_PAGES) || 1)));
/** A JSearch source is fetched at most this often. */
export const JSEARCH_FRESH_MS = 20 * 60 * 60 * 1000;

const COUNTRY: Record<string, string> = {
  austria: 'at', 'österreich': 'at', osterreich: 'at', deutschland: 'de', schweiz: 'ch', uk: 'gb', usa: 'us', germany: 'de', switzerland: 'ch', 'united kingdom': 'gb', netherlands: 'nl', france: 'fr', spain: 'es', italy: 'it', poland: 'pl', ireland: 'ie', belgium: 'be', 'united states': 'us', ukraine: 'ua', portugal: 'pt', sweden: 'se', denmark: 'dk',
};

export class JSearchError extends Error {}

/** "Austria", "Österreich" or "AT" → "at"; '' when unknown (the API would then search the US). */
export function countryCode(name: string | null | undefined) {
  const n = (name || '').trim().toLowerCase();
  return COUNTRY[n] || (/^[a-z]{2}$/.test(n) && Object.values(COUNTRY).includes(n) ? n : '');
}

// --- budget ------------------------------------------------------------------

const daysIn = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();

/**
 * Pure: whether `cost` more requests keep this month on an even pace. By the end of day d of an n-day month at most
 * ceil(limit × d / n) are spent, so extra runs early in the month (search runs, ?all=1) can't burn the allowance.
 */
export function paceAllows(used: number, limit: number, now = new Date(), cost = 1) {
  return used + cost <= Math.min(limit, Math.ceil((limit * now.getUTCDate()) / daysIn(now)));
}

/**
 * Pure: keyword slots a user gets, each one request a day. JSEARCH_KEYWORDS when set; else what the monthly limit pays
 * for over a 31-day month, less the remote slot (180 → 5 a day → 4 keyword slots + remote). Never more than keywords.
 */
export function jsearchSlotCount(keywords: number, remote: boolean, env = process.env.JSEARCH_KEYWORDS, limit = MONTHLY_LIMIT(), pages = PAGES()) {
  const perDay = Math.floor(limit / 31 / pages);
  const n = env ? Number(env) : perDay - (remote ? 1 : 0);
  return Math.max(0, Math.min(keywords, Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1));
}

/**
 * Pure: the narrowest date_posted that still covers the days between two visits of one keyword. Never under a week:
 * Austria has few postings per role a day, and a query that fills its 10 results is what a request pays for.
 */
export function datePostedFor(periodDays: number): 'week' | 'month' {
  return periodDays <= 7 ? 'week' : 'month';
}

/** Words Google reads literally ("product designer + frontend"): symbols out, spaces collapsed. */
const cleanKeyword = (k: string) => withRole(k.replace(/[+&/|,;()]+/g, ' ').replace(/\s+/g, ' ').trim());
/** A bare skill ("react", "next.js") finds few postings on Google for Jobs; "react developer" finds the roles. */
const ROLE = /\b(developer|engineer|entwickler\w*|developer:?in|designer|programmer|programmierer\w*|architect|lead|manager|specialist|consultant)\b/i;
const withRole = (k: string) => (!k || ROLE.test(k) ? k : `${k} developer`);

// Every field may be missing or null; one odd field doesn't drop the posting.
const text = z.string().nullish().catch(null);
const num = z.number().nullish().catch(null);
const flag = z.boolean().nullish().catch(null);
const jobSchema = z.object({
  job_id: z.string().min(1),
  job_title: text,
  employer_name: text,
  job_publisher: text,
  job_apply_link: text,
  job_apply_is_direct: flag,
  apply_options: z.array(z.object({ publisher: text, apply_link: text, is_direct: flag })).nullish().catch(null),
  job_description: text,
  job_is_remote: flag,
  job_city: text,
  job_state: text,
  job_country: text,
  job_location: text,
  job_posted_at_datetime_utc: text,
  job_min_salary: num,
  job_max_salary: num,
  job_salary_currency: text,
  job_salary_period: text,
});

/**
 * The employer's own apply link when there is one; else the option closest to the employer (their ATS,
 * karriere.at or their own site), then boards like LinkedIn or StepStone, and mirror sites (jobs.lilylifestyle.co.uk,
 * Jooble…) only when nothing else is offered (lib/jobs/hosts.ts). A posting is never dropped for its link.
 */
export function applyLink(job: z.infer<typeof jobSchema>): string {
  const direct = job.apply_options?.find((o) => o.is_direct && o.apply_link)?.apply_link;
  if (direct) return direct;
  const links = [job.job_apply_link, ...(job.apply_options || []).map((o) => o.apply_link)].filter((l): l is string => Boolean(l));
  return links.reduce((best, l) => (urlRank(l) > urlRank(best) ? l : best), links[0] || '');
}

import { viaLine } from './via';
export { viaLine, viaOf } from './via';

export function parseJSearch(data: unknown): RawJob[] {
  const list = (data as { data?: unknown })?.data;
  const rows = Array.isArray(list) ? list : Array.isArray((list as { jobs?: unknown })?.jobs) ? (list as { jobs: unknown[] }).jobs : [];
  const out: RawJob[] = [];
  for (const raw of rows) {
    const parsed = jobSchema.safeParse(raw);
    if (!parsed.success) continue;
    const j = parsed.data;
    const url = applyLink(j);
    if (!url || !j.job_title) continue;
    const place = j.job_location || [j.job_city, j.job_state, j.job_country].filter(Boolean).join(', ');
    const yearly = !j.job_salary_period || /year/i.test(j.job_salary_period);
    const via = j.job_publisher?.trim();
    out.push({
      externalId: `jsearch:${j.job_id}`,
      company: j.employer_name || undefined,
      title: j.job_title,
      location: place || (j.job_is_remote ? 'Remote' : undefined),
      remote: Boolean(j.job_is_remote),
      description: `${(j.job_description || '').trim().slice(0, 18_000)}${via ? `\n\n${viaLine(via)}` : ''}`,
      salaryMin: yearly && j.job_min_salary ? Math.round(j.job_min_salary) : undefined,
      salaryMax: yearly && j.job_max_salary ? Math.round(j.job_max_salary) : undefined,
      currency: j.job_salary_currency || undefined,
      postedAt: j.job_posted_at_datetime_utc ? new Date(j.job_posted_at_datetime_utc) : undefined,
      url,
    });
  }
  return out;
}

/** The source URL for a user and keyword. The user id in the fragment picks whose key pays. */
export function jsearchSourceUrl(userId: string, keyword: string, place: { city?: string | null; country?: string | null; remote?: boolean }) {
  const where = [place.city, place.country].filter(Boolean).join(', ');
  const query = `${keyword.trim().toLowerCase()}${where ? ` in ${where}` : ''}`;
  const country = countryCode(place.country);
  const u = new URL('https://jsearch.local/search-v2');
  u.searchParams.set('query', query);
  if (country) u.searchParams.set('country', country);
  u.searchParams.set('date_posted', 'week');
  if (place.remote === false) u.searchParams.set('work_from_home', 'false');
  return `${u.toString()}#user=${userId}`;
}

/**
 * One rotating slot: the keyword list is stored in the URL and each day's fetch picks a different one, so
 * two slots walk the whole list at two requests a day. `remote` asks for remote jobs open to the country
 * (Google for Jobs' work-from-home filter + country), e.g. remote-EU roles that hire in Austria.
 */
export function jsearchRotatingUrl(userId: string, keywords: string[], slot: { index: number; of: number; remote?: boolean }, place: { city?: string | null; country?: string | null }) {
  const country = countryCode(place.country);
  const u = new URL('https://jsearch.local/search-v2');
  u.searchParams.set('kws', keywords.map((k) => k.trim().toLowerCase().replace(/\|/g, ' ')).filter(Boolean).join('|'));
  u.searchParams.set('slot', `${slot.index}/${slot.of}`);
  if (slot.remote) u.searchParams.set('work_from_home', 'true');
  else {
    const where = [place.city, place.country].filter(Boolean).join(', ');
    if (where) u.searchParams.set('in', where);
  }
  if (country) u.searchParams.set('country', country);
  return `${u.toString()}#user=${userId}`;
}

/**
 * Request parameters for one fetch: a rotating URL becomes today's keyword query; a plain URL is used as is. Pure.
 * A city slot alternates between the city and the whole country on each round through the list ("frontend developer
 * in Vienna, Austria", next time "… in Austria"): the city query alone often returned two or three postings a week.
 * date_posted spans the days until the keyword comes round again (datePostedFor).
 */
export function jsearchParams(url: string, now = new Date()): URLSearchParams {
  const q = new URL(url).searchParams;
  const kws = q.get('kws');
  if (kws == null) return q;
  const list = kws.split('|').filter(Boolean);
  const [index, of] = (q.get('slot') || '0/1').split('/').map(Number);
  const day = Math.floor(now.getTime() / 864e5);
  const step = day * (of || 1) + (index || 0);
  const keyword = cleanKeyword(list.length ? list[((step % list.length) + list.length) % list.length] : 'software engineer');
  const round = list.length ? Math.floor(step / list.length) : 0;
  const out = new URLSearchParams();
  const where = q.get('in') || '';
  const parts = where.split(',').map((x) => x.trim()).filter(Boolean);
  const place = round % 2 === 1 && parts.length > 1 ? parts[parts.length - 1] : where;
  out.set('query', q.get('work_from_home') === 'true' ? `${keyword} remote` : `${keyword}${place ? ` in ${place}` : ''}`);
  for (const k of ['country', 'work_from_home']) if (q.get(k)) out.set(k, q.get(k)!);
  out.set('date_posted', datePostedFor(Math.ceil(Math.max(1, list.length) / Math.max(1, of || 1))));
  return out;
}

// --- keys --------------------------------------------------------------------

/** Stored encrypted as "host:key" in ApiKey (provider "jsearch"). */
export async function saveJSearchKey(userId: string, host: JSearchHost, key: string) {
  const prisma = getPrisma();
  await prisma.apiKey.updateMany({ where: { userId, provider: 'jsearch' }, data: { isActive: false, encryptedKey: '', iv: '', authTag: '' } });
  await prisma.apiKey.create({ data: { userId, provider: 'jsearch', ...encryptApiKey(`${host}:${key}`), isActive: true } });
}

export async function deleteJSearchKey(userId: string) {
  await getPrisma().apiKey.updateMany({ where: { userId, provider: 'jsearch' }, data: { isActive: false, encryptedKey: '', iv: '', authTag: '' } });
}

/** The user's key, or the owner's env key; null when JSearch isn't set up for them. */
export async function jsearchKeyFor(userId: string): Promise<{ host: JSearchHost; key: string; own: boolean } | null> {
  const prisma = getPrisma();
  const row = await prisma.apiKey.findFirst({ where: { userId, provider: 'jsearch', isActive: true }, orderBy: { createdAt: 'desc' } });
  if (row) {
    try {
      const plain = decryptApiKey(row.encryptedKey, row.iv, row.authTag);
      const [host, ...rest] = plain.split(':');
      if ((host === 'openwebninja' || host === 'rapidapi') && rest.length) return { host, key: rest.join(':'), own: true };
    } catch {
      /* broken row: fall through */
    }
  }
  const envKey = process.env.JSEARCH_API_KEY?.trim();
  const owner = process.env.OWNER_TELEGRAM_ID?.trim();
  if (envKey && owner) {
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { telegramId: true } });
    if (u?.telegramId === owner) return { host: process.env.JSEARCH_HOST === 'rapidapi' ? 'rapidapi' : 'openwebninja', key: envKey, own: false };
  }
  return null;
}

export async function jsearchKeyInfo(userId: string) {
  const row = await getPrisma().apiKey.findFirst({ where: { userId, provider: 'jsearch', isActive: true }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  return row ? { addedAt: row.createdAt.toISOString() } : null;
}

// --- monthly usage -----------------------------------------------------------

const month = (d = new Date()) => d.toISOString().slice(0, 7);

/** "2026-10:37" → 37 for this month, 0 for an older month. */
export function usedThisMonth(status: string | null | undefined, now = new Date()): number {
  const [m, n] = (status || '').split(':');
  return m === month(now) ? Number(n) || 0 : 0;
}

export async function jsearchUsage(userId: string) {
  const row = await getPrisma().cronJob.findUnique({ where: { name: `jsearch:${userId}` } });
  return { used: usedThisMonth(row?.lastStatus), limit: MONTHLY_LIMIT() };
}

/**
 * Takes `cost` requests from this month's allowance, or throws when it's used up or ahead of the even pace.
 * Compare-and-set on the stored counter: one fetch-jobs run reads several JSearch sources at once, and a plain
 * read-then-write let them all write the same count (5 requests were counted as 2, 2026-12-03).
 */
async function takeRequest(userId: string, cost = 1) {
  const prisma = getPrisma();
  const name = `jsearch:${userId}`;
  const limit = MONTHLY_LIMIT();
  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await prisma.cronJob.findUnique({ where: { name } });
    const used = usedThisMonth(row?.lastStatus);
    if (used + cost > limit) throw new JSearchError(`JSearch monthly limit reached (${used}/${limit}).`);
    if (!paceAllows(used, limit, new Date(), cost)) throw new JSearchError(`JSearch: ${used}/${limit} used, ahead of this month's even pace; next request tomorrow.`);
    const lastStatus = `${month()}:${used + cost}`;
    if (!row) {
      try {
        await prisma.cronJob.create({ data: { name, lastStatus, lastRunAt: new Date() } });
        return;
      } catch {
        continue; // another fetch created it first
      }
    }
    const { count } = await prisma.cronJob.updateMany({ where: { name, lastStatus: row.lastStatus }, data: { lastStatus, lastRunAt: new Date() } });
    if (count) return;
  }
  throw new JSearchError('JSearch: usage counter busy, skipped this run.');
}

export class JSearchSource implements JobSource {
  constructor(private config: JobSourceConfig) {}

  async fetch(): Promise<RawJob[]> {
    const [url, frag] = this.config.sourceUrl.split('#');
    const userId = new URLSearchParams(frag || '').get('user');
    if (!userId) throw new JSearchError('JSearch source without a user');
    const creds = await jsearchKeyFor(userId);
    if (!creds) throw new JSearchError('No JSearch key: add one in Settings.');
    const pages = PAGES();
    await takeRequest(userId, pages);
    const host = HOSTS[creds.host];
    const target = new URL(`${host.base}/search-v2`);
    jsearchParams(url).forEach((v, k) => target.searchParams.set(k, v));
    if (pages > 1) target.searchParams.set('num_pages', String(pages));
    const res = await fetch(target, { headers: { ...host.headers(creds.key), accept: 'application/json' }, signal: AbortSignal.timeout(38_000) });
    if (res.status === 401 || res.status === 403) throw new JSearchError('JSearch refused the key (check it in Settings).');
    if (res.status === 429) throw new JSearchError('JSearch plan limit reached for now.');
    if (!res.ok) throw new JSearchError(`JSearch answered ${res.status}.`);
    return parseJSearch(await res.json());
  }
}
