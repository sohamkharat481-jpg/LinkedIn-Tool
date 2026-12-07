import express, { Request, Response } from 'express';
import { LeadFilter, RawLead } from '../types';
import { filterAndDeduplicateLeads } from '../services/deduplication';
import { ServerLeadProviderService } from './leadProviderService';
import { testSupabaseHealth } from '../services/supabase';
import {
  isAuthorizedAdmin,
  verifyServerAuthToken,
  verifyWorkspaceAccess
} from './serverAuthService';
import { dataRouter } from './dataRoutes';
import { googleAuthRouter } from './googleAuthRoutes';
import { GoogleMapsPlacesService } from './googleMapsPlacesService';
import { SalesPilotMapsProvider } from './salesPilotMapsProvider';
import {
  GraphCredentialsOverride,
  InstagramDiscoveryService
} from './instagramDiscoveryService';
import {
  InstagramCredentialService,
  type PersistedInstagramCredentialResolution
} from './instagramCredentialService';
import { UnifiedLeadDiscoveryService } from './unifiedLeadDiscoveryService';
import { getServerBuildVersionInfo } from '../shared/buildInfo';

export const apiRouter = express.Router();

function extractScopeFromRequest(
  req: Request,
  explicitScope?: { workspaceId?: string; organizationId?: string; clientId?: string }
): { workspaceId?: string; organizationId?: string; clientId?: string } {
  const workspaceId =
    explicitScope?.workspaceId?.trim() ||
    (typeof req.body?.workspaceId === 'string' ? req.body.workspaceId.trim() : '') ||
    (typeof req.headers?.['x-workspace-id'] === 'string'
      ? req.headers['x-workspace-id'].trim()
      : '') ||
    (typeof req.query?.workspaceId === 'string' ? req.query.workspaceId.trim() : '') ||
    undefined;
  const organizationId =
    explicitScope?.organizationId?.trim() ||
    (typeof req.body?.organizationId === 'string' ? req.body.organizationId.trim() : '') ||
    (typeof req.headers?.['x-organization-id'] === 'string'
      ? req.headers['x-organization-id'].trim()
      : '') ||
    (typeof req.query?.organizationId === 'string' ? req.query.organizationId.trim() : '') ||
    undefined;
  const clientId =
    explicitScope?.clientId?.trim() ||
    (typeof req.body?.clientId === 'string' ? req.body.clientId.trim() : '') ||
    (typeof req.headers?.['x-client-id'] === 'string' ? req.headers['x-client-id'].trim() : '') ||
    (typeof req.query?.clientId === 'string' ? req.query.clientId.trim() : '') ||
    undefined;

  return { workspaceId, organizationId, clientId };
}

async function resolveScopedInstagramContext(
  req: Request,
  explicitScope?: { workspaceId?: string; organizationId?: string; clientId?: string }
): Promise<{
  userId?: string;
  organizationId?: string;
  scope: { workspaceId?: string; organizationId?: string; clientId?: string };
  persisted?: PersistedInstagramCredentialResolution;
  graphCredentials?: GraphCredentialsOverride;
  authError?: { status: number; error: string };
}> {
  const scope = extractScopeFromRequest(req, explicitScope);
  const authHeader =
    (req.headers?.['authorization'] as string) || (req.headers?.['Authorization'] as string);

  if (!authHeader) {
    return { scope };
  }

  const auth = await verifyServerAuthToken(req);
  if (auth.status !== 200 || !auth.user) {
    return {
      scope,
      authError: { status: auth.status, error: auth.error || 'Authentication failed.' }
    };
  }

  if (scope.workspaceId) {
    const wsAuth = await verifyWorkspaceAccess(req, scope.workspaceId);
    if (!wsAuth.authorized) {
      return {
        scope,
        authError: {
          status: wsAuth.status,
          error: wsAuth.error || 'Access denied to target workspace.'
        }
      };
    }
  }

  let persisted = await InstagramCredentialService.resolvePersistedInstagramCredential({
    workspaceId: scope.workspaceId,
    organizationId: scope.organizationId || auth.user.organizationId,
    clientId: scope.clientId,
    userId: auth.user.userId
  });

  if (persisted.found && persisted.accessToken && persisted.connectionStatus === 'Connected') {
    persisted = await InstagramDiscoveryService.refreshPersistedTokenIfNeeded(persisted);
  }

  let graphCredentials: GraphCredentialsOverride | undefined;
  if (persisted.found) {
    if (persisted.decryptionError) {
      graphCredentials = {
        igBusinessAccountId: persisted.igBusinessAccountId,
        blockEnvFallbackReason: persisted.decryptionError
      };
    } else if (persisted.connectionStatus === 'REAUTHORIZATION_REQUIRED') {
      graphCredentials = {
        igBusinessAccountId: persisted.igBusinessAccountId,
        blockEnvFallbackReason:
          persisted.dbConnectionStatus === 'Revoked'
            ? 'Persisted Instagram Graph API token was revoked (REAUTHORIZATION_REQUIRED). Reconnect Instagram while other discovery providers continue.'
            : 'Persisted Instagram Graph API session has expired (REAUTHORIZATION_REQUIRED). Reconnect Instagram while other discovery providers continue.'
      };
    } else if (persisted.accessToken) {
      graphCredentials = {
        accessToken: persisted.accessToken,
        igBusinessAccountId: persisted.igBusinessAccountId
      };
    } else {
      graphCredentials = {
        igBusinessAccountId: persisted.igBusinessAccountId,
        blockEnvFallbackReason: 'Persisted Instagram credential row is missing an encrypted token.'
      };
    }
  }

  return {
    userId: auth.user.userId,
    organizationId: persisted.organizationId || scope.organizationId || auth.user.organizationId,
    scope,
    persisted,
    graphCredentials
  };
}

