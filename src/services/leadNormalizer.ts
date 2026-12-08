import { FieldVerificationStatus, LeadRecord, LeadStatus } from '../types';

function pickFieldStatus(...candidates: unknown[]): FieldVerificationStatus | undefined {
  for (const c of candidates) {
    if (c === 'VERIFIED' || c === 'FOUND_NOT_VERIFIED' || c === 'NOT_FOUND') {
      return c;
    }
  }
  return undefined;
}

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

const EXCLUDED_NON_COMPANY_DOMAINS = [
  'wikidata.org',
  'wikipedia.org',
  'wikimedia.org',
  'linkedin.com',
  'instagram.com',
  'instagr.am',
  'facebook.com',
  'fb.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'pinterest.com',
  'reddit.com',
  'crunchbase.com',
  'bloomberg.com',
  'forbes.com',
  'reuters.com',
  'wsj.com',
  'nytimes.com',
  'ft.com',
  'techcrunch.com',
  'businessinsider.com',
  'imdb.com',
  'britannica.com',
  'zoominfo.com',
  'apollo.io',
  'rocketreach.co',
  'lusha.com',
  'pitchbook.com',
  'dnb.com',
  'owler.com',
  'glassdoor.com',
  'indeed.com',
  'yelp.com',
  'bbb.org',
  'yellowpages.com',
  'trustpilot.com',
  'g2.com',
  'capterra.com',
  'viaf.org',
  'orcid.org',
  'scholar.google.com',
  'researchgate.net',
  'archive.org',
  'web.archive.org',
  'fandom.com',
  'apps.apple.com',
  'play.google.com',
  'books.google.com',
  'maps.google.com',
  'bit.ly',
  'tinyurl.com',
  't.co',
  'linktr.ee',
  'forms.gle',
  'docs.google.com',
  'typeform.com',
  'jotform.com',
  'calendly.com',
  'wa.me',
  'whatsapp.com',
  't.me',
  'duckduckgo.com',
  'google.com',
  'bing.com'
];

export function isExcludedNonCompanyHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (!host || !host.includes('.')) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
    host === '[::1]' ||
    host === '::1' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc00:') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.onion') ||
    host.endsWith('.i2p') ||
    host.endsWith('.bit') ||
    host.endsWith('.crypto')
  ) {
    return true;
  }
  return EXCLUDED_NON_COMPANY_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

/**
 * Validates that a URL is an official business website (not a social profile,
 * wiki entry, directory listing, news aggregator, or internal/SSRF target).
 */
export function isOfficialBusinessWebsiteUrl(url: unknown): url is string {
  if (!isValidHttpUrl(url)) return false;
  try {
    const parsed = new URL(url.trim());
    return !isExcludedNonCompanyHost(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Normalizes a business website string (including bare hostnames such as "dietdivine.co.in")
 * into a safe https:// or http:// official website URL, returning undefined for unsafe schemes
 * or excluded social/directory/SSRF hosts.
 */
export function normalizeOfficialWebsiteUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed || /\s/.test(trimmed)) return undefined;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return undefined;
  }
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!isOfficialBusinessWebsiteUrl(candidate)) return undefined;
  return candidate;
}

/**
 * Returns true when a URL points to a genuine subpage likely to host contact
 * or leadership info rather than just a bare domain root homepage or app/blog directory.
 */
export function isGenuineContactPageUrl(url: unknown): url is string {
  if (!isOfficialBusinessWebsiteUrl(url)) return false;
  try {
    const parsed = new URL(url.trim());
    const path = parsed.pathname.toLowerCase().replace(/\/+$/, '');
    if (!path || path === '') return false;
    if (
      /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:apps|categories|integrations|templates|blog|news|articles|docs|marketplace|directory|tag|tags)\b/i.test(
        path
      )
    ) {
      return false;
    }
    return /(contact|impressum|reach|support|office|offices|legal|privacy|about|team|leadership|press|media|connect)/i.test(
      path
    );
  } catch {
    return false;
  }
}

/**
 * Canonical rule for contactVerificationStatus = 'Available'.
 * Never marks 'Available' solely because a homepage website, Instagram handle,
 * or country exists while direct contact channels and contact page are NULL.
 */
