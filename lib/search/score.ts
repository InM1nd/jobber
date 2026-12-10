import type { Cv, Job, JobSource, Profile } from '@prisma/client';
import { getPrisma } from '@/lib/db/prisma';
import { prefilterJob, type LocationTier, type PrefilterProfile } from '@/lib/jobs/prefilter';
import { AiUnavailableError, hasSharedAi, parseJsonLoose, type GeminiTier } from '@/lib/ai/gemini';
import { runAi } from '@/lib/ai/run';
import { claudeAccess, claudeFor } from '@/lib/ai/claude';
import { BudgetExhaustedError } from '@/lib/ai/budget';
import { QuotaExceededError, isUnlimited, quotaAllowance } from '@/lib/ai/quota';
import { SCORE_BATCH } from '@/lib/ai/limiter';
import { getGeminiKey } from '@/lib/data/keys';
import { scrapeDetail } from '@/lib/scrapers';
import { fetchByHost } from './hosts';
import { priorityFromScore } from '@/lib/llm/matcher';
import { blendSkills, classifyRequirements } from './requirements';
import { jobDigest } from './digest';
import { calibrationBlock, loadDecisions, type Decision } from './calibration';
import { parseAiMeta } from '@/lib/ai/meta';
import { vacancyKeys } from '@/lib/jobs/dedupe';
import { trackerVerdict } from '@/lib/tracker/link';
import { postingFlag } from '@/lib/jobs/posting-guard';
import {
  FACTS_PROMPT, REMOTE_SCORE, RUBRIC_SYSTEM, combine, factsVerdict, languageScore, levelCap, scoreSchema, locationScore, parseAiScores, salaryScore, seniorityScore, type SubScores,
} from './rubric';

const BACKOFF_ROW = 'gemini-backoff';

/** Cross-instance backoff after Gemini 429s (stored in CronJob.lastRunAt as "blocked until"). */
export async function sharedBackoffUntil(): Promise<Date | null> {
  const row = await getPrisma().cronJob.findUnique({ where: { name: BACKOFF_ROW } });
  return row?.lastRunAt && row.lastRunAt > new Date() ? row.lastRunAt : null;
}

async function setSharedBackoff(ms: number, reason: string) {
  const until = new Date(Date.now() + ms);
  await getPrisma().cronJob.upsert({
    where: { name: BACKOFF_ROW },
    create: { name: BACKOFF_ROW, lastRunAt: until, lastStatus: 'backoff', lastError: reason },
    update: { lastRunAt: until, lastStatus: 'backoff', lastError: reason },
  });
}

/**
 * Jobs this user's search covers: only their own source ids (rebuildSources puts watched companies there).
 * Never match sources by company name: any user can name a source, so a name match would pull in other users'
 * manual and agent sources ("Added by you", "Found by Claude") or an attacker's board named like a real company.
 */
export function poolWhere(profile: Pick<Profile, 'sourceIds'>) {
  return { isActive: true, sourceId: { in: profile.sourceIds } };
}

export function profileForFilter(p: Profile): PrefilterProfile {
  const [city] = (p.location || '').split(',').map((s) => s.trim());
  return {
    targetRoles: p.targetRoles,
    keywords: p.searchKeywords.length ? p.searchKeywords : p.stackKeywords,
    skills: p.skills.slice(0, 12),
    location: p.location,
    city: city || null,
    country: p.country,
    openTo: p.openTo,
    remoteOnly: p.remoteOnly,
    languages: p.languages,
    seniority: p.seniority,
    stretch: p.stretch,
    workField: p.workField,
    avoidKeywords: p.avoidKeywords,
    excludeCompanies: p.excludeCompanies,
    employmentTypes: p.employmentTypes,
    maxJobAgeDays: p.maxJobAgeDays,
  };
}

type PoolJob = Job & { source: JobSource };
type CvLite = Pick<Cv, 'id' | 'label' | 'text'>;

const LETTERS = 'ABCDEFGH';

export async function userCvs(userId: string, profile: Pick<Profile, 'cvText'>): Promise<CvLite[]> {
  const cvs = await getPrisma().cv.findMany({ where: { userId }, orderBy: { createdAt: 'asc' }, select: { id: true, label: true, text: true } });
  if (cvs.length) return cvs.slice(0, LETTERS.length);
  return profile.cvText ? [{ id: '', label: 'CV', text: profile.cvText }] : [];
}

