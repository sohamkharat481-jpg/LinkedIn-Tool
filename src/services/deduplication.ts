import {
  DeduplicationResult,
  InstagramProfileStatus,
  LeadFilter,
  LeadSearchReport,
  PerLeadEnrichmentDiagnostic,
  RawLead
} from '../types';
import {
  extractInstagramHandleFromUrl,
  isOfficialBusinessWebsiteUrl,
  normalizeInstagramProfileUrl,
  sanitizeInstagramUsername
} from './leadNormalizer';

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

export function isInstagramOnlyLead(lead: RawLead | Record<string, any>): boolean {
  if (!lead || typeof lead !== 'object') return false;
  const anyLead = lead as any;
  const igUsername =
    sanitizeInstagramUsername(anyLead.instagramUsername ?? anyLead.instagram_username) ||
    extractInstagramHandleFromUrl(anyLead.instagramProfileUrl ?? anyLead.instagram_profile_url);
  if (!igUsername) return false;

  const isFalsyOrPlaceholder = (val: unknown) => {
    const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return !s || ['n/a', 'na', 'unavailable', 'null', 'undefined', 'none'].includes(s);
  };

  const hasEmail = !isFalsyOrPlaceholder(anyLead.businessEmail ?? anyLead.business_email ?? anyLead.email);
  const hasPhone = !isFalsyOrPlaceholder(anyLead.businessPhone ?? anyLead.business_phone ?? anyLead.phone);
  const hasWebsite = !isFalsyOrPlaceholder(anyLead.businessWebsite ?? anyLead.business_website ?? anyLead.website);

  return !hasEmail && !hasPhone && !hasWebsite;
}

