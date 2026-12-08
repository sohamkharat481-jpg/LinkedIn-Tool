import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasValidMandatoryContactInfo,
  isInstagramOnlyLead,
  filterAndDeduplicateLeads,
  extractInstagramUsername
} from '../src/services/deduplication';
import {
  extractInstagramHandleFromUrl,
  hasInstagramIdentity,
  normalizeInstagramProfileUrl,
  normalizeLeadRecord
} from '../src/services/leadNormalizer';
import { exportLeadsToCsv, validateLeadsForExport, buildLeadExportRow } from '../src/services/sheetsExport';
import { filterEligibleLeadsForExport } from '../src/services/sheetsExportFilter';
import { RawLead, LeadFilter, LeadRecord, PerLeadEnrichmentDiagnostic } from '../src/types';

const baseLead: RawLead = {
  fullName: 'Dr. Jane Doe',
  headline: 'Clinical Dietitian',
  currentJobTitle: 'Clinical Dietitian',
  companyName: 'Diet Divine Clinic',
  location: 'Mumbai, India',
  profileUrl: 'https://www.wikidata.org/wiki/Q12345',
  businessEmail: 'care@dietdivine.co.in',
  businessPhone: '+91 98200 11223',
  businessWebsite: 'https://dietdivine.co.in',
  leadType: 'business'
};

test('1. Lead missing email is excluded', () => {
  const lead: RawLead = { ...baseLead, businessEmail: undefined };
  const check = hasValidMandatoryContactInfo(lead);
  assert.equal(check.valid, false);
  assert.equal(check.missingEmail, true);
});

test('2. Lead missing phone is excluded', () => {
  const lead: RawLead = { ...baseLead, businessPhone: '' };
  const check = hasValidMandatoryContactInfo(lead);
  assert.equal(check.valid, false);
  assert.equal(check.missingPhone, true);
});

test('3. Lead missing website is excluded', () => {
  const lead: RawLead = { ...baseLead, businessWebsite: 'https://instagram.com/dietdivine' }; // social media is not official website
  const check = hasValidMandatoryContactInfo(lead);
  assert.equal(check.valid, false);
  assert.equal(check.missingWebsite, true);
});

test('4. Lead with all three fields qualifies', () => {
  const check = hasValidMandatoryContactInfo(baseLead);
  assert.equal(check.valid, true);
  assert.equal(check.missingEmail, false);
  assert.equal(check.missingPhone, false);
  assert.equal(check.missingWebsite, false);
});

