/**
 * Unified Lead Data Enrichment Service
 *
 * Orchestrates automatic and on-demand enrichment of discovered leads:
 * - Preserves all verified source values (never replaces valid fields with empty strings)
 * - Runs bounded website & Wikidata contact/Instagram enrichment with strict timeout budgets
 * - Populates Instagram username/URL/verification, Email, Phone, Contact Person,
 *   Company Website, Contact Page URL, Address, City, Country, and Other Social URLs
 */

import { LeadRecord, RawLead } from '../types';
import {
  GraphCredentialsOverride,
  InstagramDiscoveryResult,
  InstagramDiscoveryService
} from './instagramDiscoveryService';
import {
  hasVerifiedContactEvidence,
  isGenuineContactPageUrl,
  isGenuineLinkedInProfileUrl,
  isOfficialBusinessWebsiteUrl,
  isValidHttpUrl,
  normalizeOfficialWebsiteUrl
} from '../services/leadNormalizer';

export interface EnrichmentBatchOptions {
  maxLeadsToEnrich?: number;
  concurrency?: number;
  totalBudgetMs?: number;
  graphCredentials?: GraphCredentialsOverride;
}

/**
 * Merges an InstagramDiscoveryResult into a RawLead or LeadRecord without
 * fabricating missing values or overwriting previously verified fields on lookup failure.
 */
