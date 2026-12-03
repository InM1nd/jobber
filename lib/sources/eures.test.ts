import { describe, expect, it } from 'vitest';
import { euresBody, euresCountry, euresLocation, euresWords, parseEures } from './eures';
import { viaOf } from './via';

// Trimmed from a live reply of the public search (2026-12-03).
const reply = {
  numberRecords: 2,
  jvs: [
    {
      title: 'Senior Frontend Developer - React &amp; Accessibility (m/w/d)',
      description: '<p>Wir suchen: 1 Frontend Developer</p><p>Standort: Wien (Hybrid)</p><p>F&amp;E in Wien</p>',
      id: 'MTczNTAyMDMgNDM',
      creationDate: 1789155902686,
      locationMap: { AT: ['AT130'] },
      employer: { name: 'WIScool' },
    },
    { title: 'Softwareentwickler (m/w/d)', description: 'x', id: 'abc', creationDate: 1789155902686, locationMap: { AT: [null] }, employer: null },
    { title: 'Frontend Developer (m/w/d)', id: 'def', locationMap: { AT: ['AT130'] }, employer: { name: 'siehe Beschreibung' } },
    { title: 'no id' },
  ],
};

describe('EURES', () => {
  it('maps vacancies with location, credit and a details link', () => {
    const jobs = parseEures(reply);
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      externalId: 'eures:MTczNTAyMDMgNDM',
      company: 'WIScool',
      title: 'Senior Frontend Developer - React & Accessibility (m/w/d)',
      location: 'Wien, Austria',
      remote: false,
      url: 'https://europa.eu/eures/portal/jv-se/jv-details/MTczNTAyMDMgNDM?lang=en',
    });
    expect(jobs[0].description).toContain('Standort: Wien (Hybrid)');
    expect(viaOf(jobs[0].description)).toBe('EURES');
    expect(jobs[1]).toMatchObject({ company: 'Unknown', location: 'Austria' });
    expect(jobs[2].company).toBe('Unknown');
    expect(parseEures({})).toEqual([]);
  });
  it('names regions by their NUTS-2 prefix, so new NUTS-3 codes still map', () => {
    expect(euresLocation({ AT: ['AT130', 'AT131'] })).toBe('Wien, Austria');
    expect(euresLocation({ AT: ['AT221'], DE: ['DE300'] })).toBe('Steiermark, Austria; Germany');
  });
  it('knows EURES countries by English, German name or code', () => {
    expect(euresCountry('Austria')).toBe('at');
    expect(euresCountry('Österreich')).toBe('at');
    expect(euresCountry('DE')).toBe('de');
    expect(euresCountry('Switzerland')).toBe('ch');
    expect(euresCountry('United States')).toBeNull();
    expect(euresCountry('')).toBeNull();
  });
  it('sends one OR keyword on titles, filtered by country', () => {
    expect(euresWords(['Frontend Developer', 'React developer', 'full-stack'])).toEqual(['frontend', 'developer', 'react', 'full-stack', 'fullstack']);
    expect(euresWords(['product engineer', 'design engineer', 'full stack'])).toEqual(['fullstack', 'full-stack']);
    const body = euresBody(['frontend', 'react'], 'at', 2);
    expect(body).toMatchObject({ page: 2, locationCodes: ['at'], keywords: [{ keyword: 'frontend react', specificSearchCode: 'TITLE' }] });
  });
});
