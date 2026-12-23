/**
 * Core type definitions for LinkedIn Lead Finder
 */

export type SeniorityLevel = 'Entry' | 'Manager' | 'Senior' | 'Director' | 'VP' | 'C-Level';

export type CompanySizeRange = '1-10' | '11-50' | '51-200' | '201-500' | '501-1000' | '1001+';

export type LeadStatus = 'Not Contacted' | 'Contacted' | 'Follow-up Required' | 'Replied' | 'Interested' | 'Not Interested' | 'Converted';

export type FieldVerificationStatus = 'VERIFIED' | 'FOUND_NOT_VERIFIED' | 'NOT_FOUND' | 'LOOKUP_FAILED';

export type ExportSelectionMode = 'current_generated' | 'selected_customized' | 'complete_client';

export type FollowUpStatus = 'None' | 'Pending' | 'Scheduled' | 'Completed';

export interface LeadFilter {
  jobTitles: string[];
  industry: string[];
  country: string;
  city?: string;
  companyName?: string;
  companyWebsite?: string;
  seniority: SeniorityLevel[];
  companySize: CompanySizeRange[];
  maxLeads: number;
  keywords?: string;
}

export type B2BLeadClassification = 'Discovered' | 'Relevant' | 'Contact Available' | 'Qualified Prospect';
export type EntityPeriod = 'modern' | 'historical' | 'deceased';

export interface RelevanceBreakdown {
  occupationMatch: boolean;
  occupationPoints: number;
  nicheMatch: boolean;
  nichePoints: number;
  websiteAvailable: boolean;
  websitePoints: number;
  activityEvidence: boolean;
  activityPoints: number;
  details: string[];
}

export interface LeadQualityBreakdown {
  jobTitleScore: number;
  jobTitleDetails: string;
  industryScore: number;
  industryDetails: string;
  companyScore: number;
  companyDetails: string;
  locationScore: number;
  locationDetails: string;
  emailScore: number;
  emailDetails: string;
  phoneScore: number;
  phoneDetails: string;
  websiteScore: number;
  websiteDetails: string;
  linkedInScore: number;
  linkedInDetails: string;
  completenessScore: number;
  completenessDetails: string;
  totalScore: number;
  tier: 'High' | 'Medium' | 'Low' | 'Needs Review';
}

export interface RawLead {
  fullName: string;
  headline: string;
  currentJobTitle: string;
  companyName: string;
  location: string;
  profileUrl: string;
  connectionsOrFollowers?: string;
  lastActivityDate?: string;
  source?: string;
  seniority?: SeniorityLevel;
  leadType?: 'business';
  businessCategory?: string;
  businessWebsite?: string;
  businessPhone?: string;
  businessAddress?: string;
  businessCity?: string;
  businessState?: string;
  businessCountry?: string;
  latitude?: number;
  longitude?: number;
  businessEmail?: string;
  emailSourceUrl?: string;
  linkedInProfileUrl?: string;
  contactPerson?: string;
  contactPageUrl?: string;
  contactSource?: string;
  contactVerificationStatus?: 'Available' | 'Not found' | 'Not listed' | 'Not checked' | 'Verification failed';
  phoneVerificationStatus?: FieldVerificationStatus;
  emailVerificationStatus?: FieldVerificationStatus;
  websiteVerificationStatus?: FieldVerificationStatus;
  linkedInVerificationStatus?: FieldVerificationStatus;
  lastVerifiedAt?: string;
  enrichmentSource?: string;
  enrichedAt?: string;
  otherSocialUrls?: string[];
  // Export session & customization tracking
  generationBatchId?: string;
  createdAt?: string;
  customizedAt?: string;
  exportEligible?: boolean;
  // Business Instagram Discovery (Source Association vs Platform Verification separated)
  instagramUsername?: string;
  instagramProfileUrl?: string;
  instagramVerificationStatus?: InstagramVerificationStatus;
  instagramSourceStatus?: InstagramSourceStatus;
  instagramPlatformStatus?: InstagramPlatformStatus;
  instagramPlatformCheckedAt?: string;
  instagramVerificationEvidence?: string;
  instagramDiscoverySource?: string;
  instagramLastCheckedAt?: string;
  // Separated Instagram profile discovery status & provenance
  instagramProfileStatus?: InstagramProfileStatus;
  instagramSourceUrl?: string;
  instagramOwnershipScore?: number;
  // B2B Lead Relevance & Historical Intelligence
  relevanceScore?: number;
  relevanceExplanation?: string;
  relevanceBreakdown?: RelevanceBreakdown;
  qualityScore?: number;
  qualityBreakdown?: LeadQualityBreakdown;
  b2bClassification?: B2BLeadClassification;
  isDeceased?: boolean;
  dateOfDeath?: string;
  dateOfBirth?: string;
  entityPeriod?: EntityPeriod;
  activeEvidence?: string;
  websiteFetchError?: string;
  websiteFetchStatus?: string;
  emailExtractionStatus?: string;
  enrichmentDurationMs?: number;
  enrichmentError?: string;
  id?: string;
}