export function mergeEnrichmentIntoLead<T extends RawLead | LeadRecord>(
  lead: T,
  enrichment: InstagramDiscoveryResult,
  durationMs?: number
): T {
  const isLookupFailed = enrichment.instagramVerificationStatus === 'Lookup Failed';

  const nextWebsite =
    normalizeOfficialWebsiteUrl(lead.businessWebsite) ||
    normalizeOfficialWebsiteUrl(enrichment.businessWebsite);
  const nextEmail = lead.businessEmail || enrichment.discoveredEmail;
  const nextPhone = lead.businessPhone || enrichment.discoveredPhone;
  const nextContactPerson = lead.contactPerson || enrichment.contactPerson;
  const candidateContactPage =
    (isGenuineContactPageUrl(lead.contactPageUrl) ? lead.contactPageUrl : undefined) ||
    (isGenuineContactPageUrl(enrichment.contactPageUrl) ? enrichment.contactPageUrl : undefined) ||
    (isGenuineContactPageUrl(enrichment.sourcePageUrl) ? enrichment.sourcePageUrl : undefined);
  const nextContactPageUrl = candidateContactPage;
  const nextAddress = lead.businessAddress || enrichment.discoveredAddress;
  const nextCity = lead.businessCity || enrichment.discoveredCity;
  const nextCountry = lead.businessCountry || enrichment.discoveredCountry;
  const nextLinkedIn =
    lead.linkedInProfileUrl ||
    (isGenuineLinkedInProfileUrl(enrichment.discoveredLinkedInUrl)
      ? enrichment.discoveredLinkedInUrl
      : undefined);

  const rejectedPreExistingSocial =
    lead.businessWebsite && !isOfficialBusinessWebsiteUrl(lead.businessWebsite) && isValidHttpUrl(lead.businessWebsite)
      ? [lead.businessWebsite]
      : [];

  const mergedSocials = Array.from(
    new Set([...(lead.otherSocialUrls || []), ...(enrichment.otherSocialUrls || []), ...rejectedPreExistingSocial].filter(isValidHttpUrl))
  );

  // Preserve previously verified Instagram handle if a re-check fails or finds nothing
  const shouldKeepExistingInstagram =
    Boolean(lead.instagramUsername) &&
    (isLookupFailed || !enrichment.instagramUsername);

  const nextInstagramUsername = shouldKeepExistingInstagram
    ? lead.instagramUsername
    : enrichment.instagramUsername || lead.instagramUsername;
  const nextInstagramProfileUrl = shouldKeepExistingInstagram
    ? lead.instagramProfileUrl
    : enrichment.instagramProfileUrl || lead.instagramProfileUrl;
  const nextInstagramStatus = shouldKeepExistingInstagram && !isLookupFailed
    ? lead.instagramVerificationStatus
    : enrichment.instagramVerificationStatus || lead.instagramVerificationStatus;
  const nextInstagramEvidence = enrichment.instagramVerificationEvidence || lead.instagramVerificationEvidence;
  const nextInstagramSource =
    shouldKeepExistingInstagram && !isLookupFailed
      ? lead.instagramDiscoverySource
      : enrichment.instagramDiscoverySource || lead.instagramDiscoverySource;

  const hasVerifiedContact = hasVerifiedContactEvidence({
    businessEmail: nextEmail,
    businessPhone: nextPhone,
    contactPerson: nextContactPerson,
    contactPageUrl: nextContactPageUrl
  });

  const resolvedContactStatus = hasVerifiedContact
    ? 'Available'
    : enrichment.contactVerificationStatus && enrichment.contactVerificationStatus !== 'Available'
    ? enrichment.contactVerificationStatus
    : lead.contactVerificationStatus && lead.contactVerificationStatus !== 'Available'
    ? lead.contactVerificationStatus
    : nextWebsite
    ? 'Not found'
    : 'Not listed';

  const websiteVerificationStatus = enrichment.websiteFetchError
    ? 'NOT_FOUND'
    : nextWebsite
    ? enrichment.enrichedAt && !isLookupFailed
      ? 'VERIFIED'
      : lead.websiteVerificationStatus || 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const emailVerificationStatus = enrichment.discoveredEmail
    ? enrichment.discoveredEmailStatus === 'Verified Business Email'
      ? 'VERIFIED'
      : 'FOUND_NOT_VERIFIED'
    : nextEmail
    ? lead.emailVerificationStatus || 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const phoneVerificationStatus = nextPhone
    ? lead.businessPhone && enrichment.discoveredPhone
      ? 'VERIFIED'
      : lead.phoneVerificationStatus || 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const linkedInVerificationStatus = nextLinkedIn
    ? lead.linkedInVerificationStatus || 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  return {
    ...lead,
    businessWebsite: nextWebsite,
    businessEmail: nextEmail,
    emailSourceUrl: enrichment.discoveredEmail
      ? enrichment.discoveredEmailSourceUrl || lead.emailSourceUrl
      : lead.emailSourceUrl,
    businessPhone: nextPhone,
    contactPerson: nextContactPerson,
    contactPageUrl: nextContactPageUrl,
    businessAddress: nextAddress,
    businessCity: nextCity,
    businessCountry: nextCountry,
    linkedInProfileUrl: nextLinkedIn,
    otherSocialUrls: mergedSocials.length > 0 ? mergedSocials : undefined,
    contactSource: nextContactPageUrl || lead.contactSource || enrichment.enrichmentSource,
    contactVerificationStatus: resolvedContactStatus,
    websiteVerificationStatus,
    emailVerificationStatus,
    phoneVerificationStatus,
    linkedInVerificationStatus,
    lastVerifiedAt: enrichment.enrichedAt || lead.lastVerifiedAt,
    websiteFetchError: enrichment.websiteFetchError,
    websiteFetchStatus: enrichment.websiteFetchStatus || (lead as RawLead).websiteFetchStatus,
    emailExtractionStatus: enrichment.emailExtractionStatus || (lead as RawLead).emailExtractionStatus,
    enrichmentDurationMs: durationMs ?? (lead as RawLead).enrichmentDurationMs,
    enrichmentError: undefined,
    enrichmentSource: enrichment.enrichmentSource || lead.enrichmentSource,
    enrichedAt: enrichment.enrichedAt || lead.enrichedAt,
    instagramUsername: nextInstagramUsername,
    instagramProfileUrl: nextInstagramProfileUrl,
    instagramVerificationStatus: nextInstagramStatus,
    instagramSourceStatus:
      shouldKeepExistingInstagram && !isLookupFailed
        ? lead.instagramSourceStatus
        : enrichment.instagramSourceStatus || lead.instagramSourceStatus,
    instagramPlatformStatus:
      shouldKeepExistingInstagram && !isLookupFailed
        ? lead.instagramPlatformStatus
        : enrichment.instagramPlatformStatus || lead.instagramPlatformStatus,
    instagramPlatformCheckedAt: enrichment.instagramPlatformCheckedAt || lead.instagramPlatformCheckedAt,
    instagramVerificationEvidence: nextInstagramEvidence,
    instagramDiscoverySource: nextInstagramSource,
    instagramLastCheckedAt: enrichment.instagramLastCheckedAt || lead.instagramLastCheckedAt,
    instagramProfileStatus:
      shouldKeepExistingInstagram && !isLookupFailed
        ? lead.instagramProfileStatus
        : enrichment.instagramProfileStatus || lead.instagramProfileStatus,
    instagramFollowerStatus:
      shouldKeepExistingInstagram && !isLookupFailed
        ? lead.instagramFollowerStatus
        : enrichment.instagramFollowerStatus || lead.instagramFollowerStatus,
    instagramFollowers:
      enrichment.instagramFollowers !== undefined
        ? enrichment.instagramFollowers
        : (lead as any).instagramFollowers,
    instagramFollowersSource:
      enrichment.instagramFollowers !== undefined
        ? enrichment.instagramFollowersSource
        : lead.instagramFollowersSource,
    instagramFollowersRetrievedAt:
      enrichment.instagramFollowersRetrievedAt || lead.instagramFollowersRetrievedAt,
    instagramFollowerErrorReason:
      enrichment.instagramFollowers !== undefined
        ? undefined
        : enrichment.instagramFollowerErrorReason || lead.instagramFollowerErrorReason,
    instagramFollowerApiAttempted:
      enrichment.instagramFollowerApiAttempted !== undefined
        ? enrichment.instagramFollowerApiAttempted
        : (lead as RawLead).instagramFollowerApiAttempted,
    instagramFollowerErrorCategory:
      enrichment.instagramFollowers !== undefined
        ? undefined
        : enrichment.instagramFollowerErrorCategory || (lead as RawLead).instagramFollowerErrorCategory,
    connectionsOrFollowers:
      enrichment.instagramFollowers !== undefined
        ? `${enrichment.instagramFollowers.toLocaleString()} followers`
        : lead.connectionsOrFollowers
  };
}

