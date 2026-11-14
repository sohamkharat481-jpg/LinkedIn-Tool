import test from 'node:test';
import assert from 'node:assert/strict';
import { InstagramDiscoveryService } from '../src/server/instagramDiscoveryService';
import { mergeEnrichmentIntoLead } from '../src/server/leadEnrichmentService';
import { WikidataLeadProvider } from '../src/services/leadProviders/WikidataLeadProvider';
import { normalizeLeadRecord } from '../src/services/leadNormalizer';
import {
  HEADERS,
  buildLeadExportRow,
  buildCsvContent,
  buildXlsxRows,
  exportLeadsToGoogleSheet
} from '../src/services/sheetsExport';
import { dbService } from '../src/services/storage';
import { LeadFilter, LeadRecord } from '../src/types';

test('1. Instagram extraction handles query strings, @handles, JSON-LD sameAs, rel=me, and rejects reserved paths', () => {
  const html = `
    <html>
      <head>
        <link rel="me" href="https://www.instagram.com/apex_consulting_hq/?hl=en" />
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Organization",
            "name": "Apex Consulting Group",
            "sameAs": [
              "https://www.instagram.com/apex_consulting_hq/?utm_source=web",
              "https://www.linkedin.com/company/apex-consulting-group"
            ]
          }
        </script>
      </head>
      <body>
        <a href="https://instagram.com/p/C9999999/">Post link</a>
        <a href="https://www.instagram.com/reel/R1234/">Reel link</a>
        <img src="https://instagram.com/static/icon.png" />
      </body>
    </html>
  `;

  const parsed = InstagramDiscoveryService.parseInstagramUsernameFromHtml(html);
  assert.ok(parsed);
  assert.equal(parsed?.username, 'apex_consulting_hq');

  const bundle = InstagramDiscoveryService.parseContactBundleFromHtml(html);
  assert.equal(bundle.username, 'apex_consulting_hq');
  assert.ok(bundle.otherSocialUrls?.includes('https://www.linkedin.com/company/apex-consulting-group'));
});

test('2. Instagram ownership verification assigns Verified on matched entity and Needs Review on ambiguous handles', () => {
  const matchedOwnership = InstagramDiscoveryService.verifyInstagramOwnership(
    'apex_consulting',
    [
      {
        username: 'apex_consulting',
        profileUrl: 'https://www.instagram.com/apex_consulting/',
        sourceKind: 'json-ld',
        contextText: 'JSON-LD sameAs'
      }
    ],
    {
      fullName: 'Elena Vance',
      companyName: 'Apex Consulting',
      businessWebsite: 'https://apexconsulting.io'
    },
    'https://apexconsulting.io'
  );
  assert.equal(matchedOwnership.status, 'Source Confirmed');
  assert.equal(matchedOwnership.associatedEntity, 'company');

  const ambiguousOwnership = InstagramDiscoveryService.verifyInstagramOwnership(
    'partner_one',
    [
      {
        username: 'partner_one',
        profileUrl: 'https://www.instagram.com/partner_one/',
        sourceKind: 'anchor',
        contextText: 'Partner One'
      },
      {
        username: 'random_brand',
        profileUrl: 'https://www.instagram.com/random_brand/',
        sourceKind: 'anchor',
        contextText: 'Sponsor'
      }
    ],
    {
      fullName: 'Elena Vance',
      companyName: 'Vance Advisory',
      businessWebsite: 'https://vanceadvisory.com'
    },
    'https://vanceadvisory.com'
  );
  assert.equal(ambiguousOwnership.status, 'Needs Review');
});

