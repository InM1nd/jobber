/** ECB reference rates, 2026-11-04: units of currency per EUR.
 * Static scoring estimates, not live exchange rates.
 * Source: https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml
 */
const PER_EUR: Record<string, number> = { EUR: 1, USD: 1.1267, GBP: 0.8346, CHF: 0.9188 };

/** Legacy jobs without currency retain their EUR assumption; unknown currencies stay neutral. */
export function salaryInEur(amount: number, currency?: string | null): number | null {
  const rate = PER_EUR[currency?.trim().toUpperCase() || 'EUR'];
  return rate ? amount / rate : null;
}
