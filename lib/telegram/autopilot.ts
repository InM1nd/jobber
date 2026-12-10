import { SKIP_REASONS } from '@/lib/tracker/skip';

/**
 * The owner's morning shortlist message (lib/agent/drafts.ts) and its buttons. One message holds every item,
 * so each button edits only its own item's rows: "Подался" (A:, the apply pack's callback) swaps to its Undo,
 * "Не моё" (S:) swaps to skip-reason buttons (R:), a reason swaps to its Undo (U:). Pure: tested without Telegram.
 */

export interface ShortlistItem { applicationId: string; company: string; title: string; score: number; seen: string | null }
export type Button = { text: string; callback_data?: string; url?: string; web_app?: { url: string } };

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function autopilotMessage(items: ShortlistItem[]): string {
  const head = `${items.length} ${items.length === 1 ? 'vacancy' : 'vacancies'} today, letters ready`;
  const lines = items.map((it, i) => `${i + 1}. ${cut(it.company, 40)} · ${cut(it.title, 70)} · ${it.score}${it.seen ? ` · ${it.seen}` : ''}`);
  return `${head}\n\n${lines.join('\n')}\n\nAll in the tracker as To apply. Nothing was sent: check the letter, apply on the employer's page, then tap “Подался”.`;
}

export const itemRow = (n: number, appId: string): Button[] => [
  { text: `✅ ${n}. Подался`, callback_data: `A:${appId}` },
  { text: `✖ ${n}. Не моё`, callback_data: `S:${appId}` },
];

export function autopilotKeyboard(items: ShortlistItem[], base: string): Button[][] {
  return [...items.map((it, i) => itemRow(i + 1, it.applicationId)), base ? [{ text: 'Open the tracker', web_app: { url: `${base}/dashboard/tracker` } }] : []];
}

/** Skip-reason buttons for item n: R:<app>:<reason index or x>:<n>. */
export function reasonRows(appId: string, n: number): Button[][] {
  const buttons: Button[] = [...SKIP_REASONS.map((r, i) => ({ text: r, callback_data: `R:${appId}:${i}:${n}` })), { text: 'No reason', callback_data: `R:${appId}:x:${n}` }];
  const rows: Button[][] = [];
  for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
  return rows;
}

export const reasonAt = (key: string) => (key === 'x' ? null : SKIP_REASONS[Number(key)] ?? null);

export const appliedRow = (appId: string, prevStatus: string, n: number | null): Button[] =>
  [{ text: n ? `↩ ${n}. Подался — undo` : '✓ Applied — undo', callback_data: `U:${appId}:${prevStatus}` }];

export const skippedRow = (appId: string, prevStatus: string, n: number, reason: string | null): Button[] =>
  [{ text: `↩ ${n}. Не моё${reason ? ` (${reason})` : ''} — undo`, callback_data: `U:${appId}:${prevStatus}` }];

/** Item number from a button's text ("✅ 2. Подался" → 2), null for buttons outside the shortlist. */
export function itemNumber(text: string | undefined): number | null {
  const m = text?.match(/^\S+ (\d{1,2})\./);
  return m ? Number(m[1]) : null;
}

export function pressedText(keyboard: Button[][] | undefined, data: string | undefined): string | undefined {
  return keyboard?.flat().find((b) => b.callback_data === data)?.text;
}

const refersTo = (b: Button, appId: string) => b.callback_data?.split(':')[1] === appId;

/** The keyboard with this application's rows replaced by `rows` (removed when empty); other items stay as they are. */
export function replaceRows(keyboard: Button[][], appId: string, rows: Button[][]): Button[][] {
  const first = keyboard.findIndex((r) => r.some((b) => refersTo(b, appId)));
  if (first < 0) return keyboard;
  const out = keyboard.filter((r, i) => i < first || !r.some((b) => refersTo(b, appId)));
  out.splice(first, 0, ...rows);
  return out;
}
