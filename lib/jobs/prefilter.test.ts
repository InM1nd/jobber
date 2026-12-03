import { describe, expect, it } from 'vitest';
import { germanWebTitle, prefilterJob, locationTier, roleTerms, type PrefilterProfile } from './prefilter';

const alex: PrefilterProfile = {
  targetRoles: ['Frontend Engineer', 'Senior React Developer'],
  keywords: ['react', 'frontend'],
  skills: ['React', 'TypeScript', 'Next.js'],
  location: 'Vienna, Austria',
  remoteOnly: false,
  languages: ['English (C1)', 'Russian (native)'],
  seniority: 'mid',
};
const job = (over: Partial<{ title: string; location: string | null; remote: boolean; description: string }>) => ({
  title: 'Frontend Engineer', location: 'Vienna, Austria', remote: false, description: 'We build with React and TypeScript.', ...over,
});

describe('prefilterJob', () => {
  it('passes a matching local role and ranks skill overlap', () => {
    const r = prefilterJob(alex, job({}));
    expect(r.pass).toBe(true);
    expect(r.relevance).toBeGreaterThan(3);
  });

  it('normalises front-end / React.js spellings', () => {
    expect(prefilterJob(alex, job({ title: 'Front-End Developer (React.js)' })).pass).toBe(true);
    expect(roleTerms(alex)).toContain('frontend');
  });

  it('drops unrelated titles', () => {
    expect(prefilterJob(alex, job({ title: 'Account Executive DACH' }))).toMatchObject({ pass: false });
  });

  it('drops roles that are too senior or too junior', () => {
    expect(prefilterJob(alex, job({ title: 'Principal Frontend Engineer' })).reason).toBe('Too senior');
    expect(prefilterJob({ ...alex, seniority: 'senior' }, job({ title: 'Frontend Developer Intern (Werkstudent)' })).reason).toBe('Too junior');
  });

  it('drops an explicit fluent-German requirement but keeps ads merely written in German', () => {
    expect(prefilterJob(alex, job({ description: 'React. Fließende Deutschkenntnisse (C1) sind erforderlich.' })).reason).toBe('Requires fluent German');
    const german = 'Wir suchen dich und deine Erfahrung mit React. Bei uns findest du eine Aufgaben mit Kenntnisse für uns und wir und sie mit dein Team. Wir bieten dir und uns eine Stelle mit für die Zukunft bei uns.';
    expect(prefilterJob(alex, job({ description: german })).pass).toBe(true);
    expect(prefilterJob(alex, job({ description: 'React. Sehr gute Deutschkenntnisse sind von Vorteil.' })).pass).toBe(true);
    expect(prefilterJob({ ...alex, languages: ['German (C1)'] }, job({ description: german })).pass).toBe(true);
  });

  it('handles on-site, remote and region-locked remote', () => {
    expect(prefilterJob(alex, job({ location: 'Berlin, Germany' })).reason).toBe('On-site in another country');
    expect(prefilterJob(alex, job({ location: 'Wien' })).pass).toBe(true);
    expect(prefilterJob({ ...alex, remoteOnly: true }, job({})).reason).toBe('Not remote');
    expect(prefilterJob(alex, job({ location: 'Remote', remote: true })).pass).toBe(true);
    expect(prefilterJob(alex, job({ location: 'USA', remote: true })).reason).toBe('Remote, but outside your region');
    expect(prefilterJob(alex, job({ location: 'Remote', remote: true, description: 'React. US only, must be based in the US.' })).pass).toBe(false);
  });
});

describe('prefilter role family', () => {
  it('keeps engineering targets away from PM/design titles', () => {
    const p = { ...alex, targetRoles: ['Frontend Engineer', 'Product Engineer'] };
    expect(prefilterJob(p, job({ title: 'Product Manager, Growth' })).reason).toBe('Not an engineering role');
    expect(prefilterJob(p, job({ title: 'Product Engineer' })).pass).toBe(true);
  });
  it('treats "Europe"/"EMEA" locations as remote-friendly', () => {
    expect(prefilterJob(alex, job({ location: 'Europe', remote: false })).pass).toBe(true);
  });
});

