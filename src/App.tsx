import React, { useState, useEffect, useRef } from 'react';
import {
  Client,
  ExportSelectionMode,
  LeadFilter,
  LeadRecord,
  RawLead,
  SearchHistoryRecord,
  Workspace,
  ProviderStatusInfo,
  LeadProviderConfig
} from './types';
import { normalizeLeadRecord } from './services/leadNormalizer';
import { SupabaseDataService } from './services/supabaseDataService';
import { 
    supabaseSignOut,
    googleSheetsAuthorize,
    googleSignOut,
    getPersistentGoogleToken,
    getAuthToken
} from './services/auth';
import { RefreshCw } from 'lucide-react';
import { supabase } from './services/supabase';
import { useAuthStartup } from './hooks/useAuthStartup';
import { apiUrl } from './services/apiClient';
import { authenticatedFetch } from './services/apiClient';

import { ErrorBoundary } from './components/ErrorBoundary';
import { TopBar } from './components/TopBar';
import { Sidebar, NavTab } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { ClientManagementView } from './components/ClientManagementView';
import { LeadFinderView } from './components/LeadFinderView';
import { SearchHistoryView } from './components/SearchHistoryView';
import { SettingsView } from './components/SettingsView';
import { GoogleSheetsExportModal } from './components/GoogleSheetsExportModal';
import { AuthPage } from './components/AuthPage';
import { TeamManagementView } from './components/TeamManagementView';
import { PrivacyPolicyView } from './components/PrivacyPolicyView';
import { TermsOfServiceView } from './components/TermsOfServiceView';

export function normalizePath(rawPath: string): string {
  if (!rawPath) return '/';
  const base = rawPath.split('?')[0].split('#')[0];
  const trimmed = base.toLowerCase().replace(/\/+$/, '');
  return trimmed || '/';
}

