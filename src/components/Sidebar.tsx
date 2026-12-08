import React from 'react';
import {
  LayoutDashboard,
  Search,
  Users,
  History,
  Settings,
  ShieldCheck,
  HelpCircle,
  X,
  Building2,
  Sparkles
} from 'lucide-react';
import { Client, ProviderStatusInfo, WorkspacePlanUsage } from '../types';

export type NavTab = 'dashboard' | 'finder' | 'clients' | 'history' | 'team' | 'help' | 'settings';

interface SidebarProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  activeClient: Client | null;
  providerStatus: ProviderStatusInfo;
  planUsage?: WorkspacePlanUsage | null;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  onOpenOnboarding?: () => void;
  onboardingCompleted?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onTabChange,
  activeClient,
  providerStatus,
  planUsage,
  mobileOpen = false,
  onCloseMobile,
  onOpenOnboarding,
  onboardingCompleted = true
}) => {
  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'finder', label: 'Lead Finder', icon: Search },
    { id: 'clients', label: 'Clients & Leads', icon: Users },
    { id: 'history', label: 'Search History', icon: History },
    { id: 'team', label: 'Team', icon: ShieldCheck },
    { id: 'help', label: 'Help & Guide', icon: HelpCircle },
    { id: 'settings', label: 'Settings', icon: Settings }
  ];

  const handleNavClick = (tab: NavTab) => {
    onTabChange(tab);
    if (onCloseMobile) onCloseMobile();
  };

  const sidebarContent = (
    <div className="w-64 bg-white text-slate-700 flex flex-col shrink-0 border-r border-slate-200 h-full">
      {/* Brand Header */}
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 bg-blue-600 rounded-xl flex items-center justify-center text-white font-bold text-base shrink-0">
            in
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-slate-900 tracking-tight truncate">
              LinkedIn Lead Finder
            </h1>
            <p className="text-[11px] text-slate-500 truncate">B2B Discovery Platform</p>
          </div>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Active Client Context */}
      {activeClient && (
        <div className="mx-4 mt-4 p-3 bg-slate-50 rounded-xl border border-slate-200">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-500 uppercase tracking-wider mb-1">
            <Building2 className="w-3 h-3 text-blue-600" />
            <span>Active Client</span>
          </div>
          <div className="font-semibold text-xs text-slate-900 truncate">{activeClient.name}</div>
          <div className="text-[11px] text-slate-500 truncate">{activeClient.niche || 'General B2B'}</div>
        </div>
      )}

      {/* Navigation Links */}
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Main navigation">
        <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Workspace
        </div>
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              className={`w-full min-h-[42px] flex items-center gap-3 px-3 py-2 rounded-xl font-medium text-sm transition-colors text-left cursor-pointer ${
                isActive
                  ? 'bg-blue-50 text-blue-700 font-semibold border border-blue-200/80'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-blue-600' : 'text-slate-400'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}

        {!onboardingCompleted && onOpenOnboarding && (
          <button
            type="button"
            onClick={() => {
              onOpenOnboarding();
              if (onCloseMobile) onCloseMobile();
            }}
            className="w-full min-h-[42px] mt-3 flex items-center gap-2.5 px-3 py-2 rounded-xl font-semibold text-xs text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors cursor-pointer"
          >
            <Sparkles className="w-4 h-4 shrink-0 text-blue-600" />
            <span>Complete Quick Setup</span>
          </button>
        )}
      </nav>

      {/* Plan & Usage Summary (when loaded) */}
      {planUsage && (
        <div className="mx-4 mb-3 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-900">{planUsage.tierName} Plan</span>
            <span className="text-[11px] font-mono text-slate-500 tabular-nums">
              {planUsage.usage.clientsCount}/{planUsage.limits.maxClients} clients
            </span>
          </div>
          <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600 rounded-full transition-all"
              style={{
                width: `${Math.min(
                  100,
                  Math.round((planUsage.usage.clientsCount / Math.max(1, planUsage.limits.maxClients)) * 100)
                )}%`
              }}
            />
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {planUsage.usage.searchesThisMonth} / {planUsage.limits.monthlySearchLimit} searches this month
          </div>
        </div>
      )}

      {/* Compact Data Sources Readiness Note */}
      <div className="px-4 py-3 border-t border-slate-200 text-xs text-slate-500 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-slate-600">Discovery Engine</span>
          <span
            className={`text-[11px] font-semibold ${
              providerStatus.status === 'Connected'
                ? 'text-emerald-700'
                : providerStatus.status === 'Error'
                  ? 'text-red-600'
                  : 'text-amber-700'
            }`}
          >
            {providerStatus.status === 'Connected' ? 'Ready' : providerStatus.status}
          </span>
        </div>
        <div className="flex items-center justify-center gap-2.5 text-[11px] text-slate-400 pt-1">
          <a
            href="/privacy"
            onClick={(e) => {
              e.preventDefault();
              window.history.pushState({}, '', '/privacy');
              window.dispatchEvent(new Event('popstate'));
            }}
            className="hover:text-blue-600 transition-colors"
          >
            Privacy Policy
          </a>
          <span>·</span>
          <a
            href="/terms"
            onClick={(e) => {
              e.preventDefault();
              window.history.pushState({}, '', '/terms');
              window.dispatchEvent(new Event('popstate'));
            }}
            className="hover:text-blue-600 transition-colors"
          >
            Terms of Service
          </a>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden md:flex shrink-0 min-h-screen sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-full max-w-[85vw]">{sidebarContent}</aside>
        </div>
      )}
    </>
  );
};
