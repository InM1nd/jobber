import { NextResponse } from 'next/server';
import { checkAgentAuth, getOwner } from '@/lib/agent/api';
import { sourceStats } from '@/lib/agent/source-stats';

export const instant = false;

/** GET ?hours=24&type=jsearch: the owner's per-source yield (numbers only, read-only). Bearer AGENT_API_KEY. */
export async function GET(request: Request) {
  const denied = checkAgentAuth(request);
  if (denied) return denied;
  const owner = await getOwner();
  if (!owner) return NextResponse.json({ error: 'Owner user not found' }, { status: 404 });
  const sp = new URL(request.url).searchParams;
  const hours = Math.min(168, Math.max(1, Number(sp.get('hours')) || 24));
  const type = sp.get('type')?.slice(0, 40) || undefined;
  return NextResponse.json(await sourceStats(owner.id, hours, type));
}
