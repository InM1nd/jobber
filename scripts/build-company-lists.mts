// Turns a researched list of companies into Jobber's two company lists:
//  - a readable ATS board (in the URL, or linked from the careers page) → scripts/seed-candidates.json
//    (then run `node scripts/verify-seed.mjs`, which keeps boards with open jobs and writes lib/companies/seed.json);
//  - a careers page without an ATS → lib/companies/careers-pages.json (read daily by the 'careers' source).
// Input: JSON array [{name, city, careersUrl, industry, tags, country?, atsOnly?, austriaFit?}] (tags: "a,b,c").
//  - country: anything but Austria (e.g. "remote") leaves out the "austria" tag, which makes the owner watch a board;
//  - atsOnly: no careers-page entry when no ATS is found (for long, mostly non-Austrian lists);
//  - austriaFit: keep an ATS board only if one of its open jobs passes the pre-filter's location rule for someone
//    in Vienna (city, country or remote open to Austria); used for remote-company lists.
// Usage: npx tsx scripts/build-company-lists.mts <companies.json> [--dry-run]
// Hits each careers page once (safe fetch, 1.5 s apart per host). Companies already in either list are skipped.
import { readFileSync, writeFileSync } from 'node:fs';
import { detectAtsFromUrl } from '../lib/companies/detect';
import { safeFetchText } from '../lib/net/safe-fetch';
import { sameCompany } from '../lib/tracker/link';
import { boardUrl } from '../lib/companies/seed';
import { createJobSource } from '../lib/sources/factory';
import { locationTier } from '../lib/jobs/prefilter';

type In = { name: string; city?: string; careersUrl: string; industry?: string; tags?: string; country?: string; atsOnly?: boolean; austriaFit?: boolean };
type Candidate = [string, string, string, string, string];
type Page = { name: string; city: string; careersUrl: string; industry: string; tags: string[] };

const [file] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const DRY = process.argv.includes('--dry-run');
if (!file) {
  console.error('usage: npx tsx scripts/build-company-lists.mts <companies.json> [--dry-run]');
  process.exit(1);
}
const input = (JSON.parse(readFileSync(file, 'utf8')) as In[]).filter((c) => c?.name && /^https?:\/\//i.test(c?.careersUrl || ''));
const candidates = JSON.parse(readFileSync('scripts/seed-candidates.json', 'utf8')) as Candidate[];
const pagesFile = JSON.parse(readFileSync('lib/companies/careers-pages.json', 'utf8')) as { verifiedAt: string | null; companies: Page[] };
const known = [...candidates.map((c) => c[0]), ...pagesFile.companies.map((c) => c.name)];
const tagsOf = (c: In) => {
  const tags = (c.tags || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
  const austrian = !c.country || /^(austria|österreich|at)$/i.test(c.country.trim());
  return [...new Set(austrian ? [...tags.slice(0, 4), 'austria'] : tags)].slice(0, 5);
};

/** Open jobs on the board that someone in Vienna could take (on-site in Austria or remote open to Austria). */
async function austriaFit(ats: string, slug: string) {
  try {
    const jobs = await createJobSource({ company: slug, sourceType: ats, sourceUrl: boardUrl({ ats, slug }) }).fetch();
    const me = { location: 'Vienna, Austria', openTo: ['city', 'country', 'remote'] } as never;
    return jobs.filter((j) => ['city', 'country', 'remote'].includes(locationTier(me, { ...j, location: j.location || null } as never).tier)).length;
  } catch {
    return 0;
  }
}

const lastHit = new Map<string, number>();
async function page(url: string) {
  const host = new URL(url).host;
  const wait = (lastHit.get(host) || 0) + 1500 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHit.set(host, Date.now());
  return safeFetchText(url, { headers: { 'user-agent': 'JobberBot/1.0 (personal job search; company list check)', accept: 'text/html' }, timeoutMs: 15_000, maxBytes: 2_000_000 });
}

const addedAts: Candidate[] = [];
const addedPages: Page[] = [];
const dropped: string[] = [];
const skipped: string[] = [];
const queue = input.filter((c) => !known.some((k) => sameCompany(k, c.name)));
console.log(`${input.length} in, ${input.length - queue.length} already known, checking ${queue.length}`);

async function worker() {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const industry = c.industry || 'Software & AI';
    let hit = detectAtsFromUrl(c.careersUrl);
    let finalUrl = c.careersUrl;
    if (!hit) {
      try {
        const res = await page(c.careersUrl);
        finalUrl = res.url;
        if (!res.ok) {
          dropped.push(`${c.name} (HTTP ${res.status})`);
          continue;
        }
        hit = detectAtsFromUrl(res.url) || detectAtsFromUrl(res.text);
      } catch (e) {
        dropped.push(`${c.name} (${(e as Error).message.slice(0, 60)})`);
        continue;
      }
    }
    if (hit) {
      if (candidates.some((x) => x[1] === hit!.ats && x[2].toLowerCase() === hit!.slug.toLowerCase()) || addedAts.some((x) => x[1] === hit!.ats && x[2] === hit!.slug)) continue;
      if (c.austriaFit && !(await austriaFit(hit.ats, hit.slug))) {
        skipped.push(`${c.name} (${hit.ats}: no open job for Austria)`);
        continue;
      }
      addedAts.push([c.name, hit.ats, hit.slug, industry, tagsOf(c).join(',')]);
      console.log('ATS ', hit.ats.padEnd(15), c.name);
    } else if (c.atsOnly) {
      skipped.push(`${c.name} (no ATS)`);
    } else {
      addedPages.push({ name: c.name, city: c.city || 'Vienna', careersUrl: finalUrl, industry, tags: tagsOf(c) });
      console.log('PAGE', ''.padEnd(15), c.name);
    }
  }
}
await Promise.all(Array.from({ length: 8 }, worker));

console.log(`\nATS boards: ${addedAts.length}, careers pages: ${addedPages.length}, dropped: ${dropped.length}`);
if (dropped.length) console.log('dropped:', dropped.join('; '));
if (skipped.length) console.log(`skipped ${skipped.length}:`, skipped.join('; '));
if (!DRY) {
  writeFileSync('scripts/seed-candidates.json', `${JSON.stringify([...candidates, ...addedAts.sort((a, b) => a[0].localeCompare(b[0]))], null, 1).replace(/^ +/gm, '')}`);
  const pages = [...pagesFile.companies, ...addedPages].sort((a, b) => a.name.localeCompare(b.name));
  writeFileSync('lib/companies/careers-pages.json', JSON.stringify({ verifiedAt: new Date().toISOString().slice(0, 10), companies: pages }, null, 1) + '\n');
  console.log('Wrote scripts/seed-candidates.json and lib/companies/careers-pages.json. Next: node scripts/verify-seed.mjs');
}
