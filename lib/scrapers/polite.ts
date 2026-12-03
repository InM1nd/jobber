import { request as httpsRequest } from 'node:https';
import { getPrisma } from '@/lib/db/prisma';

/**
 * Polite HTTP for the owner-only scrapers: identifiable UA, a pause between
 * requests to the same host, a small in-memory cache and a per-platform
 * daily page budget (stored in CronJob rows so it holds across instances).
 */

export const SCRAPER_UA = process.env.SCRAPER_USER_AGENT || 'JobberBot/1.0 (+https://jobber-kohl.vercel.app; personal job search, low volume)';
const DELAY_MS = Number(process.env.SCRAPER_DELAY_MS || 2500);
export const MAX_PAGES_PER_DAY = Number(process.env.SCRAPER_MAX_PAGES_PER_DAY || 12);

const g = globalThis as unknown as { scrapeLast?: Map<string, number>; scrapeCache?: Map<string, { at: number; body: string }> };
g.scrapeLast ??= new Map();
g.scrapeCache ??= new Map();
const CACHE_MS = 6 * 3600 * 1000;

/** Per-platform daily page caps (karriere.at: JSON search pages, 2 runs/day x ~10 queries x <=2 pages). */
const PLATFORM_PAGES: Record<string, number> = { karriere: 48, wearedevelopers: 60 };
/** Per-platform minimum gap between requests to the same host. */
const PLATFORM_DELAY: Record<string, number> = { karriere: 1200, wearedevelopers: 1500 };

export class BudgetError extends Error {}

async function takePage(platform: string) {
  if (process.env.SCRAPER_BUDGET === 'off') return;
  const name = `scrape:${platform}:${new Date().toISOString().slice(0, 10)}`;
  const prisma = getPrisma();
  const row = await prisma.cronJob.findUnique({ where: { name } });
  const used = Number(row?.lastStatus || 0);
  const max = Number(process.env[`SCRAPER_MAX_PAGES_${platform.toUpperCase()}`] || PLATFORM_PAGES[platform] || MAX_PAGES_PER_DAY);
  if (used >= max) throw new BudgetError(`${platform}: daily page budget (${max}) used`);
  await prisma.cronJob.upsert({ where: { name }, create: { name, lastStatus: '1' }, update: { lastStatus: String(used + 1) } });
}

/**
 * Platforms behind a Cloudflare rule that rejects Node's fetch (undici) with 403 but lets curl and node:https
 * through (DEVjobs.at, checked 2026-12-03): fetched with node:https instead, following up to 3 redirects.
 */
const NODE_HTTPS = new Set(['devjobs']);
function httpsGet(url: string, headers: Record<string, string>, ms: number, hops = 3): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { headers, timeout: ms }, (res) => {
      const next = res.headers.location;
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && next && hops > 0) {
        res.resume();
        const to = new URL(next, url);
        if (to.protocol !== 'https:') return reject(new Error(`redirect to ${to.protocol}`));
        return resolve(httpsGet(to.href, headers, ms, hops - 1));
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve(new Response(Buffer.concat(chunks).toString('utf8'), { status: res.statusCode || 500 })));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('The operation was aborted due to timeout')));
    req.on('error', reject);
    req.end();
  });
}

export async function politeGet(platform: string, url: string, opts: { json?: boolean } = {}): Promise<string> {
  const hit = g.scrapeCache!.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
  await takePage(platform);
  const host = new URL(url).host;
  // Reserve the next slot before waiting so parallel callers to one host queue up instead of firing together.
  const gap = Number(process.env[`SCRAPER_DELAY_${platform.toUpperCase()}_MS`] || PLATFORM_DELAY[platform] || DELAY_MS);
  const slot = Math.max(Date.now(), (g.scrapeLast!.get(host) || 0) + gap);
  g.scrapeLast!.set(host, slot);
  if (slot > Date.now()) await new Promise((r) => setTimeout(r, slot - Date.now()));
  // StepStone is slow from Vercel: longer timeout and one retry on timeout.
  const slow = platform === 'stepstone';
  const timeoutMs = Number(process.env[`SCRAPER_TIMEOUT_${platform.toUpperCase()}_MS`] || (slow ? 30_000 : 20_000));
  const headers: Record<string, string> = { 'user-agent': SCRAPER_UA, accept: opts.json ? 'application/json' : 'text/html,application/xhtml+xml', 'accept-language': 'de-AT,de;q=0.9,en;q=0.8', ...(opts.json ? { 'x-requested-with': 'XMLHttpRequest' } : {}) };
  const doFetch = (ms: number) =>
    NODE_HTTPS.has(platform) ? httpsGet(url, headers, ms) : fetch(url, { headers, signal: AbortSignal.timeout(ms), redirect: 'follow' });
  let res: Response;
  try {
    res = await doFetch(timeoutMs);
  } catch (e) {
    if (!slow || !/timeout|aborted/i.test(String((e as Error)?.message || e))) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    res = await doFetch(15_000);
  }
  const body = await res.text();
  if (!res.ok) throw new Error(`${platform}: HTTP ${res.status}`);
  if (/cf-chl|captcha|just a moment\.\.\./i.test(body.slice(0, 20000))) throw new Error(`${platform}: blocked by a bot check — stopping`);
  g.scrapeCache!.set(url, { at: Date.now(), body });
  return body;
}

/** Drop personal data from descriptions: e-mails, phone numbers, contact-person lines. */
export function scrubPersonal(text: string) {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email removed]')
    .replace(/(\+|00)\s?\d[\d\s/().-]{7,}\d/g, '[phone removed]')
    .split('\n')
    .filter((l) => !/(ansprechperson|ansprechpartner|kontaktperson|contact person|your contact|ihr kontakt|recruiter:|hr business partner:)/i.test(l))
    .join('\n');
}

export const slug = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
