import { ArrowUpRight } from 'lucide-react';
import { LetterPanel } from '@/components/letter-panel';
import { TailorCv } from '@/components/tailor-cv';
import { RequirementsList } from '@/components/app/requirements-list';
import { refineChips } from '@/lib/apply/letter';
import { viaOf } from '@/lib/sources/via';
import { FIT_LABEL, FIT_TEXT, ScoreRing, fitOf } from '@/components/ui/kit';
import { AdSections } from '@/components/app/ad-sections';
import { MatchActions } from '@/components/app/match-actions';
import { CompanyBrief } from '@/components/app/company-brief';
import { readableJob, salaryFromText } from '@/lib/jobs/readable';
import { MatchMeta } from '@/components/app/match-card';
import { WEIGHTS, unknownParts } from '@/lib/search/rubric';
import { clarityQuestions } from '@/lib/tracker/role-clarity';
import { formatSalaryRange, seenPosted } from '@/lib/text';
import { adPay } from '@/lib/sources/salary';
import type { DemoMatch } from '@/lib/demo/store';

const SUB_LABEL: Record<string, string> = { role: 'Role fit', skills: 'Skills', seniority: 'Level', location: 'Location', language: 'Language', salary: 'Salary' };

/** Why a sub-score is a default, not a judgement (unknownParts). */
const UNKNOWN_HINT: Record<string, string> = {
  salary: 'The ad states no salary, or you set no minimum: a neutral 70.',
  language: 'The ad names no language level: counted as fine.',
  seniority: 'No level in the title and no years in the ad: a neutral score.',
};

