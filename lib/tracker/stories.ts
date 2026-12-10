/**
 * Story bank and interview debriefs, without new tables.
 * Stories live in the profile's writing rules as "Story: <title>" blocks with a "Tags: …" line; code lists the
 * interview themes no story covers yet, and the prep pack names them. A debrief is a dated "Debrief:" line in an
 * application's notes; the next prep pack for the same company reads it.
 * Ideas from job-agent (examples/stories.example.md, job-prep debrief) and ResumeSkills interview-prep-generator (MIT).
 */

export interface Story {
  title: string;
  tags: string[];
}

/** Themes behavioural interviews ask about, with words that count as each. */
export const THEMES: Record<string, RegExp> = {
  leadership: /lead|leadership|mentor|führung/i,
  conflict: /conflict|disagree|pushback|konflikt/i,
  failure: /fail|mistake|setback|fehler|scheitern/i,
  ambiguity: /ambigu|unclear|uncertain|unknown/i,
  influence: /influenc|persuad|convinc|stakeholder|überzeug/i,
  ownership: /owner|initiative|end[- ]to[- ]end|verantwort/i,
  impact: /impact|result|metric|wirkung/i,
  learning: /learn|new skill|grow|lernen/i,
};

const STORY_HEAD = /^\s*(?:#+\s*)?(?:story|история|geschichte)\s*[:—–-]\s*(.+)$/i;
const TAGS = /^\s*(?:tags?|теги|themen)\s*:\s*(.+)$/i;

export function parseStories(text: string | null | undefined): Story[] {
  const out: Story[] = [];
  for (const line of (text || '').split('\n')) {
    const head = line.match(STORY_HEAD);
    if (head) { out.push({ title: head[1].trim().slice(0, 120), tags: [] }); continue; }
    const tags = line.match(TAGS);
    if (tags && out.length) out[out.length - 1].tags.push(...tags[1].split(/[,;]/).map((t) => t.trim().toLowerCase()).filter(Boolean));
  }
  return out;
}

/** Themes no story is tagged with (a story without tags counts by its title). */
export function storyGaps(stories: Story[]): string[] {
  return Object.entries(THEMES)
    .filter(([, re]) => !stories.some((s) => (s.tags.length ? s.tags : [s.title]).some((t) => re.test(t))))
    .map(([theme]) => theme);
}

const DEBRIEF = /^\[(\d{4}-\d{2}-\d{2})\] Debrief: (.+)$/gm;

export function debriefLine(text: string, now = new Date()): string {
  return `[${now.toISOString().slice(0, 10)}] Debrief: ${text.replace(/\s+/g, ' ').trim().slice(0, 1500)}`;
}

/** Debrief lines in an application's notes, oldest first. */
export function debriefsIn(notes: string | null | undefined): string[] {
  return [...(notes || '').matchAll(DEBRIEF)].map((m) => `${m[1]}: ${m[2]}`);
}
