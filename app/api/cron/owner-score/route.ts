import { NextRequest, NextResponse } from 'next/server';
import { cronAuthorized } from '@/lib/auth/secret-compare';
import { getOwner } from '@/lib/agent/api';
import { claudeFor } from '@/lib/ai/claude';
import { scoreUserBatch } from '@/lib/search/score';
import { linkApplications } from '@/lib/tracker/link';
import { withCronLock } from '@/lib/jobs/cron-lock';
import { reevaluateOwnerOnce } from '@/lib/search/reevaluate';

/**
 * The owner's scoring pass on Claude, right after each fetch slot (vercel.json). Up to ~300 queued jobs,
 * best pre-scores first, 12 per request, 4 requests at a time, inside a 280 s deadline. Without
 * ANTHROPIC_API_KEY (or while Claude is paused after a billing error) it does nothing, and match-jobs scores
 * the owner on Gemini as before. Spend is capped by the limit set in the Anthropic Console.
 */
export const maxDuration = 300;

const DEADLINE_MS = 280_000;
const MAX_JOBS = Number(process.env.OWNER_SCORE_MAX_JOBS || 300);

export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const started = Date.now();
  try {
    const owner = await getOwner();
    if (!owner) return NextResponse.json({ skipped: 'OWNER_TELEGRAM_ID is not set' });
    if (!(await claudeFor(owner.id))) return NextResponse.json({ skipped: 'Claude is off for the owner (no ANTHROPIC_API_KEY, or paused)' });
    // One pass at a time (safe to call often: an empty queue costs nothing). Linking tracker rows to jobs happens
    // here, so MCP list_matches can stay read-only.
    const r = await withCronLock('owner-score', 305_000, async () => {
      await linkApplications(owner.id).catch(() => []);
      // Matches scored under older code rules get today's pre-filter, facts verdict and total (no AI), once per RULES_VERSION.
      const reevaluated = await reevaluateOwnerOnce(owner.id, 40_000).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
      return { ...(await scoreUserBatch(owner.id, { maxCalls: Math.ceil(MAX_JOBS / 12), maxJobs: MAX_JOBS, concurrency: 4, deadline: started + DEADLINE_MS })), reevaluated };
    });
    if (!r) return NextResponse.json({ skipped: 'another owner pass is running' });
    return NextResponse.json({ message: 'Owner scoring complete', ...r, ms: Date.now() - started });
  } catch (error) {
    console.error('owner-score error', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Owner scoring failed' }, { status: 500 });
  }
}
