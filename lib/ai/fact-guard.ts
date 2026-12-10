/**
 * Fact guard: after the AI writes a letter or form answers, the names, numbers, years and
 * credentials in the text are checked against what backs them (CVs, "Facts about me",
 * the job post, tracker notes). Anything not found is shown as "check this".
 * Pure code, no AI call. Tuned to stay quiet about what is legitimately there.
 * Idea from AienTech/dossier (fact-guard), written for Jobber.
 */

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
};

const SKIP_WORDS = new Set([
  'i', "i'm", 'i’m', "i've", 'i’ve', "i'd", 'i’d', "i'll", 'i’ll', 'ok',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'subject', 'best', 'regards', 'hi', 'hello', 'dear', 'thanks', 'thank',
  'yes', 'no', 'n/a',
]);

/** Credentials said in words rather than as an acronym. */
const CREDENTIAL = /\b(certified|certification|certificate|licensed|accredited|chartered)\b/gi;

/** A number as people write it: "4,000+", "4 000", "120k", "30%", "2.5", "12". */
const NUMBER = /(?<![\p{L}\p{N}])(\d{1,3}(?:[,.   ]\d{3})+|\d+(?:[.,]\d+)?)\s*(k|m)?%?(?![\p{L}\p{N}])/giu;

const URL = /\bhttps?:\/\/[^\s)\]]+|\b(?:www\.)?[a-z0-9-]+\.(?:com|io|dev|app|at|de|ai|co|net|org|me)(?:\/[^\s)\]]*)?/gi;

/** "[fill in: …]" and "[check: …]" are the model admitting a gap: not claims. */
const PLACEHOLDER = /\[(?:fill in|check)[^\]]*\]/gi;

function numberValue(digits: string, suffix: string | undefined): number {
  const thousands = /^\d{1,3}(?:[,.   ]\d{3})+$/.test(digits);
  const value = thousands ? Number(digits.replace(/[^\d]/g, '')) : Number(digits.replace(',', '.'));
  const scale = suffix?.toLowerCase() === 'k' ? 1_000 : suffix?.toLowerCase() === 'm' ? 1_000_000 : 1;
  return value * scale;
}

function numbersIn(text: string): { raw: string; value: number }[] {
  const found = [...text.matchAll(NUMBER)].map((m) => ({ raw: m[0].trim(), value: numberValue(m[1], m[2]) }));
  for (const m of text.matchAll(/\b([a-z]+)\b/gi)) {
    const value = NUMBER_WORDS[m[1].toLowerCase()];
    if (value !== undefined) found.push({ raw: m[1], value });
  }
  return found;
}

const urlKey = (url: string) => url.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/.,;:!?]+$/, '');

/** Everything a claim may be backed by. */
export type FactSources = { text: string; words: Set<string>; numbers: Set<number> };

export function factSources(parts: Array<string | null | undefined | false>): FactSources {
  const text = parts.filter(Boolean).join('\n').toLowerCase();
  return {
    text,
    words: new Set(text.match(/[\p{L}\p{N}][\p{L}\p{N}&'’.+#-]*/gu)?.map((w) => w.replace(/[.'’]+$/, '')) ?? []),
    numbers: new Set(numbersIn(text).map((n) => n.value)),
  };
}

