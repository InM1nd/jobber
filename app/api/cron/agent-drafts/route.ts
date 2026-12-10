import { NextRequest, NextResponse } from 'next/server';
import { cronAuthorized } from '@/lib/auth/secret-compare';
import { runAgentDrafts } from '@/lib/agent/drafts';
import { getOwner } from '@/lib/agent/api';
import { prepareDueInterviews } from '@/lib/tracker/interview-prep';
import { takeDailyRun, withCronLock } from '@/lib/jobs/cron-lock';
import { checkLiveness } from '@/lib/jobs/liveness-run';

/** 300 s: on Claude each draft may first research the company (web search) before the letter. */
export const maxDuration = 300;

/**
 * Daily, after scoring: closes dead postings first (about 45 s, lib/jobs/liveness-run.ts) so no letter goes to one,
 * then cover-letter drafts for the best new matches (never sent), then interview prep packs still missing.
 */
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const started = Date.now();
    const liveness = (await takeDailyRun('liveness', 1))
      ? await withCronLock('liveness', 60_000, () => checkLiveness(started + 45_000)).catch((e) => (console.warn('liveness', e instanceof Error ? e.message : e), null))
      : 'already checked today';
    // Letters once per UTC day however often this is called (Vercel + local scheduler); prep packs any time.
    const drafts = (await takeDailyRun('agent-drafts', 1)) ? await runAgentDrafts(started + 200_000) : { users: 0, drafted: 0, skipped: 'already drafted today' };
    const owner = await getOwner();
    const preps = owner ? await prepareDueInterviews(owner.id, started + 250_000).catch((e) => (console.warn('preps', e instanceof Error ? e.message : e), 0)) : 0;
    return NextResponse.json({ message: 'Drafts complete', ...drafts, preps, liveness });
  } catch (error) {
    console.error('Agent drafts cron error', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to draft' }, { status: 500 });
  }
}
