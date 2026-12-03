// Fetches the owner's sources that block Vercel (DEVjobs.at, StepStone.at, careers pages answering 403) from this machine and
// hands the jobs to Jobber: GET /api/agent/local-sources lists them, POST stores one source's jobs like a normal
// fetch (dedupe, recruiter titles, no closing). Scoring happens in the next owner-score run.
// Run through jobber-local-scrape (scripts/scheduler/jobber-local-scrape.sh), which loads JOBBER_URL and
// AGENT_API_KEY from ~/.config/jobber/cron.env. Uses the same adapters as Vercel, politely (2.5 s per host).
const base = (process.env.JOBBER_URL || '').replace(/\/$/, '');
const key = process.env.AGENT_API_KEY || '';
if (!base || key.length < 24) {
  console.error('local-scrape: set JOBBER_URL and AGENT_API_KEY in ~/.config/jobber/cron.env');
  process.exit(1);
}
// The scraper adapters only run with the owner flag; the per-day page budget lives in the DB, which this machine doesn't use.
process.env.OWNER_SCRAPERS = 'true';
process.env.SCRAPER_BUDGET = 'off';
process.env.SCRAPER_LIST_DETAILS ??= '8'; // list pages are thin: fetch the first job pages here, Vercel can't
const { fetchJobsFromSource } = await import('../../lib/sources/factory');

const auth = { authorization: `Bearer ${key}` };
const list = await fetch(`${base}/api/agent/local-sources`, { headers: auth, signal: AbortSignal.timeout(30_000) });
if (!list.ok) {
  console.error(`local-scrape: listing sources -> HTTP ${list.status}`);
  process.exit(1);
}
const { sources } = (await list.json()) as { sources: Array<{ id: string; company: string; sector: string | null; sourceType: string; sourceUrl: string; careersUrl: string | null }> };
console.log(`local-scrape: ${sources.length} source(s)`);
let failed = 0;
for (const s of sources) {
  try {
    const jobs = await fetchJobsFromSource({ company: s.company, sector: s.sector || undefined, sourceType: s.sourceType, sourceUrl: s.sourceUrl, careersUrl: s.careersUrl || undefined });
    const res = await fetch(`${base}/api/agent/local-sources`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ sourceId: s.id, jobs: jobs.slice(0, 120) }),
      signal: AbortSignal.timeout(55_000),
    });
    const out = await res.text();
    if (!res.ok) failed++;
    console.log(`${s.company}: fetched ${jobs.length} -> HTTP ${res.status} ${out.slice(0, 120)}`);
  } catch (e) {
    failed++;
    console.log(`${s.company}: ${(e as Error).message.slice(0, 160)}`);
  }
}
process.exit(failed && failed === sources.length ? 1 : 0);
