// Re-checks a user's shown matches with today's code rules, without AI (lib/search/reevaluate.ts): pre-filter,
// facts verdict, and the total from stored sub-scores (location tier, years cap). Dry run by default; --apply writes
// and marks the owner's run done for this RULES_VERSION, so owner-score won't repeat it.
// Usage: DATABASE_URL=... OWNER_TELEGRAM_ID=... npx tsx scripts/reevaluate-matches.mts [--apply] [--telegram <id>]
// Never deletes anything: a match the rules now reject moves to Skipped with the reason.
import { getPrisma } from '../lib/db/prisma';
import { RULES_VERSION, reevaluateMatches } from '../lib/search/reevaluate';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const flag = args.indexOf('--telegram');
const telegramId = (flag >= 0 ? args[flag + 1] : process.env.OWNER_TELEGRAM_ID)?.trim();
if (!process.env.DATABASE_URL || !telegramId) {
  console.error('DATABASE_URL and OWNER_TELEGRAM_ID (or --telegram <id>) are required');
  process.exit(1);
}
const prisma = getPrisma();
const user = await prisma.user.findUnique({ where: { telegramId }, select: { id: true } });
if (!user) {
  console.error(`no user with Telegram id ${telegramId}`);
  process.exit(1);
}
const owner = telegramId === process.env.OWNER_TELEGRAM_ID?.trim();
const r = await reevaluateMatches(user.id, { apply: APPLY, owner, deadline: Date.now() + 10 * 60_000 });
console.log(r.sample.join('\n'));
console.log(`\nscanned ${r.scanned}, now filtered ${r.filtered}, re-totalled ${r.rescored}${APPLY ? '' : ' (dry run; --apply writes)'}`);
if (APPLY && owner && !r.cursor) {
  const lastStatus = `${RULES_VERSION}:done`;
  await prisma.cronJob.upsert({ where: { name: 'owner-reeval' }, create: { name: 'owner-reeval', lastStatus, lastRunAt: new Date() }, update: { lastStatus, lastRunAt: new Date() } });
}
await prisma.$disconnect();
