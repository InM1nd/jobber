import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

type Row = Record<string, unknown> & { id: string; userId: string };
const db = vi.hoisted(() => ({ cvs: [] as Row[], profiles: [] as Row[], matches: [] as Row[], seq: 0 }));

// Just enough of Prisma for the CV/profile tools: equality, case-insensitive label, NOT {id}.
vi.mock('@/lib/db/prisma', () => {
  const hit = (r: Row, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'NOT') return !hit(r, v as Record<string, unknown>);
      if (v && typeof v === 'object' && 'equals' in v) return String(r[k]).toLowerCase() === String((v as { equals: string }).equals).toLowerCase();
      return r[k] === v;
    });
  // Prisma hands back fresh objects, not live rows.
  const copy = (r?: Row) => (r ? { ...r } : null);
  const sorted = (rows: Row[]) => [...rows].sort((a, b) => (a.createdAt as number) - (b.createdAt as number));
  const table = (rows: () => Row[]) => ({
    findFirst: async ({ where }: { where: Record<string, unknown> }) => copy(sorted(rows()).find((r) => hit(r, where))),
    findUnique: async ({ where }: { where: Record<string, unknown> }) => copy(rows().find((r) => hit(r, where))),
    findMany: async ({ where }: { where: Record<string, unknown> }) => sorted(rows()).filter((r) => hit(r, where)).map(copy),
    count: async ({ where }: { where: Record<string, unknown> }) => rows().filter((r) => hit(r, where)).length,
    create: async ({ data }: { data: Row }) => {
      const r = { ...data, id: `cv${++db.seq}`, createdAt: db.seq, updatedAt: new Date() };
      rows().push(r);
      return copy(r);
    },
    update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const r = rows().find((x) => hit(x, where));
      if (!r) throw new Error('not found');
      return copy(Object.assign(r, data, { updatedAt: new Date() }));
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hits = rows().filter((r) => hit(r, where));
      hits.forEach((r) => Object.assign(r, data));
      return { count: hits.length };
    },
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const before = rows().length;
      const keep = rows().filter((r) => !hit(r, where));
      rows().splice(0, rows().length, ...keep);
      return { count: before - keep.length };
    },
  });
  const prisma = { cv: table(() => db.cvs), profile: table(() => db.profiles), jobMatch: table(() => db.matches) };
  return { getPrisma: () => prisma };
});
vi.mock('@/lib/search/rescore', async (orig) => ({ ...(await orig<object>()), markForRescore: vi.fn(async () => 0) }));
vi.mock('@/lib/search/watch', () => ({ rebuildSources: vi.fn(async () => undefined) }));
vi.mock('@/lib/tracker/decide', () => ({
  decide: vi.fn(async (userId: string, id: string, decision: string) => (id === 'm-mine' && userId === 'user-me' ? { decision, ...(decision === 'apply' ? { applicationId: 'a1', created: true } : {}) } : null)),
}));

import { buildServer } from './mcp';
import { markForRescore } from '@/lib/search/rescore';
import { rebuildSources } from '@/lib/search/watch';
import { decide } from '@/lib/tracker/decide';

const ME = 'user-me';
const CV_TEXT = 'Frontend engineer, React and TypeScript, five years.';

async function connect() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await buildServer(ME).connect(serverSide);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientSide);
  return client;
}

async function call(name: string, args: Record<string, unknown>) {
  const client = await connect();
  try {
    const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
    const text = r.content[0]?.text ?? '';
    return { isError: Boolean(r.isError), text, json: r.isError ? null : JSON.parse(text) };
  } catch (e) {
    return { isError: true, text: String(e), json: null };
  }
}

const profile = (userId: string, extra: Record<string, unknown> = {}): Row => ({
  id: `p-${userId}`, userId, fullName: 'Alex', location: 'Vienna', country: 'Austria', targetRoles: ['Frontend Engineer'], seniority: 'mid',
  skills: ['React'], languages: ['English (Fluent)'], facts: 'EU work permit', writingRules: 'Short.', skillGaps: ['Go'],
  cvText: null, cvFileName: null, onboardedAt: new Date(), ...extra,
});

beforeEach(() => {
  process.env.AGENT_API_KEY_CLAUDE_WRITE = 'true';
  db.cvs.length = 0; db.profiles.length = 0; db.matches.length = 0; db.seq = 0;
  db.profiles.push(profile(ME), profile('user-other'));
  vi.mocked(markForRescore).mockClear();
  vi.mocked(rebuildSources).mockClear();
  vi.mocked(decide).mockClear();
});
afterEach(() => { delete process.env.AGENT_API_KEY_CLAUDE_WRITE; });

