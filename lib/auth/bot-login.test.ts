import { beforeAll, describe, expect, it } from 'vitest';
import { confirmLogin, consumeLink, createLoginRequest, LOGIN_TTL_MS, loginChoices, loginInvite, memoryStore, pollLogin } from './bot-login';
import { seal } from './signed';

beforeAll(() => { process.env.ENCRYPTION_KEY = 'a'.repeat(64); });

describe('bot login', () => {
  it('confirms once and the link is single-use', async () => {
    const s = memoryStore();
    const { token: t, code: tCode } = await createLoginRequest(s, 'jobber-abc');
    expect(await loginInvite(s, t)).toEqual({ ok: true, invite: 'jobber-abc', code: tCode });
    const c = (await confirmLogin(s, t, 'u1', tCode)) as { token: string; sig: string };
    expect(c.sig).toBeTruthy();
    expect(await confirmLogin(s, t, 'u2', tCode)).toBeNull();
    expect(await consumeLink(s, t, c!.sig)).toBe('u1');
    expect(await consumeLink(s, t, c!.sig)).toBeNull();
  });
  it('poll is pending, then done once', async () => {
    const s = memoryStore();
    const { token: t, code: tCode } = await createLoginRequest(s);
    expect((await pollLogin(s, t)).state).toBe('pending');
    await confirmLogin(s, t, 'u1', tCode);
    expect(await pollLogin(s, t)).toEqual({ state: 'done', uid: 'u1' });
    expect((await pollLogin(s, t)).state).toBe('expired');
  });
  it('expires after 5 minutes', async () => {
    const s = memoryStore();
    const now = Date.now();
    const { token: t, code: tCode } = await createLoginRequest(s, undefined, now);
    expect(await confirmLogin(s, t, 'u1', tCode, now + LOGIN_TTL_MS + 1)).toBeNull();
    expect((await pollLogin(s, t, now + LOGIN_TTL_MS + 1)).state).toBe('expired');
    const { token: t2, code: t2Code } = await createLoginRequest(s, undefined, now);
    const c = (await confirmLogin(s, t2, 'u1', t2Code, now)) as { sig: string };
    expect(await consumeLink(s, t2, c!.sig, now + LOGIN_TTL_MS + 1)).toBeNull();
  });
  it('rejects forged or mismatched signatures', async () => {
    const s = memoryStore();
    const { token: t, code: tCode } = await createLoginRequest(s);
    const c = (await confirmLogin(s, t, 'u1', tCode)) as { sig: string };
    const { token: other, code: otherCode } = await createLoginRequest(s);
    expect(await consumeLink(s, other, c!.sig)).toBeNull();
    expect(await consumeLink(s, t, c!.sig.slice(0, -2) + 'xx')).toBeNull();
    const [body] = c!.sig.split('.');
    const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), u: 'admin' })).toString('base64url');
    expect(await consumeLink(s, t, `${tampered}.${c!.sig.split('.')[1]}`)).toBeNull();
    expect(await consumeLink(s, t, seal({ p: 'other', u: 'u1', e: Date.now() + 1e5 }))).toBeNull();
    expect(await pollLogin(s, 'short')).toEqual({ state: 'expired' });
  });
  it('a wrong number cancels the request for good (someone else sent the link)', async () => {
    const s = memoryStore();
    const { token, code } = await createLoginRequest(s);
    const wrong = code === '10' ? '11' : '10';
    expect(await confirmLogin(s, token, 'victim', wrong)).toEqual({ mismatch: true });
    expect(await confirmLogin(s, token, 'victim', code)).toBeNull();
    expect((await loginInvite(s, token)).ok).toBe(false);
    expect((await pollLogin(s, token)).state).toBe('expired');
  });
  it('offers four distinct two-digit choices including the code', () => {
    for (let i = 0; i < 50; i++) {
      const c = loginChoices('42');
      expect(new Set(c).size).toBe(4);
      expect(c).toContain('42');
      expect(c.every((x) => /^\d{2}$/.test(x))).toBe(true);
    }
  });
});
