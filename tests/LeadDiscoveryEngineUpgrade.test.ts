import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLeadQualityScore, applyQualityScoreToLead } from '../src/services/leadQualityScorer';
import { SearchQueryGenerator } from '../src/server/searchQueryGenerator';
import { isSafeUrlForCrawling, isPrivateOrReservedIp } from '../src/server/ssrfGuard';
import {
  filterAndDeduplicateLeads,
  mergeStrongestLeadData,
  normalizeEmailKey,
  normalizePhoneKey,
  normalizeDomainKey
} from '../src/services/deduplication';
import { verifyBusinessEmail, verifyBusinessPhone } from '../src/server/dnsVerificationService';
import { RawLead, LeadFilter } from '../src/types';
import { exportLeadsToCsv } from '../src/services/sheetsExport';

test('1. Lead Quality Scoring - Accurate 0-100 calculation and 9-dimension breakdown', () => {
  const highQualityLead: RawLead = {
    fullName: 'Jane Doe',
    headline: 'Founder & CEO of Acme SaaS',
    currentJobTitle: 'Chief Executive Officer',
    companyName: 'Acme Technologies',
    location: 'Austin, United States',
    profileUrl: 'https://www.linkedin.com/in/janedoe-ceo',
    linkedInProfileUrl: 'https://www.linkedin.com/in/janedoe-ceo',
    businessEmail: 'jane@acme.com',
    emailVerificationStatus: 'VERIFIED',
    emailSourceUrl: 'https://acme.com/contact',
    businessPhone: '+15125550199',
    phoneVerificationStatus: 'VERIFIED',
    businessWebsite: 'https://acme.com',
    websiteVerificationStatus: 'VERIFIED',
    businessCategory: 'Technology & SaaS',
    businessCity: 'Austin',
    businessCountry: 'United States',
    instagramUsername: 'janedoe_ceo',
    instagramProfileUrl: 'https://www.instagram.com/janedoe_ceo/'
  };

  const filter: LeadFilter = {
    jobTitles: ['CEO'],
    industry: ['Technology & SaaS'],
    country: 'United States',
    city: 'Austin',
    companyName: 'Acme',
    seniority: [],
    companySize: [],
    maxLeads: 20
  };

  const res = computeLeadQualityScore(highQualityLead, filter, 'Technology & SaaS');

  // Verify total score and breakdown details
  assert.ok(res.score >= 80, `Expected score >= 80, got ${res.score}`);
  assert.equal(res.breakdown.tier, 'High');
  assert.equal(res.breakdown.jobTitleScore, 20); // exact match
  assert.equal(res.breakdown.industryScore, 15); // industry match
  assert.equal(res.breakdown.companyScore, 10); // company match
  assert.equal(res.breakdown.locationScore, 10); // city + country match
  assert.equal(res.breakdown.emailScore, 15); // DNS verified
  assert.equal(res.breakdown.phoneScore, 10); // E.164 validated
  assert.equal(res.breakdown.websiteScore, 10); // verified website
  assert.equal(res.breakdown.linkedInScore, 5); // direct profile URL
  assert.equal(res.breakdown.completenessScore, 5); // multi-channel

  assert.equal(res.score, 100);
});

test('2. Lead Quality Scoring - Deceased entities are capped at score 0 with explanation', () => {
  const deceasedLead: RawLead = {
    fullName: 'Historical Person',
    headline: 'Founder (1890-1960)',
    currentJobTitle: 'Founder',
    companyName: 'Vintage Corp',
    location: 'London, United Kingdom',
    profileUrl: 'https://www.wikidata.org/wiki/Q99999',
    isDeceased: true,
    dateOfDeath: '1960'
  };

  const res = computeLeadQualityScore(deceasedLead);
  assert.equal(res.score, 0);
  assert.equal(res.breakdown.tier, 'Needs Review');
  assert.ok(res.summary.includes('deceased'));
});

test('3. Search Query Generation - Expands titles for founders, C-level, and directors', () => {
  const expanded = SearchQueryGenerator.expandJobTitles(['CEO', 'Marketing Manager'], true);

  assert.ok(expanded.includes('Chief Executive Officer'));
  assert.ok(expanded.includes('CEO'));
  assert.ok(expanded.includes('Marketing Manager'));
  assert.ok(expanded.includes('Marketing Director'));
  assert.ok(expanded.includes('Founder'));
  assert.ok(expanded.includes('Managing Director'));
});

