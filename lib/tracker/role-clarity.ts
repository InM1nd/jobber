/**
 * Role clarity: does the ad say who you report to, what you own, what you deliver, how success is measured,
 * who you work with and at what pace? Keyword matching in English and German, no AI. When three or more are
 * missing, the match page lists questions to ask before an interview, and the prep pack builds on them.
 * Advisory only: it never touches the score. Idea from career-ops role-clarity.mjs (MIT), with German patterns added.
 */

export interface ClarityPoint {
  id: 'supervisor' | 'scope' | 'deliverables' | 'success' | 'coordination' | 'cadence';
  label: string;
  question: string;
  test: RegExp;
}

export const CLARITY_POINTS: ClarityPoint[] = [
  {
    id: 'supervisor',
    label: 'Who you report to',
    question: 'Who would this role report to, and in which team or department?',
    test: /\b(report(s|ing)? (directly )?to|line manager|hiring manager|head of|led by|berichte\w* (direkt )?an|direkt an (den|die)|führungskraft|teamleit\w*|vorgesetzt\w*)\b/i,
  },
  {
    id: 'scope',
    label: 'What you own',
    question: 'What does this role own end to end, and what is owned by someone else?',
    test: /\b(responsible for|accountable for|you will (own|lead|drive|build|design|develop|run)|ownership of|you own|end[- ]to[- ]end|verantwortlich für|verantwortung für|du (verantwortest|übernimmst|leitest|entwickelst)|sie (verantworten|übernehmen)|eigenverantwortlich)\b/i,
  },
  {
    id: 'deliverables',
    label: 'What you deliver',
    question: 'What would the first concrete deliverables be, and by when?',
    test: /\b(deliver(ables?|ing)?|ship(ping)?|launch(ing)?|roadmap|first (project|milestone)|lieferst|liefern|umsetzung von|ergebnisse|meilenstein\w*)\b/i,
  },
  {
    id: 'success',
    label: 'How success is measured',
    question: 'How is success measured in the first 3 to 6 months, and who judges it?',
    test: /\b(first (30|60|90) days|in (your )?first (3|6|three|six) months|within (3|6|three|six) months|success (looks like|means|is measured)|kpis?|okrs?|metrics?|in den ersten (\d+|drei|sechs) monaten|erfolg (misst|bedeutet|ist)|kennzahlen)\b/i,
  },
  {
    id: 'coordination',
    label: 'Who you work with',
    question: 'Which teams or people does this role work with day to day?',
    test: /\b(work(ing)? closely with|collaborat\w+ with|partner(ing)? with|cross[- ]functional|alongside (our|the)|together with (our|the)|zusammenarbeit mit|eng mit|arbeitest (eng )?mit|schnittstelle zu|interdisziplin\w*|team aus)\b/i,
  },
  {
    id: 'cadence',
    label: 'At what pace',
    question: 'What is the delivery rhythm (sprints, releases), and which deadlines are already fixed?',
    test: /\b(sprints?|scrum|kanban|release (cycle|cadence|train)|weekly|bi-?weekly|daily stand-?up|continuous (delivery|deployment)|wöchentlich\w*|zweiwöchig\w*|release-?zyklus)\b/i,
  },
];

/** Wording that names a duty without committing to what the person will own. */
const SOFT_VERBS = /\b(participat\w+ in|support(s|ing)? (the|our)|assist(s|ing)? (with|in)|help(s|ing)? (with|our)|contribut\w+ to|involved in|exposure to|other duties as assigned|as needed|unterstütz\w+ (bei|das|die|den|unser\w*)|mitwirk\w+|mitarbeit (bei|an)|wirkst mit|nach bedarf)\b/gi;

export const MISSING_THRESHOLD = 3;

export interface RoleClarity {
  missing: ClarityPoint[];
  softVerbs: number;
  /** Three or more points missing: ask before spending an interview on it. */
  askFirst: boolean;
}

export function roleClarity(description: string): RoleClarity {
  const text = description || '';
  const missing = CLARITY_POINTS.filter((p) => !p.test.test(text));
  return { missing, softVerbs: (text.match(SOFT_VERBS) || []).length, askFirst: missing.length >= MISSING_THRESHOLD };
}

/** Questions for the recruiter or the interview, one per missing point; [] when the ad is clear enough. */
export function clarityQuestions(description: string): string[] {
  const r = roleClarity(description);
  return r.askFirst ? r.missing.map((p) => p.question) : [];
}