export class LeadEnrichmentService {
  /**
   * Automatically enriches leads that have an official website (or missing contact/Instagram info)
   * using a sliding worker pool with bounded concurrency and an overall deadline so fast sites
   * are never blocked behind slow ones.
   */
  static async enrichLeadsBatch<T extends RawLead | LeadRecord>(
    leads: T[],
    options: EnrichmentBatchOptions = {}
  ): Promise<T[]> {
    if (!Array.isArray(leads) || leads.length === 0) return [];

    const maxLeads = options.maxLeadsToEnrich ?? 25;
    const concurrency = Math.max(1, options.concurrency ?? 8);
    const totalBudgetMs = options.totalBudgetMs ?? 28000;
    const deadline = Date.now() + totalBudgetMs;

    const output = [...leads];

    // Identify candidates missing key fields: prioritize leads with websites, then Wikidata/company leads
    const websiteIndices: number[] = [];
    const resolutionIndices: number[] = [];
    for (let i = 0; i < output.length; i++) {
      const l = output[i];
      const hasWebsite = Boolean(normalizeOfficialWebsiteUrl(l.businessWebsite));
      const hasResolvableIdentity =
        Boolean(l.profileUrl && /Q\d+/i.test(l.profileUrl)) ||
        Boolean(l.companyName && l.companyName.trim().length >= 2);
      const needsEnrichment =
        !l.businessWebsite ||
        !l.instagramUsername ||
        !l.businessEmail ||
        !l.businessPhone ||
        !l.contactPerson ||
        !l.contactPageUrl ||
        (hasWebsite && !l.enrichedAt) ||
        (Boolean(l.instagramUsername) && (l as any).instagramFollowers === undefined);
      if (!needsEnrichment) continue;
      if (hasWebsite) {
        websiteIndices.push(i);
      } else if (hasResolvableIdentity) {
        resolutionIndices.push(i);
      }
    }
    const candidateIndices = [...websiteIndices, ...resolutionIndices].slice(0, maxLeads);
    if (candidateIndices.length === 0) return output;

    let nextPointer = 0;
    const workerCount = Math.min(concurrency, candidateIndices.length);

    const runWorker = async () => {
      while (true) {
        const currentPos = nextPointer++;
        if (currentPos >= candidateIndices.length) return;

        const leadIdx = candidateIndices[currentPos];
        const lead = output[leadIdx];
        const remainingMs = deadline - Date.now();

        if (remainingMs <= 400) {
          if (!lead.enrichedAt) {
            output[leadIdx] = {
              ...lead,
              enrichmentError: 'Global enrichment time budget reached before completion',
              websiteFetchStatus: (lead as RawLead).websiteFetchStatus || 'BUDGET_EXHAUSTED',
              emailExtractionStatus: (lead as RawLead).emailExtractionStatus || 'SKIPPED_BUDGET_EXHAUSTED'
            };
          }
          continue;
        }

        const leadStart = Date.now();
        let raceTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          const inspectBudgetMs = Math.min(7500, Math.max(2000, remainingMs - 1000));
          const perLeadTimeoutMs = Math.min(remainingMs, 10000);

          const result = await Promise.race<InstagramDiscoveryResult | null>([
            InstagramDiscoveryService.discoverForLead(
              {
                fullName: lead.fullName,
                companyName: lead.companyName,
                businessWebsite: lead.businessWebsite,
                profileUrl: lead.profileUrl,
                location: lead.location,
                city: lead.businessCity,
                country: lead.businessCountry,
                businessCategory: lead.businessCategory,
                currentUsername: lead.instagramUsername
              },
              {
                inspectBudgetMs,
                graphCredentials: options.graphCredentials
              }
            ),
            new Promise<null>((resolve) => {
              raceTimer = setTimeout(() => resolve(null), perLeadTimeoutMs);
            })
          ]);

          const durationMs = Date.now() - leadStart;
          if (result) {
            output[leadIdx] = mergeEnrichmentIntoLead(lead, result, durationMs);
          } else {
            output[leadIdx] = {
              ...lead,
              enrichmentDurationMs: durationMs,
              websiteFetchStatus: (lead as RawLead).websiteFetchStatus || 'TIMEOUT',
              emailExtractionStatus: (lead as RawLead).emailExtractionStatus || 'TIMEOUT',
              enrichmentError: `Enrichment timed out after ${durationMs}ms before completion`
            };
          }
        } catch (err: any) {
          const durationMs = Date.now() - leadStart;
          console.warn(`[Enrichment] Warning for "${lead.fullName}":`, err?.message || err);
          output[leadIdx] = {
            ...lead,
            enrichmentDurationMs: durationMs,
            websiteFetchStatus: (lead as RawLead).websiteFetchStatus || 'ERROR',
            emailExtractionStatus: (lead as RawLead).emailExtractionStatus || 'ERROR',
            enrichmentError: err?.message || 'Enrichment request failed'
          };
        } finally {
          if (raceTimer) clearTimeout(raceTimer);
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

    return output;
  }
}
