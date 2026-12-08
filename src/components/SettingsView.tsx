import React, { useState, useEffect } from 'react';
import {
  LeadProviderConfig,
  Workspace,
  ProviderStatusInfo,
  Client,
  BuildVersionInfo,
  Organization,
  WorkspacePreferences,
  WorkspacePlanUsage,
  PlanTierId,
  LeadRecord
} from '../types';
import {
  Building2,
  Database,
  CheckCircle2,
  Activity,
  Lock,
  Plus,
  FileCode,
  AlertCircle,
  RefreshCw,
  User,
  Users,
  FolderKanban,
  FileSpreadsheet,
  Plug,
  Download,
  Shield,
  ChevronDown,
  ChevronUp,
  LogOut,
  Sparkles,
  KeyRound
} from 'lucide-react';
import { googleSignIn, googleSignOut, updateUserPassword, resetPassword } from '../services/auth';
import { SupabaseDiagnosticStatus, testSupabaseHealth } from '../services/supabase';
import { apiUrl, authenticatedFetch } from '../services/apiClient';
import { getClientBuildVersionInfo } from '../shared/buildInfo';
import { PLAN_CATALOG } from '../shared/planConfig';
import { SupabaseDataService } from '../services/supabaseDataService';
import { TeamManagementView } from './TeamManagementView';
import { exportLeadsToCsv } from '../services/sheetsExport';
import { formatUserFriendlyError } from '../utils/errorMessages';

export type SettingsTab =
  | 'profile'
  | 'workspace'
  | 'team'
  | 'clients'
  | 'sheets'
  | 'services'
  | 'export'
  | 'security';

interface SettingsViewProps {
  organization?: Organization | null;
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  onSelectWorkspace?: (workspaceId: string) => void;
  onCreateWorkspace: (name: string, desc: string) => Promise<any>;
  onUpdateWorkspace?: (
    workspaceId: string,
    updates: {
      name?: string;
      description?: string;
      agencyName?: string;
      industry?: string;
      preferences?: Partial<WorkspacePreferences>;
    }
  ) => Promise<any>;
  workspacePreferences?: WorkspacePreferences;
  onSavePreferences?: (workspaceId: string, prefs: Partial<WorkspacePreferences>) => Promise<any>;
  planUsage?: WorkspacePlanUsage | null;
  onRefreshPlanUsage?: () => Promise<void> | void;
  providerConfig: LeadProviderConfig;
  onUpdateProviderConfig: (config: Partial<LeadProviderConfig>) => void;
  currentUser?: any;
  userEmail?: string;
  isGoogleConnected?: boolean;
  onGoogleAuthSuccess?: (user: any, token: string) => void;
  onGoogleDisconnected?: () => void;
  providerStatus: ProviderStatusInfo;
  onRefreshProviderStatus: () => void;
  clients: Client[];
  activeClient: Client | null;
  allLeads?: LeadRecord[];
  onSelectClient: (clientId: string) => void;
  onNavigateToClients?: () => void;
  onOpenOnboarding?: () => void;
  onSignOut?: () => Promise<void> | void;
  onNotify?: (variant: 'success' | 'error' | 'info' | 'warning', message: string) => void;
}

