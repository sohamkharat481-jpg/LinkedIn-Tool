import React, { useEffect, useMemo, useState } from 'react';
import { User } from '@supabase/supabase-js';
import { ExportSelectionMode, LeadRecord } from '../types';
import {
  computeLeadOverviewMetrics,
  exportLeadsToGoogleSheet,
  validateLeadsForExport
} from '../services/sheetsExport';
import { filterEligibleLeadsForExport } from '../services/sheetsExportFilter';
import { googleSignIn, getPersistentGoogleToken, setCachedAccessToken } from '../services/auth';
import {
  FileSpreadsheet,
  Loader2,
  CheckCircle2,
  ExternalLink,
  X,
  ShieldCheck,
  Sparkles,
  CheckSquare,
  AlertTriangle,
  Users
} from 'lucide-react';
import { formatUserFriendlyError } from '../utils/errorMessages';

interface GoogleSheetsExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  clientName: string;
  leadsToExport: LeadRecord[];
  allClientLeads?: LeadRecord[];
  currentGeneratedLeads?: LeadRecord[];
  currentGenerationBatchId?: string | null;
  customizedLeads?: LeadRecord[];
  initialExportMode?: ExportSelectionMode;
  activeWorkspaceId?: string;
  activeClientId?: string;
  currentUser: User | null;
  onGoogleAuthSuccess: (user: User, token: string) => void;
  existingSpreadsheetId?: string;
  onExportSuccess?: (spreadsheetId: string, spreadsheetUrl: string, addedCount: number, skippedCount: number) => void;
  isGoogleConnected?: boolean;
}