test('4. Search Query Generation - Generates targeted multi-batch search queries', () => {
  const queries = SearchQueryGenerator.generateSearchQueries({
    jobTitles: ['Founder', 'CEO'],
    industry: ['SaaS'],
    country: 'United States',
    city: 'San Francisco',
    companyName: 'Stripe',
    targetDecisionMakers: true,
    maxBatches: 3
  });

  assert.ok(queries.length >= 2, `Expected at least 2 queries, got ${queries.length}`);
  const first = queries[0];
  assert.equal(first.countryName, 'United States');
  assert.equal(first.countryQid, 'wd:Q30');
  assert.ok(first.occupationQids.length > 0);
  assert.ok(first.sparqlSubselect.includes('?item wdt:P106 ?occ'));

  // Company query
  const companyQuery = queries.find((q) => q.queryType === 'company_executives');
  assert.ok(companyQuery);
  assert.equal(companyQuery?.companyName, 'Stripe');
});

test('5. SSRF Protection - Rejects localhost, private IP ranges, link-local metadata, and invalid protocols', () => {
  // Blocked
  assert.equal(isSafeUrlForCrawling('http://localhost:3000/api'), false);
  assert.equal(isSafeUrlForCrawling('http://127.0.0.1/admin'), false);
  assert.equal(isSafeUrlForCrawling('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeUrlForCrawling('http://10.0.0.1/internal'), false);
  assert.equal(isSafeUrlForCrawling('http://192.168.1.1/router'), false);
  assert.equal(isSafeUrlForCrawling('http://172.16.0.1/secrets'), false);
  assert.equal(isSafeUrlForCrawling('http://[::1]/debug'), false);
  assert.equal(isSafeUrlForCrawling('file:///etc/passwd'), false);
  assert.equal(isSafeUrlForCrawling('ftp://ftp.server.com'), false);
  assert.equal(isSafeUrlForCrawling('http://internal.company.local/'), false);
  assert.equal(isSafeUrlForCrawling('http://metadata.google.internal/computeMetadata/v1/'), false);

  // Allowed
  assert.equal(isSafeUrlForCrawling('https://stripe.com'), true);
  assert.equal(isSafeUrlForCrawling('https://www.google.com/contact'), true);
  assert.equal(isSafeUrlForCrawling('http://example-business.co.uk'), true);
});

test('6. Duplicate Detection - Merges stronger source-backed data without overwriting verified fields', () => {
  const existingLead: RawLead = {
    fullName: 'Alex Smith',
    headline: 'Founder',
    currentJobTitle: 'Founder',
    companyName: 'Innovate LLC',
    location: 'Global',
    profileUrl: 'https://innovate.com',
    businessWebsite: 'https://innovate.com',
    businessEmail: undefined,
    businessPhone: undefined,
    linkedInProfileUrl: undefined
  };

  const incomingLead: RawLead = {
    fullName: 'Alex Smith',
    headline: 'Founder & CEO at Innovate',
    currentJobTitle: 'CEO',
    companyName: 'Innovate LLC',
    location: 'Chicago, United States',
    profileUrl: 'https://innovate.com',
    businessWebsite: 'https://innovate.com',
    businessEmail: 'alex@innovate.com',
    emailVerificationStatus: 'VERIFIED',
    emailSourceUrl: 'https://innovate.com/about',
    businessPhone: '+13125550144',
    phoneVerificationStatus: 'VERIFIED',
    linkedInProfileUrl: 'https://www.linkedin.com/in/alexsmith-innovate',
    linkedInVerificationStatus: 'VERIFIED'
  };

  const merged = mergeStrongestLeadData(existingLead, incomingLead);

  // Stronger data is adopted
  assert.equal(merged.businessEmail, 'alex@innovate.com');
  assert.equal(merged.emailVerificationStatus, 'VERIFIED');
  assert.equal(merged.businessPhone, '+13125550144');
  assert.equal(merged.phoneVerificationStatus, 'VERIFIED');
  assert.equal(merged.linkedInProfileUrl, 'https://www.linkedin.com/in/alexsmith-innovate');
  assert.equal(merged.location, 'Chicago, United States');
  assert.equal(merged.currentJobTitle, 'Founder');
});

test('7. Email and Phone Validation - Validates deliverability and E.164 normalization', async () => {
  // Email check
  const validEmail = await verifyBusinessEmail('contact@google.com', 'https://google.com');
  assert.equal(validEmail.status, 'VERIFIED');

  const invalidEmail = await verifyBusinessEmail('invalid-no-at-sign', 'https://test.com');
  assert.equal(invalidEmail.status, 'LOOKUP_FAILED');

  // Phone check
  const usPhone = verifyBusinessPhone('(512) 555-0199', 'United States');
  assert.equal(usPhone.status, 'VERIFIED');
  assert.equal(usPhone.normalizedE164, '+15125550199');

  const invalidPhone = verifyBusinessPhone('123', 'United States');
  assert.equal(invalidPhone.status, 'LOOKUP_FAILED');

  const emptyPhone = verifyBusinessPhone('', 'United States');
  assert.equal(emptyPhone.status, 'NOT_FOUND');
});

test('8. Filter and Deduplication Pipeline - Mathematical reconciliation and scoring on unique survivors', () => {
  const lead1: RawLead = {
    fullName: 'Alice Johnson',
    headline: 'Managing Director',
    currentJobTitle: 'Managing Director',
    companyName: 'Alpha Capital',
    location: 'New York, US',
    profileUrl: 'https://alphacapital.com',
    businessWebsite: 'https://alphacapital.com',
    businessEmail: 'alice@alphacapital.com',
    emailVerificationStatus: 'VERIFIED',
    businessPhone: '+12125550123',
    phoneVerificationStatus: 'VERIFIED'
  };

  const lead2Duplicate: RawLead = {
    ...lead1,
    headline: 'Director',
    linkedInProfileUrl: 'https://www.linkedin.com/in/alicejohnson-alpha'
  };

  const incompleteLead: RawLead = {
    fullName: 'Incomplete Person',
    headline: 'No contact details',
    currentJobTitle: 'Unknown',
    companyName: 'Unknown Corp',
    location: 'Global',
    profileUrl: 'https://unknown.com',
    businessWebsite: undefined,
    businessEmail: undefined,
    businessPhone: undefined
  };

  const result = filterAndDeduplicateLeads([lead1, lead2Duplicate, incompleteLead]);

  // Total candidates = 3
  assert.equal(result.rawCandidatesCount, 3);
  // Unique survivor = 1 (lead 1 merged with lead 2)
  assert.equal(result.finalUniqueLeads.length, 1);
  // Reconciled: finalUniqueLeads + totalExcluded === rawCandidatesCount
  assert.equal(
    result.finalUniqueLeads.length + result.exclusionBreakdown.totalExcluded,
    result.rawCandidatesCount
  );
  assert.equal(result.searchReport.reconciled, true);

  // The survivor has quality score applied
  const survivor = result.finalUniqueLeads[0];
  assert.ok(survivor.qualityScore !== undefined);
  assert.ok(survivor.qualityBreakdown !== undefined);
  // Merged data from duplicate
  assert.equal(survivor.linkedInProfileUrl, 'https://www.linkedin.com/in/alicejohnson-alpha');
});

test('9. Export Functionality - CSV export contains multi-channel data and escapes columns cleanly', () => {
  const testLeads: RawLead[] = [
    {
      fullName: 'Sarah Connor',
      headline: 'VP of Technology',
      currentJobTitle: 'VP of Technology',
      companyName: 'Cyberdyne Systems',
      location: 'Los Angeles, USA',
      profileUrl: 'https://cyberdyne.com',
      businessWebsite: 'https://cyberdyne.com',
      businessEmail: 'sarah@cyberdyne.com',
      businessPhone: '+12135550177',
      linkedInProfileUrl: 'https://www.linkedin.com/in/sarah-connor',
      instagramUsername: 'sarah_tech',
      instagramProfileUrl: 'https://www.instagram.com/sarah_tech/',
      qualityScore: 92
    }
  ];

  const csv = exportLeadsToCsv('Cyberdyne Client', testLeads as any);
  assert.ok(csv && csv.includes('Full Name'));
  assert.ok(csv.includes('Sarah Connor'));
  assert.ok(csv.includes('Cyberdyne Systems'));
  assert.ok(csv.includes('sarah@cyberdyne.com'));
  assert.ok(csv.includes('+12135550177'));
  assert.ok(csv.includes('sarah_tech'));
});
