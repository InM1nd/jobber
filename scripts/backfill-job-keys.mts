// One-off: fill Job.urlKey where it is null (rows from before 2026-10-28) and rewrite Job.dedupeKey in the
// current makeDedupeKey format, so ingest dedupe and match collapsing see old rows too.
// Dry run by default (prints counts and a sample); --apply writes. Reads DATABASE_URL.
// Usage: DATABASE_URL=... npx tsx scripts/backfill-job-keys.mts [--apply] [--batch 500]
// Never deletes anything; jobs stay active or inactive as they are.
import { PrismaClient } from '@prisma/client';
import { jobUrlKey, makeDedupeKey } from '../lib/jobs/dedupe';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const BATCH = Number(args[args.indexOf('--batch') + 1]) || 500;
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}
const prisma = new PrismaClient();
let cursor: string | undefined;
let scanned = 0, urlFilled = 0, dedupeChanged = 0;
const sample: string[] = [];
for (;;) {
  const jobs = await prisma.job.findMany({
    take: BATCH,
    ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    orderBy: { id: 'asc' },
    select: { id: true, url: true, title: true, company: true, location: true, urlKey: true, dedupeKey: true, source: { select: { company: true, sourceType: true } } },
  });
  if (!jobs.length) break;
  cursor = jobs[jobs.length - 1].id;
  scanned += jobs.length;
  const updates = [];
  for (const j of jobs) {
    const urlKey = j.urlKey ?? jobUrlKey(j.url, j.source.sourceType);
    const dedupeKey = makeDedupeKey(j.company || j.source.company, j.title, j.location);
    if (urlKey === j.urlKey && dedupeKey === j.dedupeKey) continue;
    if (urlKey !== j.urlKey) urlFilled++;
    if (dedupeKey !== j.dedupeKey) dedupeChanged++;
    if (sample.length < 15) sample.push(`${j.dedupeKey} → ${dedupeKey}${urlKey !== j.urlKey ? `  (urlKey ${urlKey})` : ''}`);
    updates.push(prisma.job.update({ where: { id: j.id }, data: { urlKey, dedupeKey } }));
  }
  if (APPLY && updates.length) await prisma.$transaction(updates);
  console.log(`scanned ${scanned}, urlKey filled ${urlFilled}, dedupeKey changed ${dedupeChanged}${APPLY ? '' : ' (dry run)'}`);
}
console.log(sample.join('\n'));
await prisma.$disconnect();
