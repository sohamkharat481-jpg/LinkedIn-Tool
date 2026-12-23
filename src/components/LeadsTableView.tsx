import React, { useState, useMemo } from 'react';
import {
  Client,
  FollowUpStatus,
  LeadRecord,
  LeadStatus,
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
  CheckCircle2,
  X,
  AlertTriangle,
  Globe,
  Award,
  Loader2,
  Instagram,
  Phone,
  Mail,
  Linkedin,
  MapPin,
  ArrowUpDown,
  Eye,
  CalendarClock,
  FolderInput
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
import { ConfirmModal } from './ToastBanner';
import { formatUserFriendlyError } from '../utils/errorMessages';

interface LeadsTableViewProps {
  leads: LeadRecord[];
  clients?: Client[];
  activeClient?: Client | null;
  clientName?: string;
  onUpdateStatus: (leadId: string, status: LeadStatus) => void;
  onUpdateNotes: (leadId: string, notes: string) => void;
  onAssignClient?: (leadId: string, targetClientId: string) => Promise<void> | void;
  onUpdateFollowUp?: (
    leadId: string,
    followUpStatus: FollowUpStatus,
    followUpDate?: string
  ) => Promise<void> | void;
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

const STATUS_OPTIONS: LeadStatus[] = [
  'Not Contacted',
  'Contacted',
  'Follow-up Required',
  'Replied',
  'Interested',
  'Not Interested',
  'Converted'
];

const FOLLOWUP_OPTIONS: FollowUpStatus[] = ['None', 'Pending', 'Scheduled', 'Completed'];

type QuickMissingFilter =
  | 'ALL'
  | 'VERIFIED_ONLY'
  | 'MISSING_EMAIL'
  | 'MISSING_PHONE'
  | 'MISSING_INSTAGRAM'
  | 'MISSING_LINKEDIN'
  | 'FOLLOWUP_DUE';

export const LeadsTableView: React.FC<LeadsTableViewProps> = ({
  leads,
  clients = [],
  activeClient,
  clientName,
  onUpdateStatus,
  onUpdateNotes,
  onAssignClient,
  onUpdateFollowUp,
  onUpdateInstagram,
  onBatchEnrichLeads,
  onDeleteLeads,
  onExportToSheets
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [quickFilter, setQuickFilter] = useState<QuickMissingFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [minQualityFilter, setMinQualityFilter] = useState<number>(0);
  const [channelEmailOnly, setChannelEmailOnly] = useState<boolean>(false);
  const [channelPhoneOnly, setChannelPhoneOnly] = useState<boolean>(false);
  const [channelLinkedInOnly, setChannelLinkedInOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<'dateAdded' | 'fullName' | 'companyName' | 'status' | 'relevanceScore'>('dateAdded');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [drawerLead, setDrawerLead] = useState<LeadRecord | null>(null);
  const [editingNoteLead, setEditingNoteLead] = useState<LeadRecord | null>(null);
  const [noteInputValue, setNoteInputValue] = useState('');
  const [explainingLead, setExplainingLead] = useState<LeadRecord | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  const [discoveringInstagramIds, setDiscoveringInstagramIds] = useState<Set<string>>(new Set());
  const [batchDiscovering, setBatchDiscovering] = useState<boolean>(false);
  const [enrichmentNotice, setEnrichmentNotice] = useState<InstagramEnrichmentNotice | null>(null);

  const [reassignTargetId, setReassignTargetId] = useState<string>('');
  const [isReassigning, setIsReassigning] = useState(false);

  // Detect duplicate emails/websites within visible list so users spot overlaps easily
  const duplicateLeadIds = useMemo(() => {
    const emailCounts = new Map<string, number>();
    const domainCounts = new Map<string, number>();
    leads.forEach((l) => {
      if (l.businessEmail) {
        const key = l.businessEmail.trim().toLowerCase();
        emailCounts.set(key, (emailCounts.get(key) || 0) + 1);
      }
      if (l.businessWebsite) {
        const cleanDomain = l.businessWebsite
          .toLowerCase()
          .replace(/^https?:\/\/(www\.)?/, '')
          .split('/')[0];
        if (cleanDomain) domainCounts.set(cleanDomain, (domainCounts.get(cleanDomain) || 0) + 1);
      }
    });
    const dupSet = new Set<string>();
    leads.forEach((l) => {
      const emailKey = l.businessEmail?.trim().toLowerCase();
      const domainKey = l.businessWebsite?.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').split('/')[0];
      if ((emailKey && (emailCounts.get(emailKey) || 0) > 1) || (domainKey && (domainCounts.get(domainKey) || 0) > 1)) {
        dupSet.add(l.id);
      }
    });
    return dupSet;
  }, [leads]);

  const processedLeads = useMemo(() => {
    return leads
      .filter((lead) => {
        const q = searchQuery.toLowerCase();
        const matchesQuery =
          !q ||
          lead.fullName.toLowerCase().includes(q) ||
          lead.companyName.toLowerCase().includes(q) ||
          lead.currentJobTitle.toLowerCase().includes(q) ||
          (lead.businessEmail && lead.businessEmail.toLowerCase().includes(q)) ||
          (lead.businessPhone && lead.businessPhone.toLowerCase().includes(q)) ||
          (lead.instagramUsername && lead.instagramUsername.toLowerCase().includes(q));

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
        } else if (quickFilter === 'FOLLOWUP_DUE') {
          matchesQuick =
            lead.status === 'Follow-up Required' ||
            lead.followUpStatus === 'Pending' ||
            lead.followUpStatus === 'Scheduled';
        }

        if (minQualityFilter > 0) {
          const score = lead.qualityScore ?? lead.relevanceScore ?? 0;
          if (score < minQualityFilter) return false;
        }
        if (channelEmailOnly && (!lead.businessEmail || lead.emailVerificationStatus !== 'VERIFIED')) {
          return false;
        }
        if (channelPhoneOnly && !lead.businessPhone) {
          return false;
        }
        if (channelLinkedInOnly && !lead.linkedInProfileUrl) {
          return false;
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
          valA = a.qualityScore ?? a.relevanceScore ?? 0;
          valB = b.qualityScore ?? b.relevanceScore ?? 0;
        }

        if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
        if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });
  }, [leads, searchQuery, statusFilter, quickFilter, minQualityFilter, channelEmailOnly, channelPhoneOnly, channelLinkedInOnly, sortBy, sortOrder]);

  const paginatedLeads = useMemo(() => {
    const startIndex = (currentPage - 1) * pageSize;
    return processedLeads.slice(startIndex, startIndex + pageSize);
  }, [processedLeads, currentPage, pageSize]);

  const totalPages = Math.ceil(processedLeads.length / pageSize) || 1;
  const isAllSelected = paginatedLeads.length > 0 && selectedIds.length === paginatedLeads.length;

  const toggleSort = (column: typeof sortBy) => {
    if (sortBy === column) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortOrder('asc');
    }
  };

  const handleToggleSelectAll = () => {
    setSelectedIds(isAllSelected ? [] : paginatedLeads.map((l) => l.id));
  };

  const handleToggleSelectRow = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleExportSelected = () => {
    const selectedLeadsList =
      selectedIds.length > 0 ? leads.filter((l) => selectedIds.includes(l.id)) : processedLeads;
    onExportToSheets(selectedLeadsList);
  };

  const handleExportCsvDirect = () => {
    const targetLeads =
      selectedIds.length > 0 ? leads.filter((l) => selectedIds.includes(l.id)) : processedLeads;
    if (targetLeads.length === 0) return;
    exportLeadsToCsv(clientName || 'leads', targetLeads);
  };

  const handleOpenNoteModal = (lead: LeadRecord) => {
    setEditingNoteLead(lead);
    setNoteInputValue(lead.notes || '');
  };

  const handleSaveNote = () => {
    if (editingNoteLead) {
      const updatedNotes = noteInputValue.trim();
      onUpdateNotes(editingNoteLead.id, updatedNotes);
      if (drawerLead && drawerLead.id === editingNoteLead.id) {
        setDrawerLead({ ...drawerLead, notes: updatedNotes });
      }
      setEditingNoteLead(null);
    }
  };

  const handleConfirmDelete = () => {
    if (selectedIds.length > 0) {
      onDeleteLeads(selectedIds);
      setSelectedIds([]);
    }
    setShowDeleteConfirm(false);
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
      const displayName = lead.companyName?.trim() || lead.fullName?.trim() || 'this business';
      setEnrichmentNotice({
        type: 'error',
        message: formatUserFriendlyError(err, `Failed to enrich data for ${displayName}.`)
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
    setEnrichmentNotice(null);
    const targetLeads = leads.filter((l) => selectedIds.includes(l.id));

    try {
      if (onBatchEnrichLeads) {
        const result = await onBatchEnrichLeads(targetLeads.map((l) => l.id));
        if (result.failures && result.failures.length > 0) {
          setEnrichmentNotice({
            type: 'error',
            message: `Updated ${result.updatedCount}/${result.processed} leads. ${result.failures[0].error}`
          });
        } else {
          setEnrichmentNotice({
            type: 'success',
            message: `Enriched and saved ${result.updatedCount} lead(s).`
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
        throw new Error(data.error || `Enrichment failed (${response.status})`);
      }

      let updatedCount = 0;
      for (const enrichedLead of data.leads) {
        const matchedLead = targetLeads.find((l) => l.id === enrichedLead.id || l.profileUrl === enrichedLead.profileUrl);
        if (matchedLead && onUpdateInstagram) {
          await onUpdateInstagram(matchedLead.id, buildMergedEnrichmentUpdate(matchedLead, enrichedLead));
          updatedCount++;
        }
      }
      setEnrichmentNotice({ type: 'success', message: `Enriched ${updatedCount} lead(s).` });
    } catch (err: any) {
      setEnrichmentNotice({
        type: 'error',
        message: formatUserFriendlyError(err, 'Could not complete batch enrichment.')
      });
    } finally {
      setBatchDiscovering(false);
    }
  };

  const getScoreColor = (score?: number) => {
    if (score === undefined || score === null) return 'text-slate-600 bg-slate-50 border-slate-200';
    if (score >= 80) return 'text-emerald-700 bg-emerald-50 border-emerald-200';
    if (score >= 60) return 'text-blue-700 bg-blue-50 border-blue-200';
    return 'text-amber-700 bg-amber-50 border-amber-200';
  };

  const getVerificationBadge = (status?: FieldVerificationStatus | string) => {
    switch (status) {
      case 'VERIFIED':
        return { label: 'Verified', classes: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
      case 'FOUND_NOT_VERIFIED':
        return { label: 'Found', classes: 'bg-amber-50 text-amber-700 border-amber-200' };
      case 'LOOKUP_FAILED':
        return { label: 'Unverified', classes: 'bg-red-50 text-red-700 border-red-200' };
      default:
        return { label: 'Listed', classes: 'bg-slate-50 text-slate-600 border-slate-200' };
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col">
      {/* Header & Global Controls */}
      <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-lg font-bold text-slate-900 tracking-tight">
              {clientName ? `${clientName} Leads` : 'Saved Leads'}
            </h2>
            <span className="text-xs font-semibold text-slate-500 tabular-nums">
              ({processedLeads.length} {processedLeads.length === 1 ? 'lead' : 'leads'})
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Track outreach progress, schedule follow-ups, reassign leads across clients, or export.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1 sm:flex-initial">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search name, company, email, IG..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full min-h-[40px] bg-slate-50 text-slate-900 placeholder-slate-400 text-xs rounded-xl pl-9 pr-3 py-2 border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <select
            aria-label="Filter by outreach status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setCurrentPage(1);
            }}
            className="min-h-[40px] bg-white border border-slate-200 text-xs font-medium text-slate-700 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
          >
            <option value="ALL">All Statuses</option>
            {STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleExportCsvDirect}
            disabled={processedLeads.length === 0}
            className="min-h-[40px] flex items-center gap-1.5 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 text-xs font-semibold px-3.5 py-2 rounded-xl border border-slate-200 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-blue-600" />
            <span>Download CSV</span>
          </button>

          <button
            type="button"
            onClick={handleExportSelected}
            disabled={leads.length === 0}
            className="min-h-[40px] flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold px-3.5 py-2 rounded-xl cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{selectedIds.length > 0 ? `Export (${selectedIds.length})` : 'Google Sheets'}</span>
          </button>
        </div>
      </div>

      {/* Filter & Bulk Action Toolbar */}
      <div className="px-4 sm:px-5 py-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-slate-500 font-semibold mr-1 inline-flex items-center gap-1">
            <Filter className="w-3.5 h-3.5" /> Quick Filters:
          </span>
          {[
            { id: 'ALL', label: 'All' },
            { id: 'VERIFIED_ONLY', label: 'Verified' },
            { id: 'FOLLOWUP_DUE', label: 'Follow-ups' },
            { id: 'MISSING_EMAIL', label: 'Missing Email' },
            { id: 'MISSING_PHONE', label: 'Missing Phone' },
            { id: 'MISSING_INSTAGRAM', label: 'Missing Instagram' }
          ].map((tab) => {
            const isActive = quickFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setQuickFilter(tab.id as QuickMissingFilter);
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-1.5 rounded-lg font-medium text-xs transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-blue-600 text-white font-semibold'
                    : 'bg-white text-slate-600 hover:text-slate-900 border border-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}

          <div className="h-4 w-px bg-slate-200 mx-1 hidden sm:block" />
          <select
            value={minQualityFilter}
            onChange={(e) => {
              setMinQualityFilter(Number(e.target.value));
              setCurrentPage(1);
            }}
            className="text-xs bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
          >
            <option value={0}>All Scores</option>
            <option value={80}>80+ High Quality</option>
            <option value={60}>60+ Good</option>
            <option value={40}>40+ Moderate</option>
          </select>
          <button
            type="button"
            onClick={() => {
              setChannelEmailOnly((p) => !p);
              setCurrentPage(1);
            }}
            className={`px-2 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer flex items-center gap-1 ${
              channelEmailOnly
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Mail className="w-3 h-3" /> Verified Email
          </button>
          <button
            type="button"
            onClick={() => {
              setChannelPhoneOnly((p) => !p);
              setCurrentPage(1);
            }}
            className={`px-2 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer flex items-center gap-1 ${
              channelPhoneOnly
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Phone className="w-3 h-3" /> Phone
          </button>
          <button
            type="button"
            onClick={() => {
              setChannelLinkedInOnly((p) => !p);
              setCurrentPage(1);
            }}
            className={`px-2 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer flex items-center gap-1 ${
              channelLinkedInOnly
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Linkedin className="w-3 h-3" /> LinkedIn
          </button>
        </div>

        {selectedIds.length > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-slate-600 font-semibold tabular-nums">{selectedIds.length} selected</span>
            <button
              type="button"
              onClick={handleBatchDiscoverInstagram}
              disabled={batchDiscovering}
              className="min-h-[34px] flex items-center gap-1.5 bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 px-3 py-1 rounded-lg font-semibold cursor-pointer"
            >
              {batchDiscovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Instagram className="w-3.5 h-3.5 text-pink-600" />}
              <span>Enrich Selected</span>
            </button>
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(true)}
              className="min-h-[34px] flex items-center gap-1 bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 px-3 py-1 rounded-lg font-semibold cursor-pointer"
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
          className={`mx-4 sm:mx-5 mt-4 p-3.5 rounded-xl border flex items-center justify-between gap-3 text-xs ${
            enrichmentNotice.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : enrichmentNotice.type === 'warning'
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <div className="flex items-center gap-2 flex-1 min-w-0">
            {enrichmentNotice.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
            ) : enrichmentNotice.type === 'warning' ? (
              <Info className="w-4 h-4 shrink-0 text-amber-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            )}
            <span className="truncate">{enrichmentNotice.message}</span>
            {enrichmentNotice.actionUrl && (
              <a
                href={enrichmentNotice.actionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-2 inline-flex items-center gap-1 font-semibold underline text-blue-700 hover:text-blue-900 shrink-0"
              >
                <span>{enrichmentNotice.actionLabel || 'Open Profile'}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={() => setEnrichmentNotice(null)}
            className="text-slate-500 hover:text-slate-900 p-1 rounded-md cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Responsive Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold text-[11px] uppercase tracking-wider">
              <th className="py-3 px-3 w-10 text-center">
                <input
                  type="checkbox"
                  aria-label="Select all visible leads"
                  checked={isAllSelected}
                  onChange={handleToggleSelectAll}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                />
              </th>
              <th className="py-3 px-3 min-w-[165px]">
                <button
                  type="button"
                  onClick={() => toggleSort('fullName')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                >
                  <span>Full Name</span>
                  <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="py-3 px-3 min-w-[140px]">
                <button
                  type="button"
                  onClick={() => toggleSort('companyName')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                >
                  <span>Company</span>
                  <ArrowUpDown className="w-3 h-3" />
                </button>
              </th>
              <th className="py-3 px-3 min-w-[100px] text-center">LinkedIn</th>
              <th className="py-3 px-3 min-w-[130px]">Instagram ID</th>
              <th className="py-3 px-3 min-w-[175px]">Instagram URL</th>
              <th className="py-3 px-3 min-w-[165px]">Business Email</th>
              <th className="py-3 px-3 min-w-[125px]">Phone</th>
              <th className="py-3 px-3 min-w-[140px]">Website</th>
              <th className="py-3 px-3 min-w-[120px]">Outreach</th>
              <th className="py-3 px-3 min-w-[105px]">Follow-Up</th>
              <th className="py-3 px-3 min-w-[100px]">Source</th>
              <th className="py-3 px-3 min-w-[90px] text-center">Status</th>
              <th className="py-3 px-3 min-w-[70px] text-center">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {paginatedLeads.length === 0 ? (
              <tr>
                <td colSpan={14} className="py-12 text-center text-slate-500 text-sm">
                  {leads.length === 0
                    ? 'No leads saved for this client yet. Use Lead Finder to discover verified prospects.'
                    : 'No leads match your current filters.'}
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
                const isDup = duplicateLeadIds.has(lead.id);

                return (
                  <tr
                    key={lead.id}
                    className={`hover:bg-slate-50/80 transition-colors ${isSelected ? 'bg-blue-50/50' : ''}`}
                  >
                    <td className="py-3 px-3 text-center">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectRow(lead.id)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                      />
                    </td>

                    <td className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerLead(lead);
                          setReassignTargetId(lead.clientId || activeClient?.id || '');
                        }}
                        className="font-semibold text-slate-900 hover:text-blue-600 text-left cursor-pointer block"
                      >
                        {lead.fullName}
                      </button>
                      <div className="text-[11px] text-slate-500 truncate max-w-[190px]">
                        {lead.currentJobTitle || 'Business Prospect'}
                      </div>
                      {isDup && (
                        <span className="text-[10px] font-semibold text-amber-700">Possible duplicate</span>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      <div className="font-medium text-slate-800 truncate max-w-[140px]">
                        {lead.companyName || '—'}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate max-w-[140px]">
                        {lead.location || lead.businessCountry || ''}
                      </div>
                    </td>

                    <td className="py-3 px-3 text-center">
                      {lead.linkedInProfileUrl ? (
                        <a
                          href={lead.linkedInProfileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-600 hover:underline font-medium"
                        >
                          <Linkedin className="w-3.5 h-3.5" />
                          <span>Profile</span>
                        </a>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      {discoveringInstagramIds.has(lead.id) ? (
                        <span className="inline-flex items-center gap-1.5 text-pink-600 font-medium">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Finding...</span>
                        </span>
                      ) : igHandle ? (
                        <div className="flex flex-col gap-0.5">
                          <a
                            href={igUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-pink-600 hover:underline font-semibold truncate max-w-[140px]"
                          >
                            <Instagram className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">@{igHandle}</span>
                          </a>
                          {lead.instagramVerificationStatus === 'Needs Review' && (
                            <span className="text-[10px] text-amber-700 font-medium">Needs verification</span>
                          )}
                        </div>
                      ) : lead.instagramVerificationStatus === 'Not Found' ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-400 italic text-[11px]">Profile not found</span>
                          <button
                            type="button"
                            onClick={() => handleDiscoverInstagram(lead)}
                            className="text-[10px] text-blue-600 hover:underline font-medium cursor-pointer"
                          >
                            Retry
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleDiscoverInstagram(lead)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-pink-50 hover:bg-pink-100 text-pink-700 text-[11px] font-semibold border border-pink-200 cursor-pointer"
                        >
                          <Instagram className="w-3 h-3" />
                          <span>Find Profile</span>
                        </button>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      {igUrl ? (
                        <a
                          href={igUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-blue-600 font-mono text-[11px] truncate max-w-[180px]"
                          title={igUrl}
                        >
                          <span className="truncate">{igUrl}</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        </a>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      {lead.businessEmail ? (
                        <div className="space-y-0.5">
                          <a
                            href={`mailto:${lead.businessEmail}`}
                            className="text-slate-800 hover:text-blue-600 truncate max-w-[155px] font-mono text-[11px] block"
                            title={lead.businessEmail}
                          >
                            {lead.businessEmail}
                          </a>
                          <span className={`inline-block text-[10px] px-1.5 py-0.2 rounded border ${emailStatus.classes}`}>
                            {emailStatus.label}
                          </span>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    <td className="py-3 px-3 font-mono text-[11px] text-slate-700">
                      {lead.businessPhone || <span className="text-slate-400">—</span>}
                    </td>

                    <td className="py-3 px-3">
                      {lead.businessWebsite ? (
                        <a
                          href={lead.businessWebsite}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[11px] text-blue-600 hover:underline flex items-center gap-1 truncate max-w-[140px]"
                          title={lead.businessWebsite}
                        >
                          <Globe className="w-3 h-3 shrink-0" />
                          <span className="truncate">{lead.businessWebsite.replace(/^https?:\/\/(www\.)?/, '')}</span>
                        </a>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      <select
                        aria-label={`Outreach status for ${lead.fullName}`}
                        value={lead.status}
                        onChange={(e) => onUpdateStatus(lead.id, e.target.value as LeadStatus)}
                        className="text-[11px] font-medium bg-white border border-slate-200 rounded-lg px-2 py-1 text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
                      >
                        {STATUS_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="py-3 px-3">
                      <select
                        aria-label={`Follow-up status for ${lead.fullName}`}
                        value={lead.followUpStatus || (lead.status === 'Follow-up Required' ? 'Pending' : 'None')}
                        onChange={(e) =>
                          onUpdateFollowUp &&
                          onUpdateFollowUp(lead.id, e.target.value as FollowUpStatus, lead.followUpDate)
                        }
                        disabled={!onUpdateFollowUp}
                        className="text-[11px] font-medium bg-white border border-slate-200 rounded-lg px-2 py-1 text-slate-700 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer disabled:opacity-60"
                      >
                        {FOLLOWUP_OPTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="py-3 px-3 text-[11px] text-slate-500 truncate max-w-[110px]">
                      {lead.source || 'Discovery'}
                    </td>

                    <td className="py-3 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => setExplainingLead(lead)}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold border cursor-pointer tabular-nums ${getScoreColor(
                          lead.relevanceScore
                        )}`}
                      >
                        <Award className="w-3 h-3" />
                        <span>{lead.relevanceScore !== undefined ? `${lead.relevanceScore}%` : '85%'}</span>
                      </button>
                    </td>

                    <td className="py-3 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerLead(lead);
                          setReassignTargetId(lead.clientId || activeClient?.id || '');
                        }}
                        title="Open lead details"
                        aria-label={`View details for ${lead.fullName}`}
                        className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-700 cursor-pointer"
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

      {/* Pagination */}
      <div className="p-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
        <div className="flex items-center gap-2">
          <span>Rows:</span>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setCurrentPage(1);
            }}
            className="bg-white border border-slate-200 rounded-lg px-2 py-1 text-slate-900 focus:outline-none"
          >
            {[10, 15, 25, 50, 100].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <span className="tabular-nums ml-2">
            Showing {processedLeads.length === 0 ? 0 : (currentPage - 1) * pageSize + 1}–
            {Math.min(currentPage * pageSize, processedLeads.length)} of {processedLeads.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCurrentPage((p) => Math.max(p - 1, 1))}
            disabled={currentPage === 1}
            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4 text-slate-700" />
          </button>
          <span className="px-3 font-semibold text-slate-900 tabular-nums">
            Page {currentPage} of {totalPages}
          </span>
          <button
            type="button"
            onClick={() => setCurrentPage((p) => Math.min(p + 1, totalPages))}
            disabled={currentPage >= totalPages}
            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4 text-slate-700" />
          </button>
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={showDeleteConfirm}
        title="Delete selected leads?"
        description={`This will permanently remove ${selectedIds.length} selected lead(s) from this client list.`}
        confirmLabel="Delete Leads"
        destructive
        onConfirm={handleConfirmDelete}
        onCancel={() => setShowDeleteConfirm(false)}
      />

      {/* Lead Details Drawer */}
      {drawerLead && (
        <div className="fixed inset-0 z-50 overflow-hidden flex justify-end">
          <div className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs" onClick={() => setDrawerLead(null)} />
          <div className="relative w-full max-w-lg bg-white border-l border-slate-200 h-full shadow-2xl z-10 flex flex-col overflow-y-auto">
            <div className="p-6 bg-slate-50 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold text-blue-600 uppercase tracking-wider">Lead Details</span>
                  <span className="text-slate-400">•</span>
                  <span className="font-semibold text-slate-700 tabular-nums">
                    Score {drawerLead.relevanceScore ?? 85}%
                  </span>
                </div>
                <h3 className="text-xl font-bold text-slate-900 mt-1">{drawerLead.fullName}</h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  {drawerLead.currentJobTitle} {drawerLead.companyName ? `at ${drawerLead.companyName}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerLead(null)}
                aria-label="Close lead details"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 flex-1 text-xs">
              {/* Contact Channels */}
              <div className="space-y-2.5">
                <h4 className="font-bold text-slate-500 uppercase tracking-wider text-[11px]">Contact &amp; Social Profiles</h4>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Linkedin className="w-4 h-4 text-blue-600 shrink-0" />
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 block">LinkedIn</span>
                      <span className="text-slate-500 truncate block max-w-[230px]">
                        {drawerLead.linkedInProfileUrl || 'Not listed'}
                      </span>
                    </div>
                  </div>
                  {drawerLead.linkedInProfileUrl && (
                    <a
                      href={drawerLead.linkedInProfileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 shrink-0"
                    >
                      Open
                    </a>
                  )}
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Instagram className="w-4 h-4 text-pink-600 shrink-0" />
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 block">Instagram</span>
                      <span className="text-slate-600 truncate block">
                        {drawerLead.instagramUsername
                          ? `@${drawerLead.instagramUsername}`
                          : drawerLead.instagramProfileUrl || 'Not found'}
                      </span>
                    </div>
                  </div>
                  {(drawerLead.instagramUsername || drawerLead.instagramProfileUrl) && (
                    <a
                      href={drawerLead.instagramProfileUrl || `https://www.instagram.com/${drawerLead.instagramUsername}/`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-lg bg-pink-600 text-white font-semibold hover:bg-pink-700 shrink-0"
                    >
                      Open
                    </a>
                  )}
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Mail className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 block">Business Email</span>
                      <span className="text-slate-700 font-mono truncate block">
                        {drawerLead.businessEmail || 'Not listed'}
                      </span>
                    </div>
                  </div>
                  {drawerLead.businessEmail && (
                    <a
                      href={`mailto:${drawerLead.businessEmail}`}
                      className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100"
                    >
                      Email
                    </a>
                  )}
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Phone className="w-4 h-4 text-amber-600 shrink-0" />
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-900 block">Business Phone</span>
                      <span className="text-slate-700 font-mono truncate block">
                        {drawerLead.businessPhone || 'Not listed'}
                      </span>
                    </div>
                  </div>
                  {drawerLead.businessPhone && (
                    <a
                      href={`tel:${drawerLead.businessPhone}`}
                      className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 font-semibold hover:bg-slate-100"
                    >
                      Call
                    </a>
                  )}
                </div>
              </div>

              {/* Discovery Source Info */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-slate-500 block text-[11px]">Website</span>
                  <span className="font-semibold text-slate-900 truncate block mt-0.5">
                    {drawerLead.businessWebsite || '—'}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-slate-500 block text-[11px]">Discovery Source</span>
                  <span className="font-semibold text-slate-900 truncate block mt-0.5">
                    {drawerLead.source || 'Discovery'}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-slate-500 block text-[11px]">Location</span>
                  <span className="font-semibold text-slate-900 truncate block mt-0.5 flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                    {drawerLead.location || drawerLead.businessCountry || '—'}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-slate-500 block text-[11px]">Date Added</span>
                  <span className="font-semibold text-slate-900 block mt-0.5">
                    {new Date(drawerLead.dateAdded).toLocaleDateString()}
                  </span>
                </div>
              </div>

              {/* Outreach & Follow-Up */}
              <div className="space-y-3">
                <h4 className="font-bold text-slate-500 uppercase tracking-wider text-[11px]">Outreach &amp; Follow-Up</h4>
                <div className="grid grid-cols-2 gap-1.5">
                  {STATUS_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => {
                        onUpdateStatus(drawerLead.id, opt);
                        setDrawerLead({ ...drawerLead, status: opt });
                      }}
                      className={`px-3 py-2 rounded-xl text-xs font-medium text-left border cursor-pointer ${
                        drawerLead.status === opt
                          ? 'bg-blue-600 text-white border-blue-600 font-semibold'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>

                {onUpdateFollowUp && (
                  <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="flex items-center gap-1 text-[11px] font-semibold text-slate-600 mb-1">
                        <CalendarClock className="w-3.5 h-3.5" /> Follow-Up Status
                      </label>
                      <select
                        value={drawerLead.followUpStatus || 'None'}
                        onChange={(e) => {
                          const nextStatus = e.target.value as FollowUpStatus;
                          onUpdateFollowUp(drawerLead.id, nextStatus, drawerLead.followUpDate);
                          setDrawerLead({ ...drawerLead, followUpStatus: nextStatus });
                        }}
                        className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-900"
                      >
                        {FOLLOWUP_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Follow-Up Date
                      </label>
                      <input
                        type="date"
                        value={drawerLead.followUpDate || ''}
                        onChange={(e) => {
                          const nextDate = e.target.value;
                          const nextStatus = drawerLead.followUpStatus && drawerLead.followUpStatus !== 'None'
                            ? drawerLead.followUpStatus
                            : 'Scheduled';
                          onUpdateFollowUp(drawerLead.id, nextStatus, nextDate);
                          setDrawerLead({ ...drawerLead, followUpStatus: nextStatus, followUpDate: nextDate });
                        }}
                        className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-900"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Client Reassignment */}
              {onAssignClient && clients.length > 1 && (
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                  <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    <FolderInput className="w-3.5 h-3.5 text-blue-600" /> Move to Another Client
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      value={reassignTargetId || drawerLead.clientId}
                      onChange={(e) => setReassignTargetId(e.target.value)}
                      className="flex-1 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-900"
                    >
                      {clients.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.niche || 'B2B'})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={isReassigning || !reassignTargetId || reassignTargetId === drawerLead.clientId}
                      onClick={async () => {
                        if (!reassignTargetId) return;
                        setIsReassigning(true);
                        try {
                          await onAssignClient(drawerLead.id, reassignTargetId);
                          setDrawerLead(null);
                        } finally {
                          setIsReassigning(false);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold text-xs cursor-pointer"
                    >
                      {isReassigning ? 'Moving...' : 'Move Lead'}
                    </button>
                  </div>
                </div>
              )}

              {/* Notes */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-500 uppercase tracking-wider text-[11px]">Lead Notes</h4>
                  <button
                    type="button"
                    onClick={() => handleOpenNoteModal(drawerLead)}
                    className="text-blue-600 hover:underline flex items-center gap-1 font-semibold cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" /> Edit Notes
                  </button>
                </div>
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-slate-700 leading-relaxed">
                  {drawerLead.notes || 'No notes added yet.'}
                </div>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  handleDiscoverInstagram(drawerLead);
                  setDrawerLead(null);
                }}
                className="min-h-[40px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-pink-600 hover:bg-pink-700 text-white font-semibold cursor-pointer text-xs"
              >
                <Instagram className="w-3.5 h-3.5" /> Refresh Instagram
              </button>
              <button
                type="button"
                onClick={() => setDrawerLead(null)}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer text-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Note Editing Modal */}
      {editingNoteLead && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Notes for {editingNoteLead.fullName}</h3>
            <textarea
              rows={4}
              value={noteInputValue}
              onChange={(e) => setNoteInputValue(e.target.value)}
              placeholder="Add outreach details, call outcomes, or next steps..."
              className="w-full bg-slate-50 text-slate-900 border border-slate-200 rounded-xl p-3 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingNoteLead(null)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveNote}
                className="min-h-[38px] px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
              >
                Save Notes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Score Breakdown Modal */}
      {explainingLead && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4 shadow-xl text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Lead Quality Breakdown</h3>
              <button
                type="button"
                onClick={() => setExplainingLead(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600">
              Prospect: <strong className="text-slate-900">{explainingLead.fullName}</strong>
            </p>
            {explainingLead.qualityBreakdown ? (
              <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex justify-between items-center">
                  <span className="font-bold text-slate-800">Quality Score:</span>
                  <span className="text-base font-black text-blue-600 tabular-nums">
                    {explainingLead.qualityScore ?? explainingLead.relevanceScore ?? 0} / 100 ({explainingLead.qualityBreakdown.tier})
                  </span>
                </div>
                <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
                  {[
                    { label: '1. Job Title', s: explainingLead.qualityBreakdown.jobTitleScore, m: 20, d: explainingLead.qualityBreakdown.jobTitleDetails },
                    { label: '2. Industry', s: explainingLead.qualityBreakdown.industryScore, m: 15, d: explainingLead.qualityBreakdown.industryDetails },
                    { label: '3. Company', s: explainingLead.qualityBreakdown.companyScore, m: 10, d: explainingLead.qualityBreakdown.companyDetails },
                    { label: '4. Location', s: explainingLead.qualityBreakdown.locationScore, m: 10, d: explainingLead.qualityBreakdown.locationDetails },
                    { label: '5. Email', s: explainingLead.qualityBreakdown.emailScore, m: 15, d: explainingLead.qualityBreakdown.emailDetails },
                    { label: '6. Phone', s: explainingLead.qualityBreakdown.phoneScore, m: 10, d: explainingLead.qualityBreakdown.phoneDetails },
                    { label: '7. Website', s: explainingLead.qualityBreakdown.websiteScore, m: 10, d: explainingLead.qualityBreakdown.websiteDetails },
                    { label: '8. LinkedIn', s: explainingLead.qualityBreakdown.linkedInScore, m: 5, d: explainingLead.qualityBreakdown.linkedInDetails },
                    { label: '9. Completeness', s: explainingLead.qualityBreakdown.completenessScore, m: 5, d: explainingLead.qualityBreakdown.completenessDetails }
                  ].map((row) => (
                    <div key={row.label} className="p-2.5">
                      <div className="flex justify-between text-xs font-semibold">
                        <span>{row.label}</span>
                        <span className="font-mono text-slate-700">{row.s} / {row.m} pts</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">{row.d}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                <div className="flex justify-between font-bold text-slate-900">
                  <span>Match Score</span>
                  <span className="text-blue-600 tabular-nums">{explainingLead.relevanceScore ?? 85}%</span>
                </div>
                <p className="text-slate-600 leading-relaxed">
                  {explainingLead.relevanceExplanation ||
                    'Calculated from verified job role relevance, company website activity, contact email/phone availability, and social profile presence.'}
                </p>
              </div>
            )}
            <button
              type="button"
              onClick={() => setExplainingLead(null)}
              className="w-full min-h-[40px] py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold rounded-xl cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