export default function App() {
  const startup = useAuthStartup();

  const [currentPath, setCurrentPath] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.pathname + window.location.search : '/'
  );

  useEffect(() => {
    const handleLocationChange = () => {
      if (typeof window !== 'undefined') setCurrentPath(window.location.pathname + window.location.search);
    };
    window.addEventListener('popstate', handleLocationChange);
    return () => window.removeEventListener('popstate', handleLocationChange);
  }, []);

  const navigateTo = (path: string) => {
    if (typeof window !== 'undefined') {
      window.history.pushState({}, '', path);
      setCurrentPath(path);
    }
  };

  // Auth State
  const user = startup.user;
  const organization = startup.organization;
  const workspaces = startup.workspaces;
  const [selectedWorkspace, setSelectedWorkspace] = useState<Workspace | null>(null);
  const activeWorkspace = selectedWorkspace || startup.activeWorkspace;
  const isAuthLoading = startup.state === 'INITIALIZING' || startup.state === 'AUTHENTICATING' || startup.state === 'RESOLVING_ORGANIZATION' || startup.state === 'RESOLVING_WORKSPACE';
  
  // Data State
  const [activeTab, setActiveTab] = useState<NavTab>('finder');
  const [clients, setClients] = useState<Client[]>([]);
  const [activeClient, setActiveClient] = useState<Client | null>(null);
  const [allLeads, setAllLeads] = useState<LeadRecord[]>([]);
  const [allSearches, setAllSearches] = useState<SearchHistoryRecord[]>([]);
  const [isLoadingData, setIsLoadingData] = useState<boolean>(false);
  const [dataError, setDataError] = useState<string | null>(null);

  // Google Integration State
  const [isGoogleConnected, setIsGoogleConnected] = useState<boolean>(false);
  const [isConnectingSheets, setIsConnectingSheets] = useState(false);

  useEffect(() => {
    const checkGoogleStatus = async () => {
      if (user) {
        const token = await getPersistentGoogleToken();
        setIsGoogleConnected(!!token);
      }
    };
    checkGoogleStatus();
  }, [user]);

  // Provider State: SalesPilot Maps API is the primary business discovery provider
  const [providerConfig, setProviderConfig] = useState<LeadProviderConfig>({
    providerType: 'salespilot-maps'
  });
  const [providerStatus, setProviderStatus] = useState<ProviderStatusInfo>({
    configured: true,
    providerName: 'SalesPilot Maps API',
    status: 'Connected',
    message: 'Primary business discovery provider active and ready.',
    isMock: false,
    endpointStatus: 'OK',
    authStatus: 'API Key Configured',
    lastSuccessfulRequest: 'None',
    lastError: 'None',
    responseTimeMs: 0,
    isExternal: true
  });

  const refreshProviderStatus = async (overrideType?: LeadProviderConfig['providerType']) => {
    const activeType = overrideType || providerConfig.providerType;
    if (activeType === 'salespilot-maps') {
      try {
        const res = await fetch(apiUrl('/api/salespilot-maps/diagnostics'));
        const diag = res.ok ? await res.json() : null;
        if (diag && diag.providerName) {
          setProviderStatus((prev) => ({
            ...prev,
            configured: Boolean(diag.endpointConfigured),
            providerName: diag.providerName,
            status:
              diag.connectionStatus === 'Connected'
                ? 'Connected'
                : diag.connectionStatus === 'Not Configured'
                ? 'Not Configured'
                : 'Error',
            endpointStatus: diag.endpointConfigured ? 'OK' : 'Not Configured',
            authStatus: diag.authStatus || prev.authStatus,
            responseTimeMs: diag.lastResponseTimeMs || 0,
            lastError: diag.lastError || 'None',
            lastSuccessfulRequest: diag.lastSuccessTimestamp || 'None',
            message: diag.endpointConfigured
              ? `Connected to ${diag.endpointOrigin || 'SalesPilot Maps API'}`
              : 'SalesPilot Maps endpoint not configured'
          }));
        }
      } catch (err) {
        console.warn('[Provider Diagnostic] Failed to query SalesPilot Maps status:', err);
      }
      return;
    }

    try {
      const res = await fetch(apiUrl('/api/provider-status'));
      const statusData = res.ok ? await res.json() : null;
      if (statusData && statusData.providerName) {
        setProviderStatus(statusData);
      }
    } catch (err) {
      console.warn('[Provider Diagnostic] Failed to query Wikidata status:', err);
    }
  };

  useEffect(() => {
    refreshProviderStatus(providerConfig.providerType);
  }, [providerConfig.providerType]);

  // Modal & Strict Export Session Tracking State
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportLeads, setExportLeads] = useState<LeadRecord[]>([]);
  const [exportInitialMode, setExportInitialMode] = useState<ExportSelectionMode>('current_generated');
  const [currentGenerationBatchId, setCurrentGenerationBatchId] = useState<string | null>(null);
  const [currentGeneratedLeads, setCurrentGeneratedLeads] = useState<LeadRecord[]>([]);
  const [customizedLeadIds, setCustomizedLeadIds] = useState<string[]>([]);
  const [lastExportedSheetByClient, setLastExportedSheetByClient] = useState<Record<string, string>>({});
  const [leadSessionMeta, setLeadSessionMeta] = useState<
    Record<string, { generationBatchId?: string; createdAt?: string; customizedAt?: string; exportEligible?: boolean }>
  >({});
  const leadSessionMetaRef = useRef(leadSessionMeta);

  const mergeSessionMeta = (
    leads: LeadRecord[],
    metaMap: Record<string, { generationBatchId?: string; createdAt?: string; customizedAt?: string; exportEligible?: boolean }>
  ): LeadRecord[] => {
    return leads.map((l) => {
      const meta = (l.id && metaMap[l.id]) || (l.profileUrl && metaMap[l.profileUrl.toLowerCase()]);
      return meta ? { ...l, ...meta } : l;
    });
  };
  
  // Load workspace data when activeWorkspace changes
  useEffect(() => {
    if (activeWorkspace) {
        loadWorkspaceData(activeWorkspace.id);
    }
  }, [activeWorkspace?.id]);

  // Clean up /auth/callback URL path
  useEffect(() => {
    if (startup.state === 'READY' && typeof window !== 'undefined' && window.location.pathname.startsWith('/auth/callback')) {
      window.history.replaceState({}, '', '/');
      setCurrentPath('/');
    }
  }, [startup.state]);

  const loadWorkspaceData = async (
    wsId: string,
    overrideMeta?: Record<string, { generationBatchId?: string; createdAt?: string; customizedAt?: string; exportEligible?: boolean }>
  ) => {
    setIsLoadingData(true);
    setDataError(null);
    try {
      const [cList, leads, searches] = await Promise.all([
        SupabaseDataService.getClients(wsId),
        SupabaseDataService.getAllLeads(wsId),
        SupabaseDataService.getSearches(wsId)
      ]);
      const metaToMerge = overrideMeta || leadSessionMetaRef.current;
      setClients(cList);
      setAllLeads(mergeSessionMeta(leads, metaToMerge));
      setAllSearches(searches);
      if (cList.length > 0 && !activeClient) setActiveClient(cList[0]);
    } catch (err: any) {
      setDataError(err.message);
    } finally {
      setIsLoadingData(false);
    }
  };

  const handleSignOut = async () => {
    await supabaseSignOut();
    navigateTo('/');
  };

  const handleSelectWorkspace = (wsId: string) => {
    const ws = workspaces.find(w => w.id === wsId);
    if (ws) {
      setSelectedWorkspace(ws);
      loadWorkspaceData(wsId);
    }
  };

  const handleSelectClient = (clientId: string) => {
      const client = clients.find(c => c.id === clientId) || null;
      setActiveClient(client);
  };

  const handleCreateClient = async (name: string, niche: string, notes: string) => {
    if (!activeWorkspace) return;
    try {
      const newClient = await SupabaseDataService.createClient(activeWorkspace.id, name, niche, notes);
      setClients(prev => [...prev, newClient]);
      setActiveClient(newClient);
    } catch (err: any) {
      setDataError(err.message);
    }
  };

  const recordGeneratedBatch = (
    rawLeads: any[],
    workspaceId: string,
    clientId: string
  ) => {
    const batchId = `batch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const nowIso = new Date().toISOString();
    const tagged = rawLeads.map((l) =>
      normalizeLeadRecord(l, {
        workspaceId,
        clientId,
        generationBatchId: batchId,
        createdAt: l?.createdAt || l?.dateAdded || nowIso,
        exportEligible: true
      })
    );
    const nextMeta = { ...leadSessionMetaRef.current };
    for (const lead of tagged) {
      const entry = {
        generationBatchId: batchId,
        createdAt: lead.createdAt || nowIso,
        exportEligible: Boolean(lead.id && lead.id.trim())
      };
      if (lead.id) nextMeta[lead.id] = { ...nextMeta[lead.id], ...entry };
      if (lead.profileUrl) nextMeta[lead.profileUrl.toLowerCase()] = { ...nextMeta[lead.profileUrl.toLowerCase()], ...entry };
    }
    leadSessionMetaRef.current = nextMeta;
    setLeadSessionMeta(nextMeta);
    setCurrentGenerationBatchId(batchId);
    setCurrentGeneratedLeads(tagged);
    return nextMeta;
  };

  const markLeadsCustomized = (leadIds: string[], updatedLeads?: LeadRecord[]) => {
    const nowIso = new Date().toISOString();
    setCustomizedLeadIds((prev) => Array.from(new Set([...prev, ...leadIds])));
    const nextMeta = { ...leadSessionMetaRef.current };
    for (const id of leadIds) {
      nextMeta[id] = { ...nextMeta[id], customizedAt: nowIso };
    }
    if (updatedLeads) {
      for (const ul of updatedLeads) {
        if (ul.profileUrl) {
          nextMeta[ul.profileUrl.toLowerCase()] = {
            ...nextMeta[ul.profileUrl.toLowerCase()],
            customizedAt: nowIso
          };
        }
      }
    }
    leadSessionMetaRef.current = nextMeta;
    setLeadSessionMeta(nextMeta);
    const updatedById = new Map((updatedLeads || []).map((l) => [l.id, l]));
    const idSet = new Set(leadIds);
    setCurrentGeneratedLeads((prev) =>
      prev.map((l) => (idSet.has(l.id) ? { ...l, ...(updatedById.get(l.id) || {}), customizedAt: nowIso } : l))
    );
    return nextMeta;
  };

  const handleExecuteSearch = async (filters: LeadFilter, targetClient: Client) => {
    if (!activeWorkspace) throw new Error('No active workspace');
    
    // Call the backend search API with authenticated workspace & client scope
    const response = await authenticatedFetch('/api/search-leads', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-workspace-id': activeWorkspace.id,
        'x-organization-id': activeWorkspace.organizationId || '',
        'x-client-id': targetClient.id
      },
      body: JSON.stringify({
        filters,
        workspaceId: activeWorkspace.id,
        organizationId: activeWorkspace.organizationId,
        clientId: targetClient.id
      })
    });
    
    if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Search failed');
    }
    
    const searchResult = await response.json();
    const leads = searchResult.leads || [];
    const candidatesFound = searchResult.metrics?.rawCandidatesCount ?? leads.length;

    let searchId: string | undefined;
    try {
      const savedSearch = await SupabaseDataService.saveSearchRecord(
        activeWorkspace.id,
        targetClient.id,
        targetClient.name,
        filters,
        candidatesFound,
        searchResult.metrics?.validRecordsCount ?? leads.length,
        searchResult.metrics?.totalDuplicatesRemoved ?? 0,
        leads.length,
        user?.email || 'user'
      );
      searchId = savedSearch?.id;
    } catch (e) {
      console.warn('[Search History] Failed to save search record:', e);
    }

    let persistedLeads: LeadRecord[] = [];
    let qualifiedCandidatesCount = 0;
    let leadsSaved = 0;
    let insertedLeadsCount = 0;
    let linkedClientLeadsCount = 0;
    let readbackVerifiedCount = 0;
    let duplicatesSkipped = 0;
    let unqualifiedRejected = 0;
    let dbInsertFailures = 0;
    let persistenceFailures: Array<{ leadName: string; profileUrl?: string; error: string }> = [];
    let persistenceStatus: 'confirmed' | 'partial' | 'failed' = 'confirmed';
    let persistenceMessage =
      candidatesFound > 0
        ? `0 of ${candidatesFound} candidates met all mandatory contact and follower criteria.`
        : 'No candidates matched the provided search filters.';

    let activeMeta = leadSessionMetaRef.current;

    if (leads.length > 0) {
      const hasFollowerFilter =
        filters.minInstagramFollowers !== undefined || filters.maxInstagramFollowers !== undefined;
      const saveRes = await SupabaseDataService.saveLeadsForClient(
        activeWorkspace.id,
        targetClient.id,
        leads,
        {
          searchId,
          minInstagramFollowers: filters.minInstagramFollowers,
          maxInstagramFollowers: filters.maxInstagramFollowers,
          followerFilterActive: hasFollowerFilter,
          strictQualification: true
        }
      );

      persistedLeads = saveRes.leads || [];
      qualifiedCandidatesCount = saveRes.qualifiedCandidatesCount ?? leads.length;
      readbackVerifiedCount = saveRes.readbackVerifiedCount ?? saveRes.savedCount ?? persistedLeads.length;
      insertedLeadsCount = saveRes.insertedLeadsCount ?? readbackVerifiedCount;
      linkedClientLeadsCount = saveRes.linkedClientLeadsCount ?? readbackVerifiedCount;
      leadsSaved = readbackVerifiedCount;
      duplicatesSkipped = saveRes.duplicatesSkipped ?? 0;
      unqualifiedRejected = saveRes.unqualifiedRejected ?? 0;
      dbInsertFailures = saveRes.dbInsertFailures ?? 0;
      persistenceFailures = saveRes.failures || [];
      persistenceStatus = saveRes.persistenceStatus === 'pending' ? 'partial' : saveRes.persistenceStatus;
      persistenceMessage = saveRes.persistenceMessage;

      if (persistedLeads.length > 0) {
        activeMeta = recordGeneratedBatch(persistedLeads, activeWorkspace.id, targetClient.id);
      } else {
        setCurrentGeneratedLeads([]);
        setCurrentGenerationBatchId(null);
      }
      if (saveRes.persistenceStatus === 'failed') {
        setDataError(saveRes.persistenceMessage);
      }
    } else {
      setCurrentGeneratedLeads([]);
      setCurrentGenerationBatchId(null);
    }

    await loadWorkspaceData(activeWorkspace.id, activeMeta);

    return { 
        uniqueLeads: persistedLeads, 
        candidatesFound, 
        duplicatesRemoved: searchResult.metrics?.totalDuplicatesRemoved ?? 0, 
        finalCount: persistedLeads.length, 
        qualifiedCandidatesCount,
        leadsSaved,
        insertedLeadsCount,
        linkedClientLeadsCount,
        readbackVerifiedCount,
        duplicatesSkipped,
        unqualifiedRejected,
        dbInsertFailures,
        persistenceFailures,
        persistenceStatus, 
        persistenceMessage,
        metrics: searchResult.metrics,
        exclusionBreakdown: searchResult.exclusionBreakdown,
        searchReport: searchResult.searchReport,
        perLeadDiagnostics: searchResult.perLeadDiagnostics
    };
  };

  const handleExecuteBusinessSearch = async (
    params: {
      niche: string;
      category?: string;
      country: string;
      state?: string;
      city?: string;
      radiusMeters?: number;
      maxResults?: number;
      enrichContacts?: boolean;
      minInstagramFollowers?: number;
      maxInstagramFollowers?: number;
    },
    targetClient: Client
  ) => {
    if (!activeWorkspace) throw new Error('No active workspace');

    const token = await getAuthToken();
    const response = await fetch(apiUrl('/api/salespilot-maps/search'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-workspace-id': activeWorkspace.id,
        'x-organization-id': activeWorkspace.organizationId || '',
        'x-client-id': targetClient.id,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        ...params,
        workspaceId: activeWorkspace.id,
        organizationId: activeWorkspace.organizationId,
        clientId: targetClient.id
      })
    });

    const payload = await response.json();
    if (!response.ok || !payload.success) {
      throw new Error(payload.error || 'SalesPilot Maps business discovery failed.');
    }

    const leads: RawLead[] = payload.leads || [];
    const candidatesFound = payload.metrics?.businessesRetrieved ?? leads.length;

    let searchId: string | undefined;
    try {
      const bizFilters: LeadFilter = {
        jobTitles: [params.niche],
        industry: params.category ? [params.category] : [],
        country: params.country,
        city: params.city,
        minInstagramFollowers: params.minInstagramFollowers,
        maxInstagramFollowers: params.maxInstagramFollowers,
        seniority: [],
        companySize: [],
        maxLeads: params.maxResults || 20
      };
      const savedSearch = await SupabaseDataService.saveSearchRecord(
        activeWorkspace.id,
        targetClient.id,
        targetClient.name,
        bizFilters,
        candidatesFound,
        payload.metrics?.validRecordsCount ?? leads.length,
        payload.metrics?.duplicatesRemoved ?? 0,
        leads.length,
        user?.email || 'user'
      );
      searchId = savedSearch?.id;
    } catch (e) {
      console.warn('[Search History] Failed to save business search record:', e);
    }

    let persistedLeads: LeadRecord[] = [];
    let qualifiedCandidatesCount = 0;
    let leadsSaved = 0;
    let insertedLeadsCount = 0;
    let linkedClientLeadsCount = 0;
    let readbackVerifiedCount = 0;
    let duplicatesSkipped = 0;
    let unqualifiedRejected = 0;
    let dbInsertFailures = 0;
    let persistenceFailures: Array<{ leadName: string; profileUrl?: string; error: string }> = [];
    let persistenceStatus: 'confirmed' | 'partial' | 'failed' = 'confirmed';
    let persistenceMessage =
      candidatesFound > 0
        ? `0 of ${candidatesFound} discovered businesses met all mandatory contact and follower criteria.`
        : 'No businesses matched the provided SalesPilot Maps query.';

    let activeMeta = leadSessionMetaRef.current;

    if (leads.length > 0) {
      const hasFollowerFilter =
        params.minInstagramFollowers !== undefined || params.maxInstagramFollowers !== undefined;
      const saveRes = await SupabaseDataService.saveLeadsForClient(
        activeWorkspace.id,
        targetClient.id,
        leads as LeadRecord[],
        {
          searchId,
          minInstagramFollowers: params.minInstagramFollowers,
          maxInstagramFollowers: params.maxInstagramFollowers,
          followerFilterActive: hasFollowerFilter,
          strictQualification: true
        }
      );

      persistedLeads = saveRes.leads || [];
      qualifiedCandidatesCount = saveRes.qualifiedCandidatesCount ?? leads.length;
      readbackVerifiedCount = saveRes.readbackVerifiedCount ?? saveRes.savedCount ?? persistedLeads.length;
      insertedLeadsCount = saveRes.insertedLeadsCount ?? readbackVerifiedCount;
      linkedClientLeadsCount = saveRes.linkedClientLeadsCount ?? readbackVerifiedCount;
      leadsSaved = readbackVerifiedCount;
      duplicatesSkipped = saveRes.duplicatesSkipped ?? 0;
      unqualifiedRejected = saveRes.unqualifiedRejected ?? 0;
      dbInsertFailures = saveRes.dbInsertFailures ?? 0;
      persistenceFailures = saveRes.failures || [];
      persistenceStatus = saveRes.persistenceStatus === 'pending' ? 'partial' : saveRes.persistenceStatus;
      persistenceMessage = saveRes.persistenceMessage;

      if (persistedLeads.length > 0) {
        activeMeta = recordGeneratedBatch(persistedLeads, activeWorkspace.id, targetClient.id);
      } else {
        setCurrentGeneratedLeads([]);
        setCurrentGenerationBatchId(null);
      }
      if (saveRes.persistenceStatus === 'failed') {
        setDataError(saveRes.persistenceMessage);
      }
    } else {
      setCurrentGeneratedLeads([]);
      setCurrentGenerationBatchId(null);
    }

    await loadWorkspaceData(activeWorkspace.id, activeMeta);

    return {
      uniqueLeads: persistedLeads,
      candidatesFound,
      duplicatesRemoved: payload.metrics?.duplicatesRemoved ?? 0,
      finalCount: persistedLeads.length,
      qualifiedCandidatesCount,
      leadsSaved,
      insertedLeadsCount,
      linkedClientLeadsCount,
      readbackVerifiedCount,
      duplicatesSkipped,
      unqualifiedRejected,
      dbInsertFailures,
      persistenceFailures,
      persistenceStatus,
      persistenceMessage,
      metrics: payload.metrics,
      exclusionBreakdown: payload.exclusionBreakdown,
      searchReport: payload.searchReport,
      perLeadDiagnostics: payload.perLeadDiagnostics,
      pipelineTrace: payload.pipelineTrace
    };
  };

  const handleExecuteUnifiedSearch = async (
    params: {
      industry?: string | string[];
      niche?: string;
      jobTitles?: string | string[];
      country: string;
      city?: string;
      companyName?: string;
      companySize?: string[];
      minInstagramFollowers?: number;
      maxInstagramFollowers?: number;
      maxLeads: number;
      keywords?: string;
    },
    targetClient: Client
  ) => {
    if (!activeWorkspace) throw new Error('No active workspace');

    const token = await getAuthToken();
    const response = await fetch(apiUrl('/api/leads/unified-search'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-workspace-id': activeWorkspace.id,
        'x-organization-id': activeWorkspace.organizationId || '',
        'x-client-id': targetClient.id,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        ...params,
        clientId: targetClient.id,
        workspaceId: activeWorkspace.id,
        organizationId: activeWorkspace.organizationId
      })
    });

    const payload = await response.json();
    if (!response.ok || !payload.success) {
      throw new Error(payload.error || 'Unified lead search failed.');
    }

    const leads: RawLead[] = payload.leads || [];
    const candidatesFound = payload.metrics?.totalDiscovered ?? leads.length;

    let searchId: string | undefined;
    try {
      const cleanTitles = Array.isArray(params.jobTitles) ? params.jobTitles : [params.jobTitles || ''];
      const cleanIndustries = Array.isArray(params.industry) ? params.industry : [params.industry || params.niche || ''];
      const savedSearch = await SupabaseDataService.saveSearchRecord(
        activeWorkspace.id,
        targetClient.id,
        targetClient.name,
        {
          jobTitles: cleanTitles.filter(Boolean),
          industry: cleanIndustries.filter(Boolean),
          country: params.country,
          city: params.city,
          companyName: params.companyName,
          minInstagramFollowers: params.minInstagramFollowers,
          maxInstagramFollowers: params.maxInstagramFollowers,
          companySize: (params.companySize as any) || [],
          seniority: [],
          maxLeads: params.maxLeads
        },
        candidatesFound,
        leads.length,
        payload.metrics?.duplicatesRemoved ?? 0,
        leads.length,
        user?.email || 'user'
      );
      searchId = savedSearch?.id;
    } catch (e) {
      console.warn('[Search History] Failed to save search record:', e);
    }

    let persistedLeads: LeadRecord[] = [];
    let qualifiedCandidatesCount = 0;
    let leadsSaved = 0;
    let insertedLeadsCount = 0;
    let linkedClientLeadsCount = 0;
    let readbackVerifiedCount = 0;
    let duplicatesSkipped = 0;
    let unqualifiedRejected = 0;
    let dbInsertFailures = 0;
    let persistenceFailures: Array<{ leadName: string; profileUrl?: string; error: string }> = [];
    let persistenceStatus: 'confirmed' | 'partial' | 'failed' = 'confirmed';
    let persistenceMessage =
      candidatesFound > 0
        ? `0 of ${candidatesFound} candidates met all mandatory contact and follower criteria.`
        : 'No candidates matched the provided search filters.';

    let activeMeta = leadSessionMetaRef.current;

    if (leads.length > 0) {
      const hasFollowerFilter =
        params.minInstagramFollowers !== undefined || params.maxInstagramFollowers !== undefined;
      const saveRes = await SupabaseDataService.saveLeadsForClient(
        activeWorkspace.id,
        targetClient.id,
        leads as LeadRecord[],
        {
          searchId,
          minInstagramFollowers: params.minInstagramFollowers,
          maxInstagramFollowers: params.maxInstagramFollowers,
          followerFilterActive: hasFollowerFilter,
          strictQualification: true
        }
      );

      persistedLeads = saveRes.leads || [];
      qualifiedCandidatesCount = saveRes.qualifiedCandidatesCount ?? leads.length;
      readbackVerifiedCount = saveRes.readbackVerifiedCount ?? saveRes.savedCount ?? persistedLeads.length;
      insertedLeadsCount = saveRes.insertedLeadsCount ?? readbackVerifiedCount;
      linkedClientLeadsCount = saveRes.linkedClientLeadsCount ?? readbackVerifiedCount;
      leadsSaved = readbackVerifiedCount;
      duplicatesSkipped = saveRes.duplicatesSkipped ?? 0;
      unqualifiedRejected = saveRes.unqualifiedRejected ?? 0;
      dbInsertFailures = saveRes.dbInsertFailures ?? 0;
      persistenceFailures = saveRes.failures || [];
      persistenceStatus = saveRes.persistenceStatus === 'pending' ? 'partial' : saveRes.persistenceStatus;
      persistenceMessage = saveRes.persistenceMessage;

      if (persistedLeads.length > 0) {
        activeMeta = recordGeneratedBatch(persistedLeads, activeWorkspace.id, targetClient.id);
      } else {
        setCurrentGeneratedLeads([]);
        setCurrentGenerationBatchId(null);
      }
      if (saveRes.persistenceStatus === 'failed') {
        setDataError(saveRes.persistenceMessage);
      }
    } else {
      setCurrentGeneratedLeads([]);
      setCurrentGenerationBatchId(null);
    }

    await loadWorkspaceData(activeWorkspace.id, activeMeta);

    return {
      uniqueLeads: persistedLeads,
      candidatesFound,
      duplicatesRemoved: payload.metrics?.duplicatesRemoved ?? 0,
      finalCount: persistedLeads.length,
      qualifiedCandidatesCount,
      leadsSaved,
      insertedLeadsCount,
      linkedClientLeadsCount,
      readbackVerifiedCount,
      duplicatesSkipped,
      unqualifiedRejected,
      dbInsertFailures,
      persistenceFailures,
      persistenceStatus,
      persistenceMessage,
      metrics: payload.metrics,
      exclusionBreakdown: payload.exclusionBreakdown,
      searchReport: payload.searchReport,
      perLeadDiagnostics: payload.perLeadDiagnostics,
      pipelineTrace: payload.pipelineTrace
    };
  };

  const handleConnectSheets = async () => {
    setIsConnectingSheets(true);
    try {
      await googleSheetsAuthorize();
      setIsGoogleConnected(true);
      setDataError(null);
    } catch (err: any) {
      setDataError(`Google connection failed: ${err.message}`);
    } finally {
      setIsConnectingSheets(false);
    }
  };

  const handleDisconnectSheets = async () => {
    try {
      await googleSignOut();
      setIsGoogleConnected(false);
    } catch (err: any) {
      console.error('Google sign out failed:', err);
    }
  };

  // Render Logic
  const normalizedPath = normalizePath(currentPath);

  if (normalizedPath === '/privacy') {
    return <PrivacyPolicyView onBack={() => navigateTo('/')} />;
  }
  if (normalizedPath === '/terms') {
    return <TermsOfServiceView onBack={() => navigateTo('/')} />;
  }

  if (isAuthLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center text-white space-y-4 font-sans">
        <RefreshCw className="w-8 h-8 text-blue-500 animate-spin" />
        <p className="text-sm font-semibold text-slate-400">Initializing secure session...</p>
      </div>
    );
  }

  if (startup.state === 'ERROR') {
      return (
        <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center text-white p-8 font-sans text-center">
          <p className="text-xl font-bold mb-2">Startup Error</p>
          <div className="bg-slate-800 p-4 rounded text-sm text-left font-mono w-full max-w-md mb-4">
              <p>Failed phase: {startup.failedPhase || 'Unknown'}</p>
              <p>Error: {startup.error}</p>
              <p>Duration: {startup.phaseDuration}ms</p>
          </div>
          <button className="bg-blue-600 hover:bg-blue-700 px-6 py-2 rounded font-bold cursor-pointer transition-colors" onClick={() => window.location.reload()}>Retry</button>
        </div>
      );
  }

  if (!supabase) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center text-white space-y-4 font-sans">
        <p className="text-xl font-bold">Database Configuration Missing</p>
        <p className="text-sm text-slate-400">Please check your environment variables (SUPABASE_URL, SUPABASE_ANON_KEY).</p>
      </div>
    );
  }

  if (!user) {
    return <AuthPage onSuccess={() => {}} />;
  }

  return (
    <div className="flex h-screen bg-slate-50 overflow-hidden font-sans text-slate-900">
      <Sidebar activeTab={activeTab} onTabChange={setActiveTab} activeClient={activeClient} providerStatus={providerStatus} />
      
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <TopBar 
          workspaces={workspaces} 
          activeWorkspace={activeWorkspace} 
          onSelectWorkspace={handleSelectWorkspace} 
          clients={clients} 
          activeClient={activeClient} 
          onSelectClient={handleSelectClient}
          onOpenCreateWorkspace={() => {}} 
          user={user} 
          onSignIn={async () => { navigateTo('/'); }}
          providerStatus={providerStatus}
        />

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'finder' && (
            <div className="space-y-8">
              <DashboardView
                workspaceId={activeWorkspace?.id}
                clients={clients}
                activeClient={activeClient}
                allLeads={allLeads}
                allSearches={allSearches}
                onNavigate={setActiveTab}
                onOpenClient={(client) => { setActiveClient(client); setActiveTab('clients'); }}
                onSelectClient={handleSelectClient}
                onStartLeadSearch={() => setActiveTab('finder')}
                providerStatus={providerStatus}
                isGoogleConnected={isGoogleConnected}
                isConnectingSheets={isConnectingSheets}
                sheetsAuthError={null}
                onConnectSheets={handleConnectSheets}
                onDisconnectSheets={handleDisconnectSheets}
                onOpenExportModal={(leads) => {
                  setExportLeads(leads);
                  setExportInitialMode(leads.length > 0 ? 'selected_customized' : 'current_generated');
                  setIsExportModalOpen(true);
                }}
                currentGeneratedLeadsCount={
                  activeClient
                    ? currentGeneratedLeads.filter((l) => l.clientId === activeClient.id).length
                    : currentGeneratedLeads.length
                }
                userEmail={user.email || ''}
                onSignOut={handleSignOut}
                isLoadingData={isLoadingData}
                supabaseError={dataError}
                onRetryData={() => activeWorkspace && loadWorkspaceData(activeWorkspace.id)}
                onRefreshProviderStatus={() => {}}
              />
              <div className="pt-4 border-t border-gray-200">
                <LeadFinderView
                  clients={clients}
                  activeClient={activeClient}
                  onSelectClient={handleSelectClient}
                  onExecuteSearch={handleExecuteSearch}
                  onExecuteBusinessSearch={handleExecuteBusinessSearch}
                  onExecuteUnifiedSearch={handleExecuteUnifiedSearch}
                  onNavigateToLeads={() => setActiveTab('clients')}
                  onNavigateToSettings={() => setActiveTab('settings')}
                  onExportGeneratedLeads={() => {
                    setExportLeads([]);
                    setExportInitialMode('current_generated');
                    setIsExportModalOpen(true);
                  }}
                  providerStatus={providerStatus}
                  providerType="salespilot-maps"
                />
              </div>
            </div>
          )}

          {activeTab === 'clients' && (
            <ErrorBoundary>
              <ClientManagementView
                clients={clients}
                activeWorkspaceId={activeWorkspace?.id || ''}
                activeClient={activeClient}
                onSelectClient={handleSelectClient}
                onCreateClient={handleCreateClient}
                onUpdateClient={async (clientId, updates) => {
                    if (!activeWorkspace) return;
                    await SupabaseDataService.updateClient(activeWorkspace.id, clientId, updates);
                    await loadWorkspaceData(activeWorkspace.id);
                }}
                onDeleteClient={async (clientId) => {
                    if (!activeWorkspace) return;
                    await SupabaseDataService.deleteClient(activeWorkspace.id, clientId);
                    await loadWorkspaceData(activeWorkspace.id);
                }}
                getLeadsForClient={(cId) => allLeads.filter(l => l.clientId === cId)}
                getSearchesForClient={(cId) => allSearches.filter(s => s.clientId === cId)}
                onUpdateLeadStatus={async (leadId, status) => {
                    if (!activeWorkspace) return;
                    await SupabaseDataService.updateLeadStatus(activeWorkspace.id, leadId, status, activeClient?.id);
                    const nextMeta = markLeadsCustomized([leadId]);
                    await loadWorkspaceData(activeWorkspace.id, nextMeta);
                }}
                onUpdateLeadNotes={async (leadId, notes) => {
                    if (!activeWorkspace) return;
                    await SupabaseDataService.updateLeadNotes(activeWorkspace.id, leadId, notes, activeClient?.id);
                    const nextMeta = markLeadsCustomized([leadId]);
                    await loadWorkspaceData(activeWorkspace.id, nextMeta);
                }}
                onUpdateLeadInstagram={async (leadId, data) => {
                    if (!activeWorkspace) return;
                    const updatedLead = await SupabaseDataService.updateLeadInstagram(activeWorkspace.id, leadId, data);
                    if (updatedLead) {
                      const nextMeta = markLeadsCustomized([leadId], [updatedLead]);
                      const customAt = nextMeta[leadId]?.customizedAt;
                      setAllLeads(prev => prev.map(l => (l.id === leadId ? { ...l, ...updatedLead, customizedAt: customAt, clientId: l.clientId || updatedLead.clientId } : l)));
                    } else {
                      const nextMeta = markLeadsCustomized([leadId]);
                      await loadWorkspaceData(activeWorkspace.id, nextMeta);
                    }
                }}
                onBatchEnrichLeads={async (leadIds) => {
                    if (!activeWorkspace) throw new Error('No active workspace selected.');
                    const res = await SupabaseDataService.enrichWorkspaceLeads(
                      activeWorkspace.id,
                      leadIds,
                      activeClient?.id
                    );
                    if (res.leads.length > 0) {
                      const nextMeta = markLeadsCustomized(res.leads.map((l) => l.id), res.leads);
                      const byId = new Map(res.leads.map(l => [l.id, l]));
                      setAllLeads(prev => prev.map(l => {
                        const updated = byId.get(l.id);
                        return updated ? { ...l, ...updated, customizedAt: nextMeta[l.id]?.customizedAt, clientId: l.clientId || updated.clientId } : l;
                      }));
                    }
                    return res;
                }}
                onDeleteLeads={async (leadIds) => {
                    if (!activeWorkspace) return;
                    await SupabaseDataService.deleteSelectedLeads(activeWorkspace.id, leadIds);
                    await loadWorkspaceData(activeWorkspace.id);
                }}
                onExportToSheets={(selected) => {
                  setExportLeads(selected);
                  setExportInitialMode(selected.length > 0 ? 'selected_customized' : 'current_generated');
                  setIsExportModalOpen(true);
                }}
                isGoogleConnected={isGoogleConnected}
                supabaseError={dataError}
                isLoading={isLoadingData}
                onRetry={() => activeWorkspace && loadWorkspaceData(activeWorkspace.id)}
              />
            </ErrorBoundary>
          )}

          {activeTab === 'history' && <SearchHistoryView searches={allSearches} />}

          {activeTab === 'team' && (
            <TeamManagementView
              organization={organization}
              currentUser={user}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              onCreateWorkspace={async () => ({} as any)}
              providerConfig={providerConfig}
              onUpdateProviderConfig={(cfg) =>
                setProviderConfig((prev) => ({ ...prev, ...cfg }))
              }
              providerStatus={providerStatus}
              onRefreshProviderStatus={() => refreshProviderStatus(providerConfig.providerType)}
              clients={clients}
              activeClient={activeClient}
              onSelectClient={handleSelectClient}
              currentUser={user}
              userEmail={user.email || ''}
              isGoogleConnected={isGoogleConnected}
              onGoogleAuthSuccess={() => setIsGoogleConnected(true)}
            />
          )}
        </main>
      </div>

      <GoogleSheetsExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        clientName={activeClient?.name || 'Client'}
        leadsToExport={exportLeads}
        currentGeneratedLeads={
          activeClient
            ? currentGeneratedLeads.filter((l) => !l.clientId || l.clientId === activeClient.id)
            : currentGeneratedLeads
        }
        currentGenerationBatchId={currentGenerationBatchId}
        customizedLeads={allLeads.filter(
          (l) => customizedLeadIds.includes(l.id) && (!activeClient || l.clientId === activeClient.id)
        )}
        initialExportMode={exportInitialMode}
        activeWorkspaceId={activeWorkspace?.id}
        activeClientId={activeClient?.id}
        currentUser={user}
        existingSpreadsheetId={activeClient?.id ? lastExportedSheetByClient[activeClient.id] : undefined}
        onGoogleAuthSuccess={() => setIsGoogleConnected(true)}
        onExportSuccess={async (spreadsheetId) => {
          if (activeClient?.id && spreadsheetId) {
            setLastExportedSheetByClient((prev) => ({ ...prev, [activeClient.id]: spreadsheetId }));
          }
        }}
        isGoogleConnected={isGoogleConnected}
      />
    </div>
  );
}
