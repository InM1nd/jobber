import { describe, expect, it } from 'vitest';
import { austrianCompanies, type SeedCompany } from './seed';

const c = (name: string, tags: string[], countries: string[] = []): SeedCompany => ({ name, ats: 'greenhouse', slug: name, industry: 'Software & AI', tags, jobs: 3, countries, cities: [], remoteShare: 0 });

describe('austrianCompanies', () => {
  it('keeps boards tagged with an Austrian place or with jobs in Austria', () => {
    const list = [c('A', ['vienna', 'react']), c('B', ['fintech'], ['Austria', 'Germany']), c('C', ['graz']), c('D', ['react'], ['Germany'])];
    expect(austrianCompanies(list).map((x) => x.name)).toEqual(['A', 'B', 'C']);
  });
  it('finds Austrian boards in the real seed list', () => {
    expect(austrianCompanies().length).toBeGreaterThan(40);
  });
});
