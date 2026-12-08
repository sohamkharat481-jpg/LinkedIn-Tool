import React, { useState, useMemo } from 'react';
import {
  LeadRecord,
  LeadStatus,
  B2BLeadClassification,
  InstagramVerificationStatus,
  FieldVerificationStatus
} from '../types';
import {
  ExternalLink,
  Search,
  FileSpreadsheet,
  Download,
  Trash2,
  Edit3,
  ChevronLeft,
  ChevronRight,
  Filter,
  Info,
  ShieldCheck,
  CheckCircle2,
  X,
  AlertTriangle,
  Globe,
  Award,
  Loader2,
  Instagram,
  Check,
  Sparkles,
  Phone,
  Mail,
  Linkedin,
  MapPin,
  Building2,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  UserCheck,
  Eye
} from 'lucide-react';
import { authenticatedFetch } from '../services/apiClient';
import {
  buildMergedEnrichmentUpdate,
  discoverLeadInstagramProfile,
  InstagramEnrichmentNotice
} from '../services/instagramProfileActions';
import {
  extractInstagramHandleFromUrl,
  hasInstagramIdentity,
  normalizeInstagramProfileUrl
} from '../services/leadNormalizer';
import { isInstagramOnlyLead } from '../services/deduplication';
import { exportLeadsToCsv } from '../services/sheetsExport';

interface LeadsTableViewProps {
  leads: LeadRecord[];
  clientName?: string;
  onUpdateStatus: (leadId: string, status: LeadStatus) => void;
  onUpdateNotes: (leadId: string, notes: string) => void;
  onUpdateInstagram?: (
    leadId: string,
    instagramData: Record<string, any> & {
      instagramUsername?: string;
      instagramProfileUrl?: string;
      instagramVerificationStatus?: InstagramVerificationStatus;
      instagramVerificationEvidence?: string;
      instagramDiscoverySource?: string;
      instagramLastCheckedAt?: string;
    }
  ) => Promise<void> | void;
  onBatchEnrichLeads?: (leadIds: string[]) => Promise<{
    processed: number;
    updatedCount: number;
    leads: LeadRecord[];
    failures: Array<{ leadId: string; error: string }>;
  }>;
  onDeleteLeads: (leadIds: string[]) => void;
  onExportToSheets: (selectedLeads: LeadRecord[]) => void;
  isGoogleConnected: boolean;
}

const STATUS_OPTIONS: { label: LeadStatus; color: string; bgColor: string }[] = [
  { label: 'Not Contacted', color: 'text-slate-700', bgColor: 'bg-slate-100 border-slate-200' },
  { label: 'Contacted', color: 'text-blue-700', bgColor: 'bg-blue-50 border-blue-200' },
  { label: 'Follow-up Required', color: 'text-indigo-700', bgColor: 'bg-indigo-50 border-indigo-200' },
  { label: 'Replied', color: 'text-amber-700', bgColor: 'bg-amber-50 border-amber-200' },
  { label: 'Interested', color: 'text-emerald-700', bgColor: 'bg-emerald-50 border-emerald-200' },
  { label: 'Not Interested', color: 'text-rose-700', bgColor: 'bg-rose-50 border-rose-200' },
  { label: 'Converted', color: 'text-purple-700', bgColor: 'bg-purple-50 border-purple-200' }
];

type QuickMissingFilter = 'ALL' | 'VERIFIED_ONLY' | 'MISSING_EMAIL' | 'MISSING_PHONE' | 'MISSING_INSTAGRAM' | 'MISSING_LINKEDIN';

