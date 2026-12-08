import { ExportSelectionMode, LeadRecord, RawLead } from '../types';
import {
  normalizeProfileUrl,
  hasValidMandatoryContactInfo,
  isInstagramOnlyLead
} from './deduplication';
import {
  isGenuineLinkedInProfileUrl,
  isValidHttpUrl,
  normalizeInstagramProfileUrl,
  normalizeLeadRecord,
  sanitizeInstagramUsername
} from './leadNormalizer';

export interface ExportFilterInput {
  leads: LeadRecord[];
  mode: ExportSelectionMode;
  activeWorkspaceId?: string;
  activeClientId?: string;
  currentGenerationBatchId?: string | null;
  selectedLeadIds?: string[] | Set<string>;
  includeCustomizedBatch?: boolean;
  customizedBatchIds?: string[] | Set<string>;
}

export interface ExportFilterResult {
  eligibleLeads: LeadRecord[];
  totalInputCount: number;
  excludedOldCrmCount: number;
  excludedMockCount: number;
  excludedWorkspaceMismatchCount: number;
  excludedClientMismatchCount: number;
  duplicatesRemovedCount: number;
  exclusionReasons: string[];
}

const DEMO_HOST_PATTERN = /(^|\.)example\.(com|org|net)$/i;
const MOCK_TOKEN_PATTERN = /\b(mock|demo|sample|fixture|seed)\b/i;

/**
 * Identifies demo, mock, or synthetic placeholder leads so they can never slip into production exports.
 */
export function isDemoOrMockLead(raw: Record<string, any>): boolean {
  if (!raw || typeof raw !== 'object') return false;
  if (raw.isMock === true || raw.isDemo === true) return true;

  const id = String(raw.id || '').trim().toLowerCase();
  if (id.startsWith('mock-') || id.startsWith('demo-') || id === 'mock' || id === 'demo') {
    return true;
  }

  const source = String(raw.source || '').trim();
  const enrichmentSource = String(raw.enrichmentSource || raw.enrichment_source || '').trim();
  if (MOCK_TOKEN_PATTERN.test(source) || MOCK_TOKEN_PATTERN.test(enrichmentSource)) {
    return true;
  }

  const name = String(raw.fullName || raw.full_name || raw.name || '').trim();
  if (/^(demo|mock|sample|test)\s+(lead|company|business|user)/i.test(name)) {
    return true;
  }

  const email = String(raw.businessEmail || raw.business_email || raw.email || '').trim().toLowerCase();
  if (email.endsWith('@example.com') || email.endsWith('@example.org') || email.endsWith('@example.net')) {
    return true;
  }

  const urlsToCheck = [
    raw.businessWebsite,
    raw.business_website,
    raw.profileUrl,
    raw.profile_url
  ];
  for (const candidate of urlsToCheck) {
    if (isValidHttpUrl(candidate)) {
      try {
        const hostname = new URL(candidate).hostname.toLowerCase();
        if (DEMO_HOST_PATTERN.test(hostname)) {
          return true;
        }
      } catch {
        // ignore invalid URL
      }
    }
  }

  return false;
}

