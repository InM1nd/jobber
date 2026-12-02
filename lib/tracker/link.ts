import { getPrisma } from '@/lib/db/prisma';
import { isGenericCareersUrl, normalizeUrl } from '@/lib/agent/api';
import { collapseDuplicates, vacancyKeys } from '@/lib/jobs/dedupe';

/**
 * Links tracker Applications to Jobs the user has matches for (sets Application.jobId), so Matches,
 * alerts and digests can hide jobs that are already in the tracker. Never deletes anything.
 * Same job = same normalized URL (generic careers pages also need company+role), or fuzzy company + role.
 */
const LEGAL = /\b(gmbh|ag|se|inc|ltd|llc|kg|og|co|corp|corporation|company|sa|sas|bv|nv|plc|ab|oy|as|sro|spa|srl|limited|holding|group|the|e\.?u|mbh)\b/g;
const strip = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
export function normCompany(s: string) {
  return strip(s).replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(LEGAL, ' ').replace(/\s+/g, ' ').trim();
}
const ROLE_NOISE = new Set(['m', 'w', 'd', 'f', 'x', 'mwd', 'fmx', 'all', 'genders', 'gender', 'remote', 'hybrid', 'vienna', 'wien', 'austria', 'onsite', 'in', 'and', 'the', 'of', 'for', 'with', 'a', 'to', 'at', 'based', 'eu', 'uk', 'eea', 'emea', 'europe', 'germany', 'deutschland', 'worldwide', 'anywhere']);
const ROLE_ALIAS: Record<string, string> = { developer: 'engineer', dev: 'engineer', entwickler: 'engineer', fullstack: 'full stack', 'front end': 'frontend', 'back end': 'backend', sr: 'senior', jr: 'junior' };
export function roleTokens(s: string) {
  let t = strip(s).replace(/[()]/g, ' ').replace(/[^a-z0-9+#. ]+/g, ' ');
  t = t.replace(/front[ -]end|back[ -]end/g, (m) => (m.startsWith('front') ? 'frontend' : 'backend')).replace(/\bfull-?stack\b/g, 'full stack');
  return new Set(t.split(/\s+/).map((w) => ROLE_ALIAS[w] ?? w).flatMap((w) => w.split(' ')).filter((w) => w && !ROLE_NOISE.has(w)));
}
export function sameCompany(a: string, b: string) {
  const x = normCompany(a), y = normCompany(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [s, l] = x.length < y.length ? [x, y] : [y, x];
  return s.length >= 3 && (l.startsWith(s + ' ') || l.endsWith(' ' + s) || l.replace(/ /g, '') === s.replace(/ /g, ''));
}
export function sameRole(a: string, b: string) {
  const x = roleTokens(a), y = roleTokens(b);
  if (!x.size || !y.size) return false;
  // Different specialisations of the same title (Front-End vs Back-End leaning, intern vs full role) are different jobs.
  for (const k of ['frontend', 'backend', 'intern', 'internship', 'student', 'working', 'manager']) if (x.has(k) !== y.has(k) && (k !== 'frontend' && k !== 'backend' ? true : (x.has('frontend') || x.has('backend')) && (y.has('frontend') || y.has('backend')))) return false;
  const inter = [...x].filter((w) => y.has(w)).length;
  const jaccard = inter / (x.size + y.size - inter);
  const [s, l] = x.size <= y.size ? [x, y] : [y, x];
  const subset = s.size >= 2 && [...s].every((w) => l.has(w));
  return jaccard >= 0.6 || subset;
}

type AppLite = { id: string; company: string; role: string; url: string | null; jobId: string | null };
type JobLite = { id: string; url: string; title: string; company: string };
export function findJobFor(app: AppLite, jobs: JobLite[]): JobLite | undefined {
  const key = normalizeUrl(app.url);
  const generic = isGenericCareersUrl(key);
  const fuzzy = (j: JobLite) => sameCompany(app.company, j.company) && sameRole(app.role, j.title);
  if (key) {
    const byUrl = jobs.find((j) => normalizeUrl(j.url) === key && (!generic || fuzzy(j)));
    if (byUrl) return byUrl;
  }
  return jobs.find(fuzzy);
}

/** Link unlinked applications of a user to their matched jobs. Returns the links made. */
export async function linkApplications(userId: string, opts: { applicationIds?: string[] } = {}) {
  const prisma = getPrisma();
  const apps = await prisma.application.findMany({
    where: { userId, jobId: null, ...(opts.applicationIds ? { id: { in: opts.applicationIds } } : {}) },
    select: { id: true, company: true, role: true, url: true, jobId: true },
  });
  if (!apps.length) return [];
  const taken = new Set((await prisma.application.findMany({ where: { userId, jobId: { not: null } }, select: { jobId: true } })).map((a) => a.jobId!));
  const matches = await prisma.jobMatch.findMany({
    where: { userId },
    select: { job: { select: { id: true, url: true, title: true, company: true, source: { select: { company: true } } } } },
  });
  const jobs: JobLite[] = matches
    .map((m) => ({ id: m.job.id, url: m.job.url, title: m.job.title, company: m.job.company || m.job.source.company }))
    .filter((j) => !taken.has(j.id));
  const links: { applicationId: string; jobId: string; app: string; job: string }[] = [];
  const link = async (app: AppLite, job: JobLite) => {
    taken.add(job.id);
    await prisma.application.update({ where: { id: app.id }, data: { jobId: job.id } });
    links.push({ applicationId: app.id, jobId: job.id, app: `${app.company} — ${app.role}`, job: `${job.company} — ${job.title}` });
  };
  const left: AppLite[] = [];
  for (const app of apps) {
    const job = findJobFor(app, jobs.filter((j) => !taken.has(j.id)));
    if (job) await link(app, job);
    else left.push(app);
  }
  // Not among the user's matches: the exact posting link may still be in the shared pool (one indexed lookup).
  // Linked, the tracker learns when the company takes the listing down.
  const byKey = new Map(left.map((a) => [normalizeUrl(a.url), a] as const).filter(([k]) => k && !isGenericCareersUrl(k)) as Array<[string, AppLite]>);
  if (byKey.size) {
    const pool = await prisma.job.findMany({
      where: { urlKey: { in: [...byKey.keys()] } },
      select: { id: true, url: true, title: true, company: true, urlKey: true, source: { select: { company: true } } },
      orderBy: { createdAt: 'asc' },
    });
    for (const j of pool) {
      const app = byKey.get(j.urlKey!);
      if (!app || taken.has(j.id)) continue;
      byKey.delete(j.urlKey!);
      await link(app, { id: j.id, url: j.url, title: j.title, company: j.company || j.source.company });
    }
  }
  return links;
}

/** Statuses meaning the user already applied (or got further). Only these hide a match; to_apply / check_listing / skip still show. */
export const APPLIED_STATUSES = ['applied', 'interview', 'on_hold', 'offer', 'rejected'];

/** Prisma filter: matches whose job is still open and not linked to an application the user already sent. */
export const notTracked = (userId: string) => ({ job: { isActive: true, applications: { none: { userId, status: { in: APPLIED_STATUSES } } } } });

export type TrackerApp = { company: string; role: string; url: string | null; status: string; updatedAt?: Date | null; appliedAt?: Date | null };
type JobFace = { url: string | null; title: string; company: string };

/** Same role after normalization (gender markers, place words, aliases), word for word; stricter than sameRole. */
export function sameRoleExact(a: string, b: string) {
  const x = roleTokens(a), y = roleTokens(b);
  return x.size > 0 && x.size === y.size && [...x].every((w) => y.has(w));
}

const STATUS_LABEL: Record<string, string> = { to_apply: 'to apply', check_listing: 'check listing', on_hold: 'on hold' };
const ddmm = (d: Date) => `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * What the tracker says about one job. Hidden: same link as an application already sent; the same company
 * and exactly the same role in any status (every board's copy, also rejected and skipped ones); or a close
 * role match that was already sent. A job whose exact link is a not-yet-sent tracker row stays visible.
 * Same company, other role: visible with a note like "in tracker: rejected 14.10".
 */
export function trackerVerdict(apps: TrackerApp[], job: JobFace): { hide: boolean; note: string | null } {
  const key = normalizeUrl(job.url);
  const linkOf = (a: TrackerApp) => {
    const k = normalizeUrl(a.url);
    return k && !isGenericCareersUrl(k) ? k : null;
  };
  const sent = (a: TrackerApp) => APPLIED_STATUSES.includes(a.status);
  const firm = apps.filter((a) => sameCompany(a.company, job.company));
  if (key && apps.some((a) => sent(a) && linkOf(a) === key)) return { hide: true, note: null };
  if (firm.some((a) => sameRoleExact(a.role, job.title))) return { hide: true, note: null };
  const openLink = key && apps.some((a) => !sent(a) && linkOf(a) === key);
  if (!openLink && firm.some((a) => sent(a) && sameRole(a.role, job.title))) return { hide: true, note: null };
  const latest = firm.filter((a) => !(openLink && linkOf(a) === key)).sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0))[0];
  if (!latest) return { hide: false, note: null };
  const when = latest.updatedAt ?? latest.appliedAt;
  return { hide: false, note: `in tracker: ${STATUS_LABEL[latest.status] ?? latest.status}${when ? ` ${ddmm(when)}` : ''}` };
}

type TrackedRow = { job: { url: string; title: string; company: string | null; source: { company: string } } };
/**
 * One application can only carry one jobId, but the same posting often arrives from several boards
 * (ATS + karriere.at + derStandard + aggregators). Drops every match the tracker already covers
 * (trackerVerdict), collapses copies of one vacancy into the copy closest to the employer, and sets
 * `trackerNote` on jobs at a company that is in the tracker for another role.
 * One small indexed query for the user's tracker, then in-memory matching.
 */
export async function dropTracked<T extends TrackedRow>(userId: string, rows: T[]): Promise<Array<T & { trackerNote: string | null }>> {
  if (!rows.length) return [];
  const apps = await getPrisma().application.findMany({ where: { userId }, select: { company: true, role: true, url: true, status: true, updatedAt: true, appliedAt: true } });
  return filterTracked(apps, rows);
}

/** dropTracked without the query (pure, tested). */
export function filterTracked<T extends TrackedRow>(apps: TrackerApp[], rows: T[]): Array<T & { trackerNote: string | null }> {
  const face = (r: T) => ({ url: r.job.url, title: r.job.title, company: r.job.company || r.job.source.company });
  const verdicts = new Map(rows.map((r) => [r, apps.length ? trackerVerdict(apps, face(r)) : { hide: false, note: null }]));
  // A hidden copy hides its siblings from other boards too.
  const hidden = new Set(rows.filter((r) => verdicts.get(r)!.hide).flatMap((r) => vacancyKeys(face(r))));
  const visible = rows.filter((r) => !vacancyKeys(face(r)).some((k) => hidden.has(k)));
  return collapseDuplicates(visible, face).map((r) => ({ ...r, trackerNote: verdicts.get(r)!.note }));
}