describe('MCP CV and profile write tools', () => {
  it('are listed with the existing tools', async () => {
    const { tools } = await (await connect()).listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['upsert_cv', 'delete_cv', 'update_profile', 'get_profile', 'upsert_application', 'decide_match']));
    expect(tools.find((t) => t.name === 'update_profile')?.inputSchema.additionalProperties).toBe(false);
  });

  it('creates a CV, mirrors the first one into profile.cvText and queues a re-score', async () => {
    const r = await call('upsert_cv', { label: ' Frontend ', text: `  ${CV_TEXT}  ` });
    expect(r.isError).toBe(false);
    expect(r.json.created).toBe(true);
    expect(r.json.cv).toMatchObject({ label: 'Frontend', characters: CV_TEXT.length });
    expect(typeof r.json.cv.updatedAt).toBe('string');
    expect(db.cvs[0]).toMatchObject({ userId: ME, text: CV_TEXT });
    expect(db.profiles[0].cvText).toBe(CV_TEXT);
    expect(markForRescore).toHaveBeenCalledWith(ME);
  });

  it('updates a CV by id and drops the stale parse', async () => {
    const id = (await call('upsert_cv', { label: 'Frontend', text: CV_TEXT })).json.cv.id;
    db.cvs[0].parsed = { headline: 'old' };
    const r = await call('upsert_cv', { id, label: 'Frontend v2', text: 'New CV text, React, Next.js.' });
    expect(r.json).toMatchObject({ created: false, cv: { id, label: 'Frontend v2' } });
    expect(db.cvs).toHaveLength(1);
    expect(db.cvs[0].parsed).not.toEqual({ headline: 'old' });
    expect(db.profiles[0].cvText).toBe('New CV text, React, Next.js.');
  });

  it('rejects a label another CV of the user already has, ignoring case', async () => {
    await call('upsert_cv', { label: 'Frontend', text: CV_TEXT });
    const second = (await call('upsert_cv', { label: 'Design', text: CV_TEXT })).json.cv.id;
    expect((await call('upsert_cv', { label: 'FRONTEND', text: CV_TEXT })).text).toMatch(/already exists/);
    expect((await call('upsert_cv', { id: second, label: 'frontend', text: CV_TEXT })).text).toMatch(/already exists/);
    // Renaming a CV to its own label in another case is fine.
    expect((await call('upsert_cv', { id: second, label: 'DESIGN', text: CV_TEXT })).isError).toBe(false);
    expect(db.cvs).toHaveLength(2);
  });

  it('deletes a CV, clears matches pointing at it, and refuses the last one', async () => {
    const a = (await call('upsert_cv', { label: 'A', text: 'CV A text' })).json.cv.id;
    const b = (await call('upsert_cv', { label: 'B', text: 'CV B text' })).json.cv.id;
    db.matches.push({ id: 'm1', userId: ME, cvId: a });
    expect((await call('delete_cv', { id: a })).json).toEqual({ deleted: true, id: a });
    expect(db.matches[0].cvId).toBeNull();
    expect(db.profiles[0].cvText).toBe('CV B text');
    const last = await call('delete_cv', { id: b });
    expect(last.isError).toBe(true);
    expect(last.text).toMatch(/only CV/);
    expect(db.cvs.map((c) => c.id)).toEqual([b]);
  });

  it("can't read, change or delete another user's CV by id", async () => {
    db.cvs.push({ id: 'theirs', userId: 'user-other', label: 'Theirs', text: 'secret', createdAt: 0, updatedAt: new Date() });
    db.cvs.push({ id: 'theirs2', userId: 'user-other', label: 'Theirs 2', text: 'secret', createdAt: 0, updatedAt: new Date() });
    expect((await call('upsert_cv', { id: 'theirs', label: 'Mine', text: 'overwrite' })).text).toBe('CV not found');
    expect((await call('delete_cv', { id: 'theirs' })).text).toBe('CV not found');
    // Their label doesn't block mine.
    expect((await call('upsert_cv', { label: 'Theirs', text: CV_TEXT })).isError).toBe(false);
    expect(db.cvs.filter((c) => c.userId === 'user-other').map((c) => c.text)).toEqual(['secret', 'secret']);
  });

  it('patches only the passed profile fields and returns the profile without CV texts', async () => {
    await call('upsert_cv', { label: 'Frontend', text: CV_TEXT });
    const r = await call('update_profile', { skills: ['React', 'Next.js'], factsAboutMe: ['Available from January', 'EU work permit'], name: '' });
    expect(r.isError).toBe(false);
    expect(db.profiles[0]).toMatchObject({ skills: ['React', 'Next.js'], facts: 'Available from January\nEU work permit', fullName: null, location: 'Vienna', targetRoles: ['Frontend Engineer'], skillGaps: ['Go'] });
    expect(r.json).toMatchObject({ skills: ['React', 'Next.js'], factsAboutMe: ['Available from January', 'EU work permit'], location: 'Vienna' });
    expect(r.json.cvs).toEqual([{ id: expect.any(String), label: 'Frontend', characters: CV_TEXT.length }]);
    expect(db.profiles[1].skills).toEqual(['React']);
    expect(markForRescore).toHaveBeenCalledTimes(2); // CV create + skills change
    expect(rebuildSources).not.toHaveBeenCalled();
  });

  it('rebuilds sources when the place changes and skips the re-score for letter-only fields', async () => {
    await call('update_profile', { writingRules: 'No buzzwords.', doNotClaim: [] });
    expect(markForRescore).not.toHaveBeenCalled();
    await call('update_profile', { location: 'Graz' });
    expect(rebuildSources).toHaveBeenCalledWith(ME);
  });

  it('rejects unknown keys, bad values and an empty patch without writing', async () => {
    const before = JSON.stringify(db.profiles[0]);
    expect((await call('update_profile', { skills: ['React'], salary: 90000 })).text).toMatch(/salary/);
    for (const args of [{ skills: ['React'], salary: 90000 }, { seniority: 'wizard' }, { skills: 'React' }, { factsAboutMe: ['two\nlines'] }, {}]) {
      expect((await call('update_profile', args)).isError).toBe(true);
    }
    expect((await call('upsert_cv', { label: 'X', text: '   ' })).isError).toBe(true);
    expect((await call('upsert_cv', { label: 'X', text: 'x'.repeat(20_001) })).isError).toBe(true);
    expect(JSON.stringify(db.profiles[0])).toBe(before);
    expect(db.cvs).toHaveLength(0);
  });

  it('refuses every write tool without write access', async () => {
    delete process.env.AGENT_API_KEY_CLAUDE_WRITE;
    db.cvs.push({ id: 'c1', userId: ME, label: 'A', text: 'a', createdAt: 1, updatedAt: new Date() }, { id: 'c2', userId: ME, label: 'B', text: 'b', createdAt: 2, updatedAt: new Date() });
    for (const [name, args] of [['upsert_cv', { label: 'New', text: CV_TEXT }], ['delete_cv', { id: 'c1' }], ['update_profile', { skills: [] }], ['decide_match', { id: 'm-mine', decision: 'apply' }]] as const) {
      const r = await call(name, args);
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/read-only/);
    }
    expect(db.cvs).toHaveLength(2);
    expect(db.profiles[0].skills).toEqual(['React']);
    expect(decide).not.toHaveBeenCalled();
  });

  it('get_profile output keeps its shape', async () => {
    await call('upsert_cv', { label: 'Frontend', text: CV_TEXT });
    const r = await call('get_profile', {});
    expect(Object.keys(r.json)).toEqual(['name', 'location', 'country', 'targetRoles', 'seniority', 'skills', 'languages', 'factsAboutMe', 'writingRules', 'doNotClaim', 'cvs']);
    expect(r.json.cvs).toEqual([{ id: expect.any(String), label: 'Frontend', text: CV_TEXT }]);
  });
});

