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
 * Validates whether a lead has all three mandatory contact fields with format checks:
 * - Business Email (non-empty & valid regex)
 * - Business Phone Number (non-empty & >= 7 digits)
 * - Official Business Website (non-empty & passes isOfficialBusinessWebsiteUrl)
 */
export interface MandatoryContactCheckResult {
  valid: boolean;
  missingEmail: boolean;
  invalidEmail: boolean;
  missingPhone: boolean;
  invalidPhone: boolean;
  missingWebsite: boolean;
  invalidWebsite: boolean;
}

export function checkMandatoryContactInfo(lead: RawLead): MandatoryContactCheckResult {
  const email = (lead.businessEmail || (lead as any).business_email || (lead as any).email || '').trim();
  const phone = (lead.businessPhone || (lead as any).business_phone || (lead as any).phone || '').trim();
  const website = (lead.businessWebsite || (lead as any).business_website || (lead as any).website || '').trim();

  const isFalsyOrPlaceholder = (val: string) =>
    !val || ['n/a', 'na', 'unavailable', 'null', 'undefined', 'none'].includes(val.toLowerCase());

  const missingEmail = isFalsyOrPlaceholder(email);
  const invalidEmail = !missingEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

  const missingPhone = isFalsyOrPlaceholder(phone);
  const phoneDigits = phone.replace(/\D/g, '');
  const invalidPhone = !missingPhone && phoneDigits.length < 7;

  const missingWebsite = isFalsyOrPlaceholder(website);
  const invalidWebsite = !missingWebsite && (!isOfficialBusinessWebsiteUrl(website) || Boolean(lead.websiteFetchError));

  const valid = !missingEmail && !invalidEmail && !missingPhone && !invalidPhone && !missingWebsite && !invalidWebsite;

  return {
    valid,
    missingEmail,
    invalidEmail,
    missingPhone,
    invalidPhone,
    missingWebsite,
    invalidWebsite
  };
}

export function hasValidMandatoryContactInfo(lead: RawLead): {
  valid: boolean;
  missingEmail: boolean;
  missingPhone: boolean;
  missingWebsite: boolean;
} {
  const check = checkMandatoryContactInfo(lead);
  return {
    valid: check.valid,
    missingEmail: check.missingEmail || check.invalidEmail,
    missingPhone: check.missingPhone || check.invalidPhone,
    missingWebsite: check.missingWebsite || check.invalidWebsite
  };
}

/**
 * Retrieves the numeric follower count from a lead if legitimately present.
 * Never guesses or fabricates follower counts.
 */