test('3. Email, phone, contact person, address, and social links extracted cleanly without fabricating placeholders', () => {
  const html = `
    <html>
      <head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Organization",
            "name": "Northstar Advisory LLC",
            "email": "contact@northstar-advisory.org",
            "telephone": "+1 (415) 555-0142",
            "founder": {
              "@type": "Person",
              "name": "Marcus Vance"
            },
            "address": {
              "@type": "PostalAddress",
              "streetAddress": "500 Market St, Suite 400",
              "addressLocality": "San Francisco",
              "addressRegion": "CA",
              "postalCode": "94105",
              "addressCountry": "United States"
            },
            "sameAs": [
              "https://www.instagram.com/northstar_advisory/",
              "https://www.linkedin.com/in/marcus-vance-advisory",
              "https://x.com/northstaradv"
            ]
          }
        </script>
      </head>
      <body>
        <p>Placeholder ignore: user@example.com or 94105</p>
        <a href="mailto:contact@northstar-advisory.org">Email Us</a>
        <a href="tel:+1 (415) 555-0142">Call Office</a>
      </body>
    </html>
  `;

  const bundle = InstagramDiscoveryService.parseContactBundleFromHtml(html);
  assert.equal(bundle.email, 'contact@northstar-advisory.org');
  assert.equal(bundle.phone, '+1 (415) 555-0142');
  assert.equal(bundle.contactPerson, 'Marcus Vance');
  assert.equal(bundle.city, 'San Francisco');
  assert.equal(bundle.country, 'United States');
  assert.match(bundle.address || '', /500 Market St, Suite 400/);
  assert.equal(bundle.linkedInUrl, 'https://www.linkedin.com/in/marcus-vance-advisory');
  assert.equal(bundle.username, 'northstar_advisory');
  assert.ok(bundle.otherSocialUrls?.includes('https://x.com/northstaradv'));
});

test('4. Labeled Contact Person & <address> HTML fallback extraction works without JSON-LD', () => {
  const html = `
    <html>
      <body>
        <section>
          <h2>Contact Information</h2>
          <p>Contact Person: Priya Sharma</p>
          <p>Email: priya@sharmalab.co</p>
          <p>Phone: +44 20 7946 0921</p>
          <address>22 Bishopsgate, London, United Kingdom</address>
        </section>
      </body>
    </html>
  `;

  const bundle = InstagramDiscoveryService.parseContactBundleFromHtml(html);
  assert.equal(bundle.contactPerson, 'Priya Sharma');
  assert.equal(bundle.email, 'priya@sharmalab.co');
  assert.equal(bundle.phone, '+44 20 7946 0921');
  assert.equal(bundle.address, '22 Bishopsgate, London, United Kingdom');
});

test('5. WikidataLeadProvider maps employer (P108) website, email, phone, Instagram, address, and socials', () => {
  const provider = new WikidataLeadProvider();
  const binding = {
    item: { value: 'http://www.wikidata.org/entity/Q5551234' },
    itemLabel: { value: 'Sophia Lindqvist' },
    itemDescription: { value: 'Swedish business executive' },
    occLabel: { value: 'chief executive officer' },
    countryLabel: { value: 'Sweden' },
    employerLabel: { value: 'Nordic Venture Partners' },
    employerWebsite: { value: 'https://nordicventures.se' },
    employerEmail: { value: 'mailto:hello@nordicventures.se' },
    employerPhone: { value: '+46 8 555 0190' },
    employerInstagram: { value: 'nordicventures_se' },
    employerLinkedin: { value: 'nordic-venture-partners' },
    employerAddress: { value: 'Kungsgatan 12, Stockholm' },
    employerHqLabel: { value: 'Stockholm' },
    employerTwitter: { value: 'nordicventures' }
  };

  const filters: LeadFilter = {
    jobTitles: ['CEO'],
    industry: [],
    country: 'Sweden',
    seniority: [],
    companySize: [],
    maxLeads: 10
  };

  const lead = (provider as any).toLead(binding, 'CEO', filters);
  assert.ok(lead);
  assert.equal(lead.companyName, 'Nordic Venture Partners');
  assert.equal(lead.businessWebsite, 'https://nordicventures.se');
  assert.equal(lead.businessEmail, 'hello@nordicventures.se');
  assert.equal(lead.businessPhone, '+46 8 555 0190');
  assert.equal(lead.businessAddress, 'Kungsgatan 12, Stockholm');
  assert.equal(lead.businessCity, 'Stockholm');
  assert.equal(lead.instagramUsername, 'nordicventures_se');
  assert.equal(lead.instagramProfileUrl, 'https://www.instagram.com/nordicventures_se/');
  assert.equal(lead.instagramVerificationStatus, 'Source Confirmed');
  assert.equal(lead.instagramSourceStatus, 'Source Confirmed');
  assert.equal(lead.instagramPlatformStatus, 'Not Checked');
  assert.equal(lead.instagramDiscoverySource, 'Wikidata Employer (P108/P2003)');
  assert.ok(lead.otherSocialUrls?.includes('https://www.linkedin.com/company/nordic-venture-partners'));
  assert.ok(lead.otherSocialUrls?.includes('https://x.com/nordicventures'));
  assert.equal(lead.contactVerificationStatus, 'Available');
});