describe('MCP decide_match', () => {
  it('decides for the owner through decide()', async () => {
    const r = await call('decide_match', { id: 'm-mine', decision: 'apply' });
    expect(r.json).toMatchObject({ decision: 'apply', applicationId: 'a1', created: true });
    expect(decide).toHaveBeenCalledWith(ME, 'm-mine', 'apply', undefined);
  });

  it('passes a known skip reason, ignoring case, and drops reasons on other decisions', async () => {
    await call('decide_match', { id: 'm-mine', decision: 'skip', reason: 'level' });
    expect(decide).toHaveBeenLastCalledWith(ME, 'm-mine', 'skip', 'Level');
    await call('decide_match', { id: 'm-mine', decision: 'later', reason: 'Stack' });
    expect(decide).toHaveBeenLastCalledWith(ME, 'm-mine', 'later', undefined);
  });

  it('rejects unknown reasons and decisions, and answers Not found for a match that is not the owner\'s', async () => {
    expect((await call('decide_match', { id: 'm-mine', decision: 'skip', reason: 'too senior' })).text).toMatch(/Unknown reason/);
    expect((await call('decide_match', { id: 'm-mine', decision: 'archive' })).isError).toBe(true);
    expect(decide).not.toHaveBeenCalled();
    expect((await call('decide_match', { id: 'm-other', decision: 'skip' })).text).toBe('Not found');
  });
});
