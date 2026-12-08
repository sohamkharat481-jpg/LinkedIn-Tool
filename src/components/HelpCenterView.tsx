import React, { useState, useEffect } from 'react';
import {
  BookOpen,
  Search,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  AlertCircle,
  Mail,
  ExternalLink,
  Rocket,
  CheckCircle2,
  Clock
} from 'lucide-react';
import { LeadFilter, SupportConfig } from '../types';
import { SupabaseDataService } from '../services/supabaseDataService';

interface HelpCenterViewProps {
  onApplySearchExample: (filters: Partial<LeadFilter>) => void;
  onStartOnboarding: () => void;
}

const SEARCH_EXAMPLES: Array<{
  title: string;
  description: string;
  preset: Partial<LeadFilter>;
}> = [
  {
    title: 'B2B SaaS Founders in the US',
    description: 'Finds software companies and leadership contacts across the United States.',
    preset: {
      industry: ['Software & SaaS'],
      jobTitles: ['Founder', 'CEO'],
      country: 'United States',
      maxLeads: 20
    }
  },
  {
    title: 'Dental Clinics in Austin, Texas',
    description: 'Discovers local clinic websites, business phone numbers, emails & Instagram handles.',
    preset: {
      industry: ['Dental Clinic'],
      jobTitles: ['Practice Owner', 'Director'],
      country: 'United States',
      city: 'Austin',
      maxLeads: 20
    }
  },
  {
    title: 'Marketing Agencies in London',
    description: 'Great for agencies pitching white-label services or B2B partnerships in the UK.',
    preset: {
      industry: ['Digital Marketing Agency'],
      jobTitles: ['Managing Director', 'Founder'],
      country: 'United Kingdom',
      city: 'London',
      maxLeads: 20
    }
  },
  {
    title: 'Direct Website Contact Lookup',
    description: 'Extracts public email, phone, and Instagram profile from a known company website.',
    preset: {
      companyWebsite: 'https://stripe.com',
      companyName: 'Stripe',
      country: 'United States',
      maxLeads: 10
    }
  }
];

const ERROR_EXPLANATIONS = [
  {
    issue: '"Please select or create a client before saving leads"',
    meaning: 'Every saved prospect must be filed inside a client or campaign folder.',
    fix: 'Use the Active Client selector at the top of the screen, or open Clients & Leads to create your first client.'
  },
  {
    issue: '"Profile not found" on Instagram or LinkedIn',
    meaning: 'The company website did not list a public social profile on its homepage, About, or Contact page.',
    fix: 'Verify the company website URL is valid or add the social handle manually in the Lead Details panel.'
  },
  {
    issue: '"Your Google Sheets connection expired"',
    meaning: 'Google access tokens expire periodically for your account security.',
    fix: 'Click Connect Google Account inside Settings → Google Sheets or directly in the Export modal.'
  },
  {
    issue: '"Workspace limit reached"',
    meaning: 'Your current workspace plan limit has been reached when enforcement is turned on by an administrator.',
    fix: 'Archive unused clients or ask your workspace owner to upgrade the plan in Settings → Workspace.'
  }
];

const FAQS = [
  {
    q: 'How does LinkedIn Lead Finder discover verified leads?',
    a: 'Searches combine public business directories, Wikidata company records, business maps, and direct company website pages (homepage, Contact, and About pages) to collect real business emails, phone numbers, websites, LinkedIn links, and Instagram handles.'
  },
  {
    q: 'Can I save a business lead that only has an Instagram profile?',
    a: 'Yes. Businesses discovered with an Instagram username or profile URL can be saved directly to any client alongside companies with websites, emails, phones, or LinkedIn profiles.'
  },
  {
    q: 'Are leads separated between different workspaces and clients?',
    a: 'Yes. Each workspace is isolated from every other workspace. Within a workspace, leads are organized by client, and you can reassign any lead between clients in the same workspace anytime.'
  },
  {
    q: 'Does exporting to Google Sheets remove duplicate leads automatically?',
    a: 'Yes. When exporting to an existing Google Sheet, the exporter checks existing profile URLs, Instagram handles, and business websites so duplicate rows are skipped automatically.'
  }
];