export type InstagramProfileStatus =
  | 'PROFILE_FOUND'
  | 'NOT_FOUND'
  | 'LOOKUP_FAILED'
  | 'NOT_CHECKED';

export type InstagramSourceStatus =
  | 'Source Confirmed'
  | 'Needs Review'
  | 'Unconfirmed'
  | 'Not Found'
  | 'Lookup Failed'
  | 'Not Checked';

export type InstagramPlatformStatus =
  | 'Platform Verified'
  | 'Unverified (Login Wall / SPA)'
  | 'Unverified (Rate Limited)'
  | 'Not Found (404)'
  | 'Platform Check Failed'
  | 'Not Checked';

export type InstagramVerificationStatus =
  | 'Source Confirmed'
  | 'Verified'
  | 'Needs Review'
  | 'Unverified'
  | 'Not Found'
  | 'Lookup Failed'
  | 'Not Checked';

export interface LeadRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  clientId: string;
  searchId?: string;
  fullName: string;
  headline: string;
  currentJobTitle: string;
  companyName: string;
  location: string;
  profileUrl: string;
  connectionsOrFollowers: string;
  lastActivityDate: string;
  dateAdded: string;
  status: LeadStatus;
  notes: string;
  source: string;
  seniority?: SeniorityLevel;
  leadType?: 'business';
  businessCategory?: string;
  businessWebsite?: string;
  businessPhone?: string;
  businessAddress?: string;
  businessCity?: string;
  businessState?: string;
  businessCountry?: string;
  latitude?: number;
  longitude?: number;
  businessEmail?: string;
  emailSourceUrl?: string;
  linkedInProfileUrl?: string;
  contactPerson?: string;
  contactPageUrl?: string;
  contactSource?: string;
  contactVerificationStatus?: 'Available' | 'Not found' | 'Not listed' | 'Not checked' | 'Verification failed';
  phoneVerificationStatus?: FieldVerificationStatus;
  emailVerificationStatus?: FieldVerificationStatus;
  websiteVerificationStatus?: FieldVerificationStatus;
  linkedInVerificationStatus?: FieldVerificationStatus;
  lastVerifiedAt?: string;
  enrichmentSource?: string;
  enrichedAt?: string;
  otherSocialUrls?: string[];
  // Export session & customization tracking
  generationBatchId?: string;
  createdAt?: string;
  customizedAt?: string;
  exportEligible?: boolean;
  // Business Instagram Discovery (Source Association vs Platform Verification separated)
  instagramUsername?: string;
  instagramProfileUrl?: string;
  instagramVerificationStatus?: InstagramVerificationStatus;
  instagramSourceStatus?: InstagramSourceStatus;
  instagramPlatformStatus?: InstagramPlatformStatus;
  instagramPlatformCheckedAt?: string;
  instagramVerificationEvidence?: string;
  instagramDiscoverySource?: string;
  instagramLastCheckedAt?: string;
  instagramProfileStatus?: InstagramProfileStatus;
  instagramSourceUrl?: string;
  instagramOwnershipScore?: number;
  // B2B Lead Relevance & Historical Intelligence
  relevanceScore?: number;
  relevanceExplanation?: string;
  relevanceBreakdown?: RelevanceBreakdown;
  qualityScore?: number;
  qualityBreakdown?: LeadQualityBreakdown;
  b2bClassification?: B2BLeadClassification;
  isDeceased?: boolean;
  dateOfDeath?: string;
  dateOfBirth?: string;
  entityPeriod?: EntityPeriod;
  activeEvidence?: string;
  followUpStatus?: FollowUpStatus;
  followUpDate?: string;
}

