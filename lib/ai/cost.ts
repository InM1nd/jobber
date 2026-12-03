import { getPrisma } from '@/lib/db/prisma';
import { isDemoMode } from '@/lib/demo/mode';
import type { ClaudeUsage } from './claude';
import { utcDay } from './limiter';

/**
 * Estimated Claude spend per user, UTC day and feature, kept in AiUsage rows with kind "usd:<feature>" and the
 * amount in micro-dollars in `count` (no new table). An estimate from list prices: the Console has the real bill.
 */
export const SPEND_FEATURES = ['scoring', 'writing', 'research', 'discovery'] as const;
export type SpendFeature = (typeof SPEND_FEATURES)[number];

/** USD per million tokens (input, output); cache reads cost 0.1x input, cache writes 1.25x. Web search $10 per 1,000. */
const PRICES: Array<[RegExp, { input: number; output: number }]> = [
  [/haiku/i, { input: 0.1, output: 0.5 }],
  [/opus|fable/i, { input: 4, output: 20 }],
  [/sonnet/i, { input: 2, output: 10 }],
];
const SEARCH_USD = 0.01;

export function claudeCostUsd(u: Pick<ClaudeUsage, 'model' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'searches'>) {
  const p = PRICES.find(([re]) => re.test(u.model))?.[1] ?? PRICES[2][1];
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.input * 0.1 + u.cacheWrite * p.input * 1.25) / 1e6 + u.searches * SEARCH_USD;
}

const demoSpend = new Map<string, number>();

export async function addSpend(userId: string, feature: SpendFeature, usd: number) {
  const micro = Math.round(usd * 1e6);
  if (micro <= 0) return;
  const day = utcDay();
  const kind = `usd:${feature}`;
  if (isDemoMode()) {
    demoSpend.set(`${userId}:${day}:${kind}`, (demoSpend.get(`${userId}:${day}:${kind}`) || 0) + micro);
    return;
  }
  await getPrisma().aiUsage.upsert({
    where: { userId_day_kind: { userId, day, kind } },
    create: { userId, day, kind, count: micro },
    update: { count: { increment: micro } },
  });
}

export type SpendTotals = { total: number; byFeature: Record<SpendFeature, number> };
export interface SpendSummary {
  today: SpendTotals;
  month: SpendTotals;
}

/** Pure: AiUsage rows (day, kind, count) → today's and this month's USD, per feature. */
export function sumSpend(rows: Array<{ day: string; kind: string; count: number }>, now = new Date()): SpendSummary {
  const today = utcDay(now);
  const month = today.slice(0, 7);
  const empty = (): SpendTotals => ({ total: 0, byFeature: { scoring: 0, writing: 0, research: 0, discovery: 0 } });
  const out = { today: empty(), month: empty() };
  for (const r of rows) {
    const feature = r.kind.replace(/^usd:/, '') as SpendFeature;
    if (!r.kind.startsWith('usd:') || !SPEND_FEATURES.includes(feature) || !r.day.startsWith(month)) continue;
    const usd = r.count / 1e6;
    for (const t of r.day === today ? [out.today, out.month] : [out.month]) {
      t.total += usd;
      t.byFeature[feature] += usd;
    }
  }
  return out;
}

export async function spendSummary(userId: string, now = new Date()): Promise<SpendSummary> {
  const month = utcDay(now).slice(0, 7);
  if (isDemoMode()) {
    const rows = [...demoSpend].map(([k, count]) => { const [u, day, kind, f] = k.split(':'); return { u, day, kind: `${kind}:${f}`, count }; }).filter((r) => r.u === userId);
    return sumSpend(rows, now);
  }
  const rows = await getPrisma().aiUsage.findMany({ where: { userId, kind: { startsWith: 'usd:' }, day: { gte: `${month}-01` } }, select: { day: true, kind: true, count: true } });
  return sumSpend(rows, now);
}