test('5. Instagram-only lead with username or profile URL qualifies without email, phone, or website', () => {
  const igHandleOnly: RawLead = {
    fullName: '@diet_creator',
    headline: 'Nutrition Creator',
    currentJobTitle: 'Creator',
    companyName: 'Diet Creator',
    location: 'Mumbai, India',
    profileUrl: 'https://www.instagram.com/diet_creator/',
    instagramUsername: '@diet_creator',
    leadType: 'business'
  };
  assert.equal(hasInstagramIdentity(igHandleOnly), true);
  assert.equal(isInstagramOnlyLead(igHandleOnly), true);

  const igUrlOnly: RawLead = {
    fullName: '',
    headline: '',
    currentJobTitle: '',
    companyName: '',
    location: 'India',
    profileUrl: '',
    instagramProfileUrl: 'https://instagr.am/nutri_brand?utm_source=bio',
    leadType: 'business'
  };
  assert.equal(hasInstagramIdentity(igUrlOnly), true);
  assert.equal(isInstagramOnlyLead(igUrlOnly), true);

  const deduped = filterAndDeduplicateLeads([igHandleOnly, igUrlOnly], {
    jobTitles: ['Creator'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 10
  });
  assert.equal(deduped.finalUniqueLeads.length, 2);
});

test('6. Valid business lead without Instagram qualifies normally', () => {
  const noIgLead: RawLead = {
    ...baseLead,
    instagramUsername: undefined,
    instagramProfileUrl: undefined,
    instagramProfileStatus: 'NOT_FOUND'
  };
  const check = hasValidMandatoryContactInfo(noIgLead);
  assert.equal(check.valid, true);
  assert.equal(hasInstagramIdentity(noIgLead), false);
});

test('7. Non-IG partial lead with invalid website is rejected', () => {
  const invalidSite: RawLead = {
    ...baseLead,
    businessWebsite: 'https://forms.gle/abc123',
    instagramUsername: undefined,
    instagramProfileUrl: undefined
  };
  const check = hasValidMandatoryContactInfo(invalidSite);
  assert.equal(check.valid, false);
  assert.equal(check.missingWebsite, true);
});

test('8. extractInstagramHandleFromUrl and normalizeInstagramProfileUrl parse instagram.com, instagr.am, and app deep links', () => {
  assert.equal(extractInstagramHandleFromUrl('https://www.instagram.com/dietdivine_clinic/?hl=en'), 'dietdivine_clinic');
  assert.equal(extractInstagramHandleFromUrl('https://instagr.am/NutriStudio.In/'), 'NutriStudio.In');
  assert.equal(extractInstagramHandleFromUrl('instagram://user?username=Studio_Care'), 'Studio_Care');
  assert.equal(extractInstagramHandleFromUrl('https://www.instagram.com/p/C123456/'), undefined);
  assert.equal(
    normalizeInstagramProfileUrl('https://instagr.am/studio_care', '@studio_care'),
    'https://www.instagram.com/studio_care/'
  );
});

test('9. normalizeLeadRecord preserves instagramSourceUrl and populates fallbacks for IG-only leads', () => {
  const normalized = normalizeLeadRecord({
    instagramProfileUrl: 'https://instagram.com/organic_bites?ref=footer',
    instagramSourceUrl: 'https://organicbites.example/about',
    location: 'Pune, India'
  });

  assert.equal(normalized.instagramUsername, 'organic_bites');
  assert.equal(normalized.instagramProfileUrl, 'https://www.instagram.com/organic_bites/');
  assert.equal(normalized.instagramSourceUrl, 'https://organicbites.example/about');
  assert.equal(normalized.profileUrl, 'https://www.instagram.com/organic_bites/');
  assert.equal(normalized.fullName, '@organic_bites');
  assert.equal(normalized.companyName, '@organic_bites');
});

test('10. Excluded leads never enter CRM/export eligibility', () => {
  const incompleteLead: RawLead = {
    ...baseLead,
    id: 'inc-1',
    businessEmail: undefined // missing mandatory email
  };

  const dedupeResult = filterAndDeduplicateLeads([baseLead, incompleteLead], {
    jobTitles: ['Dietitian'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 50
  });

  assert.equal(dedupeResult.finalUniqueLeads.length, 1);
  assert.equal(dedupeResult.finalUniqueLeads[0].fullName, 'Dr. Jane Doe');
  assert.equal(dedupeResult.excludedMissingEmail, 1);

  // Check export eligibility filter
  const exportResult = filterEligibleLeadsForExport({
    leads: dedupeResult.finalUniqueLeads as any,
    mode: 'current_generated',
    currentGenerationBatchId: 'batch-1'
  });

  // If lead is not tagged with batchId, it's excluded from current_generated
  assert.equal(exportResult.eligibleLeads.length, 0);

  // Tag qualifying lead with batchId
  const taggedLead = { ...baseLead, id: 'q-1', generationBatchId: 'batch-1' };
  const exportResult2 = filterEligibleLeadsForExport({
    leads: [taggedLead, incompleteLead] as any,
    mode: 'current_generated',
    currentGenerationBatchId: 'batch-1'
  });

  assert.equal(exportResult2.eligibleLeads.length, 1);
  assert.equal(exportResult2.eligibleLeads[0].id, 'q-1');
});

test('11. Pipeline E2E: Enrichment runs BEFORE qualification across Maps, /about OpenGraph IG discovery, and missing-IG resilience', async () => {
  const { SalesPilotMapsProvider } = await import('../src/server/salesPilotMapsProvider');
  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;

  SalesPilotMapsProvider.resetDiagnostics();
  process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/v1/googlemaps/search';
  process.env.SALESPILOT_MAPS_API_KEY = 'test_m2m_key_pipeline';

  const mockCandidates = [
    {
      businessName: 'Wellness Studio Alpha',
      address: '100 Main St, Austin, TX, USA',
      phone: '+1 512 555 0101',
      website: 'https://alpha-wellness.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1001'
    },
    {
      businessName: 'About Subpage Studio',
      address: '102 Main St, Austin, TX, USA',
      phone: '+1 512 555 0102',
      website: 'https://aboutstudio.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1002'
    },
    {
      businessName: 'No Instagram Valid Clinic',
      address: '103 Main St, Austin, TX, USA',
      phone: '+1 512 555 0103',
      website: 'https://noig-valid.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1003'
    },
    {
      businessName: 'Broken Site Clinic',
      address: '105 Main St, Austin, TX, USA',
      phone: '+1 512 555 0105',
      website: 'https://broken-site.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1005'
    },
    {
      businessName: 'NoEmail Website Clinic',
      address: '106 Main St, Austin, TX, USA',
      phone: '+1 512 555 0106',
      website: 'https://noemail.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1006'
    },
    {
      businessName: 'NoPhone Clinic',
      address: '107 Main St, Austin, TX, USA',
      website: 'https://nophone.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1007'
    }
  ];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();

    if (urlStr === 'https://salespilot.example.com/api/v1/googlemaps/search') {
      return new Response(JSON.stringify({ results: mockCandidates }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    if (urlStr.startsWith('https://alpha-wellness.co')) {
      return new Response(
        '<html><body><a href="mailto:hello@alpha-wellness.co">Email</a><a href="https://www.instagram.com/alpha_wellness_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr === 'https://aboutstudio.co' || urlStr === 'https://aboutstudio.co/') {
      return new Response(
        '<html><body><nav><a href="https://aboutstudio.co/about">About</a></nav></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr === 'https://aboutstudio.co/about') {
      return new Response(
        '<html><head><meta property="og:see_also" content="https://www.instagram.com/about_studio_ig/" /></head><body><a href="mailto:care@aboutstudio.co">Email</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://noig-valid.co')) {
      return new Response(
        '<html><body><a href="mailto:hello@noig-valid.co">Email</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://broken-site.co')) {
      throw new Error('ECONNREFUSED broken-site.co');
    }
    if (urlStr.startsWith('https://noemail.co')) {
      return new Response(
        '<html><body><p>Welcome to NoEmail Website Clinic. Call +1 512 555 0106.</p></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://nophone.co')) {
      return new Response(
        '<html><body><a href="mailto:hello@nophone.co">Email</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/')) {
      return new Response('<html><head><title>Instagram</title></head><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    const run = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Wellness Clinic',
      country: 'USA',
      city: 'Austin',
      enrichContacts: true
    });

    assert.equal(run.searchReport.candidatesDiscovered, 6);
    assert.equal(run.leads.length, 3, 'Alpha, About Subpage Studio, and No Instagram Valid Clinic should qualify');
    assert.equal(run.leads[0].instagramUsername, 'alpha_wellness_ig');
    assert.equal(run.leads[0].instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(run.leads[1].instagramUsername, 'about_studio_ig');
    assert.equal(run.leads[1].instagramSourceUrl, 'https://aboutstudio.co/about');
    assert.equal(run.leads[2].companyName, 'No Instagram Valid Clinic');
    assert.equal(run.leads[2].instagramProfileStatus, 'NOT_FOUND');

    assert.equal(run.exclusionBreakdown.invalidWebsite, 1);
    assert.equal(run.exclusionBreakdown.missingEmail, 1);
    assert.equal(run.exclusionBreakdown.missingPhone, 1);
    assert.equal(run.exclusionBreakdown.totalExcluded, 3);
    assert.equal(run.searchReport.reconciled, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    SalesPilotMapsProvider.resetDiagnostics();
  }
});

test('12. InstagramDiscoveryService extracts handle via public website without calling Meta Graph API', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    calledUrls.push(urlStr);
    if (urlStr.startsWith('https://dietstudio.co.in')) {
      return new Response(
        '<html><body><a href="mailto:care@dietstudio.co.in">Email</a><a href="https://instagram.com/dietstudio_in/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/dietstudio_in')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.instagram.com/accounts/login/' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await InstagramDiscoveryService.discoverForLead({
      fullName: 'Diet Studio Clinic',
      companyName: 'Diet Studio Clinic',
      businessWebsite: 'https://dietstudio.co.in'
    });

    assert.equal(res.instagramUsername, 'dietstudio_in');
    assert.equal(res.instagramProfileUrl, 'https://www.instagram.com/dietstudio_in/');
    assert.equal(res.instagramProfileStatus, 'PROFILE_FOUND');
    assert.ok(res.instagramSourceUrl?.startsWith('https://dietstudio.co.in'));
    assert.equal(calledUrls.some((u) => u.includes('graph.facebook.com') || u.includes('graph.instagram.com')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('13. JSON-LD sameAs and OpenGraph metadata store source URL & attribution cleanly during enrichment merge', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const { mergeEnrichmentIntoLead } = await import('../src/server/leadEnrichmentService');
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith('https://ogclinic.co')) {
      return new Response(
        `<html><head>
          <meta property="og:see_also" content="https://www.instagram.com/ogclinic_care/" />
          <meta name="instagram:creator" content="@ogclinic_care" />
        </head><body><a href="mailto:hello@ogclinic.co">Mail</a></body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://jsonldclinic.co')) {
      return new Response(
        `<html><head><script type="application/ld+json">{
          "@context":"https://schema.org",
          "@type":"Organization",
          "name":"JsonLd Clinic",
          "email":"info@jsonldclinic.co",
          "sameAs":["https://www.instagram.com/jsonld_official/"]
        }</script></head><body></body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/')) {
      return new Response('<html><head><title>Instagram</title></head><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const r1 = await InstagramDiscoveryService.discoverForLead({
      fullName: 'OG Clinic',
      companyName: 'OG Clinic',
      businessWebsite: 'https://ogclinic.co'
    });
    assert.equal(r1.instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(r1.instagramUsername, 'ogclinic_care');
    assert.equal(r1.instagramProfileUrl, 'https://www.instagram.com/ogclinic_care/');
    assert.ok(r1.instagramSourceUrl?.startsWith('https://ogclinic.co'));

    const r2 = await InstagramDiscoveryService.discoverForLead({
      fullName: 'JsonLd Clinic',
      companyName: 'JsonLd Clinic',
      businessWebsite: 'https://jsonldclinic.co'
    });
    assert.equal(r2.instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(r2.instagramUsername, 'jsonld_official');
    assert.equal(r2.instagramDiscoverySource, 'Official Business Website');
    assert.match(r2.instagramVerificationEvidence, /JSON-LD/i);

    const merged = mergeEnrichmentIntoLead(
      { ...baseLead, businessEmail: undefined },
      r2
    );
    assert.equal(merged.instagramUsername, 'jsonld_official');
    assert.equal(merged.instagramProfileUrl, 'https://www.instagram.com/jsonld_official/');
    assert.equal(merged.instagramSourceUrl, r2.instagramSourceUrl);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('14. Business email found on /contact (even across www. subdomain & entity-encoded mailto) preserves emailSourceUrl', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const { mergeEnrichmentIntoLead } = await import('../src/server/leadEnrichmentService');
  const { normalizeLeadRecord } = await import('../src/services/leadNormalizer');
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://fitclinic.co.in/' || urlStr === 'https://fitclinic.co.in') {
      return new Response(
        '<html><body><nav><a href="https://www.fitclinic.co.in/contact-us">Contact Us</a></nav></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr === 'https://www.fitclinic.co.in/contact-us') {
      return new Response(
        '<html><body><a href="&#109;&#97;&#105;&#108;&#116;&#111;&#58;appointments&#64;fitclinic.co.in">Book</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await InstagramDiscoveryService.discoverForLead({
      fullName: 'Fit Clinic',
      companyName: 'Fit Clinic',
      businessWebsite: 'https://fitclinic.co.in'
    });

    assert.equal(res.discoveredEmail, 'appointments@fitclinic.co.in');
    assert.equal(res.discoveredEmailSourceUrl, 'https://www.fitclinic.co.in/contact-us');
    assert.equal(res.contactPageUrl, 'https://www.fitclinic.co.in/contact-us');

    const merged = mergeEnrichmentIntoLead(
      { ...baseLead, businessEmail: undefined, businessWebsite: 'https://fitclinic.co.in' },
      res
    );
    assert.equal(merged.emailSourceUrl, 'https://www.fitclinic.co.in/contact-us');

    const normalized = normalizeLeadRecord(merged);
    assert.equal(normalized.emailSourceUrl, 'https://www.fitclinic.co.in/contact-us');
    assert.equal(normalized.businessEmail, 'appointments@fitclinic.co.in');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('15. Email parsing handles \\u0040 hydration JSON, itemprop="email", and multi-dot obfuscation, and returns undefined when absent', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');

  const hydHtml = '<script>window.__DATA__={"contactEmail":"desk\\u0040clinic.co.in"};</script>';
  assert.equal(InstagramDiscoveryService.parseEmailFromHtml(hydHtml, 'https://clinic.co.in'), 'desk@clinic.co.in');

  const microHtml = '<span itemprop="email" content="hello@clinic.co.in">Email</span>';
  assert.equal(InstagramDiscoveryService.parseEmailFromHtml(microHtml, 'https://clinic.co.in'), 'hello@clinic.co.in');

  const obfHtml = '<p>Reach us: nutrition [at] wellness [dot] co [dot] in</p>';
  assert.equal(InstagramDiscoveryService.parseEmailFromHtml(obfHtml, 'https://wellness.co.in'), 'nutrition@wellness.co.in');

  const emptyHtml = '<html><body><p>Call us at +91 98200 11223. No email published.</p></body></html>';
  assert.equal(InstagramDiscoveryService.parseEmailFromHtml(emptyHtml, 'https://wellness.co.in'), undefined);
});

test('16. Summary metrics and Detailed exclusion diagnostics reconcile identically while tracking secondary issues separately', () => {
  const candidates: RawLead[] = [
    // 1. Missing Website AND also missing email -> primary: missingWebsite, secondary: alsoMissingEmail
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=1',
      businessWebsite: undefined,
      businessEmail: undefined,
      enrichedAt: '2026-11-29T00:00:00.000Z'
    },
    // 2. Enrichment timed out AND also missing email -> primary: otherErrors, secondary: alsoMissingEmail + enrichmentIncomplete
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=2',
      businessEmail: undefined,
      enrichmentError: 'Enrichment timed out before completion'
    },
    // 3. Genuine missing email after completed enrichment -> primary: missingEmail
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=3',
      businessEmail: undefined,
      enrichedAt: '2026-11-29T00:00:00.000Z'
    },
    // 4. Genuine missing phone -> primary: missingPhone
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=4',
      businessPhone: undefined,
      enrichedAt: '2026-11-29T00:00:00.000Z'
    },
    // 5. Qualifying lead with IG profile found
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=5',
      instagramUsername: 'dietdivine_official',
      instagramProfileUrl: 'https://www.instagram.com/dietdivine_official/',
      instagramProfileStatus: 'PROFILE_FOUND',
      enrichedAt: '2026-11-29T00:00:00.000Z'
    }
  ];

  const res = filterAndDeduplicateLeads(candidates, {
    jobTitles: ['Dietitian'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 50
  });

  // Primary Summary MUST equal Detailed Breakdown identically
  assert.equal(res.searchReport.missingEmail, res.exclusionBreakdown.missingEmail);
  assert.equal(res.searchReport.missingEmail, 1);
  assert.equal(res.searchReport.missingPhone, res.exclusionBreakdown.missingPhone);
  assert.equal(res.searchReport.missingPhone, 1);
  assert.equal(res.searchReport.missingWebsite, res.exclusionBreakdown.missingWebsite);
  assert.equal(res.searchReport.missingWebsite, 1);
  assert.equal(res.exclusionBreakdown.otherErrors, 1);
  assert.equal(res.finalUniqueLeads.length, 1);
  assert.equal(res.searchReport.reconciled, true);
  assert.equal(res.searchReport.reconciledSummaryMatchesDetailed, true);

  // Secondary missing fields tracked separately
  assert.equal(res.searchReport.secondaryIssues?.alsoMissingEmail, 2);
  assert.equal(res.searchReport.secondaryIssues?.enrichmentIncomplete, 1);
  assert.equal(res.searchReport.instagramProfileFound, 1);
});

test('17. Batch of 20 businesses completes enrichment for all 20 without dropping chunks 3-5', async () => {
  const { SalesPilotMapsProvider } = await import('../src/server/salesPilotMapsProvider');
  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;

  SalesPilotMapsProvider.resetDiagnostics();
  process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/v1/googlemaps/search';
  process.env.SALESPILOT_MAPS_API_KEY = 'test_m2m_key_20';

  const mock20 = Array.from({ length: 20 }, (_, i) => ({
    businessName: `Diet Clinic ${i + 1}`,
    address: `${i + 1} Wellness Rd, Mumbai, India`,
    phone: `+91 98200 100${String(i).padStart(2, '0')}`,
    website: `https://nutriclinic${i + 1}.co.in`,
    category: 'Clinical Dietitian',
    sourceReference: `https://maps.google.com/?cid=${2000 + i}`
  }));

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://salespilot.example.com/api/v1/googlemaps/search') {
      return new Response(JSON.stringify({ results: mock20 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    const m = urlStr.match(/https:\/\/(nutriclinic\d+\.co\.in)(\/.*)?/);
    if (m) {
      const host = m[1];
      const path = m[2] || '/';
      if (path === '/' || path === '') {
        return new Response(`<html><body><a href="https://${host}/contact">Contact</a></body></html>`, {
          status: 200,
          headers: { 'Content-Type': 'text/html' }
        });
      }
      if (path === '/contact') {
        return new Response(
          `<html><body><a href="mailto:care@${host}">Mail</a><a href="https://instagram.com/${host.split('.')[0]}_ig/">IG</a></body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }
    }
    if (urlStr.includes('instagram.com/')) {
      return new Response('<html><head><title>Instagram</title></head><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const result = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Clinical Dietitian',
      country: 'India',
      maxResults: 20,
      enrichContacts: true
    });

    assert.equal(result.searchReport.candidatesDiscovered, 20);
    assert.equal(result.searchReport.successfullyEnriched, 20);
    assert.equal(result.searchReport.instagramProfileFound, 20);
    assert.equal(result.leads.length, 20);
    assert.equal(result.exclusionBreakdown.otherErrors, 0);
    assert.equal(result.searchReport.reconciled, true);
    assert.equal(result.leads[19].emailSourceUrl, 'https://nutriclinic20.co.in/contact');
    assert.equal(result.leads[19].instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(result.leads[19].instagramSourceUrl, 'https://nutriclinic20.co.in/contact');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    SalesPilotMapsProvider.resetDiagnostics();
  }
});

test('18. Extracts public email past 1.5MB HTML boundary without 1MB truncation', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const originalFetch = globalThis.fetch;

  const padding = '<!-- filler -->'.repeat(90000); // > 1.35 MB before footer email
  const largeHtml = `<html><head><title>Large Nutrition Site</title></head><body>${padding}<footer><a href="mailto:askryan@quanutrition.com">Email</a></footer></body></html>`;
  assert.ok(largeHtml.length > 1024 * 1024, 'Fixture HTML must exceed 1 MB');

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith('https://largeclinic.in')) {
      return new Response(largeHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const inspection = await InstagramDiscoveryService.inspectWebsiteDeep('https://largeclinic.in', undefined, 4000);
    assert.equal(inspection.email, 'askryan@quanutrition.com');
    assert.equal(inspection.websiteFetchStatus, 'HTTP 200 OK');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('19. Skips false "press" match like /diet-for-high-blood-pressure/ and extracts email from /contact-us', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const originalFetch = globalThis.fetch;
  const fetchedUrls: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    fetchedUrls.push(urlStr);
    if (urlStr === 'https://rdsmitananda.example/' || urlStr === 'https://rdsmitananda.example') {
      return new Response(
        `<html><body>
          <nav>
            <a href="https://rdsmitananda.example/diet-for-high-blood-pressure/">High Blood Pressure Diet</a>
            <a href="https://rdsmitananda.example/plans-and-packages/">Plans</a>
            <a href="https://rdsmitananda.example/contact-us/">Contact Us</a>
          </nav>
        </body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr === 'https://rdsmitananda.example/contact-us/') {
      return new Response(
        '<html><body><a href="mailto:nutririte@gmail.com">nutririte@gmail.com</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const inspection = await InstagramDiscoveryService.inspectWebsiteDeep('https://rdsmitananda.example', undefined, 5000);
    assert.equal(inspection.email, 'nutririte@gmail.com');
    assert.equal(inspection.emailSourceUrl, 'https://rdsmitananda.example/contact-us/');
    assert.equal(
      fetchedUrls.some((u) => u.includes('diet-for-high-blood-pressure')),
      false,
      'False substring match on "press" in blood-pressure URL must be avoided'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('20. Rejects forms.gle non-official URLs and ignores placeholder info@government.com cfemail over real mailto', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const { checkMandatoryContactInfo } = await import('../src/services/deduplication');

  const formCheck = checkMandatoryContactInfo({
    ...baseLead,
    businessWebsite: 'https://forms.gle/abc123XYZ'
  });
  assert.equal(formCheck.valid, false);
  assert.equal(formCheck.invalidWebsite, true);

  // Encoded cfemail for "info@government.com" with key 0x1a: 1a 73 74 7c 75 5a 7d 75 6c 7f 68 74 77 7f 74 6e 34 79 75 77
  const encodedPlaceholder = '1a73747c755a7d756c7f6874777f746e34797577';
  const ninHtml = `<html><body>
    <span class="__cf_email__" data-cfemail="${encodedPlaceholder}">[email&#160;protected]</span>
    <a href="mailto:director.nin@icmr.gov.in">director.nin@icmr.gov.in</a>
  </body></html>`;

  const pickedEmail = InstagramDiscoveryService.parseEmailFromHtml(ninHtml, 'https://www.nin.res.in');
  assert.equal(pickedEmail, 'director.nin@icmr.gov.in');
});

test('21. Returns perLeadDiagnostics for all candidates and populated pipelineTrace', async () => {
  const { SalesPilotMapsProvider } = await import('../src/server/salesPilotMapsProvider');
  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;

  SalesPilotMapsProvider.resetDiagnostics();
  process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/v1/googlemaps/search';
  process.env.SALESPILOT_MAPS_API_KEY = 'secret_test_token_12345';

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://salespilot.example.com/api/v1/googlemaps/search') {
      return new Response(
        JSON.stringify({
          results: [
            {
              businessName: 'Qualified Diet Clinic',
              phone: '+91 98200 11223',
              website: 'https://qualified-diet.in',
              sourceReference: 'https://maps.google.com/?cid=501'
            },
            {
              businessName: 'No Email Diet Clinic',
              phone: '+91 98200 11224',
              website: 'https://noemail-diet.in',
              sourceReference: 'https://maps.google.com/?cid=502'
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.startsWith('https://qualified-diet.in')) {
      return new Response(
        '<html><body><a href="mailto:care@qualified-diet.in">Mail</a><a href="https://instagram.com/qualified_diet_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://noemail-diet.in')) {
      return new Response('<html><body><p>Call us only.</p></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    if (urlStr.includes('instagram.com/qualified_diet_ig')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.instagram.com/accounts/login/' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Clinical Dietitian',
      country: 'India',
      enrichContacts: true
    });

    assert.equal(res.perLeadDiagnostics.length, 2);
    assert.equal(res.perLeadDiagnostics[0].businessName, 'Qualified Diet Clinic');
    assert.equal(res.perLeadDiagnostics[0].finalQualificationStatus, 'QUALIFIED');
    assert.equal(res.perLeadDiagnostics[0].extractedEmail, 'care@qualified-diet.in');
    assert.equal(res.perLeadDiagnostics[0].instagramDiscoveryStatus, 'PROFILE_FOUND');
    assert.equal(res.perLeadDiagnostics[0].instagramUsername, 'qualified_diet_ig');

    assert.equal(res.perLeadDiagnostics[1].businessName, 'No Email Diet Clinic');
    assert.equal(res.perLeadDiagnostics[1].finalQualificationStatus, 'EXCLUDED');
    assert.equal(res.perLeadDiagnostics[1].exactRejectionReason, 'missingEmail');
    assert.equal(res.perLeadDiagnostics[1].emailExtractionStatus, 'NOT_FOUND_ON_INSPECTED_PAGES');

    assert.ok(res.pipelineTrace.length >= 6);
    const traceJson = JSON.stringify(res.pipelineTrace);
    assert.equal(traceJson.includes('secret_test_token_12345'), false, 'Secrets must never appear in pipeline trace');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    SalesPilotMapsProvider.resetDiagnostics();
  }
});

test('22. BuildVersionInfo returns non-secret build metadata', async () => {
  const { APP_BUILD_TAG, getServerBuildVersionInfo, getClientBuildVersionInfo } = await import('../src/shared/buildInfo');
  const serverInfo = getServerBuildVersionInfo();
  const clientInfo = getClientBuildVersionInfo();
  assert.equal(serverInfo.buildTag, APP_BUILD_TAG);
  assert.equal(clientInfo.buildTag, APP_BUILD_TAG);
  assert.ok(serverInfo.appVersion);
});

test('23. Public HTML & OpenGraph IG extraction supports og:url, al:ios:url, al:android:url, instagr.am, canonical, and deep links', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');

  const ogHtml = '<html><head><meta property="og:url" content="https://www.instagram.com/og_studio_official/" /></head></html>';
  assert.equal(InstagramDiscoveryService.parseInstagramUsernameFromHtml(ogHtml)?.username, 'og_studio_official');

  const appLinkHtml = '<html><head><meta property="al:ios:url" content="instagram://user?username=ios_clinic_brand" /></head></html>';
  assert.equal(InstagramDiscoveryService.parseInstagramUsernameFromHtml(appLinkHtml)?.username, 'ios_clinic_brand');

  const shortLinkHtml = '<html><body><footer><a href="https://instagr.am/short_handle_co/">IG</a></body></html>';
  assert.equal(InstagramDiscoveryService.parseInstagramUsernameFromHtml(shortLinkHtml)?.username, 'short_handle_co');

  const deepLinkHtml = '<html><body><a href="instagram://user?username=deep_link_biz">Open App</a></body></html>';
  assert.equal(InstagramDiscoveryService.parseInstagramUsernameFromHtml(deepLinkHtml)?.username, 'deep_link_biz');

  const canonicalHtml = '<html><head><link rel="canonical" href="https://www.instagram.com/canonical_practice/" /></head></html>';
  assert.equal(InstagramDiscoveryService.parseInstagramUsernameFromHtml(canonicalHtml)?.username, 'canonical_practice');
});

test('24. Instagram-only leads pass deduplication, CSV export, and Google Sheets export filtering', () => {
  const igOnlyRaw: RawLead = {
    fullName: '',
    headline: '',
    currentJobTitle: '',
    companyName: '',
    location: 'Mumbai, India',
    profileUrl: '',
    instagramUsername: '@ig_only_bakery',
    instagramProfileUrl: 'https://www.instagram.com/ig_only_bakery/',
    instagramSourceUrl: 'https://bakery.example/contact',
    instagramProfileStatus: 'PROFILE_FOUND',
    leadType: 'business'
  };

  const dedupe = filterAndDeduplicateLeads([igOnlyRaw], {
    jobTitles: ['Bakery'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 10
  });
  assert.equal(dedupe.finalUniqueLeads.length, 1);
  assert.equal(dedupe.finalUniqueLeads[0].instagramUsername, 'ig_only_bakery');
  assert.equal(dedupe.finalUniqueLeads[0].instagramProfileUrl, 'https://www.instagram.com/ig_only_bakery/');

  const igRecord: LeadRecord = {
    ...(dedupe.finalUniqueLeads[0] as any),
    id: 'lead-ig-only-1',
    organizationId: 'org-1',
    workspaceId: 'ws-1',
    clientId: 'client-1',
    generationBatchId: 'batch-ig-1',
    exportEligible: true,
    dateAdded: new Date().toISOString(),
    status: 'Not Contacted',
    notes: ''
  };

  const sheetsFiltered = filterEligibleLeadsForExport({
    leads: [igRecord],
    mode: 'current_generated',
    activeWorkspaceId: 'ws-1',
    activeClientId: 'client-1',
    currentGenerationBatchId: 'batch-ig-1'
  });
  assert.equal(sheetsFiltered.eligibleLeads.length, 1);
  assert.equal(sheetsFiltered.eligibleLeads[0].id, 'lead-ig-only-1');

  const csvValidation = validateLeadsForExport([igRecord]);
  assert.equal(csvValidation.validLeads.length, 1);
  assert.equal(csvValidation.invalidLeads.length, 0);

  const row = buildLeadExportRow(csvValidation.validLeads[0], 'csv');
  assert.ok(row.includes('https://www.instagram.com/ig_only_bakery/'));
  assert.ok(row.includes('@ig_only_bakery'));

  const csv = exportLeadsToCsv('IG Only Client', [igRecord]) || '';
  assert.ok(csv.includes('https://www.instagram.com/ig_only_bakery/'));
  assert.ok(csv.includes('Instagram Profile URL'));
  assert.equal(csv.toLowerCase().includes('follower'), false, 'CSV export must not contain follower headers');
});

test('25. verifyInstagramPlatform checks public profile without Meta Graph tokens or follower scraping', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.includes('public_verified_handle')) {
      return new Response(
        '<html><head><meta property="og:title" content="@public_verified_handle" /><meta property="al:ios:url" content="instagram://user?username=public_verified_handle" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('missing_handle_404')) {
      return new Response('Page Not Found', { status: 404 });
    }
    return new Response('Error', { status: 500 });
  }) as typeof fetch;

  try {
    const found = await InstagramDiscoveryService.verifyInstagramPlatform('public_verified_handle');
    assert.equal(found.status, 'Platform Verified');

    const missing = await InstagramDiscoveryService.verifyInstagramPlatform('missing_handle_404');
    assert.equal(missing.status, 'Not Found (404)');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('26. Missing or failing Instagram lookup never blocks website discovery or Google Maps / Wikidata enrichment', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith('https://goodsite-noig.example')) {
      return new Response(
        '<html><body><a href="mailto:hello@goodsite-noig.example">Email</a><a href="tel:+919820012345">Call</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    throw new Error('Instagram lookup blocked');
  }) as typeof fetch;

  try {
    const res = await InstagramDiscoveryService.discoverForLead({
      fullName: 'Good Site Clinic',
      companyName: 'Good Site Clinic',
      businessWebsite: 'https://goodsite-noig.example'
    });

    assert.equal(res.discoveredEmail, 'hello@goodsite-noig.example');
    assert.equal(res.instagramProfileStatus, 'NOT_FOUND');
    assert.equal(res.instagramUsername, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('27. CryptoService preserves AES-256-GCM encryption/decryption for Google OAuth tokens without Instagram references', async () => {
  const { encryptAccessToken, decryptAccessToken, getEncryptionKeyConfigurationStatus } = await import('../src/server/cryptoService');
  const prevKey = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  try {
    const status = getEncryptionKeyConfigurationStatus();
    assert.equal(status.configured, true);
    assert.equal(status.sourceVar, 'ENCRYPTION_KEY');

    const secretRefresh = '1//0g_google_refresh_token_sample_xyz';
    const encrypted = encryptAccessToken(secretRefresh);
    assert.notEqual(encrypted, secretRefresh);
    assert.equal(encrypted.split(':').length, 3);
    assert.equal(decryptAccessToken(encrypted), secretRefresh);
  } finally {
    if (prevKey !== undefined) process.env.ENCRYPTION_KEY = prevKey;
    else delete process.env.ENCRYPTION_KEY;
  }

  assert.equal(extractInstagramUsername('@diet_clinic'), 'diet_clinic');
  assert.equal(extractInstagramUsername(undefined, 'https://www.instagram.com/dr_nutrition/?hl=en'), 'dr_nutrition');
  assert.equal(extractInstagramUsername('', 'https://instagram.com/wellness_hub/'), 'wellness_hub');
});
