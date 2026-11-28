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
  AlertTriangle
} from 'lucide-react';

interface GoogleSheetsExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  clientName: string;
  leadsToExport: LeadRecord[];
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
    initialExportMode || (leadsToExport.length > 0 ? 'selected_customized' : 'current_generated');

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
      setExportMode(initialExportMode || (leadsToExport.length > 0 ? 'selected_customized' : 'current_generated'));
      setIncludeCustomizedBatch(false);
      setExportError(null);
      setExportResult(null);
    }
  }, [isOpen, initialExportMode, leadsToExport.length]);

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

  const activeFilterResult =
    exportMode === 'current_generated' ? currentGeneratedFilter : selectedCustomizedFilter;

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
            ? `Cannot export: 0 leads generated in the current session for "${clientName}". Run a lead search first or switch to "Export Selected Customized Leads".`
            : `Cannot export: 0 leads selected or included in the customized export batch for "${clientName}". Select leads in the table first.`
        );
      }

      // Check existing OAuth token cleanly (never bypass OAuth or alter scopes)
      let token = await getPersistentGoogleToken();
      if (!token) {
        setExportStepMessage('Waiting for Google authorization...');
        const authRes = await googleSignIn();
        if (authRes) {
          token = authRes.accessToken;
          onGoogleAuthSuccess(currentUser as any, token);
        } else {
          throw new Error('Google authorization failed or was cancelled.');
        }
      }

      setExportStepMessage('Opening Google Sheets REST API connection...');
      await new Promise((r) => setTimeout(r, 250));

      setExportStepMessage('Scanning existing sheet rows to prevent duplicate records...');
      await new Promise((r) => setTimeout(r, 250));

      setExportStepMessage(`Exporting ${eligibleLeads.length} eligible lead record(s) & formatting Lead Report...`);
      const res = await exportLeadsToGoogleSheet(
        token,
        clientName,
        eligibleLeads,
        existingSpreadsheetId,
        {
          exportModeLabel:
            exportMode === 'current_generated'
              ? 'Current Generated Leads'
              : 'Selected & Customized Leads',
          filterOptions:
            exportMode === 'current_generated'
              ? {
                  mode: 'current_generated',
                  activeWorkspaceId,
                  activeClientId,
                  currentGenerationBatchId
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
        spreadsheetUrl: res.spreadsheetUrl,
        message: res.message
      });

      if (onExportSuccess && res.spreadsheetId) {
        onExportSuccess(res.spreadsheetId, res.spreadsheetUrl, res.addedCount, res.skippedDuplicatesCount);
      }
    } catch (err: any) {
      console.error('Export modal error:', err);
      const msg = err.message || '';
      if (
        msg.includes('401') ||
        msg.includes('expired') ||
        msg.includes('unauthorized') ||
        msg.includes('re-authenticate') ||
        msg.includes('revoked')
      ) {
        setCachedAccessToken(null);
      }
      setExportError(msg || 'Failed to export leads to Google Sheets.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-xl w-full overflow-hidden space-y-4">
        {/* Modal Header */}
        <div className="p-5 border-b border-gray-100 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 bg-emerald-500 text-white rounded-xl flex items-center justify-center font-bold">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-bold">Export to Google Sheets</h3>
              <p className="text-xs text-slate-300">
                Client: <span className="text-white font-semibold">{clientName}</span>
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1 rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {!exportResult && !isExporting && (
            <div className="space-y-4">
              {/* Strict Export Mode Controls */}
              <div className="space-y-2">
                <p className="text-xs font-bold text-gray-800 uppercase tracking-wider">
                  Select Export Scope (Strict Filtering Active)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setExportMode('current_generated');
                      setExportError(null);
                    }}
                    className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                      exportMode === 'current_generated'
                        ? 'border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-500/20'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                        Export Current Generated Leads
                      </span>
                    </div>
                    <p className="text-[11px] text-gray-600 mt-1">
                      Eligible: <span className="font-bold text-emerald-700">{currentGeneratedFilter.eligibleLeads.length}</span>
                    </p>
                    <p className="text-[10px] text-gray-500 mt-0.5">
                      Only newly discovered leads from this session.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setExportMode('selected_customized');
                      setExportError(null);
                    }}
                    className={`text-left p-3 rounded-xl border transition-all cursor-pointer ${
                      exportMode === 'selected_customized'
                        ? 'border-blue-500 bg-blue-50/70 ring-2 ring-blue-500/20'
                        : 'border-gray-200 bg-white hover:border-gray-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                        <CheckSquare className="w-3.5 h-3.5 text-blue-600" />
                        Export Selected Customized Leads
                      </span>
                    </div>
                    <p className="text-[11px] text-gray-600 mt-1">
                      Eligible: <span className="font-bold text-blue-700">{selectedCustomizedFilter.eligibleLeads.length}</span>
                    </p>
                    <p className="text-[10px] text-gray-500 mt-0.5">
                      Only explicitly selected or opted-in customized leads.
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
                      Include leads customized/updated in this session ({customizedLeads.length})
                    </span>
                  </label>
                )}
              </div>

              {/* Eligible Count & Section A Preview */}
              {eligibleLeads.length > 0 ? (
                <div className="bg-emerald-50 border border-emerald-200 p-4 rounded-xl space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-600" />
                      {eligibleLeads.length} Eligible Lead(s) Ready to Export
                    </p>
                    <span className="text-[10px] font-semibold bg-white text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded-full">
                      4-Section Lead Report + Leads Sheet
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2 text-center bg-white/80 p-2 rounded-lg border border-emerald-100 text-[11px]">
                    <div>
                      <span className="text-gray-500 block text-[10px]">Total New</span>
                      <span className="font-bold text-gray-900">{overviewMetrics.totalNewLeads}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block text-[10px]">Verified</span>
                      <span className="font-bold text-emerald-700">{overviewMetrics.verifiedLeads}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block text-[10px]">Needs Verify</span>
                      <span className="font-bold text-amber-700">{overviewMetrics.leadsRequiringVerification}</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block text-[10px]">Missing Contact</span>
                      <span className="font-bold text-rose-700">{overviewMetrics.missingContactDetails}</span>
                    </div>
                  </div>
                  {activeFilterResult.exclusionReasons.length > 0 && (
                    <p className="text-[10px] text-emerald-800">
                      Strict filter applied: {activeFilterResult.exclusionReasons.join(' • ')}
                    </p>
                  )}
                </div>
              ) : (
                <div className="bg-amber-50 border border-amber-200 p-4 rounded-xl space-y-1.5 text-xs text-amber-900">
                  <p className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                    0 Eligible Leads in Selected Scope
                  </p>
                  <p className="text-[11px] text-amber-800">
                    {exportMode === 'current_generated'
                      ? 'Run a search in Lead Finder to generate leads in this session, or switch to "Export Selected Customized Leads".'
                      : 'Check one or more lead rows in the Leads table (or include session-customized leads) before exporting.'}
                  </p>
                  <p className="text-[10px] text-amber-700">
                    Old CRM leads, demo/mock records, and unrelated workspace leads are strictly excluded.
                  </p>
                </div>
              )}

              <div className="text-xs space-y-1 text-gray-600 bg-gray-50 p-3 rounded-xl border border-gray-200">
                <p className="font-bold text-gray-800">Structured Report Formatting Included:</p>
                <p className="text-[10px] text-gray-500 leading-relaxed">
                  Exports a boxed 4-section <strong>Lead Report</strong> tab (A. Lead Overview, B. Business Information, C. Social Media, D. Verification) plus the full 25-column <strong>Leads</strong> tab with frozen headers, column filters, cell borders, alternating rows, clickable links, and preserved VERIFIED / FOUND_NOT_VERIFIED / NOT_FOUND statuses.
                </p>
              </div>

              {exportError && (
                <div className="p-3 bg-red-50 border border-red-200 text-xs text-red-700 rounded-xl font-medium">
                  {exportError}
                </div>
              )}

              <div className="pt-2 flex flex-col gap-3">
                <button
                  type="button"
                  disabled={eligibleLeads.length === 0}
                  onClick={handleStartExport}
                  className="w-full flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold py-3 rounded-xl transition-all shadow-md shadow-emerald-600/20 cursor-pointer"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  {isGoogleConnected
                    ? `Export ${eligibleLeads.length} Lead(s) to Google Sheets`
                    : `Connect Google & Export (${eligibleLeads.length})`}
                </button>

                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={eligibleLeads.length === 0}
                    onClick={async () => {
                      setExportError(null);
                      if (eligibleLeads.length === 0) {
                        setExportError(`Cannot download CSV: 0 eligible leads for "${clientName}".`);
                        return;
                      }
                      const m = await import('../services/sheetsExport');
                      m.exportLeadsToCsv(clientName, eligibleLeads);
                      onClose();
                    }}
                    className="flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 text-xs font-bold py-2.5 rounded-xl transition-all cursor-pointer"
                  >
                    Download CSV ({eligibleLeads.length})
                  </button>
                  <button
                    type="button"
                    disabled={eligibleLeads.length === 0}
                    onClick={async () => {
                      setExportError(null);
                      if (eligibleLeads.length === 0) {
                        setExportError(`Cannot download XLSX: 0 eligible leads for "${clientName}".`);
                        return;
                      }
                      const m = await import('../services/sheetsExport');
                      await m.exportLeadsToXlsx(clientName, eligibleLeads);
                      onClose();
                    }}
                    className="flex items-center justify-center gap-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 text-xs font-bold py-2.5 rounded-xl transition-all cursor-pointer"
                  >
                    Download XLSX ({eligibleLeads.length})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  className="mt-1 w-full text-xs font-semibold text-gray-500 hover:text-gray-800 py-1 cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Exporting Progress */}
          {isExporting && (
            <div className="py-8 text-center space-y-3">
              <Loader2 className="w-8 h-8 text-emerald-600 animate-spin mx-auto" />
              <h4 className="text-sm font-bold text-gray-900">{exportStepMessage}</h4>
              <p className="text-xs text-gray-500">Please keep this window open while writing rows...</p>
            </div>
          )}

          {/* Export Completed Result */}
          {exportResult && (
            <div className="space-y-4 text-center py-2">
              <div className="w-12 h-12 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7" />
              </div>

              <div>
                <h3 className="text-base font-bold text-gray-900">{exportResult.message}</h3>
                <p className="text-xs text-gray-500 mt-1">Google Sheet updated successfully for {clientName}.</p>
              </div>

              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200 grid grid-cols-2 gap-2 text-xs">
                <div>
                  <span className="text-[10px] text-gray-500 uppercase font-semibold block">Leads Inserted</span>
                  <span className="font-bold text-emerald-600 text-base">+{exportResult.addedCount}</span>
                </div>
                <div>
                  <span className="text-[10px] text-gray-500 uppercase font-semibold block">Duplicates Skipped</span>
                  <span className="font-bold text-amber-600 text-base">{exportResult.skippedDuplicatesCount}</span>
                </div>
              </div>

              {exportResult.sheetTabs && exportResult.sheetTabs.length > 0 && (
                <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] rounded-xl p-2.5 text-left">
                  <span className="font-bold">Verified Sheet Tabs: </span>
                  {exportResult.sheetTabs.map((t) => t.title).join(', ')}
                </div>
              )}

              {exportResult.formattingWarning && (
                <div className="bg-rose-50 border border-rose-200 text-rose-800 text-[11px] rounded-xl p-3 text-left space-y-1">
                  <p className="font-bold">Report Formatting Warning:</p>
                  <p>{exportResult.formattingWarning}</p>
                </div>
              )}

              {exportResult.validationWarnings && exportResult.validationWarnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 text-amber-800 text-[11px] rounded-xl p-3 text-left space-y-1">
                  <p className="font-bold">Data Validation Notes:</p>
                  {exportResult.validationWarnings.map((w, idx) => (
                    <p key={idx}>• {w}</p>
                  ))}
                </div>
              )}

              <div className="pt-3 flex flex-col sm:flex-row items-center justify-center gap-3">
                <a
                  href={exportResult.spreadsheetUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full sm:w-auto flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-5 py-2.5 rounded-xl transition-all"
                >
                  Open Google Sheet ↗ <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full sm:w-auto px-4 py-2.5 bg-gray-100 text-gray-700 text-xs font-bold rounded-xl hover:bg-gray-200"
                >
                  Close Window
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
