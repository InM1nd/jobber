import { getPrisma } from '@/lib/db/prisma';
import { sendDailyDigest } from '@/lib/telegram/bot';
import { sendSourceHealth } from '@/lib/jobs/health';
import { ownerOnAutopilot } from '@/lib/agent/drafts';

/**
 * The daily digest, once per UTC day (CronJob "daily-digest" marks the day). Sent from match-jobs after
 * scoring, so the morning's new jobs are scored before they are announced. Mondays also bring the owner the
 * source health report. The owner on autopilot gets the morning shortlist from agent-drafts instead (09:40, after
 * this run's scoring). Returns how many users were tried.
 */
export async function sendDailyDigests(deadline: number): Promise<number> {
  const prisma = getPrisma();
  const today = new Date().toISOString().slice(0, 10);
  const mark = await prisma.cronJob.findUnique({ where: { name: 'daily-digest' } });
  if (mark?.lastStatus === today) return 0;
  await prisma.cronJob.upsert({ where: { name: 'daily-digest' }, create: { name: 'daily-digest', lastStatus: today, lastRunAt: new Date() }, update: { lastStatus: today, lastRunAt: new Date() } });
  const users = await prisma.user.findMany({ where: { telegramId: { not: null } }, select: { id: true, telegramId: true } });
  let sent = 0;
  for (const user of users) {
    if (Date.now() > deadline) break;
    if (ownerOnAutopilot(user.telegramId)) continue;
    await sendDailyDigest(user.id).catch((e) => console.error('digest', e));
    sent++;
  }
  if (new Date().getUTCDay() === 1) await sendSourceHealth().catch((e) => console.error('source health', e));
  return sent;
}
