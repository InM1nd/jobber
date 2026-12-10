import { describe, expect, it } from 'vitest';
import { combine, factsVerdict, REMOTE_SCORE, RUBRIC_SYSTEM, languageScore, levelCap, locationScore, parseAiScores, scoreSchema, type JobFacts, salaryScore, seniorityScore, yearsRequired } from './rubric';
import { prefilterJob, locationTier, titleLevel, type PrefilterProfile } from '@/lib/jobs/prefilter';
import { budgetLeft, pacificDay } from '@/lib/ai/budget';
import { detectAtsFromUrl } from '@/lib/companies/detect';
import { draftFromCvs, draftFromProfile, parseLanguage, profilePatchFromDraft } from '@/lib/profile/draft';
import { CvProfileSchema } from '@/lib/ai/cv-profile';

const base: PrefilterProfile = {
  targetRoles: ['Frontend Engineer'], keywords: ['frontend'], skills: ['React', 'TypeScript'], location: 'Vienna, Austria',
  city: 'Vienna', country: 'Austria', openTo: ['city', 'country', 'remote'], remoteOnly: false, languages: ['English (Fluent)'], seniority: 'mid',
};
const job = (over: Partial<{ title: string; location: string; remote: boolean; description: string; company: string; postedAt: Date }>) => ({
  title: 'Frontend Engineer', location: 'Vienna, Austria', remote: false, description: 'React and TypeScript.', ...over,
});

describe('location tiers', () => {
  it('city → country → remote → relocation', () => {
    expect(locationTier(base, job({ location: 'Wien' })).tier).toBe('city');
    expect(locationTier(base, job({ location: 'Graz' })).tier).toBe('country');
    expect(locationTier(base, job({ location: 'Remote (Europe)', remote: true })).tier).toBe('remote');
    expect(locationTier(base, job({ location: 'Berlin, Germany' })).tier).toBe('relocation');
    expect(locationTier(base, job({ location: 'Remote (United States)', remote: true })).tier).toBe('other');
  });
  it('respects what the user is open to', () => {
    expect(prefilterJob(base, job({ location: 'Berlin, Germany' })).pass).toBe(false);
    expect(prefilterJob({ ...base, openTo: ['city', 'relocation'] }, job({ location: 'Berlin, Germany' })).pass).toBe(true);
    expect(prefilterJob({ ...base, openTo: ['city'] }, job({ location: 'Remote', remote: true })).pass).toBe(false);
    expect(prefilterJob({ ...base, openTo: ['city'] }, job({ location: 'Graz, Austria' })).reason).toBe('Not in your city');
  });
  it('ranks local jobs above remote ones', () => {
    const local = prefilterJob(base, job({}));
    const remote = prefilterJob(base, job({ location: 'Remote', remote: true }));
    expect(local.relevance).toBeGreaterThan(remote.relevance);
  });
});

describe('pre-score', () => {
  it('ranks exact > adjacent > off-track titles and keeps Fullstack for a Frontend target', () => {
    const t = (title: string) => prefilterJob(base, job({ title, description: 'React, TypeScript, Next.js product UI.' }));
    expect(t('Fullstack Developer').pass).toBe(true);
    expect(t('Frontend Engineer').preScore!).toBeGreaterThan(t('Fullstack Developer').preScore!);
    expect(t('Fullstack Developer').preScore!).toBeGreaterThan(t('Data Platform Engineer').preScore!);
  });
});

