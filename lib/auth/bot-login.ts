import crypto from 'crypto';
import { open, seal } from './signed';

/**
 * Bot-based Telegram sign-in (replaces the Login Widget, no /setdomain needed).
 *
 * 1. Web creates a login request: random token (kept only by that browser tab + the t.me link),
 *    stored server-side under sha256(token) with status "pending" (5-minute window).
 * 2. User opens t.me/<bot>?start=login_<token> and taps, among four numbers, the one the web tab shows
 *    (number matching: someone who sends you a login link can't tell you which one, and a wrong tap
 *    cancels the request). The request is then bound to their Telegram user (invite rules as in the
 *    Mini App) and the bot shows a signed, single-use link /auth/telegram-link?token=…&sig=…
 * 3. Either the original tab's poll or the link (any browser) sets the session — each once.
 *
 * Storage is a tiny KV (CronJob rows in prod) so no migration is needed.
 */

export const LOGIN_TTL_MS = 5 * 60 * 1000;

export interface LoginRow {
  s: 'pending' | 'confirmed' | 'failed';
  at: number;
  /** Two-digit number shown in the web tab; the bot asks for it. */
  code?: string;
  invite?: string;
  uid?: string;
  link?: boolean;
  poll?: boolean;
}

export interface LoginStore {
  get(key: string): Promise<LoginRow | null>;
  set(key: string, row: LoginRow): Promise<void>;
  /** Atomic compare-and-set: writes only if the stored row still equals `expected`. */
  swap(key: string, expected: LoginRow, next: LoginRow): Promise<boolean>;
}

const keyOf = (token: string) => `login:${crypto.createHash('sha256').update(token).digest('hex')}`;
const fresh = (row: LoginRow, now: number) => now - row.at < LOGIN_TTL_MS;
const validToken = (t: string) => /^[A-Za-z0-9_-]{32,64}$/.test(t);

export async function createLoginRequest(store: LoginStore, invite?: string, now = Date.now()) {
  const token = crypto.randomBytes(24).toString('base64url'); // 32 chars, fits Telegram's 64-char start param
  const code = String(crypto.randomInt(10, 100));
  await store.set(keyOf(token), { s: 'pending', at: now, code, invite: invite?.trim().slice(0, 64) || undefined });
  return { token, code };
}

/** The right code plus three other two-digit numbers, shuffled: the buttons the bot shows. */
export function loginChoices(code: string): string[] {
  const set = new Set([code]);
  while (set.size < 4) set.add(String(crypto.randomInt(10, 100)));
  const out = [...set];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export async function loginInvite(store: LoginStore, token: string, now = Date.now()) {
  if (!validToken(token)) return { ok: false as const };
  const row = await store.get(keyOf(token));
  if (!row || row.s !== 'pending' || !fresh(row, now)) return { ok: false as const };
  return { ok: true as const, invite: row.invite, code: row.code };
}

/**
 * Bot side: check the tapped number and bind the pending request to a Jobber user id. A wrong number cancels the request
 * for good. Returns the signed one-time link params, `{ mismatch: true }`, or null when the request is gone.
 */
export async function confirmLogin(store: LoginStore, token: string, uid: string, pick: string, now = Date.now()): Promise<{ token: string; sig: string } | { mismatch: true } | null> {
  if (!validToken(token)) return null;
  const key = keyOf(token);
  const row = await store.get(key);
  if (!row || row.s !== 'pending' || !fresh(row, now)) return null;
  if (!row.code || pick !== row.code) {
    await store.swap(key, row, { ...row, s: 'failed' });
    return { mismatch: true };
  }
  const next: LoginRow = { ...row, s: 'confirmed', uid, at: now };
  if (!(await store.swap(key, row, next))) return null;
  const sig = seal({ p: 'tg-login', k: key, u: uid, e: now + LOGIN_TTL_MS });
  return { token, sig };
}

async function linkRow(store: LoginStore, token: string, sig: string, now: number) {
  const claim = open<{ p?: string; k?: string; u?: string; e?: number }>(sig);
  if (!claim || claim.p !== 'tg-login' || !claim.u || !claim.e || claim.e < now) return null;
  if (!validToken(token) || claim.k !== keyOf(token)) return null;
  const row = await store.get(claim.k);
  if (!row || row.s !== 'confirmed' || row.uid !== claim.u || row.link) return null;
  return { key: claim.k, row, uid: claim.u };
}

/** /auth/telegram-link GET: whether the link is still usable, and for whom. Uses nothing up. */
export async function peekLink(store: LoginStore, token: string, sig: string, now = Date.now()) {
  return (await linkRow(store, token, sig, now))?.uid ?? null;
}

/** /auth/telegram-link POST: verify signature + expiry, single use. Returns the user id. */
export async function consumeLink(store: LoginStore, token: string, sig: string, now = Date.now()) {
  const found = await linkRow(store, token, sig, now);
  if (!found || !(await store.swap(found.key, found.row, { ...found.row, link: true }))) return null;
  return found.uid;
}

/** Original tab polling. Single use as well. */
export async function pollLogin(store: LoginStore, token: string, now = Date.now()): Promise<{ state: 'pending' | 'expired' | 'done'; uid?: string }> {
  if (!validToken(token)) return { state: 'expired' };
  const key = keyOf(token);
  const row = await store.get(key);
  if (!row) return { state: 'expired' };
  if (row.s === 'pending') return fresh(row, now) ? { state: 'pending' } : { state: 'expired' };
  if (row.poll || !fresh(row, now) || !row.uid) return { state: 'expired' };
  if (!(await store.swap(key, row, { ...row, poll: true }))) return { state: 'expired' };
  return { state: 'done', uid: row.uid };
}

/** In-memory store (tests, demo mode). */
export function memoryStore(): LoginStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    async get(k) { const v = map.get(k); return v ? (JSON.parse(v) as LoginRow) : null; },
    async set(k, r) { map.set(k, JSON.stringify(r)); },
    async swap(k, e, n) { if (map.get(k) !== JSON.stringify(e)) return false; map.set(k, JSON.stringify(n)); return true; },
  };
}
