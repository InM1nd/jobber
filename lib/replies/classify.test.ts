import { describe, expect, it } from 'vitest';
import { holdsStatus, ID_SIGN, nextActionFor, noteLine, readReply, scamSignals, statusFor } from './classify';
import { replyMessage } from '@/lib/telegram/bot';

const apps = [
  { id: 'a1', company: 'Acme GmbH', role: 'Frontend Engineer', status: 'applied' },
  { id: 'a2', company: 'Bitpanda', role: 'Senior Frontend Engineer', status: 'applied' },
  { id: 'a3', company: 'Bitpanda', role: 'Product Designer', status: 'to_apply' },
];

describe('employer replies', () => {
  it('code decides the status change', () => {
    expect(statusFor('rejection', 'applied')).toBe('rejected');
    expect(statusFor('interview', 'applied')).toBe('interview');
    expect(statusFor('interview', 'offer')).toBeNull();
    expect(statusFor('acknowledgement', 'to_apply')).toBe('applied');
    expect(statusFor('acknowledgement', 'interview')).toBeNull();
    expect(statusFor('other', 'applied')).toBeNull();
  });

  it('trusts the model’s application id only when the company agrees, else matches in code', () => {
    expect(readReply({ kind: 'interview', company: 'Acme', applicationId: 'a1' }, apps).applicationId).toBe('a1');
    expect(readReply({ kind: 'interview', company: 'Acme', applicationId: 'a2' }, apps).applicationId).toBe('a1');
    expect(readReply({ kind: 'rejection', company: 'Bitpanda', role: 'Product Designer', applicationId: 'zzz' }, apps).applicationId).toBe('a3');
    expect(readReply({ kind: 'rejection', company: 'Bitpanda' }, apps).applicationId).toBeNull(); // two Bitpanda roles: ambiguous
    expect(readReply({ kind: 'nonsense' }, apps).kind).toBe('other');
  });

  it('keeps an interview time only for interviews and only when it parses', () => {
    expect(readReply({ kind: 'interview', interviewAt: '2026-11-04T14:00:00+01:00' }, apps).interviewAt).toBe('2026-11-04T14:00:00+01:00');
    expect(readReply({ kind: 'interview', interviewAt: 'next Tuesday' }, apps).interviewAt).toBeNull();
    expect(readReply({ kind: 'question', interviewAt: '2026-11-04T14:00:00+01:00' }, apps).interviewAt).toBeNull();
  });

  it('writes the note, next action and bot message', () => {
    const r = { kind: 'interview' as const, summary: 'Invites you to a call.', questions: ['Notice period?'], interviewAt: null, company: 'Acme', role: null, applicationId: 'a1', draft: 'Hi,\n\nThanks!', unverified: ['Monday'], scam: [] as string[] };
    expect(noteLine(r, new Date('2026-10-28T10:00:00Z'))).toBe('[2026-10-28] Interview invite: Invites you to a call.');
    expect(nextActionFor(r)).toBe('Reply with times for the interview');
    const msg = replyMessage({ reading: r, application: { id: 'a1', company: 'Acme GmbH', role: 'Frontend Engineer' }, previousStatus: 'applied', newStatus: 'interview' });
    expect(msg).toContain('Tracker: Applied → Interview');
    expect(msg).toContain('Check before sending: Monday');
  });

  it('spots scam warning signs and stays quiet on normal replies', () => {
    const fake = 'From: HR Team <hiring.acme@gmail.com>\nCongratulations, you have been hired without an interview! Please buy the starter kit laptop via the vendor and pay the training fee. Contact our manager on WhatsApp.';
    expect(scamSignals(fake)).toEqual([
      'Asks you to pay for training, equipment or a check',
      'Offers the job without an interview',
      'Moves the talk to a chat app',
      'Sent from a free email address, not a company domain',
    ]);
    const real = 'From: Anna Berger <anna.berger@acme.at>\nThank you for your application. We would like to invite you to a 45-minute video call next week. Could you share your notice period and salary expectations?';
    expect(scamSignals(real)).toEqual([]);
    // Payroll asks for an IBAN after the contract: a warning, but the status still moves.
    expect(holdsStatus(scamSignals('Welcome aboard! For payroll please send your IBAN and a passport copy.'))).toBe(false);
    expect(holdsStatus([ID_SIGN, 'Moves the talk to a chat app'])).toBe(true);
    const r = { kind: 'offer' as const, summary: 'Offers the job.', questions: [], interviewAt: null, company: null, role: null, applicationId: null, draft: '', unverified: [], scam: ['Offers the job without an interview'] };
    expect(noteLine(r, new Date('2026-10-28T10:00:00Z'))).toBe('[2026-10-28] Offer: Offers the job. [possible scam: Offers the job without an interview]');
    expect(replyMessage({ reading: r, application: null, previousStatus: null, newStatus: null })).toContain('Possible scam');
  });
});
