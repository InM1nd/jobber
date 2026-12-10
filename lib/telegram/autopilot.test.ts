import { describe, expect, it } from 'vitest';
import { appliedRow, autopilotKeyboard, autopilotMessage, itemNumber, itemRow, pressedText, reasonAt, reasonRows, replaceRows, skippedRow } from './autopilot';
import { SKIP_REASONS } from '@/lib/tracker/skip';

const A = 'aaaaaaaa-1111-2222-3333-444444444444';
const B = 'bbbbbbbb-1111-2222-3333-444444444444';
const items = [
  { applicationId: A, company: 'Storyblok', title: 'Frontend Engineer', score: 86, seen: 'seen today · posted 3d ago' },
  { applicationId: B, company: 'Bitpanda', title: 'Product Engineer', score: 78, seen: null },
];

describe('autopilot morning message', () => {
  it('lists one line per item with company, role, score and age', () => {
    const m = autopilotMessage(items);
    expect(m.startsWith('2 vacancies today, letters ready')).toBe(true);
    expect(m).toContain('1. Storyblok · Frontend Engineer · 86 · seen today · posted 3d ago');
    expect(m).toContain('2. Bitpanda · Product Engineer · 78\n');
    expect(autopilotMessage([items[0]])).toMatch(/^1 vacancy today/);
    expect(autopilotMessage(Array.from({ length: 8 }, () => ({ ...items[0], title: 'x'.repeat(300), company: 'y'.repeat(200) }))).length).toBeLessThan(4000);
  });

  it('gives each item Подался (A:) and Не моё (S:), plus an open link', () => {
    const kb = autopilotKeyboard(items, 'https://app.test');
    expect(kb[0]).toEqual(itemRow(1, A));
    expect(kb[0].map((b) => b.callback_data)).toEqual([`A:${A}`, `S:${A}`]);
    expect(kb[2][0].web_app?.url).toBe('https://app.test/dashboard/tracker');
    expect(autopilotKeyboard(items, '').at(-1)).toEqual([]);
    for (const b of kb.flat()) if (b.callback_data) expect(b.callback_data.length).toBeLessThanOrEqual(64);
  });

  it('skip reasons fit Telegram callback limits and map back', () => {
    const rows = reasonRows(A, 2);
    const data = rows.flat().map((b) => b.callback_data!);
    expect(data).toHaveLength(SKIP_REASONS.length + 1);
    expect(data.every((d) => /^R:[\w-]{8,64}:(\d|x):\d{1,2}$/.test(d) && d.length <= 64)).toBe(true);
    expect(reasonAt('0')).toBe(SKIP_REASONS[0]);
    expect(reasonAt('x')).toBeNull();
    expect(reasonAt('99')).toBeNull();
  });
});

describe('editing one item in a shared keyboard', () => {
  const kb = autopilotKeyboard(items, 'https://app.test');

  it('swaps only the pressed item rows and keeps the others', () => {
    const afterApply = replaceRows(kb, A, [appliedRow(A, 'to_apply', 1)]);
    expect(afterApply[0][0]).toEqual({ text: '↩ 1. Подался — undo', callback_data: `U:${A}:to_apply` });
    expect(afterApply[1]).toEqual(kb[1]);
    expect(afterApply).toHaveLength(kb.length);

    const reasons = replaceRows(kb, B, reasonRows(B, 2));
    expect(reasons[0]).toEqual(kb[0]);
    const skipped = replaceRows(reasons, B, [skippedRow(B, 'to_apply', 2, 'Level')]);
    expect(skipped).toEqual([kb[0], [{ text: '↩ 2. Не моё (Level) — undo', callback_data: `U:${B}:to_apply` }], kb[2]]);
  });

  it('restores the buttons on undo, or drops the row outside the shortlist', () => {
    const undone = replaceRows(replaceRows(kb, A, [appliedRow(A, 'to_apply', 1)]), A, [itemRow(1, A)]);
    expect(undone).toEqual(kb);
    const pack = [[{ text: 'Open', url: 'https://x' }], [{ text: '✓ Applied — undo', callback_data: `U:${A}:to_apply` }]];
    expect(replaceRows(pack, A, [])).toEqual([pack[0]]);
    expect(replaceRows(pack, 'nope-nope', [])).toEqual(pack);
  });

  it('reads the item number from the pressed button', () => {
    expect(itemNumber(pressedText(kb, `S:${B}`))).toBe(2);
    expect(itemNumber('↩ 1. Подался — undo')).toBe(1);
    expect(itemNumber('✅ Sent')).toBeNull();
    expect(itemNumber(undefined)).toBeNull();
  });
});
