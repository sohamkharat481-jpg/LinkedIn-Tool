import React, { useState, useEffect } from 'react';
import {
  LeadProviderConfig,
  Workspace,
  ProviderStatusInfo,
  Client,
  BuildVersionInfo,
  InstagramGraphDiagnostics,
  InstagramGraphValidationResult
} from '../types';
import {
  Building2,
  Database,
  ShieldCheck,
  CheckCircle2,
  Activity,
  Server,
  Clock,
  Zap,
  Lock,
  Plus,
  FileCode,
  AlertCircle,
  RefreshCw,
  GitBranch,
  KeyRound
} from 'lucide-react';
import { googleSignIn, googleSignOut } from '../services/auth';
import { SupabaseDiagnosticStatus, testSupabaseHealth } from '../services/supabase';
import { apiUrl, authenticatedFetch } from '../services/apiClient';
import { getClientBuildVersionInfo } from '../shared/buildInfo';

interface SettingsViewProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  onCreateWorkspace: (name: string, desc: string) => Promise<any>;
  providerConfig: LeadProviderConfig;
  onUpdateProviderConfig: (config: Partial<LeadProviderConfig>) => void;
  currentUser?: any;
  userEmail?: string;
  isGoogleConnected?: boolean;
  onGoogleAuthSuccess?: (user: any, token: string) => void;
  providerStatus: ProviderStatusInfo;
  onRefreshProviderStatus: () => void;
  clients: Client[];
  activeClient: Client | null;
  onSelectClient: (clientId: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  workspaces,
  activeWorkspace,
  onCreateWorkspace,
  providerConfig,
  onUpdateProviderConfig,
  currentUser,
  userEmail,
  isGoogleConnected,
  onGoogleAuthSuccess,
  providerStatus,
  onRefreshProviderStatus,
  clients,
  activeClient,
  onSelectClient
}) => {
  const [providerType, setProviderType] = useState<LeadProviderConfig['providerType']>(
    providerConfig?.providerType || 'salespilot-maps'
  );
  useEffect(() => {
    if (providerConfig?.providerType) {
      setProviderType(providerConfig.providerType);
    }
  }, [providerConfig?.providerType]);
  // Health check test state
  const [isTestingHealth, setIsTestingHealth] = useState(false);
  const [healthTestResult, setHealthTestResult] = useState<ProviderStatusInfo | null>(null);

  // Workspace creation state
  const [isNewWsModalOpen, setIsNewWsModalOpen] = useState(false);
  const [wsNameInput, setWsNameInput] = useState('');
  const [wsDescInput, setWsDescInput] = useState('');
  const [wsModalError, setWsModalError] = useState<string | null>(null);
  const [isCreatingWs, setIsCreatingWs] = useState(false);

  // Supabase Config & Diagnostics state
  const [supabaseDiag, setSupabaseDiag] = useState<SupabaseDiagnosticStatus | null>(null);

  // SalesPilot Maps API Diagnostics state (read-only, zero paid calls)
  const [salesPilotDiag, setSalesPilotDiag] = useState<{
    providerName: string;
    endpointConfigured: boolean;
    endpointOrigin: string;
    connectionStatus: 'Connected' | 'Not Configured' | 'Error';
    authStatus: string;
    requestCount: number;
    lastResponseTimeMs: number;
    lastError: string | null;
    lastBusinessesRetrieved: number;
    totalBusinessesRetrieved: number;
    lastSuccessTimestamp: string | null;
  } | null>(null);
  const [authFingerprintDiag, setAuthFingerprintDiag] = useState<{
    configured: boolean;
    fingerprint: string | null;
  } | null>(null);
  const [isCheckingFingerprint, setIsCheckingFingerprint] = useState(false);
  const [fingerprintError, setFingerprintError] = useState<string | null>(null);
  const [isLoadingSalesPilotDiag, setIsLoadingSalesPilotDiag] = useState(false);
  const [serverBuildVersion, setServerBuildVersion] = useState<BuildVersionInfo | null>(null);
  const clientBuildVersion = getClientBuildVersionInfo();

  // Instagram Graph API Diagnostics & Token Validation state
  const [igGraphDiag, setIgGraphDiag] = useState<InstagramGraphDiagnostics | null>(null);
  const [igValidationResult, setIgValidationResult] = useState<InstagramGraphValidationResult | null>(null);
  const [igTestUsername, setIgTestUsername] = useState('instagram');
  const [igTestAccountId, setIgTestAccountId] = useState('');
  const [isValidatingIgToken, setIsValidatingIgToken] = useState(false);
  const [isIgReconnectOpen, setIsIgReconnectOpen] = useState(false);
  const [igReconnectToken, setIgReconnectToken] = useState('');
  const [isReconnectingIg, setIsReconnectingIg] = useState(false);
  const [igReconnectFeedback, setIgReconnectFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const fetchServerBuildVersion = async () => {
    try {
      const res = await fetch(apiUrl('/api/version'));
      if (res.ok) {
        const data = await res.json();
        setServerBuildVersion(data);
      }
    } catch {
      // Ignore transient network error in settings view
    }
  };

  const fetchSalesPilotDiag = async () => {
    setIsLoadingSalesPilotDiag(true);
    try {
      const res = await fetch(apiUrl('/api/salespilot-maps/diagnostics'));
      if (res.ok) {
        const data = await res.json();
        setSalesPilotDiag(data);
      }
    } catch {
      // Ignore network fetch error in settings preview
    } finally {
      setIsLoadingSalesPilotDiag(false);
    }
  };

  const handleCheckSecretFingerprint = async () => {
    setIsCheckingFingerprint(true);
    setFingerprintError(null);
    setAuthFingerprintDiag(null);
    try {
      const tenantHeaders: Record<string, string> = {};
      if (activeWorkspace?.organizationId) {
        tenantHeaders['x-organization-id'] = activeWorkspace.organizationId;
      }
      if (activeWorkspace?.id) {
        tenantHeaders['x-workspace-id'] = activeWorkspace.id;
      }
      const res = await authenticatedFetch(
        '/api/salespilot-maps/auth-fingerprint',
        Object.keys(tenantHeaders).length > 0 ? { headers: tenantHeaders } : undefined
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          setFingerprintError(
            data?.error || 'Unauthorized admin access. Sign in with an administrator or owner account.'
          );
        } else {
          setFingerprintError(data?.error || `Diagnostic check failed (HTTP ${res.status}).`);
        }
        return;
      }
      setAuthFingerprintDiag({
        configured: Boolean(data?.configured),
        fingerprint: typeof data?.fingerprint === 'string' ? data.fingerprint : null
      });
    } catch {
      setFingerprintError('Unable to reach the SalesPilot Maps secret fingerprint endpoint.');
    } finally {
      setIsCheckingFingerprint(false);
    }
  };

  const fetchSupabaseDiag = async () => {
    try {
      const res = await fetch(apiUrl('/api/supabase-status'));
      if (res.ok) {
        const data = await res.json();
        setSupabaseDiag(data);
      } else {
        const fallback = await testSupabaseHealth();
        setSupabaseDiag(fallback);
      }
    } catch {
      const fallback = await testSupabaseHealth();
      setSupabaseDiag(fallback);
    }
  };

  const buildIgTenantHeaders = (includeJsonContentType = false): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (includeJsonContentType) {
      headers['Content-Type'] = 'application/json';
    }
    if (activeWorkspace?.organizationId) {
      headers['x-organization-id'] = activeWorkspace.organizationId;
    }
    if (activeWorkspace?.id) {
      headers['x-workspace-id'] = activeWorkspace.id;
    }
    if (activeClient?.id) {
      headers['x-client-id'] = activeClient.id;
    }
    return headers;
  };

  const fetchIgGraphDiag = async () => {
    try {
      const params = new URLSearchParams();
      if (activeWorkspace?.id) params.set('workspaceId', activeWorkspace.id);
      if (activeClient?.id) params.set('clientId', activeClient.id);
      const qs = params.toString();
      const res = await authenticatedFetch(
        `/api/instagram-graph/diagnostics${qs ? `?${qs}` : ''}`,
        { headers: buildIgTenantHeaders(false) }
      );
      if (res.ok) {
        const data = await res.json();
        setIgGraphDiag(data);
      }
    } catch {
      // Ignore transient network error in settings view
    }
  };

  const handleValidateIgGraphToken = async () => {
    setIsValidatingIgToken(true);
    setIgValidationResult(null);
    try {
      const payload: Record<string, string> = {
        testUsername: igTestUsername.trim() || 'instagram'
      };
      if (igTestAccountId.trim()) {
        payload.igBusinessAccountId = igTestAccountId.trim();
      }
      if (activeWorkspace?.id) payload.workspaceId = activeWorkspace.id;
      if (activeWorkspace?.organizationId) payload.organizationId = activeWorkspace.organizationId;
      if (activeClient?.id) payload.clientId = activeClient.id;

      const res = await authenticatedFetch('/api/instagram-graph/validate', {
        method: 'POST',
        headers: buildIgTenantHeaders(true),
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      setIgValidationResult(data);
      await fetchIgGraphDiag();
    } catch (err: any) {
      setIgValidationResult({
        configured: Boolean(igGraphDiag?.configured),
        hasAccessToken: Boolean(igGraphDiag?.hasAccessToken),
        hasAccountId: Boolean(igGraphDiag?.hasAccountId),
        accountIdValidFormat: Boolean(igGraphDiag?.accountIdValidFormat),
        accountIdMasked: igGraphDiag?.accountIdMasked ?? null,
        apiVersion: igGraphDiag?.apiVersion || 'v26.0',
        endpointHost: igGraphDiag?.endpointHost || 'graph.facebook.com',
        connectionStatus: 'Error',
        authenticated: false,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: igTestUsername.trim() || 'instagram',
        followerCountReturned: false,
        followerCount: null,
        errorMessage: err?.message || 'Unable to reach Instagram Graph validation endpoint.',
        checkedAt: new Date().toISOString(),
        durationMs: 0
      });
    } finally {
      setIsValidatingIgToken(false);
    }
  };

  const handleReconnectIgGraphToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const tokenInput = igReconnectToken.trim();
    if (!tokenInput) {
      setIgReconnectFeedback({
        type: 'error',
        message: 'Enter a new Meta Instagram Graph API access token to reconnect.'
      });
      return;
    }

    setIsReconnectingIg(true);
    setIgReconnectFeedback(null);
    try {
      const tenantHeaders = buildIgTenantHeaders(true);

      const payload: Record<string, string> = {
        accessToken: tokenInput,
        testUsername: igTestUsername.trim() || 'instagram'
      };
      if (igTestAccountId.trim()) {
        payload.igBusinessAccountId = igTestAccountId.trim();
      }
      if (activeWorkspace?.id) payload.workspaceId = activeWorkspace.id;
      if (activeWorkspace?.organizationId) payload.organizationId = activeWorkspace.organizationId;
      if (activeClient?.id) payload.clientId = activeClient.id;

      const res = await authenticatedFetch('/api/instagram-graph/reconnect', {
        method: 'POST',
        headers: tenantHeaders,
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setIgReconnectFeedback({
          type: 'error',
          message:
            data?.errorMessage ||
            data?.error ||
            `Instagram reconnect failed (HTTP ${res.status}). Ensure you are signed in as an administrator.`
        });
        return;
      }

      setIgValidationResult(data);
      await fetchIgGraphDiag();

      const stillNeedsReauth =
        data?.connectionStatus === 'REAUTHORIZATION_REQUIRED' ||
        data?.connectionStatus === 'Authentication Failed' ||
        (data?.errorCode === 190 && data?.errorSubcode === 463);

      const persistenceFailed =
        data?.persistedInDatabase === false || data?.readbackVerified === false;

      if (stillNeedsReauth || !data?.authenticated || persistenceFailed) {
        setIgReconnectFeedback({
          type: 'error',
          message:
            data?.errorMessage ||
            (persistenceFailed
              ? 'Token authenticated with Meta but persistent Supabase storage/readback verification failed.'
              : 'The provided token could not be authenticated. Your existing Business Account ID was preserved.')
        });
      } else {
        setIgReconnectFeedback({
          type: 'success',
          message: `Instagram reconnected & persisted to Supabase (Business Account ID ${data?.accountIdMasked || 'preserved'}).`
        });
        setIsIgReconnectOpen(false);
      }
    } catch (err: any) {
      setIgReconnectFeedback({
        type: 'error',
        message: err?.message || 'Unable to reach Instagram reconnect endpoint.'
      });
    } finally {
      setIgReconnectToken('');
      setIsReconnectingIg(false);
    }
  };

  useEffect(() => {
    fetchSupabaseDiag();
    fetchSalesPilotDiag();
    fetchServerBuildVersion();
  }, []);

  useEffect(() => {
    setIgValidationResult(null);
    setIgReconnectFeedback(null);
    fetchIgGraphDiag();
  }, [activeWorkspace?.id, activeClient?.id, currentUser?.id]);

  const handleRunHealthCheck = async () => {
    setIsTestingHealth(true);
    setHealthTestResult(null);
    try {
      const res = await fetch(apiUrl('/api/provider-status/test'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          providerType,
          workspaceId: activeWorkspace?.id || '',
          clientId: activeClient?.id || ''
        })
      });
      const data = await res.json();
      setHealthTestResult(data);
      onRefreshProviderStatus();
    } catch (err: any) {
      setHealthTestResult({
        configured: false,
        providerName: 'External Lead API',
        status: 'Error',
        message: err.message || 'Health check ping failed.',
        isMock: false,
        endpointStatus: 'Ping Failed',
        authStatus: 'Unknown',
        lastSuccessfulRequest: 'None',
        lastError: err.message || 'Network error',
        responseTimeMs: 'N/A',
        isExternal: false
      });
    } finally {
      setIsTestingHealth(false);
    }
  };

  const handleDownloadSchema = () => {
    fetch('/supabase_schema.sql')
      .then((res) => res.text())
      .then((sql) => {
        const blob = new Blob([sql], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'supabase_schema.sql';
        link.click();
        URL.revokeObjectURL(url);
      })
      .catch(() => alert('Schema file ready at /supabase_schema.sql'));
  };

  const activeDiagnostics = healthTestResult || providerStatus;

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900 tracking-tight">System & Workspace Settings</h1>
        <p className="text-xs text-gray-500 mt-1">
          Configure lead provider credentials, health status, Google Workspace authentication, and tenant database policies.
        </p>
      </div>

      {/* Workspace Management Card */}
      <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
          <div className="flex items-center gap-2.5">
            <Building2 className="w-5 h-5 text-blue-600" />
            <div>
              <h2 className="text-base font-bold text-gray-900">Workspaces</h2>
              <p className="text-xs text-gray-500">
                Manage your isolated workspaces and tenant environments.
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              setWsNameInput('');
              setWsDescInput('');
              setWsModalError(null);
              setIsNewWsModalOpen(true);
            }}
            className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition-all shadow-xs"
          >
            <Plus className="w-4 h-4" /> Create Workspace
          </button>
        </div>

        <div className="space-y-2">
          {workspaces.length === 0 ? (
            <p className="text-xs text-gray-500 italic py-2">No workspaces found. Click "Create Workspace" to create your first workspace.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {workspaces.map((ws) => (
                <div key={ws.id} className={`p-3 rounded-xl border ${activeWorkspace?.id === ws.id ? 'bg-blue-50/70 border-blue-300' : 'bg-gray-50 border-gray-200'} flex items-center justify-between`}>
                  <div>
                    <h3 className="text-xs font-bold text-gray-900">{ws.name}</h3>
                    {ws.description && <p className="text-[11px] text-gray-500 mt-0.5">{ws.description}</p>}
                  </div>
                  {activeWorkspace?.id === ws.id && (
                    <span className="text-[10px] font-bold text-blue-700 bg-blue-100 px-2 py-0.5 rounded-full">Active</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Provider Diagnostics Card */}
      <div className="bg-slate-900 text-white rounded-2xl p-6 shadow-md border border-slate-800 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="text-base font-bold">Provider Diagnostics & Health</h2>
              <p className="text-xs text-slate-400">Live telemetry (API secrets & tokens remain strictly hidden)</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRunHealthCheck}
              disabled={isTestingHealth}
              className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-bold px-3.5 py-2 rounded-xl transition-all shadow-xs cursor-pointer"
            >
              {isTestingHealth ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Testing Provider API...
                </>
              ) : (
                <>
                  <Activity className="w-3.5 h-3.5" /> Test Provider Connection
                </>
              )}
            </button>
          </div>
        </div>

        {/* 6 Required Diagnostic Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {/* 1. Provider Name */}
          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
              <Server className="w-3 h-3 text-blue-400" /> Provider Name
            </p>
            <p className="text-sm font-bold text-white mt-1 truncate">{activeDiagnostics.providerName}</p>
          </div>

          {/* 2. Endpoint Status */}
          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
              <Zap className="w-3 h-3 text-purple-400" /> Endpoint Status
            </p>
            <p className="text-xs font-semibold text-slate-200 mt-1 truncate">{activeDiagnostics.endpointStatus || 'Configured'}</p>
          </div>

          {/* 3. Authentication Status */}
          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
              <Lock className="w-3 h-3 text-emerald-400" /> Authentication Status
            </p>
            <p className="text-xs font-semibold text-slate-200 mt-1 truncate">{activeDiagnostics.authStatus || 'Missing API Key'}</p>
          </div>

          {/* 4. Last Successful Request */}
          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
              <Clock className="w-3 h-3 text-emerald-400" /> Last Successful Request
            </p>
            <p className="text-xs font-bold text-emerald-400 mt-1 truncate">{activeDiagnostics.lastSuccessfulRequest || 'None yet'}</p>
          </div>

          {/* 5. Last Error */}
          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
              <AlertCircle className="w-3 h-3 text-amber-400" /> Last Error
            </p>
            <p className={`text-xs font-bold mt-1 truncate ${activeDiagnostics.lastError !== 'None' ? 'text-amber-400' : 'text-slate-400'}`}>
              {activeDiagnostics.lastError || 'None'}
            </p>
          </div>

          {/* 6. Response Time */}
          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400 flex items-center gap-1">
              <Activity className="w-3 h-3 text-blue-400" /> Response Time
            </p>
            <p className="text-xs font-bold text-blue-400 mt-1 truncate">{activeDiagnostics.responseTimeMs || 'N/A'}</p>
          </div>
        </div>

        <div className="p-3 bg-slate-800/50 rounded-xl border border-slate-700 text-xs text-slate-300 flex items-center justify-between">
          <span>Overall Status Message: <span className="font-bold text-white">{activeDiagnostics.message}</span></span>
          <span className="text-[10px] bg-slate-700 px-2 py-0.5 rounded text-slate-300 font-mono">Secrets Hidden</span>
        </div>
      </div>

      {/* SalesPilot Maps Business Discovery Diagnostics Card */}
      <div className="bg-slate-900 text-white rounded-2xl p-6 shadow-md border border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <Building2 className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-bold">SalesPilot Maps API Diagnostics</h2>
              <p className="text-xs text-slate-400">
                Primary Business Discovery Provider (uses server-side SALESPILOT_MAPS_API_URL)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={fetchSalesPilotDiag}
            disabled={isLoadingSalesPilotDiag}
            className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white text-xs font-bold px-3.5 py-2 rounded-xl border border-slate-700 transition-all cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSalesPilotDiag ? 'animate-spin' : ''}`} />
            Refresh Status
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400">API Connection</p>
            <p
              className={`text-xs font-bold mt-1 ${
                salesPilotDiag?.connectionStatus === 'Connected'
                  ? 'text-emerald-400'
                  : salesPilotDiag?.connectionStatus === 'Error'
                  ? 'text-red-400'
                  : 'text-amber-400'
              }`}
            >
              {salesPilotDiag?.connectionStatus || 'Checking...'}
            </p>
          </div>

          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400">Authentication Status</p>
            <p className="text-xs font-semibold text-slate-200 mt-1 truncate">
              {salesPilotDiag?.authStatus || 'Unknown'}
            </p>
          </div>

          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400">Response Time</p>
            <p className="text-xs font-bold text-blue-400 mt-1">
              {salesPilotDiag ? `${salesPilotDiag.lastResponseTimeMs} ms` : 'N/A'}
            </p>
          </div>

          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400">Businesses Retrieved</p>
            <p className="text-xs font-bold text-emerald-400 mt-1">
              {salesPilotDiag
                ? `${salesPilotDiag.lastBusinessesRetrieved} (Total: ${salesPilotDiag.totalBusinessesRetrieved})`
                : '0'}
            </p>
          </div>

          <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
            <p className="text-[10px] uppercase font-bold text-slate-400">Last Error</p>
            <p
              className={`text-xs font-bold mt-1 truncate ${
                salesPilotDiag?.lastError ? 'text-amber-400' : 'text-slate-400'
              }`}
              title={salesPilotDiag?.lastError || 'None'}
            >
              {salesPilotDiag?.lastError || 'None'}
            </p>
          </div>
        </div>

        <div className="p-3 bg-slate-800/50 rounded-xl border border-slate-700 text-xs text-slate-300 flex items-center justify-between gap-2">
          <span className="truncate">
            Endpoint: <span className="font-mono text-white">{salesPilotDiag?.endpointOrigin || 'Not Configured'}</span>
          </span>
          <span className="text-[10px] bg-slate-700 px-2 py-0.5 rounded text-slate-300 font-mono shrink-0">
            Requests: {salesPilotDiag?.requestCount ?? 0}
          </span>
        </div>

        {/* Build & Deployment Version Alignment */}
        <div className="p-3 bg-slate-800/60 rounded-xl border border-slate-700 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-slate-200 flex items-center gap-1.5">
              <GitBranch className="w-3.5 h-3.5 text-emerald-400" /> Build & Deployment Alignment
            </span>
            {serverBuildVersion && (
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                  serverBuildVersion.buildTag === clientBuildVersion.buildTag
                    ? 'bg-emerald-950 text-emerald-300 border-emerald-700'
                    : 'bg-amber-950 text-amber-300 border-amber-700'
                }`}
              >
                {serverBuildVersion.buildTag === clientBuildVersion.buildTag
                  ? 'Client & Backend Aligned'
                  : 'Version Mismatch'}
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
            <div>
              <span className="text-slate-400 block text-[10px] uppercase">Client Build Tag</span>
              <span className="font-mono text-slate-100">{clientBuildVersion.buildTag}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] uppercase">Backend Build Tag</span>
              <span className="font-mono text-slate-100">{serverBuildVersion?.buildTag || 'Checking...'}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] uppercase">Deployed Commit SHA</span>
              <span className="font-mono text-slate-100">
                {serverBuildVersion?.commitShortSha || clientBuildVersion.commitShortSha || 'Local / Unset'}
              </span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px] uppercase">Environment / Runtime</span>
              <span className="font-mono text-slate-100">
                {serverBuildVersion ? `${serverBuildVersion.environment} (${serverBuildVersion.runtime})` : 'Checking...'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Authenticated SalesPilot Maps Secret Fingerprint Diagnostic Card */}
      <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 pb-3">
          <div className="flex items-center gap-2.5">
            <Lock className="w-5 h-5 text-blue-600" />
            <div>
              <h2 className="text-base font-bold text-gray-900">SalesPilot Maps Secret Fingerprint</h2>
              <p className="text-xs text-gray-500">
                Administrator-only read-only check verifying SALESPILOT_MAPS_API_KEY via your active session.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCheckSecretFingerprint}
            disabled={isCheckingFingerprint}
            className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold px-4 py-2 rounded-xl transition-all shadow-xs cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isCheckingFingerprint ? 'animate-spin' : ''}`} />
            {isCheckingFingerprint ? 'Checking...' : 'Check SalesPilot Maps Secret Fingerprint'}
          </button>
        </div>

        {fingerprintError && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{fingerprintError}</span>
          </div>
        )}

        {authFingerprintDiag && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
            <div>
              <span className="text-[10px] font-bold text-gray-500 uppercase block">Configuration Status</span>
              <span
                className={`text-xs font-bold mt-1 inline-block px-2 py-0.5 rounded border ${
                  authFingerprintDiag.configured
                    ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                    : 'text-amber-800 bg-amber-50 border-amber-200'
                }`}
              >
                {authFingerprintDiag.configured ? 'Configured' : 'Not Configured'}
              </span>
            </div>

            <div>
              <span className="text-[10px] font-bold text-gray-500 uppercase block">
                8-Character SHA-256 Fingerprint
              </span>
              <code className="text-xs font-mono font-bold text-gray-900 mt-1 inline-block bg-white px-2 py-0.5 rounded border border-gray-200">
                {authFingerprintDiag.fingerprint ?? 'None'}
              </code>
            </div>
          </div>
        )}
      </div>

      {/* Instagram Graph API (Business Discovery) Token & Follower Retrieval Diagnostics Card */}
      <div className="bg-slate-900 text-white rounded-2xl p-6 shadow-md border border-slate-800 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-pink-400" />
            <div>
              <h2 className="text-base font-bold">Instagram Graph API Diagnostics</h2>
              <p className="text-xs text-slate-400">
                Authorized Meta Graph API &amp; Business Discovery verification (secrets never exposed)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={igTestAccountId}
              onChange={(e) => setIgTestAccountId(e.target.value)}
              placeholder="Account ID (optional)"
              aria-label="Optional numeric Instagram Business Account ID"
              className="bg-slate-800 border border-slate-700 text-xs text-white rounded-xl px-3 py-2 w-40 focus:outline-none focus:border-pink-400 font-mono"
            />
            <input
              type="text"
              value={igTestUsername}
              onChange={(e) => setIgTestUsername(e.target.value)}
              placeholder="Public Business IG handle"
              aria-label="Test Instagram username"
              className="bg-slate-800 border border-slate-700 text-xs text-white rounded-xl px-3 py-2 w-44 focus:outline-none focus:border-pink-400"
            />
            <button
              type="button"
              onClick={handleValidateIgGraphToken}
              disabled={isValidatingIgToken}
              className="flex items-center gap-1.5 bg-pink-600 hover:bg-pink-500 disabled:opacity-50 text-white text-xs font-bold px-3.5 py-2 rounded-xl transition-all cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isValidatingIgToken ? 'animate-spin' : ''}`} />
              {isValidatingIgToken ? 'Validating...' : 'Validate Token & Test Discovery'}
            </button>
            <button
              type="button"
              onClick={() => {
                setIgReconnectFeedback(null);
                setIsIgReconnectOpen((prev) => !prev);
              }}
              className="flex items-center gap-1.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold px-3.5 py-2 rounded-xl transition-all cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Reconnect Instagram
            </button>
          </div>
        </div>

        {(() => {
          const activeIg = igValidationResult || igGraphDiag;
          const activeReqDiag =
            igValidationResult?.requestDiagnostic || igGraphDiag?.lastRequestDiagnostic || null;
          const activeErrorCode =
            igValidationResult?.errorCode ??
            igGraphDiag?.lastErrorCode ??
            activeReqDiag?.errorCode ??
            null;
          const activeErrorSubcode =
            igValidationResult?.errorSubcode ??
            igGraphDiag?.lastErrorSubcode ??
            activeReqDiag?.errorSubcode ??
            null;
          const rawErrorText =
            igValidationResult?.errorMessage ||
            igGraphDiag?.lastError ||
            activeReqDiag?.errorMessage ||
            null;
          const isMetaExpired190_463 =
            activeIg?.connectionStatus === 'REAUTHORIZATION_REQUIRED' ||
            activeIg?.reauthorizationRequired === true ||
            (activeErrorCode === 190 &&
              (activeErrorSubcode === 463 ||
                activeErrorSubcode === 458 ||
                activeErrorSubcode === 459 ||
                activeErrorSubcode === 460 ||
                activeErrorSubcode === 467 ||
                /session has expired|access token has expired|token has expired|has been invalidated|session is invalid|not authorized/i.test(
                  rawErrorText || ''
                )));

          const status = isMetaExpired190_463
            ? 'REAUTHORIZATION_REQUIRED'
            : activeIg?.connectionStatus || 'Checking...';
          const isBusinessDiscoveryConnected =
            !isMetaExpired190_463 &&
            status === 'Connected' &&
            Boolean(activeIg?.authenticated) &&
            (activeIg?.endpointHost === 'graph.instagram.com'
              ? Boolean(
                  igValidationResult
                    ? igValidationResult.followerCountReturned
                    : igGraphDiag?.lastFollowerCountReturned
                )
              : Boolean(activeIg?.businessDiscoveryAccessible));

          const statusColor = isBusinessDiscoveryConnected
            ? 'text-emerald-400'
            : status === 'Not Tested' ||
              status === 'Not Configured' ||
              status === 'REAUTHORIZATION_REQUIRED'
            ? 'text-amber-400'
            : 'text-rose-400';

          const errorText = rawErrorText;
          const activeAccountProfile =
            igValidationResult?.accountProfile || igGraphDiag?.lastAccountProfile || null;
          const activePermDiag =
            igValidationResult?.permissionDiagnostics || igGraphDiag?.permissionDiagnostics || null;
          const activePageAssoc =
            igValidationResult?.pageAssociation || igGraphDiag?.pageAssociation || null;
          const activeDiagnosisSummary =
            igValidationResult?.diagnosisSummary || igGraphDiag?.diagnosisSummary || null;
          const runtimeStats = igGraphDiag?.runtimeStats;

          return (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
                  <p className="text-[10px] uppercase font-bold text-slate-400">Access Token</p>
                  <p
                    className={`text-xs font-bold mt-1 ${
                      !activeIg?.hasAccessToken || isMetaExpired190_463
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                    }`}
                  >
                    {activeIg
                      ? !activeIg.hasAccessToken
                        ? activeIg.persistedInDatabase
                          ? 'Decryption / Key Error'
                          : 'Missing'
                        : isMetaExpired190_463
                        ? 'Expired (Reauth Required)'
                        : activeIg.persistedInDatabase || activeIg.tokenSource === 'supabase'
                        ? 'Configured (Persisted)'
                        : 'Configured (Hidden)'
                      : 'Checking...'}
                  </p>
                </div>

                <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
                  <p className="text-[10px] uppercase font-bold text-slate-400">Business Account ID</p>
                  <p
                    className={`text-xs font-bold mt-1 truncate ${
                      activeIg?.hasAccountId && activeIg?.accountIdValidFormat
                        ? 'text-emerald-400'
                        : 'text-amber-400'
                    }`}
                  >
                    {activeIg
                      ? activeIg.hasAccountId
                        ? `${activeIg.accountIdMasked || 'Configured'}${activeIg.accountIdValidFormat ? '' : ' (Invalid)'}`
                        : 'Missing'
                      : 'Checking...'}
                  </p>
                </div>

                <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
                  <p className="text-[10px] uppercase font-bold text-slate-400">Graph API Version</p>
                  <p className="text-xs font-mono font-bold text-blue-300 mt-1">
                    {activeIg?.apiVersion || 'v26.0'}
                  </p>
                </div>

                <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
                  <p className="text-[10px] uppercase font-bold text-slate-400">Business Discovery</p>
                  <p className={`text-xs font-bold mt-1 break-all ${statusColor}`}>
                    {isBusinessDiscoveryConnected
                      ? 'Connected'
                      : status === 'Connected'
                      ? 'Not Verified'
                      : status}
                  </p>
                </div>

                <div className="bg-slate-800/80 p-3.5 rounded-xl border border-slate-700">
                  <p className="text-[10px] uppercase font-bold text-slate-400">follower_count Probe</p>
                  <p className="text-xs font-bold text-slate-200 mt-1 truncate">
                    {igValidationResult
                      ? igValidationResult.followerCountReturned && igValidationResult.followerCount !== null
                        ? `@${igValidationResult.testedUsername}: ${igValidationResult.followerCount.toLocaleString()}`
                        : 'Not Returned'
                      : igGraphDiag?.lastFollowerCountReturned && igGraphDiag?.lastFollowerCount !== null
                      ? `@${igGraphDiag.lastTestedUsername}: ${igGraphDiag.lastFollowerCount.toLocaleString()}`
                      : 'Not Tested'}
                  </p>
                </div>
              </div>

              {isIgReconnectOpen && (
                <form
                  onSubmit={handleReconnectIgGraphToken}
                  className="bg-slate-800/90 border border-amber-500/40 rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-amber-300">
                        Reconnect Instagram Graph API
                      </p>
                      <p className="text-[11px] text-slate-300">
                        Existing Business Account ID{' '}
                        <span className="font-mono font-bold text-white">
                          {activeIg?.accountIdMasked || '1784***7107'}
                        </span>{' '}
                        will be preserved. Access tokens are sent securely to the server and never exposed.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="password"
                      autoComplete="off"
                      value={igReconnectToken}
                      onChange={(e) => setIgReconnectToken(e.target.value)}
                      placeholder="Paste refreshed Meta Graph API access token"
                      aria-label="New Meta Instagram Graph API access token"
                      className="flex-1 bg-slate-900 border border-slate-700 text-xs text-white rounded-xl px-3 py-2 focus:outline-none focus:border-amber-400 font-mono"
                    />
                    <button
                      type="submit"
                      disabled={isReconnectingIg}
                      className="flex items-center justify-center gap-1.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-bold px-4 py-2 rounded-xl transition-all cursor-pointer shrink-0"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isReconnectingIg ? 'animate-spin' : ''}`} />
                      {isReconnectingIg ? 'Reconnecting...' : 'Save & Verify Connection'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIgReconnectToken('');
                        setIsIgReconnectOpen(false);
                      }}
                      className="bg-slate-700 hover:bg-slate-600 text-slate-200 text-xs font-bold px-3 py-2 rounded-xl transition-all cursor-pointer shrink-0"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              {igReconnectFeedback && (
                <div
                  className={`p-3 rounded-xl text-xs border ${
                    igReconnectFeedback.type === 'success'
                      ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-200'
                      : 'bg-rose-950/60 border-rose-700/70 text-rose-200'
                  }`}
                >
                  {igReconnectFeedback.message}
                </div>
              )}

              {runtimeStats && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] bg-slate-800/40 p-3 rounded-xl border border-slate-800">
                  <div>
                    <span className="text-slate-400 block text-[10px] uppercase">API Successes</span>
                    <span className="font-mono font-bold text-emerald-400">{runtimeStats.apiSuccesses}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[10px] uppercase">Permission Errors</span>
                    <span className="font-mono font-bold text-orange-400">{runtimeStats.permissionErrors}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[10px] uppercase">Unavailable Profiles</span>
                    <span className="font-mono font-bold text-slate-200">{runtimeStats.unavailableProfiles}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[10px] uppercase">Auth Failures</span>
                    <span className="font-mono font-bold text-rose-400">{runtimeStats.authFailures}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block text-[10px] uppercase">Auth Model / Host</span>
                    <span className="font-mono text-blue-300 truncate block">
                      {activeIg?.endpointHost || 'graph.facebook.com'}
                    </span>
                  </div>
                </div>
              )}

              {activeAccountProfile?.username && activeIg?.authenticated && (
                <div className="p-3 bg-emerald-950/50 border border-emerald-700/60 rounded-xl text-xs text-emerald-200 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Connected IG Account (Profile Verified):{' '}
                    <span className="font-bold text-white">@{activeAccountProfile.username}</span>
                    {activeAccountProfile.name ? ` (${activeAccountProfile.name})` : ''}
                    {activeAccountProfile.followersCount !== undefined
                      ? ` · Followers: ${activeAccountProfile.followersCount.toLocaleString()}`
                      : ''}
                  </span>
                  {igValidationResult && (
                    <span className="font-mono text-[11px] text-emerald-300">
                      {igValidationResult.businessDiscoveryAccessible
                        ? `Business Discovery OK · ${igValidationResult.durationMs}ms`
                        : `External Business Discovery: ${igValidationResult.businessDiscoveryStatus || igValidationResult.connectionStatus} · ${igValidationResult.durationMs}ms`}
                    </span>
                  )}
                </div>
              )}

              {(activePermDiag || activePageAssoc) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {activePermDiag && (
                    <div className="bg-slate-800/60 border border-slate-700/80 rounded-xl p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase text-slate-400">
                          Granted Token Permissions (/me/permissions)
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                            activePermDiag.allRequiredGranted === true
                              ? 'bg-emerald-900/60 text-emerald-300'
                              : activePermDiag.allRequiredGranted === false
                              ? 'bg-rose-900/60 text-rose-300'
                              : 'bg-slate-700 text-slate-300'
                          }`}
                        >
                          {activePermDiag.allRequiredGranted === true
                            ? 'Required Scopes Granted'
                            : activePermDiag.allRequiredGranted === false
                            ? 'Missing Scopes'
                            : 'Check Unavailable'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-300 font-mono break-all">
                        Granted:{' '}
                        {activePermDiag.grantedPermissions.length > 0
                          ? activePermDiag.grantedPermissions.join(', ')
                          : 'none'}
                      </p>
                      {activePermDiag.missingRequiredPermissions.length > 0 && (
                        <p className="text-[11px] text-rose-300 font-mono">
                          Missing Required: {activePermDiag.missingRequiredPermissions.join(', ')}
                        </p>
                      )}
                      {activePermDiag.checkError && (
                        <p className="text-[11px] text-amber-300 font-mono break-all">
                          {activePermDiag.checkError}
                        </p>
                      )}
                    </div>
                  )}

                  {activePageAssoc && (
                    <div className="bg-slate-800/60 border border-slate-700/80 rounded-xl p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold uppercase text-slate-400">
                          Facebook Page Association (/me/accounts)
                        </span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                            activePageAssoc.status === 'Linked'
                              ? 'bg-emerald-900/60 text-emerald-300'
                              : activePageAssoc.status === 'Not Linked'
                              ? 'bg-rose-900/60 text-rose-300'
                              : 'bg-slate-700 text-slate-300'
                          }`}
                        >
                          {activePageAssoc.status}
                        </span>
                      </div>
                      {activePageAssoc.pages.length > 0 ? (
                        <ul className="space-y-1 text-[11px] text-slate-300 font-mono">
                          {activePageAssoc.pages.map((p, idx) => (
                            <li key={`${p.pageIdMasked}-${idx}`}>
                              {p.pageName} ({p.pageIdMasked}) →{' '}
                              {p.igUsername ? `@${p.igUsername} (${p.igBusinessAccountIdMasked})` : 'No IG linked'}
                              {p.matchesTarget ? ' [Matched]' : ''}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-[11px] text-slate-400 font-mono">
                          {activePageAssoc.checkError || 'No Facebook Pages returned by /me/accounts.'}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {(errorText || activeReqDiag || activeDiagnosisSummary || isMetaExpired190_463) && (
                <div
                  className={`p-3 rounded-xl text-xs flex items-start gap-2 border ${
                    isMetaExpired190_463
                      ? 'bg-amber-950/60 border-amber-600/70 text-amber-100'
                      : 'bg-rose-950/70 border-rose-700/70 text-rose-200'
                  }`}
                >
                  <AlertCircle
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      isMetaExpired190_463 ? 'text-amber-400' : 'text-rose-400'
                    }`}
                  />
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className={`font-bold ${isMetaExpired190_463 ? 'text-amber-200' : 'text-rose-100'}`}>
                        {isMetaExpired190_463
                          ? 'REAUTHORIZATION_REQUIRED — Meta Instagram Session Expired'
                          : 'Meta Graph API Error'}
                      </p>
                      {isMetaExpired190_463 && (
                        <button
                          type="button"
                          onClick={() => {
                            setIgReconnectFeedback(null);
                            setIsIgReconnectOpen(true);
                          }}
                          className="inline-flex items-center gap-1 bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg transition-all cursor-pointer"
                        >
                          <KeyRound className="w-3 h-3" />
                          Reconnect Instagram
                        </button>
                      )}
                    </div>
                    {errorText && <p className="font-mono text-[11px] break-all">{errorText}</p>}
                    {activeReqDiag && (
                      <div
                        className={`font-mono text-[11px] space-y-0.5 pt-1 border-t break-all ${
                          isMetaExpired190_463
                            ? 'text-amber-200/90 border-amber-700/60'
                            : 'text-rose-300/90 border-rose-800/60'
                        }`}
                      >
                        <p>Endpoint: {activeReqDiag.endpoint}</p>
                        <p>Fields: {activeReqDiag.requestedFields}</p>
                        <p>
                          HTTP: {activeReqDiag.httpStatus ?? 'N/A'} · Code: {activeReqDiag.errorCode ?? 'N/A'} ·
                          Subcode: {activeReqDiag.errorSubcode ?? 'N/A'} · fbtrace_id:{' '}
                          {activeReqDiag.fbtraceId ?? 'N/A'}
                        </p>
                      </div>
                    )}
                    {activeDiagnosisSummary && (
                      <p className="text-[11px] text-amber-200 pt-1">{activeDiagnosisSummary}</p>
                    )}
                  </div>
                </div>
              )}
            </>
          );
        })()}
      </div>

      {/* Card 1: Lead Discovery Provider Abstraction */}
      <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-blue-600" />
            <div>
              <h2 className="text-base font-bold text-gray-900">Lead Discovery Data Provider</h2>
              <p className="text-xs text-gray-500">
                Select the active provider for business discovery and lead enrichment.
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-4 pt-2">
            <label className="block max-w-md space-y-1.5">
              <span className="text-xs font-semibold text-gray-700">Active provider</span>
              <select
                value={providerType}
                onChange={event => {
                  const nextProvider = event.target.value as LeadProviderConfig['providerType'];
                  setProviderType(nextProvider);
                  onUpdateProviderConfig({ providerType: nextProvider });
                }}
                className="w-full rounded-xl border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
              >
                <option value="salespilot-maps">SalesPilot Maps API (Primary Business Discovery)</option>
                <option value="wikidata">Wikidata SPARQL Query Service (Secondary / B2B Entities)</option>
              </select>
            </label>

          <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-2xl space-y-3">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="text-xs font-bold text-blue-900 uppercase tracking-wider">
                    Server-configured provider credentials
                  </h3>
                  <p className="text-xs text-blue-800">
                    {providerType === 'salespilot-maps'
                      ? 'SalesPilot Maps API uses server-configured endpoint and M2M credentials (SALESPILOT_MAPS_API_URL / SALESPILOT_MAPS_API_KEY) with automated website contact and Instagram follower enrichment.'
                      : 'Wikidata does not require an API key and is automatically configured.'}
                  </p>
                </div>
              </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={handleRunHealthCheck}
              disabled={isTestingHealth}
              className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold px-4 py-2.5 rounded-xl transition-all shadow-xs"
            >
              {isTestingHealth ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" /> Testing Provider Connection...
                </>
              ) : (
                <>
                  <Activity className="w-4 h-4" /> Run Live Provider Health Ping
                </>
              )}
            </button>
          </div>
        </div>
      </div>


      {/* Card 2: Google Workspace OAuth Integration */}
      <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-gray-900">Google Workspace & Sheets Integration</h2>
            <p className="text-xs text-gray-500">
              Required for exporting leads to Google Sheets and creating client spreadsheet files.
            </p>
          </div>

          <div>
            {isGoogleConnected ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                <CheckCircle2 className="w-4 h-4" /> Connected
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                Not Connected
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between bg-gray-50 p-4 rounded-xl border border-gray-200">
          <div>
            <p className="text-xs font-bold text-gray-800">
              {currentUser?.email || userEmail ? `Signed in as ${currentUser?.email || userEmail}` : 'Google Account Unlinked'}
            </p>
            <p className="text-[11px] text-gray-500 mt-0.5">
              Authorized Scopes: <code className="text-blue-700 bg-blue-50 px-1 py-0.5 rounded">spreadsheets</code>, <code className="text-blue-700 bg-blue-50 px-1 py-0.5 rounded">drive.file</code>
            </p>
          </div>

          <button
            onClick={async () => {
              if (currentUser && isGoogleConnected) {
                await googleSignOut();
              } else {
                await googleSignIn();
              }
            }}
            className="px-4 py-2 bg-white border border-gray-300 hover:bg-gray-100 text-gray-800 text-xs font-bold rounded-xl transition-colors shadow-xs"
          >
            {isGoogleConnected ? 'Disconnect Account' : 'Connect Google Account'}
          </button>
        </div>
      </div>

      {/* Card 3: Database & Supabase RLS Schema */}
      <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-gray-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-gray-900">Supabase Connection Diagnostics</h2>
            <p className="text-xs text-gray-500">
              Multi-tenant database connection telemetry (Keys and secret tokens are strictly hidden).
            </p>
          </div>

          <button
            onClick={handleDownloadSchema}
            className="flex items-center gap-1.5 bg-gray-100 hover:bg-gray-200 text-gray-800 text-xs font-semibold px-3 py-2 rounded-xl border border-gray-300"
          >
            <FileCode className="w-4 h-4 text-blue-600" /> Export SQL Schema
          </button>
        </div>

        {/* 4 Required Supabase Diagnostics Metrics */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
          <div>
            <span className="text-[10px] font-bold text-gray-500 uppercase block">Supabase URL</span>
            <span className={`text-xs font-bold mt-1 inline-block ${supabaseDiag?.supabaseUrlStatus === 'CONFIGURED' ? 'text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200' : 'text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200'}`}>
              {supabaseDiag?.supabaseUrlStatus || 'MISSING'}
            </span>
          </div>

          <div>
            <span className="text-[10px] font-bold text-gray-500 uppercase block">Supabase Client</span>
            <span className={`text-xs font-bold mt-1 inline-block ${supabaseDiag?.supabaseClientStatus === 'CONNECTED' ? 'text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200' : 'text-red-700 bg-red-50 px-2 py-0.5 rounded border border-red-200'}`}>
              {supabaseDiag?.supabaseClientStatus || 'FAILED'}
            </span>
          </div>

          <div>
            <span className="text-[10px] font-bold text-gray-500 uppercase block">Database Query</span>
            <span className={`text-xs font-bold mt-1 inline-block ${supabaseDiag?.databaseQueryStatus === 'PASS' ? 'text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200' : 'text-red-700 bg-red-50 px-2 py-0.5 rounded border border-red-200'}`}>
              {supabaseDiag?.databaseQueryStatus || 'FAIL'}
            </span>
          </div>

          <div>
            <span className="text-[10px] font-bold text-gray-500 uppercase block">Auth Service</span>
            <span className={`text-xs font-bold mt-1 inline-block ${supabaseDiag?.authServiceStatus === 'AVAILABLE' ? 'text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200' : 'text-red-700 bg-red-50 px-2 py-0.5 rounded border border-red-200'}`}>
              {supabaseDiag?.authServiceStatus || 'FAILED'}
            </span>
          </div>

          <div>
            <span className="text-[10px] font-bold text-gray-500 uppercase block">Server Auth Mode</span>
            <span
              className={`text-xs font-bold mt-1 inline-block px-2 py-0.5 rounded border ${
                supabaseDiag?.serviceRoleKeyStatus === 'VALID_SERVICE_ROLE'
                  ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                  : supabaseDiag?.serviceRoleKeyStatus === 'ANON_OR_PUBLISHABLE' || supabaseDiag?.serviceRoleKeyStatus === 'INVALID'
                  ? 'text-amber-800 bg-amber-50 border-amber-200'
                  : 'text-blue-700 bg-blue-50 border-blue-200'
              }`}
            >
              {supabaseDiag?.serviceRoleKeyStatus === 'VALID_SERVICE_ROLE'
                ? 'SERVICE_ROLE'
                : supabaseDiag?.serviceRoleKeyStatus === 'ANON_OR_PUBLISHABLE'
                ? 'USER_JWT_RLS (Anon Key Rejected)'
                : supabaseDiag?.serviceRoleKeyStatus === 'INVALID'
                ? 'USER_JWT_RLS (Invalid Key)'
                : 'USER_JWT_RLS'}
            </span>
          </div>
        </div>

        {(supabaseDiag?.serviceRoleKeyStatus === 'ANON_OR_PUBLISHABLE' || supabaseDiag?.serviceRoleKeyStatus === 'INVALID') && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900">
            <span className="font-bold">Service Role Key Notice:</span>{' '}
            {supabaseDiag.serviceRoleKeyStatus === 'ANON_OR_PUBLISHABLE'
              ? 'The configured server service key env var holds an anon/publishable key, not a service_role key. Server requests are safely enforcing user JWT + RLS.'
              : 'The configured server service key env var is invalid/malformed. Server requests are safely enforcing user JWT + RLS.'}
          </div>
        )}

        {supabaseDiag?.missingVariableNames && supabaseDiag.missingVariableNames.length > 0 && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
            <p className="font-bold flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 text-amber-600" /> Missing Required Deployment Environment Variables:
            </p>
            <ul className="list-disc pl-5 font-mono text-[11px] text-amber-800 space-y-0.5">
              {supabaseDiag.missingVariableNames.map((v: string) => (
                <li key={v}>{v}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900">
          <span className="font-bold">Row Level Security (RLS):</span> Multi-tenant client isolation is active across all database operations. All clients and search records are partitioned by <code className="bg-blue-100 px-1 py-0.5 rounded font-mono">workspace_id</code>.
        </div>
      </div>

      {/* Create Workspace Modal */}
      {isNewWsModalOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="text-base font-bold text-gray-900">Create New Workspace</h3>
              <button onClick={() => setIsNewWsModalOpen(false)} className="text-gray-400 hover:text-gray-600 font-bold">×</button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">Workspace Name</label>
                <input
                  type="text"
                  value={wsNameInput}
                  onChange={(e) => setWsNameInput(e.target.value)}
                  placeholder="e.g. Anjana Workspace"
                  className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">Description (Optional)</label>
                <input
                  type="text"
                  value={wsDescInput}
                  onChange={(e) => setWsDescInput(e.target.value)}
                  placeholder="e.g. Lead discovery and client management workspace"
                  className="w-full rounded-xl border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              {wsModalError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700">
                  {wsModalError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setIsNewWsModalOpen(false)}
                className="px-4 py-2 border border-gray-300 rounded-xl text-xs font-bold text-gray-700 hover:bg-gray-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isCreatingWs || !wsNameInput.trim()}
                onClick={async () => {
                  setIsCreatingWs(true);
                  setWsModalError(null);
                  try {
                    await onCreateWorkspace(wsNameInput.trim(), wsDescInput.trim());
                    setIsNewWsModalOpen(false);
                  } catch (err: any) {
                    setWsModalError(err.message || 'Failed to create workspace.');
                  } finally {
                    setIsCreatingWs(false);
                  }
                }}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-2"
              >
                {isCreatingWs ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : null} Create Workspace
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
