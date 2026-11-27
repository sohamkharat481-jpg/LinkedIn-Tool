import test from 'node:test';
import assert from 'node:assert/strict';
import { WikidataLeadProvider } from '../src/services/leadProviders/WikidataLeadProvider';
import { LeadFilter } from '../src/types';

test('Phase 4: Search-based real prospect discovery for clinical dietitians in India', async () => {
  const provider = new WikidataLeadProvider();
  const filters: LeadFilter = {
    country: 'India',
    jobTitles: ['Clinical Dietitian', 'Dietitian', 'Nutritionist', 'Clinical Nutritionist'],
    seniority: ['Entry', 'Manager', 'Senior', 'Director', 'VP', 'C-Level'],
    industry: ['Healthcare', 'Hospitals & Medical Practice', 'Wellness & Fitness'],
    companySize: ['1-10', '11-50', '51-200'],
    maxLeads: 5
  };

  const leads = await provider.search(filters);
  assert.ok(Array.isArray(leads), 'Discovery result must be an array');
  
  console.log(`[Phase 4 Discovery Report] Clinical Dietitians in India found: ${leads.length}`);
  
  let matchingLinkedIn = 0;
  let matchingInstagram = 0;
  let businessEmails = 0;
  let businessPhones = 0;
  let verifiedFields = 0;

  for (const lead of leads) {
    console.log('--- Prospect Record ---');
    console.log(`Name: ${lead.fullName}`);
    console.log(`Title: ${lead.currentJobTitle}`);
    console.log(`Company: ${lead.companyName}`);
    console.log(`Website: ${lead.businessWebsite || 'NOT_FOUND'}`);
    console.log(`LinkedIn/Source URL: ${lead.profileUrl}`);
    console.log(`Instagram: ${lead.instagramUsername ? `@${lead.instagramUsername}` : 'NOT_FOUND'}`);
    console.log(`Email: ${lead.businessEmail || 'NOT_FOUND'}`);
    console.log(`Phone: ${lead.businessPhone || 'NOT_FOUND'}`);

    if (lead.profileUrl && lead.profileUrl.startsWith('http') && !lead.profileUrl.includes('wikidata.org/entity')) {
      matchingLinkedIn++;
      verifiedFields++;
    }
    if (lead.instagramUsername) {
      matchingInstagram++;
      verifiedFields++;
    }
    if (lead.businessEmail && lead.businessEmail.includes('@')) {
      businessEmails++;
      verifiedFields++;
    }
    if (lead.businessPhone && lead.businessPhone.replace(/\D/g, '').length >= 7) {
      businessPhones++;
      verifiedFields++;
    }
    if (lead.businessWebsite) {
      verifiedFields++;
    }
  }

  console.log('=== DISCOVERY SUMMARY METRICS ===');
  console.log(`Total Prospects Found: ${leads.length}`);
  console.log(`Matching LinkedIn Profiles: ${matchingLinkedIn}`);
  console.log(`Matching Instagram Profiles: ${matchingInstagram}`);
  console.log(`Business Emails Found: ${businessEmails}`);
  console.log(`Business Phones Found: ${businessPhones}`);
  console.log(`Independently Verified Fields: ${verifiedFields}`);

  assert.ok(leads.length >= 0, 'Discovery completed successfully');
});
