import { LeadRecord, LeadStatus } from '../types';

function pickNonEmpty(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function pickNumber(...candidates: unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && !Number.isNaN(candidate)) {
      return candidate;
    }
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      const parsed = Number(candidate);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return undefined;
}

function pickBoolean(...candidates: unknown[]): boolean | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'boolean') return candidate;
  }
  return undefined;
}

export function isValidHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isGenuineLinkedInProfileUrl(url: unknown): url is string {
  if (!isValidHttpUrl(url)) return false;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();
    const isLinkedInHost = host === 'linkedin.com' || host.endsWith('.linkedin.com');
    const isProfilePath = /^\/(in|pub|company)\/[^/]+/i.test(parsed.pathname);
    return isLinkedInHost && isProfilePath;
  } catch {
    return false;
  }
}

const RESERVED_INSTAGRAM_SLUGS = new Set([
  'p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'developer', 'legal',
  'about', 'directory', 'channel', 'tv', 'tags', 'login', 'share', 'help',
  'privacy', 'terms', 'api', 'graphql', 'create', 'direct', 'static', 'v1', 'v2'
]);

export function sanitizeInstagramUsername(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().replace(/^@/, '');
  if (!trimmed) return undefined;
  if (/^[a-zA-Z0-9._]{2,30}$/.test(trimmed) && !RESERVED_INSTAGRAM_SLUGS.has(trimmed.toLowerCase())) {
    return trimmed;
  }
  return undefined;
}

export function normalizeInstagramProfileUrl(rawUrl: unknown, usernameHint?: string): string | undefined {
  if (typeof rawUrl === 'string' && isValidHttpUrl(rawUrl)) {
    try {
      const parsed = new URL(rawUrl.trim());
      const host = parsed.hostname.toLowerCase();
      if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
        const seg = parsed.pathname.split('/').filter(Boolean)[0];
        const cleanSeg = sanitizeInstagramUsername(seg);
        if (cleanSeg) {
          return `https://www.instagram.com/${cleanSeg}/`;
        }
      }
    } catch {
      // fall through
    }
  }
  const cleanHint = sanitizeInstagramUsername(usernameHint);
  return cleanHint ? `https://www.instagram.com/${cleanHint}/` : undefined;
}

function pickUrlArray(...candidates: unknown[]): string[] | undefined {
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      const urls = candidate.filter((u): u is string => isValidHttpUrl(u)).map((u) => u.trim());
      if (urls.length > 0) return Array.from(new Set(urls));
    } else if (typeof candidate === 'string' && candidate.trim()) {
      const trimmed = candidate.trim();
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            const urls = parsed.filter((u): u is string => isValidHttpUrl(u)).map((u) => u.trim());
            if (urls.length > 0) return Array.from(new Set(urls));
          }
        } catch {
          // ignore invalid JSON
        }
      }
      const urls = trimmed
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter((u) => isValidHttpUrl(u));
      if (urls.length > 0) return Array.from(new Set(urls));
    }
  }
  return undefined;
}

/**
 * Normalizes a lead object from any source (WikidataLeadProvider camelCase,
 * Supabase `public.leads` + `client_leads` snake_case, or mixed API payloads)
 * into a canonical `LeadRecord` without fabricating missing data, placing
 * non-LinkedIn URLs into `linkedInProfileUrl`, or replacing valid source values
 * with empty strings.
 */
