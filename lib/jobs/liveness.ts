import { stripHtml } from '@/lib/sources/html';

/**
 * Is a posting still up? Pure rules for the liveness check (lib/jobs/liveness-run.ts) and the
 * auto-close fallback. Only full-list ATS boards close missing jobs at ingest (closesMissing);
 * scrapers and JSearch see only a slice of a board, so their dead postings need these rules.
 * Conservative on purpose: anything unclear is "unknown", and unknown never closes a job.
 */

export type Liveness = 'dead' | 'alive' | 'unknown';

const DAY = 864e5;

// Phrases a board shows on a taken-down ad (EN + DE). Specific enough not to match "similar jobs" widgets.
const CLOSED = [
  /\b(?:this|the) (?:job|position|vacancy|posting|role|job ad|listing)(?: posting| ad| offer)? (?:is|has) (?:no longer|not) (?:available|active|open|accepting applications)\b/i,
  /\b(?:job|position|vacancy|posting|listing) (?:is )?no longer available\b/i,
  /\bno longer accepting applications\b/i,
  /\b(?:position|role|vacancy) has (?:already )?been filled\b/i,
  /\b(?:this|the) (?:job|posting|ad|listing|vacancy) has expired\b/i,
  /\bnicht mehr verfügbar\b/i,
  /\b(?:stelle|position) (?:ist )?(?:bereits )?(?:besetzt|vergeben)\b/i,
  /\b(?:anzeige|stellenanzeige|inserat|stellenangebot) (?:ist )?(?:abgelaufen|nicht mehr (?:aktiv|online|verfügbar))\b/i,
];

// A bot wall says nothing about the posting. A bare "captcha" counts only on a short page: apply forms embed reCAPTCHA too.
const CHALLENGE = /cf-chl|challenge-platform|just a moment\.\.\.|attention required|are you a robot|verify you are human|enable javascript and cookies/i;
const CAPTCHA = /captcha/i;

// Where a board sends a dead ad: its home page, careers root or search page.
const GENERIC_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:careers?|jobs?|karriere|stellenangebote|stellen|jobsuche|job-search|search|suche|vacancies|positions|openings|404|not-found|error)?\/?$/i;

/**
 * What a fetched posting page says about the job. Closed markers are read from the visible text only
 * (scripts and hidden elements hold i18n strings like "no longer available" on live pages too).
 * Alive needs the page to show the job's title; an empty shell or a login wall is unknown.
 */
export function pageLiveness(page: { requestedUrl: string; url: string; status: number; text: string; title?: string }): Liveness {
  if (page.status === 404 || page.status === 410) return 'dead';
  if (page.status < 200 || page.status >= 300) return 'unknown'; // 403, 429, 5xx…: can't tell
  const raw = page.text.slice(0, 600_000);
  if (CHALLENGE.test(raw)) return 'unknown';
  const visible = stripHtml(raw);
  if (CAPTCHA.test(raw) && visible.length < 1500) return 'unknown';
  if (CLOSED.some((re) => re.test(visible))) return 'dead';
  if (redirectedToGeneric(page.requestedUrl, page.url)) return 'dead';
  if (page.title && !showsTitle(visible, page.title)) return 'unknown';
  return 'alive';
}

const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9+#]{3,}/g) || [];
const NOISE = new Set(['the', 'and', 'for', 'mit', 'und', 'all', 'genders']);

/** At least half the title's words appear on the page (gender markers and filler ignored). */
export function showsTitle(text: string, title: string): boolean {
  const want = [...new Set(words(title.replace(/\((?:m|w|d|f|x|div|all)(?:\s*[/|,]\s*(?:m|w|d|f|x|div))*\)/gi, ' ')))].filter((w) => !NOISE.has(w));
  if (!want.length) return true;
  const have = new Set(words(text));
  return want.filter((w) => have.has(w)).length * 2 >= want.length;
}

/** A redirect from a specific posting to a home, careers or search page. */
export function redirectedToGeneric(requested: string, final: string): boolean {
  let a: URL;
  let b: URL;
  try {
    a = new URL(requested);
    b = new URL(final);
  } catch {
    return false;
  }
  const sameish = a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '') && a.pathname === b.pathname;
  if (sameish) return false;
  // The requested link itself was generic (a careers page holding many roles): nothing to conclude.
  if (GENERIC_PATH.test(a.pathname)) return false;
  return GENERIC_PATH.test(b.pathname);
}

export interface StaleJob {
  updatedAt: Date;
  createdAt: Date;
  postedAt: Date | null;
  sourceType: string;
  sourceLastSuccessAt: Date | null;
}

// Never closed by age: hand-added and agent jobs are never re-seen; careers pages never close jobs (V34).
const NO_AUTO_CLOSE = new Set(['manual', 'agent', 'careers']);

/**
 * Auto-close without a page check. A job not seen for 21+ days while its source fetched fine since,
 * and posted 45+ days ago (createdAt when the board gave no date). JSearch rotates keywords daily, so
 * "not seen" is normal there: it closes on age alone, posted 30+ days ago.
 */
export function shouldAutoClose(job: StaleJob, now = new Date()): boolean {
  if (NO_AUTO_CLOSE.has(job.sourceType)) return false;
  const age = now.getTime() - (job.postedAt ?? job.createdAt).getTime();
  if (job.sourceType === 'jsearch') return age >= 30 * DAY;
  const unseen = now.getTime() - job.updatedAt.getTime();
  const sourceFineSince = Boolean(job.sourceLastSuccessAt && job.sourceLastSuccessAt > job.updatedAt);
  return unseen >= 21 * DAY && sourceFineSince && age >= 45 * DAY;
}

/**
 * Pages whose check came back unknown, kept in one CronJob row as {jobId: checkedAtMs} so they wait
 * `days` before the next try (alive ones refresh updatedAt instead; dead ones close). Drops old entries.
 */
export function parseChecked(json: string | null | undefined, now = Date.now(), days = 3): Record<string, number> {
  let raw: unknown;
  try {
    raw = JSON.parse(json || '{}');
  } catch {
    return {};
  }
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, at] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof at === 'number' && now - at < days * DAY) out[id] = at;
  }
  return out;
}
