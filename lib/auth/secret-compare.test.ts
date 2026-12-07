import { afterEach, describe, expect, it } from 'vitest';
import { bearerMatches, cronAuthorized } from './secret-compare';

const req = (auth?: string) => new Request('https://x.test/api/cron/x', { headers: auth ? { authorization: auth } : {} });
afterEach(() => { delete process.env.CRON_SECRET; });

describe('bearerMatches', () => {
  it('accepts only the exact secret', () => {
    expect(bearerMatches('Bearer s3cret-s3cret-s3cret', 's3cret-s3cret-s3cret')).toBe(true);
    expect(bearerMatches('Bearer s3cret-s3cret-s3creX', 's3cret-s3cret-s3cret')).toBe(false);
    expect(bearerMatches('s3cret-s3cret-s3cret', 's3cret-s3cret-s3cret')).toBe(false);
    expect(bearerMatches(null, 's3cret-s3cret-s3cret')).toBe(false);
  });

  it('fails closed when the secret is unset or too short', () => {
    expect(bearerMatches('Bearer undefined', undefined)).toBe(false);
    expect(bearerMatches('Bearer ', '')).toBe(false);
    expect(bearerMatches('Bearer short', 'short')).toBe(false);
  });
});

describe('cronAuthorized', () => {
  it('denies "Bearer undefined" when CRON_SECRET is missing', () => {
    expect(cronAuthorized(req('Bearer undefined'))).toBe(false);
  });
  it('accepts the configured secret', () => {
    process.env.CRON_SECRET = 'a'.repeat(32);
    expect(cronAuthorized(req(`Bearer ${'a'.repeat(32)}`))).toBe(true);
    expect(cronAuthorized(req())).toBe(false);
  });
});
