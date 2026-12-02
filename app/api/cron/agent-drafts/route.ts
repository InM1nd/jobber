import { NextRequest, NextResponse } from 'next/server';
import { runAgentDrafts } from '@/lib/agent/drafts';
import { getOwner } from '@/lib/agent/api';
import { prepareDueInterviews } from '@/lib/tracker/interview-prep';

/** 300 s: on Claude each draft may first research the company (web search) before the letter. */
export const maxDuration = 300;

/** Daily, after scoring: cover-letter drafts for the best new matches (never sent), then interview prep packs still missing. */
export async function GET(req: NextRequest) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const started = Date.now();
    const drafts = await runAgentDrafts(started + 200_000);
    const owner = await getOwner();
    const preps = owner ? await prepareDueInterviews(owner.id, started + 250_000).catch((e) => (console.warn('preps', e instanceof Error ? e.message : e), 0)) : 0;
    return NextResponse.json({ message: 'Drafts complete', ...drafts, preps });
  } catch (error) {
    console.error('Agent drafts cron error', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to draft' }, { status: 500 });
  }
}
