import { JobSource, JobSourceConfig, RawJob } from './types';
import { looksRemote, stripHtml } from './html';

/**
 * JOIN (join.com) has no public jobs API. Its public company page embeds the open jobs as JSON in
 * `<script id="island-page-data">` (pageData.jobs: 5 per page, `?page=N`), and each job page embeds the full job
 * (pageData.job: description, salary). robots.txt only blocks `/*\/lp/`. We read up to 4 list pages and the
 * newest MAX_DETAILS job pages, one request a second.
 */
const UA = 'Mozilla/5.0 (compatible; JobberBot/1.0; personal job search, low volume)';
const MAX_PAGES = 4;
const MAX_DETAILS = 10;

export function joinSlug(url: string): string | null {
  return url.match(/join\.com\/companies\/([\w-]+)/i)?.[1] || null;
}

function pageData(html: string): any {
  const m = html.match(/<script[^>]*id="island-page-data"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  try {
    return JSON.parse(m[1])?.pageData || null;
  } catch {
    return null;
  }
}

function salary(j: any) {
  const per = j.salaryFrequency === 'PER_MONTH' ? 14 : j.salaryFrequency === 'PER_HOUR' ? 0 : 1;
  const from = j.salaryAmountFrom?.amount, to = j.salaryAmountTo?.amount;
  if (!per || !from || j.settings?.showSalary === false) return {};
  return { salaryMin: Math.round((from / 100) * per), salaryMax: to ? Math.round((to / 100) * per) : undefined, currency: j.salaryAmountFrom?.currency };
}

function toJob(j: any, slug: string): RawJob {
  const place = [j.city?.cityName, j.city?.countryName].filter(Boolean).join(', ');
  const mode = j.workplaceType === 'HYBRID' ? 'Hybrid' : j.workplaceType === 'REMOTE' ? 'Remote' : '';
  return {
    externalId: String(j.id),
    title: String(j.title || 'Untitled'),
    location: [place, mode].filter(Boolean).join(' · ') || undefined,
    remote: j.workplaceType === 'REMOTE' || looksRemote(place),
    description: j.description
      ? stripHtml(String(j.description)).slice(0, 18_000)
      : [j.title, j.category?.name, j.employmentType?.name, j.workplaceType].filter(Boolean).join(' · '),
    ...salary(j),
    postedAt: j.createdAt ? new Date(j.createdAt) : undefined,
    url: `https://join.com/companies/${slug}/${j.idParam || j.id}`,
  };
}

/** One company list page: its jobs (title, place, no description) and the page count. */
export function parseJoinPage(html: string, slug: string): { jobs: RawJob[]; pageCount: number } {
  const jobs = pageData(html)?.jobs;
  if (!jobs) return { jobs: [], pageCount: 0 };
  return { jobs: (jobs.items || []).map((j: any) => toJob(j, slug)), pageCount: Number(jobs.pagination?.pageCount || 0) };
}

/** One job page: the full job, or null when the page has none (taken down, layout changed). */
export function parseJoinJob(html: string, slug: string): RawJob | null {
  const job = pageData(html)?.job;
  return job?.id ? toJob(job, slug) : null;
}

const pause = () => new Promise((r) => setTimeout(r, 1000));

export class JoinSource implements JobSource {
  constructor(private config: JobSourceConfig) {}

  private async get(url: string) {
    const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`JOIN: HTTP ${res.status} for ${url}`);
    return res.text();
  }

  async fetch(): Promise<RawJob[]> {
    const slug = joinSlug(this.config.sourceUrl);
    if (!slug) throw new Error('Not a join.com company URL');
    const out: RawJob[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const html = await this.get(`https://join.com/companies/${slug}${page > 1 ? `?page=${page}` : ''}`);
      const { jobs, pageCount } = parseJoinPage(html, slug);
      // A page without the embedded data means JOIN changed its layout again: fail loudly, not "0 jobs" (B11).
      if (page === 1 && !pageData(html)) throw new Error(`JOIN ${slug}: no island-page-data on the company page`);
      out.push(...jobs);
      if (page >= pageCount || !jobs.length) break;
      await pause();
    }
    // Descriptions from the job pages, newest first; a failed page keeps the list entry.
    const newest = [...out].sort((a, b) => (b.postedAt?.getTime() || 0) - (a.postedAt?.getTime() || 0)).slice(0, MAX_DETAILS);
    for (const job of newest) {
      await pause();
      const full = await this.get(job.url).then((h) => parseJoinJob(h, slug)).catch(() => null);
      // The job page names places in the ad's language ("Köln, Deutschland"): keep the list's English location.
      if (full) out[out.indexOf(job)] = { ...job, description: full.description, salaryMin: full.salaryMin, salaryMax: full.salaryMax, currency: full.currency };
    }
    return out;
  }
}
