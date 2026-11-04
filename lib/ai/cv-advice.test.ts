import { describe, expect, it } from 'vitest';
import { parseCvAdvice, validateAdvice } from './cv-advice';

const advice = parseCvAdvice({ doNotClaim: ['docker', 'Python', 'Kubernetes', 'React Native'], missingKeywords: ['Docker'] });

describe('CV advice profile evidence', () => {
  it('drops a profile skill backed by another CV while retaining other gaps', () => {
    const evidence = { skills: ['Docker', 'Python', 'React'], cvTexts: ['Built React UIs.', 'Docker in CI.', 'Shipped Docker containers.'] };
    const result = validateAdvice(advice, 'Built React UIs.', ['Docker', 'FastAPI'], evidence);
    expect(result.doNotClaim).toEqual(['Python', 'Kubernetes', 'React Native', 'FastAPI']);
    // ATS keywords still refer to the selected CV.
    expect(result.missingKeywords).toEqual(['Docker']);
  });
  it('requires both a profile skill and CV evidence', () => {
    expect(validateAdvice(advice, 'Docker containers.', [], { skills: [], cvTexts: ['Docker containers.'] }).doNotClaim).toContain('docker');
    expect(validateAdvice(advice, '', [], { skills: ['Docker'], cvTexts: ['Dockerfile only.'] }).doNotClaim).toContain('docker');
  });
  it('keeps requirement gaps and deduplicates without evidence', () => {
    expect(validateAdvice(parseCvAdvice({ doNotClaim: ['Python'] }), '', ['Python', 'FastAPI']).doNotClaim).toEqual(['Python', 'FastAPI']);
  });
});
