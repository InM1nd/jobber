import { afterEach, describe, expect, it } from 'vitest';
import { draftsMessage, ownerOnAutopilot, pickForDrafts, waiting } from './drafts';

describe('agent drafts', () => {
  const rows = [
    { id: 'a', score: 78, title: 'Frontend Engineer', company: 'Acme' },
    { id: 'b', score: 91, title: 'Product Engineer', company: 'Storyblok' },
    { id: 'c', score: 84, title: 'Design Engineer', company: 'Linear' },
  ];
  it('drafts the best matches first, up to the daily limit', () => {
    expect(pickForDrafts(rows, 2).map((r) => r.id)).toEqual(['b', 'c']);
  });
  it('tells the user what is waiting and that nothing was sent', () => {
    const msg = draftsMessage(pickForDrafts(rows, 2), 'https://jobber.example');
    expect(msg).toContain('2 cover letters are ready for review');
    expect(msg).toContain('https://jobber.example/dashboard/matches/b');
    expect(msg).toContain('Nothing was sent');
  });
});

describe('autopilot', () => {
  afterEach(() => {
    delete process.env.OWNER_TELEGRAM_ID;
    delete process.env.AUTOPILOT;
    delete process.env.AUTOPILOT_MAX_PER_DAY;
  });
  it('shortlists undecided matches and "later" ones whose time came, never skipped or applied ones', () => {
    const at = new Date().toISOString();
    expect(waiting(undefined)).toBe(true);
    expect(waiting({ d: 'later', at, until: new Date(Date.now() - 1000).toISOString() })).toBe(true);
    expect(waiting({ d: 'later', at, until: new Date(Date.now() + 864e5).toISOString() })).toBe(false);
    expect(waiting({ d: 'skip', at })).toBe(false);
    expect(waiting({ d: 'apply', at })).toBe(false);
  });
  it('replaces the digest only for the owner while autopilot is on', () => {
    process.env.OWNER_TELEGRAM_ID = '42';
    expect(ownerOnAutopilot('42')).toBe(true);
    expect(ownerOnAutopilot('7')).toBe(false);
    expect(ownerOnAutopilot(null)).toBe(false);
    process.env.AUTOPILOT_MAX_PER_DAY = '0';
    expect(ownerOnAutopilot('42')).toBe(false);
    delete process.env.AUTOPILOT_MAX_PER_DAY;
    process.env.AUTOPILOT = 'off';
    expect(ownerOnAutopilot('42')).toBe(false);
  });
});
