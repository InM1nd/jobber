import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/data/service';
import { isDemoMode } from '@/lib/demo/mode';
import { aiErrorResponse } from '@/lib/ai/errors';
import { ClaudeUnavailableError } from '@/lib/ai/claude';
import { researchMatch } from '@/lib/apply/brief';

export const instant = false;
export const maxDuration = 120;

/** "Research" on a match: a company brief from a few web searches (owner on Claude), stored on the match. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  if (isDemoMode()) return NextResponse.json({ error: 'Not available in demo mode' }, { status: 400 });
  const { id } = await context.params;
  try {
    const brief = await researchMatch(user.id, id);
    if (!brief) return NextResponse.json({ error: 'No usable research came back. Try again.' }, { status: 502 });
    return NextResponse.json({ brief });
  } catch (e) {
    if (e instanceof ClaudeUnavailableError) return NextResponse.json({ error: 'Research needs Claude with web search, which is off right now.', code: 'unavailable' }, { status: 503 });
    return aiErrorResponse(e);
  }
}
