import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LeadRecord, RawLead } from '../types';
import {
  checkMandatoryContactInfo,
  getLeadFollowerCount,
  normalizeProfileUrl
} from '../services/deduplication';
import {
  hasVerifiedContactEvidence,
  isGenuineContactPageUrl,
  isGenuineLinkedInProfileUrl,
  isOfficialBusinessWebsiteUrl,
  isValidHttpUrl,
  normalizeInstagramProfileUrl,
  normalizeLeadRecord,
  normalizeOfficialWebsiteUrl,
  sanitizeInstagramUsername
} from '../services/leadNormalizer';
import { dbService } from '../services/storage';
import { logger } from '../services/loggerService';

export type PersistenceResultStatus = 'confirmed' | 'partial' | 'failed';

export interface SaveQualifiedLeadsOptions {
  clientId?: string;
  searchId?: string;
  organizationId?: string;
  minInstagramFollowers?: number;
  maxInstagramFollowers?: number;
  followerFilterActive?: boolean;
  strictQualification?: boolean;
  dbClient?: SupabaseClient | null;
}

export interface LeadPersistenceFailure {
  leadName: string;
  profileUrl?: string;
  error: string;
}

export interface RejectedLeadDetail {
  leadName: string;
  profileUrl?: string;
  reason: string;
}

