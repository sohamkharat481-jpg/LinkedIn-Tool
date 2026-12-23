import React, { useState, useEffect } from 'react';
import {
  Client,
  LeadFilter,
  LeadProviderConfig,
  SeniorityLevel,
  CompanySizeRange,
  RawLead,
  SearchProgressState,
  ProviderStatusInfo,
  LeadExclusionBreakdown,
  LeadSearchReport,
  PerLeadEnrichmentDiagnostic,
  PipelineStageTrace
} from '../types';
import {
  Search,
  Sparkles,
  Filter,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  ArrowRight,
  ShieldCheck,
  XCircle,
  Settings,
  Link,
  User,
  Globe,
  Building2,
  FileSpreadsheet,
  BarChart3,
  Check,
  ChevronDown,
  ChevronUp,
  Instagram,
  ExternalLink,
  Mail,
  Phone,
  Linkedin,
  MapPin
} from 'lucide-react';
import { apiUrl, authenticatedFetch } from '../services/apiClient';
import type { LeadPersistenceStatus } from '../services/supabaseDataService';
import { extractInstagramUsername, isInstagramOnlyLead } from '../services/deduplication';
import { TooltipHint } from './ToastBanner';
import { formatUserFriendlyError } from '../utils/errorMessages';

interface LeadFinderViewProps {
  clients: Client[];
  activeClient: Client | null;
  onSelectClient: (clientId: string) => void;
  initialFilterPreset?: Partial<LeadFilter> | null;
  onClearPreset?: () => void;
  defaultCountry?: string;
  defaultMaxLeads?: number;
  onExecuteSearch: (filters: LeadFilter, targetClient: Client) => Promise<{
    uniqueLeads: RawLead[];
    candidatesFound: number;
    duplicatesRemoved: number;
    finalCount: number;
    qualifiedCandidatesCount?: number;
    leadsSaved?: number;
    insertedLeadsCount?: number;
    linkedClientLeadsCount?: number;
    readbackVerifiedCount?: number;
    duplicatesSkipped?: number;
    unqualifiedRejected?: number;
    dbInsertFailures?: number;
    persistenceFailures?: Array<{ leadName: string; profileUrl?: string; error: string }>;
    persistenceStatus: LeadPersistenceStatus;
    persistenceMessage: string;
    exclusionBreakdown?: LeadExclusionBreakdown;
    searchReport?: LeadSearchReport;
    perLeadDiagnostics?: PerLeadEnrichmentDiagnostic[];
    pipelineTrace?: PipelineStageTrace[];
    metrics?: any;
  }>;
  onExecuteBusinessSearch?: (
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
  ) => Promise<{
    uniqueLeads: RawLead[];
    candidatesFound: number;
    duplicatesRemoved: number;
    finalCount: number;
    qualifiedCandidatesCount?: number;
    leadsSaved?: number;
    insertedLeadsCount?: number;
    linkedClientLeadsCount?: number;
    readbackVerifiedCount?: number;
    duplicatesSkipped?: number;
    unqualifiedRejected?: number;
    dbInsertFailures?: number;
    persistenceFailures?: Array<{ leadName: string; profileUrl?: string; error: string }>;
    persistenceStatus: LeadPersistenceStatus;
    persistenceMessage: string;
    exclusionBreakdown?: LeadExclusionBreakdown;
    searchReport?: LeadSearchReport;
    perLeadDiagnostics?: PerLeadEnrichmentDiagnostic[];
    pipelineTrace?: PipelineStageTrace[];
    metrics?: any;
  }>;
  onExecuteUnifiedSearch?: (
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
    },
    targetClient: Client
  ) => Promise<{
    uniqueLeads: RawLead[];
    candidatesFound: number;
    duplicatesRemoved: number;
    finalCount: number;
    qualifiedCandidatesCount?: number;
    leadsSaved?: number;
    insertedLeadsCount?: number;
    linkedClientLeadsCount?: number;
    readbackVerifiedCount?: number;
    duplicatesSkipped?: number;
    unqualifiedRejected?: number;
    dbInsertFailures?: number;
    persistenceFailures?: Array<{ leadName: string; profileUrl?: string; error: string }>;
    persistenceStatus: LeadPersistenceStatus;
    persistenceMessage: string;
    exclusionBreakdown?: LeadExclusionBreakdown;
    searchReport?: LeadSearchReport;
    perLeadDiagnostics?: PerLeadEnrichmentDiagnostic[];
    pipelineTrace?: PipelineStageTrace[];
    metrics?: any;
  }>;
  onNavigateToLeads: () => void;
  onNavigateToSettings: () => void;
  onExportGeneratedLeads?: () => void;
  providerStatus: ProviderStatusInfo;
  providerType: LeadProviderConfig['providerType'];
  onEnableMockMode?: () => void;
}

const SENIORITY_OPTIONS: SeniorityLevel[] = ['Entry', 'Manager', 'Senior', 'Director', 'VP', 'C-Level'];
const COMPANY_SIZE_OPTIONS: CompanySizeRange[] = ['1-10', '11-50', '51-200', '201-500', '501-1000', '1001+'];

const POPULAR_COUNTRIES = [
  'United States',
  'United Kingdom',
  'Canada',
  'Australia',
  'India',
  'Germany',
  'France',
  'Singapore',
  'United Arab Emirates',
  'Brazil'
];

const POPULAR_JOB_TITLE_PRESETS = [
  'Founder',
  'CEO',
  'Marketing Manager',
  'VP of Sales',
  'Director of Operations',
  'CTO',
  'Managing Director'
];

const POPULAR_INDUSTRY_PRESETS = [
  'Technology & SaaS',
  'Marketing & Digital Agency',
  'Healthcare & Clinics',
  'Financial Services',
  'Real Estate',
  'E-commerce & Retail',
  'Management Consulting'
];

const EXCLUSION_REASON_LABELS: Record<string, string> = {
  missingEmail: 'No public business email found',
  invalidEmail: 'Invalid business email address',
  missingPhone: 'No business phone number found',
  invalidPhone: 'Invalid business phone number',
  missingWebsite: 'No company website found',
  invalidWebsite: 'Company website unreachable',
  instagramNotFound: 'No Instagram profile found',
  duplicate: 'Already exists in this client list',
  otherErrors: 'Could not verify lead details'
};

function formatExclusionReason(reason: string | null): string {
  if (!reason) return 'Excluded';
  return EXCLUSION_REASON_LABELS[reason] || reason;
}

