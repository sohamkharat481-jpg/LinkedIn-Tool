import { LeadRecord } from '../types';
import { apiUrl, authenticatedFetch } from './apiClient';
import {
  getSafeVerifiedInstagramUrl,
  hasVerifiedContactEvidence,
  isGenuineContactPageUrl,
  normalizeInstagramProfileUrl,
  normalizeOfficialWebsiteUrl
} from './leadNormalizer';

export interface InstagramEnrichmentNotice {
  type: 'success' | 'warning' | 'error';
  message: string;
  actionUrl?: string;
  actionLabel?: string;
}

export interface OpenTabResult {
  opened: boolean;
  blocked: boolean;
  url: string;
}

export type WindowOpenerFn = (url: string, target?: string, features?: string) => any;

/**
 * Safely opens a verified https://www.instagram.com/<handle>/ URL in a new tab.
 * Severs window.opener to prevent reverse tabnabbing and detects popup blocking cleanly.
 */
export function openSafeInstagramUrl(
  rawUrl: unknown,
  windowOpener?: WindowOpenerFn
): OpenTabResult {
  const safeUrl = normalizeInstagramProfileUrl(rawUrl);
  if (!safeUrl || !safeUrl.startsWith('https://www.instagram.com/')) {
    return { opened: false, blocked: false, url: '' };
  }

  const opener =
    windowOpener ||
    (typeof window !== 'undefined' && typeof window.open === 'function'
      ? window.open.bind(window)
      : undefined);

  if (!opener) {
    return { opened: false, blocked: true, url: safeUrl };
  }

  try {
    const popup = opener(safeUrl, '_blank');
    if (popup && typeof popup === 'object') {
      try {
        popup.opener = null;
      } catch {
        // Cross-origin opener assignment may throw in strict sandboxes
      }
      if (!popup.closed) {
        return { opened: true, blocked: false, url: safeUrl };
      }
    }
    return { opened: false, blocked: true, url: safeUrl };
  } catch {
    return { opened: false, blocked: true, url: safeUrl };
  }
}

/**
 * Merges an Instagram & contact discovery response into an existing LeadRecord
 * while strictly preserving existing verified fields and enrichment data.
 */