test('6. mergeEnrichmentIntoLead & storage preserve prior verified data and persist full contact bundle', () => {
  const wsId = 'ws-enrichment-test';
  const clientId = 'client-enrichment-test';

  const initial: LeadRecord = {
    id: 'lead-enrich-1',
    organizationId: 'org-1',
    workspaceId: wsId,
    clientId,
    fullName: 'Daniel Brooks',
    headline: 'Founder at Horizon Labs',
    currentJobTitle: 'Founder',
    companyName: 'Horizon Labs',
    location: 'United States',
    profileUrl: 'https://www.wikidata.org/wiki/Q777888',
    connectionsOrFollowers: 'N/A',
    lastActivityDate: 'N/A',
    dateAdded: '2026-11-13',
    status: 'Not Contacted',
    notes: '',
    source: 'Wikidata SPARQL Query Service',
    businessWebsite: 'https://horizonlabs.example.org'
  };

  const enriched = mergeEnrichmentIntoLead(initial, {
    instagramUsername: 'horizonlabs_official',
    instagramProfileUrl: 'https://www.instagram.com/horizonlabs_official/',
    instagramVerificationStatus: 'Verified',
    instagramVerificationEvidence: 'Verified via official website link (source: https://horizonlabs.example.org/contact)',
    instagramDiscoverySource: 'Official Business Website',
    instagramLastCheckedAt: '2026-11-13T10:00:00.000Z',
    discoveredEmail: 'founders@horizonlabs.example.org',
    discoveredPhone: '+1 (212) 555-0188',
    contactPerson: 'Daniel Brooks',
    contactPageUrl: 'https://horizonlabs.example.org/contact',
    discoveredAddress: '350 5th Ave, New York, NY',
    discoveredCity: 'New York',
    discoveredCountry: 'United States',
    discoveredLinkedInUrl: 'https://www.linkedin.com/in/daniel-brooks-horizon',
    otherSocialUrls: ['https://x.com/horizonlabs'],
    enrichmentSource: 'Official Business Website',
    enrichedAt: '2026-11-13T10:00:00.000Z'
  });

  dbService.saveLeadsForClient('org-1', wsId, clientId, [initial]);
  const updated = dbService.updateLeadInstagram(wsId, initial.id, enriched);
  assert.ok(updated);
  assert.equal(updated?.businessEmail, 'founders@horizonlabs.example.org');
  assert.equal(updated?.businessPhone, '+1 (212) 555-0188');
  assert.equal(updated?.contactPerson, 'Daniel Brooks');
  assert.equal(updated?.contactPageUrl, 'https://horizonlabs.example.org/contact');
  assert.equal(updated?.instagramUsername, 'horizonlabs_official');

  // Verify Lookup Failed does NOT erase previously verified Instagram or contact details
  const afterFailure = mergeEnrichmentIntoLead(updated!, {
    instagramVerificationStatus: 'Lookup Failed',
    instagramVerificationEvidence: 'Connection timed out',
    instagramDiscoverySource: 'Official Business Website Inspection',
    instagramLastCheckedAt: '2026-11-13T10:05:00.000Z'
  });
  assert.equal(afterFailure.instagramUsername, 'horizonlabs_official');
  assert.equal(afterFailure.businessEmail, 'founders@horizonlabs.example.org');
  assert.equal(afterFailure.contactPerson, 'Daniel Brooks');

  dbService.deleteLeadsForClient(wsId, clientId);
});

