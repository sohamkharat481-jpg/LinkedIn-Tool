import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasValidMandatoryContactInfo,
  matchesInstagramFollowersFilter,
  filterAndDeduplicateLeads,
  normalizeFollowerCount,
  isFollowerFilterActive,
  getLeadFollowerCount,
  extractInstagramUsername,
  computeFollowerFilteringDecision
} from '../src/services/deduplication';
import { filterEligibleLeadsForExport } from '../src/services/sheetsExportFilter';
import { RawLead, LeadFilter, PerLeadEnrichmentDiagnostic } from '../src/types';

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
  instagramFollowers: 1200,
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

test('5. Instagram follower count inside the range qualifies', () => {
  const lead = { ...baseLead, instagramFollowers: 1500 };
  const matches = matchesInstagramFollowersFilter(lead, {
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    jobTitles: ['Dietitian'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 50
  });
  assert.equal(matches, true);
});

test('6. Instagram follower count outside the range is excluded', () => {
  const lead = { ...baseLead, instagramFollowers: 100 };
  const matches = matchesInstagramFollowersFilter(lead, {
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    jobTitles: ['Dietitian'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 50
  });
  assert.equal(matches, false);
});

test('7. Missing follower count is excluded when the filter is enabled', () => {
  const lead = { ...baseLead, instagramFollowers: undefined, connectionsOrFollowers: undefined };
  const matches = matchesInstagramFollowersFilter(lead, {
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    jobTitles: ['Dietitian'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 50
  });
  assert.equal(matches, false);
});

test('8. Empty follower inputs disable follower filtering', () => {
  const lead = { ...baseLead, instagramFollowers: undefined };
  const matches = matchesInstagramFollowersFilter(lead, {
    minInstagramFollowers: undefined,
    maxInstagramFollowers: undefined,
    jobTitles: ['Dietitian'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 50
  });
  assert.equal(matches, true);
});

test('9. Minimum greater than maximum produces a validation error', () => {
  assert.throws(() => {
    matchesInstagramFollowersFilter(baseLead, {
      minInstagramFollowers: 5000,
      maxInstagramFollowers: 1000,
      jobTitles: ['Dietitian'],
      industry: [],
      country: 'India',
      seniority: [],
      companySize: [],
      maxLeads: 50
    });
  }, /Minimum followers cannot be greater than maximum followers/);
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

test('11. Pipeline E2E: Enrichment runs BEFORE mandatory validation & follower extraction across all 8 regression scenarios', async () => {
  const { SalesPilotMapsProvider } = await import('../src/server/salesPilotMapsProvider');
  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;

  SalesPilotMapsProvider.resetDiagnostics();
  process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/v1/googlemaps/search';
  process.env.SALESPILOT_MAPS_API_KEY = 'test_m2m_key_pipeline';

  const mockCandidates = [
    // 1 & 2 & 3: Maps gives phone + website (NO email, NO Instagram); Website yields email + @inrange_ig; Instagram HTML gives 1,250 followers (inside 500..2000)
    {
      businessName: 'Wellness Studio Alpha',
      address: '100 Main St, Austin, TX, USA',
      phone: '+1 512 555 0101',
      website: 'https://alpha-wellness.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1001'
    },
    // 4a: Below min followers (250 < 500)
    {
      businessName: 'Small Clinic BelowMin',
      address: '102 Main St, Austin, TX, USA',
      phone: '+1 512 555 0102',
      website: 'https://belowmin.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1002'
    },
    // 4b: Above max followers (15,000 > 2,000)
    {
      businessName: 'Mega Spa AboveMax',
      address: '103 Main St, Austin, TX, USA',
      phone: '+1 512 555 0103',
      website: 'https://abovemax.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1003'
    },
    // 5: Instagram found, follower count unavailable (login-wall SPA)
    {
      businessName: 'LoginWall Clinic NoFollowers',
      address: '104 Main St, Austin, TX, USA',
      phone: '+1 512 555 0104',
      website: 'https://loginwall.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1004'
    },
    // 7: Inaccessible website (network/HTTP 500 fetch failure -> attributed to invalidWebsite, not missingEmail)
    {
      businessName: 'Broken Site Clinic',
      address: '105 Main St, Austin, TX, USA',
      phone: '+1 512 555 0105',
      website: 'https://broken-site.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1005'
    },
    // Missing email even after successful website inspection
    {
      businessName: 'NoEmail Website Clinic',
      address: '106 Main St, Austin, TX, USA',
      phone: '+1 512 555 0106',
      website: 'https://noemail.co',
      category: 'Wellness Clinic',
      sourceReference: 'https://maps.google.com/?cid=1006'
    },
    // Missing phone on Maps and website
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

    // Website fixtures
    if (urlStr.startsWith('https://alpha-wellness.co')) {
      return new Response(
        '<html><body><a href="mailto:hello@alpha-wellness.co">Email</a><a href="https://www.instagram.com/inrange_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://belowmin.co')) {
      return new Response(
        '<html><body><a href="mailto:team@belowmin.co">Email</a><a href="https://www.instagram.com/belowmin_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://abovemax.co')) {
      return new Response(
        '<html><body><a href="mailto:info@abovemax.co">Email</a><a href="https://www.instagram.com/abovemax_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://loginwall.co')) {
      return new Response(
        '<html><body><a href="mailto:hello@loginwall.co">Email</a><a href="https://www.instagram.com/loginwall_ig/">IG</a></body></html>',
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

    // Instagram profile fixtures
    if (urlStr.includes('instagram.com/inrange_ig')) {
      return new Response(
        '<html><head><meta property="og:title" content="@inrange_ig" /><meta property="og:description" content="1,250 Followers, 120 Following, 45 Posts" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/belowmin_ig')) {
      return new Response(
        '<html><head><meta property="og:title" content="@belowmin_ig" /><meta property="og:description" content="250 Followers, 90 Following, 12 Posts" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/abovemax_ig')) {
      return new Response(
        '<html><head><meta property="og:title" content="@abovemax_ig" /><meta property="og:description" content="15K Followers, 300 Following, 200 Posts" /></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/loginwall_ig')) {
      return new Response('<html><head><title>Instagram</title></head><body>Login wall SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }

    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  try {
    // Run A: Follower range enabled (500 - 2000)
    const filteredRun = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Wellness Clinic',
      country: 'USA',
      city: 'Austin',
      enrichContacts: true,
      minInstagramFollowers: 500,
      maxInstagramFollowers: 2000
    });

    assert.equal(filteredRun.searchReport.candidatesDiscovered, 7);
    assert.equal(filteredRun.leads.length, 1, 'Only Wellness Studio Alpha passes all mandatory + follower range checks');
    assert.equal(filteredRun.leads[0].companyName, 'Wellness Studio Alpha');
    assert.equal(filteredRun.leads[0].businessEmail, 'hello@alpha-wellness.co');
    assert.equal(filteredRun.leads[0].instagramFollowers, 1250);
    assert.equal(filteredRun.leads[0].emailVerificationStatus, 'VERIFIED');
    assert.equal(filteredRun.leads[0].websiteVerificationStatus, 'VERIFIED');
    assert.equal(filteredRun.leads[0].phoneVerificationStatus, 'FOUND_NOT_VERIFIED');
    assert.equal(filteredRun.leads[0].linkedInVerificationStatus, 'NOT_FOUND');

    assert.equal(filteredRun.exclusionBreakdown.instagramFollowersBelowMin, 1);
    assert.equal(filteredRun.exclusionBreakdown.instagramFollowersAboveMax, 1);
    assert.equal(filteredRun.exclusionBreakdown.instagramFollowersUnavailable, 1);
    assert.equal(filteredRun.exclusionBreakdown.invalidWebsite, 1, 'Broken site must be attributed to invalidWebsite, not missingEmail');
    assert.equal(filteredRun.exclusionBreakdown.missingEmail, 1);
    assert.equal(filteredRun.exclusionBreakdown.missingPhone, 1);
    assert.equal(filteredRun.exclusionBreakdown.totalExcluded, 6);
    assert.equal(filteredRun.searchReport.reconciled, true);
    assert.equal(
      filteredRun.leads.length + filteredRun.exclusionBreakdown.totalExcluded,
      filteredRun.searchReport.candidatesDiscovered
    );

    // Run B: Follower filtering disabled (empty min/max) -> all 4 leads with full mandatory contact info qualify
    const unfilteredRun = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Wellness Clinic',
      country: 'USA',
      city: 'Austin',
      enrichContacts: true,
      minInstagramFollowers: undefined,
      maxInstagramFollowers: undefined
    });

    assert.equal(unfilteredRun.leads.length, 4);
    assert.equal(unfilteredRun.exclusionBreakdown.instagramFollowersBelowMin, 0);
    assert.equal(unfilteredRun.exclusionBreakdown.instagramFollowersAboveMax, 0);
    assert.equal(unfilteredRun.exclusionBreakdown.instagramFollowersUnavailable, 0);
    assert.equal(unfilteredRun.exclusionBreakdown.totalExcluded, 3);
    assert.equal(unfilteredRun.searchReport.reconciled, true);

    // Run C: Range that rejects ALL candidates (e.g. 50,000 - 100,000) -> 0 final leads, exact reconciliation
    const zeroResultRun = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Wellness Clinic',
      country: 'USA',
      city: 'Austin',
      enrichContacts: true,
      minInstagramFollowers: 50000,
      maxInstagramFollowers: 100000
    });

    assert.equal(zeroResultRun.leads.length, 0);
    assert.equal(zeroResultRun.exclusionBreakdown.instagramFollowersBelowMin, 3);
    assert.equal(zeroResultRun.exclusionBreakdown.instagramFollowersUnavailable, 1);
    assert.equal(zeroResultRun.exclusionBreakdown.invalidWebsite, 1);
    assert.equal(zeroResultRun.exclusionBreakdown.missingEmail, 1);
    assert.equal(zeroResultRun.exclusionBreakdown.missingPhone, 1);
    assert.equal(zeroResultRun.exclusionBreakdown.totalExcluded, 7);
    assert.equal(zeroResultRun.searchReport.reconciled, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    SalesPilotMapsProvider.resetDiagnostics();
  }
});

test('12. Instagram PROFILE_FOUND is distinguished from FOLLOWER_COUNT_UNAVAILABLE with error reason & timestamp', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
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
    assert.equal(res.instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(res.instagramFollowerStatus, 'FOLLOWER_COUNT_UNAVAILABLE');
    assert.equal(res.instagramFollowers, undefined);
    assert.equal(res.instagramFollowersSource, undefined);
    assert.ok(res.instagramFollowersRetrievedAt);
    assert.match(res.instagramFollowerErrorReason || '', /accounts\/login|auth wall/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('13. Reliable Instagram follower count stores source & timestamp (Instagram public profile & Website JSON-LD InteractionCounter)', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const { mergeEnrichmentIntoLead } = await import('../src/server/leadEnrichmentService');
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr.startsWith('https://pubcount.co')) {
      return new Response(
        '<html><body><a href="mailto:hello@pubcount.co">Mail</a><a href="https://www.instagram.com/pubcount_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/pubcount_ig')) {
      return new Response(
        '<html><head><meta property="og:title" content="@pubcount_ig" /><script>window._sharedData={"followers_count":1840};</script></head></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://jsonldcount.co')) {
      return new Response(
        `<html><head><script type="application/ld+json">{
          "@context":"https://schema.org",
          "@type":"Organization",
          "name":"JsonLd Clinic",
          "email":"info@jsonldcount.co",
          "sameAs":["https://www.instagram.com/jsonldcount_ig/"],
          "interactionStatistic":{
            "@type":"InteractionCounter",
            "interactionType":"https://schema.org/FollowAction",
            "interactionService":{"@type":"WebSite","name":"Instagram","url":"https://www.instagram.com/jsonldcount_ig/"},
            "userInteractionCount":925
          }
        }</script></head><body></body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('instagram.com/jsonldcount_ig')) {
      return new Response('<html><head><title>Instagram</title></head><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const r1 = await InstagramDiscoveryService.discoverForLead({
      fullName: 'PubCount Clinic',
      companyName: 'PubCount Clinic',
      businessWebsite: 'https://pubcount.co'
    });
    assert.equal(r1.instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(r1.instagramFollowerStatus, 'RETRIEVED');
    assert.equal(r1.instagramFollowers, 1840);
    assert.equal(r1.instagramFollowersSource, 'Instagram Public Profile');
    assert.ok(r1.instagramFollowersRetrievedAt);

    const r2 = await InstagramDiscoveryService.discoverForLead({
      fullName: 'JsonLd Clinic',
      companyName: 'JsonLd Clinic',
      businessWebsite: 'https://jsonldcount.co'
    });
    assert.equal(r2.instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(r2.instagramFollowerStatus, 'RETRIEVED');
    assert.equal(r2.instagramFollowers, 925);
    assert.equal(r2.instagramFollowersSource, 'Website JSON-LD (InteractionCounter)');
    assert.ok(r2.instagramFollowersRetrievedAt);

    const merged = mergeEnrichmentIntoLead(
      { ...baseLead, businessEmail: undefined, instagramFollowers: undefined },
      r2
    );
    assert.equal(merged.instagramFollowerStatus, 'RETRIEVED');
    assert.equal(merged.instagramFollowers, 925);
    assert.equal(merged.instagramFollowersSource, 'Website JSON-LD (InteractionCounter)');
    assert.ok(merged.instagramFollowersRetrievedAt);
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
      instagramFollowers: undefined,
      enrichedAt: '2026-11-29T00:00:00.000Z'
    },
    // 2. Enrichment timed out AND also missing email -> primary: otherErrors, secondary: alsoMissingEmail + enrichmentIncomplete
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=2',
      businessEmail: undefined,
      instagramFollowers: undefined,
      enrichmentError: 'Enrichment timed out before completion'
    },
    // 3. Genuine missing email after completed enrichment -> primary: missingEmail
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=3',
      businessEmail: undefined,
      instagramFollowers: undefined,
      enrichedAt: '2026-11-29T00:00:00.000Z'
    },
    // 4. Genuine missing phone -> primary: missingPhone
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=4',
      businessPhone: undefined,
      instagramFollowers: undefined,
      enrichedAt: '2026-11-29T00:00:00.000Z'
    },
    // 5. Qualifying lead with IG profile found, no follower count
    {
      ...baseLead,
      profileUrl: 'https://maps.google.com/?cid=5',
      instagramUsername: 'dietdivine_official',
      instagramProfileUrl: 'https://www.instagram.com/dietdivine_official/',
      instagramProfileStatus: 'PROFILE_FOUND',
      instagramFollowerStatus: 'FOLLOWER_COUNT_UNAVAILABLE',
      instagramFollowers: undefined,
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
  assert.equal(res.searchReport.followerCountRetrieved, 0);
  assert.equal(res.searchReport.instagramFollowersUnavailable, 1);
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
    assert.equal(result.searchReport.followerCountRetrieved, 0);
    assert.equal(result.searchReport.instagramFollowersUnavailable, 20);
    assert.equal(result.leads.length, 20);
    assert.equal(result.exclusionBreakdown.otherErrors, 0);
    assert.equal(result.searchReport.reconciled, true);
    assert.equal(result.leads[19].emailSourceUrl, 'https://nutriclinic20.co.in/contact');
    assert.equal(result.leads[19].instagramProfileStatus, 'PROFILE_FOUND');
    assert.equal(result.leads[19].instagramFollowerStatus, 'FOLLOWER_COUNT_UNAVAILABLE');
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
    assert.equal(res.perLeadDiagnostics[0].followerExtractionStatus, 'FOLLOWER_COUNT_UNAVAILABLE');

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

test('23. 500-2000 boundary filtering, null-safety, and follower normalization rules', () => {
  // Normalization checks
  assert.equal(normalizeFollowerCount(null), undefined);
  assert.equal(normalizeFollowerCount(undefined), undefined);
  assert.equal(normalizeFollowerCount(''), undefined);
  assert.equal(normalizeFollowerCount('N/A'), undefined);
  assert.equal(normalizeFollowerCount('FOLLOWER_COUNT_UNAVAILABLE'), undefined);
  assert.equal(normalizeFollowerCount('500+ connections'), undefined);
  assert.equal(normalizeFollowerCount('1,250'), 1250);
  assert.equal(normalizeFollowerCount('1.5k'), 1500);
  assert.equal(normalizeFollowerCount('850 followers'), 850);

  // LinkedIn connections string must not masquerade as Instagram followers
  assert.equal(
    getLeadFollowerCount({
      ...baseLead,
      instagramFollowers: undefined,
      connectionsOrFollowers: '500+ connections'
    }),
    undefined
  );

  // Null min/max bounds must NOT activate follower filtering
  assert.equal(
    isFollowerFilterActive({
      minInstagramFollowers: null as any,
      maxInstagramFollowers: null as any,
      jobTitles: ['Dietitian'],
      industry: [],
      country: 'India',
      seniority: [],
      companySize: [],
      maxLeads: 50
    }),
    false
  );

  const candidates: RawLead[] = [
    { ...baseLead, companyName: 'Exact Min 500', profileUrl: 'https://maps.google.com/?cid=9001', instagramUsername: 'min500', instagramFollowers: 500 },
    { ...baseLead, companyName: 'Exact Max 2000', profileUrl: 'https://maps.google.com/?cid=9002', instagramUsername: 'max2000', instagramFollowers: 2000 },
    { ...baseLead, companyName: 'Below 499', profileUrl: 'https://maps.google.com/?cid=9003', instagramUsername: 'below499', instagramFollowers: 499 },
    { ...baseLead, companyName: 'Above 2001', profileUrl: 'https://maps.google.com/?cid=9004', instagramUsername: 'above2001', instagramFollowers: 2001 },
    { ...baseLead, companyName: 'Null Count', profileUrl: 'https://maps.google.com/?cid=9005', instagramUsername: 'nullcount', instagramFollowers: null as any },
    { ...baseLead, companyName: 'Empty Snake Count', profileUrl: 'https://maps.google.com/?cid=9006', instagramUsername: 'emptysnake', instagramFollowers: undefined, instagram_followers: '' } as any,
    { ...baseLead, companyName: 'Within Missing Email', profileUrl: 'https://maps.google.com/?cid=9007', businessEmail: undefined, instagramUsername: 'nomail1200', instagramFollowers: 1200 }
  ];

  const res = filterAndDeduplicateLeads(candidates, {
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    jobTitles: ['Dietitian'],
    industry: [],
    country: 'India',
    seniority: [],
    companySize: [],
    maxLeads: 50
  });

  // Exact 500 & 2000 qualify; Missing Email still excluded even if followers are in range
  assert.equal(res.finalUniqueLeads.length, 2);
  assert.deepEqual(
    res.finalUniqueLeads.map((l) => l.companyName),
    ['Exact Min 500', 'Exact Max 2000']
  );

  assert.equal(res.exclusionBreakdown.instagramFollowersBelowMin, 1);
  assert.equal(res.exclusionBreakdown.instagramFollowersAboveMax, 1);
  // Null & empty counts must NEVER be coerced to 0 / BelowMin; must be FOLLOWER_COUNT_UNAVAILABLE
  assert.equal(res.exclusionBreakdown.instagramFollowersUnavailable, 2);
  assert.equal(res.exclusionBreakdown.missingEmail, 1);

  assert.equal(res.searchReport.followerFilterActive, true);
  assert.equal(res.searchReport.followerRangeMin, 500);
  assert.equal(res.searchReport.followerRangeMax, 2000);
  assert.equal(res.searchReport.instagramFollowersBelowMin, 1);
  assert.equal(res.searchReport.instagramFollowersAboveMax, 1);
  assert.equal(res.searchReport.instagramFollowersExcludedUnavailable, 2);
  assert.equal(res.searchReport.instagramFollowersWithinRange, 3);
  assert.equal(res.searchReport.reconciled, true);
});

test('24. Authorized Meta Instagram Graph API (business_discovery) retrieves follower counts and redacts token on errors', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const { SalesPilotMapsProvider } = await import('../src/server/salesPilotMapsProvider');

  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const prevIgToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const prevIgAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const originalFetch = globalThis.fetch;

  SalesPilotMapsProvider.resetDiagnostics();
  process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/v1/googlemaps/search';
  process.env.SALESPILOT_MAPS_API_KEY = 'sp_key_test';
  process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAG_SECRET_IG_TOKEN_998877';
  process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = '17841400000000001';

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://salespilot.example.com/api/v1/googlemaps/search') {
      return new Response(
        JSON.stringify({
          results: [
            {
              businessName: 'Graph Qualified Clinic',
              phone: '+91 98200 10101',
              website: 'https://graph-qualified.in',
              sourceReference: 'https://maps.google.com/?cid=801'
            },
            {
              businessName: 'Graph Below Min Clinic',
              phone: '+91 98200 10102',
              website: 'https://graph-below.in',
              sourceReference: 'https://maps.google.com/?cid=802'
            },
            {
              businessName: 'Graph Personal Account Clinic',
              phone: '+91 98200 10103',
              website: 'https://graph-personal.in',
              sourceReference: 'https://maps.google.com/?cid=803'
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.startsWith('https://graph-qualified.in')) {
      return new Response(
        '<html><body><a href="mailto:care@graph-qualified.in">Email</a><a href="https://instagram.com/clinic_qualified/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://graph-below.in')) {
      return new Response(
        '<html><body><a href="mailto:care@graph-below.in">Email</a><a href="https://instagram.com/clinic_below/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://graph-personal.in')) {
      return new Response(
        '<html><body><a href="mailto:care@graph-personal.in">Email</a><a href="https://instagram.com/clinic_personal/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }

    if (urlStr.includes('graph.facebook.com/v26.0/17841400000000001')) {
      if (urlStr.includes('clinic_qualified')) {
        return new Response(
          JSON.stringify({
            business_discovery: {
              username: 'clinic_qualified',
              followers_count: 1450
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('clinic_below')) {
        return new Response(
          JSON.stringify({
            business_discovery: {
              username: 'clinic_below',
              followers_count: 320
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('clinic_personal')) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'Cannot find User for token EAAG_SECRET_IG_TOKEN_998877'
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    if (urlStr.includes('instagram.com/')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.instagram.com/accounts/login/' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const graphSingle = await InstagramDiscoveryService.fetchFollowerCountViaGraphApi('clinic_qualified');
    assert.equal(graphSingle.found, true);
    assert.equal(graphSingle.followerCount, 1450);
    assert.equal(graphSingle.source, 'Instagram Graph API (business_discovery)');

    const graphErr = await InstagramDiscoveryService.fetchFollowerCountViaGraphApi('clinic_personal');
    assert.equal(graphErr.found, false);
    assert.equal(
      (graphErr.errorReason || '').includes('EAAG_SECRET_IG_TOKEN_998877'),
      false,
      'Access token must always be redacted from error messages'
    );

    const pipeline = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Clinical Dietitian',
      country: 'India',
      enrichContacts: true,
      minInstagramFollowers: 500,
      maxInstagramFollowers: 2000
    });

    assert.equal(pipeline.leads.length, 1);
    assert.equal(pipeline.leads[0].companyName, 'Graph Qualified Clinic');
    assert.equal(pipeline.leads[0].instagramFollowers, 1450);
    assert.equal(pipeline.leads[0].instagramFollowersSource, 'Instagram Graph API (business_discovery)');
    assert.equal(pipeline.searchReport.instagramProfileFound, 3);
    assert.equal(pipeline.searchReport.followerCountRetrieved, 2);
    assert.equal(pipeline.searchReport.instagramFollowersWithinRange, 1);
    assert.equal(pipeline.searchReport.instagramFollowersBelowMin, 1);
    assert.equal(pipeline.searchReport.instagramFollowersAboveMax, 0);
    assert.equal(pipeline.searchReport.instagramFollowersExcludedUnavailable, 1);
    assert.equal(pipeline.searchReport.reconciled, true);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    if (prevIgToken !== undefined) process.env.INSTAGRAM_ACCESS_TOKEN = prevIgToken;
    else delete process.env.INSTAGRAM_ACCESS_TOKEN;
    if (prevIgAccountId !== undefined) process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = prevIgAccountId;
    else delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    SalesPilotMapsProvider.resetDiagnostics();
  }
});

test('25. Classifies Meta Graph API AUTH_ERROR, PERMISSION_ERROR, and RATE_LIMIT accurately in searchReport and diagnostics without leaking tokens', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const { SalesPilotMapsProvider } = await import('../src/server/salesPilotMapsProvider');

  assert.equal(
    InstagramDiscoveryService.classifyGraphApiError(
      400,
      { error: { code: 190, message: 'Error validating access token: The session is invalid because the user logged out.' } },
      'Error validating access token: The session is invalid because the user logged out.'
    ),
    'AUTH_ERROR'
  );
  assert.equal(
    InstagramDiscoveryService.classifyGraphApiError(
      403,
      { error: { code: 10, message: 'Application does not have permission for this action' } },
      'Application does not have permission for this action'
    ),
    'PERMISSION_ERROR'
  );
  assert.equal(
    InstagramDiscoveryService.classifyGraphApiError(
      429,
      { error: { code: 4, message: 'Application request limit reached' } },
      'Application request limit reached'
    ),
    'RATE_LIMIT'
  );

  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const prevIgToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const prevIgAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const originalFetch = globalThis.fetch;

  SalesPilotMapsProvider.resetDiagnostics();
  process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/v1/googlemaps/search';
  process.env.SALESPILOT_MAPS_API_KEY = 'sp_key_diag';
  process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAG_EXPIRED_SESSION_SECRET_TOKEN';
  process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = '17841400000000002';

  const igDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
  assert.equal(igDiag.configured, true);
  assert.equal(igDiag.hasAccessToken, true);
  assert.equal(igDiag.hasAccountId, true);
  assert.equal(JSON.stringify(igDiag).includes('EAAG_EXPIRED_SESSION_SECRET_TOKEN'), false);

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://salespilot.example.com/api/v1/googlemaps/search') {
      return new Response(
        JSON.stringify({
          results: [
            {
              businessName: 'Clinic One',
              phone: '+91 98200 20201',
              website: 'https://clinic-one.in',
              sourceReference: 'https://maps.google.com/?cid=901'
            },
            {
              businessName: 'Clinic Two',
              phone: '+91 98200 20202',
              website: 'https://clinic-two.in',
              sourceReference: 'https://maps.google.com/?cid=902'
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.startsWith('https://clinic-one.in')) {
      return new Response(
        '<html><body><a href="mailto:hi@clinic-one.in">Email</a><a href="https://instagram.com/clinic_one_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.startsWith('https://clinic-two.in')) {
      return new Response(
        '<html><body><a href="mailto:hi@clinic-two.in">Email</a><a href="https://instagram.com/clinic_two_ig/">IG</a></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr.includes('graph.facebook.com')) {
      return new Response(
        JSON.stringify({
          error: {
            code: 190,
            message:
              'Error validating access token: The session is invalid because the user logged out. Token EAAG_EXPIRED_SESSION_SECRET_TOKEN'
          }
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (urlStr.includes('instagram.com/')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.instagram.com/accounts/login/' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const pipeline = await SalesPilotMapsProvider.discoverAndEnrichBusinesses({
      niche: 'Clinical Dietitian',
      country: 'India',
      enrichContacts: true,
      minInstagramFollowers: 500,
      maxInstagramFollowers: 2000
    });

    assert.equal(pipeline.leads.length, 0);
    assert.equal(pipeline.searchReport.instagramProfileFound, 2);
    assert.equal(pipeline.searchReport.followerCountRetrieved, 0);
    assert.equal(pipeline.searchReport.followerApiRequestsAttempted, 2);
    assert.equal(pipeline.searchReport.followerApiAuthFailures, 2);
    assert.equal(pipeline.searchReport.followerApiPermissionFailures, 0);
    assert.equal(pipeline.searchReport.followerApiRateLimits, 0);
    assert.equal(pipeline.searchReport.followerApiStatus, 'AUTH_FAILED');
    assert.match(pipeline.searchReport.followerApiFailureMessage || '', /session is invalid because the user logged out/i);
    assert.equal(
      JSON.stringify(pipeline).includes('EAAG_EXPIRED_SESSION_SECRET_TOKEN'),
      false,
      'Access token must never appear in pipeline output or diagnostics'
    );
    assert.equal(pipeline.perLeadDiagnostics[0].followerErrorCategory, 'AUTH_ERROR');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    if (prevIgToken !== undefined) process.env.INSTAGRAM_ACCESS_TOKEN = prevIgToken;
    else delete process.env.INSTAGRAM_ACCESS_TOKEN;
    if (prevIgAccountId !== undefined) process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = prevIgAccountId;
    else delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    SalesPilotMapsProvider.resetDiagnostics();
    const { InstagramDiscoveryService: IgSvc } = await import('../src/server/instagramDiscoveryService');
    IgSvc.resetGraphDiagnostics();
  }
});

test('26. Secure Instagram Graph token-validation diagnostic verifies config, shows sanitized OAuthException 190, and only reports Connected after live business_discovery succeeds', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const prevIgToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const prevIgAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const prevIgVersion = process.env.INSTAGRAM_GRAPH_API_VERSION;
  const originalFetch = globalThis.fetch;

  InstagramDiscoveryService.resetGraphDiagnostics();

  try {
    // 1. Missing or placeholder credentials -> Not Configured (never Connected or Configured)
    delete process.env.INSTAGRAM_ACCESS_TOKEN;
    delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    const unconfiguredDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(unconfiguredDiag.configured, false);
    assert.equal(unconfiguredDiag.hasAccessToken, false);
    assert.equal(unconfiguredDiag.hasAccountId, false);
    assert.equal(unconfiguredDiag.connectionStatus, 'Not Configured');

    process.env.INSTAGRAM_ACCESS_TOKEN = 'your-instagram-access-token';
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = 'your-instagram-business-account-id';
    const placeholderDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(placeholderDiag.configured, false);
    assert.equal(placeholderDiag.hasAccessToken, false);
    assert.equal(placeholderDiag.hasAccountId, false);
    assert.equal(placeholderDiag.accountIdMasked, null);
    assert.equal(placeholderDiag.connectionStatus, 'Not Configured');
    const placeholderVal = await InstagramDiscoveryService.validateGraphApiToken({ testUsername: 'instagram' });
    assert.equal(placeholderVal.configured, false);
    assert.equal(placeholderVal.connectionStatus, 'Not Configured');
    assert.equal(placeholderVal.authenticated, false);
    assert.match(placeholderVal.errorMessage || '', /placeholder detected/i);
    InstagramDiscoveryService.resetGraphDiagnostics();

    // 2. Credentials configured + custom Graph API version, not yet tested -> Not Tested (never Connected)
    process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAG_LIVE_OR_TEST_TOKEN_SECRET_VALUE';
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = '17841400998877665';
    process.env.INSTAGRAM_GRAPH_API_VERSION = 'v22.0';

    const untestedDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(untestedDiag.configured, true);
    assert.equal(untestedDiag.hasAccessToken, true);
    assert.equal(untestedDiag.hasAccountId, true);
    assert.equal(untestedDiag.accountIdValidFormat, true);
    assert.equal(untestedDiag.accountIdMasked, '1784***7665');
    assert.equal(untestedDiag.apiVersion, 'v22.0');
    assert.equal(untestedDiag.connectionStatus, 'Not Tested');
    assert.equal(JSON.stringify(untestedDiag).includes('EAAG_LIVE_OR_TEST_TOKEN_SECRET_VALUE'), false);

    // 3. Meta Graph API returns OAuthException code 190 -> Authentication Failed + exact sanitized error
    globalThis.fetch = (async () => {
      return new Response(
        JSON.stringify({
          error: {
            message:
              'Error validating access token: The session is invalid because the user logged out. access_token=EAAG_LIVE_OR_TEST_TOKEN_SECRET_VALUE',
            type: 'OAuthException',
            code: 190
          }
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const failedVal = await InstagramDiscoveryService.validateGraphApiToken({ testUsername: 'instagram' });
    assert.equal(failedVal.configured, true);
    assert.equal(failedVal.authenticated, false);
    assert.equal(failedVal.connectionStatus, 'Authentication Failed');
    assert.equal(failedVal.errorCode, 190);
    assert.equal(failedVal.followerCountReturned, false);
    assert.match(failedVal.errorMessage || '', /session is invalid because the user logged out/i);
    assert.equal(
      JSON.stringify(failedVal).includes('EAAG_LIVE_OR_TEST_TOKEN_SECRET_VALUE'),
      false,
      'Access token must strictly be redacted from validation response'
    );
    assert.equal(InstagramDiscoveryService.getGraphApiDiagnostics().connectionStatus, 'Authentication Failed');

    // 4. Real Graph API auth + business_discovery succeeds -> Connected + follower_count returned
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      assert.ok(urlStr.includes('graph.facebook.com/v22.0/17841400998877665'));
      if (urlStr.includes('fields=id,username,name,followers_count')) {
        return new Response(
          JSON.stringify({
            id: '17841400998877665',
            username: 'our_business_account',
            name: 'Our Business Account',
            followers_count: 1420
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('business_discovery.username(diet_creator_demo)')) {
        return new Response(
          JSON.stringify({
            business_discovery: {
              username: 'diet_creator_demo',
              name: 'Diet Creator Demo',
              followers_count: 1280
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const okVal = await InstagramDiscoveryService.validateGraphApiToken({
      testUsername: 'diet_creator_demo'
    });
    assert.equal(okVal.configured, true);
    assert.equal(okVal.authenticated, true);
    assert.equal(okVal.connectionStatus, 'Connected');
    assert.equal(okVal.businessDiscoveryTested, true);
    assert.equal(okVal.testedUsername, 'diet_creator_demo');
    assert.equal(okVal.followerCountReturned, true);
    assert.equal(okVal.followerCount, 1280);
    assert.equal(okVal.accountProfile?.username, 'our_business_account');
    assert.equal(okVal.errorMessage, null);
    assert.equal(JSON.stringify(okVal).includes('EAAG_LIVE_OR_TEST_TOKEN_SECRET_VALUE'), false);

    const postSuccessDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(postSuccessDiag.connectionStatus, 'Connected');
    assert.equal(postSuccessDiag.authenticated, true);
    assert.equal(postSuccessDiag.lastFollowerCountReturned, true);
    assert.equal(postSuccessDiag.lastFollowerCount, 1280);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevIgToken !== undefined) process.env.INSTAGRAM_ACCESS_TOKEN = prevIgToken;
    else delete process.env.INSTAGRAM_ACCESS_TOKEN;
    if (prevIgAccountId !== undefined) process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = prevIgAccountId;
    else delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    if (prevIgVersion !== undefined) process.env.INSTAGRAM_GRAPH_API_VERSION = prevIgVersion;
    else delete process.env.INSTAGRAM_GRAPH_API_VERSION;
    InstagramDiscoveryService.resetGraphDiagnostics();
  }
});

test('27. Meta Graph API v26.0 validates both connected accounts (287 and 0 followers), tracks unavailable profiles vs permission errors, and supports IG Login fallback', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const prevIgToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const prevIgAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const prevIgVersion = process.env.INSTAGRAM_GRAPH_API_VERSION;
  const originalFetch = globalThis.fetch;

  InstagramDiscoveryService.resetGraphDiagnostics();
  delete process.env.INSTAGRAM_GRAPH_API_VERSION;

  try {
    process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAG_REGENERATED_VALID_TOKEN_XYZ';
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = '17841465081227107';

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      assert.ok(urlStr.includes('graph.facebook.com/v26.0/'), `Expected v26.0 default in ${urlStr}`);

      if (urlStr.includes('/17841465081227107?') && urlStr.includes('fields=id,username,name,followers_count')) {
        return new Response(
          JSON.stringify({
            id: '17841465081227107',
            username: 'itz.lucifer_3080',
            name: 'Lucifer Test',
            followers_count: 287
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr.includes('/17841476666328800?') && urlStr.includes('fields=id,username,name,followers_count')) {
        return new Response(
          JSON.stringify({
            id: '17841476666328800',
            username: 'elite.waveio',
            name: 'Elite Waveio',
            followers_count: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr.includes('business_discovery.username(itz.lucifer_3080)')) {
        return new Response(
          JSON.stringify({
            business_discovery: {
              username: 'itz.lucifer_3080',
              followers_count: 287
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr.includes('business_discovery.username(elite.waveio)')) {
        return new Response(
          JSON.stringify({
            business_discovery: {
              username: 'elite.waveio',
              followers_count: 0
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr.includes('business_discovery.username(personal_private_user)')) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'Invalid user id',
              type: 'IGApiException',
              code: 803,
              error_subcode: 2207013
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr.includes('business_discovery.username(restricted_target)')) {
        return new Response(
          JSON.stringify({
            error: {
              message: '(#10) Application does not have permission for this action',
              type: 'OAuthException',
              code: 10
            }
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    // Account 1: 17841465081227107 (itz.lucifer_3080, 287 followers)
    const acct1 = await InstagramDiscoveryService.validateGraphApiToken({
      igBusinessAccountId: '17841465081227107',
      testUsername: 'itz.lucifer_3080'
    });
    assert.equal(acct1.apiVersion, 'v26.0');
    assert.equal(acct1.authenticated, true);
    assert.equal(acct1.connectionStatus, 'Connected');
    assert.equal(acct1.accountProfile?.username, 'itz.lucifer_3080');
    assert.equal(acct1.accountProfile?.followersCount, 287);
    assert.equal(acct1.followerCountReturned, true);
    assert.equal(acct1.followerCount, 287);
    assert.equal(JSON.stringify(acct1).includes('EAAG_REGENERATED_VALID_TOKEN_XYZ'), false);

    // Account 2: 17841476666328800 (elite.waveio, 0 followers -> 0 is numeric and valid, never null)
    const acct2 = await InstagramDiscoveryService.validateGraphApiToken({
      igBusinessAccountId: '17841476666328800',
      testUsername: 'elite.waveio'
    });
    assert.equal(acct2.apiVersion, 'v26.0');
    assert.equal(acct2.authenticated, true);
    assert.equal(acct2.connectionStatus, 'Connected');
    assert.equal(acct2.accountProfile?.username, 'elite.waveio');
    assert.equal(acct2.accountProfile?.followersCount, 0);
    assert.equal(acct2.followerCountReturned, true);
    assert.equal(acct2.followerCount, 0);

    // Unavailable personal/private target profile -> NOT_FOUND / unavailableProfiles++ without invalidating token
    const unavailLookup = await InstagramDiscoveryService.fetchFollowerCountViaGraphApi('personal_private_user');
    assert.equal(unavailLookup.found, false);
    assert.equal(unavailLookup.followerCount, undefined);
    assert.equal(unavailLookup.errorCategory, 'NOT_FOUND');

    // Permission-restricted external discovery -> PERMISSION_ERROR / permissionErrors++
    const permLookup = await InstagramDiscoveryService.fetchFollowerCountViaGraphApi('restricted_target');
    assert.equal(permLookup.found, false);
    assert.equal(permLookup.errorCategory, 'PERMISSION_ERROR');

    const statsDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.ok((statsDiag.runtimeStats?.apiSuccesses ?? 0) >= 2);
    assert.ok((statsDiag.runtimeStats?.unavailableProfiles ?? 0) >= 1);
    assert.ok((statsDiag.runtimeStats?.permissionErrors ?? 0) >= 1);

    // Instagram Login token (IGAA...) authenticates connected account via graph.instagram.com
    // while accurately reporting external business_discovery requires Facebook Login
    InstagramDiscoveryService.resetGraphDiagnostics();
    process.env.INSTAGRAM_ACCESS_TOKEN = 'IGAA_INSTAGRAM_LOGIN_TEST_TOKEN';
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = '17841465081227107';

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      assert.ok(urlStr.includes('graph.instagram.com/v26.0/17841465081227107'));
      return new Response(
        JSON.stringify({
          id: '17841465081227107',
          user_id: '17841465081227107',
          username: 'itz.lucifer_3080',
          followers_count: 287
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const igSelfCheck = await InstagramDiscoveryService.validateGraphApiToken({
      testUsername: 'itz.lucifer_3080'
    });
    assert.equal(igSelfCheck.endpointHost, 'graph.instagram.com');
    assert.equal(igSelfCheck.authenticated, true);
    assert.equal(igSelfCheck.connectionStatus, 'Connected');
    assert.equal(igSelfCheck.followerCount, 287);

    const igExternalCheck = await InstagramDiscoveryService.validateGraphApiToken({
      testUsername: 'external_business_prospect'
    });
    assert.equal(igExternalCheck.authenticated, true);
    assert.equal(igExternalCheck.connectionStatus, 'Permission Error');
    assert.equal(igExternalCheck.followerCountReturned, false);
    assert.match(igExternalCheck.errorMessage || '', /Facebook Login token/i);

    // Inclusive filter verification with verified 0 and 287 counts
    const range0to500 = filterAndDeduplicateLeads(
      [
        { ...baseLead, companyName: 'Zero Followers', profileUrl: 'https://maps.google.com/?cid=7001', instagramUsername: 'elite.waveio', instagramFollowers: 0 },
        { ...baseLead, companyName: 'Lucifer 287', profileUrl: 'https://maps.google.com/?cid=7002', instagramUsername: 'itz.lucifer_3080', instagramFollowers: 287 },
        { ...baseLead, companyName: 'Null Count', profileUrl: 'https://maps.google.com/?cid=7003', instagramUsername: 'null_profile', instagramFollowers: undefined }
      ],
      {
        minInstagramFollowers: 0,
        maxInstagramFollowers: 500,
        jobTitles: [],
        industry: [],
        country: 'India',
        seniority: [],
        companySize: [],
        maxLeads: 20
      }
    );
    assert.equal(range0to500.finalUniqueLeads.length, 2);
    assert.equal(range0to500.exclusionBreakdown.instagramFollowersUnavailable, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevIgToken !== undefined) process.env.INSTAGRAM_ACCESS_TOKEN = prevIgToken;
    else delete process.env.INSTAGRAM_ACCESS_TOKEN;
    if (prevIgAccountId !== undefined) process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = prevIgAccountId;
    else delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    if (prevIgVersion !== undefined) process.env.INSTAGRAM_GRAPH_API_VERSION = prevIgVersion;
    else delete process.env.INSTAGRAM_GRAPH_API_VERSION;
    InstagramDiscoveryService.resetGraphDiagnostics();
  }
});

test('28. Graph API defaults to v26.0 when unset and uses 17841465081227107 as production default while keeping 17841476666328800 override support', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const prevToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const prevAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const prevVersion = process.env.INSTAGRAM_GRAPH_API_VERSION;
  const prevVercelEnv = process.env.VERCEL_ENV;

  InstagramDiscoveryService.resetGraphDiagnostics();

  try {
    delete process.env.INSTAGRAM_GRAPH_API_VERSION;
    delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAG_VALID_TEST_TOKEN_SAMPLE';

    // Non-production leaves Account ID unconfigured when unset
    process.env.VERCEL_ENV = 'development';
    const devDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(devDiag.apiVersion, 'v26.0');
    assert.equal(devDiag.hasAccessToken, true);
    assert.equal(devDiag.hasAccountId, false);
    assert.equal(devDiag.configured, false);
    assert.equal(devDiag.accountIdMasked, null);

    // Production with valid token defaults Account ID to 17841465081227107 when unset
    process.env.VERCEL_ENV = 'production';
    const prodDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(prodDiag.apiVersion, 'v26.0');
    assert.equal(prodDiag.hasAccessToken, true);
    assert.equal(prodDiag.hasAccountId, true);
    assert.equal(prodDiag.configured, true);
    assert.equal(prodDiag.accountIdMasked, '1784***7107');

    // Second test account (17841476666328800) overrides cleanly
    const acct2OverrideDiag = InstagramDiscoveryService.getGraphApiDiagnostics({
      igBusinessAccountId: '17841476666328800'
    });
    assert.equal(acct2OverrideDiag.configured, true);
    assert.equal(acct2OverrideDiag.accountIdMasked, '1784***8800');

    // Placeholder token never falls back to default production Account ID
    process.env.INSTAGRAM_ACCESS_TOKEN = 'PLACEHOLDER';
    const placeholderProdDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(placeholderProdDiag.hasAccessToken, false);
    assert.equal(placeholderProdDiag.hasAccountId, false);
    assert.equal(placeholderProdDiag.configured, false);
  } finally {
    if (prevToken !== undefined) process.env.INSTAGRAM_ACCESS_TOKEN = prevToken;
    else delete process.env.INSTAGRAM_ACCESS_TOKEN;
    if (prevAccountId !== undefined) process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = prevAccountId;
    else delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    if (prevVersion !== undefined) process.env.INSTAGRAM_GRAPH_API_VERSION = prevVersion;
    else delete process.env.INSTAGRAM_GRAPH_API_VERSION;
    if (prevVercelEnv !== undefined) process.env.VERCEL_ENV = prevVercelEnv;
    else delete process.env.VERCEL_ENV;
    InstagramDiscoveryService.resetGraphDiagnostics();
  }
});

test('29. Business Discovery #10 forensic diagnostics inspect /me/permissions, /me/accounts, fbtrace_id, and never mark Business Discovery Connected on connected-account profile success alone', async () => {
  const { InstagramDiscoveryService } = await import('../src/server/instagramDiscoveryService');
  const prevToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const prevAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const prevVersion = process.env.INSTAGRAM_GRAPH_API_VERSION;
  const originalFetch = globalThis.fetch;

  InstagramDiscoveryService.resetGraphDiagnostics();
  delete process.env.INSTAGRAM_GRAPH_API_VERSION;

  try {
    process.env.INSTAGRAM_ACCESS_TOKEN = 'EAAG_SECRET_PERM_TEST_TOKEN';
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = '17841465081227107';

    // Case A: Missing pages_read_engagement on /me/permissions + Page linked + #10 on business_discovery
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('/v26.0/17841465081227107?') && urlStr.includes('fields=id,username,name,followers_count')) {
        return new Response(
          JSON.stringify({
            id: '17841465081227107',
            username: 'itz.lucifer_3080',
            name: 'Soham Kharat',
            followers_count: 287
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/v26.0/me/permissions')) {
        return new Response(
          JSON.stringify({
            data: [
              { permission: 'instagram_basic', status: 'granted' },
              { permission: 'pages_show_list', status: 'granted' },
              { permission: 'pages_read_engagement', status: 'declined' }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/v26.0/me/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '100099988877766',
                name: 'Soham Studio Page',
                instagram_business_account: {
                  id: '17841465081227107',
                  username: 'itz.lucifer_3080'
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('business_discovery.username(')) {
        return new Response(
          JSON.stringify({
            error: {
              message: '(#10) Application does not have permission for this action',
              type: 'OAuthException',
              code: 10,
              error_subcode: 2108006,
              fbtrace_id: 'A_TRACE_CODE_10_XYZ'
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    // Even when testing the connected account's own username, business_discovery #10 must NOT report Connected
    const selfDiscoveryBlocked = await InstagramDiscoveryService.validateGraphApiToken({
      testUsername: 'itz.lucifer_3080'
    });
    assert.equal(selfDiscoveryBlocked.connectedAccountVerified, true);
    assert.equal(selfDiscoveryBlocked.accountProfile?.username, 'itz.lucifer_3080');
    assert.equal(selfDiscoveryBlocked.accountProfile?.followersCount, 287);
    assert.equal(selfDiscoveryBlocked.businessDiscoveryTested, true);
    assert.equal(selfDiscoveryBlocked.businessDiscoveryAccessible, false);
    assert.equal(selfDiscoveryBlocked.connectionStatus, 'Permission Error');
    assert.equal(selfDiscoveryBlocked.businessDiscoveryStatus, 'Permission Error');
    assert.equal(selfDiscoveryBlocked.followerCountReturned, false);
    assert.equal(selfDiscoveryBlocked.followerCount, null);
    assert.equal(selfDiscoveryBlocked.errorCode, 10);
    assert.equal(selfDiscoveryBlocked.errorSubcode, 2108006);
    assert.equal(selfDiscoveryBlocked.fbtraceId, 'A_TRACE_CODE_10_XYZ');
    assert.equal(
      selfDiscoveryBlocked.requestDiagnostic?.endpoint.includes('access_token'),
      false,
      'Sanitized failing endpoint must never include access_token'
    );
    assert.ok(selfDiscoveryBlocked.requestDiagnostic?.requestedFields.includes('business_discovery.username(itz.lucifer_3080)'));
    assert.equal(selfDiscoveryBlocked.permissionDiagnostics?.allRequiredGranted, false);
    assert.deepEqual(selfDiscoveryBlocked.permissionDiagnostics?.missingRequiredPermissions, ['pages_read_engagement']);
    assert.equal(selfDiscoveryBlocked.pageAssociation?.status, 'Linked');
    assert.equal(selfDiscoveryBlocked.pageAssociation?.matchedTargetAccount, true);
    assert.match(selfDiscoveryBlocked.diagnosisSummary || '', /Missing required Facebook Login permission\(s\) on token: pages_read_engagement/i);
    assert.equal(JSON.stringify(selfDiscoveryBlocked).includes('EAAG_SECRET_PERM_TEST_TOKEN'), false);

    // Case B: All Facebook Login scopes granted, yet Meta returns #10 -> identifies App Access Tier / App Review Advanced Access
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.includes('/v26.0/17841465081227107?') && urlStr.includes('fields=id,username,name,followers_count')) {
        return new Response(
          JSON.stringify({
            id: '17841465081227107',
            username: 'itz.lucifer_3080',
            followers_count: 287
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/v26.0/me/permissions')) {
        return new Response(
          JSON.stringify({
            data: [
              { permission: 'instagram_basic', status: 'granted' },
              { permission: 'pages_show_list', status: 'granted' },
              { permission: 'pages_read_engagement', status: 'granted' }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/v26.0/me/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: '100099988877766',
                name: 'Soham Studio Page',
                instagram_business_account: {
                  id: '17841465081227107',
                  username: 'itz.lucifer_3080'
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('business_discovery.username(instagram)')) {
        return new Response(
          JSON.stringify({
            error: {
              message: '(#10) Application does not have permission for this action',
              type: 'OAuthException',
              code: 10,
              fbtrace_id: 'A_TRACE_TIER_10_ABC'
            }
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const tierBlocked = await InstagramDiscoveryService.validateGraphApiToken({
      testUsername: 'instagram'
    });
    assert.equal(tierBlocked.connectedAccountVerified, true);
    assert.equal(tierBlocked.businessDiscoveryAccessible, false);
    assert.equal(tierBlocked.connectionStatus, 'Permission Error');
    assert.equal(tierBlocked.permissionDiagnostics?.allRequiredGranted, true);
    assert.match(tierBlocked.diagnosisSummary || '', /Standard Access|Advanced Access/i);

    const postDiag = InstagramDiscoveryService.getGraphApiDiagnostics();
    assert.equal(postDiag.connectedAccountVerified, true);
    assert.equal(postDiag.businessDiscoveryAccessible, false);
    assert.equal(postDiag.lastFbtraceId, 'A_TRACE_TIER_10_ABC');
    assert.equal(postDiag.permissionDiagnostics?.allRequiredGranted, true);
    assert.equal(postDiag.pageAssociation?.status, 'Linked');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevToken !== undefined) process.env.INSTAGRAM_ACCESS_TOKEN = prevToken;
    else delete process.env.INSTAGRAM_ACCESS_TOKEN;
    if (prevAccountId !== undefined) process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = prevAccountId;
    else delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    if (prevVersion !== undefined) process.env.INSTAGRAM_GRAPH_API_VERSION = prevVersion;
    else delete process.env.INSTAGRAM_GRAPH_API_VERSION;
    InstagramDiscoveryService.resetGraphDiagnostics();
  }
});

test('30. Instagram Follower Verification: Production search scenario (11 profiles discovered, 11 retrieved counts, 11 excluded above 500-2,000 range) produces exact per-lead diagnostics, clickable usernames, API counts, and sorting', () => {
  const counts = [2100, 3500, 4200, 5000, 8500, 12000, 15400, 25000, 48000, 85000, 120000];
  const candidates: RawLead[] = counts.map((cnt, idx) => ({
    fullName: `Business ${idx + 1} Owner`,
    headline: 'Healthcare Professional',
    currentJobTitle: 'Healthcare Professional',
    companyName: `Healthcare Practice ${idx + 1}`,
    location: 'Mumbai, India',
    profileUrl: `https://www.wikidata.org/wiki/Q${10000 + idx}`,
    businessEmail: `contact@practice${idx + 1}.com`,
    businessPhone: `+91 98200 ${10000 + idx}`,
    businessWebsite: `https://practice${idx + 1}.com`,
    instagramUsername: `practice_${idx + 1}`,
    instagramProfileUrl: `https://www.instagram.com/practice_${idx + 1}/`,
    instagramProfileStatus: 'PROFILE_FOUND',
    instagramFollowers: cnt,
    instagramFollowersSource: 'Meta Graph API (business_discovery)',
    leadType: 'business'
  }));

  const filter: LeadFilter = {
    jobTitles: ['Owner'],
    industry: ['Healthcare'],
    country: 'India',
    seniority: ['C-Level'],
    companySize: ['1-10'],
    maxLeads: 50,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000
  };

  const result = filterAndDeduplicateLeads(candidates, filter);

  // 1. Confirm top-level metrics match production report
  assert.equal(result.finalUniqueLeads.length, 0, 'Zero leads should qualify within 500-2,000 range');
  assert.equal(result.rawCandidatesCount, 11, '11 candidates discovered');
  assert.equal(result.searchReport?.candidatesDiscovered, 11);
  assert.equal(result.searchReport?.instagramProfileFound, 11, '11 Instagram profiles found');
  assert.equal(result.searchReport?.followerCountRetrieved, 11, '11 follower counts retrieved');
  assert.equal(result.searchReport?.excludedByFollowerRange, 11, '11 excluded by follower range');
  assert.equal(result.searchReport?.instagramFollowersAboveMax, 11, '11 above max threshold');
  assert.equal(result.searchReport?.instagramFollowersBelowMin, 0);
  assert.equal(result.searchReport?.instagramFollowersUnavailable, 0);
  assert.equal(result.exclusionBreakdown.instagramFollowersAboveMax, 11);
  assert.equal(result.exclusionBreakdown.totalExcluded, 11);

  // 2. Confirm perLeadDiagnostics are populated for Instagram Follower Verification table
  assert.ok(result.perLeadDiagnostics, 'perLeadDiagnostics should exist');
  assert.equal(result.perLeadDiagnostics.length, 11);

  for (let i = 0; i < 11; i++) {
    const diag: PerLeadEnrichmentDiagnostic = (result.perLeadDiagnostics as PerLeadEnrichmentDiagnostic[])[i];
    const expectedCount = counts[i];
    assert.equal(diag.businessName, `Healthcare Practice ${i + 1}`);
    assert.equal(diag.instagramUsername, `practice_${i + 1}`);
    assert.equal(diag.instagramProfileUrl, `https://www.instagram.com/practice_${i + 1}/`);
    assert.equal(diag.followerCount, expectedCount, 'Follower count must match Meta Graph API response exactly');
    assert.deepEqual(diag.followerRange, { min: 500, max: 2000 });
    assert.equal(diag.followerFilteringDecision, 'Above Range');
    assert.equal(diag.finalQualificationStatus, 'EXCLUDED');
    assert.equal(diag.exactRejectionReason, 'instagramFollowersAboveMax');
    assert.equal(diag.followerSource, 'Meta Graph API (business_discovery)');
  }

  // 3. Confirm sorting logic works ascending and descending
  const sortedAsc = [...(result.perLeadDiagnostics || [])].sort((a, b) => (a.followerCount ?? 0) - (b.followerCount ?? 0));
  assert.equal(sortedAsc[0].followerCount, 2100);
  assert.equal(sortedAsc[10].followerCount, 120000);

  const sortedDesc = [...(result.perLeadDiagnostics || [])].sort((a, b) => (b.followerCount ?? 0) - (a.followerCount ?? 0));
  assert.equal(sortedDesc[0].followerCount, 120000);
  assert.equal(sortedDesc[10].followerCount, 2100);

  // 4. Confirm username extraction helper handles various Instagram URL formats
  assert.equal(extractInstagramUsername('@diet_clinic'), 'diet_clinic');
  assert.equal(extractInstagramUsername(undefined, 'https://www.instagram.com/dr_nutrition/?hl=en'), 'dr_nutrition');
  assert.equal(extractInstagramUsername('', 'https://instagram.com/wellness_hub/'), 'wellness_hub');

  // 5. Confirm computeFollowerFilteringDecision handles all edge cases cleanly
  assert.equal(computeFollowerFilteringDecision(1200, true, 500, 2000), 'Within Range');
  assert.equal(computeFollowerFilteringDecision(250, true, 500, 2000), 'Below Range');
  assert.equal(computeFollowerFilteringDecision(3500, true, 500, 2000), 'Above Range');
  assert.equal(computeFollowerFilteringDecision(undefined, true, 500, 2000), 'Unavailable');
  assert.equal(computeFollowerFilteringDecision(null as any, true, 500, 2000), 'Unavailable');
  assert.equal(computeFollowerFilteringDecision(0, true, 0, 2000), 'Within Range', 'Genuine 0 followers must be Within Range when min=0');
  assert.equal(computeFollowerFilteringDecision(0, true, 500, 2000), 'Below Range', 'Genuine 0 followers must be Below Range when min=500');
  assert.equal(computeFollowerFilteringDecision(1500, false), 'Unrestricted', 'When filter is disabled, decision is Unrestricted');
});









