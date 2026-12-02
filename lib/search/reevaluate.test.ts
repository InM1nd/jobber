import { describe, expect, it } from 'vitest';
import { reevaluate } from './reevaluate';
import { profileForFilter } from './score';

const profile = {
  targetRoles: ['Frontend Engineer', 'Product Engineer'], searchKeywords: [], stackKeywords: ['react'], skills: ['React', 'TypeScript'],
  location: 'Vienna, Austria', country: 'Austria', openTo: ['city', 'country', 'remote'], remoteOnly: false, languages: ['English (C1)', 'German (A2)'],
  seniority: 'mid', stretch: true, yearsExperience: 4, workField: null, avoidKeywords: [], excludeCompanies: [], employmentTypes: [], maxJobAgeDays: null, salaryMin: null,
} as never;
const filter = profileForFilter(profile);
const job = (over: object = {}) => ({
  title: 'Frontend Engineer', company: 'Acme', location: 'Vienna, Austria', remote: false, description: 'We build with React and TypeScript.',
  postedAt: null, salaryMin: null, salaryMax: null, currency: null, source: { company: 'Acme' }, ...over,
});
const sub = { role: 90, skills: 85, seniority: 82, location: 100, language: 100, salary: 70 };
const match = (over: object = {}) => ({ score: 88, subScores: sub, locationTier: 'city', redFlags: [], aiMeta: null, ...over });

describe('reevaluate', () => {
  it('leaves a match the current rules agree with alone', () => {
    const fresh = reevaluate(profile, filter, job(), match(), true);
    const same = fresh.kind === 'rescore' ? reevaluate(profile, filter, job(), match({ score: fresh.score, subScores: fresh.subScores }), true) : fresh;
    expect(same.kind).toBe('same');
  });

  it('moves the owner remote tier to 55 and lowers the total', () => {
    const r = reevaluate(profile, filter, job({ location: 'Remote', remote: true }), match({ subScores: { ...sub, location: 78 }, locationTier: 'remote' }), true);
    expect(r).toMatchObject({ kind: 'rescore', tier: 'remote', subScores: { location: 55, role: 90, skills: 85 } });
    expect(r.kind === 'rescore' && r.score).toBeLessThan(88);
  });

  it('filters region-locked remote and non-engineering titles', () => {
    expect(reevaluate(profile, filter, job({ location: 'Tuscaloosa, AL · REMOTE (US)', remote: true }), match(), true)).toMatchObject({ kind: 'filter', reason: 'Remote, but only from other countries' });
    expect(reevaluate(profile, filter, job({ title: 'VP of Product (AI focus)', location: 'REMOTE (Americas & Europe)', remote: true }), match(), true)).toMatchObject({ kind: 'filter', reason: 'Not an engineering role' });
  });

  it('applies the stored facts: years cap and Austria eligibility', () => {
    const facts = { minYears: 7, austriaEligible: 'yes', remoteCountries: [], workLanguage: 'English', workLanguageLevel: 'C1', workLanguageMandatory: false, contractType: 'employee' };
    expect(reevaluate(profile, filter, job(), match({ aiMeta: { facts } }), true)).toMatchObject({ kind: 'rescore', score: 65 });
    expect(reevaluate(profile, filter, job({ location: 'Remote', remote: true }), match({ aiMeta: { facts: { ...facts, minYears: null, austriaEligible: 'no', remoteCountries: ['US'] } } }), true))
      .toMatchObject({ kind: 'filter', reason: 'Remote only in US' });
  });

  it('skips rows without stored sub-scores', () => {
    expect(reevaluate(profile, filter, job(), match({ subScores: null }), true).kind).toBe('same');
  });
});