/** Match detail body: shared by the mobile detail page and the desktop right-hand panel. */
export function MatchDetail({
  match,
  profile,
  cvs,
  claudeUrl,
  research = false,
}: {
  match: DemoMatch;
  /** The owner on Claude can research the company (web search). */
  research?: boolean;
  /** "Write it with Claude" link when the Claude connector is on. */
  claudeUrl?: string | null;
  profile: { location?: string | null; country?: string | null; salaryMin?: number | null };
  cvs: Array<{ id: string; label: string }>;
}) {
  const where = { city: profile.location?.split(',')[0]?.trim() || null, country: profile.country || profile.location?.split(',')[1]?.trim() || null };
  const sub = match.subScores;
  const unknown = new Set<string>(sub ? unknownParts(profile, match.job) : []);
  const askFirst = clarityQuestions(match.job.description);
  // Salary from the source, else the first range written in the ad.
  const pay = match.job.salaryMin || match.job.salaryMax ? null : salaryFromText(match.job.description);
  // Neither: the ad's own figure, a monthly one × 14, marked when it's the collective-agreement minimum.
  const adFigure = !pay?.min && !match.job.salaryMin && !match.job.salaryMax ? adPay(match.job.description) : null;
  const salary = adFigure
    ? `${formatSalaryRange(adFigure.min, adFigure.max ?? null, 'EUR')}${adFigure.floor ? ' (KV minimum, can be more)' : ''}`
    : formatSalaryRange(match.job.salaryMin ?? pay?.min ?? null, match.job.salaryMax ?? pay?.max ?? null, match.job.currency || pay?.currency || 'EUR');
  const sections = readableJob(match.job.description);
  const place = [match.job.location, match.job.remote && !/remote/i.test(match.job.location || '') ? 'Remote' : null].filter(Boolean).join(' · ');
  const agent = match.aiMeta?.agent;
  const agentName = agent ? agent.by.charAt(0).toUpperCase() + agent.by.slice(1) : '';
  return (
    <>
      <header className="rounded-[var(--radius-card)] border border-line bg-surface p-5 md:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[14px] text-muted">{match.job.company}</p>
            <h1 className="mt-1 text-[26px] md:text-[28px] font-semibold leading-[1.08] tracking-[-0.04em]">{match.job.title}</h1>
          </div>
          <ScoreRing score={match.score} size={56}  />
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-muted">
          <span className={`font-semibold ${FIT_TEXT[fitOf(match.score)]}`}>{FIT_LABEL[fitOf(match.score)]}</span>
          {place && <span>· {place}</span>}
          {viaOf(match.job.description) && <span>· via {viaOf(match.job.description)}</span>}
          {agent && <span>· found by {agentName}</span>}
          {salary && <span>· {salary}</span>}
          {seenPosted(match.job) && <span>· {seenPosted(match.job)}</span>}
        </div>
        <a href={match.job.url} target="_blank" rel="noreferrer" className="mt-4 inline-flex h-11 items-center gap-1.5 rounded-full bg-surface-2 px-4 text-[14px] font-semibold transition-colors hover:bg-line">
          Open listing <ArrowUpRight className="size-4 text-accent" />
        </a>
      </header>

      <MatchActions matchId={match.id} initial={match.aiMeta?.swipe?.d ?? null} />

      <MatchMeta match={match} place={where} className="-mt-2 px-1" />
      {match.cvLabel && cvs.length > 1 && (
        <p className="-mt-3 px-1 text-[13.5px] text-muted">Send your <span className="font-medium text-fg">{match.cvLabel}</span> CV for this one — it fits best of your {cvs.length}.</p>
      )}

      {(sub || match.reasons.length > 0 || match.redFlags.length > 0) && (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4">
          <p className="mb-3 text-[14px] font-medium">
            Why {match.score}
            {match.aiMeta?.verified && (
              <span className="font-normal text-muted"> · double-checked by the stronger model{match.aiMeta.verified.before !== match.score ? ` (was ${match.aiMeta.verified.before})` : ''}</span>
            )}
          </p>
          {(match.reasons.length > 0 || match.redFlags.length > 0) && (
            <ul className="mb-4 space-y-2">
              {match.reasons.map((r) => (
                <li key={r} className="flex gap-2.5 text-[14px] leading-snug"><span className="font-semibold text-fit-strong">+</span><span>{r}</span></li>
              ))}
              {match.redFlags.map((r) => (
                <li key={r} className="flex gap-2.5 text-[14px] leading-snug text-muted"><span className="font-semibold text-fit-weak">−</span><span>{r}</span></li>
              ))}
            </ul>
          )}
          {sub && <div className="space-y-2.5">
            {(Object.keys(WEIGHTS) as Array<keyof typeof WEIGHTS>).map((k) => (
              <div key={k} className="flex items-center gap-3 text-[13px]">
                <span className="w-[72px] shrink-0 text-muted">{SUB_LABEL[k]}{unknown.has(k) && <span className="block text-[12px] leading-tight" title={UNKNOWN_HINT[k]}>not stated</span>}</span>
                <span className={`relative h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2${unknown.has(k) ? ' opacity-45' : ''}`}>
                  <span className={`absolute inset-y-0 left-0 rounded-full ${(sub[k] ?? 0) >= 75 ? 'bg-fit-strong' : (sub[k] ?? 0) >= 55 ? 'bg-fit-good' : (sub[k] ?? 0) >= 35 ? 'bg-fit-ok' : 'bg-fit-weak'}`} style={{ width: `${sub[k] ?? 0}%` }} />
                </span>
                <span className="w-7 shrink-0 text-right tabular-nums">{sub[k] ?? '–'}</span>
                <span className="w-8 shrink-0 text-right text-[13px] text-muted">×{Math.round(WEIGHTS[k] * 100)}%</span>
              </div>
            ))}
          </div>}
        </section>
      )}

      {agent?.note && (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4">
          <p className="mb-1.5 text-[14px] font-medium">
            {agentName}&rsquo;s note{agent.score !== undefined && <span className="font-normal text-muted"> · its guess {agent.score}</span>}
          </p>
          <p className="whitespace-pre-line text-[14px] leading-relaxed text-muted">{agent.note}</p>
        </section>
      )}

      <RequirementsList items={match.requirements} />

      {askFirst.length > 0 && (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface px-5 py-4">
          <p className="mb-1 text-[14px] font-medium">Ask before you commit</p>
          <p className="mb-2.5 text-[13.5px] text-muted">The ad leaves {askFirst.length} of 6 basics open. Worth asking the recruiter:</p>
          <ul className="space-y-1.5">
            {askFirst.map((q) => <li key={q} className="flex gap-2.5 text-[14px] leading-snug"><span className="text-muted">?</span><span>{q}</span></li>)}
          </ul>
        </section>
      )}

      {sections.length > 0 && <AdSections sections={sections} />}

      <p className="px-1 pt-2 text-[14px] font-semibold">Prepare the application</p>

      <CompanyBrief matchId={match.id} initial={match.aiMeta?.brief} canResearch={research} />

      <TailorCv matchId={match.id} initialAdvice={match.cvAdvice ?? null} initialCv={match.tailoredCv ?? null} cvs={cvs} cvId={match.cvId} initialMeta={match.aiMeta} />

      <LetterPanel
        matchId={match.id}
        initial={match.coverLetter}
        initialMeta={match.aiMeta?.letter}
        initialHistory={match.aiMeta?.letterHistory}
        chips={refineChips(match.requirements, match.job.company)}
        claudeUrl={claudeUrl}
      />

      <details className="group border-t border-line">
        <summary className="cursor-pointer list-none py-4 text-[14px] font-medium text-muted hover:text-fg">
          Original job ad text
        </summary>
        <p className="whitespace-pre-wrap pb-6 text-[14px] leading-6 text-muted">{match.job.description}</p>
      </details>
    </>
  );
}