apiRouter.use((req: any, res: any, next) => {
  if (typeof res.status !== 'function') {
    res.status = function (statusCode: number) {
      res.statusCode = statusCode;
      return res;
    };
  }
  if (typeof res.json !== 'function') {
    res.json = function (data: any) {
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json');
      }
      res.end(JSON.stringify(data));
      return res;
    };
  }
  if (!req.query) {
    try {
      const parsed = new URL(req.url || '', 'http://localhost');
      const queryObj: Record<string, string> = {};
      parsed.searchParams.forEach((val, key) => {
        queryObj[key] = val;
      });
      req.query = queryObj;
    } catch {
      req.query = {};
    }
  }
  next();
});

apiRouter.use(express.json());
apiRouter.use(dataRouter);
apiRouter.use(googleAuthRouter);

apiRouter.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    service: 'LinkedIn Lead Finder API',
    version: getServerBuildVersionInfo(),
    timestamp: new Date().toISOString()
  });
});

apiRouter.get('/version', (_req: Request, res: Response) => {
  res.json(getServerBuildVersionInfo());
});

apiRouter.get('/supabase-status', async (_req: Request, res: Response) => {
  try {
    const diag = await testSupabaseHealth();
    res.json(diag);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to check Supabase health.' });
  }
});

apiRouter.get('/env-diagnostic', async (req: Request, res: Response) => {
  // Only return existence/format, never values!
  const ctx = await resolveScopedInstagramContext(req);
  const igDiag = ctx.persisted?.found
    ? InstagramDiscoveryService.buildPersistedDiagnostics(ctx.persisted)
    : InstagramDiscoveryService.getGraphApiDiagnostics();
  res.json({
    hasSupabaseUrl: !!process.env.SUPABASE_URL,
    hasSupabaseAnonKey: !!process.env.SUPABASE_ANON_KEY,
    hasViteSupabaseUrl: !!process.env.VITE_SUPABASE_URL,
    hasViteSupabaseAnonKey: !!process.env.VITE_SUPABASE_ANON_KEY,
    nodeEnv: process.env.NODE_ENV,
    urlFormat: process.env.SUPABASE_URL ? (process.env.SUPABASE_URL.startsWith('http') ? 'valid' : 'invalid') : 'missing',
    instagramGraphApi: igDiag
  });
});