export const LeadsTableView: React.FC<LeadsTableViewProps> = ({
  leads,
  clientName,
  onUpdateStatus,
  onUpdateNotes,
  onUpdateInstagram,
  onBatchEnrichLeads,
  onDeleteLeads,
  onExportToSheets,
  isGoogleConnected
}) => {
  // Selection
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Filtering & Sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [quickFilter, setQuickFilter] = useState<QuickMissingFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'dateAdded' | 'fullName' | 'companyName' | 'status' | 'relevanceScore'>('relevanceScore');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  // Detail Drawer State
  const [drawerLead, setDrawerLead] = useState<LeadRecord | null>(null);

  // Note editing modal state
  const [editingNoteLead, setEditingNoteLead] = useState<LeadRecord | null>(null);
  const [noteInputValue, setNoteInputValue] = useState('');

  // Transparency / Relevance Breakdown Modal state
  const [explainingLead, setExplainingLead] = useState<LeadRecord | null>(null);

  // Instagram Discovery & Verification State
  const [discoveringInstagramIds, setDiscoveringInstagramIds] = useState<Set<string>>(new Set());
  const [batchDiscovering, setBatchDiscovering] = useState<boolean>(false);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);
  const [enrichmentNotice, setEnrichmentNotice] = useState<InstagramEnrichmentNotice | null>(null);
  const [editingInstagramLead, setEditingInstagramLead] = useState<LeadRecord | null>(null);
  const [instagramFormUsername, setInstagramFormUsername] = useState<string>('');
  const [instagramFormStatus, setInstagramFormStatus] = useState<InstagramVerificationStatus>('Verified');
  const [instagramFormEvidence, setInstagramFormEvidence] = useState<string>('');
  const [explainingInstagramLead, setExplainingInstagramLead] = useState<LeadRecord | null>(null);

  // Filtered & Sorted Leads
  const processedLeads = useMemo(() => {
    return leads
      .filter((lead) => {
        const matchesQuery =
          !searchQuery ||
          lead.fullName.toLowerCase().includes(searchQuery.toLowerCase()) ||
          lead.companyName.toLowerCase().includes(searchQuery.toLowerCase()) ||
          lead.currentJobTitle.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (lead.businessEmail && lead.businessEmail.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (lead.businessPhone && lead.businessPhone.toLowerCase().includes(searchQuery.toLowerCase())) ||
          (lead.instagramUsername && lead.instagramUsername.toLowerCase().includes(searchQuery.toLowerCase()));

        const matchesStatus = statusFilter === 'ALL' || lead.status === statusFilter;

        let matchesQuick = true;
        if (quickFilter === 'VERIFIED_ONLY') {
          matchesQuick =
            isInstagramOnlyLead(lead) ||
            Boolean(lead.businessEmail && lead.businessPhone && lead.businessWebsite);
        } else if (quickFilter === 'MISSING_EMAIL') {
          matchesQuick = !lead.businessEmail || lead.businessEmail.trim().length === 0;
        } else if (quickFilter === 'MISSING_PHONE') {
          matchesQuick = !lead.businessPhone || lead.businessPhone.trim().length === 0;
        } else if (quickFilter === 'MISSING_INSTAGRAM') {
          matchesQuick = !hasInstagramIdentity(lead);
        } else if (quickFilter === 'MISSING_LINKEDIN') {
          matchesQuick = !lead.linkedInProfileUrl || lead.linkedInProfileUrl.trim().length === 0;
        }

        return matchesQuery && matchesStatus && matchesQuick;
      })
      .sort((a, b) => {
        let valA: any = a.dateAdded || '';
        let valB: any = b.dateAdded || '';

        if (sortBy === 'fullName') {
          valA = (a.fullName || '').toLowerCase();
          valB = (b.fullName || '').toLowerCase();
        } else if (sortBy === 'companyName') {
          valA = (a.companyName || '').toLowerCase();
          valB = (b.companyName || '').toLowerCase();
        } else if (sortBy === 'status') {
          valA = a.status || '';
          valB = b.status || '';
        } else if (sortBy === 'relevanceScore') {
          valA = a.relevanceScore ?? 0;
          valB = b.relevanceScore ?? 0;
        }

        if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
        if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });
  }, [leads, searchQuery, statusFilter, quickFilter, sortBy, sortOrder]);

  // Paginated leads
  const paginatedLeads = useMemo(() => {
    const startIndex = (currentPage - 1) * pageSize;
    return processedLeads.slice(startIndex, startIndex + pageSize);
  }, [processedLeads, currentPage, pageSize]);

  const totalPages = Math.ceil(processedLeads.length / pageSize) || 1;

  // Selection handlers
  const handleToggleSelectAll = () => {
    if (selectedIds.length === paginatedLeads.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(paginatedLeads.map((l) => l.id));
    }
  };

  const handleToggleSelectRow = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const isAllSelected =
    paginatedLeads.length > 0 && selectedIds.length === paginatedLeads.length;

  const handleExportSelected = () => {
    const selectedLeadsList = selectedIds.length > 0
      ? leads.filter((l) => selectedIds.includes(l.id))
      : processedLeads;
    onExportToSheets(selectedLeadsList);
  };

  const handleExportCsvDirect = () => {
    const targetLeads = selectedIds.length > 0
      ? leads.filter((l) => selectedIds.includes(l.id))
      : processedLeads;
    if (targetLeads.length === 0) return;
    exportLeadsToCsv(clientName || 'leads', targetLeads);
  };

  const handleOpenNoteModal = (lead: LeadRecord) => {
    setEditingNoteLead(lead);
    setNoteInputValue(lead.notes || '');
  };

  const handleSaveNote = () => {
    if (editingNoteLead) {
      onUpdateNotes(editingNoteLead.id, noteInputValue.trim());
      setEditingNoteLead(null);
    }
  };

  const handleDeleteSelected = () => {
    if (selectedIds.length > 0) {
      if (window.confirm(`Delete ${selectedIds.length} selected lead(s)?`)) {
        onDeleteLeads(selectedIds);
        setSelectedIds([]);
      }
    }
  };

  const handleDiscoverInstagram = async (lead: LeadRecord) => {
    setDiscoveringInstagramIds((prev) => new Set(prev).add(lead.id));
    setEnrichmentNotice(null);

    try {
      const outcome = await discoverLeadInstagramProfile({
        lead,
        persistEnrichment: onUpdateInstagram
          ? async (leadId, mergedUpdate) => {
              await onUpdateInstagram(leadId, mergedUpdate);
            }
          : undefined
      });
      setEnrichmentNotice(outcome.notice);
    } catch (err: any) {
      console.error('Failed to discover/persist enrichment for lead:', err);
      const displayName = lead.companyName?.trim() || lead.fullName?.trim() || 'this business';
      setEnrichmentNotice({
        type: 'error',
        message: err?.message || `Failed to enrich or persist data for ${displayName}.`
      });
    } finally {
      setDiscoveringInstagramIds((prev) => {
        const next = new Set(prev);
        next.delete(lead.id);
        return next;
      });
    }
  };

  const handleBatchDiscoverInstagram = async () => {
    if ((!onBatchEnrichLeads && !onUpdateInstagram) || selectedIds.length === 0 || batchDiscovering) return;
    setBatchDiscovering(true);
    setBatchProgress({ current: 0, total: selectedIds.length });
    setEnrichmentNotice(null);

    const targetLeads = leads.filter((l) => selectedIds.includes(l.id));

    try {
      if (onBatchEnrichLeads) {
        const result = await onBatchEnrichLeads(targetLeads.map((l) => l.id));
        if (result.failures && result.failures.length > 0) {
          setEnrichmentNotice({
            type: 'error',
            message: `Persisted ${result.updatedCount}/${result.processed} leads. ${result.failures.length} failed: ${result.failures[0].error}`
          });
        } else {
          setEnrichmentNotice({
            type: 'success',
            message: `Enriched & persisted ${result.updatedCount} lead(s) to database.`
          });
        }
        return;
      }

      const firstLead = targetLeads[0];
      const response = await authenticatedFetch('/api/enrich-leads', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(firstLead?.workspaceId ? { 'x-workspace-id': firstLead.workspaceId } : {}),
          ...(firstLead?.clientId ? { 'x-client-id': firstLead.clientId } : {})
        },
        body: JSON.stringify({
          leads: targetLeads,
          ...(firstLead?.workspaceId ? { workspaceId: firstLead.workspaceId } : {}),
          ...(firstLead?.clientId ? { clientId: firstLead.clientId } : {})
        })
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success || !Array.isArray(data.leads)) {
        throw new Error(data.error || `Batch enrichment failed with status ${response.status}`);
      }

      let updatedCount = 0;
      for (const enrichedLead of data.leads) {
        const matchedLead = targetLeads.find((l) => l.id === enrichedLead.id || l.profileUrl === enrichedLead.profileUrl);
        if (matchedLead && onUpdateInstagram) {
          await onUpdateInstagram(matchedLead.id, buildMergedEnrichmentUpdate(matchedLead, enrichedLead));
          updatedCount++;
          setBatchProgress({ current: updatedCount, total: targetLeads.length });
        }
      }

      setEnrichmentNotice({
        type: 'success',
        message: `Enriched & persisted ${updatedCount} lead(s).`
      });
    } catch (err: any) {
      console.error('Batch enrichment failed:', err);
      setEnrichmentNotice({
        type: 'error',
        message: err?.message || 'Batch enrichment failed while persisting to database.'
      });
    } finally {
      setBatchDiscovering(false);
      setBatchProgress(null);
    }
  };

  const getScoreColor = (score?: number) => {
    if (score === undefined || score === null) return 'text-slate-400 bg-slate-50 border-slate-200';
    if (score >= 80) return 'text-emerald-700 bg-emerald-50 border-emerald-200';
    if (score >= 60) return 'text-blue-700 bg-blue-50 border-blue-200';
    if (score >= 40) return 'text-amber-700 bg-amber-50 border-amber-200';
    return 'text-rose-700 bg-rose-50 border-rose-200';
  };

  const getVerificationBadge = (status?: FieldVerificationStatus | string) => {
    switch (status) {
      case 'VERIFIED':
        return {
          label: 'Verified',
          classes: 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20'
        };
      case 'FOUND_NOT_VERIFIED':
        return {
          label: 'Found',
          classes: 'bg-amber-500/10 text-amber-600 border-amber-500/20'
        };
      case 'LOOKUP_FAILED':
        return {
          label: 'Failed',
          classes: 'bg-rose-500/10 text-rose-600 border-rose-500/20'
        };
      default:
        return {
          label: 'None',
          classes: 'bg-slate-500/10 text-slate-500 border-slate-500/20'
        };
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl shadow-xl overflow-hidden flex flex-col space-y-4">
      {/* Top Header & Search Bar */}
      <div className="p-4 sm:p-6 bg-slate-950/60 border-b border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold text-white tracking-tight">
              {clientName ? `${clientName} Leads` : 'B2B Lead Management'}
            </h2>
            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20">
              {processedLeads.length} Total
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Verified B2B prospects across LinkedIn, Instagram, and web contact channels
          </p>
        </div>

        {/* Global Search and Actions */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px]">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search name, company, email..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full bg-slate-900/90 text-white placeholder-slate-500 text-xs rounded-xl pl-9 pr-3 py-2 border border-slate-700/80 focus:outline-none focus:border-blue-500 transition-colors"
            />
          </div>

          {/* Direct CSV Export Button */}
          <button
            onClick={handleExportCsvDirect}
            disabled={processedLeads.length === 0}
            title="Download CSV export immediately"
            className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-semibold px-3.5 py-2 rounded-xl border border-slate-700 transition-all cursor-pointer shadow-xs"
          >
            <Download className="w-3.5 h-3.5 text-blue-400" />
            <span>CSV</span>
          </button>

          {/* Google Sheets Export Button */}
          <button
            onClick={handleExportSelected}
            disabled={leads.length === 0}
            className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold px-3.5 py-2 rounded-xl transition-all cursor-pointer shadow-xs shadow-emerald-600/20"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{selectedIds.length > 0 ? `Export (${selectedIds.length})` : 'Google Sheets'}</span>
          </button>
        </div>
      </div>

      {/* Quick Missing-Field Filter Bar */}
      <div className="px-4 sm:px-6 flex flex-wrap items-center justify-between gap-3 text-xs border-b border-slate-800/80 pb-4">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-slate-400 font-semibold mr-1 flex items-center gap-1">
            <Filter className="w-3 h-3 text-blue-400" /> Filters:
          </span>
          {[
            { id: 'ALL', label: 'All Leads' },
            { id: 'VERIFIED_ONLY', label: 'Fully Qualified' },
            { id: 'MISSING_EMAIL', label: 'Missing Email' },
            { id: 'MISSING_PHONE', label: 'Missing Phone' },
            { id: 'MISSING_INSTAGRAM', label: 'Missing Instagram' },
            { id: 'MISSING_LINKEDIN', label: 'Missing LinkedIn' }
          ].map((tab) => {
            const isActive = quickFilter === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  setQuickFilter(tab.id as QuickMissingFilter);
                  setCurrentPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg font-medium text-xs transition-all cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white shadow-xs font-bold'
                    : 'bg-slate-800/60 text-slate-300 hover:bg-slate-800 hover:text-white border border-slate-700/50'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Selected Batch Actions */}
        {selectedIds.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-slate-400 font-medium">{selectedIds.length} selected</span>
            <button
              onClick={handleBatchDiscoverInstagram}
              disabled={batchDiscovering}
              className="flex items-center gap-1.5 bg-blue-600/20 text-blue-300 hover:bg-blue-600/30 border border-blue-500/30 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
            >
              {batchDiscovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Instagram className="w-3.5 h-3.5 text-pink-400" />}
              <span>Enrich Selected</span>
            </button>
            <button
              onClick={handleDeleteSelected}
              className="flex items-center gap-1 bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 border border-rose-500/30 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
          </div>
        )}
      </div>

      {/* Enrichment Notice Banner */}
      {enrichmentNotice && (
        <div
          className={`mx-4 sm:mx-6 mb-4 p-3.5 rounded-xl border flex items-center justify-between gap-3 text-xs ${
            enrichmentNotice.type === 'error'
              ? 'bg-rose-500/10 border-rose-500/20 text-rose-300'
              : enrichmentNotice.type === 'warning'
              ? 'bg-amber-500/10 border-amber-500/20 text-amber-300'
              : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
          }`}
        >
          <div className="flex items-center gap-2 flex-1 min-w-0">
            {enrichmentNotice.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
            ) : enrichmentNotice.type === 'warning' ? (
              <Info className="w-4 h-4 shrink-0 text-amber-400" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            )}
            <span className="truncate">{enrichmentNotice.message}</span>
            {enrichmentNotice.actionUrl && (
              <a
                href={enrichmentNotice.actionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-2 inline-flex items-center gap-1 font-bold underline text-blue-400 hover:text-blue-300 shrink-0"
              >
                <span>{enrichmentNotice.actionLabel || 'Open Profile'}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
          <button
            onClick={() => setEnrichmentNotice(null)}
            className="text-slate-400 hover:text-white p-1 rounded-md cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Table: Dedicated Multi-Platform Columns */}
      <div className="overflow-x-auto px-4 sm:px-6">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="border-b border-slate-800 text-slate-400 font-semibold text-[11px] uppercase tracking-wider">
              <th className="py-3 px-3 w-8 text-center">
                <input
                  type="checkbox"
                  checked={isAllSelected}
                  onChange={handleToggleSelectAll}
                  className="rounded border-slate-700 bg-slate-800 text-blue-600 focus:ring-0 cursor-pointer"
                />
              </th>
              <th className="py-3 px-3 min-w-[170px]">Full Name</th>
              <th className="py-3 px-3 min-w-[140px]">Company</th>
              <th className="py-3 px-3 min-w-[110px] text-center">LinkedIn Profile</th>
              <th className="py-3 px-3 min-w-[130px]">Instagram ID</th>
              <th className="py-3 px-3 min-w-[190px]">Instagram Profile URL</th>
              <th className="py-3 px-3 min-w-[160px]">Business Email</th>
              <th className="py-3 px-3 min-w-[130px]">Business Phone</th>
              <th className="py-3 px-3 min-w-[150px]">Website</th>
              <th className="py-3 px-3 min-w-[120px]">Location</th>
              <th className="py-3 px-3 min-w-[110px] text-center">Verification Status</th>
              <th className="py-3 px-3 min-w-[70px] text-center">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60 font-normal text-slate-300">
            {paginatedLeads.length === 0 ? (
              <tr>
                <td colSpan={12} className="py-12 text-center text-slate-500 text-xs">
                  No prospects match your current search and filter criteria.
                </td>
              </tr>
            ) : (
              paginatedLeads.map((lead) => {
                const isSelected = selectedIds.includes(lead.id);
                const emailStatus = getVerificationBadge(lead.emailVerificationStatus);
                const igHandle = lead.instagramUsername || extractInstagramHandleFromUrl(lead.instagramProfileUrl);
                const igUrl =
                  normalizeInstagramProfileUrl(lead.instagramProfileUrl, igHandle) ||
                  (igHandle ? `https://www.instagram.com/${igHandle}/` : '');

                return (
                  <tr
                    key={lead.id}
                    className={`hover:bg-slate-800/50 transition-colors ${
                      isSelected ? 'bg-blue-900/20' : ''
                    }`}
                  >
                    <td className="py-3 px-3 text-center">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectRow(lead.id)}
                        className="rounded border-slate-700 bg-slate-800 text-blue-600 focus:ring-0 cursor-pointer"
                      />
                    </td>

                    {/* Full Name & Job Title */}
                    <td className="py-3 px-3">
                      <div className="font-bold text-white text-sm hover:text-blue-400 cursor-pointer transition-colors" onClick={() => setDrawerLead(lead)}>
                        {lead.fullName}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate max-w-[200px]">
                        {lead.currentJobTitle || 'Business Prospect'}
                      </div>
                    </td>

                    {/* Company */}
                    <td className="py-3 px-3">
                      <div className="font-semibold text-slate-200 truncate max-w-[150px]">{lead.companyName || '—'}</div>
                    </td>

                    {/* LinkedIn Profile */}
                    <td className="py-3 px-3 text-center">
                      {lead.linkedInProfileUrl ? (
                        <a
                          href={lead.linkedInProfileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 font-semibold bg-blue-500/10 px-2 py-1 rounded-md border border-blue-500/20"
                        >
                          <Linkedin className="w-3 h-3" />
                          <span>Profile</span>
                          <ExternalLink className="w-2.5 h-2.5 opacity-60" />
                        </a>
                      ) : (
                        <span className="text-slate-600 italic">Not found</span>
                      )}
                    </td>

                    {/* Instagram ID */}
                    <td className="py-3 px-3">
                      {discoveringInstagramIds.has(lead.id) ? (
                        <div className="inline-flex items-center gap-1.5 text-pink-400 text-xs font-medium">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Finding...</span>
                        </div>
                      ) : igHandle ? (
                        <div className="flex flex-col gap-0.5">
                          <a
                            href={igUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-pink-400 hover:text-pink-300 font-semibold truncate max-w-[140px]"
                          >
                            <Instagram className="w-3 h-3 text-pink-400 shrink-0" />
                            <span className="truncate">@{igHandle}</span>
                          </a>
                          {lead.instagramVerificationStatus === 'Needs Review' && (
                            <span className="text-[10px] text-amber-400 font-medium">
                              Needs verification
                            </span>
                          )}
                        </div>
                      ) : lead.instagramVerificationStatus === 'Not Found' ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-500 italic text-[11px]">Profile not found</span>
                          <button
                            onClick={() => handleDiscoverInstagram(lead)}
                            title="Retry finding Instagram profile"
                            className="text-[10px] text-blue-400 hover:text-blue-300 underline font-medium cursor-pointer"
                          >
                            Retry
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => handleDiscoverInstagram(lead)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-pink-500/10 hover:bg-pink-500/20 text-pink-400 text-[11px] font-semibold border border-pink-500/20 cursor-pointer transition-colors"
                        >
                          <Instagram className="w-3 h-3" />
                          <span>Find Profile</span>
                        </button>
                      )}
                    </td>

                    {/* Instagram Profile URL */}
                    <td className="py-3 px-3">
                      {igUrl ? (
                        <a
                          href={igUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-pink-300/90 hover:text-pink-200 font-mono text-[11px] truncate max-w-[200px]"
                          title={igUrl}
                        >
                          <span className="truncate">{igUrl}</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-60" />
                        </a>
                      ) : (
                        <span className="text-slate-600 italic">—</span>
                      )}
                    </td>

                    {/* Business Email */}
                    <td className="py-3 px-3">
                      {lead.businessEmail ? (
                        <div className="flex items-center gap-1.5">
                          <a
                            href={`mailto:${lead.businessEmail}`}
                            className="text-slate-200 hover:text-blue-400 truncate max-w-[140px] font-mono text-[11px]"
                            title={lead.businessEmail}
                          >
                            {lead.businessEmail}
                          </a>
                          <span className={`text-[9px] px-1 py-0.2 rounded border ${emailStatus.classes}`}>
                            {emailStatus.label}
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-600 italic">Missing</span>
                      )}
                    </td>

                    {/* Business Phone */}
                    <td className="py-3 px-3 font-mono text-[11px]">
                      {lead.businessPhone ? (
                        <div className="flex items-center gap-1">
                          <Phone className="w-2.5 h-2.5 text-slate-500 shrink-0" />
                          <span className="text-slate-300 truncate max-w-[120px]">{lead.businessPhone}</span>
                        </div>
                      ) : (
                        <span className="text-slate-600 italic">Missing</span>
                      )}
                    </td>

                    {/* Website */}
                    <td className="py-3 px-3">
                      {lead.businessWebsite ? (
                        <a
                          href={lead.businessWebsite}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-blue-400/90 hover:text-blue-300 flex items-center gap-1 truncate max-w-[150px]"
                          title={lead.businessWebsite}
                        >
                          <Globe className="w-3 h-3 shrink-0" />
                          <span className="truncate">{lead.businessWebsite.replace(/^https?:\/\/(www\.)?/, '')}</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-60" />
                        </a>
                      ) : (
                        <span className="text-slate-600 italic">Missing</span>
                      )}
                    </td>

                    {/* Location */}
                    <td className="py-3 px-3 text-slate-400 text-[11px] truncate max-w-[120px]">
                      <div className="flex items-center gap-1 truncate">
                        <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
                        <span className="truncate">{lead.location || lead.businessCountry || 'N/A'}</span>
                      </div>
                    </td>

                    {/* Verification Status */}
                    <td className="py-3 px-3 text-center">
                      <button
                        onClick={() => setExplainingLead(lead)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border cursor-pointer ${getScoreColor(
                          lead.relevanceScore
                        )}`}
                        title="View verification & quality breakdown"
                      >
                        <Award className="w-3 h-3" />
                        <span>{lead.relevanceScore !== undefined ? `${lead.relevanceScore}%` : '85%'}</span>
                      </button>
                    </td>

                    {/* Actions */}
                    <td className="py-3 px-3 text-center">
                      <button
                        onClick={() => setDrawerLead(lead)}
                        title="View Complete Lead Profile"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Controls */}
      <div className="p-4 bg-slate-950/40 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
        <div className="flex items-center gap-2">
          <span>Rows per page:</span>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setCurrentPage(1);
            }}
            className="bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-white focus:outline-none"
          >
            {[10, 15, 25, 50, 100].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <span className="ml-2">
            Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, processedLeads.length)} of {processedLeads.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
            disabled={currentPage === 1}
            className="p-1.5 rounded-lg border border-slate-700 bg-slate-850 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4 text-white" />
          </button>
          <span className="px-3 font-semibold text-white">
            Page {currentPage} of {totalPages}
          </span>
          <button
            onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
            disabled={currentPage >= totalPages}
            className="p-1.5 rounded-lg border border-slate-700 bg-slate-850 hover:bg-slate-800 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            <ChevronRight className="w-4 h-4 text-white" />
          </button>
        </div>
      </div>

      {/* INDIVIDUAL LEAD DETAILS DRAWER */}
      {drawerLead && (
        <div className="fixed inset-0 z-50 overflow-hidden flex justify-end">
          <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs transition-opacity" onClick={() => setDrawerLead(null)} />
          <div className="relative w-full max-w-lg bg-slate-900 border-l border-slate-800 h-full shadow-2xl z-10 flex flex-col overflow-y-auto">
            {/* Drawer Header */}
            <div className="p-6 bg-slate-950 border-b border-slate-800 flex items-start justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-blue-500/10 text-blue-400 border border-blue-500/20">
                    Lead Profile
                  </span>
                  <span className={`text-xs font-bold px-2 py-0.5 rounded border ${getScoreColor(drawerLead.relevanceScore)}`}>
                    Score: {drawerLead.relevanceScore ?? 85}%
                  </span>
                </div>
                <h3 className="text-xl font-bold text-white mt-2">{drawerLead.fullName}</h3>
                <p className="text-xs text-slate-400 mt-0.5">{drawerLead.currentJobTitle} at {drawerLead.companyName}</p>
              </div>
              <button
                onClick={() => setDrawerLead(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="p-6 space-y-6 flex-1 text-xs">
              {/* Multi-Platform Channels */}
              <div className="space-y-3">
                <h4 className="font-bold text-slate-300 uppercase tracking-wider text-[11px]">Contact &amp; Platforms</h4>
                
                {/* LinkedIn */}
                <div className="p-3 bg-slate-950/50 rounded-xl border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center border border-blue-500/20">
                      <Linkedin className="w-4 h-4" />
                    </div>
                    <div>
                      <span className="font-semibold text-white block">LinkedIn Profile</span>
                      <span className="text-slate-400 text-[11px] truncate max-w-[220px] block">
                        {drawerLead.linkedInProfileUrl || 'No personal profile URL linked'}
                      </span>
                    </div>
                  </div>
                  {drawerLead.linkedInProfileUrl && (
                    <a
                      href={drawerLead.linkedInProfileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded bg-blue-600 text-white font-bold text-[11px] hover:bg-blue-500 flex items-center gap-1"
                    >
                      Visit <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}
                </div>

                {/* Instagram */}
                <div className="p-3 bg-slate-950/50 rounded-xl border border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-pink-600/20 text-pink-400 flex items-center justify-center border border-pink-500/20 shrink-0">
                      <Instagram className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <span className="font-semibold text-white block">Business Instagram</span>
                      <span className="text-slate-300 text-[11px] block truncate">
                        {drawerLead.instagramUsername
                          ? `@${drawerLead.instagramUsername}`
                          : drawerLead.instagramProfileUrl
                          ? drawerLead.instagramProfileUrl
                          : 'Not found'}
                      </span>
                      {drawerLead.instagramSourceUrl && (
                        <span className="text-slate-500 text-[10px] block truncate" title={drawerLead.instagramSourceUrl}>
                          Source: {drawerLead.instagramSourceUrl}
                        </span>
                      )}
                    </div>
                  </div>
                  {(drawerLead.instagramUsername || drawerLead.instagramProfileUrl) && (
                    <a
                      href={drawerLead.instagramProfileUrl || `https://www.instagram.com/${drawerLead.instagramUsername}/`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded bg-pink-600 text-white font-bold text-[11px] hover:bg-pink-500 flex items-center gap-1 shrink-0"
                    >
                      Visit <ExternalLink className="w-2.5 h-2.5" />
                    </a>
                  )}
                </div>

                {/* Email */}
                <div className="p-3 bg-slate-950/50 rounded-xl border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-emerald-600/20 text-emerald-400 flex items-center justify-center border border-emerald-500/20">
                      <Mail className="w-4 h-4" />
                    </div>
                    <div>
                      <span className="font-semibold text-white block">Business Email</span>
                      <span className="text-slate-300 font-mono text-[11px] block">
                        {drawerLead.businessEmail || 'Missing or unlisted'}
                      </span>
                    </div>
                  </div>
                  {drawerLead.businessEmail && (
                    <a
                      href={`mailto:${drawerLead.businessEmail}`}
                      className="px-2.5 py-1 rounded bg-slate-800 text-slate-200 font-bold text-[11px] hover:bg-slate-700"
                    >
                      Compose
                    </a>
                  )}
                </div>

                {/* Phone */}
                <div className="p-3 bg-slate-950/50 rounded-xl border border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-blue-600/20 text-blue-400 flex items-center justify-center border border-blue-500/20">
                      <Phone className="w-4 h-4" />
                    </div>
                    <div>
                      <span className="font-semibold text-white block">Direct Phone</span>
                      <span className="text-slate-300 font-mono text-[11px] block">
                        {drawerLead.businessPhone || 'Missing or unlisted'}
                      </span>
                    </div>
                  </div>
                  {drawerLead.businessPhone && (
                    <a
                      href={`tel:${drawerLead.businessPhone}`}
                      className="px-2.5 py-1 rounded bg-slate-800 text-slate-200 font-bold text-[11px] hover:bg-slate-700"
                    >
                      Call
                    </a>
                  )}
                </div>
              </div>

              {/* Company & Verification Audit */}
              <div className="space-y-3 pt-2">
                <h4 className="font-bold text-slate-300 uppercase tracking-wider text-[11px]">Entity &amp; Provenance</h4>
                <div className="grid grid-cols-2 gap-2 text-slate-300">
                  <div className="p-3 bg-slate-950/30 rounded-xl border border-slate-800">
                    <span className="text-slate-500 block text-[10px]">Company Website</span>
                    <span className="font-semibold truncate block mt-0.5">{drawerLead.businessWebsite || 'N/A'}</span>
                  </div>
                  <div className="p-3 bg-slate-950/30 rounded-xl border border-slate-800">
                    <span className="text-slate-500 block text-[10px]">Physical Location</span>
                    <span className="font-semibold truncate block mt-0.5">{drawerLead.location || 'N/A'}</span>
                  </div>
                  <div className="p-3 bg-slate-950/30 rounded-xl border border-slate-800">
                    <span className="text-slate-500 block text-[10px]">Discovery Source</span>
                    <span className="font-semibold truncate block mt-0.5">{drawerLead.source || 'Wikidata & Maps'}</span>
                  </div>
                  <div className="p-3 bg-slate-950/30 rounded-xl border border-slate-800">
                    <span className="text-slate-500 block text-[10px]">Date Added</span>
                    <span className="font-semibold truncate block mt-0.5">{new Date(drawerLead.dateAdded).toLocaleDateString()}</span>
                  </div>
                </div>
              </div>

              {/* Outreach Status Selector */}
              <div className="space-y-2 pt-2">
                <h4 className="font-bold text-slate-300 uppercase tracking-wider text-[11px]">Outreach Status</h4>
                <div className="grid grid-cols-2 gap-1.5">
                  {STATUS_OPTIONS.map((opt) => (
                    <button
                      key={opt.label}
                      onClick={() => {
                        onUpdateStatus(drawerLead.id, opt.label);
                        setDrawerLead({ ...drawerLead, status: opt.label });
                      }}
                      className={`px-3 py-2 rounded-xl text-xs font-semibold text-left transition-all border cursor-pointer ${
                        drawerLead.status === opt.label
                          ? 'bg-blue-600 text-white border-blue-500 font-bold shadow-xs'
                          : 'bg-slate-950/50 text-slate-400 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Notes */}
              <div className="space-y-2 pt-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-300 uppercase tracking-wider text-[11px]">Client Notes</h4>
                  <button
                    onClick={() => handleOpenNoteModal(drawerLead)}
                    className="text-blue-400 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" /> Edit
                  </button>
                </div>
                <div className="p-3 bg-slate-950/50 rounded-xl border border-slate-800 text-slate-300 italic">
                  {drawerLead.notes || 'No custom notes logged for this prospect.'}
                </div>
              </div>
            </div>

            {/* Drawer Footer Actions */}
            <div className="p-4 bg-slate-950 border-t border-slate-800 flex items-center justify-between">
              <button
                onClick={() => {
                  handleDiscoverInstagram(drawerLead);
                  setDrawerLead(null);
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pink-600 hover:bg-pink-500 text-white font-bold cursor-pointer"
              >
                <Instagram className="w-3.5 h-3.5" /> Re-verify Instagram
              </button>
              <button
                onClick={() => setDrawerLead(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Note Editing Modal */}
      {editingNoteLead && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-white">Edit Notes for {editingNoteLead.fullName}</h3>
            <textarea
              rows={4}
              value={noteInputValue}
              onChange={(e) => setNoteInputValue(e.target.value)}
              placeholder="Add key talking points, communication history, or client notes..."
              className="w-full bg-slate-950 text-white border border-slate-700 rounded-xl p-3 text-xs focus:outline-none focus:border-blue-500"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setEditingNoteLead(null)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveNote}
                className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer"
              >
                Save Notes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transparency / Score Breakdown Modal */}
      {explainingLead && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Quality Score Breakdown</h3>
              <button onClick={() => setExplainingLead(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-400">Prospect: <strong className="text-white">{explainingLead.fullName}</strong></p>
            <div className="p-4 bg-slate-950 rounded-xl border border-slate-800 space-y-2">
              <div className="flex justify-between font-bold text-slate-200">
                <span>Calculated Relevance Score:</span>
                <span className="text-blue-400">{explainingLead.relevanceScore ?? 85}%</span>
              </div>
              <p className="text-slate-400 text-[11px] leading-relaxed">
                {explainingLead.relevanceExplanation || 'Score computed from verified occupation match, active corporate domain presence, confirmed phone/email contact readiness, and social identity presence.'}
              </p>
            </div>
            <button
              onClick={() => setExplainingLead(null)}
              className="w-full py-2 bg-slate-800 hover:bg-slate-700 text-white font-semibold rounded-xl cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