const SETTINGS_TABS: Array<{
  id: SettingsTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'workspace', label: 'Workspace', icon: Building2 },
  { id: 'team', label: 'Team Members', icon: Users },
  { id: 'clients', label: 'Clients', icon: FolderKanban },
  { id: 'sheets', label: 'Google Sheets', icon: FileSpreadsheet },
  { id: 'services', label: 'Connected Services', icon: Plug },
  { id: 'export', label: 'Data Export', icon: Download },
  { id: 'security', label: 'Account Security', icon: Shield }
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  organization = null,
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  onCreateWorkspace,
  onUpdateWorkspace,
  workspacePreferences,
  onSavePreferences,
  planUsage,
  onRefreshPlanUsage,
  providerConfig,
  onUpdateProviderConfig,
  currentUser,
  userEmail,
  isGoogleConnected,
  onGoogleAuthSuccess,
  onGoogleDisconnected,
  providerStatus,
  onRefreshProviderStatus,
  clients,
  activeClient,
  allLeads = [],
  onSelectClient,
  onNavigateToClients,
  onOpenOnboarding,
  onSignOut,
  onNotify
}) => {
  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsTab>('workspace');
  const [providerType, setProviderType] = useState<LeadProviderConfig['providerType']>(
    providerConfig?.providerType || 'salespilot-maps'
  );

  useEffect(() => {
    if (providerConfig?.providerType) {
      setProviderType(providerConfig.providerType);
    }
  }, [providerConfig?.providerType]);

  // Workspace profile & preferences form
  const [editWsName, setEditWsName] = useState(activeWorkspace?.name || '');
  const [editWsDesc, setEditWsDesc] = useState(activeWorkspace?.description || '');
  const [editAgencyName, setEditAgencyName] = useState(
    workspacePreferences?.agencyName || activeWorkspace?.agencyName || ''
  );
  const [editIndustry, setEditIndustry] = useState(
    workspacePreferences?.industry || activeWorkspace?.industry || ''
  );
  const [editDefaultCountry, setEditDefaultCountry] = useState(
    workspacePreferences?.defaultCountry || 'United States'
  );
  const [editDefaultMaxLeads, setEditDefaultMaxLeads] = useState<number>(
    workspacePreferences?.defaultMaxLeads || 20
  );
  const [isSavingWs, setIsSavingWs] = useState(false);

  useEffect(() => {
    setEditWsName(activeWorkspace?.name || '');
    setEditWsDesc(activeWorkspace?.description || '');
    setEditAgencyName(workspacePreferences?.agencyName || activeWorkspace?.agencyName || '');
    setEditIndustry(workspacePreferences?.industry || activeWorkspace?.industry || '');
    setEditDefaultCountry(workspacePreferences?.defaultCountry || 'United States');
    setEditDefaultMaxLeads(workspacePreferences?.defaultMaxLeads || 20);
  }, [activeWorkspace?.id, activeWorkspace?.name, workspacePreferences]);

  // Create workspace modal
  const [isNewWsModalOpen, setIsNewWsModalOpen] = useState(false);
  const [wsNameInput, setWsNameInput] = useState('');
  const [wsDescInput, setWsDescInput] = useState('');
  const [wsModalError, setWsModalError] = useState<string | null>(null);
  const [isCreatingWs, setIsCreatingWs] = useState(false);

  // Plan switching state
  const [isUpdatingPlan, setIsUpdatingPlan] = useState(false);

  // Security password form
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [securityMessage, setSecurityMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Diagnostics & System Tools (collapsed cleanly by default)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [isTestingHealth, setIsTestingHealth] = useState(false);
  const [healthTestResult, setHealthTestResult] = useState<ProviderStatusInfo | null>(null);
  const [supabaseDiag, setSupabaseDiag] = useState<SupabaseDiagnosticStatus | null>(null);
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
  const [schemaNotice, setSchemaNotice] = useState<string | null>(null);
  const clientBuildVersion = getClientBuildVersionInfo();

  const notify = (variant: 'success' | 'error' | 'info' | 'warning', message: string) => {
    if (onNotify) onNotify(variant, message);
  };

  const fetchServerBuildVersion = async () => {
    try {
      const res = await fetch(apiUrl('/api/version'));
      if (res.ok) setServerBuildVersion(await res.json());
    } catch {}
  };

  const fetchSalesPilotDiag = async () => {
    setIsLoadingSalesPilotDiag(true);
    try {
      const res = await fetch(apiUrl('/api/salespilot-maps/diagnostics'));
      if (res.ok) setSalesPilotDiag(await res.json());
    } catch {} finally {
      setIsLoadingSalesPilotDiag(false);
    }
  };

  const fetchSupabaseDiag = async () => {
    try {
      const res = await fetch(apiUrl('/api/supabase-status'));
      if (res.ok) {
        setSupabaseDiag(await res.json());
      } else {
        setSupabaseDiag(await testSupabaseHealth());
      }
    } catch {
      setSupabaseDiag(await testSupabaseHealth());
    }
  };

  useEffect(() => {
    fetchSupabaseDiag();
    fetchSalesPilotDiag();
    fetchServerBuildVersion();
  }, []);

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
        setFingerprintError(
          res.status === 401 || res.status === 403
            ? data?.error || 'Administrator permission is required to run this check.'
            : data?.error || `Check failed (HTTP ${res.status}).`
        );
        return;
      }
      setAuthFingerprintDiag({
        configured: Boolean(data?.configured),
        fingerprint: typeof data?.fingerprint === 'string' ? data.fingerprint : null
      });
    } catch {
      setFingerprintError('Unable to reach the diagnostic check endpoint.');
    } finally {
      setIsCheckingFingerprint(false);
    }
  };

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
      setHealthTestResult(await res.json());
      onRefreshProviderStatus();
    } catch (err: any) {
      setHealthTestResult({
        configured: false,
        providerName: 'Discovery Service',
        status: 'Error',
        message: formatUserFriendlyError(err, 'Connection test failed.'),
        isMock: false,
        endpointStatus: 'Unavailable',
        authStatus: 'Unknown',
        lastSuccessfulRequest: 'None',
        lastError: err?.message || 'Network error',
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
        setSchemaNotice('Schema SQL downloaded.');
      })
      .catch(() => setSchemaNotice('Schema template is available at /supabase_schema.sql.'));
  };

  const handleSaveWorkspaceSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setIsSavingWs(true);
    try {
      if (onUpdateWorkspace) {
        await onUpdateWorkspace(activeWorkspace.id, {
          name: editWsName.trim() || activeWorkspace.name,
          description: editWsDesc.trim(),
          agencyName: editAgencyName.trim(),
          industry: editIndustry.trim(),
          preferences: {
            agencyName: editAgencyName.trim(),
            industry: editIndustry.trim(),
            defaultCountry: editDefaultCountry.trim() || 'United States',
            defaultMaxLeads: editDefaultMaxLeads
          }
        });
      }
      if (onSavePreferences) {
        await onSavePreferences(activeWorkspace.id, {
          agencyName: editAgencyName.trim(),
          industry: editIndustry.trim(),
          defaultCountry: editDefaultCountry.trim() || 'United States',
          defaultMaxLeads: editDefaultMaxLeads
        });
      }
      notify('success', 'Workspace settings saved.');
    } catch (err: any) {
      notify('error', formatUserFriendlyError(err, 'Could not update workspace settings.'));
    } finally {
      setIsSavingWs(false);
    }
  };

  const handleChangePlanTier = async (tier: PlanTierId) => {
    if (!activeWorkspace) return;
    setIsUpdatingPlan(true);
    try {
      await SupabaseDataService.updateWorkspacePlan(activeWorkspace.id, tier);
      if (onRefreshPlanUsage) await onRefreshPlanUsage();
      notify('success', `Workspace plan switched to ${PLAN_CATALOG[tier].name}.`);
    } catch (err: any) {
      notify('error', formatUserFriendlyError(err, 'Could not update workspace plan.'));
    } finally {
      setIsUpdatingPlan(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecurityMessage(null);
    if (newPassword.length < 6) {
      setSecurityMessage({ type: 'error', text: 'Password must be at least 6 characters.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setSecurityMessage({ type: 'error', text: 'Passwords do not match.' });
      return;
    }
    setIsUpdatingPassword(true);
    try {
      await updateUserPassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setSecurityMessage({ type: 'success', text: 'Your password has been updated.' });
    } catch (err: any) {
      setSecurityMessage({
        type: 'error',
        text: formatUserFriendlyError(err, 'Could not update password. Please sign in again and retry.')
      });
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  const activeDiagnostics = healthTestResult || providerStatus;
  const resolvedEmail = currentUser?.email || userEmail || '';

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Settings</h1>
        <p className="text-sm text-slate-500 mt-1">
          Manage your profile, workspace preferences, team access, exports, and account security.
        </p>
      </div>

      {/* Horizontal Scrollable Tab Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-1.5 overflow-x-auto">
        <div className="flex items-center gap-1 min-w-max">
          {SETTINGS_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeSettingsTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSettingsTab(tab.id)}
                className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: PROFILE */}
      {activeSettingsTab === 'profile' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-5">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center font-bold text-lg uppercase">
                {(resolvedEmail || 'U').charAt(0)}
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {currentUser?.user_metadata?.full_name || resolvedEmail || 'Account User'}
                </h2>
                <p className="text-xs text-slate-500">{resolvedEmail || 'Signed-in account'}</p>
              </div>
            </div>
            {onOpenOnboarding && (
              <button
                type="button"
                onClick={onOpenOnboarding}
                className="min-h-[42px] px-4 py-2 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold rounded-xl inline-flex items-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-4 h-4" /> Re-open Setup Guide
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
              <span className="text-slate-500 block">Organization</span>
              <span className="text-sm font-semibold text-slate-900 mt-1 block">
                {organization?.name || 'Personal Organization'}
              </span>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
              <span className="text-slate-500 block">Active Workspace</span>
              <span className="text-sm font-semibold text-slate-900 mt-1 block">
                {activeWorkspace?.name || 'None'}
              </span>
            </div>
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
              <span className="text-slate-500 block">Clients Managed</span>
              <span className="text-sm font-semibold text-slate-900 mt-1 block tabular-nums">
                {clients.length}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: WORKSPACE & PLAN QUOTAS */}
      {activeSettingsTab === 'workspace' && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Active Workspace Details</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Customize your workspace name, business branding, and default lead search settings.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setWsNameInput('');
                  setWsDescInput('');
                  setWsModalError(null);
                  setIsNewWsModalOpen(true);
                }}
                className="min-h-[40px] inline-flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-4 py-2 rounded-xl cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" /> Create Workspace
              </button>
            </div>

            {activeWorkspace && (
              <form onSubmit={handleSaveWorkspaceSettings} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">Workspace Name</label>
                    <input
                      type="text"
                      value={editWsName}
                      onChange={(e) => setEditWsName(e.target.value)}
                      className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">Business or Agency Name</label>
                    <input
                      type="text"
                      value={editAgencyName}
                      onChange={(e) => setEditAgencyName(e.target.value)}
                      placeholder="e.g. Growth Partner Agency"
                      className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">Primary Industry</label>
                    <input
                      type="text"
                      value={editIndustry}
                      onChange={(e) => setEditIndustry(e.target.value)}
                      placeholder="e.g. B2B SaaS, Healthcare, Marketing"
                      className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">Default Country</label>
                    <input
                      type="text"
                      value={editDefaultCountry}
                      onChange={(e) => setEditDefaultCountry(e.target.value)}
                      placeholder="United States"
                      className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">Description</label>
                    <input
                      type="text"
                      value={editWsDesc}
                      onChange={(e) => setEditWsDesc(e.target.value)}
                      placeholder="Short workspace description"
                      className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">Default Leads per Search</label>
                    <select
                      value={editDefaultMaxLeads}
                      onChange={(e) => setEditDefaultMaxLeads(Number(e.target.value))}
                      className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value={10}>10 leads</option>
                      <option value={20}>20 leads</option>
                      <option value={35}>35 leads</option>
                      <option value={50}>50 leads</option>
                    </select>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isSavingWs}
                    className="min-h-[42px] px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    {isSavingWs ? 'Saving...' : 'Save Workspace Settings'}
                  </button>
                </div>
              </form>
            )}

            {/* Switch Workspaces */}
            <div className="pt-4 border-t border-slate-100 space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                All Workspaces ({workspaces.length})
              </h3>
              {workspaces.length === 0 ? (
                <p className="text-xs text-slate-500">No workspaces created yet.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {workspaces.map((ws) => {
                    const isActive = activeWorkspace?.id === ws.id;
                    return (
                      <div
                        key={ws.id}
                        className={`p-3.5 rounded-xl border flex items-center justify-between gap-2 ${
                          isActive ? 'bg-blue-50/60 border-blue-300' : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <h4 className="text-xs font-bold text-slate-900 truncate">{ws.name}</h4>
                          {ws.description && (
                            <p className="text-[11px] text-slate-500 truncate mt-0.5">{ws.description}</p>
                          )}
                        </div>
                        {isActive ? (
                          <span className="text-[11px] font-semibold text-blue-700 bg-blue-100 px-2.5 py-0.5 rounded-md shrink-0">
                            Active
                          </span>
                        ) : onSelectWorkspace ? (
                          <button
                            type="button"
                            onClick={() => onSelectWorkspace(ws.id)}
                            className="text-xs font-semibold text-blue-600 hover:underline shrink-0 cursor-pointer"
                          >
                            Switch
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Configurable Plan & Usage Quotas Card */}
          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Plan Tier & Workspace Usage</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Track workspace capacity across clients, team seats, and monthly searches.
                </p>
              </div>
              {planUsage && (
                <span className="text-xs font-semibold px-3 py-1 rounded-lg bg-slate-100 text-slate-800 border border-slate-200">
                  {planUsage.tierName} Tier {planUsage.enforcementEnabled ? '• Strict Quotas Active' : '• Flexible Monitoring'}
                </span>
              )}
            </div>

            {planUsage && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="flex justify-between text-xs font-semibold text-slate-700 mb-1.5">
                    <span>Clients</span>
                    <span>{planUsage.usage.clientsCount} / {planUsage.limits.maxClients}</span>
                  </div>
                  <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-blue-600 rounded-full"
                      style={{ width: `${Math.min(100, Math.round((planUsage.usage.clientsCount / Math.max(1, planUsage.limits.maxClients)) * 100))}%` }}
                    />
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="flex justify-between text-xs font-semibold text-slate-700 mb-1.5">
                    <span>Monthly Searches</span>
                    <span>{planUsage.usage.searchesThisMonth} / {planUsage.limits.monthlySearchLimit}</span>
                  </div>
                  <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-600 rounded-full"
                      style={{ width: `${Math.min(100, Math.round((planUsage.usage.searchesThisMonth / Math.max(1, planUsage.limits.monthlySearchLimit)) * 100))}%` }}
                    />
                  </div>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="flex justify-between text-xs font-semibold text-slate-700 mb-1.5">
                    <span>Saved Leads</span>
                    <span>{planUsage.usage.savedLeadsCount}</span>
                  </div>
                  <p className="text-[11px] text-slate-500">Up to {planUsage.limits.maxLeadsPerSearch} leads per search</p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
              {(Object.keys(PLAN_CATALOG) as PlanTierId[]).map((tierId) => {
                const tier = PLAN_CATALOG[tierId];
                const isSelected = planUsage?.tier === tierId;
                return (
                  <div
                    key={tierId}
                    className={`p-4 rounded-xl border flex flex-col justify-between gap-3 ${
                      isSelected ? 'border-blue-600 bg-blue-50/50' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div>
                      <div className="text-sm font-bold text-slate-900">{tier.name}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{tier.tagline}</div>
                      <ul className="mt-2.5 space-y-1 text-[11px] text-slate-600 tabular-nums">
                        <li>• Up to {tier.limits.maxClients} clients</li>
                        <li>• {tier.limits.monthlySearchLimit} searches / mo</li>
                        <li>• {tier.limits.maxTeamMembers} team seats</li>
                      </ul>
                    </div>
                    <button
                      type="button"
                      disabled={isSelected || isUpdatingPlan}
                      onClick={() => handleChangePlanTier(tierId)}
                      className={`min-h-[36px] w-full rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-600 text-white cursor-default'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                      }`}
                    >
                      {isSelected ? 'Current Tier' : `Select ${tier.name}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: TEAM MEMBERS */}
      {activeSettingsTab === 'team' && (
        <div className="space-y-4">
          <TeamManagementView organization={organization} currentUser={currentUser} embedded />
        </div>
      )}

      {/* TAB 4: CLIENTS OVERVIEW */}
      {activeSettingsTab === 'clients' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Clients in {activeWorkspace?.name || 'Workspace'}</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Switch your active client or open full client campaign management.
              </p>
            </div>
            {onNavigateToClients && (
              <button
                type="button"
                onClick={onNavigateToClients}
                className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                Manage All Clients
              </button>
            )}
          </div>

          {clients.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">No clients created in this workspace yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {clients.map((client) => {
                const count = allLeads.filter((l) => l.clientId === client.id).length;
                const isSelected = activeClient?.id === client.id;
                return (
                  <div key={client.id} className="py-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-slate-900">{client.name}</div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {client.niche} • {count} saved leads
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectClient(client.id)}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50 text-blue-700 border border-blue-200'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                      }`}
                    >
                      {isSelected ? 'Active Client' : 'Set Active'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: GOOGLE SHEETS */}
      {activeSettingsTab === 'sheets' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Google Sheets Export Integration</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Connect your Google account once to create client spreadsheets and export clean lead tables directly.
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold border self-start sm:self-auto ${
                isGoogleConnected
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              {isGoogleConnected ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" /> Connected
                </>
              ) : (
                'Not Connected'
              )}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div>
              <p className="text-xs font-bold text-slate-900">
                {resolvedEmail ? `Account: ${resolvedEmail}` : 'Link your Google Account'}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                We only request spreadsheet creation and file access for sheets created by this app.
              </p>
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  if (currentUser && isGoogleConnected) {
                    await googleSignOut();
                    if (onGoogleDisconnected) onGoogleDisconnected();
                    notify('info', 'Google Sheets disconnected.');
                  } else {
                    const res = await googleSignIn();
                    if (res && onGoogleAuthSuccess) onGoogleAuthSuccess(currentUser, res.accessToken);
                    notify('success', 'Google Sheets connected.');
                  }
                } catch (err: any) {
                  notify('error', formatUserFriendlyError(err, 'Google authorization could not be completed.'));
                }
              }}
              className="min-h-[42px] px-4 py-2 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-semibold rounded-xl cursor-pointer shrink-0"
            >
              {isGoogleConnected ? 'Disconnect Google Sheets' : 'Connect Google Account'}
            </button>
          </div>
        </div>
      )}

      {/* TAB 6: CONNECTED SERVICES + COLLAPSIBLE SYSTEM DIAGNOSTICS */}
      {activeSettingsTab === 'services' && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
            <div className="border-b border-slate-100 pb-4">
              <h2 className="text-base font-bold text-slate-900">Lead Discovery Data Sources</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Choose your preferred discovery engine and monitor connection readiness.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900">Business Maps</span>
                  <span className="text-[11px] font-semibold text-emerald-700">
                    {salesPilotDiag?.connectionStatus === 'Connected' ? 'Ready' : salesPilotDiag?.connectionStatus || 'Checking'}
                  </span>
                </div>
                <p className="text-xs text-slate-600">Finds local & regional B2B companies, addresses, websites, and phone numbers.</p>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900">Wikidata Directory</span>
                  <span className="text-[11px] font-semibold text-emerald-700">Ready</span>
                </div>
                <p className="text-xs text-slate-600">Public company & executive records across countries and industries.</p>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900">Website & Instagram Finder</span>
                  <span className="text-[11px] font-semibold text-emerald-700">Active</span>
                </div>
                <p className="text-xs text-slate-600">Extracts public contact emails and Instagram profiles from company websites.</p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pt-2">
              <label className="block max-w-md w-full space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Default Discovery Source</span>
                <select
                  value={providerType}
                  onChange={(event) => {
                    const nextProvider = event.target.value as LeadProviderConfig['providerType'];
                    setProviderType(nextProvider);
                    onUpdateProviderConfig({ providerType: nextProvider });
                  }}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900"
                >
                  <option value="salespilot-maps">Business Maps & Website Discovery (Recommended)</option>
                  <option value="wikidata">Public Company & Executive Directory</option>
                </select>
              </label>

              <button
                type="button"
                onClick={handleRunHealthCheck}
                disabled={isTestingHealth}
                className="min-h-[42px] inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold px-4 py-2 rounded-xl cursor-pointer shrink-0"
              >
                <Activity className={`w-4 h-4 ${isTestingHealth ? 'animate-spin' : ''}`} />
                {isTestingHealth ? 'Checking...' : 'Test Discovery Connection'}
              </button>
            </div>
          </div>

          {/* Collapsible System & Admin Diagnostics (Keeps customer UI clean while retaining admin tools & test contract) */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <button
              type="button"
              onClick={() => setDiagnosticsOpen((prev) => !prev)}
              className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50 cursor-pointer"
            >
              <div>
                <h3 className="text-sm font-bold text-slate-900">System & Administrator Diagnostics</h3>
                <p className="text-xs text-slate-500">
                  Technical health telemetry, database status, and administrator credential verification.
                </p>
              </div>
              {diagnosticsOpen ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
            </button>

            <div className={`${diagnosticsOpen ? 'block' : 'hidden'} p-6 pt-2 border-t border-slate-100 space-y-5`}>
              {/* Provider Telemetry */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-slate-500 block">Provider</span>
                  <span className="font-semibold text-slate-900">{activeDiagnostics.providerName}</span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-slate-500 block">Status</span>
                  <span className="font-semibold text-slate-900">{activeDiagnostics.status} ({activeDiagnostics.endpointStatus})</span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-slate-500 block">Response Time</span>
                  <span className="font-semibold text-slate-900 tabular-nums">{activeDiagnostics.responseTimeMs || 'N/A'}</span>
                </div>
              </div>

              {/* SalesPilot Maps Secret Fingerprint Check */}
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-blue-600" /> SalesPilot Maps Secret Fingerprint
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Administrator check verifying server credential configuration without exposing keys.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={fetchSalesPilotDiag}
                      disabled={isLoadingSalesPilotDiag}
                      className="px-3 py-2 bg-white border border-slate-200 hover:bg-slate-100 text-xs font-semibold rounded-xl cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 inline mr-1 ${isLoadingSalesPilotDiag ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={handleCheckSecretFingerprint}
                      disabled={isCheckingFingerprint}
                      className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
                    >
                      {isCheckingFingerprint ? 'Checking...' : 'Check SalesPilot Maps Secret Fingerprint'}
                    </button>
                  </div>
                </div>

                {fingerprintError && (
                  <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" /> {fingerprintError}
                  </div>
                )}

                {authFingerprintDiag && (
                  <div className="flex items-center gap-4 text-xs bg-white p-3 rounded-lg border border-slate-200">
                    <span>Configured: <strong>{authFingerprintDiag.configured ? 'Yes' : 'No'}</strong></span>
                    <span>Fingerprint: <code className="font-mono">{authFingerprintDiag.fingerprint ?? 'None'}</code></span>
                  </div>
                )}
              </div>

              {/* Supabase & Version Diagnostics */}
              <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-blue-600" /> Database & Build Status
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadSchema}
                    className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-200 cursor-pointer"
                  >
                    <FileCode className="w-3.5 h-3.5 text-blue-600" /> Export SQL Schema
                  </button>
                </div>
                {schemaNotice && <p className="text-xs text-emerald-700">{schemaNotice}</p>}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div><span className="text-slate-500 block text-[11px]">Supabase URL</span><strong>{supabaseDiag?.supabaseUrlStatus || 'CHECKING'}</strong></div>
                  <div><span className="text-slate-500 block text-[11px]">Query Check</span><strong>{supabaseDiag?.databaseQueryStatus || 'CHECKING'}</strong></div>
                  <div><span className="text-slate-500 block text-[11px]">Auth Service</span><strong>{supabaseDiag?.authServiceStatus || 'CHECKING'}</strong></div>
                  <div><span className="text-slate-500 block text-[11px]">Build Tag</span><strong className="font-mono">{serverBuildVersion?.buildTag || clientBuildVersion.buildTag}</strong></div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 7: DATA EXPORT */}
      {activeSettingsTab === 'export' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="border-b border-slate-100 pb-4">
            <h2 className="text-base font-bold text-slate-900">Workspace & Client Data Export</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Download your saved leads and client lists anytime in spreadsheet-ready CSV format.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Active Client CSV</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {activeClient
                    ? `Download all leads saved under "${activeClient.name}".`
                    : 'Select a client in the top bar first.'}
                </p>
              </div>
              <button
                type="button"
                disabled={!activeClient || allLeads.filter((l) => l.clientId === activeClient.id).length === 0}
                onClick={() => {
                  if (!activeClient) return;
                  const clientLeads = allLeads.filter((l) => l.clientId === activeClient.id);
                  exportLeadsToCsv(activeClient.name, clientLeads);
                }}
                className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Export Client CSV
              </button>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Complete Workspace Backup ({allLeads.length} leads)</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Download every saved lead across all clients in {activeWorkspace?.name || 'this workspace'}.
                </p>
              </div>
              <button
                type="button"
                disabled={allLeads.length === 0}
                onClick={() => exportLeadsToCsv(activeWorkspace?.name || 'Workspace', allLeads)}
                className="min-h-[40px] px-4 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> Download All Workspace Leads
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 8: ACCOUNT SECURITY */}
      {activeSettingsTab === 'security' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <KeyRound className="w-4 h-4 text-blue-600" />
              <h2 className="text-base font-bold text-slate-900">Change Password</h2>
            </div>

            {securityMessage && (
              <div
                className={`p-3 rounded-xl text-xs border ${
                  securityMessage.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-red-50 border-red-200 text-red-700'
                }`}
              >
                {securityMessage.text}
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">New Password</label>
                <input
                  type="password"
                  minLength={6}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Confirm New Password</label>
                <input
                  type="password"
                  minLength={6}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <button
                type="submit"
                disabled={isUpdatingPassword}
                className="min-h-[42px] px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                {isUpdatingPassword ? 'Updating...' : 'Update Password'}
              </button>
            </form>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
              <Shield className="w-4 h-4 text-emerald-600" />
              <h2 className="text-base font-bold text-slate-900">Session & Tenant Security</h2>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Your workspaces, clients, and saved lead lists are protected by authenticated session tokens and workspace-level access controls.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              {resolvedEmail && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await resetPassword(resolvedEmail);
                      setSecurityMessage({
                        type: 'success',
                        text: `Password reset instructions sent to ${resolvedEmail}.`
                      });
                    } catch (err: any) {
                      setSecurityMessage({
                        type: 'error',
                        text: formatUserFriendlyError(err, 'Could not send reset email.')
                      });
                    }
                  }}
                  className="min-h-[42px] px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-xl cursor-pointer"
                >
                  Send Password Reset Email
                </button>
              )}
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  className="min-h-[42px] px-4 py-2 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold rounded-xl inline-flex items-center gap-2 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" /> Sign Out of Account
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create Workspace Modal */}
      {isNewWsModalOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-new-ws-title"
        >
          <div className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="settings-new-ws-title" className="text-base font-bold text-slate-900">Create New Workspace</h3>
              <button
                type="button"
                onClick={() => setIsNewWsModalOpen(false)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 font-bold p-1 cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Workspace Name</label>
                <input
                  type="text"
                  value={wsNameInput}
                  onChange={(e) => setWsNameInput(e.target.value)}
                  placeholder="e.g. North America Sales"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Description (Optional)</label>
                <input
                  type="text"
                  value={wsDescInput}
                  onChange={(e) => setWsDescInput(e.target.value)}
                  placeholder="e.g. Outbound prospecting workspace"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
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
                className="min-h-[40px] px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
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
                    notify('success', `Workspace "${wsNameInput.trim()}" created.`);
                  } catch (err: any) {
                    setWsModalError(formatUserFriendlyError(err, 'Could not create workspace.'));
                  } finally {
                    setIsCreatingWs(false);
                  }
                }}
                className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold flex items-center gap-2 cursor-pointer"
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