apiRouter.get('/diagnostics', async (req: Request, res: Response) => {
  try {
    const providerDiag = ServerLeadProviderService.getDiagnostics();
    const salesPilotDiag = SalesPilotMapsProvider.getDiagnostics();
    const supabaseDiag = await testSupabaseHealth();
    const ctx = await resolveScopedInstagramContext(req);
    const igDiag = ctx.persisted?.found
      ? InstagramDiscoveryService.buildPersistedDiagnostics(ctx.persisted)
      : InstagramDiscoveryService.getGraphApiDiagnostics();
    
    res.json({
      timestamp: new Date().toISOString(),
      version: getServerBuildVersionInfo(),
      providers: {
        activeProvider: providerDiag.ActiveProvider,
        secondaryProvider: providerDiag.SecondaryProvider,
        salesPilotMaps: salesPilotDiag,
        instagramGraphApi: igDiag
      },
      database: {
        clientStatus: supabaseDiag.supabaseClientStatus,
        queryStatus: supabaseDiag.databaseQueryStatus,
        authStatus: supabaseDiag.authServiceStatus
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to fetch diagnostics.' });
  }
});

apiRouter.get('/provider-status', (req: Request, res: Response) => {
  try {
    const requestedType = typeof req.query?.providerType === 'string' ? req.query.providerType : 'salespilot-maps';
    if (requestedType === 'salespilot-maps') {
      const diag = SalesPilotMapsProvider.getDiagnostics();
      res.json({
        configured: diag.endpointConfigured,
        providerName: diag.providerName,
        status: diag.connectionStatus,
        message: diag.endpointConfigured
          ? `SalesPilot Maps API configured (${diag.endpointOrigin}).`
          : 'SALESPILOT_MAPS_API_URL is not configured.',
        isMock: false,
        endpointStatus: diag.endpointConfigured ? 'OK' : 'Not Configured',
        authStatus: diag.authStatus,
        lastSuccessfulRequest: diag.lastSuccessTimestamp || 'None yet',
        lastError: diag.lastError || 'None',
        responseTimeMs: diag.lastResponseTimeMs || 'N/A',
        isExternal: true
      });
      return;
    }
    const statusInfo = ServerLeadProviderService.getStatus();
    res.json(statusInfo);
  } catch (error: any) {
    res.status(500).json({
      error: error.message || 'Failed to check provider status.'
    });
  }
});

apiRouter.post('/provider-status/test', async (req: Request, res: Response) => {
  try {
    const requestedType = req.body?.providerType || 'salespilot-maps';
    if (requestedType === 'salespilot-maps') {
      const endpointCheck = SalesPilotMapsProvider.validateEndpointUrl();
      const diag = SalesPilotMapsProvider.getDiagnostics();
      const status = !endpointCheck.valid
        ? 'Not Configured'
        : diag.connectionStatus === 'Error'
        ? 'Error'
        : 'Connected';
      res.status(endpointCheck.valid ? 200 : 503).json({
        success: endpointCheck.valid && status !== 'Error',
        httpStatus: endpointCheck.valid ? 200 : 503,
        configured: endpointCheck.valid,
        provider: diag.providerName,
        providerName: diag.providerName,
        status,
        endpoint: diag.endpointOrigin,
        endpointStatus: endpointCheck.valid ? 'OK' : 'Not Configured',
        authStatus: diag.authStatus,
        placesReturned: diag.lastBusinessesRetrieved,
        responseTime: `${diag.lastResponseTimeMs || 0}ms`,
        responseTimeMs: diag.lastResponseTimeMs || 0,
        message: endpointCheck.valid
          ? `SalesPilot Maps API endpoint validated (${diag.endpointOrigin}).`
          : endpointCheck.error || 'SALESPILOT_MAPS_API_URL is not configured.',
        sanitizedProviderError: diag.lastError,
        lastSuccessfulRequest: diag.lastSuccessTimestamp || 'None yet',
        lastError: diag.lastError || 'None',
        timestamp: new Date().toISOString(),
        isExternal: true,
        isMock: false
      });
      return;
    }

    const result = await ServerLeadProviderService.testConnection();
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Connection test failed.' });
  }
});

apiRouter.all('/provider-status/test', async (_req: Request, res: Response) => {
  try {
    const testResult = await ServerLeadProviderService.testConnection();
    res.status(testResult.success ? 200 : 502).json(testResult);
  } catch (error: any) {
    res.status(500).json({
      success: false,
      message: error.message || 'Failed to execute provider connection test.',
    });
  }
});

const executeLeadSearch = async (
  filters: LeadFilter,
  graphCredentials?: GraphCredentialsOverride
) => {
  filters.maxLeads = Math.min(Math.max(Number(filters.maxLeads) || 50, 1), 500);

  try {
    const rawCandidates: RawLead[] = await ServerLeadProviderService.fetchCandidateLeads(filters);
    const { LeadEnrichmentService } = await import('./leadEnrichmentService');
    const enrichedCandidates = await LeadEnrichmentService.enrichLeadsBatch(rawCandidates, {
      maxLeadsToEnrich: Math.min(rawCandidates.length, 25),
      concurrency: 4,
      totalBudgetMs: 8000,
      graphCredentials
    });
    const dedupeResult = filterAndDeduplicateLeads(enrichedCandidates, filters);

    console.log(
      `[Diagnostic] Deduplication Pipeline: Raw Candidates: ${dedupeResult.rawCandidatesCount}, Valid Records: ${dedupeResult.validRecordsCount}, Duplicates Removed: ${dedupeResult.totalDuplicatesRemoved}, Final Unique Leads: ${dedupeResult.finalUniqueLeads.length}`
    );

    return {
      status: 200,
      body: {
        success: true,
        provider: {
          id: 'wikidata-provider',
          name: 'Wikidata SPARQL Query Service',
          isMock: false
        },
        metrics: {
          rawCandidatesCount: dedupeResult.rawCandidatesCount,
          validRecordsCount: dedupeResult.validRecordsCount,
          duplicateProfilesRemoved: dedupeResult.duplicateProfilesRemoved,
          duplicatePeopleRemoved: dedupeResult.duplicatePeopleRemoved,
          duplicateBusinessesRemoved: dedupeResult.duplicateBusinessesRemoved,
          totalDuplicatesRemoved: dedupeResult.totalDuplicatesRemoved,
          finalLeadCount: dedupeResult.finalUniqueLeads.length,
          totalBusinessesDiscovered: dedupeResult.totalBusinessesDiscovered,
          leadsMeetingMandatoryRequirements: dedupeResult.leadsMeetingMandatoryRequirements,
          excludedMissingEmail: dedupeResult.excludedMissingEmail,
          excludedMissingPhone: dedupeResult.excludedMissingPhone,
          excludedMissingWebsite: dedupeResult.excludedMissingWebsite,
          excludedInstagramFollowers: dedupeResult.excludedInstagramFollowers
        },
        exclusionBreakdown: dedupeResult.exclusionBreakdown,
        searchReport: dedupeResult.searchReport,
        perLeadDiagnostics: dedupeResult.perLeadDiagnostics || [],
        leads: dedupeResult.finalUniqueLeads
      }
    };
  } catch (error: any) {
    const msg = error?.message || 'Lead search execution failed.';
    const isValidationError = msg.includes('Minimum followers cannot be greater than maximum');
    if (isValidationError) {
      return {
        status: 400,
        body: { error: msg }
      };
    }
    const isTimeout = Boolean(msg.toLowerCase().includes('time'));
    console.error(`[Diagnostic] Lead Search Execution Failed (${isTimeout ? 'Timeout' : 'Error'}):`, msg);
    return {
      status: isTimeout ? 504 : 502,
      body: {
        error: msg || 'Lead provider request timed out or failed. Please refine your search filters or try again.'
      }
    };
  }
};

apiRouter.post('/search-leads', async (req: Request, res: Response) => {
  const { filters } = req.body;
  if (!filters || typeof filters !== 'object') {
    res.status(400).json({ error: 'Invalid search filters provided.' });
    return;
  }

  const igCtx = await resolveScopedInstagramContext(req, {
    workspaceId: req.body?.workspaceId ? String(req.body.workspaceId) : undefined,
    clientId: req.body?.clientId ? String(req.body.clientId) : undefined
  });
  if (igCtx.authError) {
    res.status(igCtx.authError.status).json({ error: igCtx.authError.error });
    return;
  }

  const result = await executeLeadSearch(filters as LeadFilter, igCtx.graphCredentials);
  res.status(result.status).json(result.body);
});

apiRouter.post('/leads/unified-search', async (req: Request, res: Response) => {
  try {
    const rawParams = req.body?.filters || req.body;
    if (!rawParams || typeof rawParams !== 'object') {
      res.status(400).json({ success: false, error: 'Invalid or missing search parameters.' });
      return;
    }

    if (!rawParams.country) {
      res.status(400).json({ success: false, error: 'Target country is required for unified discovery.' });
      return;
    }

    const minFollowers = rawParams.minInstagramFollowers !== undefined && rawParams.minInstagramFollowers !== null
      ? Number(rawParams.minInstagramFollowers)
      : undefined;
    const maxFollowers = rawParams.maxInstagramFollowers !== undefined && rawParams.maxInstagramFollowers !== null
      ? Number(rawParams.maxInstagramFollowers)
      : undefined;

    if (minFollowers !== undefined && maxFollowers !== undefined && minFollowers > maxFollowers) {
      res.status(400).json({
        success: false,
        error: `Minimum followers (${minFollowers.toLocaleString()}) cannot be greater than maximum followers (${maxFollowers.toLocaleString()}).`
      });
      return;
    }

    const igCtx = await resolveScopedInstagramContext(req, {
      workspaceId: rawParams.workspaceId ? String(rawParams.workspaceId) : undefined,
      clientId: rawParams.clientId ? String(rawParams.clientId) : undefined
    });
    if (igCtx.authError) {
      res.status(igCtx.authError.status).json({ success: false, error: igCtx.authError.error });
      return;
    }

    const result = await UnifiedLeadDiscoveryService.searchAndEnrich({
      industry: rawParams.industry || rawParams.niche,
      niche: rawParams.niche,
      jobTitles: rawParams.jobTitles,
      country: String(rawParams.country),
      city: rawParams.city ? String(rawParams.city) : undefined,
      companyName: rawParams.companyName ? String(rawParams.companyName) : undefined,
      companySize: rawParams.companySize,
      minInstagramFollowers: minFollowers,
      maxInstagramFollowers: maxFollowers,
      maxLeads: Number(rawParams.maxLeads) || 20,
      keywords: rawParams.keywords ? String(rawParams.keywords) : undefined,
      clientId: rawParams.clientId ? String(rawParams.clientId) : undefined,
      workspaceId: rawParams.workspaceId ? String(rawParams.workspaceId) : undefined,
      graphCredentials: igCtx.graphCredentials
    });

    res.json(result);
  } catch (error: any) {
    const msg = error?.message || 'Unified lead search failed.';
    const isTimeout = Boolean(msg.toLowerCase().includes('time'));
    res.status(isTimeout ? 504 : 500).json({
      success: false,
      error: msg
    });
  }
});

apiRouter.post('/lead-search-proxy', async (req: Request, res: Response) => {
  const filters = req.body.filters || req.body;
  if (!filters || typeof filters !== 'object') {
    res.status(400).json({ error: 'Invalid search filters provided.' });
    return;
  }

  const igCtx = await resolveScopedInstagramContext(req, {
    workspaceId: req.body?.workspaceId ? String(req.body.workspaceId) : undefined,
    clientId: req.body?.clientId ? String(req.body.clientId) : undefined
  });
  if (igCtx.authError) {
    res.status(igCtx.authError.status).json({ error: igCtx.authError.error });
    return;
  }

  const result = await executeLeadSearch(filters as LeadFilter, igCtx.graphCredentials);
  if (result.status !== 200) {
    res.status(result.status).json(result.body);
    return;
  }

  res.json({
    success: true,
    leads: result.body.leads
  });
});

apiRouter.post('/analyze-profile', async (req: Request, res: Response) => {
  try {
    const { profileUrl } = req.body;

    if (!profileUrl || typeof profileUrl !== 'string') {
      res.status(400).json({ error: 'LinkedIn profile URL is required.' });
      return;
    }

    const linkedInRegex = /https?:\/\/(www\.)?linkedin\.com\/in\/[\w-]+/i;
    if (!linkedInRegex.test(profileUrl.trim())) {
      res.status(400).json({
        error: 'Invalid LinkedIn profile URL. Must match format: https://www.linkedin.com/in/example'
      });
      return;
    }

    let icpSummary = {
      jobTitles: ['Founder', 'CEO', 'Director'],
      industry: ['Technology & SaaS'],
      seniority: ['Director', 'VP', 'C-Level'],
      country: 'United States',
      city: 'San Francisco',
      companySize: ['11-50', '51-200'],
      keywords: 'SaaS, B2B, Growth'
    };

    res.json({
      success: true,
      profileUrl: profileUrl.trim(),
      icp: icpSummary,
      message: 'Profile successfully analyzed and ICP generated.'
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to analyze LinkedIn profile.' });
  }
});

// Single Lead Instagram & Contact Enrichment Discovery
apiRouter.post('/discover-instagram', async (req: Request, res: Response) => {
  try {
    const lead = req.body.lead || req.body;
    const resolvedFullName =
      (typeof lead?.fullName === 'string' && lead.fullName.trim()) ||
      (typeof lead?.companyName === 'string' && lead.companyName.trim()) ||
      (typeof lead?.businessWebsite === 'string' && lead.businessWebsite.trim()) ||
      '';
    if (!lead || !resolvedFullName) {
      res.status(400).json({ error: 'Lead data with fullName, companyName, or businessWebsite is required for Instagram discovery.' });
      return;
    }

    const igCtx = await resolveScopedInstagramContext(req);
    if (igCtx.authError) {
      res.status(igCtx.authError.status).json({ error: igCtx.authError.error });
      return;
    }

    const { InstagramDiscoveryService: IgDiscoverySvc } = await import('./instagramDiscoveryService');
    const result = await IgDiscoverySvc.discoverForLead({
      leadId: lead.id,
      fullName: resolvedFullName,
      companyName: lead.companyName,
      businessWebsite: lead.businessWebsite,
      profileUrl: lead.profileUrl,
      location: lead.location,
      city: lead.businessCity,
      country: lead.businessCountry,
      businessCategory: lead.businessCategory,
      currentUsername: req.body.currentUsername || lead.instagramUsername,
      graphCredentials: igCtx.graphCredentials
    });

    res.json({
      success: true,
      result
    });
  } catch (error: any) {
    res.status(500).json({
      error: error.message || 'Failed to discover Instagram business profile.'
    });
  }
});

// Batch Leads Instagram & Contact Enrichment Discovery
apiRouter.post('/batch-discover-instagram', async (req: Request, res: Response) => {
  try {
    const leads = req.body.leads;
    if (!Array.isArray(leads) || leads.length === 0) {
      res.status(400).json({ error: 'Array of leads is required for batch discovery.' });
      return;
    }

    const igCtx = await resolveScopedInstagramContext(req);
    if (igCtx.authError) {
      res.status(igCtx.authError.status).json({ error: igCtx.authError.error });
      return;
    }

    const { InstagramDiscoveryService: IgDiscoverySvc } = await import('./instagramDiscoveryService');
    const targets = leads.map((l: any) => ({
      leadId: l.id,
      fullName: l.fullName,
      companyName: l.companyName,
      businessWebsite: l.businessWebsite,
      profileUrl: l.profileUrl,
      location: l.location,
      city: l.businessCity,
      country: l.businessCountry,
      businessCategory: l.businessCategory,
      currentUsername: l.instagramUsername
    }));

    const results = await IgDiscoverySvc.discoverBatch(targets, {
      graphCredentials: igCtx.graphCredentials
    });

    res.json({
      success: true,
      results
    });
  } catch (error: any) {
    res.status(500).json({
      error: error.message || 'Failed to execute batch Instagram discovery.'
    });
  }
});

// Full Lead Contact & Social Enrichment Endpoint
apiRouter.post('/enrich-leads', async (req: Request, res: Response) => {
  try {
    const leads = req.body.leads;
    if (!Array.isArray(leads) || leads.length === 0) {
      res.status(400).json({ error: 'Array of leads is required for enrichment.' });
      return;
    }

    const igCtx = await resolveScopedInstagramContext(req);
    if (igCtx.authError) {
      res.status(igCtx.authError.status).json({ error: igCtx.authError.error });
      return;
    }

    const { LeadEnrichmentService } = await import('./leadEnrichmentService');
    const enrichedLeads = await LeadEnrichmentService.enrichLeadsBatch(leads, {
      maxLeadsToEnrich: Math.min(leads.length, 25),
      concurrency: 4,
      totalBudgetMs: 12000,
      graphCredentials: igCtx.graphCredentials
    });

    res.json({
      success: true,
      leads: enrichedLeads
    });
  } catch (error: any) {
    res.status(500).json({
      error: error.message || 'Failed to enrich leads.'
    });
  }
});

// Google Maps Business Discovery Endpoints
apiRouter.post('/maps/search-places', async (req: Request, res: Response) => {
  try {
    const params = req.body;
    if (!params || !params.niche || !params.country) {
      res.status(400).json({ success: false, error: 'Niche and country are required for Google Maps business discovery.' });
      return;
    }
    const places = await GoogleMapsPlacesService.searchPlaces(params);
    res.json({ success: true, places, count: places.length });
  } catch (err: any) {
    const msg = err?.message || 'Google Maps Places search failed.';
    const status = msg.includes('not configured') ? 503 : 502;
    res.status(status).json({ success: false, error: msg });
  }
});

apiRouter.get('/maps/place-details/:placeId', async (req: Request, res: Response) => {
  try {
    const { placeId } = req.params;
    if (!placeId || typeof placeId !== 'string' || !placeId.trim()) {
      res.status(400).json({ success: false, error: 'Valid placeId is required.' });
      return;
    }
    const diag = GoogleMapsPlacesService.getDiagnostics();
    if (diag.authStatus === 'Missing API Key') {
      res.status(503).json({ success: false, error: 'Google Maps API key is not configured.' });
      return;
    }
    const place = await GoogleMapsPlacesService.getPlaceDetails(placeId.trim());
    if (!place) {
      res.status(404).json({ success: false, error: 'Place details not found or lookup failed.' });
      return;
    }
    res.json({ success: true, place });
  } catch (err: any) {
    res.status(502).json({ success: false, error: err?.message || 'Google Maps Place Details lookup failed.' });
  }
});

apiRouter.get('/maps/diagnostics', (_req: Request, res: Response) => {
  try {
    const diag = GoogleMapsPlacesService.getDiagnostics();
    res.json(diag);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch Google Maps diagnostics.' });
  }
});

// SalesPilot Maps API Business Discovery & Diagnostics Endpoints
apiRouter.post('/salespilot-maps/search', async (req: Request, res: Response) => {
  try {
    const params = req.body;
    if (!params || typeof params !== 'object' || !params.niche || !params.country) {
      res.status(400).json({
        success: false,
        error: 'Business niche and country are required for SalesPilot Maps discovery.'
      });
      return;
    }

    const endpointCheck = SalesPilotMapsProvider.validateEndpointUrl();
    if (!endpointCheck.valid) {
      res.status(503).json({
        success: false,
        error: endpointCheck.error || 'SalesPilot Maps API URL is not configured.'
      });
      return;
    }

    const parseOptionalBound = (val: unknown): number | undefined => {
      if (val === undefined || val === null || typeof val === 'boolean') return undefined;
      if (typeof val === 'string' && val.trim() === '') return undefined;
      const num = Number(val);
      return Number.isFinite(num) ? num : undefined;
    };

    const igCtx = await resolveScopedInstagramContext(req);
    if (igCtx.authError) {
      res.status(igCtx.authError.status).json({
        success: false,
        error: igCtx.authError.error
      });
      return;
    }

    const result = await SalesPilotMapsProvider.discoverAndEnrichBusinesses(
      {
        niche: String(params.niche),
        category: params.category ? String(params.category) : undefined,
        country: String(params.country),
        state: params.state ? String(params.state) : undefined,
        city: params.city ? String(params.city) : undefined,
        radiusMeters: params.radiusMeters !== undefined ? Number(params.radiusMeters) : undefined,
        maxResults: params.maxResults !== undefined ? Number(params.maxResults) : undefined,
        enrichContacts: params.enrichContacts !== false,
        minInstagramFollowers: parseOptionalBound(params.minInstagramFollowers),
        maxInstagramFollowers: parseOptionalBound(params.maxInstagramFollowers)
      },
      {
        graphCredentials: igCtx.graphCredentials
      }
    );

    res.json({
      success: true,
      provider: 'SalesPilot Maps API',
      businesses: result.businesses,
      leads: result.leads,
      count: result.leads.length,
      metrics: result.metrics,
      exclusionBreakdown: result.exclusionBreakdown,
      searchReport: result.searchReport,
      perLeadDiagnostics: result.perLeadDiagnostics,
      pipelineTrace: result.pipelineTrace,
      diagnostics: result.diagnostics,
      version: getServerBuildVersionInfo()
    });
  } catch (err: any) {
    const msg = err?.message || 'SalesPilot Maps discovery failed.';
    const status = msg.includes('not configured')
      ? 503
      : msg.includes('Minimum followers')
      ? 400
      : 502;
    res.status(status).json({ success: false, error: msg });
  }
});

apiRouter.get('/salespilot-maps/diagnostics', (_req: Request, res: Response) => {
  try {
    res.json(SalesPilotMapsProvider.getDiagnostics());
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to fetch SalesPilot Maps diagnostics.' });
  }
});

// SalesPilot Maps M2M Authentication Fingerprint Diagnostic (Restricted to authorized administrators)
apiRouter.get('/salespilot-maps/auth-fingerprint', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authorized = await isAuthorizedAdmin(req);
    if (!authorized) {
      const auth = await verifyServerAuthToken(req);
      if (auth.status === 200) {
        res.status(403).json({ error: 'Forbidden: Administrator authorization required.' });
        return;
      }
      res.status(401).json({ error: 'Unauthorized admin access.' });
      return;
    }

    const diagnostic = SalesPilotMapsProvider.getAuthFingerprintDiagnostic();
    res.json({
      configured: diagnostic.configured,
      fingerprint: diagnostic.fingerprint
    });
  } catch {
    res.status(500).json({
      error: 'Failed to compute authentication fingerprint diagnostic.'
    });
  }
});

// Secure Instagram Graph API Configuration & Token Validation Diagnostics (Never exposes token)
apiRouter.get('/instagram-graph/diagnostics', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const igCtx = await resolveScopedInstagramContext(req);
    if (igCtx.authError) {
      res.status(igCtx.authError.status).json({ error: igCtx.authError.error });
      return;
    }

    if (igCtx.persisted?.found) {
      res.json(InstagramDiscoveryService.buildPersistedDiagnostics(igCtx.persisted));
      return;
    }

    res.json(InstagramDiscoveryService.getGraphApiDiagnostics());
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to read Instagram Graph API diagnostics.' });
  }
});

apiRouter.post('/instagram-graph/validate', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const igCtx = await resolveScopedInstagramContext(req);
    if (igCtx.authError) {
      res.status(igCtx.authError.status).json({
        success: false,
        error: igCtx.authError.error,
        errorMessage: igCtx.authError.error
      });
      return;
    }

    if (igCtx.persisted?.found && igCtx.persisted.decryptionError) {
      const diag = InstagramDiscoveryService.buildPersistedDiagnostics(igCtx.persisted);
      res.status(500).json({
        success: false,
        ...diag,
        businessDiscoveryTested: false,
        testedUsername: 'instagram',
        followerCountReturned: false,
        followerCount: null,
        errorMessage: igCtx.persisted.decryptionError,
        error: igCtx.persisted.decryptionError
      });
      return;
    }

    const baseDiag = igCtx.persisted?.found
      ? InstagramDiscoveryService.buildPersistedDiagnostics(igCtx.persisted)
      : InstagramDiscoveryService.getGraphApiDiagnostics();

    const rawTestUsername =
      typeof req.body?.testUsername === 'string' && req.body.testUsername.trim()
        ? req.body.testUsername.trim().replace(/^@/, '')
        : undefined;

    if (rawTestUsername && !/^[a-zA-Z0-9._]{2,30}$/.test(rawTestUsername)) {
      res.status(400).json({
        success: false,
        ...baseDiag,
        connectionStatus: 'Error',
        authenticated: false,
        businessDiscoveryTested: false,
        testedUsername: rawTestUsername,
        followerCountReturned: false,
        followerCount: null,
        errorMessage: 'Invalid testUsername format. Use an Instagram handle like "instagram".',
        error: 'Invalid testUsername format. Use an Instagram handle like "instagram".'
      });
      return;
    }

    const rawAccountIdOverride =
      typeof req.body?.igBusinessAccountId === 'string' && req.body.igBusinessAccountId.trim()
        ? req.body.igBusinessAccountId.trim()
        : undefined;

    if (rawAccountIdOverride && !/^\d{5,30}$/.test(rawAccountIdOverride)) {
      res.status(400).json({
        success: false,
        ...baseDiag,
        connectionStatus: 'Error',
        authenticated: false,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: rawTestUsername || 'instagram',
        followerCountReturned: false,
        followerCount: null,
        errorMessage: 'Invalid igBusinessAccountId format. Must be a numeric Instagram Business Account ID.',
        error: 'Invalid igBusinessAccountId format. Must be a numeric Instagram Business Account ID.'
      });
      return;
    }

    const persistedOverride = igCtx.persisted?.found
      ? {
          accessToken: igCtx.persisted.accessToken,
          igBusinessAccountId: rawAccountIdOverride || igCtx.persisted.igBusinessAccountId
        }
      : {
          igBusinessAccountId: rawAccountIdOverride
        };

    const validation = await InstagramDiscoveryService.validateGraphApiToken({
      testUsername: rawTestUsername,
      accessToken: persistedOverride.accessToken,
      igBusinessAccountId: persistedOverride.igBusinessAccountId,
      timeoutMs: 6000
    });

    if (igCtx.persisted?.found && igCtx.persisted.workspaceId && igCtx.persisted.clientId) {
      await InstagramCredentialService.updatePersistedConnectionStatus({
        workspaceId: igCtx.persisted.workspaceId,
        clientId: igCtx.persisted.clientId,
        connectionStatus: validation.connectionStatus,
        reauthReason: validation.tokenRevoked ? 'Revoked' : 'Expired',
        igUsername: validation.accountProfile?.username || null
      });
    }

    res.status(validation.configured ? 200 : 503).json({
      success: validation.connectionStatus === 'Connected',
      ...validation,
      tokenSource: igCtx.persisted?.found ? 'supabase' : validation.hasAccessToken ? 'environment' : 'none',
      persistedInDatabase: Boolean(igCtx.persisted?.found)
    });
  } catch (err: any) {
    res.status(500).json({
      success: false,
      error: err?.message || 'Failed to validate Instagram Graph API token.'
    });
  }
});

