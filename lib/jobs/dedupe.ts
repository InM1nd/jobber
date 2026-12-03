import { urlRank } from './hosts';

const norm = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** "(m/w/d)", "m/f/x", "(w/m/divers)", "(all genders)", "*in", ":in" differ between boards for the same ad. */
const GENDER = /\(?\s*\b[mwfdhx](?:\s*[/|,]\s*(?:[mwfdhx]|div(?:ers[e]?)?|nb|i)\b){1,3}\s*\)?|\((?:all|alle)\s+(?:genders?|geschlechter)\)|\ball genders\b|\(gn\)|[*:]in\b/gi;
/** Words a board appends to the title or company that don't change which job it is. */
const PLACE_NOISE = new Set(['wien', 'vienna', 'austria', 'osterreich', 'oesterreich', 'at', 'graz', 'linz', 'salzburg', 'innsbruck', 'klagenfurt', 'remote', 'hybrid', 'onsite', 'on', 'site', 'home', 'office', 'homeoffice', 'europe', 'eu', 'emea', 'dach', 'germany', 'deutschland', 'berlin', 'munich', 'munchen', 'full', 'time', 'vollzeit', 'and', 'or', 'in', 'from', 'only', 'based']);
const COMPANY_NOISE = new Set(['gmbh', 'ag', 'kg', 'og', 'eu', 'e', 'u', 'ltd', 'inc', 'se', 'llc', 'plc', 'bv', 'mbh', 'co', 'group', 'gruppe', 'holding', 'services', 'service', 'products', 'and', 'osterreich', 'oesterreich', 'austria', 'the']);
const PLACE_ALIAS: Record<string, string> = { wien: 'vienna', munchen: 'munich', koln: 'cologne', zurich: 'zurich', praha: 'prague', warszawa: 'warsaw' };

/** The company as a dedupe word list: no legal form, "Group", "Products & Services", "Holding", "Österreich". */
export function dedupeCompany(company: string) {
  const words = norm(company.replace(/\(.*?\)/g, ' ')).split(' ').filter(Boolean);
  const kept = words.filter((w) => !COMPANY_NOISE.has(w));
  return (kept.length ? kept : words.slice(0, 1)).join(' ');
}

/** The title without gender markers and without tails like " – Wien", " | Remote" or " – <Company>". */
export function dedupeTitle(title: string, company = '') {
  const firm = dedupeCompany(company);
  const noise = (seg: string) => {
    const n = norm(seg);
    if (!n) return true;
    if (firm && (n === firm || n.startsWith(firm + ' ') || dedupeCompany(seg) === firm)) return true;
    return n.split(' ').every((w) => PLACE_NOISE.has(w) || /^\d+$/.test(w));
  };
  const clean = title.replace(GENDER, ' ').replace(/\(([^()]*)\)/g, (m, inner: string) => (noise(inner) ? ' ' : m));
  const [head, ...tail] = clean.split(/\s+[|–—-]\s+|\s*\|\s*/);
  return norm([head, ...tail.filter((t) => !noise(t))].join(' '));
}

/** First real place word: postcodes dropped, "Wien" = "Vienna". */
export function dedupePlace(location?: string | null) {
  const word = norm(location || '').split(' ').find((w) => w && !/^\d+$/.test(w)) || '';
  return PLACE_ALIAS[word] ?? word;
}

/** Recruiters and job boards that repost an employer's ad under their own name ("Role @ Employer"). */
const RECRUITER = /^(?:devjobs(?:\.at)?|wearedevelopers|we are developers|jobgether|careerjet|jooble|talent\.com|jobleads|stellenonline|jobs ?via ?\w+|hokify|unknown(?: company)?)$/i;
const NOT_A_FIRM = /^(?:home|remote|hybrid|scale|speed|the office|a startup|startup|our client|client)$/i;

/**
 * "Senior Front End Developer @ Formunauts" → title "Senior Front End Developer", company "Formunauts". " @ " always
 * names the employer; " at " only when the listed company is a recruiter or board (so "Engineer at Scale" stays).
 * Null when the title carries no employer.
 */