describe('country-restricted remote', () => {
  it('drops remote roles limited to other countries, keeps Europe-wide and own country', () => {
    expect(prefilterJob(alex, job({ location: 'Remote (Poland)', remote: true })).reason).toBe('Remote, but only from other countries');
    expect(prefilterJob(alex, job({ location: 'Remote - Germany', remote: true })).pass).toBe(false);
    expect(prefilterJob(alex, job({ location: 'Remote (Europe, USA)', remote: true })).pass).toBe(true);
    expect(prefilterJob(alex, job({ location: 'Remote (Austria, Germany)', remote: true })).pass).toBe(true);
    expect(prefilterJob(alex, job({ location: 'Spain Remote', remote: true })).pass).toBe(false);
    expect(prefilterJob(alex, job({ location: 'Remote', remote: true })).pass).toBe(true);
  });
  it('reads the remote part of a multi-part (HN) location', () => {
    expect(prefilterJob(alex, job({ location: 'Tuscaloosa, AL · REMOTE (US)', remote: true })).reason).toBe('Remote, but only from other countries');
    expect(prefilterJob(alex, job({ location: 'REMOTE (Americas & Europe)', remote: true })).pass).toBe(true);
    expect(prefilterJob(alex, job({ location: 'Berlin · Remote', remote: true })).pass).toBe(true);
  });
  it('ranks local jobs above remote ones', () => {
    const local = prefilterJob(alex, job({}));
    const remote = prefilterJob(alex, job({ location: 'Remote', remote: true }));
    expect(local.relevance).toBeGreaterThan(remote.relevance);
  });
});

describe('generic engineering titles', () => {
  it('passes a generic SWE title when the text uses the stack, not off-track ones', () => {
    const text = 'You will build our dashboard in React and TypeScript with Next.js.';
    expect(prefilterJob(alex, job({ title: 'Software Engineer - Auth', location: 'Remote', remote: true, description: text })).pass).toBe(true);
    expect(prefilterJob(alex, job({ title: 'Software Engineer - Auth', location: 'Remote', remote: true, description: 'Go and Rust.' })).pass).toBe(false);
    const backend = prefilterJob(alex, job({ title: 'Senior Backend Engineer', description: text }));
    expect(backend.pass).toBe(true); // adjacent: kept, but ranked low
    expect(backend.preScore!).toBeLessThan(prefilterJob(alex, job({ description: text })).preScore! - 15);
  });
});

describe('German developer titles', () => {
  const de = { ...alex, targetRoles: ['Frontend Engineer', 'Full-Stack Developer'], languages: ['English (C1)', 'German (B2)'] };
  const thin = (title: string) => prefilterJob(de, job({ title, description: '' }));
  it('passes German web developer titles whose web part is in a compound or a stack word', () => {
    for (const title of ['Softwareentwickler für Webanwendungen & KI-Bilderkennung', 'Webentwickler (m/w/d)', 'Softwareentwickler:in Frontend', 'Entwickler*in React / TypeScript', 'Fullstack-Entwickler (w/m/d)', 'Software-Entwickler JavaScript', 'UI-Entwickler']) {
      expect(germanWebTitle(title), title).toBe('web');
      expect(thin(title).pass, title).toBe(true);
    }
    // Ranked like a close role, so it can still reach AI without skill words in the text.
    expect(thin('Softwareentwickler für Webanwendungen & KI-Bilderkennung').preScore).toBeGreaterThanOrEqual(40);
  });
  it('passes a bare "Softwareentwickler(in)" as a weak match to the pre-score', () => {
    for (const title of ['SoftwareentwicklerIn', 'Softwareentwickler(in)', 'Softwareentwickler (m/w/d)', 'Senior Software-Entwickler:in (w/m/d)', 'Softwareentwicklerin']) {
      expect(germanWebTitle(title), title).toBe('bare');
      expect(thin(title).pass, title).toBe(true);
    }
    expect(thin('SoftwareentwicklerIn').preScore!).toBeLessThan(thin('Webentwickler (m/w/d)').preScore!);
  });
  it('keeps clearly non-web German developer titles filtered', () => {
    for (const title of ['Embedded Softwareentwickler (m/w/d)', 'C++ Softwareentwickler', 'Java Entwickler (m/w/d)', 'SAP ABAP Entwickler', '.NET Softwareentwickler', 'Softwareentwickler C#', 'Softwareentwickler Steuerungstechnik', 'Hardwareentwickler Webcam-Module']) {
      expect(germanWebTitle(title), title).not.toBe('web');
      expect(thin(title), title).toMatchObject({ pass: false, reason: 'Title does not match your roles' });
    }
  });
  it('only applies to web profiles', () => {
    const data = { ...de, targetRoles: ['Data Analyst'], keywords: ['analytics'], skills: ['SQL'] };
    expect(prefilterJob(data, job({ title: 'Webentwickler (m/w/d)', description: '' })).pass).toBe(false);
  });
});

