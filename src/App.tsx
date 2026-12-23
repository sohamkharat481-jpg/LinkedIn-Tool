import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Client,
  ExportSelectionMode,
  FollowUpStatus,
  LeadFilter,
  LeadRecord,
  RawLead,
  SearchHistoryRecord,
  Workspace,
  ProviderStatusInfo,
  LeadProviderConfig,
  WorkspacePreferences,
  WorkspacePlanUsage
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
import { RefreshCw, X } from 'lucide-react';
import { supabase } from './services/supabase';
import { useAuthStartup } from './hooks/useAuthStartup';
import { apiUrl } from './services/apiClient';
import { authenticatedFetch } from './services/apiClient';
import { formatUserFriendlyError } from './utils/errorMessages';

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
import { OnboardingWizard } from './components/OnboardingWizard';
import { HelpCenterView } from './components/HelpCenterView';
import { ToastBannerStack, ToastItem, ToastVariant } from './components/ToastBanner';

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

  // Auth & Tenant State
  const user = startup.user;
  const organization = startup.organization;
  const [workspaceRegistry, setWorkspaceRegistry] = useState<Record<string, Workspace>>({});
  const workspaces = useMemo(() => {
    const map = new Map<string, Workspace>();
    for (const ws of startup.workspaces) {
      map.set(ws.id, { ...ws, ...(workspaceRegistry[ws.id] || {}) });
    }
    for (const [id, ws] of Object.entries(workspaceRegistry)) {
      if (!map.has(id)) map.set(id, ws);
    }
    return Array.from(map.values());
  }, [startup.workspaces, workspaceRegistry]);

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(null);
  const activeWorkspace = useMemo(() => {
    if (selectedWorkspaceId) {
      const found = workspaces.find((w) => w.id === selectedWorkspaceId);
      if (found) return found;
    }
    if (startup.activeWorkspace) {
      return workspaces.find((w) => w.id === startup.activeWorkspace?.id) || startup.activeWorkspace;
    }
    return workspaces[0] || null;
  }, [selectedWorkspaceId, workspaces, startup.activeWorkspace]);

  const isAuthLoading =
    startup.state === 'INITIALIZING' ||
    startup.state === 'AUTHENTICATING' ||
    startup.state === 'RESOLVING_ORGANIZATION' ||
    startup.state === 'RESOLVING_WORKSPACE';

  // Navigation & SaaS Chrome State
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [finderFilterPreset, setFinderFilterPreset] = useState<Partial<LeadFilter> | null>(null);

  // Onboarding & Preferences & Quota State
  const [workspacePreferences, setWorkspacePreferences] = useState<WorkspacePreferences>({});
  const [planUsage, setPlanUsage] = useState<WorkspacePlanUsage | null>(null);
  const [isOnboardingOpen, setIsOnboardingOpen] = useState(false);
  const [checkedOnboardingWsId, setCheckedOnboardingWsId] = useState<string | null>(null);

  // Create Workspace Modal State (from TopBar)
  const [isCreateWorkspaceModalOpen, setIsCreateWorkspaceModalOpen] = useState(false);
  const [topBarWsName, setTopBarWsName] = useState('');
  const [topBarWsDesc, setTopBarWsDesc] = useState('');
  const [topBarWsError, setTopBarWsError] = useState<string | null>(null);
  const [isCreatingTopBarWs, setIsCreatingTopBarWs] = useState(false);

  // Toast Notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = (variant: ToastVariant, message: string, title?: string) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, variant, title, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  };

  // Data State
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
        setIsGoogleConnected(Boolean(token));
      }
    };
    checkGoogleStatus();
  }, [user]);

  // Provider State
  const [providerConfig, setProviderConfig] = useState<LeadProviderConfig>({
    providerType: 'salespilot-maps'
  });
  const [providerStatus, setProviderStatus] = useState<ProviderStatusInfo>({
    configured: true,
    providerName: 'SalesPilot Maps API',
    status: 'Connected',
    message: 'Discovery service active and ready.',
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
              ? 'Business discovery service ready'
              : 'Discovery endpoint needs configuration'
          }));
        }
      } catch {}
      return;
    }

    try {
      const res = await fetch(apiUrl('/api/provider-status'));
      const statusData = res.ok ? await res.json() : null;
      if (statusData && statusData.providerName) {
        setProviderStatus(statusData);
      }
    } catch {}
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

  useEffect(() => {
    if (activeWorkspace) {
      loadWorkspaceData(activeWorkspace.id);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => {
    if (startup.state === 'READY' && typeof window !== 'undefined' && window.location.pathname.startsWith('/auth/callback')) {
      window.history.replaceState({}, '', '/');
      setCurrentPath('/');
    }
  }, [startup.state]);

  const refreshPlanUsage = async (wsId: string) => {
    try {
      const usage = await SupabaseDataService.getWorkspacePlanUsage(wsId);
      setPlanUsage(usage);
    } catch {}
  };

  const loadWorkspaceData = async (
    wsId: string,
    overrideMeta?: Record<string, { generationBatchId?: string; createdAt?: string; customizedAt?: string; exportEligible?: boolean }>
  ) => {
    setIsLoadingData(true);
    setDataError(null);
    try {
      const [cList, leads, searches, prefs, usage] = await Promise.all([
        SupabaseDataService.getClients(wsId),
        SupabaseDataService.getAllLeads(wsId),
        SupabaseDataService.getSearches(wsId),
        SupabaseDataService.getWorkspacePreferences(wsId).catch(() => ({} as WorkspacePreferences)),
        SupabaseDataService.getWorkspacePlanUsage(wsId).catch(() => null)
      ]);
      const metaToMerge = overrideMeta || leadSessionMetaRef.current;
      setClients(cList);
      setAllLeads(mergeSessionMeta(leads, metaToMerge));
      setAllSearches(searches);
      setWorkspacePreferences(prefs || {});
      setPlanUsage(usage);

      if (cList.length > 0) {
        setActiveClient((prev) => (prev && cList.some((c) => c.id === prev.id) ? cList.find((c) => c.id === prev.id) || cList[0] : cList[0]));
      } else {
        setActiveClient(null);
      }

      if (checkedOnboardingWsId !== wsId) {
        setCheckedOnboardingWsId(wsId);
        if (!prefs?.onboardingCompleted && !prefs?.onboardingUpdatedAt && searches.length === 0) {
          setIsOnboardingOpen(true);
        }
      }
    } catch (err: any) {
      setDataError(formatUserFriendlyError(err, 'Failed to load workspace data.'));
    } finally {
      setIsLoadingData(false);
    }
  };

  const handleSignOut = async () => {
    await supabaseSignOut();
    navigateTo('/');
  };

  const handleSelectWorkspace = (wsId: string) => {
    const ws = workspaces.find((w) => w.id === wsId);
    if (ws) {
      setSelectedWorkspaceId(ws.id);
      setActiveClient(null);
      loadWorkspaceData(wsId);
    }
  };

  const handleCreateWorkspace = async (name: string, description: string): Promise<Workspace> => {
    const created = await SupabaseDataService.createWorkspace(name, description);
    setWorkspaceRegistry((prev) => ({ ...prev, [created.id]: created }));
    setSelectedWorkspaceId(created.id);
    setActiveClient(null);
    await loadWorkspaceData(created.id);
    pushToast('success', `Workspace "${created.name}" is now active.`);
    return created;
  };

  const handleUpdateWorkspace = async (
    workspaceId: string,
    updates: {
      name?: string;
      description?: string;
      agencyName?: string;
      industry?: string;
      preferences?: Partial<WorkspacePreferences>;
    }
  ): Promise<Workspace> => {
    const updated = await SupabaseDataService.updateWorkspace(workspaceId, updates);
    setWorkspaceRegistry((prev) => ({ ...prev, [workspaceId]: { ...(prev[workspaceId] || {}), ...updated } }));
    return updated;
  };

  const handleSavePreferences = async (
    workspaceId: string,
    prefs: Partial<WorkspacePreferences>
  ): Promise<WorkspacePreferences> => {
    const saved = await SupabaseDataService.saveWorkspacePreferences(workspaceId, prefs);
    setWorkspacePreferences(saved);
    return saved;
  };

  const handleSelectClient = (clientId: string) => {
    const client = clients.find((c) => c.id === clientId) || null;
    setActiveClient(client);
  };

  const handleCreateClient = async (name: string, niche: string, notes: string): Promise<Client> => {
    if (!activeWorkspace) throw new Error('Please select a workspace before creating a client.');
    const newClient = await SupabaseDataService.createClient(activeWorkspace.id, name, niche, notes);
    setClients((prev) => [...prev, newClient]);
    setActiveClient(newClient);
    await refreshPlanUsage(activeWorkspace.id);
    pushToast('success', `Client "${newClient.name}" created.`);
    return newClient;
  };

  const recordGeneratedBatch = (rawLeads: any[], workspaceId: string, clientId: string) => {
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
      const errorData = await response.json().catch(() => ({}));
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
    } catch {}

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
        ? `0 of ${candidatesFound} candidates met all contact criteria.`
        : 'No candidates matched the search filters.';

    let activeMeta = leadSessionMetaRef.current;

    if (leads.length > 0) {
      const saveRes = await SupabaseDataService.saveLeadsForClient(
        activeWorkspace.id,
        targetClient.id,
        leads,
        {
          searchId,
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
      throw new Error(payload.error || 'Business discovery failed.');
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
    } catch {}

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
        ? `0 of ${candidatesFound} businesses met contact criteria.`
        : 'No businesses matched your search filters.';

    let activeMeta = leadSessionMetaRef.current;

    if (leads.length > 0) {
      const saveRes = await SupabaseDataService.saveLeadsForClient(
        activeWorkspace.id,
        targetClient.id,
        leads as LeadRecord[],
        {
          searchId,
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
      companyWebsite?: string;
      companySize?: string[];
      maxLeads: number;
      keywords?: string;
      targetDecisionMakers?: boolean;
      bypassCache?: boolean;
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
      throw new Error(payload.error || 'Lead discovery search failed.');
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
          companyWebsite: params.companyWebsite,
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
    } catch {}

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
        ? `0 of ${candidatesFound} candidates met contact criteria.`
        : 'No candidates matched the search filters.';

    let activeMeta = leadSessionMetaRef.current;

    if (leads.length > 0) {
      const saveRes = await SupabaseDataService.saveLeadsForClient(
        activeWorkspace.id,
        targetClient.id,
        leads as LeadRecord[],
        {
          searchId,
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

  const handleAssignLeadClient = async (leadId: string, targetClientId: string) => {
    if (!activeWorkspace) return;
    await SupabaseDataService.assignLeadToClient(
      activeWorkspace.id,
      leadId,
      targetClientId,
      activeClient?.id
    );
    const targetName = clients.find((c) => c.id === targetClientId)?.name || 'client';
    const nextMeta = markLeadsCustomized([leadId]);
    setAllLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, clientId: targetClientId } : l)));
    pushToast('success', `Lead moved to ${targetName}.`);
    await loadWorkspaceData(activeWorkspace.id, nextMeta);
  };

  const handleUpdateLeadFollowUp = async (
    leadId: string,
    followUpStatus: FollowUpStatus,
    followUpDate?: string
  ) => {
    if (!activeWorkspace) return;
    await SupabaseDataService.updateLeadFollowUp(
      activeWorkspace.id,
      leadId,
      followUpStatus,
      followUpDate,
      activeClient?.id
    );
    const nextMeta = markLeadsCustomized([leadId]);
    setAllLeads((prev) =>
      prev.map((l) => (l.id === leadId ? { ...l, followUpStatus, followUpDate } : l))
    );
    pushToast('success', 'Follow-up schedule saved.');
    await loadWorkspaceData(activeWorkspace.id, nextMeta);
  };

  const handleConnectSheets = async () => {
    setIsConnectingSheets(true);
    try {
      await googleSheetsAuthorize();
      setIsGoogleConnected(true);
      setDataError(null);
      pushToast('success', 'Google Sheets connected.');
    } catch (err: any) {
      const msg = formatUserFriendlyError(err, 'Could not connect Google Sheets.');
      setDataError(msg);
      pushToast('error', msg);
    } finally {
      setIsConnectingSheets(false);
    }
  };

  const handleDisconnectSheets = async () => {
    try {
      await googleSignOut();
      setIsGoogleConnected(false);
      pushToast('info', 'Google Sheets disconnected.');
    } catch {}
  };

  const handleApplySearchExample = (preset: Partial<LeadFilter>) => {
    setFinderFilterPreset(preset);
    setActiveTab('finder');
    pushToast('info', 'Search example loaded into Lead Finder.');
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
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center text-slate-900 space-y-4 font-sans">
        <RefreshCw className="w-8 h-8 text-blue-600 animate-spin" />
        <p className="text-sm font-medium text-slate-600">Loading your workspace...</p>
      </div>
    );
  }

  if (startup.state === 'ERROR') {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center text-slate-900 p-8 font-sans text-center">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-md w-full space-y-4 shadow-sm">
          <p className="text-lg font-bold text-slate-900">Unable to load your session</p>
          <p className="text-sm text-slate-600">{formatUserFriendlyError(startup.error, 'Please reload and try signing in again.')}</p>
          <button
            type="button"
            className="min-h-[42px] bg-blue-600 hover:bg-blue-700 text-white px-6 py-2 rounded-xl text-sm font-semibold cursor-pointer transition-colors"
            onClick={() => window.location.reload()}
          >
            Reload App
          </button>
        </div>
      </div>
    );
  }

  if (!supabase) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center text-slate-900 space-y-3 p-6 font-sans text-center">
        <p className="text-xl font-bold">Database Setup Required</p>
        <p className="text-sm text-slate-600">Please verify your Supabase environment variables to connect your database.</p>
      </div>
    );
  }

  if (!user) {
    return <AuthPage onSuccess={() => {}} />;
  }

  return (
    <div className="flex h-screen bg-slate-50 overflow-hidden font-sans text-slate-900">
      <Sidebar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        activeClient={activeClient}
        providerStatus={providerStatus}
        planUsage={planUsage}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onOpenOnboarding={() => setIsOnboardingOpen(true)}
        onboardingCompleted={Boolean(workspacePreferences?.onboardingCompleted)}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        <TopBar
          workspaces={workspaces}
          activeWorkspace={activeWorkspace}
          onSelectWorkspace={handleSelectWorkspace}
          clients={clients}
          activeClient={activeClient}
          onSelectClient={handleSelectClient}
          onOpenCreateWorkspace={() => {
            setTopBarWsName('');
            setTopBarWsDesc('');
            setTopBarWsError(null);
            setIsCreateWorkspaceModalOpen(true);
          }}
          onOpenMobileMenu={() => setMobileSidebarOpen(true)}
          onOpenHelp={() => setActiveTab('help')}
          onOpenOnboarding={() => setIsOnboardingOpen(true)}
          onboardingCompleted={Boolean(workspacePreferences?.onboardingCompleted)}
          user={user}
          onSignIn={async () => {
            navigateTo('/');
          }}
          providerStatus={providerStatus}
        />

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
          {activeTab === 'dashboard' && (
            <DashboardView
              workspaceId={activeWorkspace?.id}
              activeWorkspace={activeWorkspace}
              clients={clients}
              activeClient={activeClient}
              allLeads={allLeads}
              allSearches={allSearches}
              onNavigate={setActiveTab}
              onOpenClient={(client) => {
                setActiveClient(client);
                setActiveTab('clients');
              }}
              onSelectClient={handleSelectClient}
              onStartLeadSearch={() => setActiveTab('finder')}
              providerStatus={providerStatus}
              planUsage={planUsage}
              isGoogleConnected={isGoogleConnected}
              isConnectingSheets={isConnectingSheets}
              sheetsAuthError={null}
              onConnectSheets={handleConnectSheets}
              onDisconnectSheets={handleDisconnectSheets}
              onOpenExportModal={(leads) => {
                setExportLeads(leads);
                setExportInitialMode(
                  leads.length > 0
                    ? 'selected_customized'
                    : currentGeneratedLeads.length > 0
                      ? 'current_generated'
                      : 'complete_client'
                );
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
              onRefreshProviderStatus={() => refreshProviderStatus(providerConfig.providerType)}
              onboardingCompleted={Boolean(workspacePreferences?.onboardingCompleted)}
              onOpenOnboarding={() => setIsOnboardingOpen(true)}
            />
          )}

          {activeTab === 'finder' && (
            <LeadFinderView
              clients={clients}
              activeClient={activeClient}
              onSelectClient={handleSelectClient}
              initialFilterPreset={finderFilterPreset}
              onClearPreset={() => setFinderFilterPreset(null)}
              defaultCountry={workspacePreferences?.defaultCountry || 'United States'}
              defaultMaxLeads={workspacePreferences?.defaultMaxLeads || 20}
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
              providerType={providerConfig.providerType}
            />
          )}

          {activeTab === 'clients' && (
            <ErrorBoundary>
              <ClientManagementView
                clients={clients}
                activeWorkspaceId={activeWorkspace?.id || ''}
                activeClient={activeClient}
                onSelectClient={handleSelectClient}
                onCreateClient={async (name, niche, notes) => {
                  await handleCreateClient(name, niche, notes);
                }}
                onUpdateClient={async (clientId, updates) => {
                  if (!activeWorkspace) return;
                  await SupabaseDataService.updateClient(activeWorkspace.id, clientId, updates);
                  pushToast('success', 'Client updated.');
                  await loadWorkspaceData(activeWorkspace.id);
                }}
                onDeleteClient={async (clientId) => {
                  if (!activeWorkspace) return;
                  await SupabaseDataService.deleteClient(activeWorkspace.id, clientId);
                  pushToast('info', 'Client deleted.');
                  await loadWorkspaceData(activeWorkspace.id);
                }}
                getLeadsForClient={(cId) => allLeads.filter((l) => l.clientId === cId)}
                getSearchesForClient={(cId) => allSearches.filter((s) => s.clientId === cId)}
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
                onAssignLeadClient={handleAssignLeadClient}
                onUpdateLeadFollowUp={handleUpdateLeadFollowUp}
                onUpdateLeadInstagram={async (leadId, data) => {
                  if (!activeWorkspace) return;
                  const updatedLead = await SupabaseDataService.updateLeadInstagram(activeWorkspace.id, leadId, data);
                  if (updatedLead) {
                    const nextMeta = markLeadsCustomized([leadId], [updatedLead]);
                    const customAt = nextMeta[leadId]?.customizedAt;
                    setAllLeads((prev) =>
                      prev.map((l) =>
                        l.id === leadId
                          ? { ...l, ...updatedLead, customizedAt: customAt, clientId: l.clientId || updatedLead.clientId }
                          : l
                      )
                    );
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
                    const byId = new Map(res.leads.map((l) => [l.id, l]));
                    setAllLeads((prev) =>
                      prev.map((l) => {
                        const updated = byId.get(l.id);
                        return updated
                          ? { ...l, ...updated, customizedAt: nextMeta[l.id]?.customizedAt, clientId: l.clientId || updated.clientId }
                          : l;
                      })
                    );
                  }
                  return res;
                }}
                onDeleteLeads={async (leadIds) => {
                  if (!activeWorkspace) return;
                  await SupabaseDataService.deleteSelectedLeads(activeWorkspace.id, leadIds);
                  pushToast('info', `Removed ${leadIds.length} lead(s).`);
                  await loadWorkspaceData(activeWorkspace.id);
                }}
                onExportToSheets={(selected, _cName, _cId, initialMode) => {
                  setExportLeads(selected);
                  setExportInitialMode(
                    initialMode || (selected.length > 0 ? 'selected_customized' : 'complete_client')
                  );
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
            <TeamManagementView organization={organization} currentUser={user} />
          )}

          {activeTab === 'help' && (
            <HelpCenterView
              onApplySearchExample={handleApplySearchExample}
              onStartOnboarding={() => setIsOnboardingOpen(true)}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              organization={organization}
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              onSelectWorkspace={handleSelectWorkspace}
              onCreateWorkspace={handleCreateWorkspace}
              onUpdateWorkspace={handleUpdateWorkspace}
              workspacePreferences={workspacePreferences}
              onSavePreferences={handleSavePreferences}
              planUsage={planUsage}
              onRefreshPlanUsage={() => activeWorkspace && refreshPlanUsage(activeWorkspace.id)}
              providerConfig={providerConfig}
              onUpdateProviderConfig={(cfg) =>
                setProviderConfig((prev) => ({ ...prev, ...cfg }))
              }
              providerStatus={providerStatus}
              onRefreshProviderStatus={() => refreshProviderStatus(providerConfig.providerType)}
              clients={clients}
              activeClient={activeClient}
              allLeads={allLeads}
              onSelectClient={handleSelectClient}
              onNavigateToClients={() => setActiveTab('clients')}
              onOpenOnboarding={() => setIsOnboardingOpen(true)}
              onSignOut={handleSignOut}
              onNotify={(variant, message) => pushToast(variant, message)}
              currentUser={user}
              userEmail={user.email || ''}
              isGoogleConnected={isGoogleConnected}
              onGoogleAuthSuccess={() => setIsGoogleConnected(true)}
              onGoogleDisconnected={() => setIsGoogleConnected(false)}
            />
          )}
        </main>
      </div>

      {/* Onboarding Wizard */}
      <OnboardingWizard
        isOpen={isOnboardingOpen}
        userEmail={user.email || ''}
        activeWorkspace={activeWorkspace}
        clients={clients}
        initialPreferences={workspacePreferences}
        onCreateWorkspace={handleCreateWorkspace}
        onUpdateWorkspace={handleUpdateWorkspace}
        onCreateClient={handleCreateClient}
        onSavePreferences={handleSavePreferences}
        onStartFirstSearch={(preset) => {
          setFinderFilterPreset(preset);
          setActiveTab('finder');
        }}
        onComplete={() => {
          setIsOnboardingOpen(false);
          pushToast('success', 'Workspace setup complete! Ready to discover leads.');
        }}
        onDismiss={() => {
          setIsOnboardingOpen(false);
          if (activeWorkspace) {
            handleSavePreferences(activeWorkspace.id, { onboardingUpdatedAt: new Date().toISOString() }).catch(() => {});
          }
        }}
      />

      {/* TopBar Create Workspace Modal */}
      {isCreateWorkspaceModalOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-[60] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="topbar-create-ws-title"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="topbar-create-ws-title" className="text-base font-bold text-slate-900">
                Create New Workspace
              </h3>
              <button
                type="button"
                onClick={() => setIsCreateWorkspaceModalOpen(false)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Workspace Name</label>
                <input
                  type="text"
                  value={topBarWsName}
                  onChange={(e) => setTopBarWsName(e.target.value)}
                  placeholder="e.g. EMEA Outbound Team"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Description (Optional)</label>
                <input
                  type="text"
                  value={topBarWsDesc}
                  onChange={(e) => setTopBarWsDesc(e.target.value)}
                  placeholder="Client prospecting & outreach"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              {topBarWsError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700">
                  {topBarWsError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setIsCreateWorkspaceModalOpen(false)}
                className="min-h-[40px] px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isCreatingTopBarWs || !topBarWsName.trim()}
                onClick={async () => {
                  setIsCreatingTopBarWs(true);
                  setTopBarWsError(null);
                  try {
                    await handleCreateWorkspace(topBarWsName.trim(), topBarWsDesc.trim());
                    setIsCreateWorkspaceModalOpen(false);
                  } catch (err: any) {
                    setTopBarWsError(formatUserFriendlyError(err, 'Could not create workspace.'));
                  } finally {
                    setIsCreatingTopBarWs(false);
                  }
                }}
                className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold cursor-pointer"
              >
                {isCreatingTopBarWs ? 'Creating...' : 'Create Workspace'}
              </button>
            </div>
          </div>
        </div>
      )}

      <GoogleSheetsExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        clientName={activeClient?.name || 'Client'}
        leadsToExport={exportLeads}
        allClientLeads={activeClient ? allLeads.filter((l) => l.clientId === activeClient.id) : allLeads}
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

      <ToastBannerStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