export const GoogleSheetsExportModal: React.FC<GoogleSheetsExportModalProps> = ({
  isOpen,
  onClose,
  clientName,
  leadsToExport,
  allClientLeads = [],
  currentGeneratedLeads = [],
  currentGenerationBatchId = null,
  customizedLeads = [],
  initialExportMode,
  activeWorkspaceId,
  activeClientId,
  currentUser,
  onGoogleAuthSuccess,
  existingSpreadsheetId,
  onExportSuccess,
  isGoogleConnected
}) => {
  const defaultMode: ExportSelectionMode =
    initialExportMode ||
    (leadsToExport.length > 0
      ? 'selected_customized'
      : currentGeneratedLeads.length > 0
        ? 'current_generated'
        : 'complete_client');

  const [exportMode, setExportMode] = useState<ExportSelectionMode>(defaultMode);
  const [includeCustomizedBatch, setIncludeCustomizedBatch] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportStepMessage, setExportStepMessage] = useState('');
  const [exportResult, setExportResult] = useState<{
    addedCount: number;
    skippedDuplicatesCount: number;
    skippedInvalidCount?: number;
    validationWarnings?: string[];
    formattingApplied?: boolean;
    formattingWarning?: string;
    sheetTabs?: Array<{ sheetId: number; title: string }>;
    spreadsheetUrl: string;
    message: string;
  } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setExportMode(
        initialExportMode ||
          (leadsToExport.length > 0
            ? 'selected_customized'
            : currentGeneratedLeads.length > 0
              ? 'current_generated'
              : 'complete_client')
      );
      setIncludeCustomizedBatch(false);
      setExportError(null);
      setExportResult(null);
    }
  }, [isOpen, initialExportMode, leadsToExport.length, currentGeneratedLeads.length]);

  const selectedIdsSet = useMemo(
    () => new Set(leadsToExport.map((l) => l.id).filter(Boolean)),
    [leadsToExport]
  );

  const customizedIdsSet = useMemo(
    () => new Set(customizedLeads.map((l) => l.id).filter(Boolean)),
    [customizedLeads]
  );

  const currentGeneratedFilter = useMemo(() => {
    return filterEligibleLeadsForExport({
      leads: currentGeneratedLeads,
      mode: 'current_generated',
      activeWorkspaceId,
      activeClientId,
      currentGenerationBatchId
    });
  }, [currentGeneratedLeads, activeWorkspaceId, activeClientId, currentGenerationBatchId]);

  const selectedCustomizedPool = useMemo(() => {
    const map = new Map<string, LeadRecord>();
    for (const l of leadsToExport) {
      map.set(l.id || `${l.fullName}|${l.profileUrl}`, l);
    }
    for (const l of customizedLeads) {
      const key = l.id || `${l.fullName}|${l.profileUrl}`;
      if (!map.has(key)) map.set(key, l);
    }
    return Array.from(map.values());
  }, [leadsToExport, customizedLeads]);

  const selectedCustomizedFilter = useMemo(() => {
    return filterEligibleLeadsForExport({
      leads: selectedCustomizedPool,
      mode: 'selected_customized',
      activeWorkspaceId,
      activeClientId,
      selectedLeadIds: selectedIdsSet,
      includeCustomizedBatch,
      customizedBatchIds: customizedIdsSet
    });
  }, [
    selectedCustomizedPool,
    activeWorkspaceId,
    activeClientId,
    selectedIdsSet,
    includeCustomizedBatch,
    customizedIdsSet
  ]);

  const completeClientFilter = useMemo(() => {
    const pool = allClientLeads.length > 0 ? allClientLeads : leadsToExport;
    return filterEligibleLeadsForExport({
      leads: pool,
      mode: 'complete_client',
      activeWorkspaceId,
      activeClientId
    });
  }, [allClientLeads, leadsToExport, activeWorkspaceId, activeClientId]);

  const activeFilterResult =
    exportMode === 'current_generated'
      ? currentGeneratedFilter
      : exportMode === 'complete_client'
        ? completeClientFilter
        : selectedCustomizedFilter;

  const activeValidation = useMemo(
    () => validateLeadsForExport(activeFilterResult.eligibleLeads),
    [activeFilterResult.eligibleLeads]
  );

  const eligibleLeads = activeValidation.validLeads;
  const overviewMetrics = useMemo(() => computeLeadOverviewMetrics(eligibleLeads), [eligibleLeads]);

  if (!isOpen) return null;

  const handleStartExport = async () => {
    setIsExporting(true);
    setExportError(null);
    setExportResult(null);

    try {
      if (eligibleLeads.length === 0) {
        throw new Error(
          exportMode === 'current_generated'
            ? `No newly discovered leads in this session for "${clientName}". Run a search first or choose Complete Client List.`
            : exportMode === 'complete_client'
              ? `No saved leads found for "${clientName}" yet.`
              : `No leads are selected for "${clientName}". Check one or more leads in the table first.`
        );
      }

      let token = await getPersistentGoogleToken();
      if (!token) {
        setExportStepMessage('Waiting for Google account authorization...');
        const authRes = await googleSignIn();
        if (authRes) {
          token = authRes.accessToken;
          onGoogleAuthSuccess(currentUser as any, token);
        } else {
          throw new Error('Google authorization was cancelled.');
        }
      }

      setExportStepMessage('Connecting to Google Sheets...');
      await new Promise((r) => setTimeout(r, 200));

      setExportStepMessage('Checking existing rows to skip duplicates...');
      await new Promise((r) => setTimeout(r, 200));

      setExportStepMessage(`Exporting ${eligibleLeads.length} lead(s) and formatting report...`);
      const res = await exportLeadsToGoogleSheet(
        token,
        clientName,
        eligibleLeads,
        existingSpreadsheetId,
        {
          exportModeLabel:
            exportMode === 'current_generated'
              ? 'Current Generated Leads'
              : exportMode === 'complete_client'
                ? 'Complete Client Lead List'
                : 'Selected & Customized Leads',
          filterOptions:
            exportMode === 'current_generated'
              ? {
                  mode: 'current_generated',
                  activeWorkspaceId,
                  activeClientId,
                  currentGenerationBatchId
                }
              : exportMode === 'complete_client'
                ? {
                    mode: 'complete_client',
                    activeWorkspaceId,
                    activeClientId
                  }
                : {
                    mode: 'selected_customized',
                    activeWorkspaceId,
                    activeClientId,
                    selectedLeadIds: selectedIdsSet,
                    includeCustomizedBatch,
                    customizedBatchIds: customizedIdsSet
                  }
        }
      );

      if (!res.success) {
        throw new Error(res.message || 'Google Sheets export failed.');
      }

      setExportResult({
        addedCount: res.addedCount,
        skippedDuplicatesCount: res.skippedDuplicatesCount,
        skippedInvalidCount: res.skippedInvalidCount,
        validationWarnings: res.validationWarnings,
        sheetTabs: res.sheetTabs,
        spreadsheetUrl: res.spreadsheetUrl,
        message: res.message
      });

      if (onExportSuccess && res.spreadsheetId) {
        onExportSuccess(res.spreadsheetId, res.spreadsheetUrl, res.addedCount, res.skippedDuplicatesCount);
      }
    } catch (err: any) {
      const msg = err?.message || '';
      if (
        msg.includes('401') ||
        msg.includes('expired') ||
        msg.includes('unauthorized') ||
        msg.includes('re-authenticate') ||
        msg.includes('revoked')
      ) {
        setCachedAccessToken(null);
      }
      setExportError(formatUserFriendlyError(err, 'Could not export leads to Google Sheets.'));
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full overflow-hidden my-auto">
        {/* Clean Light SaaS Modal Header */}
        <div className="p-5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-emerald-600 text-white rounded-xl flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
            <div>
              <h3 id="export-modal-title" className="text-base font-bold text-slate-900">
                Export Leads
              </h3>
              <p className="text-xs text-slate-500">
                Client campaign: <span className="text-slate-900 font-semibold">{clientName}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {!exportResult && !isExporting && (
            <div className="space-y-4">
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-700 uppercase tracking-wider">
                  Choose which leads to export
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExportMode('current_generated');
                      setExportError(null);
                    }}
                    className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                      exportMode === 'current_generated'
                        ? 'border-emerald-600 bg-emerald-50/70 ring-1 ring-emerald-600'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      Current Session
                    </span>
                    <p className="text-xs text-slate-600 mt-1 tabular-nums">
                      Ready: <span className="font-bold text-emerald-700">{currentGeneratedFilter.eligibleLeads.length}</span>
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Leads discovered in this search session.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setExportMode('selected_customized');
                      setExportError(null);
                    }}
                    className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                      exportMode === 'selected_customized'
                        ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <CheckSquare className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      Selected Leads
                    </span>
                    <p className="text-xs text-slate-600 mt-1 tabular-nums">
                      Ready: <span className="font-bold text-blue-700">{selectedCustomizedFilter.eligibleLeads.length}</span>
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Only checked rows or updated leads.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setExportMode('complete_client');
                      setExportError(null);
                    }}
                    className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                      exportMode === 'complete_client'
                        ? 'border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      Complete Client List
                    </span>
                    <p className="text-xs text-slate-600 mt-1 tabular-nums">
                      Ready: <span className="font-bold text-indigo-700">{completeClientFilter.eligibleLeads.length}</span>
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      All saved leads for {clientName}.
                    </p>
                  </button>
                </div>

                {exportMode === 'selected_customized' && customizedLeads.length > 0 && (
                  <label className="flex items-center gap-2 p-2.5 rounded-xl bg-blue-50/60 border border-blue-200 text-xs text-blue-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeCustomizedBatch}
                      onChange={(e) => setIncludeCustomizedBatch(e.target.checked)}
                      className="rounded border-blue-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span>
                      Include leads edited in this session ({customizedLeads.length})
                    </span>
                  </label>
                )}
              </div>

              {eligibleLeads.length > 0 ? (
                <div className="bg-emerald-50 border border-emerald-200 p-4 rounded-xl space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-xs font-bold text-emerald-900 flex items-center gap-1.5 tabular-nums">
                      <ShieldCheck className="w-4 h-4 text-emerald-600" />
                      {eligibleLeads.length} Lead(s) Ready to Export
                    </p>
                    <span className="text-[11px] font-medium text-emerald-800">
                      Includes Instagram handles & contact status
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2 text-center bg-white/85 p-2.5 rounded-lg border border-emerald-100 text-[11px] tabular-nums">
                    <div>
                      <span className="text-slate-500 block text-[10px]">Total Ready</span>
                      <span className="font-bold text-slate-900">{overviewMetrics.totalNewLeads}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-[10px]">Verified</span>
                      <span className="font-bold text-emerald-700">{overviewMetrics.verifiedLeads}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-[10px]">Needs Verify</span>
                      <span className="font-bold text-amber-700">{overviewMetrics.leadsRequiringVerification}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-[10px]">Missing Contact</span>
                      <span className="font-bold text-rose-700">{overviewMetrics.missingContactDetails}</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-amber-50 border border-amber-200 p-4 rounded-xl space-y-1.5 text-xs text-amber-900">
                  <p className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    No Eligible Leads in Selected Scope
                  </p>
                  <p className="text-[11px] text-amber-800">
                    {exportMode === 'current_generated'
                      ? 'Run a search in Lead Finder first, or choose "Complete Client List" to export previously saved leads.'
                      : exportMode === 'complete_client'
                        ? `Save leads to "${clientName}" before exporting this client list.`
                        : 'Select one or more rows in the Leads table, or switch to "Complete Client List".'}
                  </p>
                </div>
              )}

              <div className="text-xs space-y-1 text-slate-600 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <p className="font-semibold text-slate-800">What gets exported:</p>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Google Sheets exports include a formatted <strong>Lead Report</strong> summary and full <strong>Leads</strong> tab with company, job title, email, phone, website, LinkedIn URL, Instagram username & profile URL, and verification statuses. Duplicates are automatically skipped.
                </p>
              </div>

              {exportError && (
                <div className="p-3 bg-red-50 border border-red-200 text-xs text-red-700 rounded-xl font-medium">
                  {exportError}
                </div>
              )}

              <div className="pt-1 flex flex-col gap-2.5">
                <button
                  type="button"
                  disabled={eligibleLeads.length === 0}
                  onClick={handleStartExport}
                  className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold py-2.5 rounded-xl transition-colors cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  {isGoogleConnected
                    ? `Export ${eligibleLeads.length} Lead(s) to Google Sheets`
                    : `Connect Google & Export (${eligibleLeads.length})`}
                </button>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={eligibleLeads.length === 0}
                    onClick={async () => {
                      setExportError(null);
                      const m = await import('../services/sheetsExport');
                      m.exportLeadsToCsv(clientName, eligibleLeads);
                      onClose();
                    }}
                    className="min-h-[40px] flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 text-xs font-semibold py-2 rounded-xl transition-colors cursor-pointer"
                  >
                    Download CSV ({eligibleLeads.length})
                  </button>
                  <button
                    type="button"
                    disabled={eligibleLeads.length === 0}
                    onClick={async () => {
                      setExportError(null);
                      const m = await import('../services/sheetsExport');
                      await m.exportLeadsToXlsx(clientName, eligibleLeads);
                      onClose();
                    }}
                    className="min-h-[40px] flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 text-xs font-semibold py-2 rounded-xl transition-colors cursor-pointer"
                  >
                    Download Excel ({eligibleLeads.length})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  className="w-full text-xs font-medium text-slate-500 hover:text-slate-800 py-1.5 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {isExporting && (
            <div className="py-10 text-center space-y-3">
              <Loader2 className="w-8 h-8 text-emerald-600 animate-spin mx-auto" />
              <h4 className="text-sm font-bold text-slate-900">{exportStepMessage}</h4>
              <p className="text-xs text-slate-500">Keep this dialog open until export completes.</p>
            </div>
          )}

          {exportResult && (
            <div className="space-y-4 text-center py-2">
              <div className="w-12 h-12 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7" />
              </div>

              <div>
                <h3 className="text-base font-bold text-slate-900">{exportResult.message}</h3>
                <p className="text-xs text-slate-500 mt-1">Google Sheet updated for {clientName}.</p>
              </div>

              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200 grid grid-cols-2 gap-2 text-xs tabular-nums">
                <div>
                  <span className="text-[11px] text-slate-500 uppercase font-semibold block">Leads Inserted</span>
                  <span className="font-bold text-emerald-600 text-base">+{exportResult.addedCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 uppercase font-semibold block">Duplicates Skipped</span>
                  <span className="font-bold text-amber-600 text-base">{exportResult.skippedDuplicatesCount}</span>
                </div>
              </div>

              {exportResult.sheetTabs && exportResult.sheetTabs.length > 0 && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl p-2.5 text-left">
                  <span className="font-semibold">Sheet Tabs: </span>
                  {exportResult.sheetTabs.map((t) => t.title).join(', ')}
                </div>
              )}

              {exportResult.validationWarnings && exportResult.validationWarnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-xl p-3 text-left space-y-1">
                  <p className="font-semibold">Validation Notes:</p>
                  {exportResult.validationWarnings.map((w, idx) => (
                    <p key={idx}>• {w}</p>
                  ))}
                </div>
              )}

              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
                <a
                  href={exportResult.spreadsheetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full sm:w-auto min-h-[42px] flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-5 py-2.5 rounded-xl transition-colors"
                >
                  Open Google Sheet <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full sm:w-auto min-h-[42px] px-4 py-2.5 bg-slate-100 text-slate-700 text-xs font-semibold rounded-xl hover:bg-slate-200 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
