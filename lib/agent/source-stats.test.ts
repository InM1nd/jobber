import { describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ calls: [] as unknown[] }));

vi.mock('@/lib/db/prisma', () => {
  const now = Date.now();
  const h = (n: number) => new Date(now - n * 3_600_000);
  const sources = [
    { id: 's1', company: 'JSearch · Frontend', sourceType: 'jsearch', isActive: true, lastFetchedAt: h(2), lastSuccessAt: h(2), lastError: null },
    { id: 's2', company: 'JSearch · remote · Austria', sourceType: 'jsearch', isActive: true, lastFetchedAt: h(30), lastSuccessAt: h(30), lastError: 'quota' },
    { id: 'other', company: 'Not mine', sourceType: 'jsearch', isActive: true, lastFetchedAt: h(1), lastSuccessAt: h(1), lastError: null },
  ];
  const jobs = [
    { sourceId: 's1', createdAt: h(2), updatedAt: h(2) },
    { sourceId: 's1', createdAt: h(50), updatedAt: h(2) },
    { sourceId: 's2', createdAt: h(40), updatedAt: h(30) },
    { sourceId: 'other', createdAt: h(1), updatedAt: h(1) },
  ];
  const inIds = (w: { sourceId: { in: string[] } }, id: string) => w.sourceId.in.includes(id);
  const after = (d: Date, w?: { gte: Date }) => !w || d >= w.gte;
  return {
    getPrisma: () => ({
      profile: { findUnique: async () => ({ sourceIds: ['s1', 's2'] }) },
      jobSource: { findMany: async ({ where }: { where: { id: { in: string[] }; sourceType?: string } }) => sources.filter((s) => where.id.in.includes(s.id) && (!where.sourceType || s.sourceType === where.sourceType)) },
      job: {
        groupBy: async ({ where }: { where: { sourceId: { in: string[] }; createdAt?: { gte: Date }; updatedAt?: { gte: Date } } }) => {
          const hit = jobs.filter((j) => inIds(where, j.sourceId) && after(j.createdAt, where.createdAt) && after(j.updatedAt, where.updatedAt));
          return [...new Set(hit.map((j) => j.sourceId))].map((sourceId) => ({ sourceId, _count: { _all: hit.filter((j) => j.sourceId === sourceId).length } }));
        },
      },
      jobMatch: {
        findMany: async ({ where }: { where: { userId: string } }) => {
          db.calls.push(where);
          return [{ score: 82, job: { sourceId: 's1' } }, { score: 55, job: { sourceId: 's1' } }];
        },
      },
    }),
  };
});

import { sourceStats } from './source-stats';

describe('sourceStats', () => {
  it('counts only the user own sources inside the window', async () => {
    const r = await sourceStats('u1', 24, 'jsearch');
    expect(r.sources.map((s) => s.source)).toEqual(['JSearch · Frontend', 'JSearch · remote · Austria']);
    expect(r.sources[0]).toMatchObject({ seen: 2, new: 1, scored: 2, scored70: 1, best: 82 });
    expect(r.sources[1]).toMatchObject({ seen: 0, new: 0, scored: 0, best: null, lastError: 'quota' });
    expect(r.byType.jsearch).toEqual({ sources: 2, fetchedInWindow: 1, seen: 2, new: 1, scored70: 1 });
    expect(db.calls[0]).toMatchObject({ userId: 'u1', filtered: false });
  });
});
