import React, { useState } from 'react';
import {
  Sparkles,
  Building2,
  Briefcase,
  Compass,
  FolderPlus,
  Sliders,
  Rocket,
  CheckCircle2,
  ArrowRight,
  ArrowLeft,
  X,
  Loader2,
  AlertCircle
} from 'lucide-react';
import { Client, LeadFilter, Workspace, WorkspacePreferences } from '../types';
import { formatUserFriendlyError } from '../utils/errorMessages';

export interface OnboardingWizardProps {
  isOpen: boolean;
  userEmail?: string;
  activeWorkspace: Workspace | null;
  clients: Client[];
  initialPreferences?: WorkspacePreferences;
  onCreateWorkspace: (name: string, description: string) => Promise<Workspace>;
  onUpdateWorkspace: (
    workspaceId: string,
    updates: {
      name?: string;
      description?: string;
      agencyName?: string;
      industry?: string;
      preferences?: Partial<WorkspacePreferences>;
    }
  ) => Promise<Workspace>;
  onCreateClient: (name: string, niche: string, notes: string) => Promise<Client>;
  onSavePreferences: (workspaceId: string, prefs: Partial<WorkspacePreferences>) => Promise<WorkspacePreferences>;
  onStartFirstSearch: (presetFilter: Partial<LeadFilter>) => void;
  onComplete: () => void;
  onDismiss: () => void;
}

const INDUSTRY_OPTIONS = [
  'B2B SaaS & Software',
  'Marketing & Digital Agency',
  'Healthcare & Clinics',
  'Real Estate & Property',
  'E-commerce & Retail',
  'Financial & Advisory Services',
  'Legal & Consulting',
  'Manufacturing & Logistics',
  'Other B2B Services'
];

