import { describe, expect, it } from 'vitest';
import { factSources, inflatedClaims, unverifiedFacts, upgradedTitles } from './fact-guard';

const sources = factSources([
  'Frontend Developer & Designer at Acme Media, Vienna, since September 2025. Building for the web since 2021. React, TypeScript, Next.js.',
  'Available from 1 November 2026\nSalary expectation: €45,000–50,000 gross per year\nPortfolio: https://portfolio.example.com',
  'Bitpanda is hiring a Frontend Engineer in Vienna to build investing interfaces.',
]);

describe('fact guard', () => {
  it('stays quiet about what the sources back, however it is written', () => {
    const text = 'At Acme Media I build with React and TypeScript. I can start on 1 November 2026, in Vienna. Salary: 45k–50k. Portfolio: https://portfolio.example.com.';
    expect(unverifiedFacts(text, sources)).toEqual([]);
  });

  it('flags names, numbers, links and credentials nothing backs', () => {
    const text = 'I led a team of 8 at Google, grew conversion by 35% and I am AWS certified. See github.com/someone.';
    expect(unverifiedFacts(text, sources)).toEqual(['github.com/someone', 'Google', 'AWS', '8', '35%', 'certified']);
  });

  it('ignores sentence-start capitals, months, sign-offs and placeholders', () => {
    const text = 'Thanks for reading. Your product is great.\n\nBest,\nAlex [fill in: notice period of 3 months]';
    expect(unverifiedFacts(text, factSources(['Alex']))).toEqual([]);
  });

  it('does not let short acronyms pass as substrings', () => {
    expect(unverifiedFacts('I shipped AI features.', factSources(['I maintain apps']))).toEqual(['AI']);
  });

  it('in German text checks acronyms and numbers, not every noun', () => {
    const de = 'Ich freue mich über die Stelle und bringe Erfahrung mit React mit. Die Arbeit mit Ihnen wäre für mich spannend, seit 2019 bei SAP.';
    expect(unverifiedFacts(de, sources)).toEqual(['SAP', '2019']);
  });

  it('flags a stronger verb than the sources use for the same work', () => {
    const cv = factSources(['Contributed to the checkout migration from Angular to React. Built the design system tokens pipeline.']);
    expect(inflatedClaims('I led the checkout migration to React.', cv)).toEqual(['led checkout migration (sources: contributed)']);
    // Backed with the same verb, or a different piece of work: quiet.
    expect(inflatedClaims('I built the design system tokens pipeline.', cv)).toEqual([]);
    expect(inflatedClaims('I led a hiring round for interns.', cv)).toEqual([]);
  });

  it('flags a job title upgraded past the sources', () => {
    const src = factSources(['Frontend Engineer at Acme Media since 2021.', 'Bitpanda is hiring a Senior Frontend Engineer.']);
    expect(upgradedTitles('As Lead Frontend Engineer at Acme Media I shipped the app. I am applying for the Senior Frontend Engineer role.', src)).toEqual(['Lead Frontend Engineer']);
  });
});
