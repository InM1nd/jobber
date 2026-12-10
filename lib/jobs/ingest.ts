import type { JobSource as DbSource } from '@prisma/client';
import { getPrisma } from '@/lib/db/prisma';
import { hiringCompany, jobUrlKey, makeDedupeKey } from './dedupe';
import { stripInvisible } from './posting-guard';
import { fetchJobsFromSource } from '@/lib/sources/factory';
import { SCRAPE_FRESH_MS } from '@/lib/scrapers';
import { JSEARCH_FRESH_MS } from '@/lib/sources/jsearch';
import { localTypes } from '@/lib/agent/local-sources';
import type { RawJob } from '@/lib/sources/types';

/**
 * Company ATS boards return every open job in one response, so a job missing from it was taken down.
 * Keyword boards, aggregators and scrapers return search results: a missing job there means nothing.
 */
export const FULL_LIST_TYPES = ['greenhouse', 'ashby', 'lever', 'workable', 'personio', 'recruitee', 'teamtailor', 'bamboohr', 'smartrecruiters'];
/** Boards whose one response stops at a page size: a reply that fills the page may be partial. */
const PAGE_SIZE: Record<string, number> = { smartrecruiters: 100 };
/** Closing checks the whole reply, not the first `maxJobs` stored, up to this size. */
export const CLOSE_CAP = 1000;

/** Whether a fetch result is complete enough to close the jobs it no longer lists. */
export function closesMissing(sourceType: string, seen: number, cap = CLOSE_CAP) {
  // Zero is more often a hiccup (API change, block) than a company with no openings; a capped list is partial.
  const type = sourceType.toLowerCase();
  return FULL_LIST_TYPES.includes(type) && seen > 0 && seen < Math.min(cap, PAGE_SIZE[type] ?? Infinity);
}

/**
 * urlKey has no unique index, and the fetch cron runs several sources at once, so two sources can store the
 * same posting in the same second (or an update can rewrite a row's keys onto another job's). Of copies
 * that share a key, the oldest active one stays; this source's newer copies are returned to be closed.
 */
async function newerTwins(sourceId: string, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const list = [...new Set(keys)];
  const jobs = await getPrisma().job.findMany({
    where: { isActive: true, OR: [{ urlKey: { in: list } }, { dedupeKey: { in: list } }] },
    select: { id: true, sourceId: true, externalId: true, urlKey: true, dedupeKey: true, createdAt: true },
  });
  return pickNewerTwins(sourceId, jobs);
}

type TwinRow = { id: string; sourceId: string; externalId: string; urlKey: string | null; dedupeKey: string | null; createdAt: Date };
/** Pure part of newerTwins: externalIds of `sourceId`'s rows that share a key with an older row. */
export function pickNewerTwins(sourceId: string, jobs: TwinRow[]): Set<string> {
  const oldest = new Map<string, TwinRow>();
  const byAge = [...jobs].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const out = new Set<string>();
  for (const j of byAge) {
    for (const k of [j.urlKey, j.dedupeKey]) {
      if (!k) continue;
      const first = oldest.get(k);
      if (!first) oldest.set(k, j);
      else if (first.id !== j.id && j.sourceId === sourceId) out.add(j.externalId);
    }
  }
  return out;
}

type KnownRow = { id: string; sourceId: string; sourceActive: boolean; dedupeKey: string | null; urlKey: string | null };
/**
 * Pure: stored copies to move onto `sourceId`. A fresh posting that matches a job only a switched-off source holds
 * (e.g. the old keyword-labelled row for the same DEVjobs.at page, or a JSearch row for an old keyword) takes that job
 * over, so it lands back in the pool of whoever reads the live source. A match from a live source stays where it is.
 */
