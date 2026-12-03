import type { JobSource, JobSourceConfig, RawJob } from '@/lib/sources/types';
import { PLATFORMS, scrapeDetail, scrapePlatform } from './platforms';
export { scrapeDetail };

export const SCRAPER_TYPES = PLATFORMS.filter((p) => p.status === 'enabled').map((p) => `scrape:${p.id}`);

/** Telegram ids allowed to use the scrapers: OWNER_TELEGRAM_ID + SCRAPER_TELEGRAM_IDS (comma-separated). */
export function scraperAllowlist() {
  return new Set(
    [process.env.OWNER_TELEGRAM_ID, ...(process.env.SCRAPER_TELEGRAM_IDS || '').split(',')]
      .map((x) => x?.trim())
      .filter((x): x is string => Boolean(x)),
  );
}

/** Feature flag: OWNER_SCRAPERS=true AND the user's Telegram id is on the allowlist. */
export function scrapersEnabledFor(user: { telegramId?: string | null } | null | undefined) {
  // Temporary: SCRAPER_ALLOW_ALL=true opens scrapers to every user (shared caps/cache still apply).
  // Revert: SCRAPER_ALLOW_ALL=false and list ids in SCRAPER_TELEGRAM_IDS.
  if (process.env.OWNER_SCRAPERS === 'true' && process.env.SCRAPER_ALLOW_ALL === 'true') return Boolean(user);
  return process.env.OWNER_SCRAPERS === 'true' && Boolean(user?.telegramId) && scraperAllowlist().has(user!.telegramId!);
}

/** Scraped sources are shared rows (same keyword+city => same row for all users); refetch at most this often. */
export const SCRAPE_FRESH_MS = Number(process.env.SCRAPER_FRESH_HOURS || 12) * 3600 * 1000;

export function scraperSourceUrl(platformId: string, keyword: string, city: string) {
  const p = PLATFORMS.find((x) => x.id === platformId)!;
  return `${p.searchUrl!(keyword, city)}#scrape`;
}

/**
 * Pure: the owner's scraper source rows for the first three keywords on every enabled platform, plus karriere.at
 * Austria-wide for remote. A platform with fixed pages (DEVjobs.at: one per technology) gets one row per distinct
 * page, labelled with the page and not the keyword, so "frontend" and "javascript" never fetch the same page twice.
 */
export function scraperSpecs(keywords: string[], city: string, remote: boolean, platforms = PLATFORMS) {
  const kws = [...new Set(keywords.map((k) => k.trim().toLowerCase()).filter(Boolean))];
  const enabled = platforms.filter((p) => p.status === 'enabled' && p.searchUrl);
  const specs = enabled.flatMap((p) => {
    const where = p.anyCity ? 'oesterreich' : city;
    return [...new Set(kws.slice(0, 3).map((k) => p.pageKey?.(k) ?? k))].map((k) => ({
      company: `${p.name} · ${k} · ${where}`,
      sourceType: `scrape:${p.id}`,
      sourceUrl: `${p.searchUrl!(k, where)}#scrape`,
      sector: 'scrape',
    }));
  });
  // karriere.at across all of Austria, home-office jobs only: remote roles you can take from Austria.
  const karriere = enabled.find((p) => p.id === 'karriere');
  if (remote && karriere) {
    for (const k of kws.slice(0, 2)) {
      specs.push({ company: `${karriere.name} · ${k} · oesterreich`, sourceType: 'scrape:karriere', sourceUrl: `${karriere.searchUrl!(k, 'oesterreich')}#scrape`, sector: 'scrape' });
    }
  }
  return [...new Map(specs.map((x) => [x.sourceUrl, x])).values()];
}

/** Adapter for the job-source factory. Refuses to run unless the global flag is on. */
export class ScraperSource implements JobSource {
  constructor(private config: JobSourceConfig) {}
  async fetch(): Promise<RawJob[]> {
    if (process.env.OWNER_SCRAPERS !== 'true') return [];
    const id = this.config.sourceType.replace(/^scrape:/, '');
    const [, kw, city] = this.config.company.split(' · ');
    // List page only: detail pages are fetched later, just for the top candidates (see enrichThin).
    return scrapePlatform(id, kw || '', city || 'wien', { details: Number(process.env.SCRAPER_LIST_DETAILS || 0) });
  }
}

export { PLATFORMS };
