import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import { safeFetchText } from '@/lib/net/safe-fetch';
import { jobsFromJsonLd } from '@/lib/jobs/extract';
import type { JobSource, JobSourceConfig, RawJob } from './types';

/**
 * A company's own careers page without a public ATS board (lib/companies/careers-pages.json). One request a
 * day (ingestSource), through safeFetchText. Reads the page's JSON-LD JobPostings; without them, links that
 * look like single job ads. A missing job means nothing here (not a full list), so nothing is closed.
 */

const JOB_PATH = /\/(jobs?|stellen(angebote)?|stelle|karriere|careers?|positions?|vacanc(y|ies)|offene-stellen|job-offers?|openings?)\/[^?#]{3,}/i;
const JOB_WORDS = /developer|engineer|entwickler|programmier|designer|architect|devops|frontend|front-end|backend|full[ -]?stack|software|data|product|qa|tester|scrum|manager|lead|consultant|analyst|specialist|(\((?:m|w|f|d|x)\s*\/|\ball genders\b|\(gn\))/i;
const NOT_JOB = /^(jobs?|karriere|careers?|alle jobs|all jobs|offene stellen|open positions|initiativbewerbung|apply|bewerben|mehr|more|details|zum job)$/i;

const idOf = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);

/** Pure: jobs on one careers page. */
export function parseCareersPage(html: string, pageUrl: string, company: string): RawJob[] {
  const base = new URL(pageUrl);
  const ld = jobsFromJsonLd(html);
  if (ld.length) {
    return ld.slice(0, 100).map((j) => {
      const url = j.url ? new URL(j.url, base).toString() : pageUrl;
      return {
        externalId: `careers:${idOf(`${j.id || url}|${j.title}`)}`,
        company: j.company || company,
        title: j.title,
        location: j.location,
        remote: j.remote,
        description: j.description || `${j.title} at ${j.company || company}.`,
        postedAt: j.postedAt,
        url,
      };
    });
  }
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const out: RawJob[] = [];
  $('a[href]').each((_, e) => {
    const a = $(e);
    const title = a.text().replace(/\s+/g, ' ').trim();
    if (title.length < 6 || title.length > 140 || NOT_JOB.test(title)) return;
    let url: URL;
    try {
      url = new URL(a.attr('href')!, base);
    } catch {
      return;
    }
    if (!/^https?:$/.test(url.protocol) || url.toString() === base.toString()) return;
    const sameSite = url.hostname.replace(/^www\./, '').endsWith(base.hostname.replace(/^www\./, '').split('.').slice(-2).join('.'));
    if (!sameSite || !JOB_PATH.test(url.pathname) || !JOB_WORDS.test(title)) return;
    url.hash = '';
    const key = url.toString();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ externalId: `careers:${idOf(key)}`, company, title, remote: /remote|home.?office/i.test(title), description: `${title} at ${company}. Listed on the company's careers page.`, url: key });
  });
  return out.slice(0, 60);
}

export class CareersPageSource implements JobSource {
  constructor(private config: JobSourceConfig) {}

  async fetch(): Promise<RawJob[]> {
    const res = await safeFetchText(this.config.sourceUrl, { headers: { 'user-agent': 'JobberBot/1.0 (personal job search, one request a day)', accept: 'text/html' }, timeoutMs: 15_000, maxBytes: 2_000_000 });
    if (!res.ok) throw new Error(`careers page answered ${res.status}`);
    return parseCareersPage(res.text, res.url, this.config.company);
  }
}