export function pickAdoptions(sourceId: string, fresh: Array<{ externalId: string; keys: string[] }>, known: KnownRow[]): Array<{ jobId: string; externalId: string }> {
  const taken = new Set<string>();
  const out: Array<{ jobId: string; externalId: string }> = [];
  for (const r of fresh) {
    const hits = known.filter((k) => k.sourceId !== sourceId && r.keys.some((key) => key === k.dedupeKey || key === k.urlKey));
    if (!hits.length || hits.some((k) => k.sourceActive)) continue;
    const job = hits.find((k) => !taken.has(k.id));
    if (!job) continue;
    taken.add(job.id);
    out.push({ jobId: job.id, externalId: r.externalId });
  }
  return out;
}

/**
 * Fetches one source and upserts its jobs. Returns how many jobs it saw. `fetched`: jobs a trusted runner already
 * fetched for this source (the owner's local scraper for sites that block Vercel, /api/agent/local-sources).
 */
export async function ingestSource(source: DbSource, maxJobs = 80, fetched?: RawJob[]): Promise<number> {
  if (fetched) return store(source, maxJobs, async () => fetched);
  // Shared scraper rows: one fetch serves every allowed user; don't refetch inside the window.
  if (source.sourceType.startsWith('scrape:') && source.lastSuccessAt && Date.now() - source.lastSuccessAt.getTime() < SCRAPE_FRESH_MS) return 0;
  if (source.sourceType === 'manual' || source.sourceType === 'agent') return 0;
  // Sites that don't answer Vercel come from the owner's local runner only (/api/agent/local-sources).
  if (localTypes().includes(source.sourceType)) return 0;
  // JSearch costs the user's monthly requests: once a day is plenty.
  if (source.sourceType === 'jsearch' && source.lastFetchedAt && Date.now() - source.lastFetchedAt.getTime() < JSEARCH_FRESH_MS) return 0;
  // A company's own careers page: one request a day is polite and enough.
  if (source.sourceType === 'careers' && source.lastFetchedAt && Date.now() - source.lastFetchedAt.getTime() < JSEARCH_FRESH_MS) return 0;
  return store(source, maxJobs, () => fetchJobsFromSource({
    company: source.company,
    sector: source.sector || undefined,
    sourceType: source.sourceType,
    sourceUrl: source.sourceUrl,
    careersUrl: source.careersUrl || undefined,
  }));
}

