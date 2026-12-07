import React, { useState } from 'react';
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
import { Search, Sparkles, Filter, CheckCircle2, Loader2, AlertTriangle, ArrowRight, ShieldCheck, Tag, XCircle, Settings, Link, User, Globe, Building2, FileSpreadsheet, BarChart3, Check, ChevronDown, ChevronUp, Instagram, ExternalLink, ArrowUpDown, ArrowUp, ArrowDown } from 'lucide-react';
import { apiUrl, authenticatedFetch } from '../services/apiClient';
import type { LeadPersistenceStatus } from '../services/supabaseDataService';
import { extractInstagramUsername, computeFollowerFilteringDecision } from '../services/deduplication';

interface LeadFinderViewProps {
  clients: Client[];
  activeClient: Client | null;
  onSelectClient: (clientId: string) => void;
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
      minInstagramFollowers?: number;
      maxInstagramFollowers?: number;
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
      companySize?: string[];
      minInstagramFollowers?: number;
      maxInstagramFollowers?: number;
      maxLeads: number;
      keywords?: string;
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
  'Chief Medical Officer',
  'Director of Operations',
  'CTO',
  'Managing Director',
  'Clinical Director'
];

const POPULAR_INDUSTRY_PRESETS = [
  'Healthcare',
  'Technology & SaaS',
  'Hospitals & Medical Practice',
  'Financial Services',
  'Real Estate',
  'Marketing & Advertising',
  'Management Consulting'
];

const EXCLUSION_REASON_LABELS: Record<string, string> = {
  missingEmail: 'Missing mandatory business email',
  invalidEmail: 'Invalid business email format',
  missingPhone: 'Missing mandatory business phone',
  invalidPhone: 'Invalid business phone number',
  missingWebsite: 'Missing mandatory official website',
  invalidWebsite: 'Invalid or inaccessible official website',
  instagramNotFound: 'No official Instagram profile discovered',
  instagramFollowersUnavailable: 'FOLLOWER_COUNT_UNAVAILABLE — Follower count unavailable',
  instagramFollowersBelowMin: 'Follower count below minimum threshold',
  instagramFollowersAboveMax: 'Follower count exceeds maximum threshold',
  duplicate: 'Duplicate business or lead record',
  otherErrors: 'Enrichment or record validation error'
};

function formatExclusionReason(reason: string | null): string {
  if (!reason) return 'EXCLUDED';
  return EXCLUSION_REASON_LABELS[reason] || reason;
}

