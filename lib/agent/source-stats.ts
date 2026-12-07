import { getPrisma } from '@/lib/db/prisma';

/**
 * Read-only yield of the user's sources over the last `hours`: per source, jobs it returned (`seen`: rows the fetch
 * touched, so updatedAt is in the window), how many of those were new, how many the model scored for the user (the rest
 * were dropped by the rule pre-filter or are still queued), and the best score.
 * Totals per source type on top. Only numbers, company names and source labels; no job text.
 */
export async function sourceStats(userId: string, hours = 24, type?: string) {
  const prisma = getPrisma();
  const since = new Date(Date.now() - hours * 3_600_000);
  const profile = await prisma.profile.findUnique({ where: { userId }, select: { sourceIds: true } });
  const sources = await prisma.jobSource.findMany({
    where: { id: { in: profile?.sourceIds ?? [] }, ...(type ? { sourceType: type } : {}) },
    select: { id: true, company: true, sourceType: true, isActive: true, lastFetchedAt: true, lastSuccessAt: true, lastError: true },
  });
  const ids = sources.map((s) => s.id);
  const [seen, fresh, scored] = await Promise.all([
    prisma.job.groupBy({ by: ['sourceId'], where: { sourceId: { in: ids }, updatedAt: { gte: since } }, _count: { _all: true } }),
    prisma.job.groupBy({ by: ['sourceId'], where: { sourceId: { in: ids }, createdAt: { gte: since } }, _count: { _all: true } }),
    prisma.jobMatch.findMany({ where: { userId, filtered: false, job: { sourceId: { in: ids }, updatedAt: { gte: since } } }, select: { score: true, job: { select: { sourceId: true } } } }),
  ]);
  const count = (rows: { sourceId: string; _count: { _all: number } }[]) => new Map(rows.map((r) => [r.sourceId, r._count._all]));
  const seenBy = count(seen);
  const newBy = count(fresh);
  const scores = new Map<string, number[]>();
  for (const m of scored) scores.set(m.job.sourceId, [...(scores.get(m.job.sourceId) ?? []), m.score]);

  const rows = sources.map((s) => {
    const sc = scores.get(s.id) ?? [];
    return {
      source: s.company, type: s.sourceType, active: s.isActive,
      seen: seenBy.get(s.id) ?? 0, new: newBy.get(s.id) ?? 0, scored: sc.length, scored70: sc.filter((x) => x >= 70).length, best: sc.length ? Math.max(...sc) : null,
      lastFetchedAt: s.lastFetchedAt?.toISOString() ?? null, lastSuccessAt: s.lastSuccessAt?.toISOString() ?? null, lastError: s.lastError?.slice(0, 200) ?? null,
    };
  }).sort((a, b) => b.seen - a.seen);

  const byType: Record<string, { sources: number; fetchedInWindow: number; seen: number; new: number; scored70: number }> = {};
  for (const r of rows) {
    const t = (byType[r.type] ??= { sources: 0, fetchedInWindow: 0, seen: 0, new: 0, scored70: 0 });
    t.sources++;
    if (r.lastFetchedAt && r.lastFetchedAt >= since.toISOString()) t.fetchedInWindow++;
    t.seen += r.seen;
    t.new += r.new;
    t.scored70 += r.scored70;
  }
  return { since: since.toISOString(), hours, byType, sources: rows };
}
