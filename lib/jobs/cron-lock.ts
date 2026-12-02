import { getPrisma } from '@/lib/db/prisma';

/**
 * One run of a cron at a time across Vercel and the local scheduler (scripts/scheduler): a CronJob row
 * "lock:<name>" holds "busy until" in lastRunAt. Returns false when another run still holds it.
 * The lock simply expires, so a crashed run never blocks the next one for longer than `ms`.
 */
export async function takeCronLock(name: string, ms: number): Promise<boolean> {
  const prisma = getPrisma();
  const key = `lock:${name}`;
  const now = new Date();
  const until = new Date(now.getTime() + ms);
  const freed = await prisma.cronJob.updateMany({ where: { name: key, OR: [{ lastRunAt: null }, { lastRunAt: { lt: now } }] }, data: { lastRunAt: until, lastStatus: 'running' } });
  if (freed.count === 1) return true;
  return prisma.cronJob.create({ data: { name: key, lastRunAt: until, lastStatus: 'running' } }).then(() => true, () => false);
}

export async function releaseCronLock(name: string) {
  await getPrisma().cronJob.updateMany({ where: { name: `lock:${name}` }, data: { lastRunAt: new Date(0), lastStatus: 'idle' } }).catch(() => {});
}

/** Runs `work` under the lock; null when another run holds it. */
export async function withCronLock<T>(name: string, ms: number, work: () => Promise<T>): Promise<T | null> {
  if (!(await takeCronLock(name, ms))) return null;
  try {
    return await work();
  } finally {
    await releaseCronLock(name);
  }
}

/** "2026-12-02:3" day counters in CronJob.lastStatus (pure): today's count, 0 for another day. */
export function countToday(status: string | null | undefined, now = new Date()) {
  const [day, n] = (status || '').split(':');
  return day === now.toISOString().slice(0, 10) ? Number(n) || 0 : 0;
}

/** Takes one of `max` runs allowed today for `name`: today's run number (1…max), or false when they're used up. */
export async function takeDailyRun(name: string, max: number): Promise<number | false> {
  const prisma = getPrisma();
  const key = `runs:${name}`;
  const row = await prisma.cronJob.findUnique({ where: { name: key } });
  const used = countToday(row?.lastStatus);
  if (used >= max) return false;
  const lastStatus = `${new Date().toISOString().slice(0, 10)}:${used + 1}`;
  await prisma.cronJob.upsert({ where: { name: key }, create: { name: key, lastStatus, lastRunAt: new Date() }, update: { lastStatus, lastRunAt: new Date() } });
  return used + 1;
}
