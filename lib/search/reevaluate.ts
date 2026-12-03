/**
 * Re-checks matches already scored with the current code rules, without AI: the pre-filter (region-locked remote,
 * non-engineering titles…), the facts verdict (aiMeta.facts), and the total from the stored AI sub-scores (role,
 * skills) with today's deterministic ones (location tier, seniority, language, salary) and the years cap.
 * Used once per RULES_VERSION by owner-score, and by scripts/reevaluate-matches.mts.
 */
import type { Job, JobMatch, JobSource, Profile } from '@prisma/client';
import { getPrisma } from '@/lib/db/prisma';
import { prefilterJob, type LocationTier, type PrefilterProfile } from '@/lib/jobs/prefilter';
import { priorityFromScore } from '@/lib/llm/matcher';
import { profileForFilter } from './score';
import { parseFacts, REMOTE_SCORE, combine, factsVerdict, languageScore, levelCap, locationScore, salaryScore, seniorityScore, type SubScores } from './rubric';

/** Bump when code-side scoring rules change (tiers, caps, pre-filter, facts verdict): owner-score then re-checks stored matches once. */
export const RULES_VERSION = '2026-12-03c';

type MatchRow = Pick<JobMatch, 'score' | 'subScores' | 'locationTier' | 'redFlags' | 'aiMeta'>;
type JobRow = Pick<Job, 'title' | 'company' | 'location' | 'remote' | 'description' | 'postedAt' | 'salaryMin' | 'salaryMax' | 'currency'> & { source: Pick<JobSource, 'company'> };

export type Reevaluation =
  | { kind: 'same' }
  | { kind: 'filter'; reason: string; tier: LocationTier }
  | { kind: 'rescore'; score: number; subScores: SubScores; tier: LocationTier };

const KEYS = ['role', 'skills', 'seniority', 'location', 'language', 'salary'] as const;
function storedSub(v: unknown): SubScores | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || !KEYS.every((k) => Number.isFinite(Number(o[k])))) return null;
  return Object.fromEntries(KEYS.map((k) => [k, Number(o[k])])) as SubScores;
}

/** Pure: what today's rules make of one shown, scored match. */
export function reevaluate(profile: Profile, filter: PrefilterProfile, job: JobRow, match: MatchRow, owner: boolean, now = Date.now()): Reevaluation {
  const company = job.company || job.source.company;
  const r = prefilterJob(filter, { ...job, company }, now);
  if (!r.pass) return { kind: 'filter', reason: r.reason || 'Filtered', tier: r.tier };
  const facts = parseFacts((match.aiMeta as { facts?: unknown } | null)?.facts);
  const out = facts ? factsVerdict(profile, facts) : null;
  if (out) return { kind: 'filter', reason: out, tier: r.tier };
  const old = storedSub(match.subScores);
  if (!old) return { kind: 'same' };
  const sub: SubScores = {
    ...old,
    seniority: seniorityScore(profile, job.title, job.description),
    location: locationScore(r.tier, owner ? REMOTE_SCORE.owner : REMOTE_SCORE.default),
    language: languageScore(profile.languages, job.description),
    salary: salaryScore(profile, job),
  };
  const score = Math.min(combine(sub), levelCap(profile, job.description, facts?.minYears));
  if (score === match.score && r.tier === match.locationTier && KEYS.every((k) => sub[k] === old[k])) return { kind: 'same' };
  return { kind: 'rescore', score, subScores: sub, tier: r.tier };
}

export interface ReevaluateResult {
  scanned: number;
  filtered: number;
  rescored: number;
  /** Last match id handled; pass it back to continue. Null when the list is done. */
  cursor: string | null;
  sample: string[];
}

/**
 * Re-checks one user's shown matches (filtered = false, scored), in id order from `cursor`, until `deadline`.
 * `apply: false` only counts. Writes keep the AI score fields (reasons, requirements); a newly filtered match
 * keeps its score and gets the reason as its first red flag, like the facts verdict in scoreJobs.
 */
export async function reevaluateMatches(
  userId: string,
  opts: { apply: boolean; owner: boolean; deadline: number; cursor?: string | null; pageSize?: number },
): Promise<ReevaluateResult> {
  const prisma = getPrisma();
  const res: ReevaluateResult = { scanned: 0, filtered: 0, rescored: 0, cursor: opts.cursor ?? null, sample: [] };
  const profile = await prisma.profile.findUnique({ where: { userId } });
  if (!profile) return { ...res, cursor: null };
  const filter = profileForFilter(profile);
  for (;;) {
    if (Date.now() > opts.deadline) return res;
    const page = await prisma.jobMatch.findMany({
      where: { userId, filtered: false, score: { gt: 0 }, job: { isActive: true }, ...(res.cursor ? { id: { gt: res.cursor } } : {}) },
      orderBy: { id: 'asc' },
      take: opts.pageSize ?? 150,
      select: {
        id: true, score: true, subScores: true, locationTier: true, redFlags: true, aiMeta: true,
        job: { select: { title: true, company: true, location: true, remote: true, description: true, postedAt: true, salaryMin: true, salaryMax: true, currency: true, source: { select: { company: true } } } },
      },
    });
    if (!page.length) return { ...res, cursor: null };
    const writes = [];
    for (const m of page) {
      res.scanned++;
      const v = reevaluate(profile, filter, m.job, m, opts.owner);
      if (v.kind === 'same') continue;
      const label = `${m.job.title} · ${m.job.company || m.job.source.company} · ${m.job.location || ''}`.slice(0, 110);
      if (v.kind === 'filter') {
        res.filtered++;
        if (res.sample.length < 25) res.sample.push(`out  ${String(m.score).padStart(3)} ${label} — ${v.reason}`);
        writes.push(prisma.jobMatch.update({ where: { id: m.id }, data: { filtered: true, locationTier: v.tier, redFlags: [v.reason, ...m.redFlags.filter((f) => f !== v.reason)] } }));
      } else {
        res.rescored++;
        if (res.sample.length < 25 && Math.abs(v.score - m.score) >= 5) res.sample.push(`${String(m.score).padStart(3)}→${String(v.score).padEnd(3)} ${label}`);
        writes.push(prisma.jobMatch.update({ where: { id: m.id }, data: { score: v.score, subScores: v.subScores, locationTier: v.tier, priority: priorityFromScore(v.score) } }));
      }
    }
    if (opts.apply && writes.length) await prisma.$transaction(writes);
    res.cursor = page[page.length - 1].id;
  }
}

const ROW = 'owner-reeval';

/**
 * owner-score's step: once per RULES_VERSION, re-check the owner's shown matches within `ms`, continuing next run
 * where it stopped (CronJob "owner-reeval", lastStatus "<version>:<cursor>" or "<version>:done").
 */
export async function reevaluateOwnerOnce(userId: string, ms: number) {
  const prisma = getPrisma();
  const row = await prisma.cronJob.findUnique({ where: { name: ROW } });
  const [version, cursor] = (row?.lastStatus || '').split(':');
  if (version === RULES_VERSION && cursor === 'done') return null;
  const r = await reevaluateMatches(userId, { apply: true, owner: true, deadline: Date.now() + ms, cursor: version === RULES_VERSION ? cursor || null : null });
  const lastStatus = `${RULES_VERSION}:${r.cursor ?? 'done'}`;
  await prisma.cronJob.upsert({ where: { name: ROW }, create: { name: ROW, lastStatus, lastRunAt: new Date() }, update: { lastStatus, lastRunAt: new Date() } });
  return { scanned: r.scanned, filtered: r.filtered, rescored: r.rescored, done: !r.cursor };
}
