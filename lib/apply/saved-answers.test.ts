import { describe, expect, it } from 'vitest';
import { collectSaved, questionKey, savedFor } from './saved-answers';
import { STANDARD_QUESTIONS } from './questions';
import { draftsPrompt } from './drafts';

const drafts = (items: Array<{ id: string; label: string; answer: string; edited?: boolean }>) =>
  JSON.stringify({ v: 1, source: 'standard', generatedAt: '', items: items.map((i) => ({ kind: 'text', required: false, ...i })) });

describe('saved answers', () => {
  it('keys a question without filler or the company name', () => {
    expect(questionKey('What is your level of German?', 'Acme')).toBe('level german');
    expect(questionKey('How did you hear about Acme?', 'Acme')).toBe(questionKey('How did you hear about Bitpanda?', 'Bitpanda'));
  });

  it('offers the newest hand-edited answers again, never company-specific ones', () => {
    const saved = collectSaved([
      { company: 'Bitpanda', coverLetter: drafts([
        { id: 'german', label: 'What is your level of German?', answer: 'B1, taking a B2 course until March.', edited: true },
        { id: 'why_company', label: 'Why do you want to work at Bitpanda?', answer: 'Crypto.', edited: true },
        { id: 'availability', label: 'What is your notice period / earliest start date?', answer: 'AI guess', edited: false },
      ]) },
      { company: 'Acme', coverLetter: drafts([{ id: 'german', label: 'What is your level of German?', answer: 'Older answer', edited: true }]) },
      { company: 'Old', coverLetter: 'Plain old letter' },
    ]);
    const hits = savedFor(STANDARD_QUESTIONS, 'Nejo', saved);
    expect(hits).toEqual([{ id: 'german', question: 'What is your level of German?', answer: 'B1, taking a B2 course until March.' }]);
    const p = draftsPrompt({ company: 'Nejo', role: 'Dev', description: 'x', cvText: 'cv', writingRules: null, notes: null, questions: STANDARD_QUESTIONS, facts: null, fullName: null, saved: hits });
    expect(p).toContain('B2 course until March');
    expect(p).toContain('Never guess work permit');
  });
});
