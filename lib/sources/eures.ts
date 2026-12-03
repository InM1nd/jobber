import { JobSource, JobSourceConfig, RawJob } from './types';
import { looksRemote, stripHtml } from './html';
import { viaLine } from './via';

/**
 * EURES, the EU job mobility portal (European Labour Authority): every public employment service's vacancies,
 * Austria's AMS included. Public search API, no key (unofficial docs: github.com/rorar/EURES-API-Documentation).
 * Reuse is allowed with credit to the ELA (eures.europa.eu/legal-notice_en), so each job carries a via line.
 * The source URL holds the country and the title words: `…/jv-search/search#q=frontend react&c=at`.
 * Words inside one keyword are OR'd by EURES; separate keyword objects are AND'd, so we send one.
 */
export const EURES_SEARCH = 'https://europa.eu/eures/api/jv-searchengine/public/jv-search/search';
const PAGE_SIZE = 50;
const MAX_PAGES = 3;

/** EU/EEA countries plus Switzerland: the ones EURES lists. */
const EEA = 'at be bg hr cy cz dk ee fi fr de gr hu ie it lv lt lu mt nl pl pt ro sk si es se is li no ch'.split(' ');
const names = (lang: string) => new Intl.DisplayNames([lang], { type: 'region' });

/** "Austria", "Österreich" or "AT" → "at"; null outside EURES. */
export function euresCountry(country: string | null | undefined): string | null {
  const n = (country || '').trim().toLowerCase();
  if (!n) return null;
  const en = names('en'), de = names('de');
  return EEA.find((c) => c === n || en.of(c.toUpperCase())?.toLowerCase() === n || de.of(c.toUpperCase())?.toLowerCase() === n) || null;
}

/** Unique title words from the user's keywords, at most 10 (one OR query). */
export function euresWords(keywords: string[]) {
  const words = keywords.flatMap((k) => {
    const low = k.toLowerCase();
    return [...low.split(/[\s,/+]+/), ...(/full[\s-]?stack/.test(low) ? ['fullstack', 'full-stack'] : [])];
  });
  return [...new Set(words.filter((w) => w.length > 1 && !GENERIC.has(w)))].slice(0, 10);
}
/**
 * Words that match half the job market when OR'd alone in a title search ("product" → Product Manager Aktivreisen,
 * "engineer" → Network Systems Engineer): they only make sense next to another word, which EURES can't express.
 */
const GENERIC = new Set(['engineer', 'engineering', 'product', 'design', 'designer', 'manager', 'consultant', 'specialist', 'senior', 'junior', 'lead', 'full', 'stack', 'the', 'and', 'of', 'in', 'm/w/d']);

/**
 * Austrian NUTS-2 regions (first four characters of the NUTS-3 code). Matching on the prefix keeps working when the
 * NUTS-3 codes change (NUTS 2024, in use from 2027-01-01).
 */
const AT_REGIONS: Record<string, string> = {
  AT11: 'Burgenland', AT12: 'Niederösterreich', AT13: 'Wien', AT21: 'Kärnten', AT22: 'Steiermark',
  AT31: 'Oberösterreich', AT32: 'Salzburg', AT33: 'Tirol', AT34: 'Vorarlberg',
};

export function euresLocation(map: Record<string, string[]> | null | undefined): string {
  const en = names('en');
  return Object.entries(map || {})
    .map(([cc, codes]) => {
      const country = en.of(cc.toUpperCase()) || cc;
      const regions = [...new Set((codes || []).map((c) => (cc.toUpperCase() === 'AT' ? AT_REGIONS[String(c).slice(0, 4)] : undefined)).filter(Boolean))];
      return regions.length ? regions.map((r) => `${r}, ${country}`).join('; ') : country;
    })
    .join('; ');
}

export function parseEures(data: unknown): RawJob[] {
  const list = (data as { jvs?: unknown[] })?.jvs;
  if (!Array.isArray(list)) return [];
  return list
    .filter((j: any) => j?.id && j?.title)
    .map((j: any) => {
      const title = stripHtml(String(j.title));
      return {
        externalId: `eures:${j.id}`,
        // AMS ads often name no employer ("siehe Beschreibung" = see the description).
        company: stripHtml(String(j.employer?.name || '')).replace(/^(siehe beschreibung|see description|n\/a|-)$/i, '') || 'Unknown',
        title,
        location: euresLocation(j.locationMap) || undefined,
        remote: looksRemote(title),
        description: `${stripHtml(String(j.description || '')).slice(0, 18_000)}\n\n${viaLine('EURES', 'European Labour Authority')}`,
        postedAt: j.creationDate ? new Date(Number(j.creationDate)) : undefined,
        url: `https://europa.eu/eures/portal/jv-se/jv-details/${encodeURIComponent(j.id)}?lang=en`,
      } satisfies RawJob;
    });
}

export function euresBody(words: string[], country: string, page: number) {
  return {
    resultsPerPage: PAGE_SIZE,
    page,
    sortSearch: 'MOST_RECENT',
    keywords: words.length ? [{ keyword: words.join(' '), specificSearchCode: 'TITLE' }] : [],
    publicationPeriod: null,
    occupationUris: [],
    skillUris: [],
    requiredExperienceCodes: [],
    positionScheduleCodes: [],
    sectorCodes: [],
    educationAndQualificationLevelCodes: [],
    positionOfferingCodes: [],
    locationCodes: [country],
    euresFlagCodes: [],
    otherBenefitsCodes: [],
    requiredLanguages: [],
    minNumberPost: null,
    sessionId: 'jobber',
  };
}

export class EuresSource implements JobSource {
  constructor(private config: JobSourceConfig) {}

  async fetch(): Promise<RawJob[]> {
    const p = new URLSearchParams(this.config.sourceUrl.split('#')[1] || '');
    const country = p.get('c') || 'at';
    const words = (p.get('q') || '').split(/\s+/).filter(Boolean);
    const out: RawJob[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await fetch(EURES_SEARCH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'Jobber/1.0 (+https://jobber-kohl.vercel.app)' },
        body: JSON.stringify(euresBody(words, country, page)),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`EURES: HTTP ${res.status}`);
      const data = await res.json();
      const jobs = parseEures(data);
      out.push(...jobs);
      if (jobs.length < PAGE_SIZE || page * PAGE_SIZE >= Number(data?.numberRecords || 0)) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return out;
  }
}
