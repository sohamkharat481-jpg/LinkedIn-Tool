import { supabase } from './supabase';
import { dbService } from './storage';
import {
  Client,
  LeadRecord,
  LeadStatus,
  SearchHistoryRecord,
  RawLead,
  LeadFilter,
  InstagramVerificationStatus,
  GoogleIntegration,
  ExportHistoryRecord,
  Organization,
  Workspace,
  WorkspacePreferences,
  WorkspacePlanUsage,
  PlanTierId,
  PlanLimits,
  SupportConfig,
  FollowUpStatus
} from '../types';
import { apiUrl } from './apiClient';
import { getAuthToken } from './auth';
import { normalizeLeadRecord } from './leadNormalizer';

export type LeadPersistenceStatus = 'confirmed' | 'partial' | 'pending' | 'failed';

export interface SaveLeadsOptions {
  searchId?: string;
  strictQualification?: boolean;
}

export interface SaveLeadsResponse {
  success?: boolean;
  qualifiedCandidatesCount?: number;
  added: number;
  savedCount: number;
  insertedLeadsCount?: number;
  linkedClientLeadsCount?: number;
  readbackVerifiedCount?: number;
  duplicatesSkipped: number;
  unqualifiedRejected: number;
  dbInsertFailures: number;
  leads?: LeadRecord[];
  failures?: Array<{ leadName: string; profileUrl?: string; error: string }>;
  rejectedDetails?: Array<{ leadName: string; profileUrl?: string; reason: string }>;
  persistenceStatus: LeadPersistenceStatus;
  persistenceMessage: string;
  error?: string;
}

export interface OrphanLeadPreviewItem {
  id: string;
  companyName: string;
  fullName: string;
  profileUrl: string;
  businessEmail?: string;
  businessPhone?: string;
  businessWebsite?: string;
  instagramUsername?: string;
  instagramProfileUrl?: string;
  createdAt?: string;
  qualified: boolean;
  duplicateInTargetClient?: boolean;
  rejectionReason?: string;
}

export interface ScanOrphanedLeadsResponse {
  success: boolean;
  workspaceId: string;
  clientId?: string;
  scannedTotal: number;
  alreadyLinkedCount: number;
  orphanedFoundCount: number;
  qualifiedOrphansCount: number;
  unqualifiedOrphansCount: number;
  duplicatesInTargetClientCount: number;
  orphans: OrphanLeadPreviewItem[];
  rejectedDetails: Array<{ leadName: string; profileUrl?: string; reason: string }>;
  error?: string;
}

export interface RecoverOrphanedLeadsResponse {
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
  failures: Array<{ leadName: string; profileUrl?: string; error: string }>;
  rejectedDetails: Array<{ leadName: string; profileUrl?: string; reason: string }>;
  persistenceStatus: LeadPersistenceStatus;
  persistenceMessage: string;
  error?: string;
}

async function callDataApi<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<{ success: boolean; data?: T; status: number; error?: string }> {
  try {
    const url = apiUrl(endpoint);
    const token = await getAuthToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options.headers as Record<string, string>) || {})
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(url, {
      ...options,
      headers
    });

    const resJson = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        success: false,
        status: res.status,
        data: resJson as T,
        error: resJson.error || resJson.persistenceMessage || `API returned status ${res.status}`
      };
    }
    return {
      success: true,
      status: res.status,
      data: resJson as T
    };
  } catch (err: any) {
    return {
      success: false,
      status: 0,
      error: err.message || 'Network request failed'
    };
  }
}

export const resolveAuthToken = async (): Promise<string | null> => {
    return getAuthToken();
};

export class SupabaseDataService {
  /**
   * Helper to expose the auth token for external services.
   */
  static async resolveAuthToken(): Promise<string | null> {
    return getAuthToken();
  }

  /**
   * Onboard user and resolve organization context
   */
  static async onboardUser(): Promise<{ onboarded: boolean; organization: Organization; workspaces: Workspace[] }> {
    const res = await callDataApi<{ onboarded: boolean; organization: Organization; workspaces: Workspace[] }>(
        '/api/onboard',
        { method: 'POST' }
    );
    if (!res.success || !res.data) throw new Error(res.error || 'Onboarding failed');
    return res.data;
  }