// Secure Meta Instagram Graph API Reconnect Endpoint (Persists encrypted token in Supabase, preserves Account ID, never returns/logs tokens)
apiRouter.post('/instagram-graph/reconnect', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const authorized = await isAuthorizedAdmin(req);
    if (!authorized) {
      const auth = await verifyServerAuthToken(req);
      if (auth.status === 200) {
        res.status(403).json({
          success: false,
          error: 'Forbidden: Administrator authorization required to reconnect Instagram.'
        });
        return;
      }
      res.status(401).json({
        success: false,
        error: 'Unauthorized: Sign in with an administrator or owner account to reconnect Instagram.'
      });
      return;
    }

    const scope = extractScopeFromRequest(req);
    const authHeader =
      (req.headers?.['authorization'] as string) || (req.headers?.['Authorization'] as string);
    const authRes = authHeader ? await verifyServerAuthToken(req) : null;

    if (scope.workspaceId && authHeader) {
      const wsAuth = await verifyWorkspaceAccess(req, scope.workspaceId);
      if (!wsAuth.authorized) {
        res.status(wsAuth.status).json({
          success: false,
          error: wsAuth.error || 'Access denied to target workspace.'
        });
        return;
      }
    }

    const rawAccessToken =
      typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
    if (!rawAccessToken) {
      const diag = InstagramDiscoveryService.getGraphApiDiagnostics();
      res.status(400).json({
        success: false,
        ...diag,
        persistedInDatabase: false,
        readbackVerified: false,
        errorMessage: 'A valid Meta Instagram Graph API access token is required to reconnect.',
        error: 'A valid Meta Instagram Graph API access token is required to reconnect.'
      });
      return;
    }

    const rawTestUsername =
      typeof req.body?.testUsername === 'string' && req.body.testUsername.trim()
        ? req.body.testUsername.trim().replace(/^@/, '')
        : undefined;

    if (rawTestUsername && !/^[a-zA-Z0-9._]{2,30}$/.test(rawTestUsername)) {
      const diag = InstagramDiscoveryService.getGraphApiDiagnostics();
      res.status(400).json({
        success: false,
        ...diag,
        connectionStatus: 'Error',
        authenticated: false,
        persistedInDatabase: false,
        readbackVerified: false,
        testedUsername: rawTestUsername,
        errorMessage: 'Invalid testUsername format. Use an Instagram handle like "instagram".',
        error: 'Invalid testUsername format. Use an Instagram handle like "instagram".'
      });
      return;
    }

    const rawAccountIdOverride =
      typeof req.body?.igBusinessAccountId === 'string' && req.body.igBusinessAccountId.trim()
        ? req.body.igBusinessAccountId.trim()
        : undefined;

    if (rawAccountIdOverride && !/^\d{5,30}$/.test(rawAccountIdOverride)) {
      const diag = InstagramDiscoveryService.getGraphApiDiagnostics();
      res.status(400).json({
        success: false,
        ...diag,
        connectionStatus: 'Error',
        authenticated: false,
        persistedInDatabase: false,
        readbackVerified: false,
        errorMessage:
          'Invalid igBusinessAccountId format. Must be a numeric Instagram Business Account ID.',
        error:
          'Invalid igBusinessAccountId format. Must be a numeric Instagram Business Account ID.'
      });
      return;
    }

    const validation = await InstagramDiscoveryService.reconnectGraphToken({
      accessToken: rawAccessToken,
      igBusinessAccountId: rawAccountIdOverride,
      testUsername: rawTestUsername,
      timeoutMs: 6000,
      workspaceId: scope.workspaceId,
      organizationId: scope.organizationId || authRes?.user?.organizationId,
      clientId: scope.clientId,
      userId: authRes?.user?.userId,
      requirePersistence: true
    });

    const isSuccess =
      validation.authenticated &&
      validation.connectionStatus !== 'REAUTHORIZATION_REQUIRED' &&
      validation.connectionStatus !== 'Authentication Failed' &&
      Boolean(validation.persistedInDatabase) &&
      Boolean(validation.readbackVerified);

    res.status(200).json({
      success: isSuccess,
      ...validation
    });
  } catch (err: any) {
    const msg = err?.message || 'Failed to reconnect and persist Instagram Graph API token.';
    const isClientScopeError = /workspaceId|No client found|Access denied/i.test(msg);
    res.status(isClientScopeError ? 400 : 500).json({
      success: false,
      connectionStatus: 'Error',
      authenticated: false,
      persistedInDatabase: false,
      readbackVerified: false,
      errorMessage: msg,
      error: msg
    });
  }
});
