import { NextRequest, NextResponse } from 'next/server';
import { getOwner } from '@/lib/agent/api';
import { claudeFor, ClaudeUnavailableError } from '@/lib/ai/claude';
import { discoverCompanies } from '@/lib/companies/discover';

/** Weekly: new companies for the owner's watch list (Claude + web search; lib/companies/discover.ts). */
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const started = Date.now();
  try {
    const owner = await getOwner();
    if (!owner) return NextResponse.json({ skipped: 'OWNER_TELEGRAM_ID is not set' });
    if (!(await claudeFor(owner.id))) return NextResponse.json({ skipped: 'Claude is off for the owner' });
    const r = await discoverCompanies(owner.id, started + 270_000);
    return NextResponse.json({ message: 'Discovery complete', ...r, ms: Date.now() - started });
  } catch (error) {
    if (error instanceof ClaudeUnavailableError) return NextResponse.json({ skipped: error.message });
    console.error('discover error', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Discovery failed' }, { status: 500 });
  }
}