/** Where sentences start: capitals there are grammar, not names. */
function sentenceStarts(text: string): Set<number> {
  const starts = new Set<number>([0]);
  for (const m of text.matchAll(/(?:[.!?:;]["”’)]?\s+|\n)\s*(?:[-*•·]\s+)?(?=\S)/g)) starts.add(m.index + m[0].length);
  return starts;
}

/** German capitalises every noun, so in German text only acronyms count as names. */
function looksGerman(text: string): boolean {
  const hits = text.match(/\b(und|ich|die|der|das|mit|für|nicht|Sie|Ihre[nm]?)\b/g)?.length ?? 0;
  return hits >= 4;
}

/**
 * What in `text` the sources don't back: names and acronyms, numbers (years, percentages,
 * money), links and credentials. In order, once each.
 */
export function unverifiedFacts(input: string, sources: FactSources): string[] {
  const flags: string[] = [];
  const flag = (value: string) => { if (!flags.includes(value)) flags.push(value); };

  let text = input.replace(PLACEHOLDER, ' ');

  // Links first, whole: their pieces aren't names or numbers.
  for (const m of text.matchAll(URL)) {
    const key = urlKey(m[0]);
    if (!sources.text.includes(key)) flag(m[0].replace(/[.,;:!?]+$/, ''));
  }
  text = text.replace(URL, ' ');

  // Names: capitalised words that don't start a sentence, and acronyms anywhere.
  const german = looksGerman(text);
  const starts = sentenceStarts(text);
  for (const m of text.matchAll(/[\p{Lu}][\p{L}\p{N}&'’+#-]*/gu)) {
    const word = m[0].replace(/['’]s$/, '').replace(/[-'’]+$/, '');
    const lower = word.toLowerCase();
    const acronym = (word.match(/\p{Lu}/gu)?.length ?? 0) >= 2;
    if (!acronym && (german || starts.has(m.index))) continue;
    if (SKIP_WORDS.has(lower)) continue;
    // Short words only as whole words: "AI" must not pass because "maintain" is there.
    if (sources.words.has(lower) || (lower.length >= 4 && sources.text.includes(lower))) continue;
    flag(word);
  }

  // Numbers, however they're formatted.
  for (const n of numbersIn(text)) {
    if (sources.numbers.has(n.value)) continue;
    // "one of the…", "two weeks" aren't claims worth checking.
    if (/^[a-z]+$/i.test(n.raw) && n.value <= 2) continue;
    flag(n.raw);
  }

  for (const m of text.matchAll(CREDENTIAL)) {
    if (!sources.text.includes(m[1].toLowerCase().slice(0, 7))) flag(m[1]);
  }
  for (const f of inflatedClaims(text, sources)) flag(f);
  for (const f of upgradedTitles(text, sources)) flag(f);
  return flags;
}

/** Verbs that claim ownership, and verbs that claim a part. "contributed to X" in the CV must not become "led X". */
const STRONG_VERB = /\b(led|lead|leading|headed|owned|architected|spearheaded|directed|managed|founded|built|created|designed|launched|drove|established|initiated)\b/gi;
const WEAK_VERB = /\b(contribut\w*|help(?:ed|ing)?|support(?:ed|ing)?|assist(?:ed|ing)?|participat\w*|involved|worked on|used|using|was part of|took part)\b/i;
const STOP = new Set(['with', 'from', 'into', 'that', 'this', 'their', 'there', 'which', 'while', 'about', 'across', 'over', 'team', 'teams', 'company', 'work', 'project', 'projects', 'new', 'our', 'the', 'and', 'for']);

const contentWords = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}+#.]{4,}/gu) || []).filter((w) => !STOP.has(w));

/**
 * A strong verb in the text where the sources tell the same thing with a weak one: "led the migration" when
 * the CV says "contributed to the migration". Flags "led … (sources: contributed)". Idea from career-ops
 * verify-cv-facts.mjs (scopeInflationClaims, delegatedAuthorshipClaims, MIT).
 */
export function inflatedClaims(text: string, sources: FactSources): string[] {
  const out: string[] = [];
  const said = sources.text.split(/[.!?;\n]+/).filter((l) => WEAK_VERB.test(l));
  if (!said.length) return out;
  for (const m of text.matchAll(STRONG_VERB)) {
    const object = contentWords(text.slice(m.index + m[0].length, m.index + m[0].length + 80)).slice(0, 5);
    if (object.length < 2) continue;
    const verb = m[0].toLowerCase();
    const hit = said.find((l) => object.filter((w) => l.includes(w)).length >= 2 && !new RegExp(`\\b${verb}\\b`).test(l));
    if (!hit) continue;
    // Backed elsewhere with the same strong verb: fine.
    if (sources.text.split(/[.!?;\n]+/).some((l) => new RegExp(`\\b${verb}\\b`).test(l) && object.filter((w) => l.includes(w)).length >= 2)) continue;
    out.push(`${verb} ${object.slice(0, 2).join(' ')} (sources: ${hit.match(WEAK_VERB)![0]})`);
  }
  return out;
}

const LEVEL_TITLE = /\b(Senior|Lead|Principal|Staff|Head of|Chief|Director of)\s+([\p{L}+#./-]+(?:\s+[\p{L}+#./-]+){0,2}?)\s+(Engineer|Developer|Designer|Manager|Architect|Scientist|Analyst|Consultant|Specialist|Owner|Lead|Engineering|Design|Product|Development)\b/gu;

/**
 * Job titles with a level word ("Senior Frontend Engineer") that no source names: a tailored CV or letter must
 * not upgrade a title. Idea from career-ops cv-title-check.mjs (MIT).
 */
export function upgradedTitles(text: string, sources: FactSources): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(LEVEL_TITLE)) {
    if (!sources.text.includes(m[0].toLowerCase()) && !out.includes(m[0])) out.push(m[0]);
  }
  return out;
}
