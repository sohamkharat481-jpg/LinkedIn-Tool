import React, { useState, useMemo } from 'react';
import {
  Client,
  LeadRecord,
  SearchHistoryRecord,
  ProviderStatusInfo,
  WorkspacePlanUsage,
  Workspace
} from '../types';
import {
  Users,
  Search,
  UserCheck,
  ArrowRight,
  FileSpreadsheet,
  AlertCircle,
  RefreshCw,
  Linkedin,
  Instagram,
  Mail,
  Phone,
  TrendingUp,
  PlusCircle,
  Sparkles,
  Clock,
  AlertTriangle,
  Database
} from 'lucide-react';
import { NavTab } from './Sidebar';
import { RecoveryView } from './RecoveryView';

interface DashboardViewProps {
  workspaceId?: string;
  activeWorkspace?: Workspace | null;
  clients: Client[];
  activeClient: Client | null;
  allLeads: LeadRecord[];
  allSearches: SearchHistoryRecord[];
  onNavigate: (tab: NavTab) => void;
  onOpenClient: (client: Client) => void;
  onSelectClient: (clientId: string) => void;
  onStartLeadSearch: () => void;
  providerStatus: ProviderStatusInfo;
  planUsage?: WorkspacePlanUsage | null;
  isGoogleConnected: boolean;
  isConnectingSheets?: boolean;
  sheetsAuthError?: string | null;
  onConnectSheets: () => void;
  onDisconnectSheets?: () => void;
  onOpenExportModal: (leads: LeadRecord[], clientName?: string) => void;
  currentGeneratedLeadsCount?: number;
  userEmail: string;
  onSignOut: () => void;
  isLoadingData?: boolean;
  supabaseError?: string | null;
  onRetryData?: () => void;
  onRefreshProviderStatus?: () => void;
  onboardingCompleted?: boolean;
  onOpenOnboarding?: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  workspaceId,
  activeWorkspace,
  clients,
  activeClient,
  allLeads,
  allSearches,
  onNavigate,
  onOpenClient,
  onSelectClient,
  onStartLeadSearch,
  isGoogleConnected,
  isConnectingSheets = false,
  sheetsAuthError = null,
  onConnectSheets,
  onDisconnectSheets,
  onOpenExportModal,
  currentGeneratedLeadsCount = 0,
  userEmail,
  isLoadingData = false,
  supabaseError = null,
  onRetryData,
  onboardingCompleted = true,
  onOpenOnboarding
}) => {
  const [clientSelectionError, setClientSelectionError] = useState<string | null>(null);
  const [scopeMode, setScopeMode] = useState<'workspace' | 'client'>('workspace');
  const [showRecovery, setShowRecovery] = useState(false);

  const targetLeads = useMemo(
    () =>
      scopeMode === 'client' && activeClient
        ? allLeads.filter((l) => (l.clientId || (l as any).client_id) === activeClient.id)
        : allLeads,
    [allLeads, scopeMode, activeClient]
  );

  const targetSearches = useMemo(
    () =>
      scopeMode === 'client' && activeClient
        ? allSearches.filter((s) => (s.clientId || (s as any).client_id) === activeClient.id)
        : allSearches,
    [allSearches, scopeMode, activeClient]
  );

  // Strict real-data SaaS metrics (never fabricated)
  const savedLeadsCount = targetLeads.length;
  const searchCandidatesSum = targetSearches.reduce(
    (sum, s) => sum + (s.candidatesFound ?? (s as any).candidates_found ?? 0),
    0
  );
  const totalDiscoveredLeadsCount = Math.max(savedLeadsCount, searchCandidatesSum);

  const linkedInLeadsCount = targetLeads.filter((l) => Boolean(l.linkedInProfileUrl && l.linkedInProfileUrl.trim())).length;
  const instagramLeadsCount = targetLeads.filter(
    (l) => Boolean((l.instagramUsername && l.instagramUsername.trim()) || (l.instagramProfileUrl && l.instagramProfileUrl.trim()))
  ).length;
  const emailLeadsCount = targetLeads.filter((l) => Boolean(l.businessEmail && l.businessEmail.trim())).length;
  const phoneLeadsCount = targetLeads.filter((l) => Boolean(l.businessPhone && l.businessPhone.trim())).length;

  const totalFinalSearchLeads = targetSearches.reduce(
    (sum, s) => sum + (s.finalLeadCount ?? (s as any).final_lead_count ?? 0),
    0
  );
  const discoverySuccessRate =
    searchCandidatesSum > 0
      ? Math.min(100, Math.round((totalFinalSearchLeads / searchCandidatesSum) * 100))
      : targetSearches.length > 0 && savedLeadsCount > 0
        ? 100
        : 0;

  const recentSearches = targetSearches.slice(0, 5);

  const recentActivity = useMemo(() => {
    const events: Array<{ id: string; timestamp: string; title: string; subtitle: string; type: 'search' | 'lead' }> = [];
    targetSearches.slice(0, 4).forEach((s) => {
      const ts = s.searchDate || (s as any).created_at || new Date().toISOString();
      const count = s.finalLeadCount ?? (s as any).final_lead_count ?? 0;
      events.push({
        id: `search-${s.id}`,
        timestamp: ts,
        title: `Search for ${s.clientName || 'Client'}`,
        subtitle: `${count} qualified lead(s) found in ${s.filters?.country || 'target region'}`,
        type: 'search'
      });
    });
    targetLeads.slice(0, 4).forEach((l) => {
      const ts = l.createdAt || l.dateAdded || new Date().toISOString();
      events.push({
        id: `lead-${l.id}`,
        timestamp: ts,
        title: l.companyName || l.fullName,
        subtitle: `Saved to client • Status: ${l.status}`,
        type: 'lead'
      });
    });
    return events
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 6);
  }, [targetSearches, targetLeads]);

  const handleStartSearchClick = () => {
    if (!activeClient) {
      setClientSelectionError('Please select or create an active client before starting a lead search.');
      return;
    }
    setClientSelectionError(null);
    onStartLeadSearch();
  };

  return (
    <div className="space-y-6">
      {/* Database Error Notice */}
      {supabaseError && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-amber-900 text-sm">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <p className="font-semibold">Connection Notice</p>
              <p className="text-xs text-amber-800">{supabaseError}</p>
            </div>
          </div>
          {onRetryData && (
            <button
              type="button"
              onClick={onRetryData}
              className="min-h-[38px] text-xs font-semibold px-3 py-1.5 bg-amber-100 hover:bg-amber-200 rounded-xl text-amber-900 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Retry
            </button>
          )}
        </div>
      )}

      {/* Onboarding Incomplete Callout */}
      {!onboardingCompleted && onOpenOnboarding && (
        <div className="bg-white border border-blue-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="p-2 bg-blue-50 text-blue-600 rounded-xl shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">Complete your workspace setup</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Add your agency name, industry preferences, and starter client in a quick guided walkthrough.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenOnboarding}
            className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 cursor-pointer shrink-0 self-start sm:self-auto"
          >
            Continue Setup <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Clean SaaS Header Card */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500">
            <span>{activeWorkspace?.agencyName || activeWorkspace?.name || 'Workspace Overview'}</span>
            {activeWorkspace?.industry && <span>• {activeWorkspace.industry}</span>}
          </div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Lead Discovery Dashboard</h1>
          <p className="text-sm text-slate-600 max-w-2xl">
            Track discovered B2B prospects, channel coverage, and client pipelines across your workspace.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={handleStartSearchClick}
            className="min-h-[44px] flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold px-4 py-2.5 rounded-xl transition-colors cursor-pointer"
          >
            <Search className="w-4 h-4" /> New Lead Search
          </button>

          <button
            type="button"
            onClick={() => onNavigate('clients')}
            className="min-h-[44px] flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold px-4 py-2.5 rounded-xl transition-colors border border-slate-200 cursor-pointer"
          >
            <Users className="w-4 h-4 text-slate-500" /> Manage Clients
          </button>

          <button
            type="button"
            onClick={() => setShowRecovery(true)}
            className="min-h-[44px] flex items-center gap-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold px-3.5 py-2 rounded-xl border border-slate-200 transition-colors cursor-pointer"
          >
            <Database className="w-3.5 h-3.5 text-slate-500" /> Recover Leads
          </button>
        </div>
      </div>

      {/* Recovery Modal */}
      {showRecovery && (activeClient?.workspaceId || workspaceId) && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <RecoveryView
            workspaceId={activeClient?.workspaceId || workspaceId || ''}
            clientId={activeClient?.id || clients[0]?.id || ''}
            activeClient={activeClient || clients[0] || null}
            clients={clients}
            onRecoveryComplete={onRetryData}
            onClose={() => setShowRecovery(false)}
          />
        </div>
      )}

      {/* Client Missing Alert */}
      {clientSelectionError && (
        <div className="p-4 bg-blue-50 border border-blue-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-blue-900 text-sm">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-blue-600 shrink-0" />
            <span>{clientSelectionError}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('clients')}
              className="min-h-[36px] text-xs font-semibold px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl cursor-pointer"
            >
              + Create Client
            </button>
            <button
              type="button"
              onClick={() => setClientSelectionError(null)}
              className="text-xs text-blue-700 hover:text-blue-900 font-medium px-2 py-1 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Scope Bar */}
      <div className="bg-white px-4 py-3 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Metrics Scope</span>
          <div className="flex items-center bg-slate-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setScopeMode('workspace')}
              className={`text-xs font-medium px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                scopeMode === 'workspace' ? 'bg-white text-slate-900 font-semibold shadow-xs' : 'text-slate-600'
              }`}
            >
              All Clients ({clients.length})
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeClient) setScopeMode('client');
                else setClientSelectionError('Select a client first to view single-client analytics.');
              }}
              disabled={!activeClient}
              className={`text-xs font-medium px-3 py-1.5 rounded-lg transition-colors disabled:opacity-40 cursor-pointer ${
                scopeMode === 'client' && activeClient ? 'bg-white text-slate-900 font-semibold shadow-xs' : 'text-slate-600'
              }`}
            >
              {activeClient ? activeClient.name : 'Active Client Only'}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-slate-500">Active Client:</span>
          <select
            value={activeClient ? activeClient.id : ''}
            onChange={(e) => {
              onSelectClient(e.target.value);
              setClientSelectionError(null);
            }}
            className="min-h-[38px] bg-slate-50 border border-slate-200 text-slate-900 text-xs font-semibold rounded-xl px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
          >
            <option value="" disabled>
              Select Active Client
            </option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.niche || 'B2B'})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onNavigate('clients')}
            title="Create new client"
            aria-label="Create new client"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center text-blue-600 hover:bg-blue-50 rounded-xl transition-colors cursor-pointer"
          >
            <PlusCircle className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Core Business KPI Grid (7 Real DB Metrics) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Metric 1: Total Discovered Leads */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Total Discovered Leads</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {isLoadingData ? '—' : totalDiscoveredLeadsCount}
            </p>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              Across {targetSearches.length} {targetSearches.length === 1 ? 'search' : 'searches'}
            </p>
          </div>
          <div className="w-11 h-11 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center shrink-0">
            <Search className="w-5 h-5" />
          </div>
        </div>

        {/* Metric 2: Saved Leads */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Saved Leads</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {isLoadingData ? '—' : savedLeadsCount}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Verified in client CRM</p>
          </div>
          <div className="w-11 h-11 bg-emerald-50 text-emerald-600 rounded-xl flex items-center justify-center shrink-0">
            <UserCheck className="w-5 h-5" />
          </div>
        </div>

        {/* Metric 3: Discovery Success Rate */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Discovery Success Rate</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {isLoadingData ? '—' : `${discoverySuccessRate}%`}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {searchCandidatesSum > 0 ? 'Qualified vs. candidates' : 'Run searches to measure'}
            </p>
          </div>
          <div className="w-11 h-11 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center shrink-0">
            <TrendingUp className="w-5 h-5" />
          </div>
        </div>

        {/* Metric 4: Active Clients */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500">Active Clients</p>
            <p className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {isLoadingData ? '—' : clients.length}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">Isolated campaign lists</p>
          </div>
          <div className="w-11 h-11 bg-slate-100 text-slate-700 rounded-xl flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Contact Channel Coverage Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <Linkedin className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 truncate">With LinkedIn</p>
            <p className="text-xl font-bold text-slate-900 tabular-nums">{linkedInLeadsCount}</p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-pink-50 text-pink-600 flex items-center justify-center shrink-0">
            <Instagram className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 truncate">With Instagram</p>
            <p className="text-xl font-bold text-slate-900 tabular-nums">{instagramLeadsCount}</p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <Mail className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 truncate">Business Emails</p>
            <p className="text-xl font-bold text-slate-900 tabular-nums">{emailLeadsCount}</p>
          </div>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <Phone className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 truncate">Phone Numbers</p>
            <p className="text-xl font-bold text-slate-900 tabular-nums">{phoneLeadsCount}</p>
          </div>
        </div>
      </div>

      {/* Active Client Spotlight + Google Sheets Quick Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 bg-white p-6 rounded-2xl border border-slate-200 flex flex-col justify-between gap-4">
          {activeClient ? (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-semibold text-blue-600 uppercase tracking-wider">
                    Active Client Campaign
                  </span>
                  <h2 className="text-lg font-bold text-slate-900 mt-0.5">{activeClient.name}</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Target niche: <span className="font-semibold text-slate-700">{activeClient.niche || 'General B2B'}</span>
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => onOpenClient(activeClient)}
                    className="min-h-[40px] px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    View Client Leads <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleStartSearchClick}
                    className="min-h-[40px] px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" /> Discover More Leads
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                <div className="p-3 bg-slate-50 rounded-xl">
                  <p className="text-xs text-slate-500">Client Saved Leads</p>
                  <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                    {allLeads.filter((l) => (l.clientId || (l as any).client_id) === activeClient.id).length}
                  </p>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl">
                  <p className="text-xs text-slate-500">Searches Run</p>
                  <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                    {allSearches.filter((s) => (s.clientId || (s as any).client_id) === activeClient.id).length}
                  </p>
                </div>
                <div className="col-span-2 sm:col-span-1 p-3 bg-slate-50 rounded-xl">
                  <p className="text-xs text-slate-500">Campaign Notes</p>
                  <p className="text-xs text-slate-700 mt-1 line-clamp-2">
                    {activeClient.notes || 'No notes recorded yet.'}
                  </p>
                </div>
              </div>
            </>
          ) : (
            <div className="text-center py-6 space-y-2.5">
              <Users className="w-8 h-8 text-slate-400 mx-auto" />
              <h3 className="text-sm font-bold text-slate-900">Create your first client</h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Organize saved leads cleanly by creating a client folder for each campaign or customer.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('clients')}
                className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                + Create Client
              </button>
            </div>
          )}
        </div>

        {/* Google Sheets Sync Card */}
        <div className="bg-white p-6 rounded-2xl border border-slate-200 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                <h3 className="text-sm font-bold text-slate-900">Google Sheets Export</h3>
              </div>
              <span
                className={`text-[11px] font-semibold ${
                  isGoogleConnected ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {isGoogleConnected ? 'Connected' : 'Not Connected'}
              </span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {isGoogleConnected
                ? 'Export selected leads or complete client lists directly to your Google Sheets with automatic duplicate checking.'
                : 'Connect your Google account once to push clean lead lists directly into Google Sheets.'}
            </p>
            {sheetsAuthError && <p className="text-xs text-red-600 font-medium">{sheetsAuthError}</p>}
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
            {isGoogleConnected ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenExportModal([], activeClient?.name)}
                  className="min-h-[40px] px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  {currentGeneratedLeadsCount > 0
                    ? `Export New (${currentGeneratedLeadsCount})`
                    : 'Export to Sheets'}
                </button>
                {onDisconnectSheets && (
                  <button
                    type="button"
                    onClick={onDisconnectSheets}
                    className="text-xs text-slate-500 hover:text-red-600 font-medium cursor-pointer"
                  >
                    Disconnect
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={onConnectSheets}
                disabled={isConnectingSheets}
                className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                {isConnectingSheets ? 'Connecting...' : 'Connect Google Account'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Recent Searches & Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Recent Searches Table */}
        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Recent Searches</h2>
              <p className="text-xs text-slate-500">Latest discovery runs across your workspace</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="text-xs font-semibold text-blue-600 hover:text-blue-700 inline-flex items-center gap-1 cursor-pointer"
            >
              Full History <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {recentSearches.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              <p className="font-medium text-slate-700">No searches recorded yet.</p>
              <p className="text-xs mt-1">
                Start your first search in{' '}
                <button
                  type="button"
                  onClick={handleStartSearchClick}
                  className="text-blue-600 font-semibold hover:underline cursor-pointer"
                >
                  Lead Finder
                </button>
                .
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 font-semibold">
                  <tr>
                    <th className="py-3 px-4">Client</th>
                    <th className="py-3 px-4">Filters</th>
                    <th className="py-3 px-4">Location</th>
                    <th className="py-3 px-4 text-right">Qualified</th>
                    <th className="py-3 px-4 text-right">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {recentSearches.map((s) => {
                    const sDate = s.searchDate || (s as any).created_at;
                    const cName = s.clientName || (s as any).client_name || activeClient?.name || 'Client';
                    const fCount = s.finalLeadCount ?? (s as any).final_lead_count ?? 0;
                    const filterLabel =
                      [
                        s.filters?.industry?.join(', '),
                        s.filters?.jobTitles?.join(', '),
                        s.filters?.companyWebsite
                      ]
                        .filter(Boolean)
                        .join(' • ') || 'General search';

                    return (
                      <tr key={s.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-semibold text-slate-900">{cName}</td>
                        <td className="py-3 px-4 max-w-[210px] truncate">{filterLabel}</td>
                        <td className="py-3 px-4">{s.filters?.country || '—'}</td>
                        <td className="py-3 px-4 text-right font-semibold text-emerald-700 tabular-nums">
                          {fCount}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-500 tabular-nums whitespace-nowrap">
                          {sDate ? new Date(sDate).toLocaleDateString() : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Recent Activity Feed */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Recent Activity</h2>
              <p className="text-xs text-slate-500">Latest workspace actions</p>
            </div>
            <Clock className="w-4 h-4 text-slate-400" />
          </div>

          {recentActivity.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 my-auto">
              Activity appears automatically once you run searches or save leads.
            </div>
          ) : (
            <ul className="space-y-3">
              {recentActivity.map((item) => (
                <li key={item.id} className="flex items-start gap-2.5 text-xs">
                  <div
                    className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${
                      item.type === 'search' ? 'bg-blue-600' : 'bg-emerald-600'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 truncate">{item.title}</div>
                    <div className="text-slate-500 truncate">{item.subtitle}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {new Date(item.timestamp).toLocaleDateString()} •{' '}
                      {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4 pt-3 border-t border-slate-100 text-[11px] text-slate-500 flex items-center justify-between">
            <span className="truncate">Signed in: {userEmail}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