export function normalizeLeadRecord(
  raw: Record<string, any>,
  overrides: Partial<LeadRecord> = {}
): LeadRecord {
  const source = raw || {};

  const fullName =
    pickNonEmpty(overrides.fullName, source.fullName, source.full_name, source.name) || '';

  const rawLinkedInCandidates = [
    overrides.linkedInProfileUrl,
    source.linkedInProfileUrl,
    source.linkedin_profile_url,
    source.linkedinProfileUrl,
    source.linkedinUrl,
    source.linkedin_url,
    source.discoveredLinkedInUrl
  ];

  const rawProfileUrl = pickNonEmpty(overrides.profileUrl, source.profileUrl, source.profile_url);

  // LinkedIn Profile URL must ONLY hold genuine LinkedIn profile URLs
  let linkedInProfileUrl: string | undefined;
  for (const candidate of rawLinkedInCandidates) {
    if (isGenuineLinkedInProfileUrl(candidate)) {
      linkedInProfileUrl = candidate.trim();
      break;
    }
  }
  if (!linkedInProfileUrl && isGenuineLinkedInProfileUrl(rawProfileUrl)) {
    linkedInProfileUrl = rawProfileUrl.trim();
  }

  // Generic / source Profile URL stays in profileUrl (and recovers legacy polluted linkedin_profile_url if profileUrl was absent)
  const fallbackNonLinkedInUrl = rawLinkedInCandidates.find((c) => isValidHttpUrl(c));
  const profileUrl = rawProfileUrl || (typeof fallbackNonLinkedInUrl === 'string' ? fallbackNonLinkedInUrl.trim() : '') || '';

  const currentJobTitle =
    pickNonEmpty(
      overrides.currentJobTitle,
      source.currentJobTitle,
      source.current_job_title,
      source.jobTitle,
      source.job_title,
      source.title
    ) || '';

  const companyName =
    pickNonEmpty(
      overrides.companyName,
      source.companyName,
      source.company_name,
      source.company
    ) || '';

  const headline =
    pickNonEmpty(
      overrides.headline,
      source.headline,
      source.companyDescription,
      source.company_description,
      source.description
    ) || '';

  const businessCountry = pickNonEmpty(
    overrides.businessCountry,
    source.businessCountry,
    source.business_country,
    source.discoveredCountry,
    source.country
  );

  const location =
    pickNonEmpty(overrides.location, source.location, businessCountry) || '';

  const dateAdded =
    pickNonEmpty(
      overrides.dateAdded,
      source.dateAdded,
      source.date_added,
      source.created_at,
      source.createdAt
    ) || '';

  const status = (pickNonEmpty(overrides.status, source.status) ||
    'Not Contacted') as LeadStatus;

  const notes =
    pickNonEmpty(overrides.notes, source.notes) ??
    (typeof overrides.notes === 'string'
      ? overrides.notes
      : typeof source.notes === 'string'
      ? source.notes
      : '');

  const rawInstagramUsername = pickNonEmpty(
    overrides.instagramUsername,
    source.instagramUsername,
    source.instagram_username
  );
  const instagramUsername = sanitizeInstagramUsername(rawInstagramUsername);
  const rawInstagramProfileUrl = pickNonEmpty(
    overrides.instagramProfileUrl,
    source.instagramProfileUrl,
    source.instagram_profile_url
  );
  const instagramProfileUrl = normalizeInstagramProfileUrl(rawInstagramProfileUrl, instagramUsername);

  const businessWebsite = pickNonEmpty(
    overrides.businessWebsite,
    source.businessWebsite,
    source.business_website
  );
  const businessPhone = pickNonEmpty(
    overrides.businessPhone,
    source.businessPhone,
    source.business_phone,
    source.discoveredPhone
  );
  const businessAddress = pickNonEmpty(
    overrides.businessAddress,
    source.businessAddress,
    source.business_address,
    source.discoveredAddress
  );
  const businessCity = pickNonEmpty(
    overrides.businessCity,
    source.businessCity,
    source.business_city,
    source.discoveredCity
  );
  const businessEmail = pickNonEmpty(
    overrides.businessEmail,
    source.businessEmail,
    source.business_email,
    source.discoveredEmail,
    source.email
  );
  const contactPerson = pickNonEmpty(
    overrides.contactPerson,
    source.contactPerson,
    source.contact_person
  );
  const contactPageUrl = pickNonEmpty(
    overrides.contactPageUrl,
    source.contactPageUrl,
    source.contact_page_url,
    source.sourcePageUrl
  );
  const contactSource = pickNonEmpty(
    overrides.contactSource,
    source.contactSource,
    source.contact_source
  );
  const otherSocialUrls = pickUrlArray(
    overrides.otherSocialUrls,
    source.otherSocialUrls,
    source.other_social_urls
  );
  const enrichmentSource = pickNonEmpty(
    overrides.enrichmentSource,
    source.enrichmentSource,
    source.enrichment_source
  );
  const enrichedAt = pickNonEmpty(
    overrides.enrichedAt,
    source.enrichedAt,
    source.enriched_at
  );

  const rawContactStatus = pickNonEmpty(
    overrides.contactVerificationStatus,
    source.contactVerificationStatus,
    source.contact_verification_status
  );
  const hasAnyContact = Boolean(
    businessWebsite ||
      businessEmail ||
      businessPhone ||
      businessAddress ||
      contactPerson ||
      contactPageUrl ||
      linkedInProfileUrl ||
      instagramUsername
  );
  const contactVerificationStatus = (rawContactStatus === 'Available' || hasAnyContact
    ? 'Available'
    : rawContactStatus || undefined) as any;

  const normalized: LeadRecord = {
    id: pickNonEmpty(overrides.id, source.id) || '',
    organizationId:
      pickNonEmpty(overrides.organizationId, source.organizationId, source.organization_id) || '',
    workspaceId:
      pickNonEmpty(overrides.workspaceId, source.workspaceId, source.workspace_id) || '',
    clientId:
      pickNonEmpty(overrides.clientId, source.clientId, source.client_id) || '',
    searchId: pickNonEmpty(overrides.searchId, source.searchId, source.search_id),
    fullName,
    headline,
    currentJobTitle,
    companyName,
    location,
    profileUrl,
    connectionsOrFollowers:
      pickNonEmpty(
        overrides.connectionsOrFollowers,
        source.connectionsOrFollowers,
        source.connections_or_followers
      ) || 'N/A',
    lastActivityDate:
      pickNonEmpty(
        overrides.lastActivityDate,
        source.lastActivityDate,
        source.last_activity_date
      ) || 'N/A',
    dateAdded,
    status,
    notes,
    source: pickNonEmpty(overrides.source, source.source) || 'Wikidata',
    seniority: (pickNonEmpty(overrides.seniority, source.seniority) as any) || undefined,
    leadType: (pickNonEmpty(overrides.leadType, source.leadType, source.lead_type) as any) || undefined,
    businessCategory: pickNonEmpty(
      overrides.businessCategory,
      source.businessCategory,
      source.business_category,
      source.industryName,
      source.industry_name,
      typeof source.industry === 'string' ? source.industry : undefined
    ),
    businessWebsite,
    businessPhone,
    businessAddress,
    businessCity,
    businessCountry,
    latitude: pickNumber(overrides.latitude, source.latitude),
    longitude: pickNumber(overrides.longitude, source.longitude),
    businessEmail,
    linkedInProfileUrl,
    contactPerson,
    contactPageUrl,
    contactSource,
    contactVerificationStatus,
    enrichmentSource,
    enrichedAt,
    otherSocialUrls,
    instagramUsername,
    instagramProfileUrl,
    instagramVerificationStatus: pickNonEmpty(
      overrides.instagramVerificationStatus,
      source.instagramVerificationStatus,
      source.instagram_verification_status
    ) as any,
    instagramSourceStatus: pickNonEmpty(
      overrides.instagramSourceStatus,
      source.instagramSourceStatus,
      source.instagram_source_status
    ) as any,
    instagramPlatformStatus: pickNonEmpty(
      overrides.instagramPlatformStatus,
      source.instagramPlatformStatus,
      source.instagram_platform_status
    ) as any,
    instagramPlatformCheckedAt: pickNonEmpty(
      overrides.instagramPlatformCheckedAt,
      source.instagramPlatformCheckedAt,
      source.instagram_platform_checked_at
    ),
    instagramVerificationEvidence: pickNonEmpty(
      overrides.instagramVerificationEvidence,
      source.instagramVerificationEvidence,
      source.instagram_verification_evidence
    ),
    instagramDiscoverySource: pickNonEmpty(
      overrides.instagramDiscoverySource,
      source.instagramDiscoverySource,
      source.instagram_discovery_source
    ),
    instagramLastCheckedAt: pickNonEmpty(
      overrides.instagramLastCheckedAt,
      source.instagramLastCheckedAt,
      source.instagram_last_checked_at
    ),
    relevanceScore: pickNumber(
      overrides.relevanceScore,
      source.relevanceScore,
      source.relevance_score
    ),
    relevanceExplanation: pickNonEmpty(
      overrides.relevanceExplanation,
      source.relevanceExplanation,
      source.relevance_explanation
    ),
    relevanceBreakdown:
      overrides.relevanceBreakdown ?? source.relevanceBreakdown ?? source.relevance_breakdown,
    b2bClassification: pickNonEmpty(
      overrides.b2bClassification,
      source.b2bClassification,
      source.b2b_classification
    ) as any,
    isDeceased: pickBoolean(overrides.isDeceased, source.isDeceased, source.is_deceased),
    dateOfDeath: pickNonEmpty(
      overrides.dateOfDeath,
      source.dateOfDeath,
      source.date_of_death
    ),
    dateOfBirth: pickNonEmpty(
      overrides.dateOfBirth,
      source.dateOfBirth,
      source.date_of_birth
    ),
    entityPeriod: pickNonEmpty(
      overrides.entityPeriod,
      source.entityPeriod,
      source.entity_period
    ) as any,
    activeEvidence: pickNonEmpty(
      overrides.activeEvidence,
      source.activeEvidence,
      source.active_evidence
    )
  };

  return normalized;
}