test('7. normalizeLeadRecord round-trips snake_case DB rows with all enriched contact & Instagram columns', () => {
  const snakeCaseRow = {
    id: 'lead-db-1',
    workspace_id: 'ws-1',
    client_id: 'client-1',
    full_name: 'Claire Bennett',
    current_job_title: 'Managing Director',
    company_name: 'Bennett & Co',
    headline: 'UK management consultancy director',
    profile_url: 'https://www.wikidata.org/wiki/Q919191',
    linkedin_profile_url: 'https://www.linkedin.com/in/claire-bennett-uk',
    business_website: 'https://bennettandco.co.uk',
    business_email: 'claire@bennettandco.co.uk',
    business_phone: '+44 20 7946 0011',
    business_address: '10 Fleet St, London',
    business_city: 'London',
    business_country: 'United Kingdom',
    contact_person: 'Claire Bennett',
    contact_page_url: 'https://bennettandco.co.uk/contact',
    contact_verification_status: 'Available',
    enrichment_source: 'Official Business Website',
    enriched_at: '2026-11-13T10:00:00.000Z',
    other_social_urls: JSON.stringify(['https://www.linkedin.com/company/bennett-and-co']),
    instagram_username: '@bennettandco_uk',
    instagram_profile_url: 'https://www.instagram.com/bennettandco_uk/?hl=en',
    instagram_verification_status: 'Verified'
  };

  const normalized = normalizeLeadRecord(snakeCaseRow);
  assert.equal(normalized.linkedInProfileUrl, 'https://www.linkedin.com/in/claire-bennett-uk');
  assert.equal(normalized.businessWebsite, 'https://bennettandco.co.uk');
  assert.equal(normalized.businessEmail, 'claire@bennettandco.co.uk');
  assert.equal(normalized.businessPhone, '+44 20 7946 0011');
  assert.equal(normalized.contactPerson, 'Claire Bennett');
  assert.equal(normalized.contactPageUrl, 'https://bennettandco.co.uk/contact');
  assert.equal(normalized.instagramUsername, 'bennettandco_uk');
  assert.equal(normalized.instagramProfileUrl, 'https://www.instagram.com/bennettandco_uk/');
  assert.deepEqual(normalized.otherSocialUrls, ['https://www.linkedin.com/company/bennett-and-co']);
});

