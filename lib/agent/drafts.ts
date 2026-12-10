import { getPrisma } from '@/lib/db/prisma';
import { getMatch, saveCoverLetter } from '@/lib/data/service';
import { getGeminiKey } from '@/lib/data/keys';
import { generateCoverLetter, letterUnverified } from '@/lib/llm/matcher';
import { userChatClient } from '@/lib/ai/shared-client';
import { stamp } from '@/lib/ai/meta';
import { letterInputs } from '@/lib/apply/letter-inputs';
import { dropTracked, linkApplications, notTracked } from '@/lib/tracker/link';
import { claudeFor } from '@/lib/ai/claude';
import { researchMatch } from '@/lib/apply/brief';
import { sendTelegramButtons, sendTelegramMessage } from '@/lib/telegram/bot';
import { seenPosted } from '@/lib/text';
import { BudgetExhaustedError } from '@/lib/ai/budget';
import { QuotaExceededError } from '@/lib/ai/quota';
import { AiUnavailableError } from '@/lib/ai/gemini';
import { parseAiMeta } from '@/lib/ai/meta';
import { decide, findApplication } from '@/lib/tracker/decide';
import { autopilotMessage, autopilotKeyboard, type ShortlistItem } from '@/lib/telegram/autopilot';

/**
 * The agent's drafts: after the daily scoring, it writes cover letters for the best new
 * matches so they wait ready for review. It never sends or applies; the user reads the
 * letter (fact-checked, with versions) and decides. Idea from AienTech/dossier (agent drafts).
 *
 * Who gets them: the owner (unless AGENT_DRAFTS=off), and users with their own Gemini key
 * when AGENT_DRAFTS_ALL=true. AGENT_DRAFTS_PER_DAY (default 3) and AGENT_DRAFTS_MIN_SCORE
 * (default 75, or the user's alert threshold when higher).
 */

export const PER_DAY = () => Math.max(0, Number(process.env.AGENT_DRAFTS_PER_DAY || 3));
export const MIN_SCORE = () => Number(process.env.AGENT_DRAFTS_MIN_SCORE || 75);

/**
 * Autopilot (owner only, on unless AUTOPILOT=off): the day's drafts become the shortlist. Up to AUTOPILOT_MAX_PER_DAY
 * (default 8) active matches at AUTOPILOT_MIN_SCORE (default 75) or above, not covered by the tracker, get a letter and
 * a tracker row "To apply" (source "autopilot", linked to the job). A row leaves only when the owner changes it or its
 * job closes; nothing archives it by time. This is the app's own shortlist: agents still add vacancies only to the pool.
 */
export const AUTOPILOT_ON = () => process.env.AUTOPILOT !== 'off';
export const AUTOPILOT_MIN_SCORE = () => Number(process.env.AUTOPILOT_MIN_SCORE || 75);
export const AUTOPILOT_MAX_PER_DAY = () => Math.max(0, Number(process.env.AUTOPILOT_MAX_PER_DAY || 8));
const AUTOPILOT_NEXT = 'Send the application — letter ready';
/** The owner gets the autopilot's morning message instead of the daily digest (no duplicate). */
export const ownerOnAutopilot = (telegramId: string | null | undefined) =>
  Boolean(telegramId) && telegramId === process.env.OWNER_TELEGRAM_ID?.trim() && process.env.AGENT_DRAFTS !== 'off' && AUTOPILOT_ON() && AUTOPILOT_MAX_PER_DAY() > 0;

export interface DraftCandidate { id: string; score: number; title: string; company: string }

/** Which matches get a draft: best first, at most `limit`. Pure, for tests. */
export function pickForDrafts(rows: DraftCandidate[], limit: number): DraftCandidate[] {
  return [...rows].sort((a, b) => b.score - a.score).slice(0, limit);
}

export function draftsMessage(done: DraftCandidate[], base: string): string {
  const lines = done.map((d) => `• ${d.title} at ${d.company} · ${d.score}${base ? `\n  ${new URL(`/dashboard/matches/${d.id}`, base).toString()}` : ''}`);
  return `${done.length === 1 ? 'A cover letter is' : `${done.length} cover letters are`} ready for review\n\n${lines.join('\n\n')}\n\nNothing was sent. Check the “Check before sending” notes, edit, then apply yourself.`;
}

async function eligibleUsers() {
  const prisma = getPrisma();
  const owner = process.env.OWNER_TELEGRAM_ID?.trim();
  const ids: Array<{ id: string; telegramId: string | null; owner?: boolean }> = [];
  if (owner && process.env.AGENT_DRAFTS !== 'off') {
    const u = await prisma.user.findUnique({ where: { telegramId: owner }, select: { id: true, telegramId: true } });
    if (u) ids.push({ ...u, owner: true });
  }
  if (process.env.AGENT_DRAFTS_ALL === 'true') {
    const withKeys = await prisma.user.findMany({ where: { apiKeys: { some: { provider: 'gemini' } } }, select: { id: true, telegramId: true }, take: 50 });
    for (const u of withKeys) if (!ids.some((x) => x.id === u.id) && (await getGeminiKey(u.id))) ids.push(u);
  }
  return ids;
}

export interface DraftOptions {
  limit: number;
  deadline: number;
  /** Autopilot: its own score bar, matches that already have a letter count too, and each pick becomes a "To apply" row. */
  autopilot?: { minScore: number };
}