export function hasVerifiedContactEvidence(fields: {
  businessEmail?: unknown;
  businessPhone?: unknown;
  contactPerson?: unknown;
  contactPageUrl?: unknown;
}): boolean {
  const hasEmail =
    typeof fields.businessEmail === 'string' && fields.businessEmail.trim().includes('@');
  const hasPhone =
    typeof fields.businessPhone === 'string' &&
    fields.businessPhone.replace(/\D/g, '').length >= 7;
  const hasPersonAndPage =
    typeof fields.contactPerson === 'string' &&
    fields.contactPerson.trim().length >= 3 &&
    isValidHttpUrl(fields.contactPageUrl);
  const hasGenuineContactPage = isGenuineContactPageUrl(fields.contactPageUrl);

  return Boolean(hasEmail || hasPhone || hasPersonAndPage || hasGenuineContactPage);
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

export function extractInstagramHandleFromUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;

  if (/^instagram:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const userParam = parsed.searchParams.get('username');
      const cleanParam = sanitizeInstagramUsername(userParam);
      if (cleanParam) return cleanParam;
      const seg = parsed.pathname.split('/').filter(Boolean)[0];
      return sanitizeInstagramUsername(seg);
    } catch {
      const match = trimmed.match(/[?&]username=([a-zA-Z0-9._]{2,30})/i);
      return match ? sanitizeInstagramUsername(match[1]) : undefined;
    }
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!isValidHttpUrl(candidate)) return undefined;
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (
      host === 'instagram.com' ||
      host.endsWith('.instagram.com') ||
      host === 'instagr.am'
    ) {
      const seg = parsed.pathname.split('/').filter(Boolean)[0];
      return sanitizeInstagramUsername(seg);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function normalizeInstagramProfileUrl(rawUrl: unknown, usernameHint?: string): string | undefined {
  const fromUrl = extractInstagramHandleFromUrl(rawUrl);
  if (fromUrl) {
    return `https://www.instagram.com/${fromUrl}/`;
  }
  const cleanHint = sanitizeInstagramUsername(usernameHint);
  return cleanHint ? `https://www.instagram.com/${cleanHint}/` : undefined;
}

export function hasInstagramIdentity(lead: Record<string, any> | null | undefined): boolean {
  if (!lead || typeof lead !== 'object') return false;
  const username = sanitizeInstagramUsername(lead.instagramUsername ?? lead.instagram_username);
  if (username) return true;
  const handleFromUrl = extractInstagramHandleFromUrl(
    lead.instagramProfileUrl ?? lead.instagram_profile_url
  );
  return Boolean(handleFromUrl);
}

export function isVerifiedInstagramStatus(status: unknown): boolean {
  return status === 'Verified' || status === 'Source Confirmed';
}

/**
 * Returns a canonical https://www.instagram.com/<handle>/ URL ONLY when the profile
 * is verified/source-confirmed and not a 404 on Instagram.com. Never fabricates URLs.
 */
export function getSafeVerifiedInstagramUrl(record: {
  instagramProfileUrl?: unknown;
  instagramUsername?: unknown;
  instagramVerificationStatus?: unknown;
  instagramPlatformStatus?: unknown;
}): string | undefined {
  if (!isVerifiedInstagramStatus(record?.instagramVerificationStatus)) {
    return undefined;
  }
  if (record?.instagramPlatformStatus === 'Not Found (404)') {
    return undefined;
  }
  const cleanUsername = sanitizeInstagramUsername(record?.instagramUsername);
  const safeUrl = normalizeInstagramProfileUrl(record?.instagramProfileUrl, cleanUsername);
  if (!safeUrl || !safeUrl.startsWith('https://www.instagram.com/')) {
    return undefined;
  }
  return safeUrl;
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
  const rawInstagramProfileUrl = pickNonEmpty(
    overrides.instagramProfileUrl,
    source.instagramProfileUrl,
    source.instagram_profile_url
  );
  const instagramUsername =
    sanitizeInstagramUsername(rawInstagramUsername) ||
    extractInstagramHandleFromUrl(rawInstagramProfileUrl);
  const instagramProfileUrl = normalizeInstagramProfileUrl(rawInstagramProfileUrl, instagramUsername);
  const effectiveProfileUrl =
    profileUrl || (instagramProfileUrl && isValidHttpUrl(instagramProfileUrl) ? instagramProfileUrl : '');
  const effectiveFullName =
    fullName || (!fullName && instagramUsername ? `@${instagramUsername}` : '');
  const effectiveCompanyName =
    companyName || (!companyName && instagramUsername ? `@${instagramUsername}` : '');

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
  const businessState = pickNonEmpty(
    overrides.businessState,
    source.businessState,
    source.business_state,
    source.state,
    source.discoveredState
  );
  const businessEmail = pickNonEmpty(
    overrides.businessEmail,
    source.businessEmail,
    source.business_email,
    source.discoveredEmail,
    source.email
  );
  const emailSourceUrl = pickNonEmpty(
    overrides.emailSourceUrl,
    source.emailSourceUrl,
    source.email_source_url,
    source.discoveredEmailSourceUrl
  );
  const contactPerson = pickNonEmpty(
    overrides.contactPerson,
    source.contactPerson,
    source.contact_person
  );
  const rawContactPageUrl = pickNonEmpty(
    overrides.contactPageUrl,
    source.contactPageUrl,
    source.contact_page_url,
    isGenuineContactPageUrl(source.sourcePageUrl) ? source.sourcePageUrl : undefined
  );
  const contactPageUrl =
    rawContactPageUrl && isGenuineContactPageUrl(rawContactPageUrl)
      ? rawContactPageUrl
      : undefined;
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
  const hasAnyContact = hasVerifiedContactEvidence({
    businessEmail,
    businessPhone,
    contactPerson,
    contactPageUrl
  });
  const contactVerificationStatus = (hasAnyContact
    ? 'Available'
    : rawContactStatus === 'Available'
    ? enrichedAt
      ? 'Not found'
      : 'Not listed'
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
    fullName: effectiveFullName,
    headline,
    currentJobTitle,
    companyName: effectiveCompanyName,
    location,
    profileUrl: effectiveProfileUrl,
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
    businessState,
    businessCountry,
    latitude: pickNumber(overrides.latitude, source.latitude),
    longitude: pickNumber(overrides.longitude, source.longitude),
    businessEmail,
    emailSourceUrl,
    linkedInProfileUrl,
    contactPerson,
    contactPageUrl,
    contactSource,
    contactVerificationStatus,
    phoneVerificationStatus: pickFieldStatus(
      overrides.phoneVerificationStatus,
      source.phoneVerificationStatus,
      source.phone_verification_status
    ),
    emailVerificationStatus: pickFieldStatus(
      overrides.emailVerificationStatus,
      source.emailVerificationStatus,
      source.email_verification_status
    ),
    websiteVerificationStatus: pickFieldStatus(
      overrides.websiteVerificationStatus,
      source.websiteVerificationStatus,
      source.website_verification_status
    ),
    linkedInVerificationStatus: pickFieldStatus(
      overrides.linkedInVerificationStatus,
      source.linkedInVerificationStatus,
      source.linkedinVerificationStatus,
      source.linkedin_verification_status
    ),
    lastVerifiedAt: pickNonEmpty(
      overrides.lastVerifiedAt,
      source.lastVerifiedAt,
      source.last_verified_at,
      source.instagramPlatformCheckedAt,
      source.instagram_platform_checked_at,
      source.instagramLastCheckedAt,
      source.instagram_last_checked_at,
      enrichedAt
    ),
    enrichmentSource,
    enrichedAt,
    otherSocialUrls,
    generationBatchId: pickNonEmpty(
      overrides.generationBatchId,
      source.generationBatchId,
      source.generation_batch_id
    ),
    createdAt: pickNonEmpty(
      overrides.createdAt,
      source.createdAt,
      source.created_at,
      source.dateAdded,
      source.date_added
    ),
    customizedAt: pickNonEmpty(
      overrides.customizedAt,
      source.customizedAt,
      source.customized_at
    ),
    exportEligible: pickBoolean(
      overrides.exportEligible,
      source.exportEligible,
      source.export_eligible
    ),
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
    instagramProfileStatus: pickNonEmpty(
      overrides.instagramProfileStatus,
      source.instagramProfileStatus,
      source.instagram_profile_status
    ) as any,
    instagramSourceUrl: pickNonEmpty(
      overrides.instagramSourceUrl,
      source.instagramSourceUrl,
      source.instagram_source_url,
      isValidHttpUrl(source.instagramDiscoverySource) ? source.instagramDiscoverySource : undefined
    ),
    instagramOwnershipScore: pickNumber(
      overrides.instagramOwnershipScore,
      source.instagramOwnershipScore,
      source.instagram_ownership_score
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
    ),
    followUpStatus: (pickNonEmpty(
      overrides.followUpStatus,
      source.followUpStatus,
      source.follow_up_status
    ) as any) || (status === 'Follow-up Required' ? 'Pending' : 'None'),
    followUpDate: pickNonEmpty(
      overrides.followUpDate,
      source.followUpDate,
      source.follow_up_date
    )
  };

  return normalized;
}