const STEPS = [
  { id: 1, title: 'Welcome', icon: Sparkles, optional: false },
  { id: 2, title: 'Workspace', icon: Building2, optional: false },
  { id: 3, title: 'Business Name', icon: Briefcase, optional: true },
  { id: 4, title: 'Your Industry', icon: Compass, optional: true },
  { id: 5, title: 'First Client', icon: FolderPlus, optional: true },
  { id: 6, title: 'Preferences', icon: Sliders, optional: true },
  { id: 7, title: 'First Search', icon: Rocket, optional: false }
];

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  isOpen,
  userEmail,
  activeWorkspace,
  clients,
  initialPreferences,
  onCreateWorkspace,
  onUpdateWorkspace,
  onCreateClient,
  onSavePreferences,
  onStartFirstSearch,
  onComplete,
  onDismiss
}) => {
  const [step, setStep] = useState<number>(1);
  const [completedSteps, setCompletedSteps] = useState<number[]>(initialPreferences?.onboardingCompletedSteps || []);
  const [skippedSteps, setSkippedSteps] = useState<number[]>(initialPreferences?.onboardingSkippedSteps || []);

  // Step 2: Workspace
  const [workspaceMode, setWorkspaceMode] = useState<'current' | 'new'>('current');
  const [workspaceName, setWorkspaceName] = useState<string>(activeWorkspace?.name || 'My Sales Workspace');
  const [newWorkspaceName, setNewWorkspaceName] = useState<string>('');
  const [createdWorkspaceId, setCreatedWorkspaceId] = useState<string | null>(null);

  // Step 3: Agency / Business name
  const [agencyName, setAgencyName] = useState<string>(
    initialPreferences?.agencyName || activeWorkspace?.agencyName || ''
  );

  // Step 4: Industry
  const [selectedIndustry, setSelectedIndustry] = useState<string>(
    initialPreferences?.industry || activeWorkspace?.industry || 'B2B SaaS & Software'
  );
  const [customIndustry, setCustomIndustry] = useState<string>('');

  // Step 5: First client
  const [clientName, setClientName] = useState<string>('');
  const [clientNiche, setClientNiche] = useState<string>('');
  const [clientNotes, setClientNotes] = useState<string>('');

  // Step 6: Discovery preferences
  const [defaultCountry, setDefaultCountry] = useState<string>(initialPreferences?.defaultCountry || 'United States');
  const [defaultMaxLeads, setDefaultMaxLeads] = useState<number>(initialPreferences?.defaultMaxLeads || 20);
  const [preferredMode, setPreferredMode] = useState<'unified' | 'business' | 'wikidata'>(
    initialPreferences?.preferredDiscoveryMode || 'unified'
  );

  // Step 7: First search preview
  const [searchIndustry, setSearchIndustry] = useState<string>(selectedIndustry || 'Marketing Agency');
  const [searchJobTitle, setSearchJobTitle] = useState<string>('Founder');
  const [searchCountry, setSearchCountry] = useState<string>(defaultCountry || 'United States');
  const [searchWebsite, setSearchWebsite] = useState<string>('');

  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const effectiveWorkspaceId = createdWorkspaceId || activeWorkspace?.id || '';

  const markStepDone = (s: number) => {
    setCompletedSteps((prev) => (prev.includes(s) ? prev : [...prev, s]));
    setSkippedSteps((prev) => prev.filter((item) => item !== s));
  };

  const markStepSkipped = (s: number) => {
    setSkippedSteps((prev) => (prev.includes(s) ? prev : [...prev, s]));
  };

  const handleNext = async () => {
    setError(null);
    setIsSaving(true);
    try {
      if (step === 1) {
        markStepDone(1);
        setStep(2);
      } else if (step === 2) {
        if (workspaceMode === 'new') {
          if (!newWorkspaceName.trim()) {
            setError('Please enter a name for your new workspace.');
            return;
          }
          const created = await onCreateWorkspace(newWorkspaceName.trim(), 'Customer onboarding workspace');
          setCreatedWorkspaceId(created.id);
        } else if (activeWorkspace && workspaceName.trim() && workspaceName.trim() !== activeWorkspace.name) {
          await onUpdateWorkspace(activeWorkspace.id, { name: workspaceName.trim() });
        }
        markStepDone(2);
        setStep(3);
      } else if (step === 3) {
        if (effectiveWorkspaceId && agencyName.trim()) {
          await onUpdateWorkspace(effectiveWorkspaceId, {
            agencyName: agencyName.trim(),
            preferences: { agencyName: agencyName.trim() }
          });
        }
        markStepDone(3);
        setStep(4);
      } else if (step === 4) {
        const finalIndustry = selectedIndustry === 'Other B2B Services' && customIndustry.trim()
          ? customIndustry.trim()
          : selectedIndustry;
        if (effectiveWorkspaceId) {
          await onUpdateWorkspace(effectiveWorkspaceId, {
            industry: finalIndustry,
            preferences: { industry: finalIndustry }
          });
        }
        if (!clientNiche) setClientNiche(finalIndustry);
        setSearchIndustry(finalIndustry);
        markStepDone(4);
        setStep(5);
      } else if (step === 5) {
        if (clientName.trim()) {
          await onCreateClient(
            clientName.trim(),
            (clientNiche || selectedIndustry || 'B2B Services').trim(),
            clientNotes.trim() || 'Created during initial setup'
          );
        } else if (clients.length === 0) {
          setError('Enter a client name or select "Skip for now" to add one later.');
          return;
        }
        markStepDone(5);
        setStep(6);
      } else if (step === 6) {
        if (effectiveWorkspaceId) {
          await onSavePreferences(effectiveWorkspaceId, {
            defaultCountry: defaultCountry.trim() || 'United States',
            defaultMaxLeads,
            preferredDiscoveryMode: preferredMode,
            onboardingCompletedSteps: [...completedSteps, 6],
            onboardingSkippedSteps: skippedSteps
          });
        }
        setSearchCountry(defaultCountry.trim() || 'United States');
        markStepDone(6);
        setStep(7);
      } else if (step === 7) {
        if (effectiveWorkspaceId) {
          await onSavePreferences(effectiveWorkspaceId, {
            onboardingCompleted: true,
            onboardingCompletedSteps: [...completedSteps, 7],
            onboardingSkippedSteps: skippedSteps
          });
        }
        markStepDone(7);
        onStartFirstSearch({
          industry: searchIndustry.trim() ? [searchIndustry.trim()] : [],
          jobTitles: searchJobTitle.trim() ? [searchJobTitle.trim()] : [],
          country: searchCountry.trim() || 'United States',
          companyWebsite: searchWebsite.trim() || undefined,
          maxLeads: defaultMaxLeads
        });
        onComplete();
      }
    } catch (err: any) {
      setError(formatUserFriendlyError(err, 'Could not save this step. Please check your input and try again.'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSkipStep = async () => {
    setError(null);
    markStepSkipped(step);
    if (step < 7) {
      setStep(step + 1);
    } else {
      if (effectiveWorkspaceId) {
        await onSavePreferences(effectiveWorkspaceId, {
          onboardingCompleted: true,
          onboardingCompletedSteps: completedSteps,
          onboardingSkippedSteps: [...skippedSteps, 7]
        }).catch(() => {});
      }
      onComplete();
    }
  };

  const progressPct = Math.round((step / STEPS.length) * 100);
  const currentStepMeta = STEPS[step - 1];

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center p-3 sm:p-6 bg-slate-900/55 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full overflow-hidden my-auto">
        {/* Top Progress Header */}
        <div className="px-6 py-5 border-b border-slate-200 bg-slate-50">
          <div className="flex items-center justify-between gap-4 mb-4">
            <div>
              <p className="text-xs font-semibold text-blue-600 uppercase tracking-wider">
                Step {step} of {STEPS.length} • {progressPct}% Complete
              </p>
              <h2 id="onboarding-title" className="text-lg sm:text-xl font-bold text-slate-900 mt-0.5">
                {step === 1 && 'Welcome to LinkedIn Tool'}
                {step === 2 && 'Set up your workspace'}
                {step === 3 && 'Enter your business or agency name'}
                {step === 4 && 'Select your target industry'}
                {step === 5 && 'Create your first client campaign'}
                {step === 6 && 'Configure lead discovery preferences'}
                {step === 7 && 'Launch your first lead search'}
              </h2>
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Skip setup for now"
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 rounded-xl transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="hidden sm:grid grid-cols-7 gap-1.5 mt-3">
            {STEPS.map((s) => {
              const isDone = completedSteps.includes(s.id);
              const isCurrent = s.id === step;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStep(s.id)}
                  className={`text-left px-2 py-1.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer truncate ${
                    isCurrent
                      ? 'bg-blue-600 text-white'
                      : isDone
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'text-slate-500 hover:bg-slate-200/60'
                  }`}
                >
                  {s.id}. {s.title}
                </button>
              );
            })}
          </div>
        </div>

        {/* Body Content */}
        <div className="p-6 sm:p-8 space-y-5">
          {error && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl flex items-start gap-2.5 text-sm text-red-800">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600 leading-relaxed">
                {userEmail ? `Welcome, ${userEmail}. ` : ''}
                We will walk you through setting up your workspace, organizing your first client list, and running your first verified B2B lead search—no technical setup needed.
              </p>
              <div className="grid sm:grid-cols-3 gap-3">
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50">
                  <div className="text-xs font-bold text-slate-900 mb-1">1. Organize Clients</div>
                  <p className="text-xs text-slate-600 leading-relaxed">Keep each client or campaign in its own clean folder.</p>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50">
                  <div className="text-xs font-bold text-slate-900 mb-1">2. Discover Leads</div>
                  <p className="text-xs text-slate-600 leading-relaxed">Find businesses, decision makers, websites, emails & Instagram handles.</p>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-slate-50">
                  <div className="text-xs font-bold text-slate-900 mb-1">3. Export Anywhere</div>
                  <p className="text-xs text-slate-600 leading-relaxed">Download CSV files or sync leads straight to Google Sheets.</p>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                Workspaces separate leads, clients, and team permissions for different businesses or divisions.
              </p>
              <div className="grid sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setWorkspaceMode('current')}
                  className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${
                    workspaceMode === 'current'
                      ? 'border-blue-600 bg-blue-50/50 ring-1 ring-blue-600'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-sm font-semibold text-slate-900">Customize Active Workspace</div>
                  <div className="text-xs text-slate-500 mt-1">Rename your default workspace before starting.</div>
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceMode('new')}
                  className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${
                    workspaceMode === 'new'
                      ? 'border-blue-600 bg-blue-50/50 ring-1 ring-blue-600'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-sm font-semibold text-slate-900">Create Additional Workspace</div>
                  <div className="text-xs text-slate-500 mt-1">Start a fresh workspace for a new branch or team.</div>
                </button>
              </div>

              {workspaceMode === 'current' ? (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Workspace Name</label>
                  <input
                    type="text"
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    placeholder="e.g. Growth Team Workspace"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">New Workspace Name</label>
                  <input
                    type="text"
                    value={newWorkspaceName}
                    onChange={(e) => setNewWorkspaceName(e.target.value)}
                    placeholder="e.g. North America Sales"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                Personalize your workspace with your company or agency name. You can update this anytime in Settings.
              </p>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Business or Agency Name
                </label>
                <input
                  type="text"
                  value={agencyName}
                  onChange={(e) => setAgencyName(e.target.value)}
                  placeholder="e.g. Northstar B2B Growth Agency"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                Select your primary industry focus so we can tailor search examples and defaults for your team.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {INDUSTRY_OPTIONS.map((ind) => (
                  <button
                    key={ind}
                    type="button"
                    onClick={() => setSelectedIndustry(ind)}
                    className={`px-3.5 py-2.5 rounded-xl border text-left text-xs font-medium transition-colors cursor-pointer min-h-[44px] ${
                      selectedIndustry === ind
                        ? 'border-blue-600 bg-blue-50 text-blue-800 font-semibold'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {ind}
                  </button>
                ))}
              </div>
              {selectedIndustry === 'Other B2B Services' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Custom Industry</label>
                  <input
                    type="text"
                    value={customIndustry}
                    onChange={(e) => setCustomIndustry(e.target.value)}
                    placeholder="Enter your industry..."
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              )}
            </div>
          )}

          {step === 5 && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                {clients.length > 0
                  ? `You already have ${clients.length} client${clients.length > 1 ? 's' : ''} in this workspace. Create another client campaign or skip to continue.`
                  : 'Every lead you save belongs to a client or campaign folder. Set up your first client below.'}
              </p>
              <div className="grid sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Client / Campaign Name</label>
                  <input
                    type="text"
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    placeholder="e.g. Acme Dental Group"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Target Niche</label>
                  <input
                    type="text"
                    value={clientNiche}
                    onChange={(e) => setClientNiche(e.target.value)}
                    placeholder="e.g. Dental Clinics"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Campaign Notes (Optional)</label>
                <input
                  type="text"
                  value={clientNotes}
                  onChange={(e) => setClientNotes(e.target.value)}
                  placeholder="Target decision makers, regions, or outreach goals"
                  className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          )}

          {step === 6 && (
            <div className="space-y-4">
              <p className="text-sm text-slate-600">
                Choose default settings used whenever you open Lead Finder.
              </p>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Default Target Country</label>
                  <input
                    type="text"
                    value={defaultCountry}
                    onChange={(e) => setDefaultCountry(e.target.value)}
                    placeholder="United States"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Leads Per Search</label>
                  <select
                    value={defaultMaxLeads}
                    onChange={(e) => setDefaultMaxLeads(Number(e.target.value))}
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value={10}>10 leads (Fast preview)</option>
                    <option value={20}>20 leads (Recommended)</option>
                    <option value={35}>35 leads (Expanded search)</option>
                    <option value={50}>50 leads (Maximum batch)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Preferred Discovery Method</label>
                <div className="grid sm:grid-cols-3 gap-2.5">
                  {[
                    { id: 'unified', label: 'All-in-One Smart Search', desc: 'Combines maps, websites & directories' },
                    { id: 'business', label: 'Local Businesses', desc: 'Focuses on business maps & websites' },
                    { id: 'wikidata', label: 'Company Executives', desc: 'Focuses on founders & public companies' }
                  ].map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setPreferredMode(mode.id as any)}
                      className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                        preferredMode === mode.id
                          ? 'border-blue-600 bg-blue-50'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-xs font-semibold text-slate-900">{mode.label}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{mode.desc}</div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 7 && (
            <div className="space-y-4">
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-2.5 text-xs text-emerald-900">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>
                  Your workspace is ready! Review your starter filters below and click <strong>Launch First Search</strong> to discover real prospects.
                </span>
              </div>
              <div className="grid sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Industry or Niche</label>
                  <input
                    type="text"
                    value={searchIndustry}
                    onChange={(e) => setSearchIndustry(e.target.value)}
                    placeholder="e.g. Digital Marketing Agency"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Decision Maker Role</label>
                  <input
                    type="text"
                    value={searchJobTitle}
                    onChange={(e) => setSearchJobTitle(e.target.value)}
                    placeholder="e.g. Founder, CEO, Owner"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Country</label>
                  <input
                    type="text"
                    value={searchCountry}
                    onChange={(e) => setSearchCountry(e.target.value)}
                    placeholder="United States"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Company Website (Optional)</label>
                  <input
                    type="text"
                    value={searchWebsite}
                    onChange={(e) => setSearchWebsite(e.target.value)}
                    placeholder="https://example.com"
                    className="w-full min-h-[44px] px-3.5 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {step > 1 && (
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setError(null);
                  setStep((prev) => Math.max(1, prev - 1));
                }}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back
              </button>
            )}
            <button
              type="button"
              disabled={isSaving}
              onClick={onDismiss}
              className="min-h-[40px] px-3 py-2 text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Finish Later
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            {currentStepMeta?.optional && (
              <button
                type="button"
                disabled={isSaving}
                onClick={handleSkipStep}
                className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 hover:bg-slate-100 rounded-xl cursor-pointer"
              >
                Skip Step
              </button>
            )}
            <button
              type="button"
              disabled={isSaving}
              onClick={handleNext}
              className="min-h-[40px] px-5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-xl inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving...
                </>
              ) : step === 7 ? (
                <>
                  <Rocket className="w-3.5 h-3.5" /> Launch First Search
                </>
              ) : (
                <>
                  Continue <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