/** Writes today's drafts for one user. Returns the matches it wrote letters for (autopilot: the ones it shortlisted). */
export async function draftForUser(userId: string, opts: DraftOptions): Promise<Array<DraftCandidate & { applicationId?: string; seen?: string | null }>> {
  const prisma = getPrisma();
  const profile = await prisma.profile.findUnique({ where: { userId }, select: { alertThreshold: true, cvText: true } });
  if (!profile) return [];
  const auto = opts.autopilot;
  const since = new Date(Date.now() - (auto ? 7 : 3) * 864e5);
  await linkApplications(userId).catch(() => []);
  const rows = await prisma.jobMatch.findMany({
    where: {
      userId, filtered: false, createdAt: { gte: since }, ...notTracked(userId),
      ...(auto ? { score: { gte: auto.minScore } } : { coverLetter: null, score: { gte: Math.max(MIN_SCORE(), profile.alertThreshold ?? 0) } }),
    },
    orderBy: { score: 'desc' },
    take: 30,
    select: {
      id: true, score: true, aiMeta: true, coverLetter: true,
      job: { select: { id: true, title: true, company: true, url: true, postedAt: true, updatedAt: true, createdAt: true, source: { select: { company: true } } } },
    },
  });
  // Every board's copy of a tracked job is out, and one vacancy gets one letter.
  const open = (await dropTracked(userId, rows)).filter((r) => !auto || waiting(parseAiMeta(r.aiMeta).swipe));
  const picked = pickForDrafts(open.slice(0, auto ? 20 : 10).map((r) => ({ id: r.id, score: r.score, title: r.job.title, company: r.job.company || r.job.source.company })), auto ? 30 : opts.limit);
  const rowOf = new Map(open.map((r) => [r.id, r]));
  const done: Array<DraftCandidate & { applicationId?: string; seen?: string | null }> = [];
  for (const c of picked) {
    if (done.length >= opts.limit || Date.now() > opts.deadline) break;
    const row = rowOf.get(c.id)!;
    // Autopilot never duplicates an application: a tracker row for this posting (link, company + role) keeps it out.
    if (auto && (await findApplication(userId, row.job.id, row.job.url, c.company, c.title))) continue;
    let match = await getMatch(userId, c.id);
    if (!match) continue;
    if (!match.coverLetter) {
      // Owner on Claude: research the company first so the letter can say why this company (a few web searches).
      if (!match.aiMeta?.brief && (await claudeFor(userId)) && Date.now() < opts.deadline - 30_000) {
        const brief = await researchMatch(userId, c.id).catch((e) => {
          console.warn('brief', e instanceof Error ? e.message : e);
          return null;
        });
        if (brief) match = { ...match, aiMeta: { ...match.aiMeta, brief } };
      }
      try {
        const { profileInput, jobInput } = await letterInputs(userId, match);
        if (!profileInput.cvText) break; // no CV, no letter
        const letter = await generateCoverLetter(userChatClient(userId, 'write', 'smart', 20_000), profileInput, jobInput);
        await saveCoverLetter(userId, c.id, letter, stamp('letter', letterUnverified(letter, profileInput, jobInput), { cause: 'agent' }));
      } catch (error) {
        if (error instanceof QuotaExceededError || error instanceof BudgetExhaustedError || error instanceof AiUnavailableError) break;
        console.error('agent draft failed', c.id, error instanceof Error ? error.message : error);
        continue;
      }
    } else if (!auto) continue;
    if (!auto) {
      done.push(c);
      continue;
    }
    const r = await decide(userId, c.id, 'apply', undefined, { source: 'autopilot', nextAction: AUTOPILOT_NEXT });
    if (r && 'applicationId' in r && r.applicationId && r.created) {
      done.push({ ...c, applicationId: r.applicationId, seen: seenLine(row.job) });
    }
  }
  return done;
}

/** Autopilot skips matches the owner put off ("later" not yet due) or already decided. */
export function waiting(swipe: ReturnType<typeof parseAiMeta>['swipe']) {
  if (!swipe) return true;
  return swipe.d === 'later' && Boolean(swipe.until) && Date.parse(swipe.until!) <= Date.now();
}

const seenLine = (job: { updatedAt: Date; postedAt: Date | null; createdAt: Date }) =>
  seenPosted({ seenAt: job.updatedAt.toISOString(), postedAt: job.postedAt?.toISOString() ?? null, firstSeenAt: job.createdAt.toISOString() });

/** One run for everyone eligible; tells each user on Telegram what's waiting (the owner on autopilot: the morning shortlist). */
export async function runAgentDrafts(deadline: number) {
  const limit = PER_DAY();
  const base = process.env.NEXT_PUBLIC_APP_URL || '';
  let drafted = 0;
  let shortlisted = 0;
  const users = await eligibleUsers();
  for (const u of users) {
    if (Date.now() > deadline) break;
    if (u.owner && AUTOPILOT_ON()) {
      const max = AUTOPILOT_MAX_PER_DAY();
      if (!max) continue;
      const done = await draftForUser(u.id, { limit: max, deadline, autopilot: { minScore: AUTOPILOT_MIN_SCORE() } });
      shortlisted += done.length;
      const items: ShortlistItem[] = done.map((d) => ({ applicationId: d.applicationId!, company: d.company, title: d.title, score: d.score, seen: d.seen ?? null }));
      if (items.length && u.telegramId) await sendTelegramButtons(u.telegramId, autopilotMessage(items), autopilotKeyboard(items, base));
      continue;
    }
    if (!limit) continue;
    const done = await draftForUser(u.id, { limit, deadline });
    drafted += done.length;
    if (done.length && u.telegramId) await sendTelegramMessage(u.telegramId, draftsMessage(done, base));
  }
  return { users: users.length, drafted, shortlisted };
}
