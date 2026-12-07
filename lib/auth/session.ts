import { cookies } from 'next/headers';
import { open, seal } from '@/lib/auth/signed';
import { getPrisma } from '@/lib/db/prisma';
import { isDemoMode } from '@/lib/demo/mode';

const COOKIE = 'jobber_session';

// Same wall-clock time as Date.now(), but readable while Next prerenders a
// prefetch with cookies (Date.now() there aborts the prerender with an error).
const wallClock = () => Math.round(performance.timeOrigin + performance.now());
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** The signed session: user id and the user's session version when it was issued (compare with User.sessionVersion). */
export async function readSession(): Promise<{ uid: string; sv: number } | null> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token) return null;
  const payload = open<{ uid?: string; exp?: number; typ?: string; sv?: number }>(token);
  if (!payload?.uid || !payload.exp || payload.exp < wallClock()) return null;
  // Other signed tokens (e.g. the email-link token) carry uid too: only a session token is a session.
  if (payload.typ !== 'session') return null;
  return { uid: payload.uid, sv: Number(payload.sv) || 0 };
}

export async function setSessionCookie(userId: string) {
  const jar = await cookies();
  const sv = isDemoMode() ? 0 : ((await getPrisma().user.findUnique({ where: { id: userId }, select: { sessionVersion: true } }))?.sessionVersion ?? 0);
  const token = seal({ typ: 'session', uid: userId, sv, exp: Date.now() + MAX_AGE_SECONDS * 1000 });
  const secure = process.env.NODE_ENV === 'production';
  jar.set(COOKIE, token, {
    httpOnly: true,
    sameSite: secure ? 'none' : 'lax',
    secure,
    path: '/',
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie() {
  (await cookies()).delete(COOKIE);
}

/** Ends every session of this user on every device (cookies carry the old version). */
export async function revokeSessions(userId: string) {
  await getPrisma().user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
}