test('8 & 9. Google Sheets 25-column export, A:Y read-back check, CSV, and XLSX produce identical enriched columns', async () => {
  const enrichedLead = normalizeLeadRecord({
    id: 'lead-export-1',
    fullName: 'Claire Bennett',
    linkedInProfileUrl: 'https://www.linkedin.com/in/claire-bennett-uk',
    currentJobTitle: 'Managing Director',
    seniority: 'Director',
    companyName: 'Bennett & Co',
    businessCategory: 'Consulting',
    headline: 'UK management consultancy director',
    businessWebsite: 'https://bennettandco.co.uk',
    businessCountry: 'United Kingdom',
    businessCity: 'London',
    businessEmail: 'claire@bennettandco.co.uk',
    businessPhone: '+44 20 7946 0011',
    contactPerson: 'Claire Bennett',
    businessAddress: '10 Fleet St, London',
    contactPageUrl: 'https://bennettandco.co.uk/contact',
    instagramUsername: 'bennettandco_uk',
    instagramProfileUrl: 'https://www.instagram.com/bennettandco_uk/',
    instagramVerificationStatus: 'Verified',
    otherSocialUrls: ['https://www.linkedin.com/company/bennett-and-co'],
    relevanceScore: 85,
    relevanceExplanation: 'Verified consulting lead',
    contactVerificationStatus: 'Available',
    profileUrl: 'https://www.wikidata.org/wiki/Q919191',
    dateAdded: '2026-11-13',
    status: 'Not Contacted',
    notes: ''
  });

  const sheetsRow = buildLeadExportRow(enrichedLead, 'sheets');
  const csvRow = buildLeadExportRow(enrichedLead, 'csv');
  const xlsxRow = buildLeadExportRow(enrichedLead, 'xlsx');

  assert.equal(HEADERS.length, 25);
  assert.equal(sheetsRow.length, 25);
  assert.deepEqual(sheetsRow, csvRow);
  assert.deepEqual(csvRow, xlsxRow);

  assert.equal(sheetsRow[0], 'Claire Bennett');
  assert.equal(sheetsRow[1], 'https://www.linkedin.com/in/claire-bennett-uk');
  assert.equal(sheetsRow[7], 'https://bennettandco.co.uk');
  assert.equal(sheetsRow[10], 'claire@bennettandco.co.uk');
  assert.equal(sheetsRow[11], '+44 20 7946 0011');
  assert.equal(sheetsRow[12], 'Contact: Claire Bennett | 10 Fleet St, London');
  assert.equal(sheetsRow[13], 'https://bennettandco.co.uk/contact');
  assert.equal(sheetsRow[14], '@bennettandco_uk');
  assert.equal(sheetsRow[15], 'https://www.instagram.com/bennettandco_uk/');
  assert.equal(sheetsRow[16], 'Verified');
  assert.equal(sheetsRow[17], 'https://www.linkedin.com/company/bennett-and-co');
  assert.equal(sheetsRow[21], 'https://www.wikidata.org/wiki/Q919191');

  const { csv } = buildCsvContent([enrichedLead]);
  assert.ok(csv.includes('claire@bennettandco.co.uk'));
  assert.ok(csv.includes('https://www.instagram.com/bennettandco_uk/'));
  assert.ok(csv.includes('https://bennettandco.co.uk/contact'));

  const xlsxRows = buildXlsxRows([enrichedLead]);
  assert.equal(xlsxRows[0]['Business Email'], 'claire@bennettandco.co.uk');
  assert.equal(xlsxRows[0]['Instagram ID / Username'], '@bennettandco_uk');
  assert.equal(xlsxRows[0]['Instagram Profile URL'], 'https://www.instagram.com/bennettandco_uk/');
  assert.equal(xlsxRows[0]['Additional Business Contact'], 'Contact: Claire Bennett | 10 Fleet St, London');
  assert.equal(xlsxRows[0]['Contact Source URL'], 'https://bennettandco.co.uk/contact');

  // Verify Google Sheets A:Y read-back succeeds when all 25 columns match and fails if enriched cells drop
  const originalFetch = globalThis.fetch;
  try {
    let simulateDroppedEmail = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('drive/v3/files')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (url.endsWith('/spreadsheets') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-enrich-1', sheets: [{ properties: { sheetId: 0, title: 'Leads' } }] }),
          { status: 200 }
        );
      }
      if (url.includes(':append')) {
        return new Response(JSON.stringify({ updates: { updatedRows: 1, updatedCells: 25 } }), { status: 200 });
      }
      if (url.includes('!A:Y')) {
        const returnedRow = [...sheetsRow];
        if (simulateDroppedEmail) returnedRow[10] = '';
        return new Response(
          JSON.stringify({ range: 'Leads!A1:Y2', values: [HEADERS, returnedRow] }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ spreadsheetId: 'sheet-enrich-1', sheets: [{ properties: { sheetId: 0, title: 'Leads' } }] }), { status: 200 });
    }) as any;

    const okResult = await exportLeadsToGoogleSheet('test-oauth-token', 'Test Client', [enrichedLead]);
    assert.equal(okResult.success, true);
    assert.equal(okResult.addedCount, 1);

    simulateDroppedEmail = true;
    await assert.rejects(
      () => exportLeadsToGoogleSheet('test-oauth-token', 'Test Client', [enrichedLead]),
      /lost Business Email during export/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('10. Separates source-confirmed Instagram associations from Instagram.com platform verification across discovery and Sheets Column Q', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 1. Mock Instagram.com returning anonymous SPA shell vs 404 vs explicit profile metadata
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/spa_handle/')) {
        return new Response('<!DOCTYPE html><html><head><title>Instagram</title></head><body></body></html>', { status: 200 });
      }
      if (url.includes('/missing_handle/')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.includes('/meta_verified_handle/')) {
        return new Response(
          '<html><head><meta property="og:title" content="Apex Co (@meta_verified_handle) • Instagram photos and videos" /></head></html>',
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as any;

    const spaCheck = await InstagramDiscoveryService.verifyInstagramPlatform('spa_handle');
    assert.equal(spaCheck.status, 'Unverified (Login Wall / SPA)');

    const notFoundCheck = await InstagramDiscoveryService.verifyInstagramPlatform('missing_handle');
    assert.equal(notFoundCheck.status, 'Not Found (404)');

    const verifiedCheck = await InstagramDiscoveryService.verifyInstagramPlatform('meta_verified_handle');
    assert.equal(verifiedCheck.status, 'Platform Verified');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Verify Google Sheets Column Q outputs separated Source + Platform status when populated
  const separatedLead = normalizeLeadRecord({
    id: 'lead-sep-1',
    fullName: 'Claire Bennett',
    profileUrl: 'https://www.wikidata.org/wiki/Q919191',
    instagramUsername: 'bennettandco_uk',
    instagramProfileUrl: 'https://www.instagram.com/bennettandco_uk/',
    instagramVerificationStatus: 'Source Confirmed',
    instagramSourceStatus: 'Source Confirmed',
    instagramPlatformStatus: 'Unverified (Login Wall / SPA)'
  });

  const row = buildLeadExportRow(separatedLead, 'sheets');
  assert.equal(row[16], 'Source Confirmed | Platform: Unverified (Login Wall / SPA)');
});
