import { describe, expect, it } from 'vitest';
import { parseCareersPage } from './careers';

describe('careers page check', () => {
  it('reads every JobPosting in the JSON-LD, ItemList included', () => {
    const ld = { '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: [
      { '@type': 'ListItem', item: { '@type': 'JobPosting', title: 'Frontend Developer (m/w/d)', url: '/karriere/frontend-developer', description: '<p>React and TypeScript in Vienna.</p>', hiringOrganization: { name: 'Acme GmbH' }, jobLocation: { address: { addressLocality: 'Wien', addressCountry: 'AT' } } } },
      { '@type': 'ListItem', item: { '@type': 'JobPosting', title: 'Product Designer', url: 'https://acme.at/karriere/designer', description: 'Figma.' } },
    ] };
    const jobs = parseCareersPage(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`, 'https://acme.at/karriere', 'Acme');
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ title: 'Frontend Developer (m/w/d)', company: 'Acme GmbH', url: 'https://acme.at/karriere/frontend-developer' });
    expect(jobs[0].location).toContain('Wien');
    expect(jobs[0].externalId).toMatch(/^careers:[0-9a-f]{16}$/);
  });
  it('without JSON-LD, keeps same-site links that look like single job ads', () => {
    const html = `<a href="/karriere/frontend-developer-wien">Frontend Developer (w/m/d)</a>
      <a href="/karriere/frontend-developer-wien#apply">Frontend Developer (w/m/d)</a>
      <a href="/karriere">Alle Jobs</a>
      <a href="/karriere/initiativ">Initiativbewerbung</a>
      <a href="/news/2026/office">Our new office in Vienna</a>
      <a href="https://other.com/jobs/123">Backend Engineer</a>
      <a href="https://jobs.acme.at/stellen/senior-backend-engineer">Senior Backend Engineer</a>`;
    const jobs = parseCareersPage(html, 'https://www.acme.at/karriere', 'Acme');
    expect(jobs.map((j) => j.title)).toEqual(['Frontend Developer (w/m/d)', 'Senior Backend Engineer']);
    expect(jobs[0].url).toBe('https://www.acme.at/karriere/frontend-developer-wien');
  });
  it('reads a Haufe Umantis portal list (FFG: karriere.ffg.at/Jobs/1), not the marketing page that links to it', () => {
    const portal = `<table class="table-as-list" role="table" aria-label="Liste Stellenübersicht"><tbody>
      <tr class="table-as-list__contentrow1"><td><ul class="table-cell-content">
        <li><h3 class="table-as-list__subtitle"><a href="/Vacancies/328/Description/1" class="HSTableLinkSubTitle" aria-label="Programmmanager:in Industriekooperationen">Programmmanager:in Industriekooperationen</a><br></h3></li>
        <li><a href="/Vacancies/328/Application/CheckLogin/1">Jetzt bewerben</a></li></ul></td></tr>
      <tr class="table-as-list__contentrow2"><td><ul class="table-cell-content">
        <li><h3 class="table-as-list__subtitle"><a href="/Vacancies/341/Description/1" class="HSTableLinkSubTitle">Softwareentwickler:in Webanwendungen (w/m/d)</a></h3></li></ul></td></tr>
      </tbody></table><a href="/Vacancies/Register/CheckLogin/1">Initiativbewerbung</a>`;
    const jobs = parseCareersPage(portal, 'https://karriere.ffg.at/Jobs/1?lang=ger', 'FFG');
    expect(jobs.map((j) => [j.title, j.url])).toEqual([
      ['Programmmanager:in Industriekooperationen', 'https://karriere.ffg.at/Vacancies/328/Description/1'],
      ['Softwareentwickler:in Webanwendungen (w/m/d)', 'https://karriere.ffg.at/Vacancies/341/Description/1'],
    ]);
    // www.ffg.at/karriere only has topic pages and a button to the portal: no single job ads to read.
    const marketing = `<a href="/jobs-karriere/gutachter-in">Gutachter:in</a><a href="#offene-stellen">Offene Stellen</a>
      <a href="https://karriere.ffg.at/Jobs">Zu den offenen Stellen</a>`;
    expect(parseCareersPage(marketing, 'https://www.ffg.at/karriere', 'FFG')).toEqual([]);
  });
});
