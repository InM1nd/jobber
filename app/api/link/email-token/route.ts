import { NextResponse } from 'next/server';
import { seal } from '@/lib/auth/signed';
import { requireUser } from '@/lib/data/service';

export const instant = false;

/** {email} → signed one-hour claim that lets the magic-link callback attach the email to this account. */
export async function POST(request: Request) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const { email } = (await request.json().catch(() => ({}))) as { email?: unknown };
  const target = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target) || target.length > 200) return NextResponse.json({ error: 'Enter a valid email' }, { status: 400 });
  try {
    // Bound to the email: the callback attaches only this address, so the token can't be paired with a victim's address.
    return NextResponse.json({ token: seal({ uid: user.id, email: target, purpose: 'link-email', exp: Date.now() + 60 * 60 * 1000 }) });
  } catch {
    return NextResponse.json({ error: 'Email linking is not configured' }, { status: 500 });
  }
}
