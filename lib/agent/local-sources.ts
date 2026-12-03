import { z } from 'zod';
import type { RawJob } from '@/lib/sources/types';
import { scrubPersonal } from '@/lib/scrapers/polite';

/**
 * Sites that block Vercel's IPs are fetched by the owner's own machine (scripts/scheduler/local-scrape.mts) and
 * handed to /api/agent/local-sources: DEVjobs.at answers 403 there, StepStone.at never answers Vercel at all (every
 * fetch timed out after 45 s, while the same page loads in under a second from a home connection, checked 2026-12-03).
 * LOCAL_SCRAPE_TYPES lists source types always fetched locally, and never from Vercel (ingestSource skips them);
 * any scraper or careers source whose last fetch was blocked (403/401/429, bot check) is offered too.
 */
export const DEFAULT_LOCAL_TYPES = 'scrape:devjobs,scrape:stepstone';
export function localTypes() {
  return (process.env.LOCAL_SCRAPE_TYPES ?? DEFAULT_LOCAL_TYPES).split(',').map((s) => s.trim()).filter(Boolean);
}

export function needsLocalFetch(s: { sourceType: string; lastError: string | null }, types = localTypes()) {
  if (types.includes(s.sourceType)) return true;
  const fetchable = s.sourceType === 'careers' || s.sourceType.startsWith('scrape:');
  return fetchable && /\b(?:HTTP|answered) (?:401|403|429)\b|blocked by a bot check/i.test(s.lastError || '');
}

const text = (max: number) => z.string().trim().max(max * 4).transform((v) => v.slice(0, max));
const job = z.object({
  externalId: text(200).pipe(z.string().min(1)),
  company: text(160).optional(),
  title: text(300).pipe(z.string().min(2)),
  location: text(200).optional(),
  remote: z.boolean().default(false),
  description: z.string().max(200_000).default('').transform((v) => scrubPersonal(v).slice(0, 20_000)),
  salaryMin: z.number().finite().positive().optional(),
  salaryMax: z.number().finite().positive().optional(),
  currency: text(8).optional(),
  postedAt: z.coerce.date().optional().catch(undefined),
  url: z.url({ protocol: /^https?$/ }).max(1000),
});
export const localBatch = z.object({ sourceId: z.string().min(1).max(64), jobs: z.array(job).max(120) });

/** Pure: the runner's POST body → source id + RawJobs, or an error message. */
export function parseLocalBatch(body: unknown): { sourceId: string; jobs: RawJob[] } | { error: string } {
  const r = localBatch.safeParse(body);
  if (!r.success) return { error: r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  return { sourceId: r.data.sourceId, jobs: r.data.jobs.map((j) => ({ ...j, postedAt: j.postedAt && !Number.isNaN(j.postedAt.getTime()) ? j.postedAt : undefined })) };
}
