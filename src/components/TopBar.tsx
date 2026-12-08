import React from 'react';
import { Building2, Plus, Menu, HelpCircle, Sparkles, FolderKanban } from 'lucide-react';
import { Client, Workspace, ProviderStatusInfo } from '../types';

interface TopBarProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  onSelectWorkspace: (wsId: string) => void;
  clients: Client[];
  activeClient: Client | null;
  onSelectClient: (clientId: string) => void;
  providerStatus: ProviderStatusInfo;
  onOpenCreateWorkspace?: () => void;
  onOpenMobileMenu?: () => void;
  onOpenHelp?: () => void;
  onOpenOnboarding?: () => void;
  onboardingCompleted?: boolean;
  user: any;
  onSignIn: () => Promise<void>;
}

export const TopBar: React.FC<TopBarProps> = ({
  workspaces,
  activeWorkspace,
  onSelectWorkspace,
  clients,
  activeClient,
  onSelectClient,
  onOpenCreateWorkspace,
  onOpenMobileMenu,
  onOpenHelp,
  onOpenOnboarding,
  onboardingCompleted = true,
  user,
  onSignIn
}) => {
  return (
    <header className="bg-white border-b border-slate-200 sticky top-0 z-30 px-4 py-2.5 sm:px-6 min-h-[60px] flex items-center">
      <div className="w-full flex items-center justify-between gap-3">
        {/* Left: Mobile Menu + Workspace + Client Context */}
        <div className="flex items-center gap-2.5 sm:gap-4 flex-wrap min-w-0">
          {onOpenMobileMenu && (
            <button
              type="button"
              onClick={onOpenMobileMenu}
              aria-label="Open navigation menu"
              className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
          )}

          {/* Workspace Switcher */}
          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 min-h-[40px]">
            <Building2 className="w-4 h-4 text-blue-600 shrink-0" />
            <select
              aria-label="Active workspace"
              value={activeWorkspace?.id || ''}
              onChange={(e) => {
                if (e.target.value === '__create_new__') {
                  if (onOpenCreateWorkspace) onOpenCreateWorkspace();
                } else {
                  onSelectWorkspace(e.target.value);
                }
              }}
              className="bg-transparent text-xs font-semibold text-slate-800 focus:outline-none cursor-pointer max-w-[140px] sm:max-w-[200px]"
            >
              {workspaces.length === 0 ? (
                <option value="">No Workspace</option>
              ) : (
                workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name}
                  </option>
                ))
              )}
              <option value="__create_new__">+ Create New Workspace...</option>
            </select>
            {onOpenCreateWorkspace && (
              <button
                type="button"
                onClick={onOpenCreateWorkspace}
                title="Create new workspace"
                aria-label="Create new workspace"
                className="p-1 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Active Client Selector */}
          <div className="flex items-center gap-2 bg-blue-50/70 border border-blue-200 rounded-xl px-2.5 py-1.5 min-h-[40px]">
            <FolderKanban className="w-4 h-4 text-blue-600 shrink-0 hidden sm:block" />
            <span className="text-xs font-medium text-blue-700 hidden sm:inline">Client:</span>
            <select
              aria-label="Active client"
              value={activeClient?.id || ''}
              onChange={(e) => onSelectClient(e.target.value)}
              className="bg-transparent text-xs font-semibold text-slate-900 focus:outline-none cursor-pointer max-w-[140px] sm:max-w-[220px]"
            >
              <option value="" disabled>
                Select Client
              </option>
              {clients.map((client) => (
                <option key={client.id} value={client.id}>
                  {client.name} ({client.niche || 'B2B'})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Right: Quick Guidance & Auth */}
        <div className="flex items-center gap-2 shrink-0">
          {!onboardingCompleted && onOpenOnboarding && (
            <button
              type="button"
              onClick={onOpenOnboarding}
              className="hidden sm:inline-flex items-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Setup Guide</span>
            </button>
          )}

          {onOpenHelp && (
            <button
              type="button"
              onClick={onOpenHelp}
              aria-label="Open help guide"
              title="Help & Search Examples"
              className="min-h-[40px] min-w-[40px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 text-xs font-medium cursor-pointer"
            >
              <HelpCircle className="w-4 h-4 text-slate-500" />
              <span className="hidden lg:inline">Help</span>
            </button>
          )}

          {!user && (
            <button
              type="button"
              onClick={onSignIn}
              className="min-h-[40px] bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold px-3.5 py-1.5 rounded-xl transition-colors cursor-pointer"
            >
              Sign in
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