export function buildMergedEnrichmentUpdate(lead: LeadRecord, result: any) {
  const isLookupFailed = result?.instagramVerificationStatus === 'Lookup Failed';
  const keepExistingInstagram =
    Boolean(lead.instagramUsername) && (isLookupFailed || !result?.instagramUsername);

  const businessEmail = lead.businessEmail || result?.discoveredEmail || result?.businessEmail;
  const businessPhone = lead.businessPhone || result?.discoveredPhone || result?.businessPhone;
  const businessWebsite =
    normalizeOfficialWebsiteUrl(lead.businessWebsite) ||
    normalizeOfficialWebsiteUrl(result?.businessWebsite);
  const contactPerson = lead.contactPerson || result?.contactPerson;
  const contactPageUrl =
    (isGenuineContactPageUrl(lead.contactPageUrl) ? lead.contactPageUrl : undefined) ||
    (isGenuineContactPageUrl(result?.contactPageUrl) ? result?.contactPageUrl : undefined) ||
    (isGenuineContactPageUrl(result?.sourcePageUrl) ? result?.sourcePageUrl : undefined);
  const businessAddress = lead.businessAddress || result?.discoveredAddress || result?.businessAddress;
  const businessCity = lead.businessCity || result?.discoveredCity || result?.businessCity;
  const businessCountry = lead.businessCountry || result?.discoveredCountry || result?.businessCountry;
  const linkedInProfileUrl =
    lead.linkedInProfileUrl || result?.discoveredLinkedInUrl || result?.linkedInProfileUrl;
  const otherSocialUrls = Array.from(
    new Set([...(lead.otherSocialUrls || []), ...(result?.otherSocialUrls || [])].filter(Boolean))
  );

  const hasAnyContact = hasVerifiedContactEvidence({
    businessEmail,
    businessPhone,
    contactPerson,
    contactPageUrl
  });

  const resolvedContactStatus = hasAnyContact
    ? 'Available'
    : result?.contactVerificationStatus && result.contactVerificationStatus !== 'Available'
    ? result.contactVerificationStatus
    : lead.contactVerificationStatus && lead.contactVerificationStatus !== 'Available'
    ? lead.contactVerificationStatus
    : businessWebsite
    ? 'Not found'
    : 'Not listed';

  const resolvedInstagramUsername = keepExistingInstagram
    ? lead.instagramUsername
    : result?.instagramUsername;
  const resolvedInstagramProfileUrl = keepExistingInstagram
    ? lead.instagramProfileUrl
    : result?.instagramProfileUrl ||
      (result?.instagramUsername
        ? normalizeInstagramProfileUrl(undefined, result.instagramUsername)
        : undefined);

  return {
    instagramUsername: resolvedInstagramUsername,
    instagramProfileUrl: resolvedInstagramProfileUrl,
    instagramVerificationStatus:
      keepExistingInstagram && !isLookupFailed
        ? lead.instagramVerificationStatus
        : result?.instagramVerificationStatus,
    instagramSourceStatus:
      keepExistingInstagram && !isLookupFailed
        ? lead.instagramSourceStatus
        : result?.instagramSourceStatus || lead.instagramSourceStatus,
    instagramPlatformStatus:
      keepExistingInstagram && !isLookupFailed
        ? lead.instagramPlatformStatus
        : result?.instagramPlatformStatus || lead.instagramPlatformStatus,
    instagramPlatformCheckedAt: result?.instagramPlatformCheckedAt || lead.instagramPlatformCheckedAt,
    instagramVerificationEvidence:
      result?.instagramVerificationEvidence || lead.instagramVerificationEvidence,
    instagramDiscoverySource:
      keepExistingInstagram && !isLookupFailed
        ? lead.instagramDiscoverySource
        : result?.instagramDiscoverySource || lead.instagramDiscoverySource,
    instagramLastCheckedAt: result?.instagramLastCheckedAt || lead.instagramLastCheckedAt,
    instagramProfileStatus:
      keepExistingInstagram && !isLookupFailed
        ? lead.instagramProfileStatus
        : result?.instagramProfileStatus || lead.instagramProfileStatus,
    instagramFollowerStatus:
      keepExistingInstagram && !isLookupFailed
        ? lead.instagramFollowerStatus
        : result?.instagramFollowerStatus || lead.instagramFollowerStatus,
    instagramFollowers:
      result?.instagramFollowers !== undefined
        ? result.instagramFollowers
        : lead.instagramFollowers,
    instagramFollowersSource:
      result?.instagramFollowers !== undefined
        ? result.instagramFollowersSource
        : lead.instagramFollowersSource,
    instagramFollowersRetrievedAt:
      result?.instagramFollowersRetrievedAt || lead.instagramFollowersRetrievedAt,
    instagramFollowerErrorReason:
      result?.instagramFollowers !== undefined
        ? undefined
        : result?.instagramFollowerErrorReason || lead.instagramFollowerErrorReason,
    businessEmail,
    emailSourceUrl: result?.discoveredEmail
      ? result.discoveredEmailSourceUrl || lead.emailSourceUrl
      : lead.emailSourceUrl,
    businessPhone,
    businessWebsite,
    contactPerson,
    contactPageUrl,
    businessAddress,
    businessCity,
    businessCountry,
    linkedInProfileUrl,
    otherSocialUrls: otherSocialUrls.length > 0 ? otherSocialUrls : undefined,
    contactSource: contactPageUrl || lead.contactSource || result?.enrichmentSource,
    contactVerificationStatus: resolvedContactStatus,
    enrichmentSource: result?.enrichmentSource || lead.enrichmentSource,
    enrichedAt: result?.enrichedAt || lead.enrichedAt
  };
}

export interface DiscoverLeadInstagramOptions {
  lead: LeadRecord;
  fetchImpl?: typeof fetch;
  resolveApiUrl?: (endpoint: string) => string;
  persistEnrichment?: (leadId: string, data: any) => Promise<void>;
  windowOpener?: WindowOpenerFn;
}

/**
 * Executes the "Find Profile" action for a lead:
 * 1. Calls POST /api/discover-instagram with normalized business name and website.
 * 2. Preserves and persists existing enrichment data.
 * 3. Opens a verified Instagram profile safely in a new tab (handling popup blocking).
 * 4. Reports "Profile not found" or "Needs verification" when unverified or missing.
 */