describe('controls', () => {
  it('stretch allows exactly one level up', () => {
    expect(titleLevel('Senior Frontend Engineer')).toBe(3);
    const noStretch = prefilterJob(base, job({ title: 'Senior Frontend Engineer' }));
    const stretch = prefilterJob({ ...base, stretch: true }, job({ title: 'Senior Frontend Engineer' }));
    expect(noStretch.pass).toBe(true); // one level up is ranked lower, not dropped
    expect(stretch.preScore!).toBeGreaterThan(noStretch.preScore!);
    expect(prefilterJob(base, job({ title: 'Principal Frontend Engineer' })).reason).toBe('Too senior');
    expect(prefilterJob({ ...base, stretch: true }, job({ title: 'Staff Frontend Engineer' })).pass).toBe(false);
  });
  it('applies exclusions, avoid words, age and employment type', () => {
    expect(prefilterJob({ ...base, excludeCompanies: ['Acme'] }, job({ company: 'Acme GmbH' })).reason).toMatch(/excluded/);
    expect(prefilterJob({ ...base, avoidKeywords: ['crypto'] }, job({ description: 'A crypto exchange using React.' })).reason).toMatch(/avoid/);
    expect(prefilterJob({ ...base, maxJobAgeDays: 30 }, job({ postedAt: new Date(Date.now() - 40 * 86_400_000) })).reason).toMatch(/Older/);
    expect(prefilterJob({ ...base, employmentTypes: ['full_time'] }, job({ title: 'Frontend Engineer (Teilzeit)' })).reason).toBe('Part-time');
  });
  it('works for non-tech professions', () => {
    const nurse: PrefilterProfile = { ...base, targetRoles: ['Pflegefachkraft', 'Nurse'], keywords: ['pflege'], skills: ['Intensivpflege'], languages: ['German (Native)'] };
    expect(prefilterJob(nurse, job({ title: 'Pflegefachkraft (m/w/d) Intensivstation', description: 'Wir suchen Pflege...' })).pass).toBe(true);
    expect(prefilterJob(nurse, job({ title: 'Frontend Engineer' })).pass).toBe(false);
  });
});

describe('rubric', () => {
  it('spreads scores across the range', () => {
    const strong = combine({ role: 95, skills: 90, seniority: 100, location: 100, language: 100, salary: 70 });
    const adjacent = combine({ role: 65, skills: 55, seniority: 82, location: 78, language: 100, salary: 70 });
    const off = combine({ role: 20, skills: 15, seniority: 82, location: 100, language: 100, salary: 100 });
    expect(strong).toBeGreaterThanOrEqual(90);
    expect(adjacent).toBeGreaterThan(55);
    expect(adjacent).toBeLessThan(75);
    expect(off).toBeLessThanOrEqual(32);
  });
  it('deterministic parts', () => {
    expect(locationScore('city')).toBeGreaterThan(locationScore('remote'));
    expect(languageScore(['English (Fluent)'], 'German is a plus')).toBe(75);
    expect(yearsRequired('You have 5+ years of experience')).toBe(5);
    expect(seniorityScore({ seniority: 'mid', yearsExperience: 2 }, 'Frontend Engineer', '6+ years of experience')).toBeLessThan(60);
    expect(seniorityScore({ seniority: 'mid', stretch: true }, 'Senior Frontend Engineer', '')).toBe(72);
    expect(salaryScore({ salaryMin: 60000 }, { salaryMax: 45000 })).toBe(20);
  });
  it('parses batched AI output defensively', () => {
    const r = parseAiScores({ results: [{ id: 'j1', roleFit: '88', skills: 70, cv: 'b', reasons: ['x'] }, { id: 'j2', roleFit: 'n/a' }] });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: 'j1', roleFit: 88, cv: 'B' });
  });
});

describe('shared budget', () => {
  it('keeps a reserve for onboarding', () => {
    delete process.env.GEMINI_RPD_LITE;
    expect(budgetLeft(0, 'gemini-3.5-flash-lite', true)).toBe(480);
    expect(budgetLeft(0, 'gemini-3.5-flash-lite', false)).toBe(400);
    expect(budgetLeft(410, 'gemini-3.5-flash-lite', false)).toBe(0);
    expect(budgetLeft(410, 'gemini-3.5-flash-lite', true)).toBe(70);
    expect(budgetLeft(0, 'gemini-3.5-flash', false)).toBe(18);
    expect(pacificDay(new Date('2026-10-11T06:00:00Z'))).toBe('2026-10-10');
  });
});