export function hiringCompany(title: string, company?: string | null): { title: string; company: string } | null {
  const recruiter = !company?.trim() || RECRUITER.test(company.trim());
  const m = title.match(recruiter ? /^(.{3,}?)\s+(?:@|at|bei)\s+([^@]{2,60})$/i : /^(.{3,}?)\s+@\s+([^@]{2,60})$/);
  if (!m) return null;
  const firm = m[2].replace(/\s*\((?:m|w|f|d|x)[/|].*?\)\s*$/i, '').trim();
  const words = firm.split(/\s+/);
  if (words.length > 6 || NOT_A_FIRM.test(firm) || !/^[\p{Lu}\d]/u.test(firm)) return null;
  return { title: m[1].trim(), company: firm };
}

export function makeDedupeKey(company: string, title: string, location?: string | null): string {
  return `${dedupeCompany(company)}|${dedupeTitle(title, company)}|${dedupePlace(location)}`;
}

/** The same vacancy at match level: company + title, any place (one company's role in two cities is applied to once). */
export function sameVacancyKey(company: string, title: string) {
  return `${dedupeCompany(company)}|${dedupeTitle(title, company)}`;
}

const TRACKING = /^(utm_|gclid|fbclid|ref|refid|trk|src|source|mc_)/i;
export function normalizeUrl(raw: unknown): string | null {
  if (!raw) return null;
  try {
    const u = new URL(String(raw).trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    const q = u.searchParams.toString();
    return `url:${host}${path}${q ? '?' + q : ''}`;
  } catch {
    return null;
  }
}
export function isGenericCareersUrl(key: string | null) {
  if (!key) return false;
  const path = key.replace(/^url:[^/?]+/, '').split('?')[0].toLowerCase();
  return path === '' || /\/(careers?|jobs?|karriere|stellen(angebote)?|join(-us)?|work-with-us|open-positions)$/.test(path);
}

/**
 * The link as a dedupe key: the same posting reached through two boards (or with tracking
 * parameters) is one job. Null for generic careers pages and links shared by several roles.
 * Idea from AienTech/dossier (agent dedupe key).
 */
export function jobUrlKey(url: string | null | undefined, sourceType?: string): string | null {
  if (sourceType === 'hackernews' || sourceType === 'manual') return null; // one HN post = several roles at one link
  const key = normalizeUrl(url);
  if (!key || isGenericCareersUrl(key)) return null;
  // Pages that list many jobs at one address (search results, RSS) aren't one posting.
  if (/[?&](q|query|search|keywords?)=/i.test(key)) return null;
  return key;
}


type JobView = { url: string | null; company: string; title: string };
/** Keys under which two copies count as one vacancy: the posting link, and company + title. */
export function vacancyKeys(v: JobView): string[] {
  return [jobUrlKey(v.url), `v:${sameVacancyKey(v.company, v.title)}`].filter((k): k is string => Boolean(k));
}
/**
 * One row per vacancy for a list already sorted best-first: rows with the same posting link or the same
 * company + title (sameVacancyKey) collapse into one. The kept copy is the one closest to the employer
 * (ATS > own site / karriere.at > aggregator), ties go to the earlier (higher scored) row; it takes the
 * place of the group's first row.
 */
export function collapseDuplicates<T>(rows: T[], view: (row: T) => JobView): T[] {
  const groupOf = new Map<string, number>();
  const groups: T[][] = [];
  for (const row of rows) {
    const keys = vacancyKeys(view(row));
    const hit = keys.map((k) => groupOf.get(k)).find((g) => g != null);
    const g = hit ?? groups.push([]) - 1;
    groups[g].push(row);
    for (const k of keys) if (!groupOf.has(k)) groupOf.set(k, g);
  }
  return groups.map((list) => list.reduce((best, row) => (urlRank(view(row).url) > urlRank(view(best).url) ? row : best)));
}
