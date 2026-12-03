/**
 * How close a job link is to the employer: their ATS (3), karriere.at or their own site (2), a job aggregator that
 * re-posts other boards (1), or a mirror site that copies ads wholesale for search traffic (0: jobs.lilylifestyle.co.uk,
 * jobs.womenforhire.com, Jooble…, the apply links Google for Jobs often lists first for Austrian roles). Pure; used to
 * pick which copy of a job to show and which JSearch apply link to keep.
 */
const ATS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|personio\.(de|com)|recruitee\.com|smartrecruiters\.com|teamtailor\.com|bamboohr\.com|myworkdayjobs\.com|join\.com|successfactors\.(com|eu)|softgarden\.io|rexx-systems\.com|prescreenapp\.io|dvinci-hr\.com|breezy\.hr|jobvite\.com|icims\.com|workforcenow\.adp\.com)$/i;
const AGGREGATORS = /(^|\.)(linkedin\.com|indeed\.[a-z.]+|glassdoor\.[a-z.]+|jobleads\.com|talent\.com|adzuna\.[a-z.]+|ziprecruiter\.com|jobicy\.com|remotive\.com|remoteok\.com|weworkremotely\.com|himalayas\.app|workingnomads\.com|jobsinaustria\.at|itjobsgermany\.de|itjobs[a-z]*\.[a-z]+|stepstone\.[a-z.]+|monster\.[a-z.]+|simplyhired\.com|arbeitnow\.com|themuse\.com|builtin\.com|wellfound\.com|otta\.com|jobgether\.com|remoterocketship\.com|remote\.co|dailyremote\.com|wearedevelopers\.com|devjobs\.at|4dayweek\.io|europa\.eu)$/i;
/** Mirror sites: no employer behind them, just copies of other boards' ads. Matched on the host and its parents. */
const MIRRORS = /(^|\.)(lilylifestyle\.co\.uk|womenforhire\.com|jooble\.org|jobrapido\.com|whatjobs\.com|jobtome\.com|jobsora\.com|bebee\.com|learn4good\.com|jobilize\.com|neuvoo\.[a-z.]+|trovit\.[a-z.]+|jobted\.[a-z.]+|jobijoba\.[a-z.]+|careerjet\.[a-z.]+)$/i;

export function hostOf(url: string | null | undefined) {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function urlRank(url: string | null | undefined): 0 | 1 | 2 | 3 {
  const host = hostOf(url);
  if (!host) return 1;
  if (ATS.test(host)) return 3;
  if (MIRRORS.test(host)) return 0;
  if (AGGREGATORS.test(host)) return 1;
  return 2;
}
