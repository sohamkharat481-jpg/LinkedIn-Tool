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
  qualifiedCandidatesCount: number;
  savedCount: number;
  added: number;
  insertedLeadsCount: number;
  linkedClientLeadsCount: number;
  readbackVerifiedCount: number;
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

export interface OrphanLeadPreview {
  id: string;
  companyName: string;
  fullName: string;
  profileUrl: string;
  businessEmail?: string;
  businessPhone?: string;
  businessWebsite?: string;
  instagramUsername?: string;
  instagramProfileUrl?: string;
  instagramFollowers?: number | null;
  createdAt?: string;
  qualified: boolean;
  duplicateInTargetClient?: boolean;
  rejectionReason?: string;
}

export interface ScanOrphanedLeadsOptions {
  clientId?: string;
  minInstagramFollowers?: number;
  maxInstagramFollowers?: number;
  followerFilterActive?: boolean;
  strictQualification?: boolean;
  dbClient?: SupabaseClient | null;
}

export interface ScanOrphanedLeadsResult {
  success: boolean;
  workspaceId: string;
  clientId?: string;
  scannedTotal: number;
  alreadyLinkedCount: number;
  orphanedFoundCount: number;
  qualifiedOrphansCount: number;
  unqualifiedOrphansCount: number;
  duplicatesInTargetClientCount: number;
  orphans: OrphanLeadPreview[];
  rejectedDetails: RejectedLeadDetail[];
  error?: string;
}

export interface RecoverOrphanedLeadsOptions {
  clientId: string;
  leadIds?: string[];
  searchId?: string;
  organizationId?: string;
  minInstagramFollowers?: number;
  maxInstagramFollowers?: number;
  followerFilterActive?: boolean;
  strictQualification?: boolean;
  dbClient?: SupabaseClient | null;
}

export interface RecoverOrphanedLeadsResult {
  success: boolean;
  workspaceId: string;
  clientId: string;
  scannedTotal: number;
  alreadyLinkedCount: number;
  orphanedFoundCount: number;
  qualifiedCandidatesCount: number;
  recoveredCount: number;
  savedCount: number;
  added: number;
  insertedLeadsCount: number;
  linkedClientLeadsCount: number;
  readbackVerifiedCount: number;
  skippedUnqualifiedCount: number;
  duplicatesSkipped: number;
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

export function isMissingConflictConstraintError(error?: any): boolean {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  return (
    code === '42P10' ||
    /no unique or exclusion constraint matching the ON CONFLICT/i.test(msg)
  );
}

export function isOptionalSearchFkError(error?: any): boolean {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  return (
    (code === '23503' || /foreign key constraint/i.test(msg)) &&
    /search_id|lead_searches/i.test(msg)
  );
}

export function isDuplicateKeyError(error?: any): boolean {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  return (
    code === '23505' ||
    /duplicate key value violates unique constraint/i.test(msg)
  );
}

const SAFE_RECOVERY_LEAD_COLUMNS =
  'id, workspace_id, full_name, headline, current_job_title, company_name, location, profile_url, source, lead_type, business_website, business_phone, business_email, business_city, business_country, instagram_username, instagram_profile_url, created_at, updated_at';
const MINIMAL_LEAD_COLUMNS =
  'id, workspace_id, full_name, headline, current_job_title, company_name, profile_url, source, created_at, updated_at';

async function fetchWorkspaceLeadsWithFallback(
  dbClient: SupabaseClient,
  workspaceId: string
): Promise<{ data: any[] | null; error: any }> {
  const columnSets = ['*', SAFE_RECOVERY_LEAD_COLUMNS, MINIMAL_LEAD_COLUMNS];
  let lastError: any = null;

  for (const cols of columnSets) {
    const { data, error } = await dbClient
      .from('leads')
      .select(cols)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false });

    if (!error) {
      return { data: data || [], error: null };
    }

    lastError = error;
    const isSchemaErr =
      extractMissingColumnFromError(error.message) !== null ||
      /column|schema cache|does not exist/i.test(error.message || '');
    if (!isSchemaErr) {
      return { data: null, error };
    }
  }

  return { data: null, error: lastError };
}

