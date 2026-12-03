import { NextResponse } from 'next/server';
import { checkAgentAuth, getOwner } from '@/lib/agent/api';
import { needsLocalFetch, parseLocalBatch } from '@/lib/agent/local-sources';
import { getPrisma } from '@/lib/db/prisma';
import { ingestSource } from '@/lib/jobs/ingest';

export const instant = false;
export const maxDuration = 60;

/** The owner's sources that Vercel can't fetch (blocked IPs): what the local runner should fetch. */
async function ownerLocalSources() {
  const owner = await getOwner();
  if (!owner) return null;
  const profile = await getPrisma().profile.findUnique({ where: { userId: owner.id }, select: { sourceIds: true } });
  const rows = await getPrisma().jobSource.findMany({
    where: { id: { in: profile?.sourceIds ?? [] }, isActive: true, OR: [{ sourceType: 'careers' }, { sourceType: { startsWith: 'scrape:' } }] },
    select: { id: true, company: true, sector: true, sourceType: true, sourceUrl: true, careersUrl: true, lastError: true, lastSuccessAt: true },
  });
  return rows.filter((r) => needsLocalFetch(r));
}

/** GET: sources to fetch locally ({sources: [{id, company, sourceType, sourceUrl, …}]}). Bearer AGENT_API_KEY. */
export async function GET(request: Request) {
  const denied = checkAgentAuth(request);
  if (denied) return denied;
  const sources = await ownerLocalSources();
  if (!sources) return NextResponse.json({ error: 'Owner user not found' }, { status: 404 });
  return NextResponse.json({ sources: sources.map(({ lastError: _e, ...s }) => s) });
}

/** POST {sourceId, jobs: RawJob[] (≤120)}: stores what the runner fetched for one of those sources, like a normal fetch. */
export async function POST(request: Request) {
  const denied = checkAgentAuth(request);
  if (denied) return denied;
  const body = parseLocalBatch(await request.json().catch(() => null));
  if ('error' in body) return NextResponse.json({ error: body.error }, { status: 400 });
  const sources = await ownerLocalSources();
  if (!sources) return NextResponse.json({ error: 'Owner user not found' }, { status: 404 });
  if (!sources.some((s) => s.id === body.sourceId)) return NextResponse.json({ error: 'Not a source to fetch locally' }, { status: 404 });
  const source = await getPrisma().jobSource.findUniqueOrThrow({ where: { id: body.sourceId } });
  const seen = await ingestSource(source, 120, body.jobs);
  return NextResponse.json({ sourceId: source.id, seen });
}
