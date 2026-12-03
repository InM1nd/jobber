/**
 * How close a job link is to the employer: their ATS (3), karriere.at or their own site (2),
 * or a job aggregator that re-posts other boards (1). Pure; used to pick which copy of a job to show
 * and which JSearch apply link to keep.
 */
const ATS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|personio\.(de|com)|recruitee\.com|smartrecruiters\.com|teamtailor\.com|bamboohr\.com|myworkdayjobs\.com|join\.com|successfactors\.(com|eu)|softgarden\.io|rexx-systems\.com|prescreenapp\.io|dvinci-hr\.com|breezy\.hr|jobvite\.com|icims\.com|workforcenow\.adp\.com)$/i;
const AGGREGATORS = /(^|\.)(linkedin\.com|indeed\.[a-z.]+|glassdoor\.[a-z.]+|jobleads\.com|jobilize\.com|talent\.com|jobijoba\.[a-z.]+|jooble\.org|adzuna\.[a-z.]+|ziprecruiter\.com|jobicy\.com|remotive\.com|remoteok\.com|weworkremotely\.com|himalayas\.app|workingnomads\.com|jobsinaustria\.at|itjobsgermany\.de|itjobs[a-z]*\.[a-z]+|stepstone\.[a-z.]+|monster\.[a-z.]+|careerjet\.[a-z.]+|jobrapido\.com|whatjobs\.com|jobted\.[a-z.]+|bebee\.com|learn4good\.com|simplyhired\.com|neuvoo\.[a-z.]+|trovit\.[a-z.]+|jobsora\.com|jobtome\.com|arbeitnow\.com|themuse\.com|builtin\.com|wellfound\.com|otta\.com|jobgether\.com|remoterocketship\.com|remote\.co|dailyremote\.com|wearedevelopers\.com|devjobs\.at)$/i;

export function hostOf(url: string | null | undefined) {
  try {
    return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function urlRank(url: string | null | undefined): 1 | 2 | 3 {
  const host = hostOf(url);
  if (!host) return 1;
  if (ATS.test(host)) return 3;
  if (AGGREGATORS.test(host)) return 1;
  return 2;
}
