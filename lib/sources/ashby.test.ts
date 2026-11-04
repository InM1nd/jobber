import { describe, expect, it } from 'vitest';
import { parseAshbyJobs } from './ashby';

const remoteFixture = {
  id: 'flex-job', title: 'Product Engineer', location: 'Paris', isRemote: true,
  address: { postalAddress: { addressCountry: 'France' } },
  secondaryLocations: [
    { location: 'Vienna', address: { postalAddress: { addressCountry: 'Austria' } } },
    { location: 'Lyon', address: { postalAddress: { addressCountry: 'France' } } },
  ],
  descriptionHtml: '<p>Work from anywhere. Experience with React, TypeScript, Python, FastAPI, or similar technologies.</p>',
};

describe('Ashby remote locations', () => {
  it('deduplicates countries across primary and secondary locations', () => {
    expect(parseAshbyJobs({ jobs: [remoteFixture] }, 'The-Flex')[0]).toMatchObject({ location: 'Remote (France, Austria)', remote: true });
  });
  it('uses anywhere at 15 countries, counting countries rather than offices', () => {
    const secondaryLocations = Array.from({ length: 14 }, (_, i) => ({ address: { postalAddress: { addressCountry: `Country ${i}` } } }));
    expect(parseAshbyJobs({ jobs: [{ ...remoteFixture, secondaryLocations }] }, 'Flex')[0].location).toBe('Remote (anywhere)');
    expect(parseAshbyJobs({ jobs: [{ ...remoteFixture, secondaryLocations: secondaryLocations.slice(1) }] }, 'Flex')[0].location).not.toContain('anywhere');
  });
  it('leaves on-site primary offices and missing country data alone', () => {
    expect(parseAshbyJobs({ jobs: [{ ...remoteFixture, isRemote: false }] }, 'Flex')[0].location).toBe('Paris');
    expect(parseAshbyJobs({ jobs: [{ id: '1', location: 'Office', isRemote: true }] }, 'Flex')[0].location).toBe('Office');
    expect(parseAshbyJobs({ jobs: [{ ...remoteFixture, secondaryLocations: [] }] }, 'Flex')[0].location).toBe('Paris');
  });
});
