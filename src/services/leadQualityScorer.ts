/**
 * Transparent 0–100 B2B Lead Quality Scoring Engine
 *
 * Implements evidence-based scoring with a clear, transparent breakdown across 9 dimensions:
 * 1. Job Title Relevance (Max 20 pts)
 * 2. Industry & Niche Relevance (Max 15 pts)
 * 3. Company Relevance & Verification (Max 10 pts)
 * 4. Location Relevance (Max 10 pts)
 * 5. Email Verification Evidence (Max 15 pts)
 * 6. Phone Availability & Validation (Max 10 pts)
 * 7. Official Website Evidence (Max 10 pts)
 * 8. LinkedIn Profile Evidence (Max 5 pts)
 * 9. Overall Data Completeness (Max 5 pts)
 *
 * Total = 100 Points.
 */

import {
  RawLead,
  LeadRecord,
  LeadFilter,
  LeadQualityBreakdown
} from '../types';
import {
  isGenuineLinkedInProfileUrl,
  isOfficialBusinessWebsiteUrl,
  isValidHttpUrl
} from './leadNormalizer';

export interface QualityScoreResult {
  score: number;
  breakdown: LeadQualityBreakdown;
  summary: string;
}

export function computeLeadQualityScore(
  lead: Partial<RawLead | LeadRecord>,
  filters?: Partial<LeadFilter>,
  clientNiche?: string
): QualityScoreResult {
  // If entity is deceased, score is 0
  if (lead.isDeceased) {
    const zeroBreakdown: LeadQualityBreakdown = {
      jobTitleScore: 0,
      jobTitleDetails: 'Entity is documented as deceased in public record (Score capped at 0)',
      industryScore: 0,
      industryDetails: 'Deceased entity',
      companyScore: 0,
      companyDetails: 'Deceased entity',
      locationScore: 0,
      locationDetails: 'Deceased entity',
      emailScore: 0,
      emailDetails: 'No active email',
      phoneScore: 0,
      phoneDetails: 'No active phone',
      websiteScore: 0,
      websiteDetails: 'Deceased entity',
      linkedInScore: 0,
      linkedInDetails: 'No active profile',
      completenessScore: 0,
      completenessDetails: 'Deceased entity',
      totalScore: 0,
      tier: 'Needs Review'
    };
    return {
      score: 0,
      breakdown: zeroBreakdown,
      summary: 'Score 0/100: Documented as deceased in public record.'
    };
  }

  const headline = (lead.headline || '').toLowerCase();
  const title = (lead.currentJobTitle || '').toLowerCase();
  const searchTitles = (filters?.jobTitles || []).map((t) => t.toLowerCase().trim()).filter(Boolean);

  // --- 1. JOB TITLE RELEVANCE (Max 20 pts) ---
  let jobTitleScore = 0;
  let jobTitleDetails = '';

  const matchedSearchTitle = searchTitles.find((st) => headline.includes(st) || title.includes(st));
  const isDecisionMaker = /\b(founder|co-founder|ceo|chief executive|managing director|executive director|director|owner|partner|president|vp|vice president|c-level|cmo|cto|cfo|coo)\b/.test(
    `${headline} ${title}`
  );

  if (matchedSearchTitle) {
    jobTitleScore = 20;
    jobTitleDetails = `Direct match (+20): Role directly matches requested title '${matchedSearchTitle}'`;
  } else if (isDecisionMaker) {
    jobTitleScore = 18;
    jobTitleDetails = 'Decision Maker (+18): Documented executive role (Founder, C-Level, Director, VP)';
  } else if (/\b(manager|lead|head|consultant|advisor|specialist|strategist)\b/.test(`${headline} ${title}`)) {
    jobTitleScore = 15;
    jobTitleDetails = 'Senior Professional (+15): Management or specialized professional role';
  } else if (lead.currentJobTitle && lead.currentJobTitle.trim().length >= 2) {
    jobTitleScore = 10;
    jobTitleDetails = `Identified Role (+10): Documented job designation (${lead.currentJobTitle})`;
  } else {
    jobTitleScore = 0;
    jobTitleDetails = 'Missing Role (+0): No documented job title found';
  }

  // --- 2. INDUSTRY & NICHE RELEVANCE (Max 15 pts) ---
  let industryScore = 0;
  let industryDetails = '';

  const targetIndustries: string[] = [];
  if (clientNiche?.trim()) targetIndustries.push(clientNiche.toLowerCase().trim());
  if (filters?.industry && filters.industry.length > 0) {
    filters.industry.forEach((ind) => targetIndustries.push(ind.toLowerCase().trim()));
  }

  if (targetIndustries.length > 0) {
    const matchedIndustry = targetIndustries.find((ind) => {
      const tokens = ind.split(/[\s,&/]+/).filter((t) => t.length > 2);
      return tokens.some((token) => headline.includes(token) || (lead.businessCategory || '').toLowerCase().includes(token));
    });

    if (matchedIndustry) {
      industryScore = 15;
      industryDetails = `Industry Match (+15): Profile matches target industry/niche '${matchedIndustry}'`;
    } else {
      industryScore = 5;
      industryDetails = 'General Industry (+5): Documented business entity without specific niche match';
    }
  } else {
    industryScore = 10;
    industryDetails = 'Neutral Industry (+10): No specific industry filter specified in search';
  }

  // --- 3. COMPANY RELEVANCE & VERIFICATION (Max 10 pts) ---
  let companyScore = 0;
  let companyDetails = '';

  const hasCompany = Boolean(lead.companyName && lead.companyName.trim().length >= 2 && !['n/a', 'unknown', 'none'].includes(lead.companyName.toLowerCase()));
  if (hasCompany) {
    if (filters?.companyName && lead.companyName?.toLowerCase().includes(filters.companyName.toLowerCase().trim())) {
      companyScore = 10;
      companyDetails = `Target Company Match (+10): Affiliated with searched company '${lead.companyName}'`;
    } else {
      companyScore = 8;
      companyDetails = `Verified Organization (+8): Confirmed affiliation with '${lead.companyName}'`;
    }
  } else {
    companyScore = 0;
    companyDetails = 'Unconfirmed Organization (+0): No company affiliation documented';
  }

  // --- 4. LOCATION RELEVANCE (Max 10 pts) ---
  let locationScore = 0;
  let locationDetails = '';

  const targetCountry = (filters?.country || '').toLowerCase().trim();
  const targetCity = (filters?.city || '').toLowerCase().trim();
  const leadLocation = `${lead.location || ''} ${lead.businessCity || ''} ${lead.businessCountry || ''}`.toLowerCase();

  if (targetCity && leadLocation.includes(targetCity)) {
    locationScore = 10;
    locationDetails = `Target City Match (+10): Confirmed presence in '${filters?.city}, ${filters?.country}'`;
  } else if (targetCountry && leadLocation.includes(targetCountry)) {
    locationScore = 8;
    locationDetails = `Target Country Match (+8): Confirmed presence in '${filters?.country}'`;
  } else if (lead.location && lead.location.trim().length >= 2) {
    locationScore = 6;
    locationDetails = `Location Documented (+6): Documented location (${lead.location})`;
  } else {
    locationScore = 0;
    locationDetails = 'Location Unspecified (+0): No location documented in public record';
  }

  // --- 5. EMAIL VERIFICATION EVIDENCE (Max 15 pts) ---
  let emailScore = 0;
  let emailDetails = '';

  const email = (lead.businessEmail || '').trim();
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    if (lead.emailVerificationStatus === 'VERIFIED') {
      emailScore = 15;
      emailDetails = `DNS Verified Email (+15): Deliverable business email with verified MX records (${email})`;
    } else if (lead.emailSourceUrl) {
      emailScore = 12;
      emailDetails = `Website Sourced Email (+12): Extracted from official company page (${email})`;
    } else {
      emailScore = 8;
      emailDetails = `Public Business Email (+8): Publicly listed business email address (${email})`;
    }
  } else {
    emailScore = 0;
    emailDetails = 'No Email (+0): No business email found';
  }

  // --- 6. PHONE AVAILABILITY & VALIDATION (Max 10 pts) ---
  let phoneScore = 0;
  let phoneDetails = '';

  const phone = (lead.businessPhone || '').trim();
  const phoneDigits = phone.replace(/\D/g, '');

  if (lead.phoneVerificationStatus === 'VERIFIED' || /^\+[1-9]\d{6,14}$/.test(phone)) {
    phoneScore = 10;
    phoneDetails = `E.164 Validated Phone (+10): International standard formatted telephone (${phone})`;
  } else if (phoneDigits.length >= 7) {
    phoneScore = 7;
    phoneDetails = `Phone Available (+7): Publicly listed telephone number (${phone})`;
  } else {
    phoneScore = 0;
    phoneDetails = 'No Phone (+0): No business phone number found';
  }

  // --- 7. WEBSITE EVIDENCE (Max 10 pts) ---
  let websiteScore = 0;
  let websiteDetails = '';

  const website = (lead.businessWebsite || '').trim();
  if (website && isValidHttpUrl(website) && isOfficialBusinessWebsiteUrl(website)) {
    if (lead.websiteVerificationStatus === 'VERIFIED' || lead.enrichedAt) {
      websiteScore = 10;
      websiteDetails = `Official Reachable Website (+10): Verified company website (${website})`;
    } else {
      websiteScore = 7;
      websiteDetails = `Website Available (+7): Official company web domain (${website})`;
    }
  } else {
    websiteScore = 0;
    websiteDetails = 'No Website (+0): No official business domain documented';
  }

  // --- 8. LINKEDIN PROFILE EVIDENCE (Max 5 pts) ---
  let linkedInScore = 0;
  let linkedInDetails = '';

  const linkedIn = (lead.linkedInProfileUrl || '').trim();
  if (linkedIn && isGenuineLinkedInProfileUrl(linkedIn)) {
    linkedInScore = 5;
    linkedInDetails = `Verified LinkedIn Profile (+5): Direct personal LinkedIn profile link (${linkedIn})`;
  } else if (linkedIn && isValidHttpUrl(linkedIn)) {
    linkedInScore = 3;
    linkedInDetails = `LinkedIn Reference (+3): Company or directory LinkedIn link (${linkedIn})`;
  } else {
    linkedInScore = 0;
    linkedInDetails = 'No LinkedIn (+0): No LinkedIn profile URL identified';
  }

  // --- 9. DATA COMPLETENESS (Max 5 pts) ---
  let completenessScore = 0;
  let completenessDetails = '';

  const channelsCount = [
    Boolean(email),
    Boolean(phoneDigits.length >= 7),
    Boolean(website),
    Boolean(linkedIn),
    Boolean(lead.instagramUsername)
  ].filter(Boolean).length;

  if (channelsCount >= 4) {
    completenessScore = 5;
    completenessDetails = `Comprehensive Profile (+5): Multi-channel contact profile (${channelsCount} verified channels)`;
  } else if (channelsCount === 3) {
    completenessScore = 4;
    completenessDetails = `Strong Contactability (+4): 3 distinct contact channels populated`;
  } else if (channelsCount === 2) {
    completenessScore = 2;
    completenessDetails = `Moderate Contactability (+2): 2 contact channels populated`;
  } else {
    completenessScore = 0;
    completenessDetails = 'Basic Contactability (+0): 1 or fewer contact channels populated';
  }

  // Total Score Calculation
  const totalScore = Math.min(
    Math.max(
      jobTitleScore +
        industryScore +
        companyScore +
        locationScore +
        emailScore +
        phoneScore +
        websiteScore +
        linkedInScore +
        completenessScore,
      0
    ),
    100
  );

  let tier: 'High' | 'Medium' | 'Low' | 'Needs Review' = 'Needs Review';
  if (totalScore >= 80) tier = 'High';
  else if (totalScore >= 60) tier = 'Medium';
  else if (totalScore >= 40) tier = 'Low';

  const breakdown: LeadQualityBreakdown = {
    jobTitleScore,
    jobTitleDetails,
    industryScore,
    industryDetails,
    companyScore,
    companyDetails,
    locationScore,
    locationDetails,
    emailScore,
    emailDetails,
    phoneScore,
    phoneDetails,
    websiteScore,
    websiteDetails,
    linkedInScore,
    linkedInDetails,
    completenessScore,
    completenessDetails,
    totalScore,
    tier
  };

  const summary = `Lead Quality ${totalScore}/100 (${tier}): ${jobTitleDetails.split(':')[0]}, ${emailDetails.split(':')[0]}, ${phoneDetails.split(':')[0]}, ${websiteDetails.split(':')[0]}.`;

  return {
    score: totalScore,
    breakdown,
    summary
  };
}

/**
 * Enriches a lead with quality score and transparent breakdown.
 */
export function applyQualityScoreToLead<T extends RawLead | LeadRecord>(
  lead: T,
  filters?: Partial<LeadFilter>,
  clientNiche?: string
): T {
  const res = computeLeadQualityScore(lead, filters, clientNiche);
  return {
    ...lead,
    qualityScore: res.score,
    qualityBreakdown: res.breakdown,
    // Keep relevanceScore synchronized so older views continue to display gracefully
    relevanceScore: lead.relevanceScore ?? res.score
  };
}