describe('ATS detection from careers URLs', () => {
  it('recognises common boards', () => {
    expect(detectAtsFromUrl('https://job-boards.greenhouse.io/gitlab/jobs/1')).toEqual({ ats: 'greenhouse', slug: 'gitlab' });
    expect(detectAtsFromUrl('https://jobs.lever.co/agicap')).toEqual({ ats: 'lever', slug: 'agicap' });
    expect(detectAtsFromUrl('https://acme.jobs.personio.de/')).toEqual({ ats: 'personio', slug: 'acme' });
    expect(detectAtsFromUrl('https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite')).toEqual({ ats: 'workday', slug: 'nvidia:wd5:NVIDIAExternalCareerSite' });
    expect(detectAtsFromUrl('https://storytel.teamtailor.com/jobs')).toEqual({ ats: 'teamtailor', slug: 'storytel' });
    expect(detectAtsFromUrl('https://example.com/careers')).toBeNull();
  });
});

describe('guided form draft', () => {
  const cv = (over: object) => CvProfileSchema.parse({ targetRoles: ['Frontend Engineer'], skills: ['React'], languages: ['English (C1)', 'German (A2)'], location: 'Vienna, Austria', seniority: 'mid', remotePreference: 'hybrid', ...over });
  it('merges several CVs and maps language levels to plain words', () => {
    const d = draftFromCvs([cv({}), cv({ targetRoles: ['Product Engineer'], skills: ['Node.js'], yearsExperience: 6 })]);
    expect(d.targetRoles).toEqual(['Frontend Engineer', 'Product Engineer']);
    expect(d.skills).toEqual(['React', 'Node.js']);
    expect(d.city).toBe('Vienna');
    expect(d.languages).toEqual([{ name: 'English', level: 'Fluent' }, { name: 'German', level: 'Basic' }]);
    expect(d.openTo).toContain('remote');
    expect(parseLanguage('Russian (native)').level).toBe('Native');
  });
  it('round-trips through the profile columns', () => {
    const d = draftFromCvs([cv({})]);
    const patch = profilePatchFromDraft({ ...d, openTo: ['remote'] });
    expect(patch.remoteOnly).toBe(true);
    expect(patch.location).toBe('Vienna, Austria');
    const back = draftFromProfile({ ...patch, skillGaps: [], salaryMin: null, salaryMax: null } as never);
    expect(back.languages[0]).toEqual({ name: 'English', level: 'Fluent' });
    expect(back.openTo).toEqual(['remote']);
  });
});

describe('AI reply validation', () => {
  it('salvages complete entries from a truncated batch reply', async () => {
    const { salvageResults } = await import('./score');
    const reply = '{"results":[{"id":"j1","roleFit":90,"skills":80,"cv":"A","reasons":["x"],"redFlags":[]},{"id":"j2","roleFit":70,"skills":6';
    const got = parseAiScores(salvageResults(reply));
    expect(got.map((g) => g.id)).toEqual(['j1']);
    expect(parseAiScores({ results: [{ id: 'j3', roleFit: 'abc', skills: 3 }] })).toEqual([]);
  });
});


describe('role fit calibration', () => {
  it('separates work and responsibility from stack and optional domain familiarity', () => {
    expect(RUBRIC_SYSTEM).toContain('role family, daily work, ownership, seniority of scope');
    expect(RUBRIC_SYSTEM).toContain('Do NOT lower roleFit for tech stack or industry domain');
    expect(RUBRIC_SYSTEM).toContain('stack belongs only in skills; domain only if the ad requires domain experience');
    expect(RUBRIC_SYSTEM).toContain('Product Engineer (React, TypeScript, Python/FastAPI or similar), short-term rental startup": roleFit 82, skills 62');
  });
});


