import { beforeEach, describe, expect, it, vi } from 'vitest';

type User = { id: string; email: string; supabaseId: string | null; telegramId: string | null; telegramUsername: string | null; invitedBy?: string | null };
type Invite = { code: string; usedBy: string | null; usedAt?: Date | null; expiresAt: Date | null };
const db = vi.hoisted(() => ({ users: [] as User[], invites: [] as Invite[], seq: 0 }));

vi.mock('@/lib/db/prisma', () => {
  const lower = (s?: string | null) => (s || '').toLowerCase();
  const user = {
    findUnique: async ({ where }: { where: { supabaseId?: string; telegramId?: string } }) =>
      db.users.find((u) => (where.supabaseId !== undefined && u.supabaseId === where.supabaseId) || (where.telegramId !== undefined && u.telegramId === where.telegramId)) ?? null,
    findFirst: async ({ where }: { where: { email: { equals: string } } }) => db.users.find((u) => lower(u.email) === lower(where.email.equals)) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: Partial<User> }) => Object.assign(db.users.find((u) => u.id === where.id)!, data),
    create: async ({ data }: { data: Partial<User> }) => {
      const u = { supabaseId: null, telegramId: null, telegramUsername: null, ...data, id: `u${++db.seq}` } as User;
      db.users.push(u);
      return u;
    },
  };
  const inviteCode = {
    updateMany: async ({ where, data }: { where: { code: string }; data: Partial<Invite> }) => {
      const hits = db.invites.filter((i) => i.code === where.code && !i.usedBy && (!i.expiresAt || i.expiresAt > new Date()));
      hits.forEach((i) => Object.assign(i, data));
      return { count: hits.length };
    },
  };
  const prisma = {
    user,
    inviteCode,
    // Rolls back the users created inside when the callback throws.
    $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => {
      const before = db.users.length;
      try {
        return await fn({ user, inviteCode });
      } catch (e) {
        db.users.length = before;
        throw e;
      }
    },
  };
  return { getPrisma: () => prisma };
});

import { signInWithTelegram, userForEmailLogin } from './service';

const confirmed = { email_confirmed_at: '2026-12-01T00:00:00Z' };

beforeEach(() => {
  db.users.length = 0;
  db.invites.length = 0;
  db.seq = 0;
  delete process.env.OWNER_TELEGRAM_ID;
  process.env.DEMO_MODE = 'false';
  db.invites.push({ code: 'jobber-good', usedBy: null, expiresAt: null }, { code: 'jobber-old', usedBy: null, expiresAt: new Date(Date.now() - 1000) });
});

describe('userForEmailLogin', () => {
  it('refuses a new account without a valid invite', async () => {
    expect(await userForEmailLogin({ id: 's1', email: 'a@x.com', ...confirmed })).toEqual({ error: 'invite' });
    expect(await userForEmailLogin({ id: 's1', email: 'a@x.com', ...confirmed }, 'jobber-nope')).toEqual({ error: 'invite' });
    expect(await userForEmailLogin({ id: 's1', email: 'a@x.com', ...confirmed }, 'jobber-old')).toEqual({ error: 'invite' });
    expect(db.users).toHaveLength(0);
  });

  it('creates the account with an invite and uses the invite up', async () => {
    const r = await userForEmailLogin({ id: 's1', email: 'A@x.com', ...confirmed }, 'jobber-good');
    expect('user' in r && r.user.email).toBe('a@x.com');
    expect(db.invites[0].usedBy).toBe(db.users[0].id);
    // The same code can't open a second account.
    expect(await userForEmailLogin({ id: 's2', email: 'b@x.com', ...confirmed }, 'jobber-good')).toEqual({ error: 'invite' });
    expect(db.users).toHaveLength(1);
  });

  it('signs an existing user back in by Supabase id without an invite', async () => {
    db.users.push({ id: 'u-old', email: 'a@x.com', supabaseId: 's1', telegramId: null, telegramUsername: null });
    expect(await userForEmailLogin({ id: 's1', email: 'a@x.com', email_confirmed_at: null })).toEqual({ user: db.users[0] });
  });

  it('never matches a Telegram placeholder email or an unconfirmed email', async () => {
    db.users.push({ id: 'u-owner', email: 'tg123@users.jobber.local', supabaseId: null, telegramId: '123', telegramUsername: null });
    expect(await userForEmailLogin({ id: 'evil', email: 'tg123@users.jobber.local', ...confirmed }, 'jobber-good')).toEqual({ error: 'unconfirmed' });
    db.users.push({ id: 'u-real', email: 'real@x.com', supabaseId: null, telegramId: null, telegramUsername: null });
    expect(await userForEmailLogin({ id: 'evil', email: 'real@x.com', email_confirmed_at: null })).toEqual({ error: 'unconfirmed' });
    expect(db.users.every((u) => u.supabaseId === null)).toBe(true);
  });

  it("won't move an email that already belongs to another Supabase identity", async () => {
    db.users.push({ id: 'u1', email: 'a@x.com', supabaseId: 's-original', telegramId: null, telegramUsername: null });
    expect(await userForEmailLogin({ id: 's-new', email: 'a@x.com', ...confirmed })).toEqual({ error: 'unconfirmed' });
    expect(db.users[0].supabaseId).toBe('s-original');
  });

  it('links a confirmed email to its existing account', async () => {
    db.users.push({ id: 'u1', email: 'a@x.com', supabaseId: null, telegramId: null, telegramUsername: null });
    const r = await userForEmailLogin({ id: 's1', email: 'a@x.com', ...confirmed });
    expect('user' in r && r.user.id).toBe('u1');
    expect(db.users[0].supabaseId).toBe('s1');
  });
});

describe('signInWithTelegram', () => {
  it('needs an invite for a new user, and one invite opens one account', async () => {
    expect(await signInWithTelegram({ telegramId: '9' })).toEqual({ error: 'invite' });
    expect('user' in (await signInWithTelegram({ telegramId: '9', startParam: 'jobber-good' }))).toBe(true);
    expect(await signInWithTelegram({ telegramId: '10', startParam: 'jobber-good' })).toEqual({ error: 'invite' });
  });
});
