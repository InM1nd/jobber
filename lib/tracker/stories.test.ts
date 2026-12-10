import { describe, expect, it } from 'vitest';
import { debriefLine, debriefsIn, parseStories, storyGaps } from './stories';
import { prepPrompt } from './interview-prep';

const rules = `Tone: plain, no clichés.
Story: Checkout rewrite
Cut LCP from 4s to 1.5s by moving the cart to server components.
Tags: impact, ownership
## Story — Design system pushback
Disagreed with design on token names, settled it with a usage audit.
Tags: conflict; influence`;

describe('story bank', () => {
  it('reads stories with their tags and lists uncovered themes', () => {
    const stories = parseStories(rules);
    expect(stories).toEqual([
      { title: 'Checkout rewrite', tags: ['impact', 'ownership'] },
      { title: 'Design system pushback', tags: ['conflict', 'influence'] },
    ]);
    expect(storyGaps(stories)).toEqual(['leadership', 'failure', 'ambiguity', 'learning']);
    expect(parseStories('Tone: plain.')).toEqual([]);
  });

  it('keeps debriefs as dated note lines the prep pack reads', () => {
    const line = debriefLine('Asked  about\na conflict with design.', new Date('2026-12-10T09:00:00Z'));
    expect(line).toBe('[2026-12-10] Debrief: Asked about a conflict with design.');
    expect(debriefsIn(`Applied via site\n${line}`)).toEqual(['2026-12-10: Asked about a conflict with design.']);
    const p = prepPrompt({ company: 'Nejo', role: 'Dev', cvText: 'cv', facts: null, writingRules: rules, debriefs: debriefsIn(line) });
    expect(p).toContain('notes from earlier interviews with this company');
    expect(p).toContain('STORY GAPS — the candidate has no story yet about: leadership, failure, ambiguity, learning');
  });
});
