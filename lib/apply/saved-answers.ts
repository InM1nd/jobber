import { parseDrafts } from './format';
import type { FormQuestion } from './questions';

/**
 * Answers the user wrote or corrected on earlier application forms, offered again for the same question
 * (notice period, German level, how you heard, work permit). They live in the drafts JSON on each
 * application (Application.coverLetter, `edited: true`), so no new table. Idea from job-agent
 * (answering-fields.md, "answers they saved earlier", MIT).
 */

export interface SavedAnswer {
  question: string;
  answer: string;
}

/** Questions about one company ("Why us?") and the letter don't carry over. */
const COMPANY_SPECIFIC = /\bwhy\b|warum|motivation|cover letter|anschreiben/i;

const FILLER = new Set(['what', 'is', 'are', 'your', 'you', 'the', 'a', 'an', 'do', 'please', 'of', 'to', 'in', 'for', 'and', 'or', 'how', 'ist', 'sind', 'ihr', 'ihre', 'dein', 'deine', 'bitte']);

/** A question's identity across forms: lowercased words without filler and without the company's name. */
export function questionKey(label: string, company: string): string {
  const drop = new Set(company.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  return label
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !FILLER.has(w) && !drop.has(w))
    .join(' ');
}

/** The newest hand-edited answer per question, from the user's other applications (newest first). */
export function collectSaved(apps: Array<{ company: string; coverLetter: string | null }>): Map<string, SavedAnswer> {
  const out = new Map<string, SavedAnswer>();
  for (const app of apps) {
    const drafts = app.coverLetter?.trim().startsWith('{') ? parseDrafts(app.coverLetter) : null;
    for (const it of drafts?.items || []) {
      if (!it.edited || it.kind !== 'text' || !it.answer.trim() || it.id === 'cover_letter' || COMPANY_SPECIFIC.test(it.label)) continue;
      const key = questionKey(it.label, app.company);
      if (key && !out.has(key)) out.set(key, { question: it.label, answer: it.answer.trim().slice(0, 600) });
    }
  }
  return out;
}

/** Saved answers for this form's questions, by question id. */
export function savedFor(questions: FormQuestion[], company: string, saved: Map<string, SavedAnswer>): Array<SavedAnswer & { id: string }> {
  return questions
    .filter((q) => q.kind === 'text' && !COMPANY_SPECIFIC.test(q.label))
    .flatMap((q) => {
      const hit = saved.get(questionKey(q.label.replace('{company}', company), company));
      return hit ? [{ id: q.id, ...hit }] : [];
    });
}