describe('remote location lists', () => {
  it('reads "Remote in the United States" and explicit place lists as restrictions', () => {
    expect(prefilterJob(alex, job({ location: 'Remote in the United States', remote: true })).pass).toBe(false);
    expect(prefilterJob(alex, job({ location: 'Remote (USA, Canada, Mexico)', remote: true })).pass).toBe(false);
    expect(prefilterJob(alex, job({ location: 'Northern America, LATAM, Europe, APAC', remote: true })).pass).toBe(true);
    expect(prefilterJob(alex, job({ location: 'Vienna, Austria', remote: true })).pass).toBe(true);
    expect(prefilterJob(alex, job({ title: 'Product Manager (ex-product engineer)', remote: true, location: 'Remote' })).pass).toBe(false);
  });
});


describe('remote office versus eligibility', () => {
  it.each(['Work from anywhere. We care about outcomes, not hours.', 'Anywhere in Europe.', 'Anywhere in EU/EMEA/CET.', 'Fully remote.', 'Location-independent.', 'Remote-first team working anywhere.', ''])('ignores a bare remote office: %s', (description) => {
    expect(locationTier(alex, job({ location: 'Paris, France', remote: true, description })).tier).toBe('remote');
  });
  it.each(['Remote (Poland, Serbia)', 'Remote - US only', 'Remote from Poland', 'Poland - Remote'])('keeps explicit restrictions: %s', (location) => {
    expect(locationTier(alex, job({ location, remote: true })).tier).toBe('other');
  });
  it.each(['Must be based in Poland.', 'Only candidates in Serbia.', 'Residents of Poland.', 'Poland only.', 'Work from anywhere. Must be based in Poland.'])('keeps description restrictions: %s', (description) => {
    expect(locationTier(alex, job({ location: 'Paris, France', remote: true, description })).tier).toBe('other');
  });
  it.each(['Full-time only.', 'Applications in English only.', 'We welcome residents of all countries.', 'Senior candidates only.'])('ignores non-place "only" phrases: %s', (description) => {
    expect(locationTier(alex, job({ location: 'Paris, France', remote: true, description })).tier).toBe('remote');
  });
  it('keeps a remote job in the candidate city as city', () => {
    expect(locationTier(alex, job({ location: 'Vienna, Austria', remote: true })).tier).toBe('city');
  });
  it('keeps on-site Berlin as relocation', () => {
    expect(locationTier(alex, job({ location: 'Berlin, Germany', remote: false })).tier).toBe('relocation');
  });
});

it('accepts explicit residence in the candidate country', () => {
  expect(locationTier(alex, job({ location: 'Paris', remote: true, description: 'Must be based in Austria.' })).tier).toBe('remote');
});