export async function discoverLeadInstagramProfile({
  lead,
  fetchImpl,
  resolveApiUrl = apiUrl,
  persistEnrichment,
  windowOpener
}: DiscoverLeadInstagramOptions): Promise<{
  mergedUpdate: ReturnType<typeof buildMergedEnrichmentUpdate>;
  result: any;
  notice: InstagramEnrichmentNotice;
  tabResult?: OpenTabResult;
}> {
  const displayName = lead.companyName?.trim() || lead.fullName?.trim() || 'this business';
  const normalizedWebsite = normalizeOfficialWebsiteUrl(lead.businessWebsite) || lead.businessWebsite;

  const requestLead = {
    ...lead,
    fullName: lead.fullName?.trim() || lead.companyName?.trim() || displayName,
    companyName: lead.companyName?.trim() || lead.fullName?.trim() || undefined,
    businessWebsite: normalizedWebsite
  };

  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(lead.workspaceId ? { 'x-workspace-id': lead.workspaceId } : {}),
    ...(lead.clientId ? { 'x-client-id': lead.clientId } : {})
  };
  const requestBody = JSON.stringify({
    lead: requestLead,
    ...(lead.workspaceId ? { workspaceId: lead.workspaceId } : {}),
    ...(lead.clientId ? { clientId: lead.clientId } : {})
  });

  const response = fetchImpl
    ? await fetchImpl(resolveApiUrl('/api/discover-instagram'), {
        method: 'POST',
        headers: requestHeaders,
        body: requestBody
      })
    : await authenticatedFetch('/api/discover-instagram', {
        method: 'POST',
        headers: requestHeaders,
        body: requestBody
      });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.success || !data?.result) {
    throw new Error(data?.error || `Enrichment lookup returned status ${response.status}`);
  }

  const mergedUpdate = buildMergedEnrichmentUpdate(lead, data.result);
  if (persistEnrichment) {
    await persistEnrichment(lead.id, mergedUpdate);
  }

  const verifiedUrl = getSafeVerifiedInstagramUrl({
    instagramProfileUrl: data.result.instagramProfileUrl ?? mergedUpdate.instagramProfileUrl,
    instagramUsername: data.result.instagramUsername ?? mergedUpdate.instagramUsername,
    instagramVerificationStatus: data.result.instagramVerificationStatus,
    instagramPlatformStatus: data.result.instagramPlatformStatus
  });

  if (verifiedUrl) {
    const tabResult = openSafeInstagramUrl(verifiedUrl, windowOpener);
    const handle = data.result.instagramUsername || mergedUpdate.instagramUsername;
    if (tabResult.opened) {
      return {
        mergedUpdate,
        result: data.result,
        tabResult,
        notice: {
          type: 'success',
          message: `Opened verified Instagram profile${handle ? ` (@${handle})` : ''} for ${displayName}.`,
          actionUrl: verifiedUrl,
          actionLabel: handle ? `Open @${handle}` : 'Open Profile'
        }
      };
    }

    return {
      mergedUpdate,
      result: data.result,
      tabResult,
      notice: {
        type: 'success',
        message: `Verified Instagram profile${handle ? ` (@${handle})` : ''} found for ${displayName}. Browser blocked automatic tab opening — click Open Profile.`,
        actionUrl: verifiedUrl,
        actionLabel: 'Open Profile'
      }
    };
  }

  const status = data.result.instagramVerificationStatus;
  if (status === 'Needs Review' || status === 'Unverified' || status === 'Lookup Failed') {
    const candidate = data.result.instagramUsername;
    return {
      mergedUpdate,
      result: data.result,
      notice: {
        type: 'warning',
        message: candidate
          ? `Needs verification: candidate @${candidate} for ${displayName} is not yet confirmed.`
          : `Needs verification: could not verify an Instagram profile for ${displayName}.`
      }
    };
  }

  return {
    mergedUpdate,
    result: data.result,
    notice: {
      type: 'warning',
      message: `Profile not found: no verified Instagram profile was found for ${displayName}.`
    }
  };
}
