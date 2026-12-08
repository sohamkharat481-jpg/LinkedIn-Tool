import React, { useState } from 'react';
import { SearchHistoryRecord, LeadRecord } from '../types';
import { History, ArrowRight, X, Filter } from 'lucide-react';

interface SearchHistoryViewProps {
  searches: SearchHistoryRecord[];
  getLeadsForSearch?: (searchId: string) => LeadRecord[];
}

export const SearchHistoryView: React.FC<SearchHistoryViewProps> = ({
  searches
}) => {
  const [selectedSearch, setSelectedSearch] = useState<SearchHistoryRecord | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Search History</h1>
        <p className="text-sm text-slate-500 mt-1">
          Review executed lead searches, filters used, and saved lead counts across your workspace.
        </p>
      </div>

      {searches.length === 0 ? (
        <div className="bg-white p-12 rounded-2xl border border-slate-200 text-center text-slate-500">
          <History className="w-10 h-10 text-slate-300 mx-auto mb-3" />
          <p className="text-sm font-semibold text-slate-800">No search history yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Searches you run in Lead Finder will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 uppercase tracking-wider font-semibold">
                <tr>
                  <th className="py-3 px-4">Client</th>
                  <th className="py-3 px-4">Date & Time</th>
                  <th className="py-3 px-4">Filters</th>
                  <th className="py-3 px-4 text-center">Found</th>
                  <th className="py-3 px-4 text-center">Valid</th>
                  <th className="py-3 px-4 text-center">Dupes Skipped</th>
                  <th className="py-3 px-4 text-center">Saved</th>
                  <th className="py-3 px-4">Run By</th>
                  <th className="py-3 px-4 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium text-slate-700 tabular-nums">
                {searches.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-4 font-semibold text-slate-900">{s.clientName}</td>
                    <td className="py-3.5 px-4 text-slate-500">
                      {new Date(s.searchDate).toLocaleDateString()} {new Date(s.searchDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="py-3.5 px-4 max-w-[260px]">
                      <div className="space-y-0.5">
                        <div className="font-semibold text-slate-800 truncate">
                          {s.filters.jobTitles?.join(', ') || s.filters.industry?.join(', ') || 'B2B Search'}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {s.filters.country || 'Global'} {s.filters.city ? `• ${s.filters.city}` : ''}
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-center text-slate-600">{s.candidatesFound}</td>
                    <td className="py-3.5 px-4 text-center text-slate-700">{s.validLeads}</td>
                    <td className="py-3.5 px-4 text-center text-amber-700 font-semibold">-{s.duplicatesRemoved}</td>
                    <td className="py-3.5 px-4 text-center">
                      <span className="text-emerald-700 font-bold">{s.finalLeadCount}</span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-500 text-[11px]">{s.createdBy}</td>
                    <td className="py-3.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedSearch(s)}
                        className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 bg-blue-50 border border-blue-200 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
                      >
                        View <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selectedSearch && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="search-detail-title"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-2xl w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <span className="text-[11px] font-semibold text-blue-600 uppercase">Search Summary</span>
                <h3 id="search-detail-title" className="text-lg font-bold text-slate-900 mt-0.5">
                  {selectedSearch.clientName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSearch(null)}
                aria-label="Close modal"
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200 text-xs tabular-nums">
              <div>
                <p className="text-[10px] text-slate-500 uppercase font-semibold">Date</p>
                <p className="font-bold text-slate-900 mt-0.5">{new Date(selectedSearch.searchDate).toLocaleDateString()}</p>
              </div>
              <div>
                <p className="text-[10px] text-slate-500 uppercase font-semibold">Discovered</p>
                <p className="font-bold text-slate-900 mt-0.5">{selectedSearch.candidatesFound}</p>
              </div>
              <div>
                <p className="text-[10px] text-amber-700 uppercase font-semibold">Dupes Skipped</p>
                <p className="font-bold text-amber-700 mt-0.5">-{selectedSearch.duplicatesRemoved}</p>
              </div>
              <div>
                <p className="text-[10px] text-emerald-700 uppercase font-semibold">Saved Leads</p>
                <p className="font-bold text-emerald-700 mt-0.5">{selectedSearch.finalLeadCount}</p>
              </div>
            </div>

            <div className="space-y-2 text-xs bg-slate-50 border border-slate-200 p-4 rounded-xl">
              <p className="font-bold text-slate-900 flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-blue-600" /> Filters Applied
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-slate-700 pt-1">
                <div><span className="text-slate-500 font-semibold">Roles:</span> {selectedSearch.filters.jobTitles?.join(', ') || 'Any'}</div>
                <div><span className="text-slate-500 font-semibold">Industry:</span> {selectedSearch.filters.industry?.join(', ') || 'Any'}</div>
                <div><span className="text-slate-500 font-semibold">Location:</span> {selectedSearch.filters.country || 'Any'} {selectedSearch.filters.city ? `(${selectedSearch.filters.city})` : ''}</div>
                <div><span className="text-slate-500 font-semibold">Company Size:</span> {selectedSearch.filters.companySize?.join(', ') || 'Any'}</div>
                <div><span className="text-slate-500 font-semibold">Max Requested:</span> {selectedSearch.filters.maxLeads}</div>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setSelectedSearch(null)}
                className="min-h-[40px] px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
