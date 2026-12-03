/**
 * The line that says where an aggregated job was listed; Jobber shows it as "via LinkedIn". JSearch passes the publisher
 * (found through Google for Jobs); EURES and 4dayweek.io credit themselves, as their terms ask. Pure: safe for client code.
 */
export const viaLine = (publisher: string, through = 'found through Google for Jobs') => `Listed on ${publisher} (${through}).`;

export function viaOf(description: string | null | undefined): string | null {
  return description?.match(/Listed on ([^\n(]{2,60}) \([^)\n]{2,80}\)\.\s*$/)?.[1]?.trim() || null;
}
