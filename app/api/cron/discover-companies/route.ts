import { NextRequest, NextResponse } from 'next/server';
import { cronAuthorized } from '@/lib/auth/secret-compare';
import { getOwner } from '@/lib/agent/api';
import { claudeFor, ClaudeUnavailableError } from '@/lib/ai/claude';
import { discoverCompanies, RUNS_PER_DAY } from '@/lib/companies/discover';
import { takeDailyRun, withCronLock } from '@/lib/jobs/cron-lock';

/** Up to 3 runs a day (more calls are no-ops): new companies for the owner's watch list (Claude + web search; lib/companies/discover.ts). */
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const started = Date.now();
  try {
    const owner = await getOwner();
    if (!owner) return NextResponse.json({ skipped: 'OWNER_TELEGRAM_ID is not set' });
    if (!(await claudeFor(owner.id))) return NextResponse.json({ skipped: 'Claude is off for the owner' });
    const r = await withCronLock('discover', 305_000, async () => {
      const run = await takeDailyRun('discover', RUNS_PER_DAY);
      return run ? discoverCompanies(owner.id, started + 270_000, run) : { skipped: `already ran ${RUNS_PER_DAY} times today` };
    });
    if (!r) return NextResponse.json({ skipped: 'another discovery run is running' });
    return NextResponse.json({ message: 'Discovery complete', ...r, ms: Date.now() - started });
  } catch (error) {
    if (error instanceof ClaudeUnavailableError) return NextResponse.json({ skipped: error.message });
    console.error('discover error', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Discovery failed' }, { status: 500 });
  }
}