export interface Client {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  niche: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  leadsCount?: number;
  searchesCount?: number;
}

export interface SearchHistoryRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  clientId: string;
  clientName: string;
  searchDate: string;
  filters: LeadFilter;
  candidatesFound: number;
  validLeads: number;
  duplicatesRemoved: number;
  finalLeadCount: number;
  createdBy: string;
  leads?: LeadRecord[];
}

export interface Organization {
  id: string;
  name: string;
  description?: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export type TeamMemberRole = 'owner' | 'admin' | 'member';

export interface TeamMember {
  id: string;
  organizationId: string;
  userId: string;
  role: TeamMemberRole;
  email?: string;
  fullName?: string;
  avatarUrl?: string;
  createdAt: string;
}

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export interface TeamInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: TeamMemberRole;
  invitedBy: string;
  status: InvitationStatus;
  token: string;
  expiresAt: string;
  createdAt: string;
}

export interface WorkspacePreferences {
  agencyName?: string;
  industry?: string;
  defaultCountry?: string;
  defaultMaxLeads?: number;
  preferredDiscoveryMode?: 'unified' | 'business' | 'wikidata';
  onboardingCompleted?: boolean;
  onboardingCompletedSteps?: number[];
  onboardingSkippedSteps?: number[];
  onboardingUpdatedAt?: string;
}

export interface Workspace {
  id: string;
  organizationId: string;
  name: string;
  description: string;
  agencyName?: string;
  industry?: string;
  preferences?: WorkspacePreferences;
}

export interface GoogleIntegration {
  id: string;
  organizationId: string;
  workspaceId: string;
  clientId: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  sheetTitle: string;
  lastExportedAt: string;
}

export interface ExportHistoryRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  clientId: string;
  spreadsheetId: string;
  exportedLeadsCount: number;
  skippedDuplicatesCount: number;
  exportedByEmail: string;
  createdAt: string;
}

export interface SearchProgressState {
  step: number; // 1 to 5
  message: string;
  candidatesFound?: number;
  validLeads?: number;
  duplicatesRemoved?: number;
  finalLeadCount?: number;
}

export interface LeadProviderConfig {
  providerType: 'salespilot-maps' | 'wikidata' | 'apollo';
  apiKey?: string;
  customEndpoint?: string;
}

export interface LeadExclusionBreakdown {
  missingEmail: number;
  missingPhone: number;
  missingWebsite: number;
  invalidEmail: number;
  invalidPhone: number;
  invalidWebsite: number;
  instagramNotFound: number;
  duplicate: number;
  otherErrors: number;
  totalExcluded: number;
}

export interface LeadSearchReport {
  candidatesDiscovered: number;
  successfullyEnriched: number;
  missingEmail: number;
  missingPhone: number;
  missingWebsite: number;
  instagramProfileFound: number;
  finalQualifyingLeads: number;
  reconciled: boolean;
  reconciledSummaryMatchesDetailed?: boolean;
  secondaryIssues?: {
    alsoMissingEmail: number;
    alsoMissingPhone: number;
    alsoMissingWebsite: number;
    enrichmentIncomplete: number;
  };
  exclusionBreakdown: LeadExclusionBreakdown;
}

