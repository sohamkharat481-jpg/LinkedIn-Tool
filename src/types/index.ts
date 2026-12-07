/**
 * Core type definitions for LinkedIn Lead Finder
 */

export type SeniorityLevel = 'Entry' | 'Manager' | 'Senior' | 'Director' | 'VP' | 'C-Level';

export type CompanySizeRange = '1-10' | '11-50' | '51-200' | '201-500' | '501-1000' | '1001+';

export type LeadStatus = 'Not Contacted' | 'Contacted' | 'Follow-up Required' | 'Replied' | 'Interested' | 'Not Interested' | 'Converted';

export type FieldVerificationStatus = 'VERIFIED' | 'FOUND_NOT_VERIFIED' | 'NOT_FOUND' | 'LOOKUP_FAILED';

export type ExportSelectionMode = 'current_generated' | 'selected_customized';

export interface LeadFilter {
  jobTitles: string[];
  industry: string[];
  country: string;
  city?: string;
  companyName?: string;
  minInstagramFollowers?: number;
  maxInstagramFollowers?: number;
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
  // Separated profile discovery vs follower count retrieval status & provenance
  instagramProfileStatus?: InstagramProfileStatus;
  instagramFollowerStatus?: InstagramFollowerStatus;
  instagramFollowers?: number;
  instagramFollowersSource?: string;
  instagramFollowersRetrievedAt?: string;
  instagramFollowerErrorReason?: string;
  instagramFollowerApiAttempted?: boolean;
  instagramFollowerErrorCategory?: InstagramFollowerErrorCategory;
  // B2B Lead Relevance & Historical Intelligence
  relevanceScore?: number;
  relevanceExplanation?: string;
  relevanceBreakdown?: RelevanceBreakdown;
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

export type InstagramFollowerStatus =
  | 'RETRIEVED'
  | 'FOLLOWER_COUNT_UNAVAILABLE'
  | 'NOT_CHECKED';

export type InstagramFollowerErrorCategory =
  | 'AUTH_ERROR'
  | 'PERMISSION_ERROR'
  | 'RATE_LIMIT'
  | 'NOT_CONFIGURED'
  | 'UNAVAILABLE'
  | 'TIMEOUT'
  | 'NOT_FOUND';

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
  instagramFollowerStatus?: InstagramFollowerStatus;
  instagramFollowers?: number;
  instagramFollowersSource?: string;
  instagramFollowersRetrievedAt?: string;
  instagramFollowerErrorReason?: string;
  // B2B Lead Relevance & Historical Intelligence
  relevanceScore?: number;
  relevanceExplanation?: string;
  relevanceBreakdown?: RelevanceBreakdown;
  b2bClassification?: B2BLeadClassification;
  isDeceased?: boolean;
  dateOfDeath?: string;
  dateOfBirth?: string;
  entityPeriod?: EntityPeriod;
  activeEvidence?: string;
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

export interface Workspace {
  id: string;
  organizationId: string;
  name: string;
  description: string;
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
  instagramFollowersUnavailable: number;
  instagramFollowersBelowMin: number;
  instagramFollowersAboveMax: number;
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
  followerCountRetrieved: number;
  instagramFollowersUnavailable?: number;
  excludedByFollowerRange: number;
  followerFilterActive?: boolean;
  followerRangeMin?: number;
  followerRangeMax?: number;
  instagramFollowersWithinRange?: number;
  instagramFollowersBelowMin?: number;
  instagramFollowersAboveMax?: number;
  instagramFollowersExcludedUnavailable?: number;
  followerApiRequestsAttempted?: number;
  followerApiAuthFailures?: number;
  followerApiPermissionFailures?: number;
  followerApiUnavailableProfiles?: number;
  followerApiRateLimits?: number;
  followerApiOtherFailures?: number;
  followerApiStatus?:
    | 'OK'
    | 'PARTIAL'
    | 'AUTH_FAILED'
    | 'PERMISSION_FAILED'
    | 'RATE_LIMITED'
    | 'NOT_CONFIGURED'
    | 'UNAVAILABLE'
    | 'SKIPPED';
  followerApiFailureMessage?: string;
  finalQualifyingLeads: number;
  reconciled: boolean;
  reconciledSummaryMatchesDetailed?: boolean;
  secondaryIssues?: {
    alsoMissingEmail: number;
    alsoMissingPhone: number;
    alsoMissingWebsite: number;
    enrichmentIncomplete: number;
    followerCountUnavailable: number;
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
  instagramDiscoveryStatus: InstagramProfileStatus;
  followerCount?: number;
  followerExtractionStatus: InstagramFollowerStatus;
  followerFailureReason?: string;
  followerErrorCategory?: InstagramFollowerErrorCategory;
  followerRange?: { min?: number; max?: number };
  followerFilteringDecision?: 'Within Range' | 'Below Range' | 'Above Range' | 'Unavailable' | 'Unrestricted';
  followerSource?: string;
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
  excludedInstagramFollowers?: number;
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

export type InstagramGraphConnectionStatus =
  | 'Not Configured'
  | 'Not Tested'
  | 'Connected'
  | 'REAUTHORIZATION_REQUIRED'
  | 'Authentication Failed'
  | 'Permission Error'
  | 'Rate Limited'
  | 'Error';

export interface InstagramGraphRuntimeStats {
  apiSuccesses: number;
  permissionErrors: number;
  unavailableProfiles: number;
  authFailures: number;
  rateLimits: number;
}

export type InstagramGraphAuthModel =
  | 'Facebook Login (graph.facebook.com)'
  | 'Instagram Login (graph.instagram.com)';

export interface InstagramGraphRequestDiagnostic {
  endpoint: string;
  requestedFields: string;
  httpStatus: number | null;
  errorType: string | null;
  errorCode: number | null;
  errorSubcode: number | null;
  fbtraceId: string | null;
  errorMessage: string | null;
  occurredAt: string;
}

export interface InstagramGraphPermissionDiagnostics {
  authModel: InstagramGraphAuthModel;
  checked: boolean;
  endpoint: string;
  grantedPermissions: string[];
  declinedPermissions: string[];
  requiredPermissions: string[];
  missingRequiredPermissions: string[];
  allRequiredGranted: boolean | null;
  checkError: string | null;
}

export interface InstagramGraphLinkedPageInfo {
  pageIdMasked: string;
  pageName: string;
  igBusinessAccountIdMasked: string | null;
  igUsername: string | null;
  matchesTarget: boolean;
}

export interface InstagramGraphPageAssociation {
  checked: boolean;
  endpoint: string;
  status: 'Linked' | 'Not Linked' | 'Unavailable' | 'Not Applicable';
  matchedTargetAccount: boolean;
  pages: InstagramGraphLinkedPageInfo[];
  checkError: string | null;
}

export interface InstagramGraphDiagnostics {
  configured: boolean;
  hasAccessToken: boolean;
  hasAccountId: boolean;
  accountIdValidFormat: boolean;
  accountIdMasked: string | null;
  apiVersion: string;
  endpointHost?: 'graph.facebook.com' | 'graph.instagram.com';
  authModel?: InstagramGraphAuthModel;
  connectionStatus: InstagramGraphConnectionStatus;
  connectedAccountVerified?: boolean;
  businessDiscoveryStatus?: InstagramGraphConnectionStatus;
  businessDiscoveryAccessible?: boolean;
  authenticated: boolean | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  lastErrorCode: number | null;
  lastErrorSubcode?: number | null;
  lastFbtraceId?: string | null;
  lastTestedUsername: string | null;
  lastFollowerCountReturned: boolean | null;
  lastFollowerCount: number | null;
  lastAccountProfile?: {
    id?: string;
    username?: string;
    name?: string;
    followersCount?: number;
  } | null;
  lastRequestDiagnostic?: InstagramGraphRequestDiagnostic | null;
  permissionDiagnostics?: InstagramGraphPermissionDiagnostics | null;
  pageAssociation?: InstagramGraphPageAssociation | null;
  diagnosisSummary?: string | null;
  reauthorizationRequired?: boolean;
  tokenExpired?: boolean;
  tokenRevoked?: boolean;
  tokenExpiresAt?: string | null;
  tokenSource?: 'supabase' | 'environment' | 'none';
  persistedInDatabase?: boolean;
  encryptionConfigured?: boolean;
  runtimeStats?: InstagramGraphRuntimeStats;
}

export interface InstagramGraphValidationResult {
  configured: boolean;
  hasAccessToken: boolean;
  hasAccountId: boolean;
  accountIdValidFormat: boolean;
  accountIdMasked: string | null;
  apiVersion: string;
  endpointHost?: 'graph.facebook.com' | 'graph.instagram.com';
  authModel?: InstagramGraphAuthModel;
  connectionStatus: Exclude<InstagramGraphConnectionStatus, 'Not Tested'>;
  connectedAccountVerified?: boolean;
  businessDiscoveryStatus?: Exclude<InstagramGraphConnectionStatus, 'Not Tested'>;
  authenticated: boolean;
  reauthorizationRequired?: boolean;
  tokenExpired?: boolean;
  tokenRevoked?: boolean;
  tokenExpiresAt?: string | null;
  tokenSource?: 'supabase' | 'environment' | 'none';
  persistedInDatabase?: boolean;
  readbackVerified?: boolean;
  encryptionConfigured?: boolean;
  accountProfile?: {
    id?: string;
    username?: string;
    name?: string;
    followersCount?: number;
  };
  businessDiscoveryTested: boolean;
  businessDiscoveryAccessible?: boolean;
  testedUsername: string | null;
  followerCountReturned: boolean;
  followerCount: number | null;
  errorCategory?: InstagramFollowerErrorCategory;
  errorCode?: number | null;
  errorSubcode?: number | null;
  fbtraceId?: string | null;
  errorMessage: string | null;
  requestDiagnostic?: InstagramGraphRequestDiagnostic | null;
  permissionDiagnostics?: InstagramGraphPermissionDiagnostics | null;
  pageAssociation?: InstagramGraphPageAssociation | null;
  diagnosisSummary?: string | null;
  checkedAt: string;
  durationMs: number;
}


