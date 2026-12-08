import React, { useState, useEffect } from 'react';
import {
  Client,
  ExportSelectionMode,
  FollowUpStatus,
  InstagramVerificationStatus,
  LeadRecord,
  LeadStatus,
  SearchHistoryRecord
} from '../types';
import {
  Plus,
  Edit2,
  Trash2,
  FolderOpen,
  Users,
  Search,
  X,
  FileSpreadsheet,
  AlertCircle,
  Building2,
  CheckCircle2,
  Download,
  History,
  Calendar
} from 'lucide-react';
import { LeadsTableView } from './LeadsTableView';
import { exportLeadsToCsv } from '../services/sheetsExport';
import { ConfirmModal } from './ToastBanner';
import { formatUserFriendlyError } from '../utils/errorMessages';

interface ClientManagementViewProps {
  clients: Client[];
  activeWorkspaceId: string;
  activeClient: Client | null;
  onSelectClient: (clientId: string) => void;
  onCreateClient: (name: string, niche: string, notes: string) => Promise<void> | void;
  onUpdateClient: (clientId: string, updates: { name?: string; niche?: string; notes?: string }) => Promise<void> | void;
  onDeleteClient: (clientId: string) => Promise<void> | void;
  getLeadsForClient: (clientId: string) => LeadRecord[];
  getSearchesForClient: (clientId: string) => SearchHistoryRecord[];
  onUpdateLeadStatus: (leadId: string, status: LeadStatus) => void;
  onUpdateLeadNotes: (leadId: string, notes: string) => void;
  onAssignLeadClient?: (leadId: string, targetClientId: string) => Promise<void> | void;
  onUpdateLeadFollowUp?: (
    leadId: string,
    followUpStatus: FollowUpStatus,
    followUpDate?: string
  ) => Promise<void> | void;
  onUpdateLeadInstagram?: (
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
  onExportToSheets: (
    leadsToExport: LeadRecord[],
    clientName: string,
    clientId?: string,
    initialMode?: ExportSelectionMode
  ) => void;
  isGoogleConnected: boolean;
  supabaseError?: string | null;
  isLoading?: boolean;
  onRetry?: () => void;
}

export const ClientManagementView: React.FC<ClientManagementViewProps> = ({
  clients,
  activeWorkspaceId,
  activeClient,
  onSelectClient,
  onCreateClient,
  onUpdateClient,
  onDeleteClient,
  getLeadsForClient,
  getSearchesForClient,
  onUpdateLeadStatus,
  onUpdateLeadNotes,
  onAssignLeadClient,
  onUpdateLeadFollowUp,
  onUpdateLeadInstagram,
  onBatchEnrichLeads,
  onDeleteLeads,
  onExportToSheets,
  isGoogleConnected,
  supabaseError,
  isLoading,
  onRetry
}) => {
  const [selectedDetailClient, setSelectedDetailClient] = useState<Client | null>(activeClient);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<'leads' | 'activity'>('leads');

  useEffect(() => {
    if (activeClient) {
      setSelectedDetailClient(activeClient);
    } else if (clients.length > 0 && !selectedDetailClient) {
      setSelectedDetailClient(clients[0]);
    }
  }, [activeClient?.id, clients]);

  const activeOrSelectedClient = (Array.isArray(clients) && clients.length > 0)
    ? ((selectedDetailClient ? clients.find((c) => c.id === selectedDetailClient.id) || selectedDetailClient : activeClient) || clients[0] || null)
    : null;

  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [deletingClientId, setDeletingClientId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [nameInput, setNameInput] = useState('');
  const [nicheInput, setNicheInput] = useState('');
  const [notesInput, setNotesInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleOpenCreateModal = () => {
    setNameInput('');
    setNicheInput('');
    setNotesInput('');
    setFormError(null);
    setIsCreateModalOpen(true);
  };

  const handleOpenEditModal = (client: Client, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingClient(client);
    setNameInput(client.name);
    setNicheInput(client.niche);
    setNotesInput(client.notes);
    setFormError(null);
  };

  const handleSaveClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (!nameInput.trim()) {
      setFormError('Client name is required.');
      return;
    }
    if (!nicheInput.trim()) {
      setFormError('Business / Niche is required.');
      return;
    }
    if (!activeWorkspaceId) {
      setFormError('Please select or create a workspace before adding clients.');
      return;
    }

    setIsSubmitting(true);
    setFormError(null);

    try {
      if (editingClient) {
        await onUpdateClient(editingClient.id, {
          name: nameInput.trim(),
          niche: nicheInput.trim(),
          notes: notesInput.trim()
        });
        setEditingClient(null);
      } else {
        await onCreateClient(nameInput.trim(), nicheInput.trim(), notesInput.trim());
        setIsCreateModalOpen(false);
        setNameInput('');
        setNicheInput('');
        setNotesInput('');
      }
    } catch (err: any) {
      setFormError(formatUserFriendlyError(err, 'Could not save client details. Please try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingClientId) return;
    setIsDeleting(true);
    try {
      await onDeleteClient(deletingClientId);
      if (selectedDetailClient?.id === deletingClientId) {
        setSelectedDetailClient(null);
      }
    } catch (err) {
      console.error('Failed to delete client:', err);
    } finally {
      setIsDeleting(false);
      setDeletingClientId(null);
    }
  };

  const currentLeads = activeOrSelectedClient ? getLeadsForClient(activeOrSelectedClient.id) : [];
  const currentSearches = activeOrSelectedClient ? getSearchesForClient(activeOrSelectedClient.id) : [];

  return (
    <div className="space-y-6">
      {/* Top Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Clients & Lead Campaigns</h1>
          <p className="text-sm text-slate-500 mt-1">
            Organize prospects into dedicated client lists inside your active workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={handleOpenCreateModal}
          disabled={!activeWorkspaceId}
          className="min-h-[44px] inline-flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold px-4 py-2.5 rounded-xl transition-colors cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" /> New Client
        </button>
      </div>

      {/* Workspace warning */}
      {!activeWorkspaceId && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-center gap-3 text-amber-800 text-xs">
          <Building2 className="w-5 h-5 text-amber-600 shrink-0" />
          <div>
            <span className="font-semibold">No active workspace selected.</span> Please select or create a workspace from the top bar before creating clients.
          </div>
        </div>
      )}

      {/* Error banner */}
      {supabaseError && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-center justify-between gap-3 text-red-800 text-xs">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{formatUserFriendlyError(supabaseError, supabaseError)}</span>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="px-3 py-1.5 bg-red-100 hover:bg-red-200 text-red-800 font-semibold rounded-lg shrink-0 transition-colors cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Loading indicator */}
      {isLoading && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex items-center gap-3 text-blue-800 text-xs">
          <div className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <span>Refreshing client directory...</span>
        </div>
      )}

      {/* Empty State or Client Cards */}
      {clients.length === 0 && !isLoading ? (
        <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-12 text-center">
          <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center mx-auto mb-3">
            <Users className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-slate-900">No clients yet</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto mt-1 mb-5">
            Create your first client or campaign folder to organize leads, add follow-up notes, and export clean client reports.
          </p>
          <button
            type="button"
            onClick={handleOpenCreateModal}
            disabled={!activeWorkspaceId}
            className="min-h-[44px] inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2.5 rounded-xl transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Create First Client
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {clients.map((client) => {
            const isSelected = activeOrSelectedClient?.id === client.id;
            const isActive = activeClient?.id === client.id;
            const leads = getLeadsForClient(client.id);
            const searches = getSearchesForClient(client.id);

            return (
              <div
                key={client.id}
                onClick={() => {
                  setSelectedDetailClient(client);
                  onSelectClient(client.id);
                }}
                className={`p-5 rounded-2xl border transition-all cursor-pointer bg-white relative ${
                  isSelected
                    ? 'border-blue-600 ring-2 ring-blue-500/15'
                    : 'border-slate-200 hover:border-blue-300'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-base font-bold text-slate-900 truncate">{client.name}</h3>
                      {isActive && (
                        <span className="text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md">
                          Active
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-xs font-medium text-slate-600 truncate">
                      {client.niche || 'General B2B'}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => handleOpenEditModal(client, e)}
                      className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                      title="Edit client"
                      aria-label={`Edit ${client.name}`}
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeletingClientId(client.id);
                      }}
                      className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                      title="Delete client"
                      aria-label={`Delete ${client.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {client.notes && (
                  <p className="text-xs text-slate-600 mt-3 line-clamp-2 bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                    {client.notes}
                  </p>
                )}

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 tabular-nums">
                  <span className="font-semibold text-slate-900">{leads.length} leads</span>
                  <span>{searches.length} searches</span>
                  <span className="text-blue-600 font-semibold flex items-center gap-1">
                    Open <FolderOpen className="w-3.5 h-3.5" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected Client Detailed Workstation */}
      {activeOrSelectedClient ? (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden mt-6">
          {/* Light SaaS Client Header */}
          <div className="p-5 sm:p-6 border-b border-slate-200 bg-slate-50 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-blue-700 uppercase tracking-wider">
                  Client Campaign
                </span>
                <span className="text-slate-300">•</span>
                <span className="text-xs text-slate-500">{activeOrSelectedClient.niche}</span>
                {isGoogleConnected && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                    <CheckCircle2 className="w-3 h-3" /> Sheets Connected
                  </span>
                )}
              </div>
              <h2 className="text-xl font-bold text-slate-900">{activeOrSelectedClient.name}</h2>
              {activeOrSelectedClient.notes && (
                <p className="text-xs text-slate-600 max-w-2xl">{activeOrSelectedClient.notes}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => exportLeadsToCsv(activeOrSelectedClient.name, currentLeads)}
                disabled={currentLeads.length === 0}
                className="min-h-[40px] inline-flex items-center gap-2 bg-white hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 border border-slate-200 text-xs font-semibold px-3.5 py-2 rounded-xl transition-colors cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Complete CSV ({currentLeads.length})</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onExportToSheets(
                    currentLeads,
                    activeOrSelectedClient.name,
                    activeOrSelectedClient.id,
                    'complete_client'
                  )
                }
                disabled={currentLeads.length === 0}
                title={
                  currentLeads.length === 0
                    ? `No leads saved for "${activeOrSelectedClient.name}" yet.`
                    : `Export all saved leads for "${activeOrSelectedClient.name}" to Google Sheets`
                }
                className="min-h-[40px] inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold px-4 py-2 rounded-xl transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Export Client Sheet</span>
              </button>
            </div>
          </div>

          {/* Sub-tabs: Client Leads vs Discovery Activity */}
          <div className="px-5 sm:px-6 pt-3 border-b border-slate-200 flex items-center gap-2 bg-white">
            <button
              type="button"
              onClick={() => setDetailTab('leads')}
              className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                detailTab === 'leads'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Saved Leads ({currentLeads.length})
            </button>
            <button
              type="button"
              onClick={() => setDetailTab('activity')}
              className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
                detailTab === 'activity'
                  ? 'border-blue-600 text-blue-700'
                  : 'border-transparent text-slate-500 hover:text-slate-900'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              Discovery Activity ({currentSearches.length})
            </button>
          </div>

          <div className="p-5 sm:p-6">
            {detailTab === 'leads' ? (
              <LeadsTableView
                leads={currentLeads}
                clients={clients}
                activeClient={activeOrSelectedClient}
                clientName={activeOrSelectedClient.name}
                onUpdateStatus={onUpdateLeadStatus}
                onUpdateNotes={onUpdateLeadNotes}
                onAssignClient={onAssignLeadClient}
                onUpdateFollowUp={onUpdateLeadFollowUp}
                onUpdateInstagram={onUpdateLeadInstagram}
                onBatchEnrichLeads={onBatchEnrichLeads}
                onDeleteLeads={onDeleteLeads}
                onExportToSheets={(selected) =>
                  onExportToSheets(
                    selected,
                    activeOrSelectedClient.name,
                    activeOrSelectedClient.id,
                    selected.length > 0 ? 'selected_customized' : 'complete_client'
                  )
                }
                isGoogleConnected={isGoogleConnected}
              />
            ) : currentSearches.length === 0 ? (
              <div className="py-12 text-center text-slate-500 border border-dashed border-slate-200 rounded-2xl bg-slate-50/50">
                <Search className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-800">No searches run for {activeOrSelectedClient.name} yet</p>
                <p className="text-xs text-slate-500 mt-1">
                  Open Lead Finder with {activeOrSelectedClient.name} selected to track campaign search activity here.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {currentSearches.map((search) => (
                  <div
                    key={search.id}
                    className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                        <Search className="w-3.5 h-3.5 text-blue-600" />
                        <span>
                          {search.filters?.jobTitles?.join(', ') || search.filters?.industry?.join(', ') || 'B2B Search'}
                        </span>
                        {search.filters?.country && (
                          <span className="text-slate-500 font-normal">in {search.filters.country}</span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          {new Date(search.searchDate).toLocaleDateString()} {new Date(search.searchDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        <span>Discovered: {search.candidatesFound}</span>
                        <span>Duplicates removed: {search.duplicatesRemoved}</span>
                        {search.createdBy && <span>Run by: {search.createdBy}</span>}
                      </div>
                    </div>
                    <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-lg tabular-nums self-start sm:self-auto">
                      {search.finalLeadCount} leads saved
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center text-slate-500 text-sm">
          Select a client above to inspect saved leads and discovery history.
        </div>
      )}

      {/* Create / Edit Client Modal */}
      {(isCreateModalOpen || editingClient) && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="client-modal-title"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-md w-full overflow-hidden">
            <div className="p-5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <h3 id="client-modal-title" className="text-base font-bold text-slate-900">
                {editingClient ? 'Edit Client' : 'Create New Client'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsCreateModalOpen(false);
                  setEditingClient(null);
                }}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveClient} className="p-5 space-y-4">
              {formError && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 p-3 rounded-xl">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Client or Campaign Name *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Acme Dental Group"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  className="w-full min-h-[44px] text-sm border border-slate-200 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Industry / Target Niche *
                </label>
                <input
                  type="text"
                  placeholder="e.g. Dental Clinics, B2B SaaS, Real Estate"
                  value={nicheInput}
                  onChange={(e) => setNicheInput(e.target.value)}
                  className="w-full min-h-[44px] text-sm border border-slate-200 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Campaign Notes (Optional)
                </label>
                <textarea
                  rows={3}
                  placeholder="Target job titles, preferred regions, or outreach goals..."
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  className="w-full text-sm border border-slate-200 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setIsCreateModalOpen(false);
                    setEditingClient(null);
                  }}
                  className="min-h-[40px] px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="min-h-[40px] px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-xl transition-colors flex items-center gap-2 cursor-pointer"
                >
                  {isSubmitting ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Saving...
                    </>
                  ) : editingClient ? (
                    'Save Changes'
                  ) : (
                    'Create Client'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Accessible Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(deletingClientId)}
        title="Delete Client Campaign?"
        description="This will permanently remove this client and all associated saved leads and search history. This action cannot be undone."
        confirmLabel="Delete Client"
        destructive
        isBusy={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeletingClientId(null)}
      />
    </div>
  );
};