export const HelpCenterView: React.FC<HelpCenterViewProps> = ({
  onApplySearchExample,
  onStartOnboarding
}) => {
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [supportConfig, setSupportConfig] = useState<SupportConfig | null>(null);

  useEffect(() => {
    SupabaseDataService.getSupportConfig()
      .then((cfg) => setSupportConfig(cfg))
      .catch(() => {});
  }, []);

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-blue-600 text-xs font-semibold uppercase tracking-wider mb-1">
            <BookOpen className="w-4 h-4" /> Customer Help & Guidance
          </div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900">
            Getting Started & Troubleshooting
          </h2>
          <p className="text-sm text-slate-600 mt-1 max-w-2xl">
            Learn how to run effective B2B lead searches, organize clients, and export clean lead lists in minutes.
          </p>
        </div>
        <button
          type="button"
          onClick={onStartOnboarding}
          className="min-h-[44px] px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl inline-flex items-center gap-2 cursor-pointer shrink-0 self-start sm:self-auto"
        >
          <Rocket className="w-4 h-4" /> Launch Setup Wizard
        </button>
      </div>

      {/* Getting Started 4 Steps */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6">
        <h3 className="text-base font-bold text-slate-900 mb-4">Quick Start Guide</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            {
              step: 'Step 1',
              title: 'Select or Create a Client',
              text: 'Open Clients & Leads or use the Active Client selector in the top bar to organize leads by campaign.'
            },
            {
              step: 'Step 2',
              title: 'Run a Lead Search',
              text: 'Enter an industry, job title, location, or company website in Lead Finder and start discovery.'
            },
            {
              step: 'Step 3',
              title: 'Review & Track Leads',
              text: 'Save promising leads, schedule follow-up dates, add outreach notes, or reassign leads to clients.'
            },
            {
              step: 'Step 4',
              title: 'Export Clean Lists',
              text: 'Download a spreadsheet-ready CSV or export directly to a formatted Google Sheet tab.'
            }
          ].map((item) => (
            <div key={item.step} className="p-4 rounded-xl border border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2 text-xs font-bold text-blue-600 mb-1.5">
                <CheckCircle2 className="w-4 h-4" /> {item.step}
              </div>
              <div className="text-sm font-semibold text-slate-900 mb-1">{item.title}</div>
              <p className="text-xs text-slate-600 leading-relaxed">{item.text}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Ready-to-Try Search Examples */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div>
            <h3 className="text-base font-bold text-slate-900">Ready-to-Use Search Examples</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any example to pre-fill Lead Finder with proven filters.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {SEARCH_EXAMPLES.map((example) => (
            <div
              key={example.title}
              className="p-4 rounded-xl border border-slate-200 hover:border-blue-300 transition-colors flex flex-col justify-between gap-3"
            >
              <div>
                <h4 className="text-sm font-semibold text-slate-900">{example.title}</h4>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{example.description}</p>
              </div>
              <button
                type="button"
                onClick={() => onApplySearchExample(example.preset)}
                className="min-h-[40px] px-3.5 py-2 bg-slate-900 hover:bg-blue-600 text-white text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-2 transition-colors cursor-pointer self-start"
              >
                <Search className="w-3.5 h-3.5" /> Try This Search
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Error Explanations */}
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600" />
            <h3 className="text-base font-bold text-slate-900">Common Messages & What To Do</h3>
          </div>
          <div className="space-y-3">
            {ERROR_EXPLANATIONS.map((err) => (
              <div key={err.issue} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-xs font-semibold text-slate-900">{err.issue}</div>
                <div className="text-xs text-slate-600">{err.meaning}</div>
                <div className="text-xs font-medium text-blue-700">Fix: {err.fix}</div>
              </div>
            ))}
          </div>
        </div>

        {/* FAQ + Support Contact */}
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
            <div className="flex items-center gap-2 mb-1">
              <HelpCircle className="w-4 h-4 text-blue-600" />
              <h3 className="text-base font-bold text-slate-900">Frequently Asked Questions</h3>
            </div>
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className="border border-slate-200 rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full px-4 py-3 text-left flex items-center justify-between gap-3 bg-white hover:bg-slate-50 cursor-pointer min-h-[44px]"
                  >
                    <span className="text-xs sm:text-sm font-semibold text-slate-900">{item.q}</span>
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-3.5 text-xs text-slate-600 leading-relaxed bg-slate-50 border-t border-slate-100 pt-2.5">
                      {item.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Configurable Support Card */}
          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
            <h3 className="text-base font-bold text-slate-900">
              {supportConfig?.organizationName || 'Support & Assistance'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Need help with your account, team permissions, or custom discovery quotas?
            </p>
            <div className="space-y-2 text-xs text-slate-700 pt-1">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-slate-400" />
                <span>Support hours: {supportConfig?.supportHours || 'Monday–Friday, 9:00 AM – 6:00 PM'}</span>
              </div>
              {supportConfig?.supportEmail && (
                <div className="flex items-center gap-2">
                  <Mail className="w-4 h-4 text-blue-600" />
                  <a
                    href={`mailto:${supportConfig.supportEmail}`}
                    className="font-semibold text-blue-600 hover:underline"
                  >
                    {supportConfig.supportEmail}
                  </a>
                </div>
              )}
              {supportConfig?.supportPortalUrl && (
                <div className="flex items-center gap-2">
                  <ExternalLink className="w-4 h-4 text-blue-600" />
                  <a
                    href={supportConfig.supportPortalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-blue-600 hover:underline"
                  >
                    Open Support Portal
                  </a>
                </div>
              )}
              {supportConfig?.documentationUrl && (
                <div className="flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-blue-600" />
                  <a
                    href={supportConfig.documentationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-blue-600 hover:underline"
                  >
                    Read Documentation
                  </a>
                </div>
              )}
              {!supportConfig?.supportEmail && !supportConfig?.supportPortalUrl && !supportConfig?.documentationUrl && (
                <p className="text-xs text-slate-500 pt-1">
                  Contact your workspace administrator to configure direct support links or email routing for your organization.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
