import { DeduplicationResult, LeadFilter, RawLead } from '../types';
import { isOfficialBusinessWebsiteUrl } from './leadNormalizer';

export function normalizeLinkedInUrl(url: string): string {
  if (!url || typeof url !== 'string') return '';
  let trimmed = url.trim().toLowerCase();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    trimmed = 'https://' + trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    let hostname = parsed.hostname.replace(/^www\./, '');
    if (!hostname.includes('linkedin.com')) {
      return trimmed;
    }
    let pathname = parsed.pathname.replace(/\/+$/, '');
    return `https://${hostname}${pathname}`;
  } catch {
    return trimmed.split('?')[0].replace(/\/+$/, '');
  }
}

export function normalizeProfileUrl(url: string): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.replace(/^www\./, '');
    if (hostname.includes('wikidata.org')) {
      const match = parsed.pathname.match(/\/(wiki|entity)\/(Q\d+)/i);
      if (match) {
        return `https://www.wikidata.org/wiki/${match[2].toUpperCase()}`;
      }
      return `https://${hostname}${parsed.pathname}`;
    }
    if (hostname === 'linkedin.com') {
      return normalizeLinkedInUrl(url);
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

export function generatePersonCompositeKey(lead: RawLead): string {
  const normName = (lead.fullName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const normCompany = (lead.companyName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const normUrl = normalizeProfileUrl(lead.profileUrl);
  const normAddress = (lead.businessAddress || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${normName}_${normCompany}_${normUrl || normAddress}`;
}

export function isValidLeadRecord(lead: RawLead): boolean {
  if (!lead) return false;
  const isPresent = (value: string | undefined) =>
    Boolean(value?.trim() && !['n/a', 'na', 'unknown'].includes(value.trim().toLowerCase()));
  const hasName = Boolean(isPresent(lead.fullName) && lead.fullName.trim().length >= 2);
  const rawUrl = (lead.profileUrl || '').trim().toLowerCase();
  const hasValidUrl = Boolean(
    rawUrl &&
      (rawUrl.includes('wikidata.org') ||
        rawUrl.includes('linkedin.com') ||
        rawUrl.startsWith('http://') ||
        rawUrl.startsWith('https://'))
  );
  if (lead.leadType === 'business') {
    const hasBusinessIdentity = Boolean(
      hasValidUrl ||
        isPresent(lead.profileUrl) ||
        isPresent(lead.businessWebsite) ||
        isPresent(lead.businessAddress) ||
        isPresent(lead.businessPhone)
    );
    return hasName && hasBusinessIdentity;
  }
  return hasName && hasValidUrl;
}

/**
 * Validates that a lead has ALL THREE mandatory contact fields:
 * - Business Email (valid format)
  * - Business Phone Number (>= 7 digits)
  * - Official Business Website (passes isOfficialBusinessWebsiteUrl)
 */
export function hasValidMandatoryContactInfo(lead: RawLead): {
  valid: boolean;
  missingEmail: boolean;
  missingPhone: boolean;
  missingWebsite: boolean;
} {
  const email = (lead.businessEmail || (lead as any).business_email || (lead as any).email || '').trim();
  const phone = (lead.businessPhone || (lead as any).business_phone || (lead as any).phone || '').trim();
  const website = (lead.businessWebsite || (lead as any).business_website || (lead as any).website || '').trim();

  const hasEmail = Boolean(
    email &&
      email !== 'N/A' &&
      email !== 'Unavailable' &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  );

  const phoneDigits = phone.replace(/\D/g, '');
  const hasPhone = Boolean(
    phone &&
      phone !== 'N/A' &&
      phone !== 'Unavailable' &&
      phoneDigits.length >= 7
  );

  const hasWebsite = Boolean(
    website &&
      website !== 'N/A' &&
      website !== 'Unavailable' &&
      isOfficialBusinessWebsiteUrl(website)
  );

  return {
    valid: hasEmail && hasPhone && hasWebsite,
    missingEmail: !hasEmail,
    missingPhone: !hasPhone,
    missingWebsite: !hasWebsite
  };
}

/**
 * Validates whether a lead's Instagram follower count matches the requested filter range.
 * Throws an error if minimum > maximum. Excludes leads with unavailable follower counts when filter is active.
 */
export function matchesInstagramFollowersFilter(lead: RawLead, filters?: LeadFilter): boolean {
  if (!filters) return true;
  const min = filters.minInstagramFollowers;
  const max = filters.maxInstagramFollowers;

  const hasMin = min !== undefined && !Number.isNaN(Number(min)) && String(min).trim() !== '';
  const hasMax = max !== undefined && !Number.isNaN(Number(max)) && String(max).trim() !== '';

  if (!hasMin && !hasMax) return true;

  const minVal = hasMin ? Number(min) : 0;
  const maxVal = hasMax ? Number(max) : Infinity;

  if (minVal > maxVal) {
    throw new Error('Minimum followers cannot be greater than maximum followers.');
  }

  let followers: number | undefined = (lead as any).instagramFollowers;
  if (followers === undefined && typeof lead.connectionsOrFollowers === 'string') {
    const m =
      lead.connectionsOrFollowers.match(/([\d,]+)\s*(?:followers|following)/i) ||
      lead.connectionsOrFollowers.match(/^([\d,]+)$/);
    if (m) {
      const parsed = Number(m[1].replace(/,/g, ''));
      if (!Number.isNaN(parsed)) followers = parsed;
    }
  }

  if (followers === undefined || Number.isNaN(followers)) {
    return false; // Unavailable follower count excluded when filter is active
  }

  return followers >= minVal && followers <= maxVal;
}

/**
 * Executes the complete lead filtering, mandatory contact verification, follower range filtering, and deduplication process.
 */
export function filterAndDeduplicateLeads(
  candidates: RawLead[],
  filters?: LeadFilter
): DeduplicationResult {
  const rawCandidatesCount = candidates.length;
  console.log(`[Dedupe Diagnostic] Starting with ${rawCandidatesCount} raw candidates`);

  let excludedMissingEmail = 0;
  let excludedMissingPhone = 0;
  let excludedMissingWebsite = 0;
  let excludedInstagramFollowers = 0;
  let leadsMeetingMandatoryRequirements = 0;

  // Step 1 & 2: Validate required fields, mandatory contact info, and Instagram followers range
  const validRecords: RawLead[] = [];
  for (const rawLead of candidates) {
    if (!isValidLeadRecord(rawLead)) continue;

    const contactCheck = hasValidMandatoryContactInfo(rawLead);
    if (!contactCheck.valid) {
      if (contactCheck.missingEmail) excludedMissingEmail++;
      if (contactCheck.missingPhone) excludedMissingPhone++;
      if (contactCheck.missingWebsite) excludedMissingWebsite++;
      continue;
    }

    try {
      if (!matchesInstagramFollowersFilter(rawLead, filters)) {
        excludedInstagramFollowers++;
        continue;
      }
    } catch (err: any) {
      // Re-throw validation errors (e.g. min > max) so the API or caller catches them immediately
      throw err;
    }

    leadsMeetingMandatoryRequirements++;
    validRecords.push(rawLead);
  }

  const validRecordsCount = validRecords.length;
  console.log(`[Dedupe Diagnostic] Found ${validRecordsCount} qualifying records after mandatory contact & follower checks`);

  // Step 3 & 4: Normalize profile/reference URLs and remove duplicates
  const uniqueUrlLeadsMap = new Map<string, RawLead>();
  let duplicateProfilesRemoved = 0;
  let duplicateBusinessesRemoved = 0;

  for (const rawLead of validRecords) {
    const normalizedUrl = normalizeProfileUrl(rawLead.profileUrl);
    const dedupeKey = normalizedUrl || generatePersonCompositeKey(rawLead);
    const normalizedLead = {
      ...rawLead,
      profileUrl: normalizedUrl
    };

    if (uniqueUrlLeadsMap.has(dedupeKey)) {
      if (rawLead.leadType === 'business') duplicateBusinessesRemoved++;
      else duplicateProfilesRemoved++;
    } else {
      uniqueUrlLeadsMap.set(dedupeKey, normalizedLead);
    }
  }

  // Step 5: Remove duplicate people using composite key (name + company + profile URL)
  const uniquePeopleMap = new Map<string, RawLead>();
  let duplicatePeopleRemoved = 0;

  for (const lead of uniqueUrlLeadsMap.values()) {
    const compositeKey = generatePersonCompositeKey(lead);
    if (uniquePeopleMap.has(compositeKey)) {
      if (lead.leadType === 'business') duplicateBusinessesRemoved++;
      else duplicatePeopleRemoved++;
    } else {
      uniquePeopleMap.set(compositeKey, lead);
    }
  }

  const finalUniqueLeads = Array.from(uniquePeopleMap.values());
  const totalDuplicatesRemoved = duplicateProfilesRemoved + duplicatePeopleRemoved;

  console.log(`[Dedupe Diagnostic] Final pipeline result: ${finalUniqueLeads.length} unique leads`);

  return {
    rawCandidatesCount,
    validRecordsCount,
    duplicateProfilesRemoved,
    duplicatePeopleRemoved,
    duplicateBusinessesRemoved,
    totalDuplicatesRemoved,
    totalBusinessesDiscovered: rawCandidatesCount,
    leadsMeetingMandatoryRequirements,
    excludedMissingEmail,
    excludedMissingPhone,
    excludedMissingWebsite,
    excludedInstagramFollowers,
    finalUniqueLeads
  };
}