export const LeadFinderView: React.FC<LeadFinderViewProps> = ({
  clients,
  activeClient,
  onSelectClient,
  onExecuteSearch,
  onExecuteBusinessSearch,
  onExecuteUnifiedSearch,
  onNavigateToLeads,
  onNavigateToSettings,
  onExportGeneratedLeads,
  providerStatus,
  providerType,
  onEnableMockMode
}) => {
  // Search Mode state: 'unified' | 'business' | 'manual' | 'profile'
  const [searchMode, setSearchMode] = useState<'unified' | 'business' | 'manual' | 'profile'>('unified');

  // Unified Multi-Platform Search State
  const [unifiedIndustry, setUnifiedIndustry] = useState('Technology & SaaS');
  const [unifiedJobTitle, setUnifiedJobTitle] = useState('Founder, CEO');
  const [unifiedCountry, setUnifiedCountry] = useState('United States');
  const [unifiedCity, setUnifiedCity] = useState('');
  const [unifiedCompanyName, setUnifiedCompanyName] = useState('');
  const [unifiedCompanySize, setUnifiedCompanySize] = useState<CompanySizeRange[]>([]);
  const [unifiedMinFollowers, setUnifiedMinFollowers] = useState<string | number>('');
  const [unifiedMaxFollowers, setUnifiedMaxFollowers] = useState<string | number>('');
  const [unifiedMaxLeads, setUnifiedMaxLeads] = useState<number>(20);

  // Business Discovery (SalesPilot Maps) Mode state
  const [bizNiche, setBizNiche] = useState('Clinical Dietitian');
  const [bizCategory, setBizCategory] = useState('');
  const [bizCountry, setBizCountry] = useState('India');
  const [bizState, setBizState] = useState('');
  const [bizCity, setBizCity] = useState('');
  const [bizRadiusMeters, setBizRadiusMeters] = useState<string>('5000');
  const [bizMaxResults, setBizMaxResults] = useState<number>(20);
  const [bizEnrichContacts, setBizEnrichContacts] = useState<boolean>(true);
  const [bizMinFollowers, setBizMinFollowers] = useState<string | number>('');
  const [bizMaxFollowers, setBizMaxFollowers] = useState<string | number>('');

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

  // Manual Form State
  const [jobTitles, setJobTitles] = useState<string[]>(['Founder', 'CEO', 'Marketing Manager']);
  const [titleInput, setTitleInput] = useState('');
  
  const [industries, setIndustries] = useState<string[]>(['Technology & SaaS']);
  const [industryInput, setIndustryInput] = useState('');

  const [country, setCountry] = useState('United States');
  const [city, setCity] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [minFollowers, setMinFollowers] = useState<string | number>('');
  const [maxFollowers, setMaxFollowers] = useState<string | number>('');

  const [seniority, setSeniority] = useState<SeniorityLevel[]>(['Director', 'VP', 'C-Level']);
  const [companySize, setCompanySize] = useState<CompanySizeRange[]>(['11-50', '51-200']);

  const [maxLeads, setMaxLeads] = useState<number>(50);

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
  const [igFollowerSortOrder, setIgFollowerSortOrder] = useState<'desc' | 'asc'>('desc');
  const [igDecisionFilter, setIgDecisionFilter] = useState<'ALL' | 'Within Range' | 'Below Range' | 'Above Range' | 'Unavailable'>('ALL');

  // Tag helper functions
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
    if (seniority.includes(level)) {
      setSeniority(seniority.filter((s) => s !== level));
    } else {
      setSeniority([...seniority, level]);
    }
  };

  const toggleCompanySize = (size: CompanySizeRange) => {
    if (companySize.includes(size)) {
      setCompanySize(companySize.filter((c) => c !== size));
    } else {
      setCompanySize([...companySize, size]);
    }
  };

  const toggleUnifiedCompanySize = (size: CompanySizeRange) => {
    if (unifiedCompanySize.includes(size)) {
      setUnifiedCompanySize(unifiedCompanySize.filter((c) => c !== size));
    } else {
      setUnifiedCompanySize([...unifiedCompanySize, size]);
    }
  };

  const handleAnalyzeProfile = async () => {
    const url = clientProfileUrl.trim();
    const linkedInRegex = /https?:\/\/(www\.)?linkedin\.com\/in\/[\w-]+/i;

    if (!url) {
      setProfileInputError('Please enter a LinkedIn profile URL.');
      return;
    }

    if (!linkedInRegex.test(url)) {
      setProfileInputError('Invalid LinkedIn profile URL. Example: https://www.linkedin.com/in/example');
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
        throw new Error(data.error || 'Failed to analyze LinkedIn profile.');
      }

      setAnalyzedIcp(data.icp);
    } catch (err: any) {
      setProfileInputError(err.message || 'Error communicating with profile analyzer.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleRunSearch = async (overrideFilters?: LeadFilter) => {
    if (!activeClient) {
      setSearchError('Please select or create an active target client first.');
      return;
    }

    let activeJobTitles = overrideFilters ? overrideFilters.jobTitles : [...jobTitles];
    if (activeJobTitles.length === 0 && titleInput.trim()) {
      activeJobTitles = [titleInput.trim()];
      setJobTitles(activeJobTitles);
      setTitleInput('');
    }

    if (activeJobTitles.length === 0) {
      setSearchError('At least one job title is required.');
      return;
    }

    let activeIndustries = overrideFilters ? overrideFilters.industry : [...industries];
    if (industryInput.trim() && !activeIndustries.includes(industryInput.trim())) {
      activeIndustries.push(industryInput.trim());
      setIndustries(activeIndustries);
      setIndustryInput('');
    }

    const manualMin = minFollowers !== '' ? Number(minFollowers) : undefined;
    const manualMax = maxFollowers !== '' ? Number(maxFollowers) : undefined;
    if (!overrideFilters) {
      if ((manualMin !== undefined && manualMin < 0) || (manualMax !== undefined && manualMax < 0)) {
        setSearchError('Minimum and maximum followers must be non-negative numbers.');
        return;
      }
      if (manualMin !== undefined && manualMax !== undefined && manualMin > manualMax) {
        setSearchError('Minimum followers cannot be greater than maximum followers.');
        return;
      }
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
        minInstagramFollowers: manualMin,
        maxInstagramFollowers: manualMax,
        seniority,
        companySize,
        maxLeads: Math.min(Math.max(maxLeads, 1), 500)
      })
    };

    try {
      setProgressState({ step: 1, message: 'Preparing search parameters...' });
      await new Promise((r) => setTimeout(r, 300));

      setProgressState({ step: 2, message: 'Connecting to server lead provider...' });
      
      const result = await onExecuteSearch(filters, activeClient);

      setProgressState({ step: 3, message: 'Validating public lead records...' });
      await new Promise((r) => setTimeout(r, 300));

      setProgressState({ step: 4, message: 'Deduplicating provider records...' });
      await new Promise((r) => setTimeout(r, 300));

      setProgressState({ step: 5, message: 'Saving unique leads to client database...' });
      await new Promise((r) => setTimeout(r, 200));

      setSearchResultSummary({
        candidatesFound: result.candidatesFound,
        duplicatesRemoved: result.duplicatesRemoved,
        finalCount: result.finalCount,
        qualifiedCandidatesCount: result.qualifiedCandidatesCount,
        leadsSaved: result.leadsSaved,
        insertedLeadsCount: result.insertedLeadsCount,
        linkedClientLeadsCount: result.linkedClientLeadsCount,
        readbackVerifiedCount: result.readbackVerifiedCount,
        duplicatesSkipped: result.duplicatesSkipped,
        unqualifiedRejected: result.unqualifiedRejected,
        dbInsertFailures: result.dbInsertFailures,
        persistenceFailures: result.persistenceFailures,
        persistenceStatus: result.persistenceStatus,
        persistenceMessage: result.persistenceMessage,
        uniqueLeads: result.uniqueLeads,
        metrics: result.metrics,
        exclusionBreakdown: result.exclusionBreakdown,
        searchReport: result.searchReport,
        perLeadDiagnostics: result.perLeadDiagnostics,
        pipelineTrace: result.pipelineTrace
      });
    } catch (err: any) {
      setSearchError(err.message || 'An error occurred while finding leads.');
    } finally {
      setIsSearching(false);
      setProgressState(null);
    }
  };

  const handleRunBusinessSearch = async () => {
    if (!activeClient) {
      setSearchError('Please select or create an active target client first.');
      return;
    }

    if (!bizNiche.trim() || !bizCountry.trim()) {
      setSearchError('Business niche and country are required for business discovery.');
      return;
    }

    const minVal = bizMinFollowers !== '' ? Number(bizMinFollowers) : undefined;
    const maxVal = bizMaxFollowers !== '' ? Number(bizMaxFollowers) : undefined;
    if ((minVal !== undefined && minVal < 0) || (maxVal !== undefined && maxVal < 0)) {
      setSearchError('Minimum and maximum followers must be non-negative numbers.');
      return;
    }
    if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
      setSearchError('Minimum followers cannot be greater than maximum followers.');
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
      enrichContacts: bizEnrichContacts,
      minInstagramFollowers: minVal,
      maxInstagramFollowers: maxVal
    };

    try {
      setProgressState({ step: 1, message: 'Discovering businesses across batches...' });
      await new Promise((r) => setTimeout(r, 180));
      setProgressState({ step: 2, message: 'Enriching contacts & verifying Instagram followers via Meta Graph API v26.0...' });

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
          throw new Error(data.error || 'SalesPilot Maps discovery failed.');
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
          persistenceMessage: `Discovered ${(data.leads || []).length} qualifying businesses (preview only, not saved to CRM).`,
          metrics: data.metrics,
          exclusionBreakdown: data.exclusionBreakdown,
          searchReport: data.searchReport,
          perLeadDiagnostics: data.perLeadDiagnostics,
          pipelineTrace: data.pipelineTrace
        };
      }

      setProgressState({ step: 5, message: 'Saving qualified leads & verifying CRM persistence...' });
      setSearchResultSummary(summary);
    } catch (err: any) {
      setSearchError(err.message || 'An error occurred during SalesPilot Maps discovery.');
    } finally {
      setIsSearching(false);
      setProgressState(null);
    }
  };

  const handleRunUnifiedSearch = async () => {
    if (!activeClient) {
      setSearchError('Please select or create an active target client first.');
      return;
    }

    if (!unifiedCountry.trim()) {
      setSearchError('Country is required for multi-platform lead discovery.');
      return;
    }

    const minF = unifiedMinFollowers !== '' ? Number(unifiedMinFollowers) : undefined;
    const maxF = unifiedMaxFollowers !== '' ? Number(unifiedMaxFollowers) : undefined;

    if (minF !== undefined && minF < 0) {
      setSearchError('Minimum followers cannot be negative.');
      return;
    }
    if (maxF !== undefined && maxF < 0) {
      setSearchError('Maximum followers cannot be negative.');
      return;
    }
    if (minF !== undefined && maxF !== undefined && minF > maxF) {
      setSearchError(`Minimum followers (${minF.toLocaleString()}) cannot be greater than maximum followers (${maxF.toLocaleString()}).`);
      return;
    }

    setIsSearching(true);
    setSearchError(null);
    setSearchResultSummary(null);

    try {
      setProgressState({ step: 1, message: 'Discovering prospects across LinkedIn/Wikidata & Maps places...' });

      if (onExecuteUnifiedSearch) {
        const result = await onExecuteUnifiedSearch({
          industry: unifiedIndustry.trim() || undefined,
          niche: unifiedIndustry.trim() || undefined,
          jobTitles: unifiedJobTitle.trim() ? unifiedJobTitle.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
          country: unifiedCountry.trim(),
          city: unifiedCity.trim() || undefined,
          companyName: unifiedCompanyName.trim() || undefined,
          companySize: unifiedCompanySize.length > 0 ? unifiedCompanySize : undefined,
          minInstagramFollowers: minF,
          maxInstagramFollowers: maxF,
          maxLeads: unifiedMaxLeads
        }, activeClient);

        setSearchResultSummary({
          candidatesFound: result.candidatesFound,
          duplicatesRemoved: result.duplicatesRemoved,
          finalCount: result.finalCount,
          qualifiedCandidatesCount: result.qualifiedCandidatesCount,
          leadsSaved: result.leadsSaved,
          insertedLeadsCount: result.insertedLeadsCount,
          linkedClientLeadsCount: result.linkedClientLeadsCount,
          readbackVerifiedCount: result.readbackVerifiedCount,
          duplicatesSkipped: result.duplicatesSkipped,
          unqualifiedRejected: result.unqualifiedRejected,
          dbInsertFailures: result.dbInsertFailures,
          persistenceFailures: result.persistenceFailures,
          persistenceStatus: result.persistenceStatus,
          persistenceMessage: result.persistenceMessage,
          uniqueLeads: result.uniqueLeads,
          metrics: result.metrics,
          exclusionBreakdown: result.exclusionBreakdown,
          searchReport: result.searchReport,
          perLeadDiagnostics: result.perLeadDiagnostics,
          pipelineTrace: result.pipelineTrace
        });
      } else {
        // Fallback to onExecuteSearch with unified parameters
        const cleanTitles = unifiedJobTitle.trim() ? unifiedJobTitle.split(',').map((s) => s.trim()).filter(Boolean) : [unifiedIndustry.trim() || 'Business'];
        const cleanIndustries = unifiedIndustry.trim() ? [unifiedIndustry.trim()] : [];
        const outcome = await onExecuteSearch({
          jobTitles: cleanTitles,
          industry: cleanIndustries,
          country: unifiedCountry.trim(),
          city: unifiedCity.trim() || undefined,
          companyName: unifiedCompanyName.trim() || undefined,
          minInstagramFollowers: minF,
          maxInstagramFollowers: maxF,
          seniority: [],
          companySize: unifiedCompanySize,
          maxLeads: unifiedMaxLeads
        }, activeClient);

        setSearchResultSummary(outcome);
      }
    } catch (err: any) {
      setSearchError(err.message || 'Unified multi-platform lead search failed.');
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
      maxLeads: Math.min(Math.max(maxLeads, 1), 500),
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
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Find Potential Customers</h1>
          <p className="text-xs text-gray-500 mt-1">
            Discover verified businesses via SalesPilot Maps API, Manual Filters, or LinkedIn Profile Mode.
          </p>
        </div>

        {/* Active Client Selection Card */}
        <div className="bg-blue-50 border border-blue-200 p-3 rounded-2xl flex items-center gap-3">
          <div className="text-right">
            <span className="text-[10px] font-bold text-blue-700 uppercase tracking-wider block">
              Target Client
            </span>
            <select
              value={activeClient ? activeClient.id : ''}
              onChange={(e) => onSelectClient(e.target.value)}
              className="bg-transparent text-xs font-bold text-blue-900 focus:outline-none cursor-pointer"
            >
              <option value="" disabled>-- Select Client --</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.niche})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Mandatory Empty State Banner when No Provider Configured */}
      {isNotConfigured && (
        <div className="p-6 bg-amber-50/90 border-2 border-amber-300 rounded-2xl space-y-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h3 className="text-base font-bold text-amber-900">
                {providerStatus.message}
              </h3>
              <p className="text-xs text-amber-800">
                Select a configured provider in Settings before searching.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              onClick={onNavigateToSettings}
              className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-4 py-2 rounded-xl transition-colors shadow-xs"
            >
            <Settings className="w-4 h-4 text-white" /> Configure the selected provider in Settings
            </button>
          </div>
        </div>
      )}

      {!activeClient && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-center gap-3 text-amber-800 text-xs">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
          <span>
            Please select a target client above before running a lead search so all discovered leads remain isolated to that client.
          </span>
        </div>
      )}

      {/* Mode Selector Tabs */}
      <div className="flex flex-wrap bg-gray-100 p-1 rounded-2xl max-w-3xl gap-1">
        <button
          type="button"
          onClick={() => setSearchMode('unified')}
          className={`flex-1 min-w-[170px] py-2.5 px-4 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 ${
            searchMode === 'unified'
              ? 'bg-white text-indigo-950 shadow-xs'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Sparkles className="w-4 h-4 text-indigo-600" />
          Unified Lead Discovery
        </button>
        <button
          type="button"
          onClick={() => setSearchMode('business')}
          className={`flex-1 min-w-[150px] py-2.5 px-4 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 ${
            searchMode === 'business'
              ? 'bg-white text-emerald-900 shadow-xs'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Building2 className="w-4 h-4 text-emerald-600" />
          Business Discovery
        </button>
        <button
          type="button"
          onClick={() => setSearchMode('manual')}
          className={`flex-1 min-w-[140px] py-2.5 px-4 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 ${
            searchMode === 'manual'
              ? 'bg-white text-blue-900 shadow-xs'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Filter className="w-4 h-4 text-blue-600" />
          Manual Filters
        </button>
        <button
          type="button"
          onClick={() => setSearchMode('profile')}
          className={`flex-1 min-w-[140px] py-2.5 px-4 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 ${
            searchMode === 'profile'
              ? 'bg-white text-purple-900 shadow-xs'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          <Link className="w-4 h-4 text-purple-600" />
          Profile Mode
        </button>
      </div>

      {/* UNIFIED MULTI-PLATFORM DISCOVERY MODE VIEW */}
      {searchMode === 'unified' && (
        <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-4">
            <div className="space-y-1">
              <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-indigo-600" /> Unified Multi-Platform Lead Discovery
              </h2>
              <p className="text-xs text-gray-500">
                Combines public LinkedIn profile discovery with physical business places, cross-references corporate websites, and enforces strict contact verification.
              </p>
            </div>
            <span className="text-[11px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 px-3 py-1 rounded-xl shrink-0">
              Multi-Platform Pipeline
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Industry / Niche */}
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Industry / Niche *
              </label>
              <input
                type="text"
                placeholder="e.g. Technology & SaaS, Healthcare, Real Estate, Dental Clinic"
                value={unifiedIndustry}
                onChange={(e) => setUnifiedIndustry(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {POPULAR_INDUSTRY_PRESETS.slice(0, 4).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setUnifiedIndustry(preset)}
                    className="text-[11px] bg-gray-50 hover:bg-indigo-50 text-gray-600 hover:text-indigo-700 border border-gray-200 hover:border-indigo-200 px-2 py-0.5 rounded-lg transition-colors cursor-pointer"
                  >
                    + {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Job Title / Profession */}
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Job Title / Profession (Comma-separated)
              </label>
              <input
                type="text"
                placeholder="e.g. Founder, CEO, VP of Sales, Marketing Director"
                value={unifiedJobTitle}
                onChange={(e) => setUnifiedJobTitle(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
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
                    className="text-[11px] bg-gray-50 hover:bg-indigo-50 text-gray-600 hover:text-indigo-700 border border-gray-200 hover:border-indigo-200 px-2 py-0.5 rounded-lg transition-colors cursor-pointer"
                  >
                    + {title}
                  </button>
                ))}
              </div>
            </div>

            {/* Country */}
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Country *
              </label>
              <select
                value={unifiedCountry}
                onChange={(e) => setUnifiedCountry(e.target.value)}
                className="w-full text-xs font-medium border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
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
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                City (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. San Francisco, London, Sydney, Austin"
                value={unifiedCity}
                onChange={(e) => setUnifiedCity(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>

            {/* Company Name */}
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Target Company Name (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Stripe, Shopify, or leave blank for industry-wide search"
                value={unifiedCompanyName}
                onChange={(e) => setUnifiedCompanyName(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
            </div>

            {/* Leads to Deliver */}
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Target Leads to Deliver
              </label>
              <div className="flex items-center gap-2">
                {[10, 20, 50, 100].map((num) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => setUnifiedMaxLeads(num)}
                    className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      unifiedMaxLeads === num
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-white text-gray-700 border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    {num}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Company Size */}
          <div>
            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
              Company Size (Employees - Optional)
            </label>
            <div className="flex flex-wrap gap-2">
              {COMPANY_SIZE_OPTIONS.map((size) => {
                const isSelected = unifiedCompanySize.includes(size);
                return (
                  <button
                    key={size}
                    type="button"
                    onClick={() => toggleUnifiedCompanySize(size)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-300'
                        : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    {size} employees
                  </button>
                );
              })}
            </div>
          </div>

          {/* Instagram Follower Filter Card */}
          <div className="bg-gradient-to-r from-pink-50/70 via-purple-50/70 to-indigo-50/70 border border-pink-200 p-4 rounded-2xl space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-extrabold bg-pink-600 text-white px-2 py-0.5 rounded-md uppercase tracking-wider flex items-center gap-1">
                  <Instagram className="w-3 h-3" /> Meta Graph API v26.0
                </span>
                <span className="text-[11px] text-gray-700 font-medium">
                  Verified Instagram Follower Range Filter (Inclusive)
                </span>
              </div>
              {(unifiedMinFollowers !== '' || unifiedMaxFollowers !== '') && (
                <button
                  type="button"
                  onClick={() => {
                    setUnifiedMinFollowers('');
                    setUnifiedMaxFollowers('');
                  }}
                  className="text-[11px] text-pink-700 hover:text-pink-900 underline font-medium cursor-pointer"
                >
                  Clear filter
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                  Minimum Followers
                </label>
                <input
                  type="number"
                  min="0"
                  placeholder="e.g. 1000"
                  value={unifiedMinFollowers}
                  onChange={(e) => setUnifiedMinFollowers(e.target.value)}
                  className="w-full text-xs border border-pink-200 bg-white rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-gray-600 mb-1">
                  Maximum Followers
                </label>
                <input
                  type="number"
                  min="0"
                  placeholder="e.g. 50000"
                  value={unifiedMaxFollowers}
                  onChange={(e) => setUnifiedMaxFollowers(e.target.value)}
                  className="w-full text-xs border border-pink-200 bg-white rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500"
                />
              </div>
            </div>
            <p className="text-[10px] text-gray-500">
              When configured, only prospects with verified Instagram business profiles and follower counts within range are approved.
            </p>
          </div>

          {/* Verification Pipeline Standards */}
          <div className="bg-slate-50 border border-slate-200 p-4 rounded-2xl space-y-2">
            <div className="flex items-center gap-2 text-slate-900 font-bold text-xs uppercase tracking-wider">
              <ShieldCheck className="w-4 h-4 text-indigo-600" />
              Verified Contact Quality Guarantee
            </div>
            <p className="text-xs text-slate-600">
              All multi-platform leads pass through individual verification steps before qualification:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1 text-xs">
              <div className="flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-xl border border-slate-200 font-semibold text-gray-800">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>DNS MX Mail Resolution</span>
              </div>
              <div className="flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-xl border border-slate-200 font-semibold text-gray-800">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>E.164 Phone Formatting</span>
              </div>
              <div className="flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-xl border border-slate-200 font-semibold text-gray-800">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>LinkedIn Profile Cross-Ref</span>
              </div>
              <div className="flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-xl border border-slate-200 font-semibold text-gray-800">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Zero Fabricated Data</span>
              </div>
            </div>
          </div>

          {/* Action Button */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={handleRunUnifiedSearch}
              disabled={isSearching || !activeClient}
              className={`flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-bold text-white transition-all shadow-md cursor-pointer ${
                isSearching || !activeClient
                  ? 'bg-gray-400 cursor-not-allowed opacity-75'
                  : 'bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99]'
              }`}
            >
              {isSearching ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Discovering & Verifying Multi-Platform Leads...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Find Multi-Platform Leads</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* BUSINESS DISCOVERY (SALESPILOT MAPS API) MODE VIEW */}
      {searchMode === 'business' && (
        <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-4">
            <div className="space-y-1">
              <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
                <Globe className="w-5 h-5 text-emerald-600" /> SalesPilot Maps Business Discovery
              </h2>
              <p className="text-xs text-gray-500">
                Primary business discovery provider with automatic public email, Instagram, and LinkedIn enrichment.
              </p>
            </div>
            <span className="text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 px-3 py-1 rounded-xl shrink-0">
              Primary Business Provider
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Business Niche *
              </label>
              <input
                type="text"
                placeholder="e.g. Clinical Dietitian, Dental Clinic, Digital Agency"
                value={bizNiche}
                onChange={(e) => setBizNiche(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Business Category (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Nutritionist, Healthcare, Clinic"
                value={bizCategory}
                onChange={(e) => setBizCategory(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Country *
              </label>
              <select
                value={bizCountry}
                onChange={(e) => setBizCountry(e.target.value)}
                className="w-full text-xs font-medium border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              >
                {POPULAR_COUNTRIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                State / Region (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Maharashtra, California"
                value={bizState}
                onChange={(e) => setBizState(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                City (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Mumbai, Bengaluru, Austin"
                value={bizCity}
                onChange={(e) => setBizCity(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                  Radius (Meters)
                </label>
                <input
                  type="number"
                  min={100}
                  max={50000}
                  placeholder="5000"
                  value={bizRadiusMeters}
                  onChange={(e) => setBizRadiusMeters(e.target.value)}
                  className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                  Max Results (1-50)
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={bizMaxResults}
                  onChange={(e) => setBizMaxResults(Number(e.target.value) || 20)}
                  className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-gray-700 font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={bizEnrichContacts}
              onChange={(e) => setBizEnrichContacts(e.target.checked)}
              className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
            />
            Enrich discovered websites for public business email, Instagram profile, and LinkedIn profile (preserves independent verification statuses)
          </label>

          {/* Mandatory Contact Requirements Section */}
          <div className="bg-emerald-50/60 border border-emerald-200 p-4 rounded-2xl space-y-2">
            <div className="flex items-center gap-2 text-emerald-900 font-bold text-xs uppercase tracking-wider">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              Mandatory Contact Requirements (Enforced)
            </div>
            <p className="text-xs text-emerald-700">
              Every qualified business lead must have all three mandatory contact fields verified. Incomplete records are strictly excluded.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-xs">
              <div className="flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-xl border border-emerald-100 font-semibold text-gray-800">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Business Email — Required</span>
              </div>
              <div className="flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-xl border border-emerald-100 font-semibold text-gray-800">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Business Phone — Required</span>
              </div>
              <div className="flex items-center gap-1.5 bg-white px-3 py-1.5 rounded-xl border border-emerald-100 font-semibold text-gray-800">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>Official Website — Required</span>
              </div>
            </div>
          </div>

          {/* Instagram Audience Size Filter Card */}
          <div className="bg-gradient-to-r from-pink-50/70 to-purple-50/70 border border-pink-200 p-4 rounded-2xl space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-extrabold bg-pink-600 text-white px-2 py-0.5 rounded-md uppercase tracking-wider">
                  Instagram Audience Size
                </span>
                <span className="text-[11px] text-gray-600">
                  Filter discovered business leads by verified Instagram follower range (Optional).
                </span>
              </div>
              {(bizMinFollowers !== '' || bizMaxFollowers !== '') && (
                <button
                  type="button"
                  onClick={() => { setBizMinFollowers(''); setBizMaxFollowers(''); }}
                  className="text-[11px] font-semibold text-pink-700 hover:text-pink-900 cursor-pointer"
                >
                  Clear Filters
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
                  Minimum Followers
                </label>
                <input
                  type="number"
                  min={0}
                  placeholder="e.g. 500"
                  value={bizMinFollowers}
                  onChange={(e) => setBizMinFollowers(e.target.value)}
                  className="w-full text-xs border border-gray-300 rounded-xl px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
                  Maximum Followers
                </label>
                <input
                  type="number"
                  min={0}
                  placeholder="e.g. 20000"
                  value={bizMaxFollowers}
                  onChange={(e) => setBizMaxFollowers(e.target.value)}
                  className="w-full text-xs border border-gray-300 rounded-xl px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500"
                />
              </div>
            </div>
          </div>

          {searchError && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-xs text-red-700 font-medium flex items-start gap-2">
              <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Business Discovery Error</p>
                <p className="mt-0.5">{searchError}</p>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleRunBusinessSearch}
            disabled={isSearching || !activeClient || !bizNiche.trim()}
            className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-sm py-3.5 px-6 rounded-2xl transition-all shadow-md shadow-emerald-600/20 cursor-pointer"
          >
            {isSearching ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>Discovering & Enriching Businesses...</span>
              </>
            ) : (
              <>
                <Search className="w-5 h-5" />
                <span>Discover Businesses via SalesPilot Maps</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* PROFILE MODE VIEW */}
      {searchMode === 'profile' && (
        <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-6">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-gray-900 flex items-center gap-2">
              <Link className="w-5 h-5 text-purple-600" /> LinkedIn Profile ICP Mode
            </h2>
            <p className="text-xs text-gray-500">
              Paste a client or reference LinkedIn profile URL. We will analyze the profile and generate a target Ideal Customer Profile (ICP) summary automatically.
            </p>
          </div>

          <div className="space-y-3">
            <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider">
              Client LinkedIn Profile URL *
            </label>
            <div className="flex gap-3">
              <div className="relative flex-1">
                <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-gray-400">
                  <User className="w-4 h-4" />
                </span>
                <input
                  type="url"
                  placeholder="https://www.linkedin.com/in/example-profile"
                  value={clientProfileUrl}
                  onChange={(e) => setClientProfileUrl(e.target.value)}
                  className="w-full text-xs font-medium border border-gray-300 rounded-xl pl-10 pr-3.5 py-3 focus:outline-none focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500"
                />
              </div>
              <button
                type="button"
                onClick={handleAnalyzeProfile}
                disabled={isAnalyzing || !clientProfileUrl.trim()}
                className="flex items-center gap-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white font-bold text-xs px-6 py-3 rounded-xl transition-all shadow-md shadow-purple-600/20 shrink-0"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Analyzing...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Analyze Profile & ICP</span>
                  </>
                )}
              </button>
            </div>

            {profileInputError && (
              <p className="text-xs text-red-600 font-semibold flex items-center gap-1.5 mt-1">
                <XCircle className="w-4 h-4" /> {profileInputError}
              </p>
            )}
          </div>

          {/* Analyzed ICP Results Card */}
          {analyzedIcp && (
            <div className="p-6 bg-purple-50/70 border border-purple-200 rounded-2xl space-y-4 animate-fade-in">
              <div className="flex items-center gap-2 text-purple-900 font-bold text-sm">
                <Sparkles className="w-4 h-4 text-purple-600" />
                Generated Target ICP Summary from Profile
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs bg-white p-4 rounded-xl border border-purple-100">
                <div>
                  <span className="font-bold text-gray-500 uppercase block text-[10px] mb-1">Target Job Titles</span>
                  <div className="flex flex-wrap gap-1">
                    {analyzedIcp.jobTitles.map((t) => (
                      <span key={t} className="bg-blue-50 text-blue-800 px-2 py-0.5 rounded font-semibold border border-blue-200">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="font-bold text-gray-500 uppercase block text-[10px] mb-1">Target Industry</span>
                  <div className="flex flex-wrap gap-1">
                    {analyzedIcp.industry.map((ind) => (
                      <span key={ind} className="bg-purple-50 text-purple-800 px-2 py-0.5 rounded font-semibold border border-purple-200">
                        {ind}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="font-bold text-gray-500 uppercase block text-[10px] mb-1">Location</span>
                  <p className="font-semibold text-gray-900">
                    {analyzedIcp.city ? `${analyzedIcp.city}, ${analyzedIcp.country}` : analyzedIcp.country}
                  </p>
                </div>

                <div>
                  <span className="font-bold text-gray-500 uppercase block text-[10px] mb-1">Seniority & Company Size</span>
                  <p className="font-semibold text-gray-900">
                    {analyzedIcp.seniority.join(', ')} | Size: {analyzedIcp.companySize.join(', ')}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <span className="text-[11px] text-purple-700 italic">
                  Ready to discover matching real B2B leads from Wikidata using this profile's ICP.
                </span>
                <button
                  type="button"
                  onClick={handleSearchWithAnalyzedIcp}
                  disabled={isSearching || !activeClient}
                  className="flex items-center gap-2 bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs px-5 py-3 rounded-xl transition-all shadow-md shadow-purple-700/20"
                >
                  {isSearching ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Searching ICP Leads...</span>
                    </>
                  ) : (
                    <>
                      <Search className="w-4 h-4" />
                      <span>Run Search with Generated ICP</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MANUAL FILTERS MODE VIEW */}
      {searchMode === 'manual' && (
        <div className="bg-white rounded-2xl border border-gray-200/90 shadow-xs p-6 space-y-6">
          
          {/* Section 1: Job Titles & Industry */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Job Titles */}
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Job Titles * (Multiple Allowed)
              </label>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  placeholder="Type job title & press Enter..."
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddJobTitle(titleInput);
                    }
                  }}
                  className="flex-1 text-xs border border-gray-300 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => handleAddJobTitle(titleInput)}
                  className="bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold px-3 py-2 rounded-xl"
                >
                  Add
                </button>
              </div>



              {/* Selected Tags */}
              <div className="flex flex-wrap gap-1.5 min-h-[36px]">
                {jobTitles.map((title) => (
                  <span
                    key={title}
                    className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-800 border border-blue-200 text-xs font-semibold px-2.5 py-1 rounded-lg"
                  >
                    {title}
                    <button
                      type="button"
                      onClick={() => handleRemoveJobTitle(title)}
                      className="text-blue-500 hover:text-blue-900 font-bold"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>

              {/* Presets */}
              <div className="mt-2 text-[11px] text-gray-500 flex flex-wrap items-center gap-1">
                <span className="font-medium text-gray-400">Presets:</span>
                {POPULAR_JOB_TITLE_PRESETS.slice(0, 5).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleAddJobTitle(preset)}
                    className="text-blue-600 hover:underline bg-gray-50 px-1.5 py-0.5 rounded border border-gray-200"
                  >
                    +{preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Industry */}
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Industry (Multiple Allowed)
              </label>
              <div className="flex gap-2 mb-2">
                <input
                  type="text"
                  placeholder="Type industry & press Enter..."
                  value={industryInput}
                  onChange={(e) => setIndustryInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddIndustry(industryInput);
                    }
                  }}
                  className="flex-1 text-xs border border-gray-300 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => handleAddIndustry(industryInput)}
                  className="bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold px-3 py-2 rounded-xl"
                >
                  Add
                </button>
              </div>

              {/* Selected Industries */}
              <div className="flex flex-wrap gap-1.5 min-h-[36px]">
                {industries.map((ind) => (
                  <span
                    key={ind}
                    className="inline-flex items-center gap-1.5 bg-purple-50 text-purple-800 border border-purple-200 text-xs font-semibold px-2.5 py-1 rounded-lg"
                  >
                    {ind}
                    <button
                      type="button"
                      onClick={() => handleRemoveIndustry(ind)}
                      className="text-purple-500 hover:text-purple-900 font-bold"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>

              {/* Presets */}
              <div className="mt-2 text-[11px] text-gray-500 flex flex-wrap items-center gap-1">
                <span className="font-medium text-gray-400">Presets:</span>
                {POPULAR_INDUSTRY_PRESETS.slice(0, 4).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleAddIndustry(preset)}
                    className="text-purple-600 hover:underline bg-gray-50 px-1.5 py-0.5 rounded border border-gray-200"
                  >
                    +{preset}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Section 2: Country & City */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-gray-100">
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Country *
              </label>
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full text-xs font-medium border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              >
                {POPULAR_COUNTRIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                City (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. New York, Chicago, London, Toronto"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
          </div>

          {/* Section 2b: Company Name & Instagram Audience Size Filter Card */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-4 border-t border-gray-100">
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1.5">
                Company Name (Optional)
              </label>
              <input
                type="text"
                placeholder="e.g. Acme Corp, TechStart"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="w-full text-xs border border-gray-300 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>

            <div className="md:col-span-2 bg-gradient-to-r from-pink-50/60 to-purple-50/60 border border-pink-200/80 p-4 rounded-2xl space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-extrabold bg-pink-600 text-white px-2 py-0.5 rounded-md uppercase tracking-wider">
                    Instagram Audience Size
                  </span>
                  <span className="text-[11px] text-gray-600">
                    Filter discovered business leads by verified Instagram follower range.
                  </span>
                </div>
                {(minFollowers !== '' || maxFollowers !== '') && (
                  <button
                    type="button"
                    onClick={() => { setMinFollowers(''); setMaxFollowers(''); }}
                    className="text-[11px] font-semibold text-pink-700 hover:text-pink-900 cursor-pointer"
                  >
                    Clear Range
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
                    Minimum Followers
                  </label>
                  <input
                    type="number"
                    min={0}
                    placeholder="e.g. 500"
                    value={minFollowers}
                    onChange={(e) => setMinFollowers(e.target.value)}
                    className="w-full text-xs border border-gray-300 rounded-xl px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">
                    Maximum Followers
                  </label>
                  <input
                    type="number"
                    min={0}
                    placeholder="e.g. 20000"
                    value={maxFollowers}
                    onChange={(e) => setMaxFollowers(e.target.value)}
                    className="w-full text-xs border border-gray-300 rounded-xl px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-pink-500/20 focus:border-pink-500"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Section 3: Seniority & Company Size */}
          <div className="space-y-4 pt-4 border-t border-gray-100">
            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                Seniority Level
              </label>
              <div className="flex flex-wrap gap-2">
                {SENIORITY_OPTIONS.map((level) => {
                  const isSelected = seniority.includes(level);
                  return (
                    <button
                      key={level}
                      type="button"
                      onClick={() => toggleSeniority(level)}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-all ${
                        isSelected
                          ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                          : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
                      }`}
                    >
                      {level}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                Company Size (Employees)
              </label>
              <div className="flex flex-wrap gap-2">
                {COMPANY_SIZE_OPTIONS.map((size) => {
                  const isSelected = companySize.includes(size);
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => toggleCompanySize(size)}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-all ${
                        isSelected
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                          : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300'
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Section 4: Max Leads Limit */}
          <div className="pt-4 border-t border-gray-100 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <label className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                  Maximum Leads to Discover (Max 500)
                </label>
                <p className="text-xs text-gray-500">Select batch size for search execution (Default: 50)</p>
              </div>
              <span className="text-sm font-bold text-blue-700 bg-blue-50 px-3 py-1 rounded-xl border border-blue-200">
                {maxLeads} Leads Selected
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {[5, 50, 100, 200, 300, 500].map((num) => {
                const isSelected = maxLeads === num;
                return (
                  <button
                    key={num}
                    type="button"
                    onClick={() => setMaxLeads(num)}
                    className={`px-4 py-2 rounded-xl text-xs font-bold border transition-all ${
                      isSelected
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm shadow-blue-600/20'
                        : 'bg-white text-gray-700 border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    {num} {num === 50 ? '(Default)' : ''}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Filter Summary Before Starting */}
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-2xl space-y-2 text-xs">
            <div className="font-bold text-slate-800 flex items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-blue-600" /> Filter Summary Overview
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2 text-slate-600">
              <div><span className="font-semibold text-slate-900">Client:</span> {activeClient?.name || 'None'}</div>
              <div><span className="font-semibold text-slate-900">Titles:</span> {jobTitles.join(', ') || 'Any'}</div>
              <div><span className="font-semibold text-slate-900">Location:</span> {city ? `${city}, ${country}` : country}</div>
              <div><span className="font-semibold text-slate-900">Seniority:</span> {seniority.join(', ') || 'Any'}</div>
            </div>
          </div>

          {searchError && (
            <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-xs text-red-700 font-medium flex items-start gap-2">
              <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Search Execution Error</p>
                <p className="mt-0.5">{searchError}</p>
              </div>
            </div>
          )}

          {/* Find Leads Action Button */}
          <div className="pt-2">
            <button
              onClick={() => handleRunSearch()}
              disabled={isSearching || !activeClient || isNotConfigured}
              className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-sm py-3.5 px-6 rounded-2xl transition-all shadow-md shadow-blue-600/20"
            >
              {isSearching ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Searching & Deduplicating...</span>
                </>
              ) : (
                <>
                  <Search className="w-5 h-5" />
                  <span>Find Leads</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Real Progress Modal Overlay */}
      {isSearching && progressState && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-md w-full p-6 text-center space-y-4">
            <div className="w-14 h-14 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center mx-auto shadow-inner">
              <Loader2 className="w-7 h-7 animate-spin" />
            </div>

            <div>
              <h3 className="text-lg font-bold text-gray-900">{progressState.message}</h3>
              <p className="text-xs text-gray-500 mt-1">Executing server-side validation & deduplication pipeline</p>
            </div>

            {/* Step Progress Tracker */}
            <div className="space-y-2 text-left pt-2">
              {[
                'Discovering businesses across search batches...',
                'Enriching websites & extracting mandatory email/phone...',
                'Verifying Instagram counts via Meta Graph API v26.0...',
                'Applying inclusive follower range & qualification gate...',
                'Saving qualified leads & verifying CRM persistence...'
              ].map((msg, idx) => {
                const stepNum = idx + 1;
                const isCompleted = progressState.step > stepNum;
                const isCurrent = progressState.step === stepNum;

                return (
                  <div key={msg} className="flex items-center gap-3 text-xs">
                    {isCompleted ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : isCurrent ? (
                      <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                    ) : (
                      <div className="w-4 h-4 rounded-full border border-gray-300 shrink-0" />
                    )}
                    <span className={isCompleted ? 'text-gray-900 font-semibold' : isCurrent ? 'text-blue-600 font-bold' : 'text-gray-400'}>
                      {msg}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Completion Summary Card */}
      {searchResultSummary && (() => {
        const leads = searchResultSummary.uniqueLeads || [];
        const qualifiedCount = leads.filter((l) => l.b2bClassification === 'Qualified Prospect').length;
        const contactAvailableCount = leads.filter((l) => l.b2bClassification === 'Contact Available').length;
        const relevantCount = leads.filter((l) => l.b2bClassification === 'Relevant').length;
        const discoveredCount = leads.filter((l) => l.b2bClassification === 'Discovered' || !l.b2bClassification).length;
        const deceasedCount = leads.filter((l) => l.isDeceased).length;
        const modernCount = leads.filter((l) => !l.isDeceased && l.entityPeriod !== 'historical').length;
        const avgScore = leads.length > 0
          ? Math.round(leads.reduce((acc, l) => acc + (l.relevanceScore || 0), 0) / leads.length)
          : 0;

        const summaryReport = searchResultSummary.searchReport;
        const followerRetrievalFailed = Boolean(
          summaryReport?.followerFilterActive &&
            (summaryReport.followerApiStatus === 'AUTH_FAILED' ||
              summaryReport.followerApiStatus === 'PERMISSION_FAILED' ||
              summaryReport.followerApiStatus === 'RATE_LIMITED' ||
              summaryReport.followerApiStatus === 'NOT_CONFIGURED' ||
              summaryReport.followerApiStatus === 'UNAVAILABLE' ||
              (summaryReport.instagramProfileFound > 0 && summaryReport.followerCountRetrieved === 0) ||
              ((summaryReport.followerApiAuthFailures ?? 0) > 0 && summaryReport.followerCountRetrieved === 0))
        );

        const dbFailuresCount = searchResultSummary.dbInsertFailures ?? 0;
        const persistenceFailed = searchResultSummary.persistenceStatus === 'failed';
        const persistencePartial = searchResultSummary.persistenceStatus === 'partial' || (dbFailuresCount > 0 && !persistenceFailed);
        const businessesDiscoveredCount = summaryReport?.candidatesDiscovered ?? searchResultSummary.candidatesFound ?? 0;
        const businessesEnrichedCount = summaryReport?.successfullyEnriched ?? 0;
        const igFollowersVerifiedCount = summaryReport?.followerCountRetrieved ?? 0;
        const qualifiedPipelineCount =
          searchResultSummary.qualifiedCandidatesCount ??
          summaryReport?.finalQualifyingLeads ??
          searchResultSummary.metrics?.finalLeadCount ??
          leads.length;
        const leadsSavedCount = searchResultSummary.readbackVerifiedCount ?? searchResultSummary.leadsSaved ?? 0;
        const insertedLeadsCount = searchResultSummary.insertedLeadsCount ?? leadsSavedCount;
        const linkedClientLeadsCount = searchResultSummary.linkedClientLeadsCount ?? leadsSavedCount;
        const duplicatesSkippedCount =
          (searchResultSummary.duplicatesSkipped ?? 0) + (searchResultSummary.duplicatesRemoved ?? 0);
        const unqualifiedRejectedCount =
          searchResultSummary.unqualifiedRejected ??
          searchResultSummary.exclusionBreakdown?.totalExcluded ??
          0;

        return (
          <div
            className={`rounded-2xl p-6 space-y-4 border ${
              persistenceFailed
                ? 'bg-rose-50 border-rose-300'
                : followerRetrievalFailed || persistencePartial
                ? 'bg-amber-50 border-amber-300'
                : 'bg-emerald-50 border-emerald-200'
            }`}
          >
            <div className="flex items-start gap-3">
              {persistenceFailed ? (
                <XCircle className="w-7 h-7 text-rose-600 shrink-0 mt-0.5" />
              ) : followerRetrievalFailed || persistencePartial ? (
                <AlertTriangle className="w-7 h-7 text-amber-600 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-7 h-7 text-emerald-600 shrink-0 mt-0.5" />
              )}
              <div className="flex-1">
                <h3
                  className={`text-lg font-bold ${
                    persistenceFailed
                      ? 'text-rose-950'
                      : followerRetrievalFailed || persistencePartial
                      ? 'text-amber-950'
                      : 'text-emerald-900'
                  }`}
                >
                  {persistenceFailed
                    ? `CRM Save Failed — ${dbFailuresCount} qualified lead(s) could not be saved`
                    : persistencePartial
                    ? `Partial CRM Save — ${leadsSavedCount} verified in DB, ${dbFailuresCount} failed`
                    : followerRetrievalFailed
                    ? `Follower Filtering Blocked — Follower Retrieval Failed (${leadsSavedCount} saved)`
                    : `Search completed — ${leadsSavedCount} qualified lead(s) verified & saved to CRM.`}
                </h3>
                {followerRetrievalFailed && (
                  <p className="text-xs font-semibold text-rose-800 mt-1">
                    {summaryReport?.followerApiFailureMessage ||
                      'Authorized Instagram follower retrieval failed or returned unavailable counts, so follower range filtering could not match discovered profiles.'}
                  </p>
                )}
                <p
                  className={`text-xs mt-0.5 ${
                    persistenceFailed
                      ? 'text-rose-900 font-semibold'
                      : followerRetrievalFailed || persistencePartial
                      ? 'text-amber-900'
                      : searchResultSummary.persistenceStatus === 'confirmed'
                      ? 'text-emerald-700'
                      : 'text-amber-800'
                  }`}
                >
                  {searchResultSummary.persistenceMessage}
                  {searchResultSummary.persistenceStatus === 'confirmed' && leadsSavedCount > 0 && (
                    <> Client: <span className="font-bold">{activeClient?.name}</span>.</>
                  )}
                </p>
                {searchResultSummary.persistenceFailures && searchResultSummary.persistenceFailures.length > 0 && (
                  <div className="mt-2 p-2.5 rounded-lg bg-rose-100/80 border border-rose-300 text-[11px] text-rose-950 space-y-1">
                    <p className="font-bold">Database Insert / RLS Errors:</p>
                    {searchResultSummary.persistenceFailures.slice(0, 5).map((f, idx) => (
                      <p key={`${f.leadName}-${idx}`}>
                        • <span className="font-semibold">{f.leadName}</span>: {f.error}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Pipeline & CRM Persistence Counters */}
            <div
              className={`grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center bg-white/85 p-3 rounded-xl border ${
                persistenceFailed
                  ? 'border-rose-200'
                  : followerRetrievalFailed || persistencePartial
                  ? 'border-amber-200'
                  : 'border-emerald-100'
              }`}
            >
              <div className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                <p className="text-[10px] text-gray-600 font-semibold uppercase">Businesses Discovered</p>
                <p className="text-base font-bold text-gray-900">{businessesDiscoveredCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-blue-50/70 border border-blue-200">
                <p className="text-[10px] text-blue-700 font-semibold uppercase">Businesses Enriched</p>
                <p className="text-base font-bold text-blue-700">{businessesEnrichedCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-purple-50/70 border border-purple-200">
                <p className="text-[10px] text-purple-700 font-semibold uppercase">Instagram Followers Verified</p>
                <p className="text-base font-bold text-purple-700">{igFollowersVerifiedCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-indigo-50/70 border border-indigo-200">
                <p className="text-[10px] text-indigo-700 font-semibold uppercase">Qualified Candidates</p>
                <p className="text-base font-bold text-indigo-700">{qualifiedPipelineCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-sky-50/70 border border-sky-200">
                <p className="text-[10px] text-sky-700 font-semibold uppercase">Inserted in Leads DB</p>
                <p className="text-base font-bold text-sky-700">{insertedLeadsCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-teal-50/70 border border-teal-200">
                <p className="text-[10px] text-teal-700 font-semibold uppercase">Linked Client Leads</p>
                <p className="text-base font-bold text-teal-700">{linkedClientLeadsCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200">
                <p className="text-[10px] text-emerald-700 font-semibold uppercase">Verified DB Readback</p>
                <p className="text-base font-bold text-emerald-700">{leadsSavedCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-amber-50/70 border border-amber-200">
                <p className="text-[10px] text-amber-700 font-semibold uppercase">Duplicates Skipped</p>
                <p className="text-base font-bold text-amber-700">{duplicatesSkippedCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-orange-50/70 border border-orange-200">
                <p className="text-[10px] text-orange-700 font-semibold uppercase">Unqualified Rejected</p>
                <p className="text-base font-bold text-orange-700">{unqualifiedRejectedCount}</p>
              </div>
              <div className={`p-2 rounded-lg border ${dbFailuresCount > 0 ? 'bg-rose-100 border-rose-300' : 'bg-gray-50 border-gray-200'}`}>
                <p className={`text-[10px] font-semibold uppercase ${dbFailuresCount > 0 ? 'text-rose-800' : 'text-gray-600'}`}>
                  DB Failures
                </p>
                <p className={`text-base font-bold ${dbFailuresCount > 0 ? 'text-rose-700' : 'text-gray-700'}`}>
                  {dbFailuresCount}
                </p>
              </div>
            </div>

            {/* 1. Enrichment and Filtering Report */}
            {searchResultSummary.searchReport && (() => {
              const report = searchResultSummary.searchReport;
              return (
                <div
                  className={`bg-white/95 rounded-xl p-4 border space-y-3 ${
                    followerRetrievalFailed ? 'border-amber-200' : 'border-emerald-200/80'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-gray-100 pb-2">
                    <div className="flex items-center gap-2">
                      <BarChart3
                        className={`w-4 h-4 ${
                          followerRetrievalFailed ? 'text-amber-600' : 'text-emerald-600'
                        }`}
                      />
                      <span className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                        Enrichment & Filtering Report
                      </span>
                    </div>
                    <span
                      className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                        followerRetrievalFailed
                          ? 'text-rose-800 bg-rose-50 border-rose-200'
                          : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                      }`}
                    >
                      {followerRetrievalFailed
                        ? `Follower Retrieval Failed (${report.followerApiStatus || 'UNAVAILABLE'})`
                        : 'Discovery Pipeline Status'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 text-center text-xs">
                    <div className="p-2.5 rounded-lg bg-gray-50 border border-gray-200">
                      <p className="text-[10px] uppercase font-bold text-gray-600">Candidates Discovered</p>
                      <p className="text-sm font-extrabold text-gray-900 mt-0.5">{report.candidatesDiscovered}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-blue-50/70 border border-blue-200">
                      <p className="text-[10px] uppercase font-bold text-blue-800">Successfully Enriched</p>
                      <p className="text-sm font-extrabold text-blue-700 mt-0.5">{report.successfullyEnriched}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-emerald-50/80 border border-emerald-200">
                      <p className="text-[10px] uppercase font-bold text-emerald-800">Final Qualifying Leads</p>
                      <p className="text-sm font-extrabold text-emerald-700 mt-0.5">{report.finalQualifyingLeads}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-purple-50/70 border border-purple-200">
                      <p className="text-[10px] uppercase font-bold text-purple-800">Instagram Profile Found</p>
                      <p className="text-sm font-extrabold text-purple-700 mt-0.5">{report.instagramProfileFound}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-pink-50/70 border border-pink-200">
                      <p className="text-[10px] uppercase font-bold text-pink-800">Follower Count Retrieved</p>
                      <p className="text-sm font-extrabold text-pink-700 mt-0.5">{report.followerCountRetrieved}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200">
                      <p className="text-[10px] uppercase font-bold text-amber-800">Excluded by Follower Range</p>
                      <p className="text-sm font-extrabold text-amber-700 mt-0.5">{report.excludedByFollowerRange}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-rose-50/70 border border-rose-200">
                      <p className="text-[10px] uppercase font-bold text-rose-800">Missing Email</p>
                      <p className="text-sm font-extrabold text-rose-700 mt-0.5">{report.missingEmail}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-rose-50/70 border border-rose-200">
                      <p className="text-[10px] uppercase font-bold text-rose-800">Missing Phone</p>
                      <p className="text-sm font-extrabold text-rose-700 mt-0.5">{report.missingPhone}</p>
                    </div>
                    <div className="p-2.5 rounded-lg bg-rose-50/70 border border-rose-200 col-span-2 sm:col-span-1">
                      <p className="text-[10px] uppercase font-bold text-rose-800">Missing Website</p>
                      <p className="text-sm font-extrabold text-rose-700 mt-0.5">{report.missingWebsite}</p>
                    </div>
                  </div>

                  {(report.followerFilterActive || report.instagramProfileFound > 0) && (() => {
                    const breakdown = searchResultSummary.exclusionBreakdown;
                    const withinRange = report.instagramFollowersWithinRange ?? report.followerCountRetrieved;
                    const belowMin = report.instagramFollowersBelowMin ?? breakdown?.instagramFollowersBelowMin ?? 0;
                    const aboveMax = report.instagramFollowersAboveMax ?? breakdown?.instagramFollowersAboveMax ?? 0;
                    const unavailableCount = report.followerFilterActive
                      ? (report.instagramFollowersExcludedUnavailable ?? breakdown?.instagramFollowersUnavailable ?? report.instagramFollowersUnavailable ?? 0)
                      : (report.instagramFollowersUnavailable ?? 0);
                    const totalUnavailableProfiles = report.instagramFollowersUnavailable ?? unavailableCount;
                    const apiAttempted = report.followerApiRequestsAttempted ?? 0;
                    const authFailures = report.followerApiAuthFailures ?? 0;
                    const permissionFailures = report.followerApiPermissionFailures ?? 0;
                    const unavailableProfiles = report.followerApiUnavailableProfiles ?? 0;
                    const rateLimits = report.followerApiRateLimits ?? 0;
                    const rangeLabel = report.followerFilterActive
                      ? `${report.followerRangeMin !== undefined ? report.followerRangeMin.toLocaleString() : '0'} – ${report.followerRangeMax !== undefined ? report.followerRangeMax.toLocaleString() : '∞'}`
                      : 'Filter Disabled';

                    return (
                      <div className="pt-3 border-t border-gray-100 space-y-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                          <span className="text-[11px] font-bold text-purple-900 uppercase tracking-wider">
                            Instagram Follower Range Breakdown
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-semibold text-purple-800 bg-purple-50 px-2.5 py-0.5 rounded-full border border-purple-200">
                              Requested Range: {rangeLabel}
                            </span>
                            {report.followerApiStatus && (
                              <span
                                className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                                  report.followerApiStatus === 'OK'
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : report.followerApiStatus === 'PARTIAL'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-rose-50 text-rose-800 border-rose-200'
                                }`}
                              >
                                API Status: {report.followerApiStatus}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-center text-xs">
                          <div className="p-2 rounded-lg bg-purple-50/60 border border-purple-200">
                            <p className="text-[10px] uppercase font-bold text-purple-800">Profiles Discovered</p>
                            <p className="text-sm font-extrabold text-purple-700 mt-0.5">{report.instagramProfileFound}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-indigo-50/60 border border-indigo-200">
                            <p className="text-[10px] uppercase font-bold text-indigo-800">API Requests Attempted</p>
                            <p className="text-sm font-extrabold text-indigo-700 mt-0.5">{apiAttempted}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-pink-50/60 border border-pink-200">
                            <p className="text-[10px] uppercase font-bold text-pink-800">API Success / Counts</p>
                            <p className="text-sm font-extrabold text-pink-700 mt-0.5">{report.followerCountRetrieved}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-rose-50/60 border border-rose-200">
                            <p className="text-[10px] uppercase font-bold text-rose-800">Auth Failures</p>
                            <p className="text-sm font-extrabold text-rose-700 mt-0.5">{authFailures}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-orange-50/60 border border-orange-200">
                            <p className="text-[10px] uppercase font-bold text-orange-800">Permission Errors</p>
                            <p className="text-sm font-extrabold text-orange-700 mt-0.5">{permissionFailures}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-slate-100 border border-slate-300">
                            <p className="text-[10px] uppercase font-bold text-slate-700">Unavailable Profiles</p>
                            <p className="text-sm font-extrabold text-slate-800 mt-0.5">{unavailableProfiles}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-yellow-50/70 border border-yellow-200">
                            <p className="text-[10px] uppercase font-bold text-yellow-800">Rate Limits</p>
                            <p className="text-sm font-extrabold text-yellow-700 mt-0.5">{rateLimits}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-emerald-50/60 border border-emerald-200">
                            <p className="text-[10px] uppercase font-bold text-emerald-800">Within Range</p>
                            <p className="text-sm font-extrabold text-emerald-700 mt-0.5">{withinRange}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-amber-50/60 border border-amber-200">
                            <p className="text-[10px] uppercase font-bold text-amber-800">Below Range</p>
                            <p className="text-sm font-extrabold text-amber-700 mt-0.5">{belowMin}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-amber-50/60 border border-amber-200">
                            <p className="text-[10px] uppercase font-bold text-amber-800">Above Range</p>
                            <p className="text-sm font-extrabold text-amber-700 mt-0.5">{aboveMax}</p>
                          </div>
                          <div className="p-2 rounded-lg bg-slate-100 border border-slate-300">
                            <p className="text-[10px] uppercase font-bold text-slate-700">Excluded Unavailable</p>
                            <p className="text-sm font-extrabold text-slate-800 mt-0.5">{unavailableCount}</p>
                          </div>
                        </div>
                        {report.followerApiFailureMessage && (
                          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-900">
                            <span className="font-bold">Follower Retrieval Diagnostic: </span>
                            {report.followerApiFailureMessage}
                          </div>
                        )}
                        {report.followerFilterActive && totalUnavailableProfiles > unavailableCount && (
                          <p className="text-[11px] text-slate-600">
                            Note: {totalUnavailableProfiles} discovered Instagram profile{totalUnavailableProfiles === 1 ? '' : 's'} had unavailable follower counts ({unavailableCount} reached follower validation; {totalUnavailableProfiles - unavailableCount} were already excluded for missing mandatory email, phone, or website).
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              );
            })()}

            {/* 2. Instagram Follower Verification */}
            {(() => {
              const perLead = searchResultSummary.perLeadDiagnostics || [];
              const discoveredIgProfiles = perLead.filter((row) => {
                const hasHandle = Boolean(row.instagramUsername && row.instagramUsername.trim());
                const hasUrl = Boolean(row.instagramProfileUrl && row.instagramProfileUrl.trim());
                const statusFound = row.instagramDiscoveryStatus === 'PROFILE_FOUND';
                const hasCount = row.followerCount !== undefined && row.followerCount !== null;
                return hasHandle || hasUrl || statusFound || hasCount;
              });

              if (
                discoveredIgProfiles.length === 0 &&
                !searchResultSummary.searchReport?.followerFilterActive &&
                !(searchResultSummary.searchReport?.instagramProfileFound && searchResultSummary.searchReport.instagramProfileFound > 0)
              ) {
                return null;
              }

              const rangeMin = searchResultSummary.searchReport?.followerRangeMin;
              const rangeMax = searchResultSummary.searchReport?.followerRangeMax;
              const isFilterActive = Boolean(searchResultSummary.searchReport?.followerFilterActive);
              const rangeLabel = isFilterActive
                ? `${rangeMin !== undefined ? rangeMin.toLocaleString() : '0'} – ${rangeMax !== undefined ? rangeMax.toLocaleString() : '∞'}`
                : 'Filter Disabled (Unrestricted)';

              const processedProfiles = discoveredIgProfiles.map((row) => {
                const username = row.instagramUsername || extractInstagramUsername(undefined, row.instagramProfileUrl);
                const profileUrl = row.instagramProfileUrl || (username ? `https://www.instagram.com/${username}/` : undefined);
                const decision =
                  row.followerFilteringDecision ||
                  computeFollowerFilteringDecision(row.followerCount, isFilterActive, rangeMin, rangeMax);
                return {
                  ...row,
                  username,
                  profileUrl,
                  decision
                };
              });

              const withinCount = processedProfiles.filter((p) => p.decision === 'Within Range').length;
              const aboveCount = processedProfiles.filter((p) => p.decision === 'Above Range').length;
              const belowCount = processedProfiles.filter((p) => p.decision === 'Below Range').length;
              const unavailCount = processedProfiles.filter((p) => p.decision === 'Unavailable').length;

              const filteredProfiles = processedProfiles.filter((p) => {
                if (igDecisionFilter === 'ALL') return true;
                return p.decision === igDecisionFilter;
              });

              const sortedProfiles = [...filteredProfiles].sort((a, b) => {
                const aCount = a.followerCount;
                const bCount = b.followerCount;
                if (aCount !== undefined && bCount !== undefined) {
                  return igFollowerSortOrder === 'asc' ? aCount - bCount : bCount - aCount;
                }
                if (aCount !== undefined) return -1;
                if (bCount !== undefined) return 1;
                return (a.businessName || '').localeCompare(b.businessName || '');
              });

              return (
                <div className="bg-white/95 rounded-xl border border-purple-200/90 overflow-hidden shadow-xs">
                  {/* Expandable Header */}
                  <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-gradient-to-r from-purple-50/70 via-pink-50/30 to-purple-50/70 border-b border-purple-100">
                    <button
                      type="button"
                      onClick={() => setShowInstagramVerification((prev) => !prev)}
                      className="flex items-center gap-2.5 text-left group cursor-pointer focus:outline-hidden"
                      aria-expanded={showInstagramVerification}
                    >
                      <div className="w-7 h-7 rounded-lg bg-pink-100 text-pink-700 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                        <Instagram className="w-4 h-4 text-pink-600" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                            Instagram Follower Verification
                          </span>
                          <span className="text-[11px] font-bold text-purple-800 bg-purple-100/80 px-2.5 py-0.5 rounded-full border border-purple-200">
                            {discoveredIgProfiles.length} Discovered Profile{discoveredIgProfiles.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        <p className="text-[11px] text-gray-600 mt-0.5">
                          Verified Meta Graph API follower counts, requested range ({rangeLabel}), and filtering decisions per candidate.
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-2 self-end sm:self-center">
                      <button
                        type="button"
                        onClick={() => setIgFollowerSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-purple-200 bg-white hover:bg-purple-50 text-purple-800 transition-colors cursor-pointer shadow-2xs"
                        title="Toggle follower count sorting order"
                      >
                        {igFollowerSortOrder === 'desc' ? (
                          <>
                            <ArrowDown className="w-3.5 h-3.5 text-purple-600" />
                            <span>Followers: High → Low</span>
                          </>
                        ) : (
                          <>
                            <ArrowUp className="w-3.5 h-3.5 text-purple-600" />
                            <span>Followers: Low → High</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowInstagramVerification((prev) => !prev)}
                        className="p-1.5 rounded-lg text-gray-500 hover:text-gray-700 hover:bg-purple-100/50 transition-colors cursor-pointer"
                        aria-label="Toggle Instagram Follower Verification section"
                      >
                        {showInstagramVerification ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {showInstagramVerification && (
                    <div className="p-4 space-y-3.5">
                      {/* Filter Pills & Summary Breakdown */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="text-[11px] font-bold text-gray-600 mr-1">Decision Filter:</span>
                          <button
                            type="button"
                            onClick={() => setIgDecisionFilter('ALL')}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                              igDecisionFilter === 'ALL'
                                ? 'bg-purple-700 text-white border-purple-700 shadow-2xs'
                                : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                            }`}
                          >
                            All ({processedProfiles.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setIgDecisionFilter('Within Range')}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                              igDecisionFilter === 'Within Range'
                                ? 'bg-emerald-700 text-white border-emerald-700 shadow-2xs'
                                : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                            }`}
                          >
                            Within Range ({withinCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => setIgDecisionFilter('Above Range')}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                              igDecisionFilter === 'Above Range'
                                ? 'bg-purple-700 text-white border-purple-700 shadow-2xs'
                                : 'bg-purple-50 text-purple-800 border-purple-200 hover:bg-purple-100'
                            }`}
                          >
                            Above Range ({aboveCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => setIgDecisionFilter('Below Range')}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                              igDecisionFilter === 'Below Range'
                                ? 'bg-amber-700 text-white border-amber-700 shadow-2xs'
                                : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                            }`}
                          >
                            Below Range ({belowCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => setIgDecisionFilter('Unavailable')}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                              igDecisionFilter === 'Unavailable'
                                ? 'bg-slate-700 text-white border-slate-700 shadow-2xs'
                                : 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200'
                            }`}
                          >
                            Unavailable ({unavailCount})
                          </button>
                        </div>

                        <div className="text-[11px] font-semibold text-gray-500">
                          Requested Range: <span className="font-bold text-purple-900">{rangeLabel}</span>
                        </div>
                      </div>

                      {/* Discovered Profiles Table */}
                      {sortedProfiles.length === 0 ? (
                        <div className="p-6 text-center text-xs text-gray-500 bg-gray-50/50 rounded-xl border border-gray-200">
                          No Instagram profiles match the selected decision filter.
                        </div>
                      ) : (
                        <div className="overflow-x-auto border border-purple-200/80 rounded-xl">
                          <table className="min-w-full text-[11px] text-left">
                            <thead className="bg-purple-50/80 text-purple-950 font-bold uppercase text-[10px] tracking-wider border-b border-purple-200">
                              <tr>
                                <th className="px-3 py-2.5">Business Name</th>
                                <th className="px-3 py-2.5">Instagram Username</th>
                                <th
                                  className="px-3 py-2.5 cursor-pointer hover:bg-purple-100/70 transition-colors select-none"
                                  onClick={() => setIgFollowerSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                                  title="Click to toggle sorting by follower count"
                                >
                                  <div className="flex items-center gap-1.5">
                                    <span>Actual Follower Count (Meta Graph API)</span>
                                    {igFollowerSortOrder === 'desc' ? (
                                      <ArrowDown className="w-3 h-3 text-purple-700" />
                                    ) : (
                                      <ArrowUp className="w-3 h-3 text-purple-700" />
                                    )}
                                  </div>
                                </th>
                                <th className="px-3 py-2.5">Requested Range</th>
                                <th className="px-3 py-2.5">Filtering Decision</th>
                                <th className="px-3 py-2.5">Exact Exclusion Reason</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-purple-100/70 bg-white">
                              {sortedProfiles.map((row, idx) => {
                                const count = row.followerCount;
                                const isCountNumeric = typeof count === 'number' && Number.isFinite(count);
                                const profileUrl = row.profileUrl;
                                const username = row.username;

                                return (
                                  <tr
                                    key={`ig-row-${row.businessName}-${idx}`}
                                    className="hover:bg-purple-50/30 transition-colors"
                                  >
                                    {/* Business Name */}
                                    <td className="px-3 py-2.5 font-semibold text-gray-900">
                                      <div>{row.businessName}</div>
                                      {row.website && (
                                        <div className="text-[10px] text-gray-400 font-mono truncate max-w-[180px]">
                                          {row.website}
                                        </div>
                                      )}
                                    </td>

                                    {/* Instagram Username (Clickable Link) */}
                                    <td className="px-3 py-2.5">
                                      {username ? (
                                        <div className="space-y-0.5">
                                          <a
                                            href={profileUrl || `https://www.instagram.com/${username}/`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="inline-flex items-center gap-1 font-semibold text-purple-700 hover:text-purple-900 hover:underline transition-colors group"
                                            title={`Open @${username} on Instagram (opens in new tab)`}
                                          >
                                            <Instagram className="w-3.5 h-3.5 text-pink-600 shrink-0 group-hover:scale-110 transition-transform" />
                                            <span>@{username}</span>
                                            <ExternalLink className="w-3 h-3 text-purple-400 shrink-0 group-hover:text-purple-700" />
                                          </a>
                                          {profileUrl && (
                                            <div className="text-[10px] text-gray-400 font-mono truncate max-w-[170px]" title={profileUrl}>
                                              {profileUrl}
                                            </div>
                                          )}
                                        </div>
                                      ) : profileUrl ? (
                                        <a
                                          href={profileUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="inline-flex items-center gap-1 text-[11px] text-purple-700 hover:text-purple-900 hover:underline truncate max-w-[180px]"
                                        >
                                          <Instagram className="w-3.5 h-3.5 text-pink-600 shrink-0" />
                                          <span>{profileUrl}</span>
                                          <ExternalLink className="w-3 h-3 text-purple-400 shrink-0" />
                                        </a>
                                      ) : (
                                        <span className="text-gray-400 italic">No handle detected</span>
                                      )}
                                    </td>

                                    {/* Actual Follower Count Retrieved from Meta Graph API */}
                                    <td className="px-3 py-2.5">
                                      {isCountNumeric ? (
                                        <div className="flex items-center gap-2">
                                          <span className="font-mono font-bold text-gray-900 text-xs">
                                            {count.toLocaleString()}
                                          </span>
                                          <span className="text-[9px] font-bold text-pink-800 bg-pink-50 px-1.5 py-0.5 rounded border border-pink-200">
                                            Meta Graph API
                                          </span>
                                        </div>
                                      ) : (
                                        <div className="space-y-0.5">
                                          <span className="inline-block text-[10px] font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded border border-slate-300">
                                            FOLLOWER_COUNT_UNAVAILABLE
                                          </span>
                                          {row.followerFailureReason && (
                                            <div
                                              className="text-[10px] text-amber-700 truncate max-w-[180px]"
                                              title={row.followerFailureReason}
                                            >
                                              {row.followerFailureReason}
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </td>

                                    {/* Requested Follower Range */}
                                    <td className="px-3 py-2.5 font-mono text-gray-600">
                                      {rangeLabel}
                                    </td>

                                    {/* Filtering Decision */}
                                    <td className="px-3 py-2.5">
                                      <span
                                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                                          row.decision === 'Within Range'
                                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                            : row.decision === 'Above Range'
                                            ? 'bg-purple-50 text-purple-800 border-purple-300'
                                            : row.decision === 'Below Range'
                                            ? 'bg-amber-50 text-amber-800 border-amber-300'
                                            : row.decision === 'Unavailable'
                                            ? 'bg-slate-100 text-slate-700 border-slate-300'
                                            : 'bg-blue-50 text-blue-700 border-blue-200'
                                        }`}
                                      >
                                        {row.decision === 'Within Range' && <Check className="w-3 h-3 text-emerald-600" />}
                                        {row.decision}
                                      </span>
                                    </td>

                                    {/* Exact Exclusion Reason */}
                                    <td className="px-3 py-2.5">
                                      {row.finalQualificationStatus === 'QUALIFIED' ? (
                                        <span className="inline-block text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                                          QUALIFIED
                                        </span>
                                      ) : (
                                        <span
                                          className={`inline-block text-[10px] font-semibold px-2 py-0.5 rounded border ${
                                            row.exactRejectionReason === 'instagramFollowersAboveMax'
                                              ? 'text-purple-900 bg-purple-50/80 border-purple-200'
                                              : row.exactRejectionReason === 'instagramFollowersBelowMin'
                                              ? 'text-amber-900 bg-amber-50/80 border-amber-200'
                                              : row.exactRejectionReason === 'instagramFollowersUnavailable'
                                              ? 'text-slate-800 bg-slate-100 border-slate-300'
                                              : 'text-rose-800 bg-rose-50 border-rose-200'
                                          }`}
                                          title={row.exactRejectionReason || 'EXCLUDED'}
                                        >
                                          {formatExclusionReason(row.exactRejectionReason)}
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between text-[11px] text-gray-500 pt-1 border-t border-purple-100">
                        <span>
                          Follower counts are verified Meta Graph API responses. Counts are never estimated or coerced to zero.
                        </span>
                        <span className="font-semibold text-purple-900">
                          {processedProfiles.length} total profile{processedProfiles.length === 1 ? '' : 's'} audited
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 3. Detailed Exclusion Diagnostics & Mathematical Reconciliation */}
            {searchResultSummary.exclusionBreakdown && (() => {
              const breakdown = searchResultSummary.exclusionBreakdown;
              const totalDiscovered = searchResultSummary.candidatesFound;
              const qualifying = searchResultSummary.finalCount;
              const isReconciled = qualifying + breakdown.totalExcluded === totalDiscovered;

              const items = [
                { label: 'Missing Business Email', count: breakdown.missingEmail },
                { label: 'Invalid Email', count: breakdown.invalidEmail },
                { label: 'Missing Phone Number', count: breakdown.missingPhone },
                { label: 'Invalid Phone', count: breakdown.invalidPhone },
                { label: 'Missing Official Website', count: breakdown.missingWebsite },
                { label: 'Invalid or Inaccessible Website', count: breakdown.invalidWebsite },
                { label: 'Instagram Profile Not Found', count: breakdown.instagramNotFound },
                { label: 'Instagram Follower Count Unavailable', count: breakdown.instagramFollowersUnavailable },
                { label: 'Instagram Follower Count Below Minimum', count: breakdown.instagramFollowersBelowMin },
                { label: 'Instagram Follower Count Above Maximum', count: breakdown.instagramFollowersAboveMax },
                { label: 'Duplicate', count: breakdown.duplicate },
                { label: 'Other Errors', count: breakdown.otherErrors }
              ];

              return (
                <div className="bg-white/95 rounded-xl p-4 border border-amber-200/80 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-gray-100 pb-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600" />
                      <span className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                        Detailed Exclusion Diagnostics
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border flex items-center gap-1 ${
                          isReconciled
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : 'bg-rose-50 text-rose-800 border-rose-200'
                        }`}
                      >
                        <Check className="w-3 h-3 text-emerald-600" />
                        Reconciled: {qualifying} Qualified + {breakdown.totalExcluded} Excluded = {totalDiscovered} Processed
                      </span>
                    </div>
                  </div>

                  <p className="text-[11px] text-gray-600">
                    Exact breakdown of candidates excluded at each validation step. Every candidate processed is accounted for.
                  </p>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 text-xs">
                    {items.map((item) => (
                      <div
                        key={item.label}
                        className={`p-2.5 rounded-lg border transition-all ${
                          item.count > 0
                            ? 'bg-amber-50/60 border-amber-200'
                            : 'bg-gray-50/40 border-gray-100 text-gray-400'
                        }`}
                      >
                        <p className={`text-[10px] font-semibold uppercase leading-tight ${item.count > 0 ? 'text-gray-800' : 'text-gray-400'}`}>
                          {item.label}
                        </p>
                        <p className={`text-sm font-extrabold mt-1 ${item.count > 0 ? 'text-amber-700' : 'text-gray-400'}`}>
                          {item.count}
                        </p>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs">
                    <span className="font-bold text-gray-700">Total Excluded Candidates:</span>
                    <span className="font-extrabold text-amber-800 bg-amber-50 px-3 py-1 rounded-lg border border-amber-200">
                      {breakdown.totalExcluded} Candidates Excluded
                    </span>
                  </div>

                  {breakdown.instagramFollowersUnavailable > 0 && (
                    <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <p className="font-bold">
                          {breakdown.instagramFollowersUnavailable} candidate{breakdown.instagramFollowersUnavailable === 1 ? ' was' : 's were'} excluded as FOLLOWER_COUNT_UNAVAILABLE
                        </p>
                        <p className="text-[11px] text-amber-800 mt-0.5">
                          These leads have a valid Email, Phone, and Official Website (and a discovered Instagram profile), but Instagram blocked unauthenticated public follower lookup (login wall / SPA shell) and no authorized Meta Graph API follower count was returned. Unavailable counts are never treated as zero or matched to the requested range. Leave Minimum and Maximum Followers blank to allow these leads to qualify.
                        </p>
                      </div>
                      {((searchMode === 'business' && (bizMinFollowers !== '' || bizMaxFollowers !== '')) ||
                        (searchMode === 'manual' && (minFollowers !== '' || maxFollowers !== ''))) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (searchMode === 'business') {
                              setBizMinFollowers('');
                              setBizMaxFollowers('');
                            } else {
                              setMinFollowers('');
                              setMaxFollowers('');
                            }
                          }}
                          className="shrink-0 bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-bold px-3 py-1.5 rounded-lg transition-colors cursor-pointer"
                        >
                          Clear Follower Filter
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 3. Admin / Developer Enrichment Diagnostics (Pipeline Stage Trace + Per-Lead Inspection) */}
            {((searchResultSummary.perLeadDiagnostics && searchResultSummary.perLeadDiagnostics.length > 0) ||
              (searchResultSummary.pipelineTrace && searchResultSummary.pipelineTrace.length > 0)) && (
              <div className="bg-white/95 rounded-xl border border-slate-200 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowDeveloperDiagnostics((prev) => !prev)}
                  className="w-full px-4 py-3 flex items-center justify-between text-left bg-slate-50 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <div>
                    <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                      Admin / Developer Enrichment Diagnostics
                    </span>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Inspect stage-by-stage trace and per-candidate website fetch, email extraction, Instagram discovery, and rejection reasons.
                    </p>
                  </div>
                  {showDeveloperDiagnostics ? (
                    <ChevronUp className="w-4 h-4 text-slate-600 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-600 shrink-0" />
                  )}
                </button>

                {showDeveloperDiagnostics && (
                  <div className="p-4 space-y-4 border-t border-slate-200">
                    {searchResultSummary.pipelineTrace && searchResultSummary.pipelineTrace.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                          Execution Pipeline Stage Trace
                        </h4>
                        <div className="overflow-x-auto border border-slate-200 rounded-lg">
                          <table className="min-w-full text-[11px] text-left">
                            <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[10px]">
                              <tr>
                                <th className="px-3 py-2">Stage</th>
                                <th className="px-3 py-2">Provider</th>
                                <th className="px-3 py-2">Status</th>
                                <th className="px-3 py-2">Records</th>
                                <th className="px-3 py-2">Duration</th>
                                <th className="px-3 py-2">Notes / Errors</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {searchResultSummary.pipelineTrace.map((st) => (
                                <tr key={st.stage} className="hover:bg-slate-50">
                                  <td className="px-3 py-2 font-mono font-semibold text-slate-900">{st.stage}</td>
                                  <td className="px-3 py-2 text-slate-600">{st.providerInvoked}</td>
                                  <td className="px-3 py-2 font-semibold text-slate-800">{st.responseStatus}</td>
                                  <td className="px-3 py-2 font-mono">
                                    {st.successfulRecords}/{st.recordsProcessed}
                                  </td>
                                  <td className="px-3 py-2 font-mono">{st.durationMs}ms</td>
                                  <td className="px-3 py-2 text-slate-600 max-w-xs truncate" title={st.errorMessages.join(' | ')}>
                                    {st.errorMessages.length > 0 ? st.errorMessages.join(' | ') : 'None'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {searchResultSummary.perLeadDiagnostics && searchResultSummary.perLeadDiagnostics.length > 0 && (
                      <div className="space-y-2">
                        <h4 className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                          Per-Lead Enrichment Diagnostics ({searchResultSummary.perLeadDiagnostics.length} Candidates)
                        </h4>
                        <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-96">
                          <table className="min-w-full text-[11px] text-left">
                            <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[10px] sticky top-0">
                              <tr>
                                <th className="px-2.5 py-2">Business</th>
                                <th className="px-2.5 py-2">Website Fetch</th>
                                <th className="px-2.5 py-2">Email Status</th>
                                <th className="px-2.5 py-2">Extracted Email</th>
                                <th className="px-2.5 py-2">Instagram</th>
                                <th className="px-2.5 py-2">Followers</th>
                                <th className="px-2.5 py-2">Outcome</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {searchResultSummary.perLeadDiagnostics.map((row, idx) => (
                                <tr key={`${row.businessName}-${idx}`} className="hover:bg-slate-50">
                                  <td className="px-2.5 py-2 font-semibold text-slate-900">
                                    <div>{row.businessName}</div>
                                    {row.website && (
                                      <div className="text-[10px] font-mono text-slate-500 truncate max-w-[180px]">
                                        {row.website}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-2.5 py-2 font-mono text-[10px] text-slate-700">
                                    {row.websiteFetchStatus}
                                    {row.durationMs !== undefined ? ` (${row.durationMs}ms)` : ''}
                                  </td>
                                  <td className="px-2.5 py-2 font-mono text-[10px] text-slate-700">
                                    {row.emailExtractionStatus}
                                  </td>
                                  <td className="px-2.5 py-2">
                                    {row.extractedEmail ? (
                                      <div>
                                        <div className="font-mono text-emerald-700">{row.extractedEmail}</div>
                                        {row.emailSourceUrl && (
                                          <div className="text-[10px] text-slate-400 truncate max-w-[160px]" title={row.emailSourceUrl}>
                                            {row.emailSourceUrl}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="text-slate-400">—</span>
                                    )}
                                  </td>
                                  <td className="px-2.5 py-2">
                                    <div className="font-mono text-[10px]">{row.instagramDiscoveryStatus}</div>
                                    {row.instagramProfileUrl && (
                                      <div className="text-[10px] text-purple-700 truncate max-w-[140px]">
                                        {row.instagramProfileUrl}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-2.5 py-2">
                                    <div className="font-mono text-[10px]">
                                      {row.followerCount !== undefined ? row.followerCount.toLocaleString() : row.followerExtractionStatus}
                                    </div>
                                    {row.followerFailureReason && (
                                      <div className="text-[10px] text-amber-700 truncate max-w-[160px]" title={row.followerFailureReason}>
                                        {row.followerFailureReason}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-2.5 py-2">
                                    <span
                                      className={`inline-block px-2 py-0.5 rounded font-bold text-[10px] ${
                                        row.finalQualificationStatus === 'QUALIFIED'
                                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                                      }`}
                                      title={row.exactRejectionReason || 'QUALIFIED'}
                                    >
                                      {row.finalQualificationStatus === 'QUALIFIED'
                                        ? 'QUALIFIED'
                                        : formatExclusionReason(row.exactRejectionReason)}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* B2B Prospect Intelligence Breakdown */}
            {leads.length > 0 && (
              <div className="bg-white/90 rounded-xl p-4 border border-emerald-200/60 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <span className="text-xs font-bold text-gray-900">B2B Lead Status Classification</span>
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                    Avg Relevance Score: {avgScore}/100
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
                  <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200">
                    <p className="text-[10px] uppercase font-bold text-emerald-800">Qualified Prospects</p>
                    <p className="text-sm font-extrabold text-emerald-700 mt-0.5">{qualifiedCount}</p>
                    <p className="text-[9px] text-gray-500 mt-0.5">High fit + website</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-blue-50/70 border border-blue-200">
                    <p className="text-[10px] uppercase font-bold text-blue-800">Contact Available</p>
                    <p className="text-sm font-extrabold text-blue-700 mt-0.5">{contactAvailableCount}</p>
                    <p className="text-[9px] text-gray-500 mt-0.5">Website on record</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-purple-50/70 border border-purple-200">
                    <p className="text-[10px] uppercase font-bold text-purple-800">Relevant</p>
                    <p className="text-sm font-extrabold text-purple-700 mt-0.5">{relevantCount}</p>
                    <p className="text-[9px] text-gray-500 mt-0.5">Role matches search</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-gray-50/80 border border-gray-200">
                    <p className="text-[10px] uppercase font-bold text-gray-700">Discovered</p>
                    <p className="text-sm font-extrabold text-gray-700 mt-0.5">{discoveredCount}</p>
                    <p className="text-[9px] text-gray-500 mt-0.5">Genuine entity</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between text-[11px] text-gray-600 pt-1">
                  <div className="flex items-center gap-3">
                    <span>
                      Modern / Contemporary: <span className="font-bold text-gray-900">{modernCount}</span>
                    </span>
                    {deceasedCount > 0 && (
                      <span className="text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                        Historical / Deceased Identified: <span className="font-bold">{deceasedCount}</span>
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] text-gray-500 italic">
                    Missing data is not treated as negative proof.
                  </span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2 flex-wrap">
              {onExportGeneratedLeads && leads.length > 0 && (
                <button
                  type="button"
                  onClick={onExportGeneratedLeads}
                  className="flex items-center gap-2 bg-white hover:bg-emerald-50 text-emerald-800 border border-emerald-300 text-xs font-bold px-4 py-2.5 rounded-xl transition-all shadow-xs cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                  Export Generated Leads ({leads.length})
                </button>
              )}
              <button
                onClick={onNavigateToLeads}
                className="flex items-center gap-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold px-4 py-2.5 rounded-xl transition-all shadow-xs cursor-pointer"
              >
                View Discovered Leads <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
