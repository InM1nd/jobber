import { describe, expect, it } from 'vitest';
import { pickAdoptions } from './ingest';
import { jobUrlKey, makeDedupeKey } from './dedupe';

describe('pickAdoptions', () => {
  // B7: the new "DEVjobs.at · javascript · oesterreich" row read the same page as the old keyword-labelled row it replaced.
  // Every card matched a job the old (switched-off) row held, so nothing was stored under the new row and the owner's
  // pool, which only reads profile.sourceIds, showed none of them.
  const url = 'https://devjobs.at/job/e7479e4d2c27e170dbd5e999705dedef';
  const keys = [makeDedupeKey('SQUER', 'Lead Fullstack Engineer', 'Wien'), jobUrlKey(url, 'scrape:devjobs')!];
  const fresh = [{ externalId: 'devjobs:e7479e4d2c27e170dbd5e999705dedef', keys }];
  const old = { id: 'j1', sourceId: 'old-row', sourceActive: false, dedupeKey: keys[0], urlKey: keys[1] };

  it('moves a job held only by a switched-off source onto the live one', () => {
    expect(pickAdoptions('new-row', fresh, [old])).toEqual([{ jobId: 'j1', externalId: 'devjobs:e7479e4d2c27e170dbd5e999705dedef' }]);
  });

  it('leaves a copy that a live source holds where it is', () => {
    const live = { id: 'j2', sourceId: 'karriere', sourceActive: true, dedupeKey: keys[0], urlKey: null };
    expect(pickAdoptions('new-row', fresh, [old, live])).toEqual([]);
    expect(pickAdoptions('new-row', fresh, [])).toEqual([]);
  });

  it('takes each stored job over once', () => {
    const twice = [...fresh, { externalId: 'devjobs:copy', keys: [keys[1]] }];
    expect(pickAdoptions('new-row', twice, [old])).toHaveLength(1);
  });
});
