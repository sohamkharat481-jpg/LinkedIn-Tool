import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasValidMandatoryContactInfo,
  matchesInstagramFollowersFilter,
  filterAndDeduplicateLeads
} from '../src/services/deduplication';
import { filterEligibleLeadsForExport } from '../src/services/sheetsExportFilter';
import { RawLead } from '../src/types';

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