export const LeadFinderView: React.FC<LeadFinderViewProps> = ({
  clients,
  activeClient,
  onSelectClient,
  initialFilterPreset,
  onClearPreset,
  defaultCountry = 'United States',
  defaultMaxLeads = 20,
  onExecuteSearch,
  onExecuteBusinessSearch,
  onExecuteUnifiedSearch,
  onNavigateToLeads,
  onNavigateToSettings,
  onExportGeneratedLeads,
  providerStatus
}) => {
  const [searchMode, setSearchMode] = useState<'unified' | 'business' | 'manual' | 'profile'>('unified');

  // Smart Unified Search State
  const [unifiedIndustry, setUnifiedIndustry] = useState('Technology & SaaS');
  const [unifiedJobTitle, setUnifiedJobTitle] = useState('Founder, CEO');
  const [unifiedCountry, setUnifiedCountry] = useState(defaultCountry);
  const [unifiedCity, setUnifiedCity] = useState('');
  const [unifiedCompanyName, setUnifiedCompanyName] = useState('');
  const [unifiedCompanyWebsite, setUnifiedCompanyWebsite] = useState('');
  const [unifiedCompanySize, setUnifiedCompanySize] = useState<CompanySizeRange[]>([]);
  const [unifiedMaxLeads, setUnifiedMaxLeads] = useState<number>(defaultMaxLeads);
  const [unifiedTargetDecisionMakers, setUnifiedTargetDecisionMakers] = useState<boolean>(true);
  const [selectedLeadForBreakdown, setSelectedLeadForBreakdown] = useState<RawLead | null>(null);

  // Result Filtering State for discovered prospects
  const [resultSearchText, setResultSearchText] = useState('');
  const [resultMinQuality, setResultMinQuality] = useState(0);
  const [resultEmailOnly, setResultEmailOnly] = useState(false);
  const [resultPhoneOnly, setResultPhoneOnly] = useState(false);
  const [resultLinkedInOnly, setResultLinkedInOnly] = useState(false);
  const [resultInstagramOnly, setResultInstagramOnly] = useState(false);

  // Local Business Discovery Mode state
  const [bizNiche, setBizNiche] = useState('Dental Clinic');
  const [bizCategory, setBizCategory] = useState('');
  const [bizCountry, setBizCountry] = useState(defaultCountry);
  const [bizState, setBizState] = useState('');
  const [bizCity, setBizCity] = useState('');
  const [bizRadiusMeters, setBizRadiusMeters] = useState<string>('5000');
  const [bizMaxResults, setBizMaxResults] = useState<number>(defaultMaxLeads);
  const [bizEnrichContacts, setBizEnrichContacts] = useState<boolean>(true);

  // LinkedIn Profile Mode state
  const [clientProfileUrl, setClientProfileUrl] = useState('');
  const [profileInputError, setProfileInputError] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzedIcp, setAnalyzedIcp] = useState<{
    jobTitles: string[];
    industry: string[];
    seniority: SeniorityLevel[];
    country: string;
    city: string;
    companySize: CompanySizeRange[];
    keywords: string;
  } | null>(null);

  // Manual Filter Mode State
  const [jobTitles, setJobTitles] = useState<string[]>(['Founder', 'CEO', 'Marketing Manager']);
  const [titleInput, setTitleInput] = useState('');
  const [industries, setIndustries] = useState<string[]>(['Technology & SaaS']);
  const [industryInput, setIndustryInput] = useState('');
  const [country, setCountry] = useState(defaultCountry);
  const [city, setCity] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [seniority, setSeniority] = useState<SeniorityLevel[]>(['Director', 'VP', 'C-Level']);
  const [companySize, setCompanySize] = useState<CompanySizeRange[]>(['11-50', '51-200']);
  const [maxLeads, setMaxLeads] = useState<number>(defaultMaxLeads);

  // Execution & Progress State
  const [isSearching, setIsSearching] = useState(false);
  const [progressState, setProgressState] = useState<SearchProgressState | null>(null);
  const [searchResultSummary, setSearchResultSummary] = useState<{
    candidatesFound: number;
    duplicatesRemoved: number;
    finalCount: number;
    qualifiedCandidatesCount?: number;
    leadsSaved?: number;
    insertedLeadsCount?: number;
    linkedClientLeadsCount?: number;
    readbackVerifiedCount?: number;
    duplicatesSkipped?: number;
    unqualifiedRejected?: number;
    dbInsertFailures?: number;
    persistenceFailures?: Array<{ leadName: string; profileUrl?: string; error: string }>;
    persistenceStatus: LeadPersistenceStatus;
    persistenceMessage: string;
    uniqueLeads?: RawLead[];
    metrics?: any;
    exclusionBreakdown?: LeadExclusionBreakdown;
    searchReport?: LeadSearchReport;
    perLeadDiagnostics?: PerLeadEnrichmentDiagnostic[];
    pipelineTrace?: PipelineStageTrace[];
  } | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [showDeveloperDiagnostics, setShowDeveloperDiagnostics] = useState(false);
  const [showInstagramVerification, setShowInstagramVerification] = useState(true);

  useEffect(() => {
    if (!initialFilterPreset) return;
    setSearchMode('unified');
    if (initialFilterPreset.industry && initialFilterPreset.industry.length > 0) {
      setUnifiedIndustry(initialFilterPreset.industry.join(', '));
    }
    if (initialFilterPreset.jobTitles && initialFilterPreset.jobTitles.length > 0) {
      setUnifiedJobTitle(initialFilterPreset.jobTitles.join(', '));
    }
    if (initialFilterPreset.country) {
      setUnifiedCountry(initialFilterPreset.country);
      setCountry(initialFilterPreset.country);
      setBizCountry(initialFilterPreset.country);
    }
    if (initialFilterPreset.city !== undefined) {
      setUnifiedCity(initialFilterPreset.city || '');
    }
    if (initialFilterPreset.companyName !== undefined) {
      setUnifiedCompanyName(initialFilterPreset.companyName || '');
    }
    if (initialFilterPreset.companyWebsite !== undefined) {
      setUnifiedCompanyWebsite(initialFilterPreset.companyWebsite || '');
    }
    if (initialFilterPreset.maxLeads) {
      setUnifiedMaxLeads(initialFilterPreset.maxLeads);
    }
    if (onClearPreset) onClearPreset();
  }, [initialFilterPreset, onClearPreset]);

  const handleAddJobTitle = (titleToAdd: string) => {
    const trimmed = titleToAdd.trim();
    if (trimmed && !jobTitles.includes(trimmed)) {
      setJobTitles([...jobTitles, trimmed]);
      setTitleInput('');
    }
  };

  const handleRemoveJobTitle = (titleToRemove: string) => {
    setJobTitles(jobTitles.filter((t) => t !== titleToRemove));
  };

  const handleAddIndustry = (indToAdd: string) => {
    const trimmed = indToAdd.trim();
    if (trimmed && !industries.includes(trimmed)) {
      setIndustries([...industries, trimmed]);
      setIndustryInput('');
    }
  };

  const handleRemoveIndustry = (indToRemove: string) => {
    setIndustries(industries.filter((i) => i !== indToRemove));
  };

  const toggleSeniority = (level: SeniorityLevel) => {
    setSeniority((prev) => (prev.includes(level) ? prev.filter((s) => s !== level) : [...prev, level]));
  };

  const toggleCompanySize = (size: CompanySizeRange) => {
    setCompanySize((prev) => (prev.includes(size) ? prev.filter((c) => c !== size) : [...prev, size]));
  };

  const toggleUnifiedCompanySize = (size: CompanySizeRange) => {
    setUnifiedCompanySize((prev) => (prev.includes(size) ? prev.filter((c) => c !== size) : [...prev, size]));
  };

  const handleAnalyzeProfile = async () => {
    const url = clientProfileUrl.trim();
    const linkedInRegex = /https?:\/\/(www\.)?linkedin\.com\/in\/[\w-]+/i;

    if (!url) {
      setProfileInputError('Please enter a LinkedIn profile URL.');
      return;
    }

    if (!linkedInRegex.test(url)) {
      setProfileInputError('Enter a valid LinkedIn profile URL, such as https://www.linkedin.com/in/example.');
      return;
    }

    setProfileInputError(null);
    setIsAnalyzing(true);
    setAnalyzedIcp(null);

    try {
      const res = await fetch(apiUrl('/api/analyze-profile'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileUrl: url })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Could not analyze that LinkedIn profile.');
      }

      setAnalyzedIcp(data.icp);
    } catch (err: any) {
      setProfileInputError(formatUserFriendlyError(err, 'Could not analyze that LinkedIn profile.'));
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleRunSearch = async (overrideFilters?: LeadFilter) => {
    if (!activeClient) {
      setSearchError('Please select or create a client before searching so your leads stay organized.');
      return;
    }

    let activeJobTitles = overrideFilters ? overrideFilters.jobTitles : [...jobTitles];
    if (activeJobTitles.length === 0 && titleInput.trim()) {
      activeJobTitles = [titleInput.trim()];
      setJobTitles(activeJobTitles);
      setTitleInput('');
    }

    if (activeJobTitles.length === 0) {
      setSearchError('Enter at least one job title or role.');
      return;
    }

    let activeIndustries = overrideFilters ? overrideFilters.industry : [...industries];
    if (industryInput.trim() && !activeIndustries.includes(industryInput.trim())) {
      activeIndustries.push(industryInput.trim());
      setIndustries(activeIndustries);
      setIndustryInput('');
    }

    setIsSearching(true);
    setSearchError(null);
    setSearchResultSummary(null);

    const filters: LeadFilter = {
      ...(overrideFilters || {
        jobTitles: activeJobTitles,
        industry: activeIndustries,
        country,
        city: city.trim() || undefined,
        companyName: companyName.trim() || undefined,
        seniority,
        companySize,
        maxLeads: Math.min(Math.max(maxLeads, 1), 200)
      })
    };

    try {
      setProgressState({ step: 1, message: 'Preparing search filters...' });
      await new Promise((r) => setTimeout(r, 200));

      setProgressState({ step: 2, message: 'Discovering companies and contacts...' });
      const result = await onExecuteSearch(filters, activeClient);

      setProgressState({ step: 5, message: 'Saving qualified leads to your client list...' });
      setSearchResultSummary(result);
    } catch (err: any) {
      setSearchError(formatUserFriendlyError(err, 'Unable to complete the search right now.'));
    } finally {
      setIsSearching(false);
      setProgressState(null);
    }
  };

  const handleRunBusinessSearch = async () => {
    if (!activeClient) {
      setSearchError('Please select or create a client before running a search.');
      return;
    }

    if (!bizNiche.trim() || !bizCountry.trim()) {
      setSearchError('Please enter both a business niche and a country.');
      return;
    }

    setIsSearching(true);
    setSearchError(null);
    setSearchResultSummary(null);

    const payload = {
      niche: bizNiche.trim(),
      category: bizCategory.trim() || undefined,
      country: bizCountry.trim(),
      state: bizState.trim() || undefined,
      city: bizCity.trim() || undefined,
      radiusMeters: bizRadiusMeters.trim() ? Number(bizRadiusMeters) : undefined,
      maxResults: Math.min(Math.max(Number(bizMaxResults) || 20, 1), 50),
      enrichContacts: bizEnrichContacts
    };

    try {
      setProgressState({ step: 1, message: 'Searching business directories...' });
      await new Promise((r) => setTimeout(r, 160));
      setProgressState({ step: 2, message: 'Checking company websites & public Instagram profiles...' });

      let summary;
      if (onExecuteBusinessSearch) {
        summary = await onExecuteBusinessSearch(payload, activeClient);
      } else {
        const response = await authenticatedFetch('/api/salespilot-maps/search', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(activeClient?.id ? { 'x-client-id': activeClient.id } : {})
          },
          body: JSON.stringify({
            ...payload,
            ...(activeClient?.id ? { clientId: activeClient.id } : {})
          })
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error || 'Business discovery failed.');
        }
        summary = {
          uniqueLeads: data.leads || [],
          candidatesFound: data.metrics?.businessesRetrieved ?? (data.leads || []).length,
          duplicatesRemoved: data.metrics?.duplicatesRemoved ?? 0,
          finalCount: data.metrics?.finalLeadCount ?? (data.leads || []).length,
          qualifiedCandidatesCount: data.metrics?.finalLeadCount ?? (data.leads || []).length,
          leadsSaved: 0,
          insertedLeadsCount: 0,
          linkedClientLeadsCount: 0,
          readbackVerifiedCount: 0,
          duplicatesSkipped: 0,
          unqualifiedRejected: 0,
          dbInsertFailures: 0,
          persistenceStatus: 'pending' as LeadPersistenceStatus,
          persistenceMessage: `Found ${(data.leads || []).length} qualifying businesses.`,
          metrics: data.metrics,
          exclusionBreakdown: data.exclusionBreakdown,
          searchReport: data.searchReport,
          perLeadDiagnostics: data.perLeadDiagnostics,
          pipelineTrace: data.pipelineTrace
        };
      }

      setProgressState({ step: 5, message: 'Saving qualified leads...' });
      setSearchResultSummary(summary);
    } catch (err: any) {
      setSearchError(formatUserFriendlyError(err, 'Unable to finish business discovery.'));
    } finally {
      setIsSearching(false);
      setProgressState(null);
    }
  };

  const handleRunUnifiedSearch = async () => {
    if (!activeClient) {
      setSearchError('Please select or create a client before searching.');
      return;
    }

    if (!unifiedCountry.trim() && !unifiedCompanyWebsite.trim()) {
      setSearchError('Enter a target country or a specific company website to search.');
      return;
    }

    setIsSearching(true);
    setSearchError(null);
    setSearchResultSummary(null);

    try {
      setProgressState({ step: 1, message: 'Searching companies, directories, and websites...' });

      if (onExecuteUnifiedSearch) {
        const result = await onExecuteUnifiedSearch(
          {
            industry: unifiedIndustry.trim() || undefined,
            niche: unifiedIndustry.trim() || undefined,
            jobTitles: unifiedJobTitle.trim()
              ? unifiedJobTitle.split(',').map((s) => s.trim()).filter(Boolean)
              : undefined,
            country: unifiedCountry.trim() || 'United States',
            city: unifiedCity.trim() || undefined,
            companyName: unifiedCompanyName.trim() || undefined,
            companyWebsite: unifiedCompanyWebsite.trim() || undefined,
            companySize: unifiedCompanySize.length > 0 ? unifiedCompanySize : undefined,
            maxLeads: unifiedMaxLeads,
            targetDecisionMakers: unifiedTargetDecisionMakers
          },
          activeClient
        );
        setSearchResultSummary(result);
      } else {
        const cleanTitles = unifiedJobTitle.trim()
          ? unifiedJobTitle.split(',').map((s) => s.trim()).filter(Boolean)
          : [unifiedIndustry.trim() || 'Business'];
        const cleanIndustries = unifiedIndustry.trim() ? [unifiedIndustry.trim()] : [];
        const outcome = await onExecuteSearch(
          {
            jobTitles: cleanTitles,
            industry: cleanIndustries,
            country: unifiedCountry.trim() || 'United States',
            city: unifiedCity.trim() || undefined,
            companyName: unifiedCompanyName.trim() || undefined,
            companyWebsite: unifiedCompanyWebsite.trim() || undefined,
            seniority: [],
            companySize: unifiedCompanySize,
            maxLeads: unifiedMaxLeads
          },
          activeClient
        );
        setSearchResultSummary(outcome);
      }
    } catch (err: any) {
      setSearchError(formatUserFriendlyError(err, 'Lead search failed. Please adjust your filters and try again.'));
    } finally {
      setIsSearching(false);
      setProgressState(null);
    }
  };

  const handleSearchWithAnalyzedIcp = () => {
    if (!analyzedIcp) return;
    const filters: LeadFilter = {
      jobTitles: analyzedIcp.jobTitles,
      industry: analyzedIcp.industry,
      country: analyzedIcp.country,
      city: analyzedIcp.city || undefined,
      seniority: analyzedIcp.seniority,
      companySize: analyzedIcp.companySize,
      maxLeads: Math.min(Math.max(maxLeads, 1), 200),
      keywords: analyzedIcp.keywords
    };
    handleRunSearch(filters);
  };

  const isNotConfigured = !providerStatus.isMock && providerStatus.status === 'Not Configured';

  return (
    <div id="lead-finder-section" className="space-y-6 max-w-5xl mx-auto scroll-mt-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Find Potential Customers</h1>
          <p className="text-sm text-slate-600 mt-1">
            Search verified businesses and decision makers by industry, role, location, or company website.
          </p>
        </div>

        {/* Target Client Card */}
        <div className="bg-white border border-slate-200 px-3.5 py-2.5 rounded-xl flex items-center gap-3 self-start sm:self-auto">
          <div>
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider block">
              Saving Leads To
            </span>
            <select
              aria-label="Target client for lead discovery"
              value={activeClient ? activeClient.id : ''}
              onChange={(e) => onSelectClient(e.target.value)}
              className="bg-transparent text-xs font-semibold text-slate-900 focus:outline-none cursor-pointer"
            >
              <option value="" disabled>
                Select Client
              </option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.niche || 'B2B'})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Empty Provider Warning */}
      {isNotConfigured && (
        <div className="p-5 bg-amber-50 border border-amber-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-amber-900">{providerStatus.message}</h3>
              <p className="text-xs text-amber-800 mt-0.5">
                Configure your discovery services in Settings before searching.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onNavigateToSettings}
            className="min-h-[40px] flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-4 py-2 rounded-xl transition-colors cursor-pointer shrink-0"
          >
            <Settings className="w-4 h-4" /> Open Settings
          </button>
        </div>
      )}

      {!activeClient && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-center gap-3 text-amber-900 text-xs">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
          <span>
            Select or create a client above before running a search so discovered prospects stay separated per client.
          </span>
        </div>
      )}

      {/* Search Mode Tabs */}
      <div className="flex flex-wrap bg-slate-100 p-1 rounded-2xl gap-1 border border-slate-200">
        <button
          type="button"
          onClick={() => setSearchMode('unified')}
          className={`flex-1 min-w-[155px] min-h-[40px] py-2 px-3.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            searchMode === 'unified' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Sparkles className="w-4 h-4 text-blue-600" />
          Smart Lead Search
        </button>
        <button
          type="button"
          onClick={() => setSearchMode('business')}
          className={`flex-1 min-w-[155px] min-h-[40px] py-2 px-3.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            searchMode === 'business' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Building2 className="w-4 h-4 text-emerald-600" />
          Local Business Maps
        </button>
        <button
          type="button"
          onClick={() => setSearchMode('manual')}
          className={`flex-1 min-w-[155px] min-h-[40px] py-2 px-3.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            searchMode === 'manual' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Filter className="w-4 h-4 text-indigo-600" />
          Executive Search
        </button>
        <button
          type="button"
          onClick={() => setSearchMode('profile')}
          className={`flex-1 min-w-[155px] min-h-[40px] py-2 px-3.5 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer ${
            searchMode === 'profile' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Link className="w-4 h-4 text-purple-600" />
          Profile Match
        </button>
      </div>

      {/* SMART LEAD SEARCH (UNIFIED) */}
      {searchMode === 'unified' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900">Smart B2B Lead Discovery</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Searches business directories, maps, and company websites to return verified contact details and social profiles.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setUnifiedIndustry('Marketing & Digital Agency');
                  setUnifiedJobTitle('Founder, Managing Director');
                  setUnifiedCountry('United States');
                  setUnifiedCity('Austin');
                  setUnifiedCompanyWebsite('');
                }}
                className="text-[11px] font-medium px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-200 text-slate-700 cursor-pointer"
              >
                Example: Agencies in Austin
              </button>
              <button
                type="button"
                onClick={() => {
                  setUnifiedIndustry('Healthcare & Clinics');
                  setUnifiedJobTitle('Practice Owner, Director');
                  setUnifiedCountry('United Kingdom');
                  setUnifiedCity('London');
                  setUnifiedCompanyWebsite('');
                }}
                className="text-[11px] font-medium px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-200 text-slate-700 cursor-pointer"
              >
                Example: Clinics in London
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Industry / Niche */}
            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1.5">
                <span>Industry or Niche</span>
                <TooltipHint text="Describe the business type or niche you want to target, like Dental Clinics, SaaS, or Real Estate." />
              </label>
              <input
                type="text"
                placeholder="e.g. Technology & SaaS, Dental Clinic, Digital Agency"
                value={unifiedIndustry}
                onChange={(e) => setUnifiedIndustry(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {POPULAR_INDUSTRY_PRESETS.slice(0, 4).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setUnifiedIndustry(preset)}
                    className="text-[11px] bg-slate-50 hover:bg-blue-50 text-slate-600 hover:text-blue-700 border border-slate-200 px-2 py-0.5 rounded-lg transition-colors cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Job Title / Profession */}
            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1.5">
                <span>Job Title / Profession</span>
                <TooltipHint text="Decision makers you want to reach, separated by commas (e.g. Founder, CEO, Marketing Manager)." />
              </label>
              <input
                type="text"
                placeholder="e.g. Founder, CEO, VP of Sales"
                value={unifiedJobTitle}
                onChange={(e) => setUnifiedJobTitle(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {['Founder', 'CEO', 'Marketing Director', 'Managing Director'].map((title) => (
                  <button
                    key={title}
                    type="button"
                    onClick={() => {
                      if (!unifiedJobTitle.includes(title)) {
                        setUnifiedJobTitle(unifiedJobTitle ? `${unifiedJobTitle}, ${title}` : title);
                      }
                    }}
                    className="text-[11px] bg-slate-50 hover:bg-blue-50 text-slate-600 hover:text-blue-700 border border-slate-200 px-2 py-0.5 rounded-lg transition-colors cursor-pointer"
                  >
                    + {title}
                  </button>
                ))}
              </div>
            </div>

            {/* Country */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Country</label>
              <select
                value={unifiedCountry}
                onChange={(e) => setUnifiedCountry(e.target.value)}
                className="w-full min-h-[42px] text-sm font-medium border border-slate-200 rounded-xl px-3.5 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {POPULAR_COUNTRIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            {/* City */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">City (Optional)</label>
              <input
                type="text"
                placeholder="e.g. Austin, London, Toronto"
                value={unifiedCity}
                onChange={(e) => setUnifiedCity(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {/* Company Name */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Company Name (Optional)</label>
              <input
                type="text"
                placeholder="Target a specific company or leave blank"
                value={unifiedCompanyName}
                onChange={(e) => setUnifiedCompanyName(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {/* Company Website */}
            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1.5">
                <span>Company Website (Optional)</span>
                <TooltipHint text="Enter a specific company website URL to extract public emails, phones, and Instagram/LinkedIn links directly." />
              </label>
              <input
                type="url"
                placeholder="https://company-website.com"
                value={unifiedCompanyWebsite}
                onChange={(e) => setUnifiedCompanyWebsite(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {/* Number of leads */}
            <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-5 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Company Size (Optional)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {COMPANY_SIZE_OPTIONS.map((size) => {
                    const isSelected = unifiedCompanySize.includes(size);
                    return (
                      <button
                        key={size}
                        type="button"
                        onClick={() => toggleUnifiedCompanySize(size)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50 text-blue-700 border-blue-300 font-semibold'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {size}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Number of Leads Requested
                </label>
                <div className="flex items-center gap-2">
                  {[10, 20, 35, 50].map((num) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => setUnifiedMaxLeads(num)}
                      className={`flex-1 min-h-[40px] py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer tabular-nums ${
                        unifiedMaxLeads === num
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {num}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Decision Maker Discovery Toggle */}
            <div className="md:col-span-2 p-3 bg-blue-50/70 border border-blue-100 rounded-xl flex items-center justify-between">
              <div>
                <label htmlFor="unified-decision-makers" className="text-xs font-bold text-slate-800 flex items-center gap-1.5 cursor-pointer">
                  <span>Target Executive Decision Makers</span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-600 text-white font-medium">Recommended</span>
                </label>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Automatically prioritize Founders, CEOs, Managing Directors, VPs, and Marketing Heads for outreach.
                </p>
              </div>
              <input
                id="unified-decision-makers"
                type="checkbox"
                checked={unifiedTargetDecisionMakers}
                onChange={(e) => setUnifiedTargetDecisionMakers(e.target.checked)}
                className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500 cursor-pointer"
              />
            </div>
          </div>

          {searchError && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2.5">
              <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{searchError}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-4 pt-2 border-t border-slate-100 flex-wrap">
            <span className="text-xs text-slate-500">
              Only real public company contacts and profiles are returned—never guessed or fabricated.
            </span>
            <button
              type="button"
              onClick={handleRunUnifiedSearch}
              disabled={isSearching || !activeClient}
              className="min-h-[44px] flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {isSearching ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Discovering Leads...</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  <span>Search Verified Leads</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* LOCAL BUSINESS DISCOVERY MODE */}
      {searchMode === 'business' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-6">
          <div className="border-b border-slate-100 pb-4">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-600" /> Local Business Maps Search
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Discover local businesses with websites, verified emails, phone numbers, and public Instagram profiles.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Business Niche *</label>
              <input
                type="text"
                placeholder="e.g. Dental Clinic, Real Estate Brokerage"
                value={bizNiche}
                onChange={(e) => setBizNiche(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Sub-Category (Optional)</label>
              <input
                type="text"
                placeholder="e.g. Cosmetic Dentistry"
                value={bizCategory}
                onChange={(e) => setBizCategory(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Country *</label>
              <select
                value={bizCountry}
                onChange={(e) => setBizCountry(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {POPULAR_COUNTRIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">State / Region (Optional)</label>
              <input
                type="text"
                placeholder="e.g. California, Ontario"
                value={bizState}
                onChange={(e) => setBizState(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">City (Optional)</label>
              <input
                type="text"
                placeholder="e.g. Austin, London"
                value={bizCity}
                onChange={(e) => setBizCity(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Search Radius (m)</label>
                <input
                  type="number"
                  min={100}
                  max={50000}
                  value={bizRadiusMeters}
                  onChange={(e) => setBizRadiusMeters(e.target.value)}
                  className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Max Results (1-50)</label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={bizMaxResults}
                  onChange={(e) => setBizMaxResults(Number(e.target.value) || 20)}
                  className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-700 font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={bizEnrichContacts}
              onChange={(e) => setBizEnrichContacts(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            Scan discovered business websites for public email, LinkedIn, and Instagram profile links
          </label>

          {searchError && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2.5">
              <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{searchError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleRunBusinessSearch}
            disabled={isSearching || !activeClient || !bizNiche.trim()}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold text-sm py-3 px-6 rounded-xl transition-colors cursor-pointer"
          >
            {isSearching ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Searching Local Businesses...</span>
              </>
            ) : (
              <>
                <Search className="w-4 h-4" />
                <span>Find Local Businesses</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* PROFILE MODE */}
      {searchMode === 'profile' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-5">
          <div>
            <h2 className="text-base font-bold text-slate-900">Find Similar Leads from a LinkedIn Profile</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Paste a sample client or prospect LinkedIn profile URL to automatically suggest matching search criteria.
            </p>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700">Reference LinkedIn Profile URL *</label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                <input
                  type="url"
                  placeholder="https://www.linkedin.com/in/example-profile"
                  value={clientProfileUrl}
                  onChange={(e) => setClientProfileUrl(e.target.value)}
                  className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl pl-10 pr-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <button
                type="button"
                onClick={handleAnalyzeProfile}
                disabled={isAnalyzing || !clientProfileUrl.trim()}
                className="min-h-[42px] flex items-center justify-center gap-2 bg-slate-900 hover:bg-blue-600 disabled:opacity-50 text-white font-semibold text-xs px-5 py-2.5 rounded-xl transition-colors cursor-pointer"
              >
                {isAnalyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{isAnalyzing ? 'Analyzing...' : 'Analyze Profile'}</span>
              </button>
            </div>
            {profileInputError && (
              <p className="text-xs text-red-600 flex items-center gap-1.5 pt-1">
                <XCircle className="w-4 h-4 shrink-0" /> {profileInputError}
              </p>
            )}
          </div>

          {analyzedIcp && (
            <div className="p-5 bg-slate-50 border border-slate-200 rounded-xl space-y-4">
              <div className="text-sm font-bold text-slate-900">Suggested Target Profile</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="bg-white p-3 rounded-xl border border-slate-200">
                  <span className="font-semibold text-slate-500 block mb-1">Job Titles</span>
                  <span className="text-slate-900 font-medium">{analyzedIcp.jobTitles.join(', ')}</span>
                </div>
                <div className="bg-white p-3 rounded-xl border border-slate-200">
                  <span className="font-semibold text-slate-500 block mb-1">Industries</span>
                  <span className="text-slate-900 font-medium">{analyzedIcp.industry.join(', ')}</span>
                </div>
                <div className="bg-white p-3 rounded-xl border border-slate-200">
                  <span className="font-semibold text-slate-500 block mb-1">Location</span>
                  <span className="text-slate-900 font-medium">
                    {analyzedIcp.city ? `${analyzedIcp.city}, ${analyzedIcp.country}` : analyzedIcp.country}
                  </span>
                </div>
                <div className="bg-white p-3 rounded-xl border border-slate-200">
                  <span className="font-semibold text-slate-500 block mb-1">Seniority & Size</span>
                  <span className="text-slate-900 font-medium">
                    {analyzedIcp.seniority.join(', ')} • {analyzedIcp.companySize.join(', ')}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleSearchWithAnalyzedIcp}
                disabled={isSearching || !activeClient}
                className="min-h-[42px] flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs px-5 py-2.5 rounded-xl cursor-pointer"
              >
                <Search className="w-4 h-4" />
                <span>Find Matching Leads</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* MANUAL EXECUTIVE FILTERS MODE */}
      {searchMode === 'manual' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Job Titles *</label>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  placeholder="Type a job title & press Enter"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddJobTitle(titleInput);
                    }
                  }}
                  className="flex-1 min-h-[40px] text-sm border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => handleAddJobTitle(titleInput)}
                  className="min-h-[40px] bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold px-3.5 rounded-xl cursor-pointer"
                >
                  Add
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5 min-h-[32px]">
                {jobTitles.map((title) => (
                  <span
                    key={title}
                    className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-800 border border-blue-200 text-xs font-medium px-2.5 py-1 rounded-lg"
                  >
                    {title}
                    <button
                      type="button"
                      onClick={() => handleRemoveJobTitle(title)}
                      className="text-blue-500 hover:text-blue-900 font-bold cursor-pointer"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-400">Quick add:</span>
                {POPULAR_JOB_TITLE_PRESETS.slice(0, 4).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleAddJobTitle(preset)}
                    className="text-blue-600 hover:underline bg-slate-50 px-2 py-0.5 rounded border border-slate-200 cursor-pointer"
                  >
                    +{preset}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Industry</label>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  placeholder="Type an industry & press Enter"
                  value={industryInput}
                  onChange={(e) => setIndustryInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddIndustry(industryInput);
                    }
                  }}
                  className="flex-1 min-h-[40px] text-sm border border-slate-200 rounded-xl px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => handleAddIndustry(industryInput)}
                  className="min-h-[40px] bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold px-3.5 rounded-xl cursor-pointer"
                >
                  Add
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5 min-h-[32px]">
                {industries.map((ind) => (
                  <span
                    key={ind}
                    className="inline-flex items-center gap-1.5 bg-slate-100 text-slate-800 border border-slate-200 text-xs font-medium px-2.5 py-1 rounded-lg"
                  >
                    {ind}
                    <button
                      type="button"
                      onClick={() => handleRemoveIndustry(ind)}
                      className="text-slate-500 hover:text-slate-900 font-bold cursor-pointer"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-400">Quick add:</span>
                {POPULAR_INDUSTRY_PRESETS.slice(0, 4).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleAddIndustry(preset)}
                    className="text-blue-600 hover:underline bg-slate-50 px-2 py-0.5 rounded border border-slate-200 cursor-pointer"
                  >
                    +{preset}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-slate-100">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Country *</label>
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {POPULAR_COUNTRIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">City (Optional)</label>
              <input
                type="text"
                placeholder="e.g. New York, London"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">Company Name (Optional)</label>
              <input
                type="text"
                placeholder="e.g. Acme Corp"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="w-full min-h-[42px] text-sm border border-slate-200 rounded-xl px-3.5 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="space-y-4 pt-4 border-t border-slate-100">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-2">Seniority Level</label>
              <div className="flex flex-wrap gap-2">
                {SENIORITY_OPTIONS.map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => toggleSeniority(level)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer ${
                      seniority.includes(level)
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">Company Size</label>
                <div className="flex flex-wrap gap-1.5">
                  {COMPANY_SIZE_OPTIONS.map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => toggleCompanySize(size)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-medium border cursor-pointer ${
                        companySize.includes(size)
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">Leads Requested</label>
                <div className="flex gap-1.5">
                  {[10, 20, 50, 100].map((num) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => setMaxLeads(num)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer tabular-nums ${
                        maxLeads === num
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {num}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {searchError && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2.5">
              <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{searchError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => handleRunSearch()}
            disabled={isSearching || !activeClient || isNotConfigured}
            className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-sm py-3 px-6 rounded-xl transition-colors cursor-pointer"
          >
            {isSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            <span>{isSearching ? 'Finding Leads...' : 'Find Leads'}</span>
          </button>
        </div>
      )}

      {/* Progress Modal */}
      {isSearching && progressState && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 text-center space-y-4">
            <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center mx-auto">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">{progressState.message}</h3>
              <p className="text-xs text-slate-500 mt-1">
                Discovering, verifying public contact channels, and removing duplicates
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Search Completion & Results */}
      {searchResultSummary && (() => {
        const leads = searchResultSummary.uniqueLeads || [];
        const dbFailuresCount = searchResultSummary.dbInsertFailures ?? 0;
        const persistenceFailed = searchResultSummary.persistenceStatus === 'failed';
        const persistencePartial = searchResultSummary.persistenceStatus === 'partial' || (dbFailuresCount > 0 && !persistenceFailed);
        const summaryReport = searchResultSummary.searchReport;
        const leadsSavedCount = searchResultSummary.readbackVerifiedCount ?? searchResultSummary.leadsSaved ?? 0;
        const igProfilesFoundCount =
          summaryReport?.instagramProfileFound ??
          leads.filter((l) => Boolean(l.instagramUsername || l.instagramProfileUrl)).length;

        return (
          <div className="space-y-5">
            <div
              className={`rounded-2xl p-6 space-y-4 border bg-white ${
                persistenceFailed
                  ? 'border-red-300'
                  : persistencePartial
                    ? 'border-amber-300'
                    : 'border-emerald-200'
              }`}
            >
              <div className="flex items-start gap-3">
                {persistenceFailed ? (
                  <XCircle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" />
                ) : persistencePartial ? (
                  <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
                )}
                <div className="flex-1">
                  <h3 className="text-base font-bold text-slate-900">
                    {persistenceFailed
                      ? `Unable to save ${dbFailuresCount} lead(s) to database`
                      : `Search Complete — ${leadsSavedCount} Lead${leadsSavedCount === 1 ? '' : 's'} Saved to ${activeClient?.name || 'Client'}`}
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">{searchResultSummary.persistenceMessage}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[11px] text-slate-500 font-medium">Discovered</p>
                  <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                    {summaryReport?.candidatesDiscovered ?? searchResultSummary.candidatesFound ?? 0}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[11px] text-slate-500 font-medium">Qualified</p>
                  <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
                    {searchResultSummary.qualifiedCandidatesCount ?? leads.length}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[11px] text-slate-500 font-medium">Instagram Found</p>
                  <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">{igProfilesFoundCount}</p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-[11px] text-emerald-700 font-medium">Saved & Verified</p>
                  <p className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5">{leadsSavedCount}</p>
                </div>
              </div>

              {/* Clean Customer Results List with Advanced Filtering & Quality Scoring */}
              {leads.length > 0 && (() => {
                const displayedLeads = leads.filter((lead) => {
                  if (resultSearchText.trim()) {
                    const term = resultSearchText.toLowerCase().trim();
                    const haystack = `${lead.fullName} ${lead.companyName || ''} ${lead.currentJobTitle || ''} ${lead.location || ''}`.toLowerCase();
                    if (!haystack.includes(term)) return false;
                  }
                  const score = lead.qualityScore ?? lead.relevanceScore ?? 0;
                  if (resultMinQuality > 0 && score < resultMinQuality) {
                    return false;
                  }
                  if (resultEmailOnly && (!lead.businessEmail || lead.emailVerificationStatus !== 'VERIFIED')) {
                    return false;
                  }
                  if (resultPhoneOnly && !lead.businessPhone) {
                    return false;
                  }
                  if (resultLinkedInOnly && !lead.linkedInProfileUrl) {
                    return false;
                  }
                  if (resultInstagramOnly && !lead.instagramUsername && !lead.instagramProfileUrl) {
                    return false;
                  }
                  return true;
                });

                return (
                  <div className="space-y-3 pt-2">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2">
                        <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                          Discovered Prospects
                        </h4>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-semibold tabular-nums">
                          Showing {displayedLeads.length} of {leads.length}
                        </span>
                      </div>

                      {/* Advanced Result Filter Controls */}
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          placeholder="Filter results..."
                          value={resultSearchText}
                          onChange={(e) => setResultSearchText(e.target.value)}
                          className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-blue-500 w-36"
                        />
                        <select
                          value={resultMinQuality}
                          onChange={(e) => setResultMinQuality(Number(e.target.value))}
                          className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-blue-500"
                        >
                          <option value={0}>All Quality Scores</option>
                          <option value={80}>Top Tier (80+ High)</option>
                          <option value={60}>Good (60+ Score)</option>
                          <option value={40}>Moderate (40+ Score)</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => setResultEmailOnly((prev) => !prev)}
                          className={`text-xs px-2.5 py-1.5 rounded-lg border font-medium transition-colors cursor-pointer flex items-center gap-1 ${
                            resultEmailOnly ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Mail className="w-3 h-3" /> Verified Email
                        </button>
                        <button
                          type="button"
                          onClick={() => setResultPhoneOnly((prev) => !prev)}
                          className={`text-xs px-2.5 py-1.5 rounded-lg border font-medium transition-colors cursor-pointer flex items-center gap-1 ${
                            resultPhoneOnly ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Phone className="w-3 h-3" /> Phone
                        </button>
                        <button
                          type="button"
                          onClick={() => setResultLinkedInOnly((prev) => !prev)}
                          className={`text-xs px-2.5 py-1.5 rounded-lg border font-medium transition-colors cursor-pointer flex items-center gap-1 ${
                            resultLinkedInOnly ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Linkedin className="w-3 h-3" /> LinkedIn
                        </button>
                      </div>
                    </div>

                    <div className="overflow-x-auto border border-slate-200 rounded-xl">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                          <tr>
                            <th className="py-2.5 px-3">Contact / Company</th>
                            <th className="py-2.5 px-3">Quality Score</th>
                            <th className="py-2.5 px-3">Channels & Verification</th>
                            <th className="py-2.5 px-3">Email &amp; Phone</th>
                            <th className="py-2.5 px-3">Website</th>
                            <th className="py-2.5 px-3">Location</th>
                            <th className="py-2.5 px-3">Source</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {displayedLeads.slice(0, 30).map((lead, idx) => {
                            const igUser = lead.instagramUsername || extractInstagramUsername(undefined, lead.instagramProfileUrl);
                            const igUrl = lead.instagramProfileUrl || (igUser ? `https://www.instagram.com/${igUser}/` : '');
                            const igOnly = isInstagramOnlyLead(lead);
                            const qScore = lead.qualityScore ?? lead.relevanceScore ?? 50;
                            const qTier = lead.qualityBreakdown?.tier || (qScore >= 80 ? 'High' : qScore >= 60 ? 'Medium' : qScore >= 40 ? 'Low' : 'Review');

                            return (
                              <tr key={`${lead.profileUrl}-${idx}`} className="hover:bg-slate-50/70">
                                <td className="py-2.5 px-3">
                                  <div className="font-semibold text-slate-900">{lead.fullName}</div>
                                  <div className="text-[11px] text-slate-500">
                                    {lead.companyName || '—'} {lead.currentJobTitle ? `• ${lead.currentJobTitle}` : ''}
                                  </div>
                                  {igOnly && (
                                    <span className="inline-block mt-0.5 text-[10px] font-medium text-pink-700">
                                      Instagram-only prospect
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3">
                                  <button
                                    type="button"
                                    onClick={() => setSelectedLeadForBreakdown(lead)}
                                    className={`px-2.5 py-1 rounded-full text-[11px] font-bold border cursor-pointer hover:opacity-90 transition-all flex items-center gap-1.5 tabular-nums ${
                                      qScore >= 80
                                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                        : qScore >= 60
                                        ? 'bg-blue-50 text-blue-800 border-blue-200'
                                        : qScore >= 40
                                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                                        : 'bg-slate-50 text-slate-700 border-slate-200'
                                    }`}
                                    title="Click to view 9-dimension quality score breakdown"
                                  >
                                    <span>{qScore}/100</span>
                                    <span className="text-[10px] font-semibold">{qTier}</span>
                                  </button>
                                </td>
                                <td className="py-2.5 px-3 space-y-1">
                                  <div className="flex flex-wrap gap-1">
                                    {lead.emailVerificationStatus === 'VERIFIED' && (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                        <ShieldCheck className="w-2.5 h-2.5" /> MX Verified
                                      </span>
                                    )}
                                    {lead.phoneVerificationStatus === 'VERIFIED' && (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-50 text-blue-700 border border-blue-200">
                                        <Phone className="w-2.5 h-2.5" /> Valid E.164
                                      </span>
                                    )}
                                    {lead.linkedInProfileUrl && (
                                      <a
                                        href={lead.linkedInProfileUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-50 text-sky-700 border border-sky-200 hover:underline"
                                      >
                                        <Linkedin className="w-2.5 h-2.5" /> LinkedIn
                                      </a>
                                    )}
                                    {igUser && (
                                      <a
                                        href={igUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-pink-50 text-pink-700 border border-pink-200 hover:underline"
                                      >
                                        <Instagram className="w-2.5 h-2.5" /> @{igUser}
                                      </a>
                                    )}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 space-y-0.5 font-mono text-[11px]">
                                  {lead.businessEmail && (
                                    <div className="flex items-center gap-1 text-slate-800">
                                      <Mail className="w-3 h-3 text-slate-400 shrink-0" />
                                      <span className="truncate max-w-[160px]">{lead.businessEmail}</span>
                                    </div>
                                  )}
                                  {lead.businessPhone && (
                                    <div className="flex items-center gap-1 text-slate-600">
                                      <Phone className="w-3 h-3 text-slate-400 shrink-0" />
                                      <span>{lead.businessPhone}</span>
                                    </div>
                                  )}
                                  {!lead.businessEmail && !lead.businessPhone && <span className="text-slate-400">—</span>}
                                </td>
                                <td className="py-2.5 px-3">
                                  {lead.businessWebsite ? (
                                    <a
                                      href={lead.businessWebsite}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-blue-600 hover:underline inline-flex items-center gap-1 truncate max-w-[150px]"
                                    >
                                      <span>{lead.businessWebsite.replace(/^https?:\/\/(www\.)?/, '')}</span>
                                      <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                                    </a>
                                  ) : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600">
                                  <span className="inline-flex items-center gap-1">
                                    <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                                    {lead.location || lead.businessCountry || '—'}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 text-slate-600">
                                  <div>{lead.source || 'Discovery'}</div>
                                  <div className="text-[10px] text-emerald-700 font-semibold">
                                    {lead.b2bClassification || 'Verified'}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}

              {/* Instagram Profiles Summary Table */}
              {(() => {
                const perLead = searchResultSummary.perLeadDiagnostics || [];
                const discoveredIgProfiles = perLead.filter(
                  (row) => Boolean(row.instagramUsername?.trim() || row.instagramProfileUrl?.trim() || row.instagramDiscoveryStatus === 'PROFILE_FOUND')
                );
                if (discoveredIgProfiles.length === 0) return null;

                return (
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setShowInstagramVerification((prev) => !prev)}
                      className="w-full px-4 py-3 bg-slate-50 hover:bg-slate-100 flex items-center justify-between text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <Instagram className="w-4 h-4 text-pink-600" />
                        <span className="text-xs font-bold text-slate-900">
                          Public Instagram Profile Discovery ({discoveredIgProfiles.length})
                        </span>
                      </div>
                      {showInstagramVerification ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
                    </button>
                    {showInstagramVerification && (
                      <div className="overflow-x-auto p-3">
                        <table className="min-w-full text-xs text-left">
                          <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2">Business</th>
                              <th className="px-3 py-2">Instagram ID</th>
                              <th className="px-3 py-2">Profile URL</th>
                              <th className="px-3 py-2">Source URL</th>
                              <th className="px-3 py-2">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {discoveredIgProfiles.map((row, i) => {
                              const handle = row.instagramUsername || extractInstagramUsername(undefined, row.instagramProfileUrl);
                              const url = row.instagramProfileUrl || (handle ? `https://www.instagram.com/${handle}/` : '');
                              return (
                                <tr key={`${row.businessName}-${i}`}>
                                  <td className="px-3 py-2 font-medium text-slate-900">{row.businessName}</td>
                                  <td className="px-3 py-2">{handle ? `@${handle}` : '—'}</td>
                                  <td className="px-3 py-2 font-mono text-[11px]">
                                    {url ? (
                                      <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                                        {url}
                                      </a>
                                    ) : '—'}
                                  </td>
                                  <td className="px-3 py-2 font-mono text-[11px] text-slate-500 truncate max-w-[180px]">
                                    {row.instagramSourceUrl || '—'}
                                  </td>
                                  <td className="px-3 py-2 font-medium text-slate-700">{row.instagramDiscoveryStatus}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Collapsible Advanced Diagnostics */}
              {((searchResultSummary.perLeadDiagnostics && searchResultSummary.perLeadDiagnostics.length > 0) ||
                (searchResultSummary.pipelineTrace && searchResultSummary.pipelineTrace.length > 0)) && (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowDeveloperDiagnostics((prev) => !prev)}
                    className="w-full px-4 py-3 flex items-center justify-between text-left bg-slate-50 hover:bg-slate-100 cursor-pointer"
                  >
                    <span className="text-xs font-semibold text-slate-700">
                      Search Diagnostics &amp; Filtering Summary
                    </span>
                    {showDeveloperDiagnostics ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
                  </button>
                  {showDeveloperDiagnostics && (
                    <div className="p-4 space-y-4 border-t border-slate-200 text-xs">
                      {searchResultSummary.exclusionBreakdown && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div className="p-2.5 bg-slate-50 rounded-lg">
                            <span className="text-slate-500 block">Missing Email</span>
                            <strong className="text-slate-900 tabular-nums">{searchResultSummary.exclusionBreakdown.missingEmail}</strong>
                          </div>
                          <div className="p-2.5 bg-slate-50 rounded-lg">
                            <span className="text-slate-500 block">Missing Phone</span>
                            <strong className="text-slate-900 tabular-nums">{searchResultSummary.exclusionBreakdown.missingPhone}</strong>
                          </div>
                          <div className="p-2.5 bg-slate-50 rounded-lg">
                            <span className="text-slate-500 block">Missing Website</span>
                            <strong className="text-slate-900 tabular-nums">{searchResultSummary.exclusionBreakdown.missingWebsite}</strong>
                          </div>
                          <div className="p-2.5 bg-slate-50 rounded-lg">
                            <span className="text-slate-500 block">Total Excluded</span>
                            <strong className="text-slate-900 tabular-nums">{searchResultSummary.exclusionBreakdown.totalExcluded}</strong>
                          </div>
                        </div>
                      )}
                      {searchResultSummary.perLeadDiagnostics && (
                        <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-80">
                          <table className="min-w-full text-[11px] text-left">
                            <thead className="bg-slate-50 text-slate-600 font-semibold sticky top-0">
                              <tr>
                                <th className="px-2.5 py-2">Company</th>
                                <th className="px-2.5 py-2">Website Fetch</th>
                                <th className="px-2.5 py-2">Email Status</th>
                                <th className="px-2.5 py-2">Instagram</th>
                                <th className="px-2.5 py-2">Outcome</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {searchResultSummary.perLeadDiagnostics.map((row, idx) => (
                                <tr key={`${row.businessName}-${idx}`}>
                                  <td className="px-2.5 py-2 font-medium text-slate-900">{row.businessName}</td>
                                  <td className="px-2.5 py-2 font-mono">{row.websiteFetchStatus}</td>
                                  <td className="px-2.5 py-2 font-mono">{row.emailExtractionStatus}</td>
                                  <td className="px-2.5 py-2 font-mono">{row.instagramDiscoveryStatus}</td>
                                  <td className="px-2.5 py-2">
                                    {row.finalQualificationStatus === 'QUALIFIED'
                                      ? 'Qualified'
                                      : formatExclusionReason(row.exactRejectionReason)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2 flex-wrap">
                {onExportGeneratedLeads && leads.length > 0 && (
                  <button
                    type="button"
                    onClick={onExportGeneratedLeads}
                    className="min-h-[40px] flex items-center gap-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 text-xs font-semibold px-4 py-2 rounded-xl cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    Export New Leads ({leads.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={onNavigateToLeads}
                  className="min-h-[40px] flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-4 py-2 rounded-xl cursor-pointer"
                >
                  Open Client Leads <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {/* 0-100 Lead Quality Score Breakdown Modal */}
      {selectedLeadForBreakdown && (() => {
        const lead = selectedLeadForBreakdown;
        const score = lead.qualityScore ?? lead.relevanceScore ?? 0;
        const breakdown = lead.qualityBreakdown;
        const tier = breakdown?.tier || (score >= 80 ? 'High' : score >= 60 ? 'Medium' : score >= 40 ? 'Low' : 'Needs Review');

        const criteriaList = [
          { name: '1. Job Title Relevance', score: breakdown?.jobTitleScore ?? 0, max: 20, details: breakdown?.jobTitleDetails || 'Evaluated role designation and decision-maker status' },
          { name: '2. Industry & Niche', score: breakdown?.industryScore ?? 0, max: 15, details: breakdown?.industryDetails || 'Evaluated industry and business niche alignment' },
          { name: '3. Company Affiliation', score: breakdown?.companyScore ?? 0, max: 10, details: breakdown?.companyDetails || 'Verified company name and organization record' },
          { name: '4. Location Relevance', score: breakdown?.locationScore ?? 0, max: 10, details: breakdown?.locationDetails || 'Evaluated country and city geographic targeting' },
          { name: '5. Email Deliverability', score: breakdown?.emailScore ?? 0, max: 15, details: breakdown?.emailDetails || 'Evaluated DNS MX record and website extraction' },
          { name: '6. Phone Validation', score: breakdown?.phoneScore ?? 0, max: 10, details: breakdown?.phoneDetails || 'Evaluated international E.164 phone formatting' },
          { name: '7. Official Website', score: breakdown?.websiteScore ?? 0, max: 10, details: breakdown?.websiteDetails || 'Verified company web domain and reachability' },
          { name: '8. LinkedIn Profile', score: breakdown?.linkedInScore ?? 0, max: 5, details: breakdown?.linkedInDetails || 'Verified direct LinkedIn profile link' },
          { name: '9. Data Completeness', score: breakdown?.completenessScore ?? 0, max: 5, details: breakdown?.completenessDetails || 'Evaluated contact channel availability across channels' }
        ];

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
            <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto space-y-4">
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">{lead.fullName}</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {lead.companyName || 'Organization'} • {lead.currentJobTitle || 'Professional'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedLeadForBreakdown(null)}
                  className="p-1 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <XCircle className="w-5 h-5" />
                </button>
              </div>

              {/* Total Score Header */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-slate-500">Lead Quality Score</div>
                  <div className="text-2xl font-black text-slate-900 tabular-nums">
                    {score} <span className="text-sm font-semibold text-slate-500">/ 100</span>
                  </div>
                </div>
                <span className={`px-3 py-1 rounded-full text-xs font-bold ${
                  score >= 80
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : score >= 60
                    ? 'bg-blue-100 text-blue-800 border border-blue-200'
                    : score >= 40
                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                }`}>
                  {tier} Quality
                </span>
              </div>

              {/* 9 Dimensions Breakdown */}
              <div className="space-y-2.5">
                <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Transparent Score Breakdown
                </h4>
                <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl overflow-hidden">
                  {criteriaList.map((crit) => (
                    <div key={crit.name} className="p-3 bg-white hover:bg-slate-50/50">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800">{crit.name}</span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums">
                          {crit.score} / {crit.max} pts
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                        {crit.details}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => setSelectedLeadForBreakdown(null)}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl cursor-pointer"
                >
                  Close Breakdown
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