export interface PerLeadEnrichmentDiagnostic {
  businessName: string;
  website?: string;
  websiteFetchStatus: string;
  emailExtractionStatus: string;
  extractedEmail?: string;
  emailSourceUrl?: string;
  instagramUsername?: string;
  instagramProfileUrl?: string;
  instagramSourceUrl?: string;
  instagramDiscoveryStatus: InstagramProfileStatus;
  instagramPlatformStatus?: InstagramPlatformStatus;
  instagramDiscoveryEvidence?: string;
  finalQualificationStatus: 'QUALIFIED' | 'EXCLUDED';
  exactRejectionReason: string | null;
  secondaryIssues?: string[];
  durationMs?: number;
}

export interface PipelineStageTrace {
  stage: string;
  requestReceived: string;
  providerInvoked: string;
  responseStatus: string;
  recordsProcessed: number;
  successfulRecords: number;
  errorMessages: string[];
  durationMs: number;
}

export interface BuildVersionInfo {
  appVersion: string;
  buildTag: string;
  commitSha: string | null;
  commitShortSha: string | null;
  gitRef: string | null;
  deploymentId: string | null;
  environment: string;
  runtime: string;
  timestamp: string;
}

export interface DeduplicationResult {
  rawCandidatesCount: number;
  validRecordsCount: number;
  duplicateProfilesRemoved: number;
  duplicatePeopleRemoved: number;
  duplicateBusinessesRemoved: number;
  totalDuplicatesRemoved: number;
  totalBusinessesDiscovered?: number;
  leadsMeetingMandatoryRequirements?: number;
  excludedMissingEmail?: number;
  excludedMissingPhone?: number;
  excludedMissingWebsite?: number;
  finalUniqueLeads: RawLead[];
  exclusionBreakdown: LeadExclusionBreakdown;
  searchReport: LeadSearchReport;
  perLeadDiagnostics?: PerLeadEnrichmentDiagnostic[];
}

export interface GoogleSheetExportResult {
  success: boolean;
  spreadsheetId: string;
  spreadsheetUrl: string;
  addedCount: number;
  skippedDuplicatesCount: number;
  message: string;
  updatedRows?: number;
  skippedInvalidCount?: number;
  validationWarnings?: string[];
  formattingApplied?: boolean;
  formattingWarning?: string;
  sheetTabs?: Array<{ sheetId: number; title: string }>;
}

export interface ProviderStatusInfo {
  configured: boolean;
  providerName: string;
  status: 'Connected' | 'Not Configured' | 'Not Tested' | 'Error';
  message: string;
  isMock: boolean;
  endpointStatus: string;
  authStatus: string;
  lastSuccessfulRequest: string;
  lastError: string;
  responseTimeMs: string | number;
  isExternal: boolean;
}

export type PlanTierId = 'starter' | 'growth' | 'agency' | 'enterprise';

export interface PlanLimits {
  maxWorkspaces: number;
  maxClients: number;
  maxTeamMembers: number;
  maxLeadsPerSearch: number;
  monthlySearchLimit: number;
  monthlyExportLimit: number;
}

export interface PlanTierConfig {
  id: PlanTierId;
  name: string;
  tagline: string;
  limits: PlanLimits;
}

export interface WorkspacePlanUsage {
  workspaceId: string;
  tier: PlanTierId;
  tierName: string;
  limits: PlanLimits;
  enforcementEnabled: boolean;
  usage: {
    workspacesCount: number;
    clientsCount: number;
    teamMembersCount: number;
    savedLeadsCount: number;
    searchesThisMonth: number;
    exportsThisMonth: number;
  };
}

export interface SupportConfig {
  supportEmail: string;
  supportPortalUrl: string;
  documentationUrl: string;
  supportHours: string;
  organizationName: string;
}