function normalizeTextKey(val?: string): string {
  return (val || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function buildLeadDedupKeys(lead: LeadRecord): string[] {
  const keys: string[] = [];

  if (lead.linkedInProfileUrl && isGenuineLinkedInProfileUrl(lead.linkedInProfileUrl)) {
    const normLi = normalizeProfileUrl(lead.linkedInProfileUrl);
    if (normLi) keys.push(`li:${normLi}`);
  }

  if (lead.profileUrl && isValidHttpUrl(lead.profileUrl)) {
    const normUrl = normalizeProfileUrl(lead.profileUrl);
    if (normUrl) keys.push(`url:${normUrl}`);
  }

  if (lead.id && lead.id.trim()) {
    keys.push(`id:${lead.id.trim().toLowerCase()}`);
  }

  const nameKey = normalizeTextKey(lead.companyName || lead.fullName);
  const websiteHost = (() => {
    if (!lead.businessWebsite || !isValidHttpUrl(lead.businessWebsite)) return '';
    try {
      return new URL(lead.businessWebsite).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  })();
  const emailKey = (lead.businessEmail || '').trim().toLowerCase();
  const phoneKey = (lead.businessPhone || '').replace(/\D/g, '');

  const igUrl = normalizeInstagramProfileUrl(lead.instagramProfileUrl, lead.instagramUsername);
  if (igUrl) {
    keys.push(`ig:${igUrl.toLowerCase()}`);
  }
  const igUser = sanitizeInstagramUsername(lead.instagramUsername);
  if (igUser) {
    keys.push(`iguser:${igUser.toLowerCase()}`);
  }

  if (nameKey && (websiteHost || emailKey || phoneKey)) {
    keys.push(`biz:${nameKey}|${websiteHost}|${emailKey}|${phoneKey}`);
  }

  return keys;
}

/**
 * Strictly filters leads for export according to the selected export mode:
 * - 'current_generated': ONLY leads tagged with the active currentGenerationBatchId
 * - 'selected_customized': ONLY leads explicitly selected by ID or explicitly included in customized batch
 * Always excludes demo/mock leads, cross-workspace/cross-client leads, old CRM leads, and duplicates.
 */
export function filterEligibleLeadsForExport(input: ExportFilterInput): ExportFilterResult {
  const {
    leads,
    mode,
    activeWorkspaceId,
    activeClientId,
    currentGenerationBatchId,
    selectedLeadIds,
    includeCustomizedBatch = false,
    customizedBatchIds
  } = input;

  const selectedSet =
    selectedLeadIds instanceof Set ? selectedLeadIds : new Set(selectedLeadIds || []);
  const customBatchSet =
    customizedBatchIds instanceof Set ? customizedBatchIds : new Set(customizedBatchIds || []);

  let excludedOldCrmCount = 0;
  let excludedMockCount = 0;
  let excludedWorkspaceMismatchCount = 0;
  let excludedClientMismatchCount = 0;
  let duplicatesRemovedCount = 0;

  const eligibleLeads: LeadRecord[] = [];
  const seenKeys = new Set<string>();

  for (const rawLead of Array.isArray(leads) ? leads : []) {
    if (!rawLead || typeof rawLead !== 'object') continue;

    if (isDemoOrMockLead(rawLead)) {
      excludedMockCount++;
      continue;
    }

    const lead = normalizeLeadRecord(rawLead as Record<string, any>);

    const igOnly = isInstagramOnlyLead(lead as RawLead);
    const contactCheck = hasValidMandatoryContactInfo(lead as RawLead);
    if (!igOnly && !contactCheck.valid) {
      excludedOldCrmCount++;
      continue;
    }

    // Workspace isolation check
    if (activeWorkspaceId && lead.workspaceId && lead.workspaceId !== activeWorkspaceId) {
      excludedWorkspaceMismatchCount++;
      continue;
    }

    // Client isolation check
    if (activeClientId && lead.clientId && lead.clientId !== activeClientId) {
      excludedClientMismatchCount++;
      continue;
    }

    // Explicit opt-out check
    if (lead.exportEligible === false) {
      excludedOldCrmCount++;
      continue;
    }

    let isModeEligible = false;
    if (mode === 'current_generated') {
      isModeEligible =
        Boolean(lead.id && lead.id.trim()) &&
        Boolean(currentGenerationBatchId) &&
        lead.generationBatchId === currentGenerationBatchId;
    } else if (mode === 'selected_customized') {
      const isExplicitlySelected = Boolean(lead.id && selectedSet.has(lead.id));
      const isInCustomizedBatch =
        includeCustomizedBatch &&
        ((lead.id && customBatchSet.has(lead.id)) || Boolean(lead.customizedAt));
      isModeEligible = isExplicitlySelected || isInCustomizedBatch;
    } else if (mode === 'complete_client') {
      isModeEligible = Boolean(
        (!activeClientId || lead.clientId === activeClientId) &&
        (!activeWorkspaceId || !lead.workspaceId || lead.workspaceId === activeWorkspaceId)
      );
    }

    if (!isModeEligible) {
      excludedOldCrmCount++;
      continue;
    }

    // Deduplicate against already included leads in this export batch
    const dedupKeys = buildLeadDedupKeys(lead);
    const hasSeen = dedupKeys.some((k) => seenKeys.has(k));
    if (hasSeen) {
      duplicatesRemovedCount++;
      continue;
    }
    for (const k of dedupKeys) {
      seenKeys.add(k);
    }

    eligibleLeads.push(lead);
  }

  const exclusionReasons: string[] = [];
  if (excludedOldCrmCount > 0) {
    exclusionReasons.push(`${excludedOldCrmCount} old/unselected CRM lead(s) excluded`);
  }
  if (excludedMockCount > 0) {
    exclusionReasons.push(`${excludedMockCount} demo/mock lead(s) blocked`);
  }
  if (excludedWorkspaceMismatchCount > 0) {
    exclusionReasons.push(`${excludedWorkspaceMismatchCount} unrelated workspace lead(s) excluded`);
  }
  if (excludedClientMismatchCount > 0) {
    exclusionReasons.push(`${excludedClientMismatchCount} other-client lead(s) excluded`);
  }
  if (duplicatesRemovedCount > 0) {
    exclusionReasons.push(`${duplicatesRemovedCount} duplicate record(s) removed`);
  }

  return {
    eligibleLeads,
    totalInputCount: Array.isArray(leads) ? leads.length : 0,
    excludedOldCrmCount,
    excludedMockCount,
    excludedWorkspaceMismatchCount,
    excludedClientMismatchCount,
    duplicatesRemovedCount,
    exclusionReasons
  };
}
