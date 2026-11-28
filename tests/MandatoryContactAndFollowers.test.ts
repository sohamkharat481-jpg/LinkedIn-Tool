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