async function store(source: DbSource, maxJobs: number, fetch: () => Promise<RawJob[]>): Promise<number> {
  const prisma = getPrisma();
  try {
    const all = await fetch();
    const jobs = all.slice(0, maxJobs);

    // Batched: 2 lookups + 1 createMany + updates in one transaction (was 3 queries per job).
    const rows = jobs.map((job) => {
      // A recruiter's repost ("Role @ Employer") is the employer's job: same company, so it dedupes with their own copy.
      const hiring = hiringCompany(job.title, job.company || source.company);
      const company = hiring?.company || job.company || source.company;
      const title = stripInvisible(hiring?.title || job.title);
      return {
        externalId: job.externalId,
        data: {
          company: hiring?.company || job.company || null,
          title,
          location: job.location,
          remote: job.remote,
          description: stripInvisible(job.description).slice(0, 20000),
          requirements: job.requirements,
          salaryMin: job.salaryMin,
          salaryMax: job.salaryMax,
          currency: job.currency,
          postedAt: job.postedAt && !Number.isNaN(job.postedAt.getTime()) ? job.postedAt : undefined,
          url: job.url,
          dedupeKey: makeDedupeKey(company, title, job.location),
          urlKey: jobUrlKey(job.url, source.sourceType),
        },
      };
    });
    const existing = new Set(
      (await prisma.job.findMany({ where: { sourceId: source.id, externalId: { in: rows.map((r) => r.externalId) } }, select: { externalId: true } })).map((j) => j.externalId),
    );
    const fresh = rows.filter((r) => !existing.has(r.externalId));
    // Same company + title + place, or the same posting link, already stored (from any source) = duplicate.
    const urlKeys = fresh.map((r) => r.data.urlKey).filter((k): k is string => Boolean(k));
    const known: KnownRow[] = fresh.length
      ? (
          await prisma.job.findMany({
            where: {
              OR: [{ dedupeKey: { in: fresh.map((r) => r.data.dedupeKey) } }, ...(urlKeys.length ? [{ urlKey: { in: urlKeys } }] : [])],
              // A job one user added by hand (or an agent found) lives in a private source: it must not hide the board copy
              // from everyone else's pool.
              source: { OR: [{ sector: null }, { sector: { notIn: ['manual', 'agent'] } }] },
            },
            select: { id: true, sourceId: true, dedupeKey: true, urlKey: true, source: { select: { isActive: true } } },
          })
        ).map(({ source: s, ...j }) => ({ ...j, sourceActive: s.isActive }))
      : [];
    const dupes = new Set(known.flatMap((j) => [j.dedupeKey, j.urlKey]).filter((k): k is string => Boolean(k)));
    // Copies held only by switched-off sources move here (never deleted, V4): otherwise nobody's pool shows them.
    const adopt = pickAdoptions(source.id, fresh.map((r) => ({ externalId: r.externalId, keys: [r.data.dedupeKey, r.data.urlKey].filter((k): k is string => Boolean(k)) })), known);
    const freshBy = new Map(fresh.map((r) => [r.externalId, r]));
    for (let i = 0; i < adopt.length; i += 25) {
      await prisma.$transaction(
        adopt.slice(i, i + 25).map((a) =>
          prisma.job.update({ where: { id: a.jobId }, data: { sourceId: source.id, externalId: a.externalId, ...freshBy.get(a.externalId)!.data, isActive: true } }),
        ),
      );
    }
    const seen = new Set<string>();
    const isNew = (r: (typeof fresh)[number]) => {
      const keys = [r.data.dedupeKey, r.data.urlKey].filter((k): k is string => Boolean(k));
      if (keys.some((k) => dupes.has(k) || seen.has(k))) return false;
      keys.forEach((k) => seen.add(k));
      return true;
    };
    const toCreate = fresh.filter(isNew);
    if (toCreate.length) {
      await prisma.job.createMany({ data: toCreate.map((r) => ({ sourceId: source.id, externalId: r.externalId, ...r.data })), skipDuplicates: true });
    }
    const twins = await newerTwins(source.id, rows.flatMap((r) => [r.data.urlKey, r.data.dedupeKey]).filter((k): k is string => Boolean(k)));
    if (twins.size) await prisma.job.updateMany({ where: { sourceId: source.id, externalId: { in: [...twins] } }, data: { isActive: false } });
    const toUpdate = rows.filter((r) => existing.has(r.externalId) && !twins.has(r.externalId));
    for (let i = 0; i < toUpdate.length; i += 25) {
      await prisma.$transaction(
        toUpdate.slice(i, i + 25).map((r) =>
          prisma.job.update({ where: { sourceId_externalId: { sourceId: source.id, externalId: r.externalId } }, data: { ...r.data, isActive: true } }),
        ),
      );
    }

    // Taken down on the company's board → inactive: out of Matches, digests and drafts; the tracker says so.
    // Checked against the whole reply, so a board with more than maxJobs openings still closes its old jobs.
    if (closesMissing(source.sourceType, all.length)) {
      await prisma.job.updateMany({
        where: { sourceId: source.id, isActive: true, externalId: { notIn: all.map((j) => j.externalId) } },
        data: { isActive: false },
      });
    }

    await prisma.jobSource.update({
      where: { id: source.id },
      data: { lastFetchedAt: new Date(), lastSuccessAt: new Date(), lastError: null },
    });
    return jobs.length;
  } catch (error) {
    await prisma.jobSource.update({
      where: { id: source.id },
      data: { lastFetchedAt: new Date(), lastError: error instanceof Error ? error.message.slice(0, 500) : 'Unknown error' },
    });
    return 0;
  }
}
