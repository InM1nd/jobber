import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/data/service';
import { clearSessionCookie, revokeSessions } from '@/lib/auth/session';
import { isDemoMode } from '@/lib/demo/mode';

export const instant = false;

/** {everywhere?: boolean}: signs this browser out; with everywhere, every device (Telegram re-signs in on next open). */
export async function POST(request: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const { everywhere } = (await request.json().catch(() => ({}))) as { everywhere?: boolean };
  if (everywhere && !isDemoMode()) await revokeSessions(user.id);
  if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
    const { createClient } = await import('@/lib/db/supabase-server');
    const supabase = await createClient();
    await supabase.auth.signOut({ scope: everywhere ? 'global' : 'local' }).catch(() => undefined);
  }
  await clearSessionCookie();
  return NextResponse.json({ ok: true });
}
