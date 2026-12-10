import { describe, expect, it } from 'vitest';
import { clarityQuestions, roleClarity } from './role-clarity';

describe('role clarity', () => {
  it('asks before you commit when an ad leaves most points open', () => {
    const vague = 'Join our fast-growing team! You will support the development of our platform and participate in exciting projects. Other duties as assigned.';
    const r = roleClarity(vague);
    expect(r.askFirst).toBe(true);
    expect(r.softVerbs).toBe(3);
    expect(clarityQuestions(vague)[0]).toMatch(/report to/);
  });

  it('stays quiet on a clear ad, English or German', () => {
    const en = 'You will report to the Head of Engineering. You are responsible for our checkout and work closely with design and product in two-week sprints. In your first 90 days you ship the new payment flow.';
    expect(roleClarity(en).missing).toEqual([]);
    const de = 'Du berichtest direkt an die Teamleitung. Du verantwortest das Frontend, arbeitest eng mit Design und Produkt und lieferst in zweiwöchigen Sprints. In den ersten drei Monaten setzt du den neuen Checkout um.';
    expect(roleClarity(de).missing.map((p) => p.id)).toEqual([]);
    expect(clarityQuestions(de)).toEqual([]);
  });
});