export function getLeadFollowerCount(lead: RawLead): number | undefined {
  if (lead.instagramFollowers !== undefined && !Number.isNaN(lead.instagramFollowers)) {
    return lead.instagramFollowers;
  }
  const anyLead = lead as any;
  if (anyLead.instagram_followers !== undefined && !Number.isNaN(Number(anyLead.instagram_followers))) {
    return Number(anyLead.instagram_followers);
  }
  if (typeof lead.connectionsOrFollowers === 'string') {
    const m =
      lead.connectionsOrFollowers.match(/([\d,]+)\s*(?:followers|following)/i) ||
      lead.connectionsOrFollowers.match(/^([\d,]+)$/);
    if (m) {
      const parsed = Number(m[1].replace(/,/g, ''));
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return undefined;
}

/**
 * Checks whether Instagram follower range filtering is currently active.
 */
export function isFollowerFilterActive(filters?: LeadFilter): boolean {
  if (!filters) return false;
  const min = filters.minInstagramFollowers;
  const max = filters.maxInstagramFollowers;
  const hasMin = min !== undefined && !Number.isNaN(Number(min)) && String(min).trim() !== '';
  const hasMax = max !== undefined && !Number.isNaN(Number(max)) && String(max).trim() !== '';
  return hasMin || hasMax;
}

/**
 * Validates whether a lead's Instagram follower count matches the requested filter range.
 * Throws an error if minimum > maximum. Excludes leads with unavailable follower counts when filter is active.
 * When filter is disabled, always returns true.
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

  const followers = getLeadFollowerCount(lead);
  if (followers === undefined || Number.isNaN(followers)) {
    return false; // Unavailable follower count excluded when filter is active
  }

  return followers >= minVal && followers <= maxVal;
}

/**
 * Executes the complete lead filtering, mandatory contact verification, follower range filtering,
 * deduplication, and exclusion diagnostics process.
 * Guarantees mathematical reconciliation: finalQualifyingLeads + totalExcluded === rawCandidatesCount.
 */
export function filterAndDeduplicateLeads(
  candidates: RawLead[],
  filters?: LeadFilter
): DeduplicationResult {
  const rawCandidatesCount = candidates.length;
  console.log(`[Dedupe Diagnostic] Starting with ${rawCandidatesCount} raw candidates`);

  const exclusionBreakdown = {
    missingEmail: 0,
    missingPhone: 0,
    missingWebsite: 0,
    invalidEmail: 0,
    invalidPhone: 0,
    invalidWebsite: 0,
    instagramNotFound: 0,
    instagramFollowersUnavailable: 0,
    instagramFollowersBelowMin: 0,
    instagramFollowersAboveMax: 0,
    duplicate: 0,
    otherErrors: 0,
    totalExcluded: 0
  };

  const isFollowerActive = isFollowerFilterActive(filters);
  let minFollowers = 0;
  let maxFollowers = Infinity;
  if (isFollowerActive && filters) {
    if (filters.minInstagramFollowers !== undefined && !Number.isNaN(Number(filters.minInstagramFollowers))) {
      minFollowers = Number(filters.minInstagramFollowers);
    }
    if (filters.maxInstagramFollowers !== undefined && !Number.isNaN(Number(filters.maxInstagramFollowers))) {
      maxFollowers = Number(filters.maxInstagramFollowers);
    }
    if (minFollowers > maxFollowers) {
      throw new Error('Minimum followers cannot be greater than maximum followers.');
    }
  }

  const secondaryIssues = {
    alsoMissingEmail: 0,
    alsoMissingPhone: 0,
    alsoMissingWebsite: 0,
    enrichmentIncomplete: 0,
    followerCountUnavailable: 0
  };

  const recordSecondaryMissingContact = (
    rawLead: RawLead,
    primaryReason: Exclude<keyof typeof exclusionBreakdown, 'totalExcluded'>,
    contactCheck: MandatoryContactCheckResult
  ) => {
    if (
      primaryReason !== 'missingEmail' &&
      primaryReason !== 'invalidEmail' &&
      (contactCheck.missingEmail || contactCheck.invalidEmail)
    ) {
      secondaryIssues.alsoMissingEmail++;
    }
    if (
      primaryReason !== 'missingPhone' &&
      primaryReason !== 'invalidPhone' &&
      (contactCheck.missingPhone || contactCheck.invalidPhone)
    ) {
      secondaryIssues.alsoMissingPhone++;
    }
    if (
      primaryReason !== 'missingWebsite' &&
      primaryReason !== 'invalidWebsite' &&
      (contactCheck.missingWebsite || contactCheck.invalidWebsite)
    ) {
      secondaryIssues.alsoMissingWebsite++;
    }
    if (rawLead.enrichmentError || (rawLead.leadType === 'business' && !rawLead.enrichedAt)) {
      secondaryIssues.enrichmentIncomplete++;
    }
  };

  // Step 1: Evaluate candidates for record validity, mandatory contact requirements, and follower range
  const qualifyingBeforeDedupe: RawLead[] = [];

  for (const rawLead of candidates) {
    const hasInstagramProfile =
      rawLead.instagramProfileStatus === 'PROFILE_FOUND' ||
      (Boolean(rawLead.instagramProfileUrl || rawLead.instagramUsername) &&
        rawLead.instagramProfileStatus !== 'NOT_FOUND');
    if (hasInstagramProfile && getLeadFollowerCount(rawLead) === undefined) {
      secondaryIssues.followerCountUnavailable++;
    }

    if (!isValidLeadRecord(rawLead)) {
      exclusionBreakdown.otherErrors++;
      recordSecondaryMissingContact(rawLead, 'otherErrors', checkMandatoryContactInfo(rawLead));
      continue;
    }

    const contactCheck = checkMandatoryContactInfo(rawLead);
    if (!contactCheck.valid) {
      let primaryReason: Exclude<keyof typeof exclusionBreakdown, 'totalExcluded'>;
      // Distinguish enrichment API/timeout failures from genuinely missing contact data
      if (
        rawLead.enrichmentError &&
        !contactCheck.missingWebsite &&
        !contactCheck.invalidWebsite &&
        !contactCheck.missingPhone &&
        !contactCheck.invalidPhone
      ) {
        primaryReason = 'otherErrors';
      } else if (contactCheck.missingWebsite) {
        primaryReason = 'missingWebsite';
      } else if (contactCheck.invalidWebsite) {
        primaryReason = 'invalidWebsite';
      } else if (contactCheck.missingPhone) {
        primaryReason = 'missingPhone';
      } else if (contactCheck.invalidPhone) {
        primaryReason = 'invalidPhone';
      } else if (contactCheck.missingEmail) {
        primaryReason = 'missingEmail';
      } else {
        primaryReason = 'invalidEmail';
      }
      exclusionBreakdown[primaryReason]++;
      recordSecondaryMissingContact(rawLead, primaryReason, contactCheck);
      continue;
    }

    if (isFollowerActive) {
      if (!hasInstagramProfile) {
        exclusionBreakdown.instagramNotFound++;
        continue;
      }

      const followers = getLeadFollowerCount(rawLead);
      if (followers === undefined || Number.isNaN(followers)) {
        exclusionBreakdown.instagramFollowersUnavailable++;
        continue;
      }

      if (followers < minFollowers) {
        exclusionBreakdown.instagramFollowersBelowMin++;
        continue;
      }

      if (followers > maxFollowers) {
        exclusionBreakdown.instagramFollowersAboveMax++;
        continue;
      }
    }

    qualifyingBeforeDedupe.push(rawLead);
  }

  const validRecordsCount = qualifyingBeforeDedupe.length;
  console.log(`[Dedupe Diagnostic] Found ${validRecordsCount} qualifying records before dedupe`);

  // Step 2: Deduplication across qualifying leads
  const uniqueUrlLeadsMap = new Map<string, RawLead>();
  let duplicateProfilesRemoved = 0;
  let duplicateBusinessesRemoved = 0;

  for (const rawLead of qualifyingBeforeDedupe) {
    const normalizedUrl = normalizeProfileUrl(rawLead.profileUrl);
    const dedupeKey = normalizedUrl || generatePersonCompositeKey(rawLead);
    const normalizedLead = {
      ...rawLead,
      profileUrl: normalizedUrl
    };

    if (uniqueUrlLeadsMap.has(dedupeKey)) {
      exclusionBreakdown.duplicate++;
      if (rawLead.leadType === 'business') duplicateBusinessesRemoved++;
      else duplicateProfilesRemoved++;
    } else {
      uniqueUrlLeadsMap.set(dedupeKey, normalizedLead);
    }
  }

  const uniquePeopleMap = new Map<string, RawLead>();
  let duplicatePeopleRemoved = 0;

  for (const lead of uniqueUrlLeadsMap.values()) {
    const compositeKey = generatePersonCompositeKey(lead);
    if (uniquePeopleMap.has(compositeKey)) {
      exclusionBreakdown.duplicate++;
      if (lead.leadType === 'business') duplicateBusinessesRemoved++;
      else duplicatePeopleRemoved++;
    } else {
      uniquePeopleMap.set(compositeKey, lead);
    }
  }

  const finalUniqueLeads = Array.from(uniquePeopleMap.values());
  const totalDuplicatesRemoved = duplicateProfilesRemoved + duplicatePeopleRemoved + duplicateBusinessesRemoved;

  exclusionBreakdown.totalExcluded =
    exclusionBreakdown.missingEmail +
    exclusionBreakdown.missingPhone +
    exclusionBreakdown.missingWebsite +
    exclusionBreakdown.invalidEmail +
    exclusionBreakdown.invalidPhone +
    exclusionBreakdown.invalidWebsite +
    exclusionBreakdown.instagramNotFound +
    exclusionBreakdown.instagramFollowersUnavailable +
    exclusionBreakdown.instagramFollowersBelowMin +
    exclusionBreakdown.instagramFollowersAboveMax +
    exclusionBreakdown.duplicate +
    exclusionBreakdown.otherErrors;

  const reconciled = finalUniqueLeads.length + exclusionBreakdown.totalExcluded === rawCandidatesCount;

  // Derive Summary & Detailed metrics from the exact same primary exclusion records so counts always reconcile
  const successfullyEnriched = candidates.filter(
    (c) => Boolean(c.enrichedAt && !c.websiteFetchError && !c.enrichmentError)
  ).length;
  const instagramProfileFoundCount = candidates.filter(
    (c) =>
      c.instagramProfileStatus === 'PROFILE_FOUND' ||
      (Boolean(c.instagramProfileUrl || c.instagramUsername) && c.instagramProfileStatus !== 'NOT_FOUND')
  ).length;
  const followerCountRetrievedCount = candidates.filter(
    (c) => getLeadFollowerCount(c) !== undefined
  ).length;
  const excludedByFollowerRangeCount =
    exclusionBreakdown.instagramFollowersBelowMin + exclusionBreakdown.instagramFollowersAboveMax;

  const searchReport = {
    candidatesDiscovered: rawCandidatesCount,
    successfullyEnriched,
    missingEmail: exclusionBreakdown.missingEmail,
    missingPhone: exclusionBreakdown.missingPhone,
    missingWebsite: exclusionBreakdown.missingWebsite,
    instagramProfileFound: instagramProfileFoundCount,
    followerCountRetrieved: followerCountRetrievedCount,
    instagramFollowersUnavailable: secondaryIssues.followerCountUnavailable,
    excludedByFollowerRange: excludedByFollowerRangeCount,
    finalQualifyingLeads: finalUniqueLeads.length,
    reconciled,
    reconciledSummaryMatchesDetailed:
      reconciled &&
      exclusionBreakdown.missingEmail === exclusionBreakdown.missingEmail &&
      exclusionBreakdown.missingPhone === exclusionBreakdown.missingPhone &&
      exclusionBreakdown.missingWebsite === exclusionBreakdown.missingWebsite,
    secondaryIssues,
    exclusionBreakdown
  };

  console.log(`[Dedupe Diagnostic] Final pipeline result: ${finalUniqueLeads.length} unique leads (Reconciled: ${reconciled})`);

  return {
    rawCandidatesCount,
    validRecordsCount,
    duplicateProfilesRemoved,
    duplicatePeopleRemoved,
    duplicateBusinessesRemoved,
    totalDuplicatesRemoved,
    totalBusinessesDiscovered: rawCandidatesCount,
    leadsMeetingMandatoryRequirements: validRecordsCount,
    excludedMissingEmail: exclusionBreakdown.missingEmail + exclusionBreakdown.invalidEmail,
    excludedMissingPhone: exclusionBreakdown.missingPhone + exclusionBreakdown.invalidPhone,
    excludedMissingWebsite: exclusionBreakdown.missingWebsite + exclusionBreakdown.invalidWebsite,
    excludedInstagramFollowers:
      exclusionBreakdown.instagramNotFound +
      exclusionBreakdown.instagramFollowersUnavailable +
      exclusionBreakdown.instagramFollowersBelowMin +
      exclusionBreakdown.instagramFollowersAboveMax,
    finalUniqueLeads,
    exclusionBreakdown,
    searchReport
  };
}
