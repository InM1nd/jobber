export interface SalaryRange {
  min?: number;
  max?: number;
  currency?: string;
}

function amount(raw: string, thousands: boolean): number {
  const n = Number.parseInt(raw.replace(/[.,\s]/g, ''), 10);
  if (!Number.isFinite(n)) return NaN;
  if (thousands || n < 1000) return n * 1000;
  return n;
}

export function parseSalaryRange(summary?: string | null): SalaryRange {
  if (!summary) return {};

  const patterns: Array<{ currency: string; re: RegExp }> = [
    { currency: 'EUR', re: /€\s*(\d[\d.,]*)\s*([kK])?\s*(?:-|–|to)\s*€?\s*(\d[\d.,]*)\s*([kK])?/ },
    { currency: 'USD', re: /\$\s*(\d[\d.,]*)\s*([kK])?\s*(?:-|–|to)\s*\$?\s*(\d[\d.,]*)\s*([kK])?/ },
    { currency: 'GBP', re: /£\s*(\d[\d.,]*)\s*([kK])?\s*(?:-|–|to)\s*£?\s*(\d[\d.,]*)\s*([kK])?/ },
  ];

  for (const pattern of patterns) {
    const match = summary.match(pattern.re);
    if (!match) continue;
    const min = amount(match[1], Boolean(match[2]));
    const max = amount(match[3], Boolean(match[4]));
    if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
    return { min, max, currency: pattern.currency };
  }

  return {};
}

/** Pay read from an ad's text, as a yearly gross figure in EUR. */
export interface AdPay {
  min: number;
  max?: number;
  /** The ad states a monthly figure; Austria pays it 14 times a year. */
  monthly: boolean;
  /**
   * The figure is the collective-agreement minimum (KV-Mindestgehalt, "Überzahlung möglich"): a legal floor
   * every Austrian ad must state (§ 9 (2) GlBG), not a range or an offer.
   */
  floor: boolean;
}

const EUR_AMOUNT = String.raw`(\d{1,3}(?:[.\s ]\d{3})+|\d{4,6}|\d{2,3}(?=\s*[kK]))(?:,\d{1,2}|,-|\.-)?\s*([kK])?`;
const EUR_RANGE = new RegExp(String.raw`(?:€|eur(?:o)?\b)\s*${EUR_AMOUNT}(?:\s*(?:-|–|bis|to)\s*(?:€|eur(?:o)?\b)?\s*${EUR_AMOUNT})?|${EUR_AMOUNT}(?:\s*(?:-|–|bis|to)\s*${EUR_AMOUNT})?\s*(?:€|eur(?:o)?\b)`, 'gi');
const FLOOR = /kollektivvertrag|\bkv\b|kv-|mindest(?:gehalt|lohn|entgelt|grundgehalt)|überzahlung|ueberzahlung|overpayment|minimum (?:gross )?(?:annual |monthly )?(?:salary|pay)|(?:collective|bargaining) agreement/i;
const PAY_WORD = /brutto|gross|gehalt|salary|entgelt|lohn|pay|vergütung|compensation/i;

const toNumber = (digits: string, k?: string) => Number(digits.replace(/[.\s ]/g, '')) * (k ? 1000 : 1);

/**
 * The first pay figure an ad states in EUR, made yearly: a monthly figure × 14 (Austrian 13th and 14th salary),
 * and whether it is the collective-agreement floor. Null when the ad states none.
 * Idea from career-ops modes/at (MIT).
 */
export function adPay(text: string | null | undefined): AdPay | null {
  if (!text) return null;
  for (const m of text.matchAll(EUR_RANGE)) {
    const a = toNumber(m[1] ?? m[5], m[2] ?? m[6]);
    const bRaw = m[3] ?? m[7];
    const b = bRaw ? toNumber(bRaw, m[4] ?? m[8]) : undefined;
    const around = text.slice(Math.max(0, m.index! - 120), m.index! + m[0].length + 120);
    if (!PAY_WORD.test(around) && !FLOOR.test(around)) continue;
    // The size decides the period: Austrian monthly gross sits in the low thousands, yearly gross above 15k.
    // Words nearby are too noisy for it ("Jahresbruttogehalt … 14 Monatsgehälter").
    const monthly = a < 15_000;
    const mult = monthly ? 14 : 1;
    const min = a * mult;
    if (min < 10_000 || min > 500_000) continue;
    const max = b && b >= a ? b * mult : undefined;
    return { min, ...(max && max > min ? { max } : {}), monthly, floor: FLOOR.test(around) };
  }
  return null;
}
