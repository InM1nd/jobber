import { createHash, timingSafeEqual } from 'crypto';

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Constant-time compare of a presented value with a secret env value. Fails closed when the secret is unset or short. */
export function secretMatches(given: string | null | undefined, secret: string | undefined, minLength = 16): boolean {
  if (!secret || secret.length < minLength || !given) return false;
  return timingSafeEqual(digest(given), digest(secret));
}

/** Same for an `Authorization: Bearer …` header. */
export function bearerMatches(header: string | null | undefined, secret: string | undefined, minLength = 16): boolean {
  return Boolean(header?.startsWith('Bearer ')) && secretMatches(header!.slice(7).trim(), secret, minLength);
}

/** Vercel cron and the local scheduler send `Authorization: Bearer $CRON_SECRET`. */
export const cronAuthorized = (req: Request) => bearerMatches(req.headers.get('authorization'), process.env.CRON_SECRET);