function cvDigest(cv: CvLite, i: number, budget: number) {
  return `[${LETTERS[i]}] "${cv.label}"\n${cv.text.replace(/\s+/g, ' ').slice(0, budget)}`;
}

export function rubricPrompt(profile: Profile, cvs: CvLite[], jobs: Array<{ key: string; job: PoolJob; tier: LocationTier }>, decisions: Decision[] = [], extended = false) {
  const per = Math.max(900, Math.floor(4200 / Math.max(1, cvs.length)));
  return `CANDIDATE
Target roles: ${profile.targetRoles.join(', ') || 'see CVs'}
Field: ${profile.workField || '-'} · Level: ${profile.seniority || '-'}${profile.stretch ? ' (open to one level up)' : ''} · Years: ${profile.yearsExperience ?? '?'}
Skills: ${profile.skills.slice(0, 25).join(', ')}
Languages: ${profile.languages.join(', ')}
${profile.scoringInstructions ? `Candidate's own scoring rules (apply them to roleFit/skills): ${profile.scoringInstructions.slice(0, 1200)}\n` : ''}
CVS
${cvs.map((c, i) => cvDigest(c, i, per)).join('\n\n')}

${calibrationBlock(decisions)}
JOBS
${jobs
  .map(({ key, job, tier }) => `<${key}> ${job.title} — ${job.company || job.source.company} (${job.location || (job.remote ? 'Remote' : 'n/a')}; remote: ${job.remote ? 'yes' : 'no'}; location tier: ${tier})\n${jobDigest(job.description, 1600)}`)
  .join('\n\n')}

Return {"results":[{"id":"<job id>","roleFit":0-100,"skills":0-100,"cv":"letter of best CV","reasons":["2 short concrete reasons"],"redFlags":["0-2 concrete concerns, e.g. missing must-have"],"requirements":[{"text":"short requirement","must":true,"skill":"exact name from Skills or null","quote":"the ad's exact words for it, max 8 words, or null if the ad doesn't state it"}],"gist":["2-3 lines of max 12 words: what the person would actually do day to day; the pay, equity or work format only if the ad states them"]${extended ? ',"minYears":null,"austriaEligible":"yes|no|unclear","remoteCountries":[],"workLanguage":"English","workLanguageLevel":"none|A1-C2|native","workLanguageMandatory":false,"contractType":"employee|contract|freelance|b2b|internship|unknown"' : ''}}]} with one entry per job.${extended ? `\n\n${FACTS_PROMPT}` : ''}`;
}

export interface ScoreBatchResult {
  filtered: number;
  scored: number;
  /** good pre-score, still waiting for an AI score (quota/rate/time/per-run cap) */
  queued: number;
  /** AI requests made */
  calls: number;
  stoppedBy: 'quota' | 'budget' | 'rate' | 'time' | 'no-ai' | null;
}

export { QUEUED_FLAG, USER_SKIP_FLAG, RESCORE_FLAG } from './flags';
import { QUEUED_FLAG, RESCORE_FLAG } from './flags';
/** Minimum deterministic pre-score to be worth an AI request. */
export const PRE_MIN = Number(process.env.AI_PRESCORE_MIN || 40);
/** Max jobs sent to AI per search run (2 requests at SCORE_BATCH=12). */
export const TOP_PER_RUN = Number(process.env.AI_TOP_CANDIDATES || 24);

/** Scores up to SCORE_BATCH jobs in ONE AI request and stores the matches. */
export async function scoreJobs(
  userId: string,
  profile: Profile,
  cvs: CvLite[],
  items: Array<{ job: PoolJob; tier: LocationTier; preScore?: number | null }>,
  opts: { model?: GeminiTier } = {},
) {
  const prisma = getPrisma();
  const keyed = items.map((it, i) => ({ ...it, key: `j${i + 1}` }));
  const decisions = await loadDecisions(userId).catch(() => []);
  // The owner's Claude scoring also reads years, Austria eligibility, work language and contract type from each ad.
  const extended = await claudeFor(userId);
  const owner = await isUnlimited(userId);
  const reply = await runAi(userId, 'score', rubricPrompt(profile, cvs, keyed, decisions, extended), {
    tier: opts.model ?? 'lite',
    system: RUBRIC_SYSTEM,
    json: true,
    schema: scoreSchema(extended),
    temperature: 0.1,
    maxTokens: 400 + 520 * items.length, // +80 per job for the requirement quotes
    maxWaitMs: 8_000,
  });
  let parsed: unknown = null;
  try {
    parsed = parseJsonLoose(reply);
  } catch {
    parsed = salvageResults(reply); // truncated/invalid JSON → keep the complete entries, rest stays queued
  }
  const scores = new Map(parseAiScores(parsed).map((s) => [s.id.replace(/[<>\s]/g, ''), s]));
  if (scores.size < items.length) console.warn(`AI returned ${scores.size}/${items.length} valid scores (reply ${reply.length} chars): ${reply.slice(-160).replace(/\s+/g, ' ')}`);
  let stored = 0;
  for (const { key, job, tier, preScore } of keyed) {
    const ai = scores.get(key);
    if (!ai) continue; // stays unscored → retried next time
    const requirements = classifyRequirements(ai.requirements, profile.skills, cvs.map((c) => c.text), `${job.title}\n${job.description}`);
    const sub: SubScores = {
      role: ai.roleFit,
      skills: blendSkills(ai.skills, requirements),
      seniority: seniorityScore(profile, job.title, job.description),
      location: locationScore(tier, owner ? REMOTE_SCORE.owner : REMOTE_SCORE.default),
      language: languageScore(profile.languages, job.description),
      salary: salaryScore(profile, job),
    };
    const score = Math.min(combine(sub), levelCap(profile, job.description, ai.facts?.minYears));
    // Code decides what the facts mean: a remote role closed to Austria or required German above the candidate's level is out.
    const out = ai.facts ? factsVerdict(profile, ai.facts) : null;
    const cvIndex = ai.cv ? LETTERS.indexOf(ai.cv[0]) : 0;
    const cv = cvs[cvIndex >= 0 && cvIndex < cvs.length ? cvIndex : 0];
    // Text aimed at AI tools or look-alike letters in the ad: shown, never acted on (lib/jobs/posting-guard.ts).
    const guard = postingFlag(`${job.title}\n${job.description}`);
    const data = {
      score,
      reasons: ai.reasons,
      redFlags: [out, guard, ...ai.redFlags].filter((f): f is string => Boolean(f)),
      priority: priorityFromScore(score),
      filtered: Boolean(out),
      cvId: cv?.id || null,
      locationTier: tier,
      subScores: sub,
      requirements: requirements.length ? (requirements as unknown as object) : undefined,
      preScore: preScore ?? null,
    };
    await prisma.jobMatch.upsert({
      where: { userId_jobId: { userId, jobId: job.id } },
      create: { userId, jobId: job.id, ...data },
      update: data,
    });
    // The card's short "what is this job": merged into aiMeta so letters, agent notes and checks stay.
    if (ai.gist.length || ai.facts) {
      const extra = JSON.stringify({ ...(ai.gist.length ? { gist: ai.gist } : {}), ...(ai.facts ? { facts: ai.facts } : {}) });
      await prisma.$executeRaw`update "JobMatch" set "aiMeta" = coalesce("aiMeta", '{}'::jsonb) || ${extra}::jsonb where "userId" = ${userId} and "jobId" = ${job.id}`;
    }
    stored++;
  }
  return stored;
}

/** Pulls complete {"id":…} objects out of a truncated or malformed JSON reply. */
export function salvageResults(reply: string) {
  // Walk the text keeping a stack of open objects (strings aware), so entries with nested
  // requirement objects survive; the cut-off last entry never closes and is dropped.
  const out: unknown[] = [];
  const starts: number[] = [];
  let inString = false;
  for (let i = 0; i < reply.length; i++) {
    const ch = reply[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') starts.push(i);
    else if (ch === '}' && starts.length) {
      const start = starts.pop()!;
      try {
        const obj = JSON.parse(reply.slice(start, i + 1).replace(/,\s*([\]}])/g, '$1')) as Record<string, unknown>;
        if (obj && typeof obj.id === 'string') out.push(obj);
      } catch {
        /* skip broken entry */
      }
    }
  }
  return { results: out };
}

/** Fetches job pages for thin scraped candidates (per-host polite, parallel across hosts). Returns the ones updated. */
async function enrichThin(list: Candidate[], deadline: number): Promise<Candidate[]> {
  if (process.env.OWNER_SCRAPERS !== 'true') return [];
  const thin = list.filter((c) => c.job.source.sourceType.startsWith('scrape:') && c.job.description.trim().length < 300 && c.job.url);
  if (!thin.length) return [];
  const updated: Candidate[] = [];
  await fetchByHost(
    thin.slice(0, Number(process.env.SCRAPER_DETAILS_PER_RUN || 12)),
    (c) => c.job.source.sourceType,
    async (c) => {
      const text = await scrapeDetail(c.job.source.sourceType.replace(/^scrape:/, ''), c.job.url!).catch(() => '');
      if (text.length <= c.job.description.length) return;
      c.job = { ...c.job, description: text };
      await getPrisma().job.update({ where: { id: c.job.id }, data: { description: text } });
      updated.push(c);
    },
    deadline,
  );
  return updated;
}

/** Checks for scoreUserBatch: covered by the tracker (trackerVerdict), or the same vacancy as a match already shown. */
async function skipChecks(userId: string) {
  const prisma = getPrisma();
  const [apps, shown] = await Promise.all([
    prisma.application.findMany({ where: { userId }, select: { company: true, role: true, url: true, status: true } }),
    prisma.jobMatch.findMany({ where: { userId, filtered: false, job: { isActive: true } }, select: { job: { select: { id: true, url: true, title: true, company: true, source: { select: { company: true } } } } }, orderBy: { score: 'desc' }, take: 400 }),
  ]);
  const seen = new Map<string, string>();
  for (const m of shown) for (const k of vacancyKeys({ url: m.job.url, title: m.job.title, company: m.job.company || m.job.source.company })) if (!seen.has(k)) seen.set(k, m.job.id);
  type Face = { id: string; url: string | null; title: string; company: string };
  return {
    tracked: (job: Face) => apps.length > 0 && trackerVerdict(apps, job).hide,
    duplicate: (job: Face) => vacancyKeys(job).some((k) => seen.has(k) && seen.get(k) !== job.id),
  };
}

type Candidate = { job: PoolJob; tier: LocationTier; preScore: number };

/**
 * Rules (free) drop clear mismatches; a deterministic pre-score ranks the rest.
 * Only the top candidates above PRE_MIN go to AI (SCORE_BATCH per request),
 * within the user's daily quota, the shared daily budget and a deadline.
 * Low pre-scores and not-yet-scored candidates are visible in Skipped
 * ("Score anyway"); queued ones are picked up by later runs/cron.
 */
export async function scoreUserBatch(
  userId: string,
  opts: { maxCalls: number; deadline: number; concurrency?: number; maxJobs?: number; minCandidates?: number },
): Promise<ScoreBatchResult> {
  const prisma = getPrisma();
  const empty: ScoreBatchResult = { filtered: 0, scored: 0, queued: 0, calls: 0, stoppedBy: null };
  const profile = await prisma.profile.findUnique({ where: { userId } });
  if (!profile) return empty;
  const where = poolWhere(profile);
  if (!profile.sourceIds.length) return empty;

  const [unseen, queued, stale] = await Promise.all([
    prisma.job.findMany({ where: { ...where, matches: { none: { userId } } }, include: { source: true }, orderBy: { createdAt: 'desc' }, take: 800 }),
    prisma.jobMatch.findMany({ where: { userId, filtered: true, redFlags: { has: QUEUED_FLAG }, job: { isActive: true } }, include: { job: { include: { source: true } } }, orderBy: [{ preScore: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }], take: 300 }),
    // Shown matches scored before the profile changed (lib/search/rescore.ts): they stay visible until re-scored.
    prisma.jobMatch.findMany({ where: { userId, filtered: false, redFlags: { has: RESCORE_FLAG }, job: { isActive: true } }, include: { job: { include: { source: true } } }, orderBy: { score: 'desc' }, take: 60 }),
  ]);
  const waiting = [...queued, ...stale];

  // Jobs an agent picked by hand (Grok bot, Claude): the hard rules still apply, the pre-score cut doesn't, and they go first.
  const picked = new Set(queued.filter((w) => parseAiMeta(w.aiMeta).agent).map((w) => w.jobId));
  const rescoring = new Set(stale.map((w) => w.jobId));
  const filterProfile = profileForFilter(profile);
  const candidates: Candidate[] = [];
  const rejected: Array<{ jobId: string; reason: string; tier: LocationTier; preScore?: number }> = [];
  // AI scores are scarce: a job the tracker already covers, or another board's copy of a shown match, isn't worth one.
  const { tracked, duplicate } = await skipChecks(userId);
  for (const job of [...unseen, ...waiting.map((w) => w.job)]) {
    const face = { id: job.id, url: job.url, title: job.title, company: job.company || job.source.company };
    const r = prefilterJob(filterProfile, { ...job, company: face.company });
    const skip = !picked.has(job.id) && (tracked(face) ? 'Already in tracker' : duplicate(face) ? 'Duplicate of a shown match' : null);
    if (skip) rejected.push({ jobId: job.id, reason: skip, tier: r.tier });
    else if (!r.pass) rejected.push({ jobId: job.id, reason: r.reason || 'Filtered', tier: r.tier });
    else if ((r.preScore ?? 0) < PRE_MIN && !picked.has(job.id)) rejected.push({ jobId: job.id, reason: `Low pre-score (${r.preScore})`, tier: r.tier, preScore: r.preScore });
    else candidates.push({ job, tier: r.tier, preScore: r.preScore ?? 0 });
  }
  // Agent picks, then matches being re-scored for a changed profile, then the best pre-scores.
  const rank = (c: Candidate) => (picked.has(c.job.id) ? 2 : rescoring.has(c.job.id) ? 1 : 0);
  const byPriority = (a: Candidate, b: Candidate) => rank(b) - rank(a) || b.preScore - a.preScore;
  candidates.sort(byPriority);
  const rows = (list: typeof rejected) =>
    list.map((r) => ({ userId, jobId: r.jobId, score: 0, reasons: [], redFlags: [r.reason], priority: 'low', filtered: true, locationTier: r.tier, preScore: r.preScore ?? null }));
  if (rejected.length) {
    await prisma.jobMatch.createMany({ data: rows(rejected), skipDuplicates: true });
    const waitingIds = new Set(waiting.map((w) => w.jobId));
    const changed = rejected.filter((r) => waitingIds.has(r.jobId));
    for (const r of changed) {
      await prisma.jobMatch.update({ where: { userId_jobId: { userId, jobId: r.jobId } }, data: { redFlags: [r.reason], preScore: r.preScore ?? null, filtered: true, score: 0, locationTier: r.tier } });
    }
  }
  let newlyRejectedLate = 0;
  const newlyRejected = rejected.length - rejected.filter((r) => waiting.some((w) => w.jobId === r.jobId)).length;

  /** Leaves good-but-unscored candidates visible in Skipped and queued for later. */
  const park = async (list: Candidate[]) => {
    const fresh = list.filter((c) => !waiting.some((w) => w.jobId === c.job.id));
    if (!fresh.length) return;
    await prisma.jobMatch.createMany({
      data: fresh.map((c) => ({ userId, jobId: c.job.id, score: 0, reasons: [], redFlags: [QUEUED_FLAG], priority: 'low', filtered: true, locationTier: c.tier, preScore: c.preScore })),
      skipDuplicates: true,
    });
  };

  const cap = Math.max(0, opts.maxJobs ?? TOP_PER_RUN);
  // Scraped list entries carry only title/company/city: fetch the job page for the ones about to be scored, then re-check the rules.
  const enriched = await enrichThin(candidates.slice(0, cap), Math.min(opts.deadline - 12_000, Date.now() + (cap <= SCORE_BATCH ? 8_000 : 15_000)));
  for (const c of enriched) {
    const r = prefilterJob(filterProfile, { ...c.job, company: c.job.company || c.job.source.company });
    const i = candidates.indexOf(c);
    if (!r.pass || ((r.preScore ?? 0) < PRE_MIN && !picked.has(c.job.id))) {
      candidates.splice(i, 1);
      const reason = r.pass ? `Low pre-score (${r.preScore})` : r.reason || 'Filtered';
      await prisma.jobMatch.upsert({
        where: { userId_jobId: { userId, jobId: c.job.id } },
        create: { userId, jobId: c.job.id, score: 0, reasons: [], redFlags: [reason], priority: 'low', filtered: true, locationTier: r.tier, preScore: r.preScore ?? null },
        update: { redFlags: [reason], preScore: r.preScore ?? null, filtered: true, score: 0 },
      });
      newlyRejectedLate++;
    } else c.preScore = r.preScore ?? 0;
  }
  candidates.sort(byPriority);
  const take = candidates.slice(0, cap);
  const result = (scored: number, calls: number, stoppedBy: ScoreBatchResult['stoppedBy']): ScoreBatchResult => ({
    filtered: newlyRejected + newlyRejectedLate, scored, calls, queued: Math.max(0, candidates.length - scored), stoppedBy,
  });
  if (!take.length || take.length < (opts.minCandidates ?? 0)) {
    if (!opts.minCandidates) await park(candidates);
    return result(0, 0, null);
  }

  // The owner on Claude doesn't depend on the Gemini key, budget or backoff (runAi falls back to Gemini on its own).
  const access = await claudeAccess(userId);
  const onClaude = Boolean(access);
  // Own Gemini or own Anthropic key: the bigger own-key limits.
  const ownKey = Boolean(access?.own) || Boolean(await getGeminiKey(userId));
  if (!onClaude && !ownKey && !hasSharedAi()) { await park(candidates); return result(0, 0, 'no-ai'); }
  if (!onClaude && !ownKey && (await sharedBackoffUntil())) { await park(candidates); return result(0, 0, 'rate'); }

  const cvs = await userCvs(userId, profile);
  const wantCalls = Math.min(opts.maxCalls, Math.ceil(take.length / SCORE_BATCH));
  const calls = await quotaAllowance(userId, 'score', wantCalls, ownKey);
  // Spread evenly so 13 jobs become 7+6, not 12+1.
  const per = calls ? Math.ceil(Math.min(take.length, calls * SCORE_BATCH) / calls) : 0;
  const batches: Candidate[][] = [];
  for (let i = 0; i < calls; i++) batches.push(take.slice(i * per, (i + 1) * per));
  let stoppedBy: ScoreBatchResult['stoppedBy'] = calls < wantCalls ? 'quota' : null;
  let scored = 0;
  let made = 0;
  let index = 0;
  let halt = false;
  const done = new Set<string>();

  async function worker() {
    while (!halt && index < batches.length) {
      if (Date.now() > opts.deadline) {
        stoppedBy = stoppedBy || 'time';
        return;
      }
      const batch = batches[index++];
      try {
        made++;
        const n = await scoreJobs(userId, profile!, cvs, batch);
        scored += n;
        if (n) batch.forEach((c) => done.add(c.job.id));
      } catch (error) {
        if (error instanceof QuotaExceededError) { made--; halt = true; stoppedBy = 'quota'; return; }
        if (error instanceof BudgetExhaustedError) { made--; halt = true; stoppedBy = 'budget'; return; }
        if (error instanceof AiUnavailableError) {
          console.warn('scoring paused:', error.message, error.retryAfterMs ?? '');
          halt = true;
          stoppedBy = 'rate';
          if (!ownKey && error.fromServer && (error.retryAfterMs || 0) > 20_000) await setSharedBackoff(error.retryAfterMs!, error.message);
          return;
        }
        console.error('score batch failed', error instanceof Error ? error.message : error);
      }
    }
  }
  await Promise.all(Array.from({ length: opts.concurrency ?? 2 }, worker));
  if (!opts.minCandidates || stoppedBy) await park(candidates.filter((c) => !done.has(c.job.id)));
  return result(scored, made, stoppedBy);
}

/** "Score anyway" for a job the filter skipped. One AI request. */
export async function scoreOne(userId: string, jobId: string) {
  const prisma = getPrisma();
  const profile = await prisma.profile.findUnique({ where: { userId } });
  const job = await prisma.job.findUnique({ where: { id: jobId }, include: { source: true } });
  if (!profile || !job) return 0;
  const r = prefilterJob(profileForFilter(profile), { ...job, company: job.company || job.source.company });
  const tier: LocationTier = r.tier;
  return scoreJobs(userId, profile, await userCvs(userId, profile), [{ job, tier }]);
}