  static async getWorkspaces(): Promise<Workspace[]> {
    const apiRes = await callDataApi<{ workspaces: Workspace[] }>('/api/workspaces');
    if (apiRes.success && Array.isArray(apiRes.data?.workspaces)) {
      return apiRes.data.workspaces;
    }
    if (process.env.NODE_ENV === 'test') {
      return dbService.getWorkspaces();
    }
    throw new Error(apiRes.error || 'Failed to fetch workspaces.');
  }

  static async createWorkspace(name: string, description = ''): Promise<Workspace> {
    if (!name || !name.trim()) throw new Error('Workspace name is required.');
    const apiRes = await callDataApi<{ workspace: Workspace }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim(), description: description.trim() })
    });
    if (apiRes.success && apiRes.data?.workspace) return apiRes.data.workspace;
    if (process.env.NODE_ENV === 'test') {
      return dbService.createWorkspace('', name.trim(), description.trim());
    }
    throw new Error(apiRes.error || 'Failed to create workspace.');
  }

  static async updateWorkspace(
    workspaceId: string,
    updates: {
      name?: string;
      description?: string;
      agencyName?: string;
      industry?: string;
      preferences?: Partial<WorkspacePreferences>;
    }
  ): Promise<Workspace> {
    const apiRes = await callDataApi<{ workspace: Workspace }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(updates)
      }
    );
    if (apiRes.success && apiRes.data?.workspace) return apiRes.data.workspace;
    throw new Error(apiRes.error || 'Failed to update workspace.');
  }

  static async getWorkspacePreferences(workspaceId: string): Promise<WorkspacePreferences> {
    const localKey = `llf_ws_prefs_${workspaceId}`;
    let localPrefs: WorkspacePreferences = {};
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(localKey);
        if (raw) localPrefs = JSON.parse(raw);
      } catch {}
    }
    const apiRes = await callDataApi<{ preferences: WorkspacePreferences }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/preferences`
    );
    if (apiRes.success && apiRes.data?.preferences) {
      return { ...localPrefs, ...apiRes.data.preferences };
    }
    return localPrefs;
  }

  static async saveWorkspacePreferences(
    workspaceId: string,
    prefs: Partial<WorkspacePreferences>
  ): Promise<WorkspacePreferences> {
    const localKey = `llf_ws_prefs_${workspaceId}`;
    let existing: WorkspacePreferences = {};
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(localKey);
        if (raw) existing = JSON.parse(raw);
      } catch {}
    }
    const merged: WorkspacePreferences = {
      ...existing,
      ...prefs,
      onboardingUpdatedAt: new Date().toISOString()
    };
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(localKey, JSON.stringify(merged));
      } catch {}
    }
    const apiRes = await callDataApi<{ preferences: WorkspacePreferences }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/preferences`,
      {
        method: 'PUT',
        body: JSON.stringify(merged)
      }
    );
    if (apiRes.success && apiRes.data?.preferences) {
      return { ...merged, ...apiRes.data.preferences };
    }
    return merged;
  }

  static async getWorkspacePlanUsage(workspaceId: string): Promise<WorkspacePlanUsage | null> {
    const apiRes = await callDataApi<{ plan: WorkspacePlanUsage }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/plan`
    );
    return apiRes.success && apiRes.data?.plan ? apiRes.data.plan : null;
  }

  static async updateWorkspacePlan(
    workspaceId: string,
    tier: PlanTierId,
    customLimits?: Partial<PlanLimits>
  ): Promise<WorkspacePlanUsage> {
    const apiRes = await callDataApi<{ plan: WorkspacePlanUsage }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/plan`,
      {
        method: 'PUT',
        body: JSON.stringify({ tier, customLimits })
      }
    );
    if (apiRes.success && apiRes.data?.plan) return apiRes.data.plan;
    throw new Error(apiRes.error || 'Failed to update workspace plan.');
  }

  static async getSupportConfig(): Promise<SupportConfig> {
    const apiRes = await callDataApi<SupportConfig>('/api/support-config');
    if (apiRes.success && apiRes.data) return apiRes.data;
    return {
      supportEmail: '',
      supportPortalUrl: '',
      documentationUrl: '',
      supportHours: 'Monday–Friday, 9:00 AM – 6:00 PM',
      organizationName: 'LinkedIn Lead Finder Support'
    };
  }

  /**
   * Fetch all clients for the given workspace.
   */
  static async getClients(workspaceId: string): Promise<Client[]> {
    if (!workspaceId) return [];
    const apiRes = await callDataApi<{ clients: Client[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/clients`
    );
    if (apiRes.success && Array.isArray(apiRes.data?.clients)) {
      return apiRes.data.clients;
    }
    if (process.env.NODE_ENV === 'test') {
      return dbService.getClients(workspaceId);
    }
    throw new Error(apiRes.error || 'Failed to fetch clients.');
  }

  /**
   * Create a new client record.
   */
  static async createClient(
    workspaceId: string,
    name: string,
    niche: string,
    notes: string
  ): Promise<Client> {
    if (!workspaceId || !workspaceId.trim()) {
      throw new Error('Workspace ID is required.');
    }
    if (!name || !name.trim()) {
      throw new Error('Client name is required.');
    }
    if (!niche || !niche.trim()) {
      throw new Error('Business / Niche is required.');
    }
    const apiRes = await callDataApi<{ client: Client }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/clients`,
      {
        method: 'POST',
        body: JSON.stringify({ name, niche, notes })
      }
    );
    if (apiRes.success && apiRes.data?.client) return apiRes.data.client;
    if (process.env.NODE_ENV === 'test') {
      return dbService.addClient(workspaceId, name, niche, notes);
    }
    throw new Error(apiRes.error || 'Failed to create client.');
  }

  /**
   * Update client details.
   */
  static async updateClient(
    workspaceId: string,
    clientId: string,
    updates: { name?: string; niche?: string; notes?: string }
  ): Promise<Client> {
    const apiRes = await callDataApi<{ client: Client }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/clients/${encodeURIComponent(clientId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(updates)
      }
    );
    if (apiRes.success && apiRes.data?.client) return apiRes.data.client;
    if (process.env.NODE_ENV === 'test') {
      return dbService.updateClient(workspaceId, clientId, updates);
    }
    throw new Error(apiRes.error || 'Failed to update client.');
  }

  /**
   * Delete client.
   */
  static async deleteClient(workspaceId: string, clientId: string): Promise<void> {
    const apiRes = await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/clients/${encodeURIComponent(clientId)}`,
      { method: 'DELETE' }
    );
    if (apiRes.success) return;
    if (process.env.NODE_ENV === 'test') {
      dbService.deleteClient(workspaceId, clientId);
      return;
    }
    throw new Error(apiRes.error || 'Failed to delete client.');
  }

  /**
   * Retrieve all leads.
   */
  static async getAllLeads(workspaceId: string, clientId?: string): Promise<LeadRecord[]> {
    if (!workspaceId) return [];
    const apiRes = await callDataApi<{ leads: LeadRecord[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ''}`
    );
    if (apiRes.success && Array.isArray(apiRes.data?.leads)) {
      return apiRes.data.leads.map((l) =>
        normalizeLeadRecord(l, clientId ? { workspaceId, clientId } : { workspaceId })
      );
    }
    if (process.env.NODE_ENV === 'test') {
      const leads = clientId ? dbService.getLeadsForClient(workspaceId, clientId) : dbService.getAllLeads(workspaceId);
      return leads.map((l) =>
        normalizeLeadRecord(l, clientId ? { workspaceId, clientId } : { workspaceId })
      );
    }
    throw new Error(apiRes.error || 'Failed to fetch leads.');
  }

  /**
   * Save newly discovered qualified leads with strict verification & readback counters.
   */
  static async saveLeadsForClient(
    workspaceId: string,
    clientId: string,
    newLeads: LeadRecord[],
    searchIdOrOptions?: string | SaveLeadsOptions
  ): Promise<SaveLeadsResponse> {
    const opts: SaveLeadsOptions =
      typeof searchIdOrOptions === 'string'
        ? { searchId: searchIdOrOptions }
        : (searchIdOrOptions || {});

    const apiRes = await callDataApi<SaveLeadsResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads`,
      {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          leads: newLeads,
          searchId: opts.searchId,
          strictQualification: opts.strictQualification
        })
      }
    );

    if (!apiRes.success) {
      if (apiRes.data && apiRes.data.persistenceStatus === 'failed') {
        return {
          ...apiRes.data,
          success: false,
          qualifiedCandidatesCount: apiRes.data.qualifiedCandidatesCount ?? 0,
          added: apiRes.data.added ?? 0,
          savedCount: apiRes.data.savedCount ?? 0,
          insertedLeadsCount: apiRes.data.insertedLeadsCount ?? 0,
          linkedClientLeadsCount: apiRes.data.linkedClientLeadsCount ?? 0,
          readbackVerifiedCount: apiRes.data.readbackVerifiedCount ?? 0,
          duplicatesSkipped: apiRes.data.duplicatesSkipped ?? 0,
          unqualifiedRejected: apiRes.data.unqualifiedRejected ?? 0,
          dbInsertFailures: apiRes.data.dbInsertFailures ?? newLeads.length,
          leads: [],
          failures: apiRes.data.failures || [{ leadName: 'Database', error: apiRes.error || 'Failed to save leads.' }],
          persistenceStatus: 'failed',
          persistenceMessage: apiRes.data.persistenceMessage || apiRes.error || 'Failed to save leads.'
        };
      }
      throw new Error(apiRes.error || 'Failed to save leads.');
    }

    const payload = apiRes.data!;
    const resolvedSaved = payload.readbackVerifiedCount ?? payload.savedCount ?? payload.added ?? (payload.leads?.length || 0);
    return {
      ...payload,
      qualifiedCandidatesCount: payload.qualifiedCandidatesCount ?? resolvedSaved,
      savedCount: resolvedSaved,
      added: resolvedSaved,
      insertedLeadsCount: payload.insertedLeadsCount ?? resolvedSaved,
      linkedClientLeadsCount: payload.linkedClientLeadsCount ?? (clientId ? resolvedSaved : 0),
      readbackVerifiedCount: payload.readbackVerifiedCount ?? resolvedSaved,
      duplicatesSkipped: payload.duplicatesSkipped ?? 0,
      unqualifiedRejected: payload.unqualifiedRejected ?? 0,
      dbInsertFailures: payload.dbInsertFailures ?? 0,
      persistenceStatus: payload.persistenceStatus || 'confirmed',
      persistenceMessage: payload.persistenceMessage || `Saved ${resolvedSaved} lead(s).`,
      leads: Array.isArray(payload.leads)
        ? payload.leads.map((l) => normalizeLeadRecord(l, { workspaceId, clientId }))
        : undefined
    };
  }

  /**
   * Scans Supabase public.leads for authenticated workspace records missing a client_leads link.
   */
  static async scanOrphanedLeads(
    workspaceId: string,
    clientId?: string
  ): Promise<ScanOrphanedLeadsResponse> {
    if (!workspaceId) throw new Error('Workspace ID is required.');
    const params = new URLSearchParams();
    if (clientId) params.set('clientId', clientId);
    const qs = params.toString();
    const apiRes = await callDataApi<ScanOrphanedLeadsResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/orphans${qs ? `?${qs}` : ''}`
    );
    if (!apiRes.success || !apiRes.data) {
      throw new Error(apiRes.error || 'Failed to scan orphaned workspace leads.');
    }
    return apiRes.data;
  }

  /**
   * Links qualified orphaned leads in Supabase public.leads to a target workspace client via client_leads,
   * performing strict qualification & readback verification.
   */
  static async recoverOrphanedLeads(
    workspaceId: string,
    clientId: string,
    options?: {
      leadIds?: string[];
    }
  ): Promise<RecoverOrphanedLeadsResponse> {
    if (!workspaceId) throw new Error('Workspace ID is required.');
    if (!clientId) throw new Error('Target client ID is required for recovery.');

    const apiRes = await callDataApi<RecoverOrphanedLeadsResponse>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/recover`,
      {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          leadIds: options?.leadIds,
          strictQualification: true
        })
      }
    );

    if (!apiRes.success) {
      if (apiRes.data && apiRes.data.persistenceStatus === 'failed') {
        return {
          ...apiRes.data,
          success: false,
          recoveredCount: apiRes.data.recoveredCount ?? 0,
          savedCount: apiRes.data.savedCount ?? 0,
          added: apiRes.data.added ?? 0,
          readbackVerifiedCount: apiRes.data.readbackVerifiedCount ?? 0,
          leads: [],
          persistenceStatus: 'failed'
        };
      }
      throw new Error(apiRes.error || 'Failed to recover orphaned leads.');
    }

    const payload = apiRes.data!;
    return {
      ...payload,
      leads: Array.isArray(payload.leads)
        ? payload.leads.map((l) => normalizeLeadRecord(l, { workspaceId, clientId }))
        : []
    };
  }

  /**
   * Update individual lead status.
   */
  static async updateLeadStatus(workspaceId: string, leadId: string, status: LeadStatus, clientId?: string): Promise<void> {
    const apiRes = await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/${encodeURIComponent(leadId)}/status`,
      { method: 'PATCH', body: JSON.stringify({ status, clientId }) }
    );
    if (!apiRes.success) throw new Error(apiRes.error || 'Failed to update lead status.');
  }

  /**
   * Update lead notes.
   */
  static async updateLeadNotes(workspaceId: string, leadId: string, notes: string, clientId?: string): Promise<void> {
    const apiRes = await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/${encodeURIComponent(leadId)}/notes`,
      { method: 'PATCH', body: JSON.stringify({ notes, clientId }) }
    );
    if (!apiRes.success) throw new Error(apiRes.error || 'Failed to update lead notes.');
  }

  static async assignLeadToClient(
    workspaceId: string,
    leadId: string,
    targetClientId: string,
    sourceClientId?: string
  ): Promise<void> {
    const apiRes = await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/${encodeURIComponent(leadId)}/client`,
      {
        method: 'PATCH',
        body: JSON.stringify({ targetClientId, sourceClientId })
      }
    );
    if (!apiRes.success) throw new Error(apiRes.error || 'Failed to reassign lead to client.');
  }

  static async updateLeadFollowUp(
    workspaceId: string,
    leadId: string,
    followUpStatus: FollowUpStatus,
    followUpDate?: string,
    clientId?: string
  ): Promise<void> {
    const apiRes = await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/${encodeURIComponent(leadId)}/followup`,
      {
        method: 'PATCH',
        body: JSON.stringify({ followUpStatus, followUpDate, clientId })
      }
    );
    if (!apiRes.success) throw new Error(apiRes.error || 'Failed to update follow-up status.');
  }

  /**
   * Update lead Instagram and contact enrichment information (returns persisted LeadRecord from DB).
   */
  static async updateLeadInstagram(
    workspaceId: string,
    leadId: string,
    instagramData: any
  ): Promise<LeadRecord | undefined> {
    const apiRes = await callDataApi<{ success: boolean; lead?: LeadRecord }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/${encodeURIComponent(leadId)}/enrichment`,
      { method: 'PATCH', body: JSON.stringify({ enrichmentData: instagramData }) }
    );
    if (!apiRes.success) throw new Error(apiRes.error || 'Failed to update lead enrichment data.');
    return apiRes.data?.lead ? normalizeLeadRecord(apiRes.data.lead, { workspaceId }) : undefined;
  }

  static async updateLeadEnrichment(
    workspaceId: string,
    leadId: string,
    enrichmentData: any
  ): Promise<LeadRecord | undefined> {
    return this.updateLeadInstagram(workspaceId, leadId, enrichmentData);
  }

  /**
   * Enriches selected workspace leads (contact info + Instagram + Wikidata) and persists to Supabase.
   */
  static async enrichWorkspaceLeads(
    workspaceId: string,
    leadIds?: string[],
    clientId?: string
  ): Promise<{
    processed: number;
    updatedCount: number;
    leads: LeadRecord[];
    failures: Array<{ leadId: string; error: string }>;
  }> {
    const apiRes = await callDataApi<{
      success: boolean;
      processed: number;
      updatedCount: number;
      leads: LeadRecord[];
      failures: Array<{ leadId: string; error: string }>;
    }>(`/api/workspaces/${encodeURIComponent(workspaceId)}/leads/enrich`, {
      method: 'POST',
      headers: clientId ? { 'x-client-id': clientId } : undefined,
      body: JSON.stringify({ leadIds, ...(clientId ? { clientId } : {}) })
    });
    if (!apiRes.success || !apiRes.data) {
      throw new Error(apiRes.error || 'Failed to enrich workspace leads.');
    }
    return {
      processed: apiRes.data.processed || 0,
      updatedCount: apiRes.data.updatedCount || 0,
      leads: (apiRes.data.leads || []).map((l) => normalizeLeadRecord(l, { workspaceId })),
      failures: apiRes.data.failures || []
    };
  }

  /**
   * Delete selected leads.
   */
  static async deleteSelectedLeads(workspaceId: string, leadIds: string[]): Promise<void> {
    const apiRes = await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/leads/delete-selected`,
      { method: 'POST', body: JSON.stringify({ leadIds }) }
    );
    if (!apiRes.success) throw new Error(apiRes.error || 'Failed to delete leads.');
  }

  /**
   * Fetch searches history with robust camelCase normalization.
   */
  static async getSearches(workspaceId: string): Promise<SearchHistoryRecord[]> {
    const apiRes = await callDataApi<{ searches: any[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/searches`
    );
    const rawList = apiRes.data?.searches;
    if (Array.isArray(rawList)) {
      return rawList.map((s: any) => ({
        id: String(s.id || ''),
        organizationId: s.organizationId || s.organization_id || '',
        workspaceId: s.workspaceId || s.workspace_id || workspaceId,
        clientId: s.clientId || s.client_id || '',
        clientName: s.clientName || s.client_name || 'Client',
        searchDate: s.searchDate || s.created_at || new Date().toISOString(),
        filters: s.filters || {},
        candidatesFound: Number(s.candidatesFound ?? s.candidates_found ?? 0),
        validLeads: Number(s.validLeads ?? s.valid_leads ?? 0),
        duplicatesRemoved: Number(s.duplicatesRemoved ?? s.duplicates_removed ?? 0),
        finalLeadCount: Number(s.finalLeadCount ?? s.final_lead_count ?? 0),
        createdBy: s.createdBy || s.created_by_user_email || s.created_by || ''
      }));
    }
    if (process.env.NODE_ENV === 'test') {
      return dbService.getSearches(workspaceId);
    }
    return [];
  }

  /**
   * Save search history record with complete telemetry fields.
   */
  static async saveSearchRecord(
    workspaceId: string,
    clientId: string,
    clientName: string,
    filters: LeadFilter,
    candidatesFound: number,
    validLeads: number,
    duplicatesRemoved: number,
    finalLeadCount: number,
    createdBy: string,
    searchId?: string
  ): Promise<SearchHistoryRecord> {
    const apiRes = await callDataApi<{ search: any }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/searches`,
      {
        method: 'POST',
        body: JSON.stringify({
          searchId,
          clientId,
          client_id: clientId,
          clientName,
          client_name: clientName,
          filters,
          candidatesFound,
          candidates_found: candidatesFound,
          validLeads,
          valid_leads: validLeads,
          duplicatesRemoved,
          duplicates_removed: duplicatesRemoved,
          finalLeadCount,
          final_lead_count: finalLeadCount,
          createdBy,
          created_by_user_email: createdBy
        })
      }
    );
    if (apiRes.success && apiRes.data?.search) {
      const s = apiRes.data.search;
      return {
        id: String(s.id || ''),
        organizationId: s.organizationId || s.organization_id || '',
        workspaceId: s.workspaceId || s.workspace_id || workspaceId,
        clientId: s.clientId || s.client_id || clientId,
        clientName: s.clientName || s.client_name || clientName || 'Client',
        searchDate: s.searchDate || s.created_at || new Date().toISOString(),
        filters: s.filters || filters,
        candidatesFound: Number(s.candidatesFound ?? s.candidates_found ?? candidatesFound),
        validLeads: Number(s.validLeads ?? s.valid_leads ?? validLeads),
        duplicatesRemoved: Number(s.duplicatesRemoved ?? s.duplicates_removed ?? duplicatesRemoved),
        finalLeadCount: Number(s.finalLeadCount ?? s.final_lead_count ?? finalLeadCount),
        createdBy: s.createdBy || s.created_by_user_email || createdBy
      };
    }
    if (process.env.NODE_ENV === 'test') {
      return dbService.saveSearchRecord(
        '',
        workspaceId,
        clientId,
        clientName,
        filters,
        candidatesFound,
        validLeads,
        duplicatesRemoved,
        finalLeadCount,
        createdBy,
        searchId
      );
    }
    throw new Error(apiRes.error || 'Failed to save search history.');
  }

  /**
   * Fetch Google Sheets integration details.
   */
  static async getGoogleIntegration(workspaceId: string, clientId: string): Promise<GoogleIntegration | undefined> {
    const apiRes = await callDataApi<{ integration?: GoogleIntegration }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/google-integrations?clientId=${encodeURIComponent(clientId)}`
    );
    return apiRes.data?.integration;
  }

  /**
   * Persist Google Sheets integration details.
   */
  static async saveGoogleIntegration(workspaceId: string, integration: GoogleIntegration): Promise<void> {
    await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/google-integrations`,
      { method: 'POST', body: JSON.stringify(integration) }
    );
  }

  /**
   * Fetch Google Sheets export history.
   */
  static async getExportHistory(workspaceId: string, clientId?: string): Promise<ExportHistoryRecord[]> {
    const apiRes = await callDataApi<{ history?: ExportHistoryRecord[] }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/export-history${clientId ? `?clientId=${encodeURIComponent(clientId)}` : ''}`
    );
    return apiRes.data?.history || [];
  }

  /**
   * Persist Google Sheets export history record.
   */
  static async saveExportHistory(workspaceId: string, record: ExportHistoryRecord): Promise<void> {
    await callDataApi(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/export-history`,
      { method: 'POST', body: JSON.stringify(record) }
    );
  }

  /**
   * Fetch all team members for an organization.
   */
  static async getTeamMembers(orgId: string): Promise<any[]> {
    const apiRes = await callDataApi<{ members: any[] }>(
      `/api/organizations/${encodeURIComponent(orgId)}/members`
    );
    return apiRes.data?.members || [];
  }

  /**
   * Fetch all pending invitations for an organization.
   */
  static async getTeamInvitations(orgId: string): Promise<any[]> {
    const apiRes = await callDataApi<{ invitations: any[] }>(
      `/api/organizations/${encodeURIComponent(orgId)}/invitations`
    );
    return apiRes.data?.invitations || [];
  }

  /**
   * Invite a new member to the team.
   */
  static async inviteTeamMember(orgId: string, email: string, role: string): Promise<any> {
    const apiRes = await callDataApi<{ invitation: any }>(
      `/api/organizations/${encodeURIComponent(orgId)}/invitations`,
      {
        method: 'POST',
        body: JSON.stringify({ email, role })
      }
    );
    if (apiRes.success && apiRes.data?.invitation) return apiRes.data.invitation;
    throw new Error(apiRes.error || 'Failed to send invitation.');
  }

  /**
   * Revoke a pending invitation.
   */
  static async revokeInvitation(orgId: string, invId: string): Promise<void> {
    const apiRes = await callDataApi(
      `/api/organizations/${encodeURIComponent(orgId)}/invitations/${encodeURIComponent(invId)}`,
      { method: 'DELETE' }
    );
    if (!apiRes.success) throw new Error(apiRes.error || 'Failed to revoke invitation.');
  }

  static generateUuid(): string {
    return crypto.randomUUID();
  }
}
