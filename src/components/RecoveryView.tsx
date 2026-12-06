import React, { useState, useEffect, useCallback } from 'react';
import {
  SupabaseDataService,
  ScanOrphanedLeadsResponse,
  RecoverOrphanedLeadsResponse
} from '../services/supabaseDataService';
import { Client } from '../types';
import {
  Search,
  RefreshCw,
  Database,
  AlertCircle,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  Users,
  X
} from 'lucide-react';

interface RecoveryProps {
  workspaceId: string;
  clientId: string;
  activeClient?: Client | null;
  clients?: Client[];
  onRecoveryComplete?: () => void;
  onClose: () => void;
}

export const RecoveryView: React.FC<RecoveryProps> = ({
  workspaceId,
  clientId,
  activeClient,
  clients = [],
  onRecoveryComplete,
  onClose
}) => {
  const [targetClientId, setTargetClientId] = useState<string>(
    activeClient?.id || clientId || clients[0]?.id || ''
  );
  const [minFollowersInput, setMinFollowersInput] = useState<string>('');
  const [maxFollowersInput, setMaxFollowersInput] = useState<string>('');
  const [isScanning, setIsScanning] = useState(false);
  const [isRecovering, setIsRecovering] = useState(false);
  const [scanResult, setScanResult] = useState<ScanOrphanedLeadsResponse | null>(null);
  const [recoveryResult, setRecoveryResult] = useState<RecoverOrphanedLeadsResponse | null>(null);
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>(
    'Scan workspace database for orphaned leads missing client associations.'
  );

  const parseFollowerBounds = () => {
    const minVal = minFollowersInput.trim() !== '' ? Number(minFollowersInput.trim()) : undefined;
    const maxVal = maxFollowersInput.trim() !== '' ? Number(maxFollowersInput.trim()) : undefined;
    if ((minVal !== undefined && (!Number.isFinite(minVal) || minVal < 0)) ||
        (maxVal !== undefined && (!Number.isFinite(maxVal) || maxVal < 0))) {
      throw new Error('Follower bounds must be valid non-negative numbers.');
    }
    if (minVal !== undefined && maxVal !== undefined && minVal > maxVal) {
      throw new Error('Minimum followers cannot exceed maximum followers.');
    }
    return {
      minInstagramFollowers: minVal,
      maxInstagramFollowers: maxVal,
      followerFilterActive: minVal !== undefined || maxVal !== undefined
    };
  };

  const handleScanDatabase = useCallback(async () => {
    if (!workspaceId) {
      setErrorMessage('No authenticated workspace selected.');
      return;
    }

    setIsScanning(true);
    setErrorMessage(null);
    setRecoveryResult(null);
    setStatusMessage('Querying Supabase leads and client_leads for orphaned records...');

    try {
      const bounds = parseFollowerBounds();
      const result = await SupabaseDataService.scanOrphanedLeads(
        workspaceId,
        targetClientId || undefined,
        bounds
      );
      setScanResult(result);

      const eligibleIds = result.orphans
        .filter((o) => o.qualified && !o.duplicateInTargetClient)
        .map((o) => o.id);
      setSelectedLeadIds(new Set(eligibleIds));

      if (result.orphanedFoundCount === 0) {
        setStatusMessage(
          `Database scan complete: all ${result.scannedTotal} workspace lead(s) are already linked in client_leads.`
        );
      } else {
        setStatusMessage(
          `Scan complete: found ${result.orphanedFoundCount} orphaned lead(s) (${result.qualifiedOrphansCount} qualified, ${result.unqualifiedOrphansCount} unqualified, ${result.duplicatesInTargetClientCount} duplicates in target client).`
        );
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to scan Supabase for orphaned leads.');
      setStatusMessage('Database scan failed.');
    } finally {
      setIsScanning(false);
    }
  }, [workspaceId, targetClientId, minFollowersInput, maxFollowersInput]);

  useEffect(() => {
    if (workspaceId) {
      handleScanDatabase();
    }
  }, [workspaceId]);

  const toggleSelectLead = (id: string) => {
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRecoverSelected = async () => {
    if (!workspaceId) {
      setErrorMessage('No authenticated workspace selected.');
      return;
    }
    if (!targetClientId) {
      setErrorMessage('Please select a target client before recovering orphaned leads.');
      return;
    }
    if (!scanResult || selectedLeadIds.size === 0) {
      setErrorMessage('No eligible qualified orphaned leads selected for recovery.');
      return;
    }

    setIsRecovering(true);
    setErrorMessage(null);
    setStatusMessage('Re-validating qualification, linking into client_leads, and verifying readback...');

    try {
      const bounds = parseFollowerBounds();
      const result = await SupabaseDataService.recoverOrphanedLeads(
        workspaceId,
        targetClientId,
        {
          leadIds: Array.from(selectedLeadIds),
          ...bounds
        }
      );
      setRecoveryResult(result);
      setStatusMessage(result.persistenceMessage);

      if (result.persistenceStatus === 'failed') {
        setErrorMessage(result.error || result.persistenceMessage);
      } else {
        if (result.readbackVerifiedCount > 0 && onRecoveryComplete) {
          onRecoveryComplete();
        }
        // Refresh scan table cleanly to reflect newly linked client_leads rows
        const refreshed = await SupabaseDataService.scanOrphanedLeads(
          workspaceId,
          targetClientId,
          bounds
        );
        setScanResult(refreshed);
        setSelectedLeadIds(
          new Set(
            refreshed.orphans
              .filter((o) => o.qualified && !o.duplicateInTargetClient)
              .map((o) => o.id)
          )
        );
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Lead recovery failed.');
      setStatusMessage('Lead recovery failed.');
    } finally {
      setIsRecovering(false);
    }
  };

  const targetClientName =
    clients.find((c) => c.id === targetClientId)?.name || activeClient?.name || 'Selected Client';

  const orphans = scanResult?.orphans || [];

  return (
    <div className="bg-white rounded-3xl shadow-2xl max-w-3xl w-full border border-gray-200 overflow-hidden flex flex-col max-h-[90vh]">
      {/* Header */}
      <div className="bg-slate-900 p-5 text-white flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-blue-400" />
            <h2 className="text-lg font-bold">Server-Side Orphaned Lead Recovery</h2>
          </div>
          <p className="text-slate-400 text-xs mt-1">
            Scans authenticated workspace rows in Supabase <code className="text-slate-200">public.leads</code> missing a <code className="text-slate-200">client_leads</code> link, enforces strict qualification, links to your selected client, and verifies via database readback.
          </p>
        </div>
        <button
          onClick={onClose}
          className="text-slate-400 hover:text-white p-1 rounded-lg transition-colors"
          aria-label="Close recovery modal"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Body */}
      <div className="p-6 space-y-5 overflow-y-auto flex-1">
        {/* Controls */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
          <div>
            <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
              Target CRM Client
            </label>
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-slate-400 shrink-0" />
              <select
                value={targetClientId}
                onChange={(e) => setTargetClientId(e.target.value)}
                className="w-full bg-white border border-gray-300 rounded-xl px-2.5 py-2 text-xs font-semibold text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
              >
                <option value="" disabled>
                  -- Select Target Client --
                </option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.niche || 'B2B'})
                  </option>
                ))}
                {!clients.some((c) => c.id === targetClientId) && targetClientId && activeClient && (
                  <option value={activeClient.id}>{activeClient.name}</option>
                )}
              </select>
            </div>
          </div>

          <div>
            <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
              Min IG Followers (Optional)
            </label>
            <input
              type="number"
              min={0}
              value={minFollowersInput}
              onChange={(e) => setMinFollowersInput(e.target.value)}
              placeholder="e.g. 500"
              className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2 text-xs font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
            />
          </div>

          <div className="flex flex-col justify-between">
            <label className="text-[10px] font-bold text-slate-500 uppercase block mb-1">
              Max IG Followers (Optional)
            </label>
            <div className="flex gap-2">
              <input
                type="number"
                min={0}
                value={maxFollowersInput}
                onChange={(e) => setMaxFollowersInput(e.target.value)}
                placeholder="e.g. 2000"
                className="flex-1 bg-white border border-gray-300 rounded-xl px-3 py-2 text-xs font-medium text-gray-800 focus:ring-2 focus:ring-blue-500 outline-none"
              />
              <button
                onClick={handleScanDatabase}
                disabled={isScanning || isRecovering}
                className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 shrink-0"
              >
                {isScanning ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                Rescan DB
              </button>
            </div>
          </div>
        </div>

        {/* Status / Error Banner */}
        <div
          className={`rounded-2xl border p-4 flex items-start gap-3 ${
            errorMessage
              ? 'bg-rose-50 border-rose-200 text-rose-900'
              : recoveryResult?.persistenceStatus === 'confirmed' && recoveryResult.readbackVerifiedCount > 0
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : recoveryResult?.persistenceStatus === 'partial'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}
        >
          {errorMessage ? (
            <XCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          ) : recoveryResult?.persistenceStatus === 'confirmed' && recoveryResult.readbackVerifiedCount > 0 ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 text-xs space-y-1">
            <p className="font-bold">{statusMessage}</p>
            {errorMessage && <p className="text-rose-800">{errorMessage}</p>}
          </div>
        </div>

        {/* Scan Telemetry */}
        {scanResult && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center">
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <p className="text-[10px] font-bold text-slate-500 uppercase">Workspace Leads</p>
              <p className="text-lg font-bold text-slate-900">{scanResult.scannedTotal}</p>
            </div>
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
              <p className="text-[10px] font-bold text-slate-500 uppercase">Already Linked</p>
              <p className="text-lg font-bold text-slate-700">{scanResult.alreadyLinkedCount}</p>
            </div>
            <div className="p-3 bg-amber-50 rounded-xl border border-amber-200">
              <p className="text-[10px] font-bold text-amber-700 uppercase">Orphaned Found</p>
              <p className="text-lg font-bold text-amber-800">{scanResult.orphanedFoundCount}</p>
            </div>
            <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200">
              <p className="text-[10px] font-bold text-emerald-700 uppercase">Qualified Eligible</p>
              <p className="text-lg font-bold text-emerald-700">{scanResult.qualifiedOrphansCount}</p>
            </div>
            <div className="p-3 bg-orange-50 rounded-xl border border-orange-200">
              <p className="text-[10px] font-bold text-orange-700 uppercase">Unqualified / Skipped</p>
              <p className="text-lg font-bold text-orange-700">{scanResult.unqualifiedOrphansCount}</p>
            </div>
          </div>
        )}

        {/* Recovery Result Readback Counters */}
        {recoveryResult && (
          <div className="bg-white border border-gray-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-gray-800">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              Last Recovery Execution Summary ({targetClientName})
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-center text-xs">
              <div className="p-2 rounded-lg bg-indigo-50 border border-indigo-200">
                <p className="text-[10px] font-bold text-indigo-700 uppercase">Qualified</p>
                <p className="text-base font-bold text-indigo-800">{recoveryResult.qualifiedCandidatesCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-teal-50 border border-teal-200">
                <p className="text-[10px] font-bold text-teal-700 uppercase">Linked Client Leads</p>
                <p className="text-base font-bold text-teal-800">{recoveryResult.linkedClientLeadsCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200">
                <p className="text-[10px] font-bold text-emerald-700 uppercase">Readback Verified</p>
                <p className="text-base font-bold text-emerald-800">{recoveryResult.readbackVerifiedCount}</p>
              </div>
              <div className="p-2 rounded-lg bg-amber-50 border border-amber-200">
                <p className="text-[10px] font-bold text-amber-700 uppercase">Duplicates</p>
                <p className="text-base font-bold text-amber-800">{recoveryResult.duplicatesSkipped}</p>
              </div>
              <div className="p-2 rounded-lg bg-orange-50 border border-orange-200">
                <p className="text-[10px] font-bold text-orange-700 uppercase">Rejected</p>
                <p className="text-base font-bold text-orange-800">{recoveryResult.skippedUnqualifiedCount}</p>
              </div>
              <div className={`p-2 rounded-lg border ${recoveryResult.dbInsertFailures > 0 ? 'bg-rose-50 border-rose-200' : 'bg-gray-50 border-gray-200'}`}>
                <p className={`text-[10px] font-bold uppercase ${recoveryResult.dbInsertFailures > 0 ? 'text-rose-700' : 'text-gray-500'}`}>DB Failures</p>
                <p className={`text-base font-bold ${recoveryResult.dbInsertFailures > 0 ? 'text-rose-700' : 'text-gray-700'}`}>{recoveryResult.dbInsertFailures}</p>
              </div>
            </div>

            {recoveryResult.failures.length > 0 && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
                <p className="font-bold">Failure Details:</p>
                {recoveryResult.failures.slice(0, 5).map((f, idx) => (
                  <p key={`${f.leadName}-${idx}`}>• {f.leadName}: {f.error}</p>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Orphaned Leads Table */}
        {orphans.length > 0 && (
          <div className="border border-gray-200 rounded-2xl overflow-hidden">
            <div className="bg-gray-50 px-4 py-2.5 border-b border-gray-200 flex items-center justify-between text-xs font-bold text-gray-700">
              <span>Orphaned Records in Supabase ({orphans.length})</span>
              <span className="text-[11px] font-medium text-gray-500">
                Selected: {selectedLeadIds.size}
              </span>
            </div>
            <div className="max-h-60 overflow-y-auto divide-y divide-gray-100">
              {orphans.map((orphan) => {
                const selectable = orphan.qualified && !orphan.duplicateInTargetClient;
                return (
                  <div
                    key={orphan.id}
                    className={`px-4 py-3 flex items-start justify-between gap-3 text-xs ${
                      selectable ? 'bg-white' : 'bg-gray-50/80'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedLeadIds.has(orphan.id)}
                        disabled={!selectable}
                        onChange={() => toggleSelectLead(orphan.id)}
                        className="mt-1 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                      />
                      <div className="min-w-0">
                        <p className="font-bold text-gray-900 truncate">{orphan.companyName}</p>
                        <p className="text-[11px] text-gray-500 truncate">
                          {orphan.businessEmail || 'No email'} • {orphan.businessPhone || 'No phone'} • {orphan.businessWebsite || 'No website'}
                        </p>
                        {orphan.instagramUsername && (
                          <p className="text-[11px] text-indigo-600">
                            @{orphan.instagramUsername}{' '}
                            {orphan.instagramFollowers !== null && orphan.instagramFollowers !== undefined
                              ? `(${orphan.instagramFollowers.toLocaleString()} followers)`
                              : '(followers unverified)'}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      {!orphan.qualified ? (
                        <span className="inline-block px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-semibold text-[10px]">
                          Rejected: {orphan.rejectionReason}
                        </span>
                      ) : orphan.duplicateInTargetClient ? (
                        <span className="inline-block px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-semibold text-[10px]">
                          Duplicate in Client
                        </span>
                      ) : (
                        <span className="inline-block px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold text-[10px]">
                          Qualified Ready
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="p-5 bg-gray-50 border-t border-gray-200 flex flex-col sm:flex-row items-center justify-between gap-3">
        <button
          onClick={onClose}
          className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-gray-300 bg-white hover:bg-gray-100 text-gray-700 font-semibold text-xs transition-colors"
        >
          Close
        </button>

        <button
          onClick={handleRecoverSelected}
          disabled={isRecovering || isScanning || !targetClientId || selectedLeadIds.size === 0}
          className="w-full sm:w-auto flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-5 py-2.5 rounded-xl font-bold text-xs shadow-sm transition-all"
        >
          {isRecovering ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
          Recover & Verify {selectedLeadIds.size} Qualified Lead(s) to {targetClientName}
        </button>
      </div>
    </div>
  );
};
