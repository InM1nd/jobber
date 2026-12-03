import { JobSource, JobSourceConfig, RawJob } from './types';
import { stripHtml } from './html';
import { viaLine } from './via';

/**
 * 4dayweek.io: jobs with a 4-day week or shorter hours. Free public API, no key, 60 requests a minute; it asks for a
 * link back (4dayweek.io/developers), so each job carries a via line and links to its 4dayweek.io page.
 * `country=` matches an office in that country or a remote role open to it, so one source per country covers both.
 */
export const FOURDAYWEEK_CATEGORIES = 'engineering,devops,data,design,product';
const LIMIT = 100;
const MAX_PAGES = 2;

export function fourDayWeekUrl(country: string) {
  return `https://4dayweek.io/api/v2/jobs?country=${encodeURIComponent(country)}&category=${FOURDAYWEEK_CATEGORIES}&limit=${LIMIT}`;
}

interface Loc { city?: string; country?: string; continent?: string; work_arrangement?: string }

const placeOf = (l: Loc) => [l.city, l.country].filter(Boolean).join(', ') || l.continent || '';

/**
 * Remote: "Remote" (no list = anywhere) or "Remote (Austria, Germany, …)" with the searched country first, so the
 * pre-filter's remote restriction check sees it. Office roles: "Vienna, Austria · Hybrid".
 */
export function fourDayWeekLocation(arrangement: string | undefined, locs: Loc[] = [], country = '') {
  const first = (l: Loc) => ((l.country || '').toLowerCase() === country.toLowerCase() ? 0 : 1);
  const sorted = [...locs].sort((a, b) => first(a) - first(b));
  if (arrangement === 'remote') {
    const places = [...new Set(sorted.map((l) => l.country || l.continent).filter(Boolean))];
    return places.length ? `Remote (${places.slice(0, 6).join(', ')}${places.length > 6 ? ', …' : ''})` : 'Remote';
  }
  const places = [...new Set(sorted.map(placeOf).filter(Boolean))].slice(0, 3).join('; ');
  return [places, arrangement === 'hybrid' ? 'Hybrid' : ''].filter(Boolean).join(' · ');
}

const SCHEDULE: Record<string, string> = {
  '4_day_week': '4-day week', '9_day_fortnight': '9-day fortnight', flexible_hours: 'Flexible hours', part_time: 'Part-time', reduced_hours: 'Reduced hours',
};

export function parseFourDayWeek(data: unknown, country = ''): RawJob[] {
  const list = (data as { data?: unknown[] })?.data;
  if (!Array.isArray(list)) return [];
  return list
    .filter((j: any) => j?.id && j?.url)
    .map((j: any) => {
      const hours = j.hours_per_week_min ? `${j.hours_per_week_min}${j.hours_per_week_max && j.hours_per_week_max !== j.hours_per_week_min ? `-${j.hours_per_week_max}` : ''} h/week` : '';
      const schedule = [SCHEDULE[j.schedule_type] || '', hours].filter(Boolean).join(', ');
      const stack = [...(j.stack || []), ...(j.tools || [])].map((s: { name?: string }) => s?.name).filter(Boolean).join(', ');
      const yearly = j.salary_period === 'year' || !j.salary_period;
      return {
        externalId: `4dw:${j.id}`,
        company: String(j.company?.name || 'Unknown'),
        title: String(j.title || 'Untitled'),
        location: fourDayWeekLocation(j.work_arrangement, j.locations, country) || undefined,
        remote: j.work_arrangement === 'remote',
        description: [
          stripHtml(String(j.description || '')).slice(0, 18_000),
          schedule && `Schedule: ${schedule}`,
          stack && `Stack: ${stack}`,
          viaLine('4dayweek.io', 'https://4dayweek.io'),
        ].filter(Boolean).join('\n\n'),
        salaryMin: yearly && j.salary_min ? Math.round(j.salary_min / 100) : undefined,
        salaryMax: yearly && j.salary_max ? Math.round(j.salary_max / 100) : undefined,
        currency: yearly && j.salary_min ? j.salary_currency : undefined,
        postedAt: j.posted_at ? new Date(j.posted_at) : undefined,
        url: String(j.url),
      } satisfies RawJob;
    });
}

export class FourDayWeekSource implements JobSource {
  constructor(private config: JobSourceConfig) {}

  async fetch(): Promise<RawJob[]> {
    const country = new URL(this.config.sourceUrl).searchParams.get('country') || '';
    const out: RawJob[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await fetch(`${this.config.sourceUrl}&page=${page}`, {
        headers: { accept: 'application/json', 'user-agent': 'Jobber/1.0 (+https://jobber-kohl.vercel.app)' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`4dayweek: HTTP ${res.status}`);
      const data = await res.json();
      out.push(...parseFourDayWeek(data, country));
      if (!data?.has_more) break;
    }
    return out;
  }
}
