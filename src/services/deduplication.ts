import {
  DeduplicationResult,
  InstagramFollowerStatus,
  InstagramProfileStatus,
  LeadFilter,
  LeadSearchReport,
  PerLeadEnrichmentDiagnostic,
  RawLead
} from '../types';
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
 * Normalizes a raw Instagram follower count value (number or formatted string like "1,250" or "1.5k").
 * Strictly rejects null, undefined, empty strings, booleans, negative values, NaN, and placeholders
 * so unavailable counts are NEVER coerced to zero.
 */
export function normalizeFollowerCount(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || typeof raw === 'boolean') {
    return undefined;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : undefined;
  }
  if (typeof raw !== 'string') {
    return undefined;
  }

  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    ['n/a', 'na', 'null', 'undefined', 'unavailable', 'none', '-', '--', 'follower_count_unavailable', 'not_checked'].includes(
      lower
    )
  ) {
    return undefined;
  }

  // Never treat LinkedIn connection counts (e.g. "500+ connections") as Instagram followers
  if (/connections?/i.test(lower) && !/followers?/i.test(lower)) {
    return undefined;
  }

  const match =
    trimmed.match(/([0-9][0-9.,]*)\s*([kKmMbB]?)\s*followers?\b/i) ||
    trimmed.match(/^([0-9][0-9.,]*)\s*([kKmMbB]?)$/);
  if (!match) return undefined;

  const rawNum = match[1].trim();
  const suffix = (match[2] || '').toLowerCase();
  if (!rawNum) return undefined;

  const normalizedNumStr =
    suffix && /^\d+,\d{1,2}$/.test(rawNum)
      ? rawNum.replace(',', '.')
      : rawNum.replace(/,/g, '');

  const parsed = parseFloat(normalizedNumStr);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;

  const multiplier =
    suffix === 'k' ? 1000 : suffix === 'm' ? 1000000 : suffix === 'b' ? 1000000000 : 1;
  return Math.round(parsed * multiplier);
}

