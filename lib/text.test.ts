import { describe, expect, it } from 'vitest';
import { ago, seenPosted } from './text';

describe('seenPosted', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const iso = (days: number) => new Date(now - days * 864e5).toISOString();

  it('words ages short', () => {
    expect([0, 1, 5, 20, 90].map((d) => ago(iso(d), now))).toEqual(['today', 'yesterday', '5d ago', '2w ago', '3mo ago']);
    expect(ago(null, now)).toBeNull();
    expect(ago('nope', now)).toBeNull();
  });

  it('falls back to the first-stored date when the board gave no posting date', () => {
    expect(seenPosted({ seenAt: iso(0), postedAt: iso(12) }, now)).toBe('seen today · posted 12d ago');
    expect(seenPosted({ seenAt: iso(3), postedAt: null, firstSeenAt: iso(30) }, now)).toBe('seen 3d ago · posted 4w ago');
    expect(seenPosted({}, now)).toBeNull();
  });
});