describe('experience requirements', () => {
  it.each([
    ['Requirements\n5+ years experience in frontend development.\nBenefits\nVisa sponsorship option for relocation to NYC within 2+ years.', 5],
    ['3-5 years of experience', 3],
    ['3–5 years of experience', 3],
    ['Founded 10 years ago.', null],
    ['Relocate within 2+ years. In 3 years we plan to expand.', null],
    ['At least 4 years.', 4],
    ['5 Jahre Erfahrung', 5],
    ['3+ years of experience and 7 years of frontend experience.', 7],
    ['About us\nOur team has 12 years of experience.\nRequirements\n5+ years frontend experience.', 5],
    ['About us\nFounded 10 years ago.\nRequirements\nReact and TypeScript.', null],
    ['Requirements\n5+ years in React and TypeScript.', 5],
    ['Minimum of 4 years in frontend.', 4],
    ['Mindestens 3 Jahre Berufserfahrung', 3],
  ])('extracts experience from %s', (text, expected) => {
    expect(yearsRequired(text)).toBe(expected);
  });
});


describe('salary currencies', () => {
  it('compares USD compensation with the EUR profile floor after conversion', () => {
    expect(salaryScore({ salaryMin: 70000 }, { salaryMin: 70000, salaryMax: 75000, currency: 'USD' })).toBe(80);
    expect(salaryScore({ salaryMin: 70000 }, { salaryMax: 70000, currency: 'USD' })).toBe(20);
  });
  it('converts GBP and CHF, with unknown currencies neutral', () => {
    expect(salaryScore({ salaryMin: 70000 }, { salaryMin: 65000, currency: 'GBP' })).toBe(100);
    expect(salaryScore({ salaryMin: 70000 }, { salaryMin: 65000, currency: 'CHF' })).toBe(100);
    expect(salaryScore({ salaryMin: 70000 }, { salaryMax: 10000, currency: 'JPY' })).toBe(70);
  });
  it('preserves EUR and missing-currency behaviour', () => {
    expect(salaryScore({ salaryMin: 70000 }, { salaryMin: 70000, currency: 'EUR' })).toBe(100);
    expect(salaryScore({ salaryMin: 70000 }, { salaryMin: 70000 })).toBe(100);
    expect(salaryScore({ salaryMin: 70000 }, { salaryMin: 70000, currency: null })).toBe(100);
    expect(salaryScore({ salaryMin: 70000 }, {})).toBe(70);
  });
});

describe('levelCap (mid profile)', () => {
  it('lets Senior titles asking up to 5 years score normally', () => {
    expect(levelCap({ seniority: 'mid' }, 'Requirements\n- 5+ years of experience with React')).toBe(100);
    expect(levelCap({ seniority: 'mid' }, 'Senior role, 3 years of experience')).toBe(100);
    expect(levelCap({ seniority: 'mid' }, 'No years stated')).toBe(100);
  });
  it('caps ads asking more than 5 years, from the text or the model', () => {
    expect(levelCap({ seniority: 'mid' }, 'Requirements\n- 6+ years of professional experience')).toBe(65);
    expect(levelCap({ seniority: 'mid' }, 'No years stated', 7)).toBe(65);
    expect(levelCap({ seniority: 'senior' }, 'Requirements\n- 8+ years of experience')).toBe(100);
  });
  it('ranks remote clearly below Austria for the owner; others keep 78', () => {
    expect(locationScore('country') - locationScore('remote', REMOTE_SCORE.owner)).toBeGreaterThanOrEqual(25);
    expect(locationScore('remote')).toBe(78);
  });
});