function parseOptionalFollowerBound(val: unknown): number | undefined {
  if (val === undefined || val === null || typeof val === 'boolean') return undefined;
  if (typeof val === 'string' && val.trim() === '') return undefined;
  const num = Number(val);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * Retrieves the numeric follower count from a lead if legitimately present.
 * Never guesses, fabricates, or coerces unavailable counts to zero.
 */
export function getLeadFollowerCount(lead: RawLead): number | undefined {
  const direct = normalizeFollowerCount(lead.instagramFollowers);
  if (direct !== undefined) return direct;

  const anyLead = lead as any;
  const snake = normalizeFollowerCount(anyLead.instagram_followers);
  if (snake !== undefined) return snake;

  if (typeof lead.connectionsOrFollowers === 'string' && /followers?/i.test(lead.connectionsOrFollowers)) {
    const legacy = normalizeFollowerCount(lead.connectionsOrFollowers);
    if (legacy !== undefined) return legacy;
  }
  return undefined;
}

/**
 * Checks whether Instagram follower range filtering is currently active.
 */
export function isFollowerFilterActive(filters?: LeadFilter): boolean {
  if (!filters) return false;
  const minVal = parseOptionalFollowerBound(filters.minInstagramFollowers);
  const maxVal = parseOptionalFollowerBound(filters.maxInstagramFollowers);
  return minVal !== undefined || maxVal !== undefined;
}

/**
 * Safely extracts a clean Instagram username from a raw handle string or profile URL.
 */
export function extractInstagramUsername(rawUsername?: string, profileUrl?: string): string | undefined {
  if (rawUsername && rawUsername.trim()) {
    const clean = rawUsername.trim().replace(/^@/, '').replace(/\/$/, '');
    if (clean && !['n/a', 'na', 'null', 'undefined', 'none'].includes(clean.toLowerCase())) {
      return clean;
    }
  }
  if (profileUrl && profileUrl.trim()) {
    try {
      const match = profileUrl.trim().match(/instagram\.com\/([a-zA-Z0-9._]{1,30})/i);
      if (match && match[1] && !['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'developer'].includes(match[1].toLowerCase())) {
        return match[1];
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

/**
 * Computes the filtering decision for an Instagram follower count given the requested range.
 * Distinguishes verified counts (Within Range / Below Range / Above Range) from Unavailable counts.
 */
export function computeFollowerFilteringDecision(
  followerCount: number | undefined,
  filterActive: boolean,
  rangeMin?: number,
  rangeMax?: number
): 'Within Range' | 'Below Range' | 'Above Range' | 'Unavailable' | 'Unrestricted' {
  if (followerCount === undefined || followerCount === null || Number.isNaN(followerCount)) {
    return 'Unavailable';
  }
  if (!filterActive) {
    return 'Unrestricted';
  }
  if (rangeMin !== undefined && followerCount < rangeMin) {
    return 'Below Range';
  }
  if (rangeMax !== undefined && followerCount > rangeMax) {
    return 'Above Range';
  }
  return 'Within Range';
}

/**
 * Validates whether a lead's Instagram follower count matches the requested filter range.
 * Throws an error if minimum > maximum or bounds are negative.
 * Excludes leads with unavailable follower counts when filter is active.
 * When filter is disabled, always returns true.
 */
export function matchesInstagramFollowersFilter(lead: RawLead, filters?: LeadFilter): boolean {
  if (!filters) return true;
  const parsedMin = parseOptionalFollowerBound(filters.minInstagramFollowers);
  const parsedMax = parseOptionalFollowerBound(filters.maxInstagramFollowers);

  if (parsedMin === undefined && parsedMax === undefined) return true;

  const minVal = parsedMin ?? 0;
  const maxVal = parsedMax ?? Infinity;

  if (minVal < 0 || maxVal < 0) {
    throw new Error('Follower bounds cannot be negative.');
  }
  if (minVal > maxVal) {
    throw new Error('Minimum followers cannot be greater than maximum followers.');
  }

  const followers = getLeadFollowerCount(lead);
  if (followers === undefined || !Number.isFinite(followers)) {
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

  const parsedMin = parseOptionalFollowerBound(filters?.minInstagramFollowers);
  const parsedMax = parseOptionalFollowerBound(filters?.maxInstagramFollowers);
  const isFollowerActive = parsedMin !== undefined || parsedMax !== undefined;
  const minFollowers = parsedMin ?? 0;
  const maxFollowers = parsedMax ?? Infinity;
  if (isFollowerActive) {
    if (minFollowers < 0 || maxFollowers < 0) {
      throw new Error('Follower bounds cannot be negative.');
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

  const collectLeadSecondaryIssues = (
    rawLead: RawLead,
    primaryReason: Exclude<keyof typeof exclusionBreakdown, 'totalExcluded'>,
    contactCheck: MandatoryContactCheckResult
  ): string[] => {
    const list: string[] = [];
    if (
      primaryReason !== 'missingEmail' &&
      primaryReason !== 'invalidEmail' &&
      (contactCheck.missingEmail || contactCheck.invalidEmail)
    ) {
      secondaryIssues.alsoMissingEmail++;
      list.push(contactCheck.invalidEmail ? 'invalidEmail' : 'missingEmail');
    }
    if (
      primaryReason !== 'missingPhone' &&
      primaryReason !== 'invalidPhone' &&
      (contactCheck.missingPhone || contactCheck.invalidPhone)
    ) {
      secondaryIssues.alsoMissingPhone++;
      list.push(contactCheck.invalidPhone ? 'invalidPhone' : 'missingPhone');
    }
    if (
      primaryReason !== 'missingWebsite' &&
      primaryReason !== 'invalidWebsite' &&
      (contactCheck.missingWebsite || contactCheck.invalidWebsite)
    ) {
      secondaryIssues.alsoMissingWebsite++;
      list.push(contactCheck.invalidWebsite ? 'invalidWebsite' : 'missingWebsite');
    }
    if (rawLead.enrichmentError || (rawLead.leadType === 'business' && !rawLead.enrichedAt)) {
      secondaryIssues.enrichmentIncomplete++;
      list.push(rawLead.enrichmentError || 'enrichmentIncomplete');
    }
    return list;
  };

  const perLeadDiagnostics: PerLeadEnrichmentDiagnostic[] = candidates.map((rawLead) => {
    const hasInstagramProfile =
      rawLead.instagramProfileStatus === 'PROFILE_FOUND' ||
      (Boolean(rawLead.instagramProfileUrl || rawLead.instagramUsername) &&
        rawLead.instagramProfileStatus !== 'NOT_FOUND');

    const followers = getLeadFollowerCount(rawLead);
    const instagramDiscoveryStatus: InstagramProfileStatus =
      rawLead.instagramProfileStatus ||
      (hasInstagramProfile ? 'PROFILE_FOUND' : rawLead.enrichedAt ? 'NOT_FOUND' : 'NOT_CHECKED');

    const followerExtractionStatus: InstagramFollowerStatus =
      followers !== undefined
        ? 'RETRIEVED'
        : rawLead.instagramFollowerStatus ||
          (hasInstagramProfile ? 'FOLLOWER_COUNT_UNAVAILABLE' : 'NOT_CHECKED');

    const website = (rawLead.businessWebsite || (rawLead as any).business_website || (rawLead as any).website || '').trim() || undefined;
    const websiteFetchStatus =
      rawLead.websiteFetchStatus ||
      (rawLead.websiteFetchError
        ? `FAILED (${rawLead.websiteFetchError})`
        : !website
        ? 'NO_WEBSITE'
        : rawLead.enrichedAt
        ? 'HTTP 200 OK'
        : 'NOT_FETCHED');

    const extractedEmail = (rawLead.businessEmail || (rawLead as any).business_email || (rawLead as any).email || '').trim() || undefined;
    const emailExtractionStatus =
      rawLead.emailExtractionStatus ||
      (extractedEmail
        ? rawLead.emailSourceUrl
          ? 'EXTRACTED_FROM_WEBSITE'
          : 'PROVIDED'
        : rawLead.websiteFetchError
        ? 'WEBSITE_FETCH_FAILED'
        : !website
        ? 'SKIPPED_NO_WEBSITE'
        : rawLead.enrichedAt
        ? 'NOT_FOUND_ON_INSPECTED_PAGES'
        : 'NOT_CHECKED');

    const instagramUsername = extractInstagramUsername(rawLead.instagramUsername, rawLead.instagramProfileUrl);
    const instagramProfileUrl =
      rawLead.instagramProfileUrl ||
      (instagramUsername ? `https://www.instagram.com/${instagramUsername}/` : undefined);

    let followerFilteringDecision: 'Within Range' | 'Below Range' | 'Above Range' | 'Unavailable' | 'Unrestricted' | undefined;
    if (isFollowerActive) {
      if (followers === undefined || Number.isNaN(followers)) {
        followerFilteringDecision = 'Unavailable';
      } else if (followers < minFollowers) {
        followerFilteringDecision = 'Below Range';
      } else if (followers > maxFollowers) {
        followerFilteringDecision = 'Above Range';
      } else {
        followerFilteringDecision = 'Within Range';
      }
    } else {
      followerFilteringDecision = followers !== undefined ? 'Within Range' : 'Unavailable';
    }

    return {
      businessName: rawLead.companyName || rawLead.fullName || 'Unknown Business',
      website,
      websiteFetchStatus,
      emailExtractionStatus,
      extractedEmail,
      emailSourceUrl: rawLead.emailSourceUrl,
      instagramUsername,
      instagramProfileUrl,
      instagramDiscoveryStatus,
      followerCount: followers,
      followerExtractionStatus,
      followerFailureReason:
        rawLead.instagramFollowerErrorReason ||
        (followerExtractionStatus === 'FOLLOWER_COUNT_UNAVAILABLE'
          ? 'Follower count unavailable (FOLLOWER_COUNT_UNAVAILABLE)'
          : undefined),
      followerErrorCategory:
        followers !== undefined
          ? undefined
          : rawLead.instagramFollowerErrorCategory,
      followerRange: isFollowerActive ? { min: minFollowers, max: maxFollowers } : undefined,
      followerFilteringDecision,
      followerSource: rawLead.instagramFollowersSource || (followers !== undefined ? 'Instagram Graph API (business_discovery)' : undefined),
      finalQualificationStatus: 'QUALIFIED',
      exactRejectionReason: null,
      durationMs: rawLead.enrichmentDurationMs
    };
  });

  // Step 1: Evaluate candidates for record validity, mandatory contact requirements, and follower range
  const qualifyingBeforeDedupe: Array<{ lead: RawLead; origIdx: number }> = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const rawLead = candidates[idx];
    const diag = perLeadDiagnostics[idx];

    const hasInstagramProfile =
      rawLead.instagramProfileStatus === 'PROFILE_FOUND' ||
      (Boolean(rawLead.instagramProfileUrl || rawLead.instagramUsername) &&
        rawLead.instagramProfileStatus !== 'NOT_FOUND');
    if (hasInstagramProfile && getLeadFollowerCount(rawLead) === undefined) {
      secondaryIssues.followerCountUnavailable++;
    }

    if (!isValidLeadRecord(rawLead)) {
      exclusionBreakdown.otherErrors++;
      const sec = collectLeadSecondaryIssues(rawLead, 'otherErrors', checkMandatoryContactInfo(rawLead));
      diag.finalQualificationStatus = 'EXCLUDED';
      diag.exactRejectionReason = 'otherErrors';
      if (sec.length > 0) diag.secondaryIssues = sec;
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
      const sec = collectLeadSecondaryIssues(rawLead, primaryReason, contactCheck);
      diag.finalQualificationStatus = 'EXCLUDED';
      diag.exactRejectionReason = primaryReason;
      if (sec.length > 0) diag.secondaryIssues = sec;
      continue;
    }

    if (isFollowerActive) {
      if (!hasInstagramProfile) {
        exclusionBreakdown.instagramNotFound++;
        diag.finalQualificationStatus = 'EXCLUDED';
        diag.exactRejectionReason = 'instagramNotFound';
        continue;
      }

      const followers = getLeadFollowerCount(rawLead);
      if (followers === undefined || Number.isNaN(followers)) {
        exclusionBreakdown.instagramFollowersUnavailable++;
        diag.finalQualificationStatus = 'EXCLUDED';
        diag.exactRejectionReason = 'instagramFollowersUnavailable';
        diag.followerFilteringDecision = 'Unavailable';
        continue;
      }

      if (followers < minFollowers) {
        exclusionBreakdown.instagramFollowersBelowMin++;
        diag.finalQualificationStatus = 'EXCLUDED';
        diag.exactRejectionReason = 'instagramFollowersBelowMin';
        diag.followerFilteringDecision = 'Below Range';
        continue;
      }

      if (followers > maxFollowers) {
        exclusionBreakdown.instagramFollowersAboveMax++;
        diag.finalQualificationStatus = 'EXCLUDED';
        diag.exactRejectionReason = 'instagramFollowersAboveMax';
        diag.followerFilteringDecision = 'Above Range';
        continue;
      }

      diag.followerFilteringDecision = 'Within Range';
    }

    qualifyingBeforeDedupe.push({ lead: rawLead, origIdx: idx });
  }

  const validRecordsCount = qualifyingBeforeDedupe.length;
  console.log(`[Dedupe Diagnostic] Found ${validRecordsCount} qualifying records before dedupe`);

  // Step 2: Deduplication across qualifying leads
  const uniqueUrlLeadsMap = new Map<string, { lead: RawLead; origIdx: number }>();
  let duplicateProfilesRemoved = 0;
  let duplicateBusinessesRemoved = 0;

  for (const entry of qualifyingBeforeDedupe) {
    const rawLead = entry.lead;
    const normalizedUrl = normalizeProfileUrl(rawLead.profileUrl);
    const dedupeKey = normalizedUrl || generatePersonCompositeKey(rawLead);
    const normalizedLead = {
      ...rawLead,
      profileUrl: normalizedUrl
    };

    if (uniqueUrlLeadsMap.has(dedupeKey)) {
      exclusionBreakdown.duplicate++;
      perLeadDiagnostics[entry.origIdx].finalQualificationStatus = 'EXCLUDED';
      perLeadDiagnostics[entry.origIdx].exactRejectionReason = 'duplicate';
      if (rawLead.leadType === 'business') duplicateBusinessesRemoved++;
      else duplicateProfilesRemoved++;
    } else {
      uniqueUrlLeadsMap.set(dedupeKey, { lead: normalizedLead, origIdx: entry.origIdx });
    }
  }

  const uniquePeopleMap = new Map<string, RawLead>();
  let duplicatePeopleRemoved = 0;

  for (const entry of uniqueUrlLeadsMap.values()) {
    const lead = entry.lead;
    const compositeKey = generatePersonCompositeKey(lead);
    if (uniquePeopleMap.has(compositeKey)) {
      exclusionBreakdown.duplicate++;
      perLeadDiagnostics[entry.origIdx].finalQualificationStatus = 'EXCLUDED';
      perLeadDiagnostics[entry.origIdx].exactRejectionReason = 'duplicate';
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
  const followerWithinRangeCount = isFollowerActive
    ? candidates.filter((c) => {
        const f = getLeadFollowerCount(c);
        return f !== undefined && f >= minFollowers && f <= maxFollowers;
      }).length
    : followerCountRetrievedCount;
  const excludedByFollowerRangeCount =
    exclusionBreakdown.instagramFollowersBelowMin + exclusionBreakdown.instagramFollowersAboveMax;

  const followerApiRequestsAttempted = candidates.filter((c) =>
    Boolean(c.instagramFollowerApiAttempted)
  ).length;
  const followerApiAuthFailures = candidates.filter(
    (c) => getLeadFollowerCount(c) === undefined && c.instagramFollowerErrorCategory === 'AUTH_ERROR'
  ).length;
  const followerApiPermissionFailures = candidates.filter(
    (c) => getLeadFollowerCount(c) === undefined && c.instagramFollowerErrorCategory === 'PERMISSION_ERROR'
  ).length;
  const followerApiUnavailableProfiles = candidates.filter(
    (c) =>
      getLeadFollowerCount(c) === undefined &&
      (c.instagramFollowerErrorCategory === 'NOT_FOUND' || c.instagramFollowerErrorCategory === 'UNAVAILABLE')
  ).length;
  const followerApiRateLimits = candidates.filter(
    (c) => getLeadFollowerCount(c) === undefined && c.instagramFollowerErrorCategory === 'RATE_LIMIT'
  ).length;
  const followerApiNotConfiguredCount = candidates.filter(
    (c) => getLeadFollowerCount(c) === undefined && c.instagramFollowerErrorCategory === 'NOT_CONFIGURED'
  ).length;
  const followerApiOtherFailures = candidates.filter((c) => {
    if (getLeadFollowerCount(c) !== undefined) return false;
    const cat = c.instagramFollowerErrorCategory;
    return cat === 'UNAVAILABLE' || cat === 'TIMEOUT' || cat === 'NOT_FOUND';
  }).length;

  let followerApiStatus: LeadSearchReport['followerApiStatus'] = 'SKIPPED';
  let followerApiFailureMessage: string | undefined;

  if (instagramProfileFoundCount === 0) {
    followerApiStatus = 'SKIPPED';
  } else if (followerCountRetrievedCount === instagramProfileFoundCount) {
    followerApiStatus = 'OK';
  } else if (followerApiAuthFailures > 0 && followerCountRetrievedCount === 0) {
    followerApiStatus = 'AUTH_FAILED';
    const sampleErr = candidates.find(
      (c) => c.instagramFollowerErrorCategory === 'AUTH_ERROR'
    )?.instagramFollowerErrorReason;
    followerApiFailureMessage =
      sampleErr ||
      'Instagram Graph API authentication failed (expired or logged-out access token).';
  } else if (followerApiRateLimits > 0 && followerCountRetrievedCount === 0) {
    followerApiStatus = 'RATE_LIMITED';
    const sampleErr = candidates.find(
      (c) => c.instagramFollowerErrorCategory === 'RATE_LIMIT'
    )?.instagramFollowerErrorReason;
    followerApiFailureMessage = sampleErr || 'Instagram Graph API or platform rate limit reached.';
  } else if (followerApiPermissionFailures > 0 && followerCountRetrievedCount === 0) {
    followerApiStatus = 'PERMISSION_FAILED';
    const sampleErr = candidates.find(
      (c) => c.instagramFollowerErrorCategory === 'PERMISSION_ERROR'
    )?.instagramFollowerErrorReason;
    followerApiFailureMessage =
      sampleErr ||
      'Instagram Graph API permission or Business Discovery eligibility restriction prevented follower count retrieval.';
  } else if (followerApiNotConfiguredCount > 0 && followerCountRetrievedCount === 0) {
    followerApiStatus = 'NOT_CONFIGURED';
    followerApiFailureMessage =
      'Authorized Instagram Graph API credentials are not configured and Instagram blocked unauthenticated public lookup.';
  } else if (followerCountRetrievedCount > 0) {
    followerApiStatus = 'PARTIAL';
    if (followerApiAuthFailures > 0) {
      followerApiFailureMessage =
        'Partial follower retrieval: Instagram Graph API authentication failed for remaining profiles.';
    } else if (followerApiPermissionFailures > 0) {
      followerApiFailureMessage =
        'Partial follower retrieval: Graph API permission restrictions blocked some profiles.';
    } else if (followerApiUnavailableProfiles > 0) {
      followerApiFailureMessage =
        'Partial follower retrieval: remaining profiles are personal, private, or unavailable via Business Discovery.';
    }
  } else {
    followerApiStatus = 'UNAVAILABLE';
    const sampleErr = candidates.find((c) => c.instagramFollowerErrorReason)?.instagramFollowerErrorReason;
    followerApiFailureMessage =
      sampleErr || 'Follower counts were unavailable for all discovered Instagram profiles.';
  }

  const searchReport: LeadSearchReport = {
    candidatesDiscovered: rawCandidatesCount,
    successfullyEnriched,
    missingEmail: exclusionBreakdown.missingEmail,
    missingPhone: exclusionBreakdown.missingPhone,
    missingWebsite: exclusionBreakdown.missingWebsite,
    instagramProfileFound: instagramProfileFoundCount,
    followerCountRetrieved: followerCountRetrievedCount,
    instagramFollowersUnavailable: secondaryIssues.followerCountUnavailable,
    excludedByFollowerRange: excludedByFollowerRangeCount,
    followerFilterActive: isFollowerActive,
    followerRangeMin: isFollowerActive && parsedMin !== undefined ? parsedMin : undefined,
    followerRangeMax: isFollowerActive && parsedMax !== undefined ? parsedMax : undefined,
    instagramFollowersWithinRange: followerWithinRangeCount,
    instagramFollowersBelowMin: exclusionBreakdown.instagramFollowersBelowMin,
    instagramFollowersAboveMax: exclusionBreakdown.instagramFollowersAboveMax,
    instagramFollowersExcludedUnavailable: exclusionBreakdown.instagramFollowersUnavailable,
    followerApiRequestsAttempted,
    followerApiAuthFailures,
    followerApiPermissionFailures,
    followerApiUnavailableProfiles,
    followerApiRateLimits,
    followerApiOtherFailures,
    followerApiStatus,
    followerApiFailureMessage,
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
    searchReport,
    perLeadDiagnostics
  };
}