export function isValidLeadRecord(lead: RawLead): boolean {
  if (!lead) return false;
  const isPresent = (value: string | undefined) =>
    Boolean(value?.trim() && !['n/a', 'na', 'unknown'].includes(value.trim().toLowerCase()));
  const igUsername = extractInstagramUsername(
    lead.instagramUsername ?? (lead as any).instagram_username,
    lead.instagramProfileUrl ?? (lead as any).instagram_profile_url
  );
  const igProfileUrl = normalizeInstagramProfileUrl(
    lead.instagramProfileUrl ?? (lead as any).instagram_profile_url,
    igUsername
  );
  if (isInstagramOnlyLead(lead)) {
    return Boolean(igUsername && igProfileUrl);
  }

  const hasName = Boolean(isPresent(lead.fullName) && lead.fullName.trim().length >= 2);
  const rawUrl = (lead.profileUrl || '').trim().toLowerCase();
  const hasValidUrl = Boolean(
    rawUrl &&
      (rawUrl.includes('wikidata.org') ||
        rawUrl.includes('linkedin.com') ||
        rawUrl.includes('instagram.com') ||
        rawUrl.startsWith('http://') ||
        rawUrl.startsWith('https://'))
  );
  if (lead.leadType === 'business') {
    const hasBusinessIdentity = Boolean(
      hasValidUrl ||
        isPresent(lead.profileUrl) ||
        isPresent(lead.businessWebsite) ||
        isPresent(lead.businessAddress) ||
        isPresent(lead.businessPhone) ||
        Boolean(igUsername)
    );
    return hasName && hasBusinessIdentity;
  }
  return hasName && (hasValidUrl || Boolean(igUsername && igProfileUrl));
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
 * Safely extracts a clean Instagram username from a raw handle string or profile URL.
 */
export function extractInstagramUsername(rawUsername?: string, profileUrl?: string): string | undefined {
  const fromRaw = sanitizeInstagramUsername(rawUsername);
  if (fromRaw) return fromRaw;
  if (profileUrl && profileUrl.trim()) {
    return extractInstagramHandleFromUrl(profileUrl);
  }
  return undefined;
}

/**
 * Executes lead filtering, mandatory contact verification (allowing Instagram-only leads),
 * deduplication, and exclusion diagnostics.
 * Guarantees mathematical reconciliation: finalQualifyingLeads + totalExcluded === rawCandidatesCount.
 */
export function filterAndDeduplicateLeads(
  candidates: RawLead[],
  _filters?: LeadFilter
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
    duplicate: 0,
    otherErrors: 0,
    totalExcluded: 0
  };

  const secondaryIssues = {
    alsoMissingEmail: 0,
    alsoMissingPhone: 0,
    alsoMissingWebsite: 0,
    enrichmentIncomplete: 0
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
    const instagramUsername = extractInstagramUsername(rawLead.instagramUsername, rawLead.instagramProfileUrl);
    const instagramProfileUrl = normalizeInstagramProfileUrl(rawLead.instagramProfileUrl, instagramUsername);
    const hasInstagramProfile =
      rawLead.instagramProfileStatus === 'PROFILE_FOUND' ||
      (Boolean(instagramProfileUrl || instagramUsername) &&
        rawLead.instagramProfileStatus !== 'NOT_FOUND');

    const instagramDiscoveryStatus: InstagramProfileStatus =
      rawLead.instagramProfileStatus ||
      (hasInstagramProfile ? 'PROFILE_FOUND' : rawLead.enrichedAt ? 'NOT_FOUND' : 'NOT_CHECKED');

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

    return {
      businessName: rawLead.companyName || rawLead.fullName || (instagramUsername ? `@${instagramUsername}` : 'Unknown Business'),
      website,
      websiteFetchStatus,
      emailExtractionStatus,
      extractedEmail,
      emailSourceUrl: rawLead.emailSourceUrl,
      instagramUsername,
      instagramProfileUrl,
      instagramSourceUrl: rawLead.instagramSourceUrl || rawLead.instagramDiscoverySource,
      instagramDiscoveryStatus,
      instagramPlatformStatus: rawLead.instagramPlatformStatus,
      instagramDiscoveryEvidence: rawLead.instagramVerificationEvidence,
      finalQualificationStatus: 'QUALIFIED',
      exactRejectionReason: null,
      durationMs: rawLead.enrichmentDurationMs
    };
  });

  // Step 1: Evaluate candidates for record validity and mandatory contact requirements
  const qualifyingBeforeDedupe: Array<{ lead: RawLead; origIdx: number }> = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const rawLead = candidates[idx];
    const diag = perLeadDiagnostics[idx];

    if (!isValidLeadRecord(rawLead)) {
      exclusionBreakdown.otherErrors++;
      const sec = collectLeadSecondaryIssues(rawLead, 'otherErrors', checkMandatoryContactInfo(rawLead));
      diag.finalQualificationStatus = 'EXCLUDED';
      diag.exactRejectionReason = 'otherErrors';
      if (sec.length > 0) diag.secondaryIssues = sec;
      continue;
    }

    const igOnly = isInstagramOnlyLead(rawLead);
    const contactCheck = checkMandatoryContactInfo(rawLead);
    if (!igOnly && !contactCheck.valid) {
      let primaryReason: Exclude<keyof typeof exclusionBreakdown, 'totalExcluded'>;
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

    const igUsername = extractInstagramUsername(rawLead.instagramUsername, rawLead.instagramProfileUrl);
    const igUrl = normalizeInstagramProfileUrl(rawLead.instagramProfileUrl, igUsername);
    const normalizedCandidate: RawLead = igOnly
      ? {
          ...rawLead,
          fullName: rawLead.fullName?.trim() || rawLead.companyName?.trim() || (igUsername ? `@${igUsername}` : ''),
          companyName: rawLead.companyName?.trim() || rawLead.fullName?.trim() || (igUsername ? `@${igUsername}` : ''),
          profileUrl: rawLead.profileUrl?.trim() || igUrl || '',
          instagramUsername: igUsername,
          instagramProfileUrl: igUrl,
          instagramProfileStatus: rawLead.instagramProfileStatus || 'PROFILE_FOUND'
        }
      : {
          ...rawLead,
          ...(igUsername ? { instagramUsername: igUsername } : {}),
          ...(igUrl ? { instagramProfileUrl: igUrl } : {})
        };

    qualifyingBeforeDedupe.push({ lead: normalizedCandidate, origIdx: idx });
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
    exclusionBreakdown.duplicate +
    exclusionBreakdown.otherErrors;

  const reconciled = finalUniqueLeads.length + exclusionBreakdown.totalExcluded === rawCandidatesCount;

  const successfullyEnriched = candidates.filter(
    (c) => Boolean(c.enrichedAt && !c.websiteFetchError && !c.enrichmentError)
  ).length;
  const instagramProfileFoundCount = candidates.filter(
    (c) =>
      c.instagramProfileStatus === 'PROFILE_FOUND' ||
      (Boolean(c.instagramProfileUrl || c.instagramUsername) && c.instagramProfileStatus !== 'NOT_FOUND')
  ).length;

  const searchReport: LeadSearchReport = {
    candidatesDiscovered: rawCandidatesCount,
    successfullyEnriched,
    missingEmail: exclusionBreakdown.missingEmail,
    missingPhone: exclusionBreakdown.missingPhone,
    missingWebsite: exclusionBreakdown.missingWebsite,
    instagramProfileFound: instagramProfileFoundCount,
    finalQualifyingLeads: finalUniqueLeads.length,
    reconciled,
    reconciledSummaryMatchesDetailed: reconciled,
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
    finalUniqueLeads,
    exclusionBreakdown,
    searchReport,
    perLeadDiagnostics
  };
}
