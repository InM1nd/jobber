// Replay real postings through the rules without putting them in the shared pool.
import { z } from 'zod';
import { prefilterJob, type PrefilterProfile } from '../lib/jobs/prefilter';

const pageSchema = z.object({
  sample: z.object({ size: z.number().int().positive(), refreshed_at: z.string() }),
  jobs: z.array(z.object({
    id: z.number().int(), title: z.string(), organization: z.string(),
    remote: z.boolean(), description_text: z.string().nullish(),
    locations: z.array(z.object({ label: z.string().nullish() })),
  })),
  next_cursor: z.string().nullable(),
});

const role = process.argv.slice(2).join(' ').trim();
if (!role) throw new Error('Pass a target role, e.g. npx tsx scripts/preview-prefilter.mts "Product Manager"');
const profile: PrefilterProfile = {
  targetRoles: [role], keywords: [], skills: [], languages: ['English'],
  country: 'United States', remoteOnly: false, openTo: ['country', 'remote'],
};

const url = new URL('https://api.thejobsapi.com/v1/demo/jobs?limit=100');
const seen = new Set<number>();
const rejected = new Map<string, number>();
const passed = [];
let snapshot: string | undefined;
while (true) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Sample returned HTTP ${res.status}`);
  const page = pageSchema.parse(await res.json());
  snapshot ??= page.sample.refreshed_at;
  if (page.sample.refreshed_at !== snapshot) throw new Error('The sample refreshed. Run again.');
  const before = seen.size;
  for (const job of page.jobs) {
    if (seen.has(job.id)) continue;
    seen.add(job.id);
    const result = prefilterJob(profile, {
      title: job.title, company: job.organization, remote: job.remote,
      location: [job.locations[0]?.label, 'United States'].filter(Boolean).join(', '),
      description: job.description_text ?? '',
    });
    if (result.pass) passed.push({ title: job.title, company: job.organization, tier: result.tier });
    else {
      const reason = result.reason ?? 'Other';
      rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
    }
  }
  if (seen.size === page.sample.size) break;
  if (!page.next_cursor || seen.size === before) throw new Error('Incomplete sample. Run again.');
  url.searchParams.set('cursor', page.next_cursor);
}

console.log(`${passed.length} of ${seen.size} passed the rules for ${role}`);
const literal = passed.filter(j => j.title.toLowerCase().includes(role.toLowerCase()));
console.log(`${literal.length} passing titles contain the exact phrase (a check for broad matches)`);
console.table(passed.slice(0, 10));
console.table(Object.fromEntries(rejected));