describe('job facts (owner Claude scoring)', () => {
  const facts = (f: Partial<JobFacts>): JobFacts => ({ minYears: null, austriaEligible: 'yes', remoteCountries: [], workLanguage: 'English', workLanguageLevel: 'C1', workLanguageMandatory: true, contractType: 'employee', ...f });
  const owner = { country: 'Austria', location: 'Vienna, Austria', languages: ['English (Fluent)', 'German (A2)'] };
  it('drops a remote role closed to Austria and required German C1+', () => {
    expect(factsVerdict(owner, facts({ austriaEligible: 'no', remoteCountries: ['Germany', 'Netherlands'] }))).toBe('Remote only in Germany, Netherlands');
    expect(factsVerdict(owner, facts({ workLanguage: 'German', workLanguageLevel: 'C1' }))).toBe('German C1 required');
    expect(factsVerdict(owner, facts({ workLanguage: 'German', workLanguageLevel: 'B2' }))).toBeNull();
    expect(factsVerdict(owner, facts({ workLanguage: 'German', workLanguageLevel: 'B2', workLanguageMandatory: false }))).toBeNull();
    expect(factsVerdict(owner, facts({ workLanguage: 'German', workLanguageLevel: 'B1' }))).toBeNull();
    expect(factsVerdict(owner, facts({ austriaEligible: 'unclear' }))).toBeNull();
    expect(factsVerdict({ ...owner, country: 'Germany', location: 'Berlin' }, facts({ austriaEligible: 'no' }))).toBeNull();
  });
  it('parses facts only when the model sent them, and the schema is strict', () => {
    const [plain] = parseAiScores({ results: [{ id: 'j1', roleFit: 80, skills: 70 }] });
    expect(plain.facts).toBeUndefined();
    const [ext] = parseAiScores({ results: [{ id: 'j1', roleFit: 80, skills: 70, minYears: 6, austriaEligible: 'maybe', workLanguage: 'German', workLanguageLevel: 'B2', workLanguageMandatory: true, contractType: 'b2b' }] });
    expect(ext.facts).toMatchObject({ minYears: 6, austriaEligible: 'unclear', workLanguageLevel: 'B2', contractType: 'b2b' });
    const item = (scoreSchema(true) as any).properties.results.items;
    expect(item.additionalProperties).toBe(false);
    expect(item.required).toEqual(Object.keys(item.properties));
    expect(item.required).toContain('austriaEligible');
    expect((scoreSchema(false) as any).properties.results.items.required).not.toContain('minYears');
  });
});

describe('unknown sub-scores', () => {
  it('marks defaults the ad gives no basis for', async () => {
    const { unknownParts } = await import('./rubric');
    expect(unknownParts({ salaryMin: 50000 }, { title: 'Frontend Engineer', description: 'Build things with React.' })).toEqual(['salary', 'language', 'seniority']);
    expect(unknownParts({ salaryMin: 50000 }, { title: 'Senior Frontend Engineer', description: 'English C1 required. 4+ years of experience.', salaryMin: 60000 })).toEqual([]);
    expect(unknownParts({}, { title: 'Senior Engineer', description: 'Fluent German.', salaryMin: 60000 })).toEqual(['salary']);
  });
});

describe('salary from the ad text', () => {
  it('reads a KV minimum as a floor and monthly pay × 14', () => {
    const kv = (m: string) => ({ description: `KV-Mindestgehalt € ${m} brutto/Monat, Überzahlung möglich.` });
    expect(salaryScore({ salaryMin: 45000 }, kv('3.500'))).toBe(100); // 49k floor ≥ 45k
    expect(salaryScore({ salaryMin: 60000 }, kv('3.500'))).toBe(70); // floor below: open upwards, neutral
    expect(salaryScore({ salaryMin: 60000 }, { description: 'Gehalt: EUR 3.000 - 3.300 brutto monatlich' })).toBe(20); // 42k–46.2k
    expect(salaryScore({ salaryMin: 50000 }, { description: 'We offer a great team.' })).toBe(70);
    // A range from the source wins over the text.
    expect(salaryScore({ salaryMin: 60000 }, { salaryMin: 65000, description: 'KV € 2.500 brutto/Monat' })).toBe(100);
  });
});