export interface SaveQualifiedLeadsResult {
  success: boolean;
  savedCount: number;
  added: number;
  duplicatesSkipped: number;
  unqualifiedRejected: number;
  dbInsertFailures: number;
  leads: LeadRecord[];
  failures: LeadPersistenceFailure[];
  rejectedDetails: RejectedLeadDetail[];
  persistenceStatus: PersistenceResultStatus;
  persistenceMessage: string;
  error?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORE_REQUIRED_COLUMNS = new Set([
  'id',
  'workspace_id',
  'full_name',
  'current_job_title',
  'company_name',
  'profile_url'
]);
const CORE_CLIENT_LEAD_COLUMNS = new Set([
  'id',
  'workspace_id',
  'client_id',
  'lead_id'
]);

const BAD_NAMES = new Set(['anonymous lead', 'unknown', 'n/a', 'na', 'unavailable', 'null', 'undefined']);

export function isUuid(val?: string | null): val is string {
  return Boolean(val && UUID_REGEX.test(val.trim()));
}

export function canonicalProfileUrlKey(url?: string): string {
  if (!url || typeof url !== 'string') return '';
  return normalizeProfileUrl(url).trim().replace(/^http:\/\//i, 'https://').replace(/\/+$/, '').toLowerCase();
}

export function normalizeWebsiteDomainKey(url?: string): string {
  const normalized = normalizeOfficialWebsiteUrl(url);
  if (!normalized) return '';
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    return path && path !== '/' ? `${host}${path.toLowerCase()}` : host;
  } catch {
    return normalized.toLowerCase();
  }
}

function parseOptionalBound(val: unknown): number | undefined {
  if (val === undefined || val === null || typeof val === 'boolean') return undefined;
  if (typeof val === 'string' && val.trim() === '') return undefined;
  const num = Number(val);
  return Number.isFinite(num) ? num : undefined;
}

function isValidInstagramProfileUrlValue(url?: unknown): boolean {
  if (typeof url !== 'string' || !url.trim()) return false;
  const trimmed = url.trim();
  if (!isValidHttpUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'instagram.com') return false;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return false;
    const handle = segments[0].toLowerCase();
    if (['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'developer'].includes(handle)) {
      return false;
    }
    return /^[a-z0-9._]{1,30}$/i.test(handle);
  } catch {
    return false;
  }
}

export function validateLeadForPersistence(
  lead: any,
  options: {
    strictQualification: boolean;
    followerFilterActive: boolean;
    minFollowers?: number;
    maxFollowers?: number;
  }
): { valid: boolean; reason?: string; resolvedProfileUrl?: string } {
  if (!lead || typeof lead !== 'object') {
    return { valid: false, reason: 'invalidRecord' };
  }

  const candidateName = String(lead.full_name || lead.fullName || lead.company_name || lead.companyName || lead.name || '').trim();
  if (candidateName.length < 2 || BAD_NAMES.has(candidateName.toLowerCase()) || /^q\d+$/i.test(candidateName)) {
    return { valid: false, reason: 'missingBusinessName' };
  }

  const candidateUrlRaw =
    lead.profile_url ||
    lead.profileUrl ||
    lead.linkedin_profile_url ||
    lead.linkedInProfileUrl ||
    lead.linkedinProfileUrl ||
    lead.linkedin_url ||
    lead.linkedinUrl ||
    normalizeOfficialWebsiteUrl(lead.business_website || lead.businessWebsite || lead.website);

  if (!isValidHttpUrl(candidateUrlRaw)) {
    return { valid: false, reason: 'missingProfileOrWebsiteUrl' };
  }
  const resolvedProfileUrl = String(candidateUrlRaw).trim();

  if (!options.strictQualification) {
    return { valid: true, resolvedProfileUrl };
  }

  const contactCheck = checkMandatoryContactInfo(lead as RawLead);
  if (!contactCheck.valid) {
    if (contactCheck.missingEmail) return { valid: false, reason: 'missingEmail' };
    if (contactCheck.invalidEmail) return { valid: false, reason: 'invalidEmail' };
    if (contactCheck.missingPhone) return { valid: false, reason: 'missingPhone' };
    if (contactCheck.invalidPhone) return { valid: false, reason: 'invalidPhone' };
    if (contactCheck.missingWebsite) return { valid: false, reason: 'missingWebsite' };
    return { valid: false, reason: 'invalidWebsite' };
  }

  if (options.followerFilterActive) {
    const igUrl = lead.instagram_profile_url || lead.instagramProfileUrl;
    const igStatus = lead.instagram_profile_status || lead.instagramProfileStatus;
    if (!isValidInstagramProfileUrlValue(igUrl) || igStatus === 'NOT_FOUND') {
      return { valid: false, reason: 'invalidInstagramProfileUrl' };
    }

    const followerStatus = lead.instagram_follower_status || lead.instagramFollowerStatus;
    if (followerStatus === 'FOLLOWER_COUNT_UNAVAILABLE') {
      return { valid: false, reason: 'instagramFollowersUnavailable' };
    }

    const followerSource = String(lead.instagram_followers_source || lead.instagramFollowersSource || '').toLowerCase();
    if (followerSource && /\b(mock|fake|fabricated|estimated|default|fallback)\b/.test(followerSource)) {
      return { valid: false, reason: 'unverifiedFollowerSource' };
    }

    const followerCount = getLeadFollowerCount(lead as RawLead);
    if (followerCount === undefined || !Number.isFinite(followerCount)) {
      return { valid: false, reason: 'instagramFollowersUnavailable' };
    }

    const minVal = options.minFollowers ?? 0;
    const maxVal = options.maxFollowers ?? Infinity;
    if (followerCount < minVal) {
      return { valid: false, reason: 'instagramFollowersBelowMin' };
    }
    if (followerCount > maxVal) {
      return { valid: false, reason: 'instagramFollowersAboveMax' };
    }
  }

  return { valid: true, resolvedProfileUrl };
}

function firstNonEmpty(...vals: any[]): any {
  for (const v of vals) {
    if (v !== undefined && v !== null) {
      if (typeof v !== 'string' || v.trim() !== '') {
        return typeof v === 'string' ? v.trim() : v;
      }
    }
  }
  return null;
}

export function extractMissingColumnFromError(errorMessage?: string): string | null {
  if (!errorMessage) return null;
  const postgrestMatch = errorMessage.match(/Could not find the ['"]([a-zA-Z0-9_]+)['"] column/i);
  if (postgrestMatch?.[1]) return postgrestMatch[1];

  const pgRelationMatch = errorMessage.match(/column\s+["']?([a-zA-Z0-9_]+)["']?\s+of relation/i);
  if (pgRelationMatch?.[1]) return pgRelationMatch[1];

  const pgDotMatch = errorMessage.match(/column\s+[a-zA-Z0-9_]+\.([a-zA-Z0-9_]+)\s+does not exist/i);
  if (pgDotMatch?.[1]) return pgDotMatch[1];

  return null;
}

export function buildLeadDbRowPayload(
  l: any,
  workspaceId: string,
  options: {
    clientId?: string;
    searchId?: string;
    organizationId?: string;
    existingRow?: any;
    resolvedId: string;
    strippedColumns?: Set<string>;
  }
): Record<string, any> {
  const existingRow = options.existingRow || {};
  const rawLinkedin =
    l.linkedin_profile_url ||
    l.linkedInProfileUrl ||
    l.linkedinProfileUrl ||
    l.linkedin_url ||
    l.linkedinUrl ||
    l.discoveredLinkedInUrl;

  const candidateRawProfile =
    (isValidHttpUrl(l.profile_url) ? String(l.profile_url).trim() : null) ||
    (isValidHttpUrl(l.profileUrl) ? String(l.profileUrl).trim() : null) ||
    (isGenuineLinkedInProfileUrl(rawLinkedin) ? String(rawLinkedin).trim() : null) ||
    (isValidHttpUrl(rawLinkedin) ? String(rawLinkedin).trim() : null) ||
    normalizeOfficialWebsiteUrl(l.business_website || l.businessWebsite || l.website) ||
    '';

  const explicitLinkedinUrl = isGenuineLinkedInProfileUrl(rawLinkedin)
    ? String(rawLinkedin).trim()
    : isGenuineLinkedInProfileUrl(l.profile_url || l.profileUrl)
    ? String(l.profile_url || l.profileUrl).trim()
    : isGenuineLinkedInProfileUrl(existingRow.linkedin_profile_url)
    ? String(existingRow.linkedin_profile_url).trim()
    : null;

  const profileUrl = existingRow.profile_url || candidateRawProfile;

  const rawCandidateWebsite = firstNonEmpty(l.business_website, l.businessWebsite, l.website, existingRow.business_website);
  const resolvedWebsite = normalizeOfficialWebsiteUrl(rawCandidateWebsite) || null;
  const resolvedEmail = firstNonEmpty(l.business_email, l.businessEmail, l.discoveredEmail, l.email, existingRow.business_email);
  const resolvedPhone = firstNonEmpty(l.business_phone, l.businessPhone, l.discoveredPhone, l.phone, existingRow.business_phone);
  const resolvedAddress = firstNonEmpty(l.business_address, l.businessAddress, l.discoveredAddress, existingRow.business_address);
  const resolvedContactPerson = firstNonEmpty(l.contact_person, l.contactPerson, existingRow.contact_person);

  const rawCandidateContactPage = firstNonEmpty(
    l.contact_page_url,
    l.contactPageUrl,
    isGenuineContactPageUrl(l.sourcePageUrl) ? l.sourcePageUrl : null,
    existingRow.contact_page_url
  );
  const resolvedContactPage = isGenuineContactPageUrl(rawCandidateContactPage) ? String(rawCandidateContactPage).trim() : null;

  const resolvedInstagramUsername =
    sanitizeInstagramUsername(firstNonEmpty(l.instagram_username, l.instagramUsername, existingRow.instagram_username)) ?? null;
  const resolvedInstagramProfileUrl =
    normalizeInstagramProfileUrl(
      firstNonEmpty(l.instagram_profile_url, l.instagramProfileUrl, existingRow.instagram_profile_url),
      resolvedInstagramUsername || undefined
    ) ?? null;

  const resolvedFollowerCount = getLeadFollowerCount(l as RawLead) ?? getLeadFollowerCount(existingRow as RawLead) ?? null;

  const hasAnyContact = hasVerifiedContactEvidence({
    businessEmail: resolvedEmail,
    businessPhone: resolvedPhone,
    contactPerson: resolvedContactPerson,
    contactPageUrl: resolvedContactPage
  });

  const rawIncomingContactStatus = firstNonEmpty(
    l.contact_verification_status,
    l.contactVerificationStatus,
    existingRow.contact_verification_status
  );
  const resolvedContactStatus = hasAnyContact
    ? 'Available'
    : rawIncomingContactStatus && rawIncomingContactStatus !== 'Available'
    ? rawIncomingContactStatus
    : resolvedWebsite
    ? 'Not found'
    : 'Not listed';

  const resolvedEnrichedAt = firstNonEmpty(
    l.enriched_at,
    l.enrichedAt,
    existingRow.enriched_at,
    resolvedEmail || resolvedPhone || resolvedContactPerson || resolvedContactPage || resolvedInstagramUsername
      ? new Date().toISOString()
      : null
  );

  const fullName = String(
    l.full_name || l.fullName || l.name || l.company_name || l.companyName || existingRow.full_name || ''
  ).trim();
  const companyName = String(
    l.company_name || l.companyName || l.company || existingRow.company_name || fullName || 'Business'
  ).trim();
  const currentJobTitle = String(
    l.current_job_title ||
      l.currentJobTitle ||
      l.jobTitle ||
      l.job_title ||
      l.title ||
      l.business_category ||
      l.businessCategory ||
      existingRow.current_job_title ||
      'Business'
  ).trim();

  const payload: Record<string, any> = {
    id: options.resolvedId,
    workspace_id: workspaceId,
    full_name: fullName,
    headline: l.headline || l.company_description || l.companyDescription || l.description || existingRow.headline || '',
    seniority: firstNonEmpty(l.seniority, existingRow.seniority),
    current_job_title: currentJobTitle,
    company_name: companyName,
    location: l.location || l.business_country || l.businessCountry || l.country || existingRow.location || '',
    profile_url: profileUrl,
    connections_or_followers: firstNonEmpty(l.connections_or_followers, l.connectionsOrFollowers, existingRow.connections_or_followers),
    last_activity_date: firstNonEmpty(l.last_activity_date, l.lastActivityDate, existingRow.last_activity_date),
    source: l.source || existingRow.source || 'Wikidata',
    lead_type: firstNonEmpty(l.lead_type, l.leadType, existingRow.lead_type) || 'business',
    business_category: firstNonEmpty(
      l.business_category,
      l.businessCategory,
      l.industryName,
      l.industry_name,
      typeof l.industry === 'string' ? l.industry : null,
      existingRow.business_category
    ),
    business_website: resolvedWebsite,
    business_phone: resolvedPhone,
    business_address: resolvedAddress,
    business_city: firstNonEmpty(l.business_city, l.businessCity, l.discoveredCity, existingRow.business_city),
    business_state: firstNonEmpty(l.business_state, l.businessState, existingRow.business_state),
    business_country: firstNonEmpty(l.business_country, l.businessCountry, l.discoveredCountry, l.country, existingRow.business_country),
    latitude: l.latitude ?? existingRow.latitude ?? null,
    longitude: l.longitude ?? existingRow.longitude ?? null,
    business_email: resolvedEmail,
    email_source_url: firstNonEmpty(l.email_source_url, l.emailSourceUrl, existingRow.email_source_url),
    linkedin_profile_url: explicitLinkedinUrl,
    contact_person: resolvedContactPerson,
    contact_page_url: resolvedContactPage,
    contact_source: firstNonEmpty(l.contact_source, l.contactSource, resolvedContactPage, existingRow.contact_source, l.source) || 'Wikidata',
    contact_verification_status: resolvedContactStatus,
    phone_verification_status: firstNonEmpty(l.phone_verification_status, l.phoneVerificationStatus, existingRow.phone_verification_status),
    email_verification_status: firstNonEmpty(l.email_verification_status, l.emailVerificationStatus, existingRow.email_verification_status),
    website_verification_status: firstNonEmpty(l.website_verification_status, l.websiteVerificationStatus, existingRow.website_verification_status),
    linkedin_verification_status: firstNonEmpty(l.linkedin_verification_status, l.linkedinVerificationStatus, existingRow.linkedin_verification_status),
    last_verified_at: firstNonEmpty(l.last_verified_at, l.lastVerifiedAt, existingRow.last_verified_at),
    enrichment_source: firstNonEmpty(l.enrichment_source, l.enrichmentSource, existingRow.enrichment_source),
    enriched_at: resolvedEnrichedAt,
    other_social_urls:
      Array.isArray(l.other_social_urls || l.otherSocialUrls) && (l.other_social_urls || l.otherSocialUrls).length > 0
        ? l.other_social_urls || l.otherSocialUrls
        : existingRow.other_social_urls ?? null,
    instagram_username: resolvedInstagramUsername,
    instagram_profile_url: resolvedInstagramProfileUrl,
    instagram_verification_status: firstNonEmpty(
      l.instagram_verification_status,
      l.instagramVerificationStatus,
      existingRow.instagram_verification_status
    ),
    instagram_source_status: firstNonEmpty(l.instagram_source_status, l.instagramSourceStatus, existingRow.instagram_source_status),
    instagram_platform_status: firstNonEmpty(l.instagram_platform_status, l.instagramPlatformStatus, existingRow.instagram_platform_status),
    instagram_platform_checked_at: firstNonEmpty(
      l.instagram_platform_checked_at,
      l.instagramPlatformCheckedAt,
      existingRow.instagram_platform_checked_at
    ),
    instagram_verification_evidence: firstNonEmpty(
      l.instagram_verification_evidence,
      l.instagramVerificationEvidence,
      existingRow.instagram_verification_evidence
    ),
    instagram_discovery_source: firstNonEmpty(
      l.instagram_discovery_source,
      l.instagramDiscoverySource,
      existingRow.instagram_discovery_source
    ),
    instagram_last_checked_at: firstNonEmpty(l.instagram_last_checked_at, l.instagramLastCheckedAt, existingRow.instagram_last_checked_at),
    instagram_profile_status: firstNonEmpty(l.instagram_profile_status, l.instagramProfileStatus, existingRow.instagram_profile_status),
    instagram_follower_status: firstNonEmpty(l.instagram_follower_status, l.instagramFollowerStatus, existingRow.instagram_follower_status),
    instagram_followers: resolvedFollowerCount,
    instagram_followers_source: firstNonEmpty(
      l.instagram_followers_source,
      l.instagramFollowersSource,
      existingRow.instagram_followers_source
    ),
    instagram_followers_retrieved_at: firstNonEmpty(
      l.instagram_followers_retrieved_at,
      l.instagramFollowersRetrievedAt,
      existingRow.instagram_followers_retrieved_at
    ),
    instagram_follower_error_reason: firstNonEmpty(
      l.instagram_follower_error_reason,
      l.instagramFollowerErrorReason,
      existingRow.instagram_follower_error_reason
    ),
    relevance_score: l.relevance_score ?? l.relevanceScore ?? existingRow.relevance_score ?? null,
    relevance_explanation: firstNonEmpty(l.relevance_explanation, l.relevanceExplanation, existingRow.relevance_explanation),
    relevance_breakdown: l.relevance_breakdown ?? l.relevanceBreakdown ?? existingRow.relevance_breakdown ?? null,
    b2b_classification: firstNonEmpty(l.b2b_classification, l.b2bClassification, existingRow.b2b_classification) || 'Discovered',
    is_deceased: l.is_deceased ?? l.isDeceased ?? existingRow.is_deceased ?? null,
    date_of_death: firstNonEmpty(l.date_of_death, l.dateOfDeath, existingRow.date_of_death),
    date_of_birth: firstNonEmpty(l.date_of_birth, l.dateOfBirth, existingRow.date_of_birth),
    entity_period: firstNonEmpty(l.entity_period, l.entityPeriod, existingRow.entity_period),
    active_evidence: firstNonEmpty(l.active_evidence, l.activeEvidence, existingRow.active_evidence)
  };

  if (isUuid(options.clientId || l.client_id || l.clientId || existingRow.client_id)) {
    payload.client_id = options.clientId || l.client_id || l.clientId || existingRow.client_id;
  }
  if (isUuid(options.searchId || l.search_id || l.searchId || existingRow.search_id)) {
    payload.search_id = options.searchId || l.search_id || l.searchId || existingRow.search_id;
  }

  if (options.strippedColumns && options.strippedColumns.size > 0) {
    for (const col of options.strippedColumns) {
      if (!CORE_REQUIRED_COLUMNS.has(col)) {
        delete payload[col];
      }
    }
  }

  return payload;
}

/**
 * Centralized server-side persistence gate & transactional writer.
 * Validates qualification rules, deduplicates across workspace/client, writes leads + client_leads,
 * isolates per-row database errors, and verifies persistence with an explicit SELECT readback.
 */
export async function saveQualifiedLeads(
  qualifiedLeads: any[],
  userId: string,
  workspaceId: string,
  options: SaveQualifiedLeadsOptions = {}
): Promise<SaveQualifiedLeadsResult> {
  const rawList = Array.isArray(qualifiedLeads) ? qualifiedLeads : [];
  const strictQualification = options.strictQualification !== false;
  const minFollowers = parseOptionalBound(options.minInstagramFollowers);
  const maxFollowers = parseOptionalBound(options.maxInstagramFollowers);
  const followerFilterActive = Boolean(
    options.followerFilterActive || minFollowers !== undefined || maxFollowers !== undefined
  );

  if (followerFilterActive) {
    if ((minFollowers !== undefined && minFollowers < 0) || (maxFollowers !== undefined && maxFollowers < 0)) {
      throw new Error('Instagram follower range bounds cannot be negative.');
    }
    if (minFollowers !== undefined && maxFollowers !== undefined && minFollowers > maxFollowers) {
      throw new Error('Minimum followers cannot be greater than maximum followers.');
    }
  }

  // Step 1: Strict qualification gate
  const qualifiedCandidates: Array<{ lead: any; resolvedProfileUrl: string }> = [];
  const rejectedDetails: RejectedLeadDetail[] = [];

  for (const rawLead of rawList) {
    const leadName = String(
      rawLead?.company_name || rawLead?.companyName || rawLead?.full_name || rawLead?.fullName || rawLead?.name || 'Unknown'
    ).trim();
    const rawUrl = rawLead?.profile_url || rawLead?.profileUrl || rawLead?.business_website || rawLead?.businessWebsite;

    const validation = validateLeadForPersistence(rawLead, {
      strictQualification,
      followerFilterActive,
      minFollowers,
      maxFollowers
    });

    if (!validation.valid) {
      rejectedDetails.push({
        leadName,
        profileUrl: typeof rawUrl === 'string' ? rawUrl : undefined,
        reason: validation.reason || 'unqualified'
      });
      continue;
    }

    qualifiedCandidates.push({
      lead: rawLead,
      resolvedProfileUrl: validation.resolvedProfileUrl || String(rawUrl || '').trim()
    });
  }

  const unqualifiedRejected = rejectedDetails.length;
  const clientId = options.clientId ? String(options.clientId).trim() : undefined;
  const dbClient = options.dbClient;

  // Empty qualified set (0 DB failures, everything rejected)
  if (qualifiedCandidates.length === 0) {
    return {
      success: true,
      savedCount: 0,
      added: 0,
      duplicatesSkipped: 0,
      unqualifiedRejected,
      dbInsertFailures: 0,
      leads: [],
      failures: [],
      rejectedDetails,
      persistenceStatus: 'confirmed',
      persistenceMessage:
        rawList.length > 0
          ? `0 leads qualified for database save (${unqualifiedRejected} rejected by qualification gate).`
          : 'No valid leads to persist.'
    };
  }

  // Path A: Supabase DB persistence
  if (dbClient) {
    // 1. Validate client belongs to workspace if clientId is provided
    if (clientId) {
      const { data: clientRow, error: clientErr } = await dbClient
        .from('clients')
        .select('id, workspace_id')
        .eq('id', clientId)
        .eq('workspace_id', workspaceId)
        .maybeSingle();

      if (clientErr) {
        return {
          success: false,
          savedCount: 0,
          added: 0,
          duplicatesSkipped: 0,
          unqualifiedRejected,
          dbInsertFailures: qualifiedCandidates.length,
          leads: [],
          failures: [{ leadName: 'Client Validation', error: clientErr.message || 'Failed to validate target client' }],
          rejectedDetails,
          persistenceStatus: 'failed',
          persistenceMessage: `Failed to verify target client in workspace: ${clientErr.message}`,
          error: clientErr.message
        };
      }

      if (!clientRow) {
        const msg = `Client ${clientId} not found in workspace ${workspaceId} (or access denied by Postgres RLS).`;
        return {
          success: false,
          savedCount: 0,
          added: 0,
          duplicatesSkipped: 0,
          unqualifiedRejected,
          dbInsertFailures: qualifiedCandidates.length,
          leads: [],
          failures: [{ leadName: 'Client Validation', error: msg }],
          rejectedDetails,
          persistenceStatus: 'failed',
          persistenceMessage: msg,
          error: msg
        };
      }
    }

    // 2. Fetch existing leads for workspace & client_leads links for accurate deduplication
    const existingRowByUrl = new Map<string, any>();
    const existingRowById = new Map<string, any>();
    const existingLinkedLeadIds = new Set<string>();
    const duplicateDomainKeys = new Set<string>();
    const duplicateUrlKeys = new Set<string>();

    const wsPrimaryRes = await dbClient
      .from('leads')
      .select('id, profile_url, business_website, business_email, company_name, full_name')
      .eq('workspace_id', workspaceId);
    let wsExistingLeads: any[] | null = wsPrimaryRes.data;

    if (wsPrimaryRes.error) {
      const fallback = await dbClient
        .from('leads')
        .select('id, profile_url')
        .eq('workspace_id', workspaceId);
      wsExistingLeads = fallback.data;
    }

    if (clientId) {
      const { data: existingCl, error: existingClErr } = await dbClient
        .from('client_leads')
        .select('lead_id')
        .eq('workspace_id', workspaceId)
        .eq('client_id', clientId);

      if (!existingClErr && Array.isArray(existingCl)) {
        for (const row of existingCl) {
          if (row.lead_id) existingLinkedLeadIds.add(String(row.lead_id));
        }
      }
    }

    for (const row of wsExistingLeads || []) {
      const urlKey = canonicalProfileUrlKey(row.profile_url);
      if (row.profile_url) existingRowByUrl.set(row.profile_url, row);
      if (urlKey) existingRowByUrl.set(urlKey, row);
      if (row.id) existingRowById.set(String(row.id), row);

      const isScopeDuplicate = !clientId || existingLinkedLeadIds.has(String(row.id));
      if (isScopeDuplicate) {
        if (urlKey) duplicateUrlKeys.add(urlKey);
        const domainKey = normalizeWebsiteDomainKey(row.business_website);
        if (domainKey) duplicateDomainKeys.add(domainKey);
      }
    }

    // 3. Deduplicate incoming qualified candidates against DB + within batch
    const toPersist: Array<{ candidate: { lead: any; resolvedProfileUrl: string }; resolvedId: string; existingRow?: any }> = [];
    let duplicatesSkipped = 0;
    const seenBatchUrls = new Set<string>();
    const seenBatchDomains = new Set<string>();

    for (const candidate of qualifiedCandidates) {
      const l = candidate.lead;
      const urlKey = canonicalProfileUrlKey(candidate.resolvedProfileUrl);
      const websiteRaw = firstNonEmpty(l.business_website, l.businessWebsite, l.website);
      const domainKey = normalizeWebsiteDomainKey(websiteRaw);

      if (
        (urlKey && (duplicateUrlKeys.has(urlKey) || seenBatchUrls.has(urlKey))) ||
        (domainKey && (duplicateDomainKeys.has(domainKey) || seenBatchDomains.has(domainKey)))
      ) {
        duplicatesSkipped++;
        continue;
      }

      if (urlKey) seenBatchUrls.add(urlKey);
      if (domainKey) seenBatchDomains.add(domainKey);

      const existingRow =
        existingRowByUrl.get(candidate.resolvedProfileUrl) ||
        (urlKey ? existingRowByUrl.get(urlKey) : undefined) ||
        undefined;
      const resolvedId =
        (isUuid(l.id) ? l.id : undefined) ||
        existingRow?.id ||
        crypto.randomUUID();

      toPersist.push({ candidate, resolvedId, existingRow });
    }

    if (toPersist.length === 0) {
      return {
        success: true,
        savedCount: 0,
        added: 0,
        duplicatesSkipped,
        unqualifiedRejected,
        dbInsertFailures: 0,
        leads: [],
        failures: [],
        rejectedDetails,
        persistenceStatus: 'confirmed',
        persistenceMessage:
          duplicatesSkipped > 0
            ? `Skipped ${duplicatesSkipped} duplicate lead(s); 0 new leads inserted.`
            : 'No new leads to persist.'
      };
    }

    // 4. Write to public.leads with non-destructive column stripping + per-row isolation
    const strippedColumns = new Set<string>();
    const persistedRows: any[] = [];
    const failures: LeadPersistenceFailure[] = [];

    const executeUpsertWithColumnRetry = async (items: typeof toPersist) => {
      for (let attempt = 0; attempt < 32; attempt++) {
        const payloads = items.map((item) =>
          buildLeadDbRowPayload(item.candidate.lead, workspaceId, {
            clientId,
            searchId: options.searchId,
            organizationId: options.organizationId,
            existingRow: item.existingRow,
            resolvedId: item.resolvedId,
            strippedColumns
          })
        );

        const { data, error } = await dbClient
          .from('leads')
          .upsert(payloads, { onConflict: 'profile_url, workspace_id' })
          .select('*');

        if (!error) {
          return { data: data || [], error: null };
        }

        const missingCol = extractMissingColumnFromError(error.message);
        if (missingCol && !CORE_REQUIRED_COLUMNS.has(missingCol) && !strippedColumns.has(missingCol)) {
          logger.warn('[LeadPersistence] Stripping unmigrated column before retry', {
            workspaceId,
            missingCol,
            error: error.message
          });
          strippedColumns.add(missingCol);
          continue;
        }

        return { data: null, error };
      }
      return { data: null, error: { message: 'Exceeded schema compatibility retry attempts' } };
    };

    const bulkRes = await executeUpsertWithColumnRetry(toPersist);
    if (!bulkRes.error && bulkRes.data) {
      persistedRows.push(...bulkRes.data);
    } else {
      logger.warn('[LeadPersistence] Bulk leads upsert failed; isolating rows individually', {
        workspaceId,
        clientId,
        count: toPersist.length,
        error: bulkRes.error?.message
      });

      for (const item of toPersist) {
        const singleRes = await executeUpsertWithColumnRetry([item]);
        if (!singleRes.error && singleRes.data && singleRes.data.length > 0) {
          persistedRows.push(...singleRes.data);
        } else {
          const leadName = String(
            item.candidate.lead?.companyName || item.candidate.lead?.fullName || 'Unknown'
          ).trim();
          failures.push({
            leadName,
            profileUrl: item.candidate.resolvedProfileUrl,
            error: singleRes.error?.message || 'Supabase leads insert returned 0 rows (possible RLS policy denial).'
          });
        }
      }
    }

    // 5. Upsert client_leads junction records (NEVER fail silently)
    let confirmedRows: any[] = [];
    if (persistedRows.length > 0 && clientId) {
      const persistedIds = persistedRows.map((r) => r.id).filter(Boolean);
      const { data: existingClRows } = await dbClient
        .from('client_leads')
        .select('id, lead_id')
        .eq('client_id', clientId)
        .eq('workspace_id', workspaceId)
        .in('lead_id', persistedIds);

      const clIdByLeadId = new Map<string, string>();
      for (const row of existingClRows || []) {
        if (row.lead_id && row.id) clIdByLeadId.set(String(row.lead_id), String(row.id));
      }

      const strippedClientLeadColumns = new Set<string>();
      const buildClientLeadPayload = (row: any): Record<string, any> => {
        const entry: Record<string, any> = {
          id: clIdByLeadId.get(String(row.id)) || crypto.randomUUID(),
          client_id: clientId,
          lead_id: row.id,
          workspace_id: workspaceId
        };
        if (isUuid(options.searchId) && !strippedClientLeadColumns.has('search_id')) {
          entry.search_id = options.searchId;
        }
        return entry;
      };

      const executeClientLeadsUpsert = async (rows: any[]) => {
        for (let attempt = 0; attempt < 8; attempt++) {
          const clPayloads = rows.map(buildClientLeadPayload);
          const { error } = await dbClient
            .from('client_leads')
            .upsert(clPayloads, { onConflict: 'client_id, lead_id' });

          if (!error) {
            return { error: null };
          }

          const missingCol = extractMissingColumnFromError(error.message);
          if (
            missingCol &&
            !CORE_CLIENT_LEAD_COLUMNS.has(missingCol) &&
            !strippedClientLeadColumns.has(missingCol)
          ) {
            logger.warn('[LeadPersistence] Stripping unmigrated client_leads column before retry', {
              workspaceId,
              missingCol,
              error: error.message
            });
            strippedClientLeadColumns.add(missingCol);
            continue;
          }

          return { error };
        }
        return { error: { message: 'Exceeded client_leads schema compatibility retry attempts' } };
      };

      const clBulkRes = await executeClientLeadsUpsert(persistedRows);

      if (!clBulkRes.error) {
        confirmedRows = persistedRows;
      } else {
        logger.warn('[LeadPersistence] Bulk client_leads upsert failed; isolating rows', {
          workspaceId,
          clientId,
          error: clBulkRes.error.message
        });
        for (const row of persistedRows) {
          const singleClRes = await executeClientLeadsUpsert([row]);
          if (!singleClRes.error) {
            confirmedRows.push(row);
          } else {
            failures.push({
              leadName: row.company_name || row.full_name || 'Unknown',
              profileUrl: row.profile_url,
              error: `Failed to link lead to client in client_leads: ${singleClRes.error.message}`
            });
          }
        }
      }
    } else {
      confirmedRows = persistedRows;
    }

    // 6. Explicit SELECT readback verification from DB
    let verifiedRows: any[] = [];
    if (confirmedRows.length > 0) {
      const candidateIds = confirmedRows.map((r) => r.id).filter(Boolean);
      const { data: readbackLeads, error: readbackErr } = await dbClient
        .from('leads')
        .select('*')
        .eq('workspace_id', workspaceId)
        .in('id', candidateIds);

      if (readbackErr || !readbackLeads) {
        const errMsg = readbackErr?.message || 'Readback verification query returned no data.';
        for (const r of confirmedRows) {
          failures.push({
            leadName: r.company_name || r.full_name || 'Unknown',
            profileUrl: r.profile_url,
            error: `Post-insert verification failed: ${errMsg}`
          });
        }
      } else {
        let verifiedIdSet = new Set(readbackLeads.map((r: any) => String(r.id)));
        if (clientId && verifiedIdSet.size > 0) {
          const { data: clVerify, error: clVerifyErr } = await dbClient
            .from('client_leads')
            .select('lead_id')
            .eq('workspace_id', workspaceId)
            .eq('client_id', clientId)
            .in('lead_id', Array.from(verifiedIdSet));

          if (clVerifyErr) {
            for (const r of readbackLeads) {
              failures.push({
                leadName: r.company_name || r.full_name || 'Unknown',
                profileUrl: r.profile_url,
                error: `CRM link verification failed: ${clVerifyErr.message}`
              });
            }
            verifiedIdSet = new Set();
          } else {
            const linkedSet = new Set((clVerify || []).map((x: any) => String(x.lead_id)));
            for (const r of readbackLeads) {
              if (!linkedSet.has(String(r.id))) {
                failures.push({
                  leadName: r.company_name || r.full_name || 'Unknown',
                  profileUrl: r.profile_url,
                  error: 'Lead row inserted but not visible in client_leads junction after readback.'
                });
              }
            }
            verifiedIdSet = linkedSet;
          }
        }
        verifiedRows = readbackLeads.filter((r: any) => verifiedIdSet.has(String(r.id)));
      }
    }

    const dbInsertFailures = failures.length;
    const savedCount = verifiedRows.length;
    const normalizedVerified = verifiedRows.map((row: any) =>
      normalizeLeadRecord(row, { workspaceId, clientId })
    );

    const persistenceStatus: PersistenceResultStatus =
      dbInsertFailures === 0
        ? 'confirmed'
        : savedCount > 0
        ? 'partial'
        : 'failed';

    const persistenceMessage =
      persistenceStatus === 'confirmed'
        ? `Successfully saved and verified ${savedCount} qualified lead(s) in CRM database.`
        : persistenceStatus === 'partial'
        ? `Saved ${savedCount} lead(s), but ${dbInsertFailures} failed database persistence: ${failures[0]?.error}`
        : `Database persistence failed for ${dbInsertFailures} qualified lead(s): ${failures[0]?.error}`;

    logger.audit('Qualified leads persistence completed', {
      userId,
      workspaceId,
      clientId,
      savedCount,
      duplicatesSkipped,
      unqualifiedRejected,
      dbInsertFailures,
      persistenceStatus
    });

    return {
      success: persistenceStatus !== 'failed',
      savedCount,
      added: savedCount,
      duplicatesSkipped,
      unqualifiedRejected,
      dbInsertFailures,
      leads: normalizedVerified,
      failures,
      rejectedDetails,
      persistenceStatus,
      persistenceMessage,
      error: persistenceStatus === 'failed' ? failures[0]?.error || persistenceMessage : undefined
    };
  }

  // Path B: In-memory dbService persistence (used strictly when NODE_ENV === 'test' without Supabase client)
  if (process.env.NODE_ENV === 'test') {
    const existingLeads = clientId
      ? dbService.getLeadsForClient(workspaceId, clientId)
      : dbService.getAllLeads(workspaceId);

    const existingUrlSet = new Set(existingLeads.map((l) => canonicalProfileUrlKey(l.profileUrl)).filter(Boolean));
    const existingDomainSet = new Set(
      existingLeads.map((l) => normalizeWebsiteDomainKey(l.businessWebsite)).filter(Boolean)
    );

    const uniqueToInsert: LeadRecord[] = [];
    let duplicatesSkipped = 0;
    const seenBatchUrls = new Set<string>();
    const seenBatchDomains = new Set<string>();

    for (const candidate of qualifiedCandidates) {
      const normalized = normalizeLeadRecord(candidate.lead, {
        organizationId: options.organizationId || '',
        workspaceId,
        clientId: clientId || '',
        profileUrl: candidate.resolvedProfileUrl
      });
      if (!normalized.id || normalized.id.startsWith('lead-') === false && !isUuid(normalized.id)) {
        normalized.id = normalized.id || crypto.randomUUID();
      }
      const urlKey = canonicalProfileUrlKey(normalized.profileUrl);
      const domainKey = normalizeWebsiteDomainKey(normalized.businessWebsite);

      if (
        (urlKey && (existingUrlSet.has(urlKey) || seenBatchUrls.has(urlKey))) ||
        (domainKey && (existingDomainSet.has(domainKey) || seenBatchDomains.has(domainKey)))
      ) {
        duplicatesSkipped++;
        continue;
      }

      if (urlKey) seenBatchUrls.add(urlKey);
      if (domainKey) seenBatchDomains.add(domainKey);
      uniqueToInsert.push(normalized);
    }

    const saveRes = dbService.saveLeadsForClient(
      options.organizationId || '',
      workspaceId,
      clientId || '',
      uniqueToInsert
    );

    const insertedIds = new Set(uniqueToInsert.map((l) => l.id));
    const readback = (clientId
      ? dbService.getLeadsForClient(workspaceId, clientId)
      : dbService.getAllLeads(workspaceId)
    )
      .filter((l) => insertedIds.has(l.id))
      .map((l) => normalizeLeadRecord(l, { workspaceId, clientId }));

    return {
      success: true,
      savedCount: saveRes.added,
      added: saveRes.added,
      duplicatesSkipped: duplicatesSkipped + saveRes.duplicatesSkipped,
      unqualifiedRejected,
      dbInsertFailures: 0,
      leads: readback,
      failures: [],
      rejectedDetails,
      persistenceStatus: 'confirmed',
      persistenceMessage: `Successfully persisted ${saveRes.added} leads.`
    };
  }

  return {
    success: false,
    savedCount: 0,
    added: 0,
    duplicatesSkipped: 0,
    unqualifiedRejected,
    dbInsertFailures: qualifiedCandidates.length,
    leads: [],
    failures: [{ leadName: 'Database Client', error: 'Database service unavailable' }],
    rejectedDetails,
    persistenceStatus: 'failed',
    persistenceMessage: 'Database service unavailable',
    error: 'Database service unavailable'
  };
}