async function linkClientLeadsRows(
  dbClient: SupabaseClient,
  rows: any[],
  workspaceId: string,
  clientId: string,
  searchId?: string
): Promise<{ confirmedRows: any[]; failures: LeadPersistenceFailure[] }> {
  const failures: LeadPersistenceFailure[] = [];
  if (rows.length === 0) {
    return { confirmedRows: [], failures };
  }

  const persistedIds = rows.map((r) => r.id).filter(Boolean);
  const { data: existingClRows, error: preLookupErr } = await dbClient
    .from('client_leads')
    .select('id, lead_id')
    .eq('client_id', clientId)
    .eq('workspace_id', workspaceId)
    .in('lead_id', persistedIds);

  if (preLookupErr) {
    for (const row of rows) {
      failures.push({
        leadName: row.company_name || row.full_name || 'Unknown',
        profileUrl: row.profile_url,
        error: `Failed to verify existing client_leads links: ${preLookupErr.message}`
      });
    }
    return { confirmedRows: [], failures };
  }

  const clIdByLeadId = new Map<string, string>();
  for (const clRow of existingClRows || []) {
    if (clRow.lead_id && clRow.id) {
      clIdByLeadId.set(String(clRow.lead_id), String(clRow.id));
    }
  }

  const strippedClientLeadColumns = new Set<string>();
  const buildClientLeadPayload = (row: any): Record<string, any> => {
    const entry: Record<string, any> = {
      id: clIdByLeadId.get(String(row.id)) || crypto.randomUUID(),
      client_id: clientId,
      lead_id: row.id,
      workspace_id: workspaceId
    };
    if (isUuid(searchId) && !strippedClientLeadColumns.has('search_id')) {
      entry.search_id = searchId;
    }
    return entry;
  };

  const executeManualClientLeadsWrite = async (targetRows: any[]): Promise<{ error: any }> => {
    const rowsToUpdate = targetRows.filter((r) => clIdByLeadId.has(String(r.id)));
    const rowsToInsert = targetRows.filter((r) => !clIdByLeadId.has(String(r.id)));

    for (const r of rowsToUpdate) {
      const existingClId = clIdByLeadId.get(String(r.id))!;
      const updatePayload: Record<string, any> = { updated_at: new Date().toISOString() };
      if (isUuid(searchId) && !strippedClientLeadColumns.has('search_id')) {
        updatePayload.search_id = searchId;
      }
      const { error: updErr } = await dbClient
        .from('client_leads')
        .update(updatePayload)
        .eq('id', existingClId)
        .eq('workspace_id', workspaceId)
        .eq('client_id', clientId);

      if (updErr) {
        const missingCol = extractMissingColumnFromError(updErr.message);
        if (
          (missingCol && !CORE_CLIENT_LEAD_COLUMNS.has(missingCol) && !strippedClientLeadColumns.has(missingCol)) ||
          (isOptionalSearchFkError(updErr) && !strippedClientLeadColumns.has('search_id'))
        ) {
          strippedClientLeadColumns.add(missingCol || 'search_id');
          return executeManualClientLeadsWrite(targetRows);
        }
        return { error: updErr };
      }
    }

    if (rowsToInsert.length > 0) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const insertPayloads = rowsToInsert.map(buildClientLeadPayload);
        const { error: insErr } = await dbClient.from('client_leads').insert(insertPayloads);
        if (!insErr) {
          return { error: null };
        }
        if (isDuplicateKeyError(insErr) && rowsToInsert.length === 1) {
          // Concurrent link may already exist in client_leads; SELECT readback will verify truth.
          return { error: null };
        }
        const missingCol = extractMissingColumnFromError(insErr.message);
        if (
          missingCol &&
          !CORE_CLIENT_LEAD_COLUMNS.has(missingCol) &&
          !strippedClientLeadColumns.has(missingCol)
        ) {
          strippedClientLeadColumns.add(missingCol);
          continue;
        }
        if (isOptionalSearchFkError(insErr) && !strippedClientLeadColumns.has('search_id')) {
          strippedClientLeadColumns.add('search_id');
          continue;
        }
        return { error: insErr };
      }
      return { error: { message: 'Exceeded manual client_leads insert retry attempts' } };
    }

    return { error: null };
  };

  const executeClientLeadsUpsert = async (targetRows: any[]): Promise<{ error: any }> => {
    for (let attempt = 0; attempt < 8; attempt++) {
      const clPayloads = targetRows.map(buildClientLeadPayload);
      const { error } = await dbClient
        .from('client_leads')
        .upsert(clPayloads, { onConflict: 'client_id, lead_id' });

      if (!error) {
        return { error: null };
      }

      if (isMissingConflictConstraintError(error)) {
        logger.warn('[LeadPersistence] unique_client_lead constraint missing (42P10); falling back to explicit insert/update', {
          workspaceId,
          clientId,
          error: error.message
        });
        return executeManualClientLeadsWrite(targetRows);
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

      if (isOptionalSearchFkError(error) && !strippedClientLeadColumns.has('search_id')) {
        strippedClientLeadColumns.add('search_id');
        continue;
      }

      return { error };
    }
    return { error: { message: 'Exceeded client_leads schema compatibility retry attempts' } };
  };

  const clBulkRes = await executeClientLeadsUpsert(rows);
  if (!clBulkRes.error) {
    return { confirmedRows: rows, failures };
  }

  logger.warn('[LeadPersistence] Bulk client_leads link failed; isolating rows individually', {
    workspaceId,
    clientId,
    error: clBulkRes.error.message
  });

  const confirmedRows: any[] = [];
  for (const row of rows) {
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

  return { confirmedRows, failures };
}

async function verifyLeadsAndLinksReadback(
  dbClient: SupabaseClient,
  confirmedRows: any[],
  workspaceId: string,
  clientId?: string
): Promise<{ verifiedRows: any[]; failures: LeadPersistenceFailure[] }> {
  const failures: LeadPersistenceFailure[] = [];
  if (confirmedRows.length === 0) {
    return { verifiedRows: [], failures };
  }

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
    return { verifiedRows: [], failures };
  }

  const leadIdSet = new Set(readbackLeads.map((r: any) => String(r.id)));
  for (const expected of confirmedRows) {
    if (!leadIdSet.has(String(expected.id))) {
      failures.push({
        leadName: expected.company_name || expected.full_name || 'Unknown',
        profileUrl: expected.profile_url,
        error: 'Lead write reported success but row could not be read back from public.leads.'
      });
    }
  }

  let verifiedIdSet = leadIdSet;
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
            error: 'Lead row exists in public.leads but not visible in client_leads junction after readback.'
          });
        }
      }
      verifiedIdSet = linkedSet;
    }
  }

  const verifiedRows = readbackLeads.filter((r: any) => verifiedIdSet.has(String(r.id)));
  return { verifiedRows, failures };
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

  const qualifiedCandidatesCount = qualifiedCandidates.length;
  const unqualifiedRejected = rejectedDetails.length;
  const clientId = options.clientId ? String(options.clientId).trim() : undefined;
  const dbClient = options.dbClient;

  // Empty qualified set (0 DB failures, everything rejected)
  if (qualifiedCandidatesCount === 0) {
    return {
      success: true,
      qualifiedCandidatesCount: 0,
      savedCount: 0,
      added: 0,
      insertedLeadsCount: 0,
      linkedClientLeadsCount: 0,
      readbackVerifiedCount: 0,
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
          qualifiedCandidatesCount,
          savedCount: 0,
          added: 0,
          insertedLeadsCount: 0,
          linkedClientLeadsCount: 0,
          readbackVerifiedCount: 0,
          duplicatesSkipped: 0,
          unqualifiedRejected,
          dbInsertFailures: qualifiedCandidatesCount,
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
          qualifiedCandidatesCount,
          savedCount: 0,
          added: 0,
          insertedLeadsCount: 0,
          linkedClientLeadsCount: 0,
          readbackVerifiedCount: 0,
          duplicatesSkipped: 0,
          unqualifiedRejected,
          dbInsertFailures: qualifiedCandidatesCount,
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
        qualifiedCandidatesCount,
        savedCount: 0,
        added: 0,
        insertedLeadsCount: 0,
        linkedClientLeadsCount: 0,
        readbackVerifiedCount: 0,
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

    // 4. Write to public.leads with non-destructive column stripping, 42P10 fallback & per-row isolation
    const strippedColumns = new Set<string>();
    const persistedRows: any[] = [];
    const failures: LeadPersistenceFailure[] = [];

    const executeManualLeadWrite = async (items: typeof toPersist) => {
      const written: any[] = [];
      for (const item of items) {
        for (let attempt = 0; attempt < 32; attempt++) {
          const payload = buildLeadDbRowPayload(item.candidate.lead, workspaceId, {
            clientId,
            searchId: options.searchId,
            organizationId: options.organizationId,
            existingRow: item.existingRow,
            resolvedId: item.resolvedId,
            strippedColumns
          });

          let existingId: string | undefined = item.existingRow?.id;
          if (!existingId && payload.profile_url) {
            const { data: foundRow } = await dbClient
              .from('leads')
              .select('id')
              .eq('workspace_id', workspaceId)
              .eq('profile_url', payload.profile_url)
              .maybeSingle();
            existingId = foundRow?.id;
          }

          let writeRes: { data: any; error: any };
          if (existingId) {
            const { id: _id, workspace_id: _ws, ...updatePayload } = payload;
            writeRes = await dbClient
              .from('leads')
              .update(updatePayload)
              .eq('id', existingId)
              .eq('workspace_id', workspaceId)
              .select('*');
          } else {
            writeRes = await dbClient
              .from('leads')
              .insert(payload)
              .select('*');
          }

          if (!writeRes.error) {
            if (Array.isArray(writeRes.data) && writeRes.data.length > 0) {
              written.push(...writeRes.data);
            } else if (writeRes.data && !Array.isArray(writeRes.data)) {
              written.push(writeRes.data);
            }
            break;
          }

          const missingCol = extractMissingColumnFromError(writeRes.error.message);
          if (missingCol && !CORE_REQUIRED_COLUMNS.has(missingCol) && !strippedColumns.has(missingCol)) {
            strippedColumns.add(missingCol);
            continue;
          }

          if (isOptionalSearchFkError(writeRes.error) && !strippedColumns.has('search_id')) {
            strippedColumns.add('search_id');
            continue;
          }

          return { data: null, error: writeRes.error };
        }
      }
      return { data: written, error: null };
    };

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

        if (isMissingConflictConstraintError(error)) {
          logger.warn('[LeadPersistence] unique_workspace_profile_url constraint missing (42P10); using manual insert/update fallback', {
            workspaceId,
            error: error.message
          });
          return executeManualLeadWrite(items);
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

        if (isOptionalSearchFkError(error) && !strippedColumns.has('search_id')) {
          strippedColumns.add('search_id');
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

    const insertedLeadsCount = persistedRows.length;

    // 5. Link client_leads junction records (NEVER fail silently)
    let confirmedRows: any[] = [];
    if (persistedRows.length > 0 && clientId) {
      const linkRes = await linkClientLeadsRows(
        dbClient,
        persistedRows,
        workspaceId,
        clientId,
        options.searchId
      );
      confirmedRows = linkRes.confirmedRows;
      failures.push(...linkRes.failures);
    } else {
      confirmedRows = persistedRows;
    }

    const linkedClientLeadsCount = clientId ? confirmedRows.length : 0;

    // 6. Explicit SELECT readback verification from DB
    const readbackRes = await verifyLeadsAndLinksReadback(dbClient, confirmedRows, workspaceId, clientId);
    const verifiedRows = readbackRes.verifiedRows;
    failures.push(...readbackRes.failures);

    const dbInsertFailures = failures.length;
    const readbackVerifiedCount = verifiedRows.length;
    const savedCount = readbackVerifiedCount;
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
      qualifiedCandidatesCount,
      insertedLeadsCount,
      linkedClientLeadsCount,
      readbackVerifiedCount,
      savedCount,
      duplicatesSkipped,
      unqualifiedRejected,
      dbInsertFailures,
      persistenceStatus
    });

    return {
      success: persistenceStatus !== 'failed',
      qualifiedCandidatesCount,
      savedCount,
      added: savedCount,
      insertedLeadsCount,
      linkedClientLeadsCount,
      readbackVerifiedCount,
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
      if (!normalized.id || (normalized.id.startsWith('lead-') === false && !isUuid(normalized.id))) {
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
      qualifiedCandidatesCount,
      savedCount: saveRes.added,
      added: saveRes.added,
      insertedLeadsCount: saveRes.added,
      linkedClientLeadsCount: clientId ? saveRes.added : 0,
      readbackVerifiedCount: readback.length,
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
    qualifiedCandidatesCount,
    savedCount: 0,
    added: 0,
    insertedLeadsCount: 0,
    linkedClientLeadsCount: 0,
    readbackVerifiedCount: 0,
    duplicatesSkipped: 0,
    unqualifiedRejected,
    dbInsertFailures: qualifiedCandidatesCount,
    leads: [],
    failures: [{ leadName: 'Database Client', error: 'Database service unavailable' }],
    rejectedDetails,
    persistenceStatus: 'failed',
    persistenceMessage: 'Database service unavailable',
    error: 'Database service unavailable'
  };
}

/**
 * Evaluates workspace leads in Supabase to find orphaned rows (present in public.leads
 * with no corresponding client_leads link) and classifies qualification + duplicate state.
 */
export async function scanOrphanedWorkspaceLeads(
  userId: string,
  workspaceId: string,
  options: ScanOrphanedLeadsOptions = {}
): Promise<ScanOrphanedLeadsResult> {
  const minFollowers = parseOptionalBound(options.minInstagramFollowers);
  const maxFollowers = parseOptionalBound(options.maxInstagramFollowers);
  const followerFilterActive = Boolean(
    options.followerFilterActive || minFollowers !== undefined || maxFollowers !== undefined
  );
  const strictQualification = options.strictQualification !== false;
  const clientId = options.clientId ? String(options.clientId).trim() : undefined;

  if (followerFilterActive) {
    if ((minFollowers !== undefined && minFollowers < 0) || (maxFollowers !== undefined && maxFollowers < 0)) {
      throw new Error('Instagram follower range bounds cannot be negative.');
    }
    if (minFollowers !== undefined && maxFollowers !== undefined && minFollowers > maxFollowers) {
      throw new Error('Minimum followers cannot be greater than maximum followers.');
    }
  }

  const dbClient = options.dbClient;
  if (dbClient) {
    const [leadsRes, clRes] = await Promise.all([
      fetchWorkspaceLeadsWithFallback(dbClient, workspaceId),
      dbClient
        .from('client_leads')
        .select('id, client_id, lead_id')
        .eq('workspace_id', workspaceId)
    ]);

    if (leadsRes.error) {
      return {
        success: false,
        workspaceId,
        clientId,
        scannedTotal: 0,
        alreadyLinkedCount: 0,
        orphanedFoundCount: 0,
        qualifiedOrphansCount: 0,
        unqualifiedOrphansCount: 0,
        duplicatesInTargetClientCount: 0,
        orphans: [],
        rejectedDetails: [],
        error: leadsRes.error.message || 'Failed to query workspace leads.'
      };
    }

    if (clRes.error) {
      return {
        success: false,
        workspaceId,
        clientId,
        scannedTotal: 0,
        alreadyLinkedCount: 0,
        orphanedFoundCount: 0,
        qualifiedOrphansCount: 0,
        unqualifiedOrphansCount: 0,
        duplicatesInTargetClientCount: 0,
        orphans: [],
        rejectedDetails: [],
        error: clRes.error.message || 'Failed to query client_leads links.'
      };
    }

    const allLeads = leadsRes.data || [];
    const allLinks = clRes.data || [];
    const linkedLeadIds = new Set<string>();
    const targetClientLinkedLeadIds = new Set<string>();

    for (const link of allLinks) {
      if (link.lead_id) {
        const lid = String(link.lead_id);
        linkedLeadIds.add(lid);
        if (clientId && String(link.client_id) === clientId) {
          targetClientLinkedLeadIds.add(lid);
        }
      }
    }

    const targetDupUrls = new Set<string>();
    const targetDupDomains = new Set<string>();
    for (const row of allLeads) {
      if (clientId && targetClientLinkedLeadIds.has(String(row.id))) {
        const uKey = canonicalProfileUrlKey(row.profile_url);
        if (uKey) targetDupUrls.add(uKey);
        const dKey = normalizeWebsiteDomainKey(row.business_website);
        if (dKey) targetDupDomains.add(dKey);
      }
    }

    const orphanedRows = allLeads.filter((row) => row.id && !linkedLeadIds.has(String(row.id)));
    const alreadyLinkedCount = allLeads.length - orphanedRows.length;

    const orphans: OrphanLeadPreview[] = [];
    const rejectedDetails: RejectedLeadDetail[] = [];
    let qualifiedOrphansCount = 0;
    let duplicatesInTargetClientCount = 0;

    for (const row of orphanedRows) {
      const normalized = normalizeLeadRecord(row, { workspaceId });
      const validation = validateLeadForPersistence(row, {
        strictQualification,
        followerFilterActive,
        minFollowers,
        maxFollowers
      });

      const uKey = canonicalProfileUrlKey(row.profile_url);
      const dKey = normalizeWebsiteDomainKey(row.business_website || normalized.businessWebsite);
      const duplicateInTarget = Boolean(
        clientId && ((uKey && targetDupUrls.has(uKey)) || (dKey && targetDupDomains.has(dKey)))
      );

      if (validation.valid) {
        qualifiedOrphansCount++;
        if (duplicateInTarget) duplicatesInTargetClientCount++;
      } else {
        rejectedDetails.push({
          leadName: normalized.companyName || normalized.fullName || 'Unknown',
          profileUrl: normalized.profileUrl,
          reason: validation.reason || 'unqualified'
        });
      }

      orphans.push({
        id: String(row.id),
        companyName: normalized.companyName || normalized.fullName || 'Unknown',
        fullName: normalized.fullName || normalized.companyName || 'Unknown',
        profileUrl: normalized.profileUrl || '',
        businessEmail: normalized.businessEmail,
        businessPhone: normalized.businessPhone,
        businessWebsite: normalized.businessWebsite,
        instagramUsername: normalized.instagramUsername,
        instagramProfileUrl: normalized.instagramProfileUrl,
        instagramFollowers: normalized.instagramFollowers ?? null,
        createdAt: row.created_at || normalized.createdAt,
        qualified: validation.valid,
        duplicateInTargetClient: duplicateInTarget,
        rejectionReason: validation.valid ? undefined : validation.reason
      });
    }

    logger.audit('Workspace orphaned leads scan completed', {
      userId,
      workspaceId,
      clientId,
      scannedTotal: allLeads.length,
      alreadyLinkedCount,
      orphanedFoundCount: orphanedRows.length,
      qualifiedOrphansCount,
      unqualifiedOrphansCount: rejectedDetails.length
    });

    return {
      success: true,
      workspaceId,
      clientId,
      scannedTotal: allLeads.length,
      alreadyLinkedCount,
      orphanedFoundCount: orphanedRows.length,
      qualifiedOrphansCount,
      unqualifiedOrphansCount: rejectedDetails.length,
      duplicatesInTargetClientCount,
      orphans,
      rejectedDetails
    };
  }

  if (process.env.NODE_ENV === 'test') {
    const allLeads = dbService.getAllLeads(workspaceId);
    const orphanedRows = allLeads.filter((l) => !l.clientId || !l.clientId.trim());
    const targetClientLeads = clientId ? dbService.getLeadsForClient(workspaceId, clientId) : [];
    const targetUrls = new Set(targetClientLeads.map((l) => canonicalProfileUrlKey(l.profileUrl)).filter(Boolean));
    const targetDomains = new Set(targetClientLeads.map((l) => normalizeWebsiteDomainKey(l.businessWebsite)).filter(Boolean));

    const orphans: OrphanLeadPreview[] = [];
    const rejectedDetails: RejectedLeadDetail[] = [];
    let qualifiedOrphansCount = 0;
    let duplicatesInTargetClientCount = 0;

    for (const row of orphanedRows) {
      const validation = validateLeadForPersistence(row, {
        strictQualification,
        followerFilterActive,
        minFollowers,
        maxFollowers
      });
      const uKey = canonicalProfileUrlKey(row.profileUrl);
      const dKey = normalizeWebsiteDomainKey(row.businessWebsite);
      const duplicateInTarget = Boolean(
        clientId && ((uKey && targetUrls.has(uKey)) || (dKey && targetDomains.has(dKey)))
      );
      if (validation.valid) {
        qualifiedOrphansCount++;
        if (duplicateInTarget) duplicatesInTargetClientCount++;
      } else {
        rejectedDetails.push({
          leadName: row.companyName || row.fullName || 'Unknown',
          profileUrl: row.profileUrl,
          reason: validation.reason || 'unqualified'
        });
      }
      orphans.push({
        id: row.id,
        companyName: row.companyName || row.fullName || 'Unknown',
        fullName: row.fullName || row.companyName || 'Unknown',
        profileUrl: row.profileUrl || '',
        businessEmail: row.businessEmail,
        businessPhone: row.businessPhone,
        businessWebsite: row.businessWebsite,
        instagramUsername: row.instagramUsername,
        instagramProfileUrl: row.instagramProfileUrl,
        instagramFollowers: row.instagramFollowers ?? null,
        createdAt: row.createdAt,
        qualified: validation.valid,
        duplicateInTargetClient: duplicateInTarget,
        rejectionReason: validation.valid ? undefined : validation.reason
      });
    }

    return {
      success: true,
      workspaceId,
      clientId,
      scannedTotal: allLeads.length,
      alreadyLinkedCount: allLeads.length - orphanedRows.length,
      orphanedFoundCount: orphanedRows.length,
      qualifiedOrphansCount,
      unqualifiedOrphansCount: rejectedDetails.length,
      duplicatesInTargetClientCount,
      orphans,
      rejectedDetails
    };
  }

  return {
    success: false,
    workspaceId,
    clientId,
    scannedTotal: 0,
    alreadyLinkedCount: 0,
    orphanedFoundCount: 0,
    qualifiedOrphansCount: 0,
    unqualifiedOrphansCount: 0,
    duplicatesInTargetClientCount: 0,
    orphans: [],
    rejectedDetails: [],
    error: 'Database service unavailable'
  };
}

/**
 * Recovers orphaned workspace leads from Supabase public.leads by re-validating
 * qualification, preventing duplicates, linking to a valid workspace client in client_leads,
 * and verifying via explicit SELECT readback from both tables.
 */
export async function recoverOrphanedWorkspaceLeads(
  userId: string,
  workspaceId: string,
  options: RecoverOrphanedLeadsOptions
): Promise<RecoverOrphanedLeadsResult> {
  const clientId = String(options.clientId || '').trim();
  const minFollowers = parseOptionalBound(options.minInstagramFollowers);
  const maxFollowers = parseOptionalBound(options.maxInstagramFollowers);
  const followerFilterActive = Boolean(
    options.followerFilterActive || minFollowers !== undefined || maxFollowers !== undefined
  );
  const strictQualification = options.strictQualification !== false;

  if (!clientId) {
    return {
      success: false,
      workspaceId,
      clientId: '',
      scannedTotal: 0,
      alreadyLinkedCount: 0,
      orphanedFoundCount: 0,
      qualifiedCandidatesCount: 0,
      recoveredCount: 0,
      savedCount: 0,
      added: 0,
      insertedLeadsCount: 0,
      linkedClientLeadsCount: 0,
      readbackVerifiedCount: 0,
      skippedUnqualifiedCount: 0,
      duplicatesSkipped: 0,
      dbInsertFailures: 1,
      leads: [],
      failures: [{ leadName: 'Client Validation', error: 'Target clientId is required for lead recovery.' }],
      rejectedDetails: [],
      persistenceStatus: 'failed',
      persistenceMessage: 'Target clientId is required for lead recovery.',
      error: 'Target clientId is required for lead recovery.'
    };
  }

  if (followerFilterActive) {
    if ((minFollowers !== undefined && minFollowers < 0) || (maxFollowers !== undefined && maxFollowers < 0)) {
      throw new Error('Instagram follower range bounds cannot be negative.');
    }
    if (minFollowers !== undefined && maxFollowers !== undefined && minFollowers > maxFollowers) {
      throw new Error('Minimum followers cannot be greater than maximum followers.');
    }
  }

  const dbClient = options.dbClient;
  if (dbClient) {
    // 1. Verify target client exists within the authenticated workspace
    const { data: clientRow, error: clientErr } = await dbClient
      .from('clients')
      .select('id, workspace_id, name')
      .eq('id', clientId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();

    if (clientErr || !clientRow) {
      const msg = clientErr?.message || `Client ${clientId} not found in workspace ${workspaceId} (or access denied by Postgres RLS).`;
      return {
        success: false,
        workspaceId,
        clientId,
        scannedTotal: 0,
        alreadyLinkedCount: 0,
        orphanedFoundCount: 0,
        qualifiedCandidatesCount: 0,
        recoveredCount: 0,
        savedCount: 0,
        added: 0,
        insertedLeadsCount: 0,
        linkedClientLeadsCount: 0,
        readbackVerifiedCount: 0,
        skippedUnqualifiedCount: 0,
        duplicatesSkipped: 0,
        dbInsertFailures: 1,
        leads: [],
        failures: [{ leadName: 'Client Validation', error: msg }],
        rejectedDetails: [],
        persistenceStatus: 'failed',
        persistenceMessage: msg,
        error: msg
      };
    }

    // 2. Fetch leads + client_leads links for this workspace
    const [leadsRes, clRes] = await Promise.all([
      fetchWorkspaceLeadsWithFallback(dbClient, workspaceId),
      dbClient
        .from('client_leads')
        .select('id, client_id, lead_id')
        .eq('workspace_id', workspaceId)
    ]);

    if (leadsRes.error || clRes.error) {
      const msg = leadsRes.error?.message || clRes.error?.message || 'Failed to inspect workspace leads.';
      return {
        success: false,
        workspaceId,
        clientId,
        scannedTotal: 0,
        alreadyLinkedCount: 0,
        orphanedFoundCount: 0,
        qualifiedCandidatesCount: 0,
        recoveredCount: 0,
        savedCount: 0,
        added: 0,
        insertedLeadsCount: 0,
        linkedClientLeadsCount: 0,
        readbackVerifiedCount: 0,
        skippedUnqualifiedCount: 0,
        duplicatesSkipped: 0,
        dbInsertFailures: 1,
        leads: [],
        failures: [{ leadName: 'Database Query', error: msg }],
        rejectedDetails: [],
        persistenceStatus: 'failed',
        persistenceMessage: msg,
        error: msg
      };
    }

    const allLeads = leadsRes.data || [];
    const allLinks = clRes.data || [];
    const linkedLeadIds = new Set<string>();
    const targetClientLinkedIds = new Set<string>();

    for (const link of allLinks) {
      if (link.lead_id) {
        const lid = String(link.lead_id);
        linkedLeadIds.add(lid);
        if (String(link.client_id) === clientId) {
          targetClientLinkedIds.add(lid);
        }
      }
    }

    const duplicateUrlKeys = new Set<string>();
    const duplicateDomainKeys = new Set<string>();
    for (const row of allLeads) {
      if (targetClientLinkedIds.has(String(row.id))) {
        const uKey = canonicalProfileUrlKey(row.profile_url);
        if (uKey) duplicateUrlKeys.add(uKey);
        const dKey = normalizeWebsiteDomainKey(row.business_website);
        if (dKey) duplicateDomainKeys.add(dKey);
      }
    }

    const allOrphanRows = allLeads.filter((row) => row.id && !linkedLeadIds.has(String(row.id)));
    const alreadyLinkedCount = allLeads.length - allOrphanRows.length;
    const requestedLeadIdSet =
      Array.isArray(options.leadIds) && options.leadIds.length > 0
        ? new Set(options.leadIds.map((id) => String(id)))
        : null;
    const targetOrphans = requestedLeadIdSet
      ? allOrphanRows.filter((row) => requestedLeadIdSet.has(String(row.id)))
      : allOrphanRows;

    // 3. Re-validate strict qualification & deduplicate before linking
    const qualifiedOrphans: any[] = [];
    const rejectedDetails: RejectedLeadDetail[] = [];
    let duplicatesSkipped = 0;
    const seenBatchUrls = new Set<string>();
    const seenBatchDomains = new Set<string>();

    for (const row of targetOrphans) {
      const leadName = String(row.company_name || row.full_name || 'Unknown').trim();
      const validation = validateLeadForPersistence(row, {
        strictQualification,
        followerFilterActive,
        minFollowers,
        maxFollowers
      });

      if (!validation.valid) {
        rejectedDetails.push({
          leadName,
          profileUrl: row.profile_url,
          reason: validation.reason || 'unqualified'
        });
        continue;
      }

      const uKey = canonicalProfileUrlKey(row.profile_url);
      const dKey = normalizeWebsiteDomainKey(row.business_website);

      if (
        (uKey && (duplicateUrlKeys.has(uKey) || seenBatchUrls.has(uKey))) ||
        (dKey && (duplicateDomainKeys.has(dKey) || seenBatchDomains.has(dKey)))
      ) {
        duplicatesSkipped++;
        continue;
      }

      if (uKey) seenBatchUrls.add(uKey);
      if (dKey) seenBatchDomains.add(dKey);
      qualifiedOrphans.push(row);
    }

    const skippedUnqualifiedCount = rejectedDetails.length;
    const qualifiedCandidatesCount = qualifiedOrphans.length;

    if (qualifiedCandidatesCount === 0) {
      return {
        success: true,
        workspaceId,
        clientId,
        scannedTotal: allLeads.length,
        alreadyLinkedCount,
        orphanedFoundCount: allOrphanRows.length,
        qualifiedCandidatesCount: 0,
        recoveredCount: 0,
        savedCount: 0,
        added: 0,
        insertedLeadsCount: 0,
        linkedClientLeadsCount: 0,
        readbackVerifiedCount: 0,
        skippedUnqualifiedCount,
        duplicatesSkipped,
        dbInsertFailures: 0,
        leads: [],
        failures: [],
        rejectedDetails,
        persistenceStatus: 'confirmed',
        persistenceMessage:
          targetOrphans.length === 0
            ? 'No orphaned leads found in workspace database.'
            : `0 orphaned leads linked (${skippedUnqualifiedCount} unqualified skipped, ${duplicatesSkipped} duplicates skipped).`
      };
    }

    // 4. Link qualified orphans into client_leads
    const linkRes = await linkClientLeadsRows(
      dbClient,
      qualifiedOrphans,
      workspaceId,
      clientId,
      options.searchId
    );
    const failures: LeadPersistenceFailure[] = [...linkRes.failures];
    const linkedClientLeadsCount = linkRes.confirmedRows.length;

    // 5. Explicit SELECT readback verification from both leads & client_leads
    const readbackRes = await verifyLeadsAndLinksReadback(
      dbClient,
      linkRes.confirmedRows,
      workspaceId,
      clientId
    );
    failures.push(...readbackRes.failures);

    const verifiedRows = readbackRes.verifiedRows;
    const readbackVerifiedCount = verifiedRows.length;
    const dbInsertFailures = failures.length;

    const persistenceStatus: PersistenceResultStatus =
      dbInsertFailures === 0
        ? 'confirmed'
        : readbackVerifiedCount > 0
        ? 'partial'
        : 'failed';

    const persistenceMessage =
      persistenceStatus === 'confirmed'
        ? `Recovered and verified ${readbackVerifiedCount} orphaned qualified lead(s) into CRM client.`
        : persistenceStatus === 'partial'
        ? `Recovered ${readbackVerifiedCount} lead(s), but ${dbInsertFailures} failed CRM linking: ${failures[0]?.error}`
        : `Lead recovery failed for ${dbInsertFailures} lead(s): ${failures[0]?.error}`;

    logger.audit('Workspace orphaned leads recovery completed', {
      userId,
      workspaceId,
      clientId,
      scannedTotal: allLeads.length,
      orphanedFoundCount: allOrphanRows.length,
      qualifiedCandidatesCount,
      linkedClientLeadsCount,
      readbackVerifiedCount,
      skippedUnqualifiedCount,
      duplicatesSkipped,
      dbInsertFailures,
      persistenceStatus
    });

    return {
      success: persistenceStatus !== 'failed',
      workspaceId,
      clientId,
      scannedTotal: allLeads.length,
      alreadyLinkedCount,
      orphanedFoundCount: allOrphanRows.length,
      qualifiedCandidatesCount,
      recoveredCount: readbackVerifiedCount,
      savedCount: readbackVerifiedCount,
      added: readbackVerifiedCount,
      insertedLeadsCount: 0,
      linkedClientLeadsCount,
      readbackVerifiedCount,
      skippedUnqualifiedCount,
      duplicatesSkipped,
      dbInsertFailures,
      leads: verifiedRows.map((row) => normalizeLeadRecord(row, { workspaceId, clientId })),
      failures,
      rejectedDetails,
      persistenceStatus,
      persistenceMessage,
      error: persistenceStatus === 'failed' ? failures[0]?.error || persistenceMessage : undefined
    };
  }

  // In-memory test mode fallback when no Supabase client is passed
  if (process.env.NODE_ENV === 'test') {
    const clients = dbService.getClients(workspaceId);
    if (!clients.some((c) => c.id === clientId)) {
      const msg = `Client ${clientId} not found in workspace ${workspaceId}.`;
      return {
        success: false,
        workspaceId,
        clientId,
        scannedTotal: 0,
        alreadyLinkedCount: 0,
        orphanedFoundCount: 0,
        qualifiedCandidatesCount: 0,
        recoveredCount: 0,
        savedCount: 0,
        added: 0,
        insertedLeadsCount: 0,
        linkedClientLeadsCount: 0,
        readbackVerifiedCount: 0,
        skippedUnqualifiedCount: 0,
        duplicatesSkipped: 0,
        dbInsertFailures: 1,
        leads: [],
        failures: [{ leadName: 'Client Validation', error: msg }],
        rejectedDetails: [],
        persistenceStatus: 'failed',
        persistenceMessage: msg,
        error: msg
      };
    }

    const allLeads = dbService.getAllLeads(workspaceId);
    const orphanRows = allLeads.filter((l) => !l.clientId || !l.clientId.trim());
    const clientLeads = dbService.getLeadsForClient(workspaceId, clientId);
    const existingUrls = new Set(clientLeads.map((l) => canonicalProfileUrlKey(l.profileUrl)).filter(Boolean));
    const existingDomains = new Set(clientLeads.map((l) => normalizeWebsiteDomainKey(l.businessWebsite)).filter(Boolean));

    const requestedIds =
      Array.isArray(options.leadIds) && options.leadIds.length > 0 ? new Set(options.leadIds) : null;
    const targets = requestedIds ? orphanRows.filter((l) => requestedIds.has(l.id)) : orphanRows;

    const toRecover: LeadRecord[] = [];
    const rejectedDetails: RejectedLeadDetail[] = [];
    let duplicatesSkipped = 0;

    for (const row of targets) {
      const validation = validateLeadForPersistence(row, {
        strictQualification,
        followerFilterActive,
        minFollowers,
        maxFollowers
      });
      if (!validation.valid) {
        rejectedDetails.push({
          leadName: row.companyName || row.fullName || 'Unknown',
          profileUrl: row.profileUrl,
          reason: validation.reason || 'unqualified'
        });
        continue;
      }
      const uKey = canonicalProfileUrlKey(row.profileUrl);
      const dKey = normalizeWebsiteDomainKey(row.businessWebsite);
      if ((uKey && existingUrls.has(uKey)) || (dKey && existingDomains.has(dKey))) {
        duplicatesSkipped++;
        continue;
      }
      if (uKey) existingUrls.add(uKey);
      if (dKey) existingDomains.add(dKey);
      row.clientId = clientId;
      toRecover.push(row);
    }

    dbService.syncLeadsForWorkspace(workspaceId, allLeads);
    const recoveredIds = new Set(toRecover.map((l) => l.id));
    const readback = dbService
      .getLeadsForClient(workspaceId, clientId)
      .filter((l) => recoveredIds.has(l.id))
      .map((l) => normalizeLeadRecord(l, { workspaceId, clientId }));

    return {
      success: true,
      workspaceId,
      clientId,
      scannedTotal: allLeads.length,
      alreadyLinkedCount: allLeads.length - orphanRows.length,
      orphanedFoundCount: orphanRows.length,
      qualifiedCandidatesCount: toRecover.length,
      recoveredCount: readback.length,
      savedCount: readback.length,
      added: readback.length,
      insertedLeadsCount: 0,
      linkedClientLeadsCount: readback.length,
      readbackVerifiedCount: readback.length,
      skippedUnqualifiedCount: rejectedDetails.length,
      duplicatesSkipped,
      dbInsertFailures: 0,
      leads: readback,
      failures: [],
      rejectedDetails,
      persistenceStatus: 'confirmed',
      persistenceMessage: `Recovered and verified ${readback.length} orphaned qualified lead(s) into CRM client.`
    };
  }

  return {
    success: false,
    workspaceId,
    clientId,
    scannedTotal: 0,
    alreadyLinkedCount: 0,
    orphanedFoundCount: 0,
    qualifiedCandidatesCount: 0,
    recoveredCount: 0,
    savedCount: 0,
    added: 0,
    insertedLeadsCount: 0,
    linkedClientLeadsCount: 0,
    readbackVerifiedCount: 0,
    skippedUnqualifiedCount: 0,
    duplicatesSkipped: 0,
    dbInsertFailures: 1,
    leads: [],
    failures: [{ leadName: 'Database Client', error: 'Database service unavailable' }],
    rejectedDetails: [],
    persistenceStatus: 'failed',
    persistenceMessage: 'Database service unavailable',
    error: 'Database service unavailable'
  };
}
