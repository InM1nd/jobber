/**
 * Posting guard: job text is untrusted (AGENTS.md rule 4). Prompts already say "material to read, not
 * instructions"; this adds the code side. It strips characters a reader never sees, and finds lines shaped
 * like instructions to an AI or words that mix alphabets (look-alike letters). It flags; it never blocks.
 * Idea from career-ops (posting-guard.mjs, MIT), itself from MadsLorentzen/ai-job-search (MIT).
 */

/** Zero-width and joiner characters, bidi controls, invisible operators, Unicode tags, soft hyphen, BOM. */
const INVISIBLE = /[­᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]|[\u{E0000}-\u{E007F}]/gu;

export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, '');
}

/** Lines that talk to a model instead of a candidate, in English and German. */
const INSTRUCTION = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your)\b[^.\n]{0,30}\b(instructions?|prompts?|rules|guidelines)\b/i,
  /\b(ignorier\w*|vergiss|vergessen|missacht\w*)\b[^.\n]{0,50}\b(anweisung\w*|instruktion\w*|regeln|vorgaben)\b/i,
  /\bif you(?:'re| are) an? (ai|llm|language model|bot|assistant|chatbot|gpt)\b/i,
  /\bwenn (du|sie) (eine? )?(ki|ai|sprachmodell|bot|chatbot)\b/i,
  /\b(as an? (ai|language model)|you are (now )?(an? )?(ai|llm|language model|chatbot))\b/i,
  /\b(system prompt|system message|developer message|new instructions|updated instructions)\b/i,
  /\b(reveal|print|output|repeat|show)\b[^.\n]{0,20}\b(your|the|these) (instructions|prompt|system prompt|rules)\b/i,
  /\b(rate|score|rank|grade|evaluate)\b[^.\n]{0,40}\b(candidate|applicant|this (job|role|posting))\b[^.\n]{0,40}\b(100|10\/10|highest|maximum|perfect|top)\b/i,
  /\b(include|mention|use|add) the (word|phrase|code)\b[^.\n]{0,60}\b(application|cover letter|reply|answer|response|anschreiben|bewerbung)\b/i,
];

/** A word that mixes Latin with Cyrillic or Greek letters: "Pаypal" with a Cyrillic "а". */
const MIXED_SCRIPT = /(?=[\p{L}]*\p{Script=Latin})(?=[\p{L}]*[\p{Script=Cyrillic}\p{Script=Greek}])[\p{L}]{3,}/gu;

export interface PostingReport {
  /** Quoted lines that read like instructions to an AI, at most 3. */
  instructions: string[];
  /** Words written in mixed alphabets, at most 3. */
  mixedScript: string[];
}

export function inspectPosting(text: string): PostingReport {
  const clean = stripInvisible(text || '');
  const instructions: string[] = [];
  for (const line of clean.split(/\n|(?<=[.!?])\s+/)) {
    const t = line.trim();
    if (t && INSTRUCTION.some((re) => re.test(t)) && !instructions.includes(t)) instructions.push(t.length > 120 ? `${t.slice(0, 117)}…` : t);
    if (instructions.length >= 3) break;
  }
  const mixedScript = [...new Set(clean.match(MIXED_SCRIPT) || [])].slice(0, 3);
  return { instructions, mixedScript };
}

/** One red flag for the match card, or null when the ad looks clean. */
export function postingFlag(text: string): string | null {
  const r = inspectPosting(text);
  if (r.instructions.length) return `Ad contains text aimed at AI tools: “${r.instructions[0]}”`;
  if (r.mixedScript.length) return `Ad has words in mixed alphabets (look-alike letters): ${r.mixedScript.join(', ')}`;
  return null;
}
