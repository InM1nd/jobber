import { describe, expect, it } from 'vitest';
import { adPay } from './salary';

describe('pay from the ad text', () => {
  it('reads the Austrian KV minimum as a yearly floor (monthly × 14)', () => {
    expect(adPay('Für diese Position gilt ein KV-Mindestgehalt von € 3.500,00 brutto pro Monat auf Vollzeitbasis. Eine Überzahlung ist je nach Qualifikation möglich.'))
      .toEqual({ min: 49_000, monthly: true, floor: true });
    expect(adPay('The minimum salary according to the collective agreement is EUR 4.200,- gross per month; we are willing to overpay.'))
      .toEqual({ min: 58_800, monthly: true, floor: true });
  });

  it('reads ranges and yearly figures as stated', () => {
    expect(adPay('Jahresbruttogehalt: 55.000 - 65.000 € je nach Erfahrung')).toEqual({ min: 55_000, max: 65_000, monthly: false, floor: false });
    expect(adPay('Salary: €60k–75k gross per year')).toEqual({ min: 60_000, max: 75_000, monthly: false, floor: false });
    expect(adPay('Gehalt ab EUR 3.800 brutto monatlich (14x)')).toEqual({ min: 53_200, monthly: true, floor: false });
  });

  it('ignores amounts that are not pay', () => {
    expect(adPay('We raised €12.000.000 in our Series A.')).toBeNull();
    expect(adPay('Klimaticket worth € 1.095 and a € 500 learning budget.')).toBeNull();
    expect(adPay(null)).toBeNull();
  });
});
