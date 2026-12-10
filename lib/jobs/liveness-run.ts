import { getPrisma } from '@/lib/db/prisma';
import { safeFetchText } from '@/lib/net/safe-fetch';
import { SCRAPER_UA } from '@/lib/scrapers/polite';
import { needsLocalFetch } from '@/lib/agent/local-sources';
import { getOwner } from '@/lib/agent/api';
import { pageLiveness, parseChecked, shouldAutoClose, type Liveness } from './liveness';

/**
 * Closes dead postings that ingest can't close (scrapers, JSearch, careers pages): first by age
 * (shouldAutoClose, DB only), then by opening the posting pages of each user's top matches not seen
 * for 3 days, owner first. Dead → isActive false (never deleted, V4). Alive → updatedAt (last seen)
 * refreshes. Unknown → retried after 3 days. Runs inside the follow-ups cron with its own budget.
 */

const DAY = 864e5;
const KV = 'liveness:checked';
export const LIVENESS_PER_RUN = () => Math.max(0, Number(process.env.LIVENESS_PER_RUN || 30));

export async function autoCloseStale(now = new Date()) {
  const prisma = getPrisma();
  const d21 = new Date(now.getTime() - 21 * DAY);
  const d30 = new Date(now.getTime() - 30 * DAY);
  const rows = await prisma.job.findMany({
    where: {
      isActive: true,
      source: { sourceType: { notIn: ['manual', 'agent', 'careers'] } },
      AND: [
        { OR: [{ postedAt: { lt: d30 } }, { postedAt: null, createdAt: { lt: d30 } }] },
        { OR: [{ updatedAt: { lt: d21 } }, { source: { sourceType: 'jsearch' } }] },
      ],
    },
    select: { id: true, updatedAt: true, createdAt: true, postedAt: true, source: { select: { sourceType: true, lastSuccessAt: true } } },
    take: 2000,
  });
  const ids = rows
    .filter((j) => shouldAutoClose({ ...j, sourceType: j.source.sourceType, sourceLastSuccessAt: j.source.lastSuccessAt }, now))
    .map((j) => j.id);
  if (ids.length) await prisma.job.updateMany({ where: { id: { in: ids } }, data: { isActive: false } });
  return ids.length;
}

type Candidate = { id: string; url: string; title: string };

async function pickCandidates(max: number, skip: Record<string, number>): Promise<Candidate[]> {
  const prisma = getPrisma();
  const owner = await getOwner();
  const others = await prisma.user.findMany({ where: { profile: { isNot: null }, ...(owner ? { id: { not: owner.id } } : {}) }, select: { id: true }, orderBy: { updatedAt: 'desc' }, take: 20 });
  const users = [...(owner ? [owner.id] : []), ...others.map((u) => u.id)];
  const stale = new Date(Date.now() - 3 * DAY);
  const onVercel = Boolean(process.env.VERCEL);
  const picked = new Map<string, Candidate>();
  for (const userId of users) {
    if (picked.size >= max) break;
    const rows = await prisma.jobMatch.findMany({
      where: { userId, filtered: false, score: { gte: 50 }, job: { isActive: true, updatedAt: { lt: stale } } },
      orderBy: { score: 'desc' },
      take: 60,
      select: { job: { select: { id: true, url: true, title: true, source: { select: { sourceType: true, lastError: true } } } } },
    });
    for (const { job } of rows) {
      if (picked.size >= max) break;
      if (picked.has(job.id) || skip[job.id] || !/^https?:\/\//i.test(job.url)) continue;
      // ponytail: boards that block Vercel (LOCAL_SCRAPE_TYPES, blocked scrapers) are skipped here; the local runner could check them later.
      if (onVercel && needsLocalFetch(job.source)) continue;
      picked.set(job.id, { id: job.id, url: job.url, title: job.title });
    }
  }
  return [...picked.values()];
}

async function check(c: Candidate, deadline: number): Promise<Liveness> {
  const timeoutMs = Math.min(8_000, deadline - Date.now() - 1_000);
  if (timeoutMs < 3_000) return 'unknown';
  try {
    const res = await safeFetchText(c.url, {
      headers: { 'user-agent': SCRAPER_UA, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en,de;q=0.8' },
      timeoutMs,
      maxBytes: 1_500_000,
    });
    return pageLiveness({ requestedUrl: c.url, url: res.url, status: res.status, text: res.text, title: c.title });
  } catch {
    return 'unknown'; // timeouts, DNS, refused links: never dead
  }
}

export async function checkLiveness(deadline: number, max = LIVENESS_PER_RUN()) {
  const prisma = getPrisma();
  const closedByAge = await autoCloseStale();
  const stats = { closedByAge, checked: 0, dead: 0, alive: 0, unknown: 0 };
  if (!max) return stats;
  const kv = await prisma.cronJob.findUnique({ where: { name: KV } });
  const skip = parseChecked(kv?.lastError);
  const queue = await pickCandidates(max, skip);
  const dead: string[] = [];
  const alive: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < queue.length && Date.now() < deadline - 4_000) {
      const c = queue[next++];
      const verdict = await check(c, deadline);
      stats.checked++;
      stats[verdict]++;
      if (verdict === 'dead') dead.push(c.id);
      else if (verdict === 'alive') alive.push(c.id);
      else skip[c.id] = Date.now();
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (dead.length) await prisma.job.updateMany({ where: { id: { in: dead } }, data: { isActive: false } });
  if (alive.length) await prisma.job.updateMany({ where: { id: { in: alive } }, data: { updatedAt: new Date() } });
  const lastError = JSON.stringify(skip);
  await prisma.cronJob.upsert({ where: { name: KV }, create: { name: KV, lastRunAt: new Date(), lastStatus: 'success', lastError }, update: { lastRunAt: new Date(), lastStatus: 'success', lastError } });
  return stats;
}
