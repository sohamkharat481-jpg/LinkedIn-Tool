/**
 * SalesPilot Maps API Provider
 *
 * Connects LinkedIn-Tool server-side to the external SalesPilot Maps API as the
 * primary business discovery provider without duplicating Google Maps API client logic.
 *
 * Environment variables (server-side only, never exposed to browser):
 * - SALESPILOT_MAPS_API_URL: Full HTTPS endpoint URL of the SalesPilot Maps search route
 * - SALESPILOT_MAPS_API_KEY: Optional API key if required by the SalesPilot deployment
 */

import crypto from 'node:crypto';
import {
  LeadExclusionBreakdown,
  LeadSearchReport,
  PerLeadEnrichmentDiagnostic,
  PipelineStageTrace,
  RawLead
} from '../types';
import { filterAndDeduplicateLeads } from '../services/deduplication';
import {
  isValidHttpUrl,
  normalizeOfficialWebsiteUrl
} from '../services/leadNormalizer';
import {
  EnrichmentBatchOptions,
  LeadEnrichmentService
} from './leadEnrichmentService';

export interface AuthFingerprintDiagnostic {
  configured: boolean;
  fingerprint: string | null;
}

export interface SalesPilotMapsSearchParams {
  niche: string;
  category?: string;
  country: string;
  state?: string;
  city?: string;
  radiusMeters?: number;
  maxResults?: number;
  enrichContacts?: boolean;
  minInstagramFollowers?: number;
  maxInstagramFollowers?: number;
}

export interface SalesPilotBusinessRecord {
  businessName: string;
  address?: string;
  phone?: string;
  website?: string;
  category?: string;
  sourceReference?: string;
  city?: string;
  state?: string;
  country?: string;
  latitude?: number;
  longitude?: number;
  dataSource: 'SalesPilot Maps API';
  retrievedAt: string;
}

export interface SalesPilotMapsDiagnostics {
  providerName: 'SalesPilot Maps API';
  endpointConfigured: boolean;
  endpointOrigin: string;
  connectionStatus: 'Connected' | 'Not Configured' | 'Error';
  authStatus: 'API Key Configured' | 'Optional / No API Key Configured';
  requestCount: number;
  lastResponseTimeMs: number;
  lastError: string | null;
  lastBusinessesRetrieved: number;
  totalBusinessesRetrieved: number;
  lastSuccessTimestamp: string | null;
}

export interface SalesPilotDiscoveryPipelineResult {
  businesses: SalesPilotBusinessRecord[];
  leads: RawLead[];
  metrics: {
    businessesRetrieved: number;
    validRecordsCount: number;
    duplicatesRemoved: number;
    finalLeadCount: number;
    totalBusinessesDiscovered?: number;
    leadsMeetingMandatoryRequirements?: number;
    excludedMissingEmail?: number;
    excludedMissingPhone?: number;
    excludedMissingWebsite?: number;
    excludedInstagramFollowers?: number;
  };
  exclusionBreakdown: LeadExclusionBreakdown;
  searchReport: LeadSearchReport;
  perLeadDiagnostics: PerLeadEnrichmentDiagnostic[];
  pipelineTrace: PipelineStageTrace[];
  diagnostics: SalesPilotMapsDiagnostics;
}

interface ValidatedEndpoint {
  valid: boolean;
  url?: string;
  sanitizedOrigin: string;
  error?: string;
}

const REQUEST_TIMEOUT_MS = 15000;

let requestCount = 0;
let lastResponseTimeMs = 0;
let lastError: string | null = null;
let lastBusinessesRetrieved = 0;
let totalBusinessesRetrieved = 0;
let lastSuccessTimestamp: string | null = null;

function isDisallowedPrivateHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '169.254.169.254'
  ) {
    return true;
  }

  // IPv6 private/link-local ranges
  if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
    return true;
  }

  // IPv4 private/loopback/link-local ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  return false;
}

function redactSecret(message: string, secret?: string): string {
  const cleaned = String(message || 'SalesPilot Maps API request failed.');
  if (!secret || secret.trim().length < 4) return cleaned;
  return cleaned.replaceAll(secret.trim(), '[REDACTED]');
}

function cleanOptionalString(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed || ['n/a', 'na', 'null', 'undefined', 'unknown'].includes(trimmed.toLowerCase())) {
    return undefined;
  }
  return trimmed;
}

export class SalesPilotMapsProvider {
  private static getApiUrlRaw(): string | undefined {
    const raw = process.env.SALESPILOT_MAPS_API_URL;
    return raw && raw.trim() ? raw.trim() : undefined;
  }

  private static getApiKey(): string | undefined {
    const raw = process.env.SALESPILOT_MAPS_API_KEY;
    return raw && raw.trim() ? raw.trim() : undefined;
  }

  static validateEndpointUrl(rawUrl?: string): ValidatedEndpoint {
    const target = (rawUrl ?? this.getApiUrlRaw())?.trim();
    if (!target) {
      return {
        valid: false,
        sanitizedOrigin: 'Not Configured',
        error: 'SALESPILOT_MAPS_API_URL is not configured.'
      };
    }

    try {
      const parsed = new URL(target);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return {
          valid: false,
          sanitizedOrigin: 'Invalid URL scheme',
          error: 'SALESPILOT_MAPS_API_URL must use https:// or http://.'
        };
      }
      if (isDisallowedPrivateHost(parsed.hostname)) {
        return {
          valid: false,
          sanitizedOrigin: 'Blocked private host',
          error: 'SALESPILOT_MAPS_API_URL cannot point to a private, loopback, or metadata address.'
        };
      }
      return {
        valid: true,
        url: parsed.toString(),
        sanitizedOrigin: `${parsed.origin}${parsed.pathname}`
      };
    } catch {
      return {
        valid: false,
        sanitizedOrigin: 'Invalid URL',
        error: 'SALESPILOT_MAPS_API_URL is not a valid URL.'
      };
    }
  }

  static resetDiagnostics(): void {
    requestCount = 0;
    lastResponseTimeMs = 0;
    lastError = null;
    lastBusinessesRetrieved = 0;
    totalBusinessesRetrieved = 0;
    lastSuccessTimestamp = null;
  }

  static getDiagnostics(): SalesPilotMapsDiagnostics {
    const endpoint = this.validateEndpointUrl();
    const hasKey = Boolean(this.getApiKey());

    return {
      providerName: 'SalesPilot Maps API',
      endpointConfigured: endpoint.valid,
      endpointOrigin: endpoint.sanitizedOrigin,
      connectionStatus: !endpoint.valid
        ? 'Not Configured'
        : lastError
        ? 'Error'
        : 'Connected',
      authStatus: hasKey
        ? 'API Key Configured'
        : 'Optional / No API Key Configured',
      requestCount,
      lastResponseTimeMs,
      lastError,
      lastBusinessesRetrieved,
      totalBusinessesRetrieved,
      lastSuccessTimestamp
    };
  }

  /**
   * Computes a safe 8-character SHA-256 fingerprint for SALESPILOT_MAPS_API_KEY
   * without exposing or logging the secret value.
   */
  static computeSha256Fingerprint8(secret?: string): AuthFingerprintDiagnostic {
    if (!secret || typeof secret !== 'string' || !secret.trim()) {
      return { configured: false, fingerprint: null };
    }
    const fingerprint = crypto
      .createHash('sha256')
      .update(secret.trim(), 'utf8')
      .digest('hex')
      .slice(0, 8);
    return { configured: true, fingerprint };
  }

  /**
   * Returns read-only authentication fingerprint diagnostic for SALESPILOT_MAPS_API_KEY.
   * Never reveals or logs the original secret.
   */
  static getAuthFingerprintDiagnostic(): AuthFingerprintDiagnostic {
    return this.computeSha256Fingerprint8(process.env.SALESPILOT_MAPS_API_KEY);
  }

  /**
   * Executes a business discovery query against the configured SalesPilot Maps API.
   * Never fabricates missing business fields.
   */
  static async searchBusinesses(
    params: SalesPilotMapsSearchParams
  ): Promise<SalesPilotBusinessRecord[]> {
    const endpoint = this.validateEndpointUrl();
    if (!endpoint.valid || !endpoint.url) {
      throw new Error(
        endpoint.error ||
          'SalesPilot Maps API URL is not configured. Set SALESPILOT_MAPS_API_URL in server environment variables.'
      );
    }

    const niche = cleanOptionalString(params.niche);
    const country = cleanOptionalString(params.country);
    if (!niche || !country) {
      throw new Error('Business niche and country are required for SalesPilot Maps discovery.');
    }

    const category = cleanOptionalString(params.category);
    const state = cleanOptionalString(params.state);
    const city = cleanOptionalString(params.city);
    const maxResults = Math.min(Math.max(Number(params.maxResults) || 20, 1), 50);
    const radiusMeters =
      params.radiusMeters !== undefined && Number.isFinite(Number(params.radiusMeters))
        ? Math.min(Math.max(Math.round(Number(params.radiusMeters)), 100), 50000)
        : undefined;

    const apiKey = this.getApiKey();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (apiKey) {
      headers['X-API-Key'] = apiKey;
    }

    const locationParts = [city, state, country].filter(Boolean);
    const requestPayload = {
      query: [niche, category].filter(Boolean).join(' '),
      location: locationParts.join(', ')
    };

    const startTime = Date.now();
    requestCount++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(endpoint.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestPayload),
        signal: controller.signal
      });

      lastResponseTimeMs = Date.now() - startTime;

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        const detail = errText ? `: ${errText.slice(0, 400)}` : '';
        throw new Error(`SalesPilot Maps API returned HTTP ${response.status}${detail}`);
      }

      const payload = await response.json();
      const rawItems: any[] = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.results)
        ? payload.results
        : Array.isArray(payload?.businesses)
        ? payload.businesses
        : Array.isArray(payload?.places)
        ? payload.places
        : Array.isArray(payload?.leads)
        ? payload.leads
        : Array.isArray(payload?.data)
        ? payload.data
        : [];

      const nowIso = new Date().toISOString();
      const businesses: SalesPilotBusinessRecord[] = [];

      for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;

        const businessName =
          cleanOptionalString(item.businessName) ||
          cleanOptionalString(item.name) ||
          cleanOptionalString(item.companyName) ||
          cleanOptionalString(item.displayName?.text) ||
          cleanOptionalString(item.title);
        if (!businessName) continue;

        const rawWebsite =
          cleanOptionalString(item.website) ||
          cleanOptionalString(item.websiteUri) ||
          cleanOptionalString(item.businessWebsite) ||
          cleanOptionalString(item.officialWebsite) ||
          cleanOptionalString(item.url);

        const validatedWebsite = rawWebsite ? normalizeOfficialWebsiteUrl(rawWebsite) : undefined;

        const sourceReference =
          cleanOptionalString(item.sourceReference) ||
          cleanOptionalString(item.googleMapsUrl) ||
          cleanOptionalString(item.googleMapsUri) ||
          cleanOptionalString(item.sourceUrl) ||
          cleanOptionalString(item.placeId) ||
          cleanOptionalString(item.place_id) ||
          cleanOptionalString(item.id);

        const address =
          cleanOptionalString(item.address) ||
          cleanOptionalString(item.formattedAddress) ||
          cleanOptionalString(item.formatted_address) ||
          cleanOptionalString(item.businessAddress);

        const phone =
          cleanOptionalString(item.phone) ||
          cleanOptionalString(item.phoneNumber) ||
          cleanOptionalString(item.nationalPhoneNumber) ||
          cleanOptionalString(item.internationalPhoneNumber) ||
          cleanOptionalString(item.formatted_phone_number) ||
          cleanOptionalString(item.businessPhone);

        const itemCategory =
          cleanOptionalString(item.category) ||
          cleanOptionalString(item.businessCategory) ||
          cleanOptionalString(item.primaryType) ||
          (Array.isArray(item.types) ? cleanOptionalString(item.types[0]) : undefined) ||
          category ||
          niche;

        const itemCity = cleanOptionalString(item.city) || cleanOptionalString(item.businessCity) || city;
        const itemState = cleanOptionalString(item.state) || state;
        const itemCountry =
          cleanOptionalString(item.country) || cleanOptionalString(item.businessCountry) || country;

        const latitude =
          typeof item.latitude === 'number'
            ? item.latitude
            : typeof item.location?.latitude === 'number'
            ? item.location.latitude
            : undefined;
        const longitude =
          typeof item.longitude === 'number'
            ? item.longitude
            : typeof item.location?.longitude === 'number'
            ? item.location.longitude
            : undefined;

        businesses.push({
          businessName,
          address,
          phone,
          website: validatedWebsite,
          category: itemCategory,
          sourceReference,
          city: itemCity,
          state: itemState,
          country: itemCountry,
          latitude,
          longitude,
          dataSource: 'SalesPilot Maps API',
          retrievedAt: nowIso
        });
      }

      const bounded = businesses.slice(0, maxResults);
      lastBusinessesRetrieved = bounded.length;
      totalBusinessesRetrieved += bounded.length;
      lastSuccessTimestamp = nowIso;
      lastError = null;

      return bounded;
    } catch (err: any) {
      lastResponseTimeMs = Date.now() - startTime;
      lastBusinessesRetrieved = 0;
      const rawMessage =
        err?.name === 'AbortError'
          ? `SalesPilot Maps API request timed out after ${REQUEST_TIMEOUT_MS}ms.`
          : err?.message || 'SalesPilot Maps API request failed.';
      const safeError = redactSecret(rawMessage, apiKey);
      lastError = safeError;
      throw new Error(safeError);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Maps a SalesPilot business record to LinkedIn-Tool's RawLead shape
   * while preserving independent contact and Instagram verification statuses.
   */
  static mapBusinessToRawLead(
    biz: SalesPilotBusinessRecord,
    params: SalesPilotMapsSearchParams
  ): RawLead {
    const locationParts = [biz.city || params.city, biz.state || params.state, biz.country || params.country]
      .filter(Boolean);

    const usableProfileUrl =
      (biz.sourceReference && isValidHttpUrl(biz.sourceReference) ? biz.sourceReference : undefined) ||
      (biz.website && isValidHttpUrl(biz.website) ? biz.website : undefined) ||
      biz.sourceReference ||
      '';

    return {
      fullName: biz.businessName,
      headline: [biz.category || params.niche, ...locationParts].filter(Boolean).join(' · '),
      currentJobTitle: biz.category || params.category || params.niche,
      companyName: biz.businessName,
      location: locationParts.join(', ') || params.country,
      profileUrl: usableProfileUrl,
      source: 'SalesPilot Maps API',
      leadType: 'business',
      businessCategory: biz.category || params.category || params.niche,
      businessWebsite: biz.website,
      businessPhone: biz.phone,
      businessAddress: biz.address,
      businessCity: biz.city || params.city,
      businessState: biz.state || params.state,
      businessCountry: biz.country || params.country,
      latitude: biz.latitude,
      longitude: biz.longitude,
      contactSource: biz.sourceReference,
      contactVerificationStatus: biz.phone ? 'Available' : 'Not checked',
      instagramVerificationStatus: 'Not Checked',
      instagramSourceStatus: 'Not Checked',
      instagramPlatformStatus: 'Not Checked',
      enrichmentSource: 'SalesPilot Maps API'
    };
  }

  /**
   * Discovers businesses via SalesPilot Maps API, enriches websites for public contact/social data,
   * then strictly enforces mandatory contact validation, follower range filtering, and deduplication.
   */
  static async discoverAndEnrichBusinesses(
    params: SalesPilotMapsSearchParams,
    enrichOptions: EnrichmentBatchOptions = {}
  ): Promise<SalesPilotDiscoveryPipelineResult> {
    const pipelineTrace: PipelineStageTrace[] = [];
    const safeQuerySummary = `${cleanOptionalString(params.niche) || ''}${params.category ? ` (${cleanOptionalString(params.category)})` : ''} in ${[params.city, params.state, params.country].filter(Boolean).join(', ')}`;
    const endpointCheck = this.validateEndpointUrl();

    const mapsStart = Date.now();
    const targetQualifiedLeads = Math.min(Math.max(params.maxResults || 20, 5), 100);
    const MAX_DISCOVERY_LIMIT = 80;
    const followerFilterActive =
      params.minInstagramFollowers !== undefined || params.maxInstagramFollowers !== undefined;

    const batchVariants: SalesPilotMapsSearchParams[] = [
      { ...params, maxResults: Math.min(targetQualifiedLeads * 2, 40) }
    ];
    const baseNiche = cleanOptionalString(params.niche) || '';
    if (params.city && (params.state || params.country)) {
      batchVariants.push({
        ...params,
        city: undefined,
        maxResults: 30
      });
    }
    if (baseNiche && !/\b(services|clinic|center|specialists)\b/i.test(baseNiche)) {
      batchVariants.push({
        ...params,
        niche: `${baseNiche} services`,
        maxResults: 30
      });
      batchVariants.push({
        ...params,
        niche: `${baseNiche} clinic`,
        city: undefined,
        maxResults: 30
      });
    }

    let allBusinesses: SalesPilotBusinessRecord[] = [];
    let enrichedLeads: RawLead[] = [];
    let deduped: any = null;
    let batchIndex = 0;
    let lastMapsError: any = null;

    const seenSourceRefs = new Set<string>();
    const seenWebsites = new Set<string>();
    const seenNames = new Set<string>();

    while (allBusinesses.length < MAX_DISCOVERY_LIMIT && batchIndex < batchVariants.length) {
      const batchParams = batchVariants[batchIndex];
      batchIndex++;

      try {
        const fetchedBatch = await this.searchBusinesses(batchParams);
        if (!fetchedBatch || fetchedBatch.length === 0) {
          break;
        }

        const newlyAddedBusinesses: SalesPilotBusinessRecord[] = [];
        for (const biz of fetchedBatch) {
          const refKey = biz.sourceReference ? biz.sourceReference.trim().toLowerCase() : '';
          const webRaw = biz.website;
          const webKey = webRaw ? normalizeOfficialWebsiteUrl(webRaw)?.toLowerCase() || '' : '';
          const nameKey = biz.businessName ? biz.businessName.trim().toLowerCase().replace(/[^a-z0-9]/g, '') : '';

          if (refKey && seenSourceRefs.has(refKey)) continue;
          if (webKey && seenWebsites.has(webKey)) continue;
          if (nameKey && seenNames.has(nameKey)) continue;

          if (refKey) seenSourceRefs.add(refKey);
          if (webKey) seenWebsites.add(webKey);
          if (nameKey) seenNames.add(nameKey);

          allBusinesses.push(biz);
          newlyAddedBusinesses.push(biz);
        }

        if (newlyAddedBusinesses.length === 0 && batchIndex > 1) {
          break;
        }

        const newRawLeads = newlyAddedBusinesses.map((biz) => this.mapBusinessToRawLead(biz, params));
        const shouldEnrich = params.enrichContacts !== false;
        const newlyEnriched = shouldEnrich
          ? await LeadEnrichmentService.enrichLeadsBatch(newRawLeads, {
              maxLeadsToEnrich: enrichOptions.maxLeadsToEnrich ?? Math.max(newRawLeads.length, 25),
              concurrency: enrichOptions.concurrency ?? 8,
              totalBudgetMs: enrichOptions.totalBudgetMs ?? 28000,
              graphCredentials: enrichOptions.graphCredentials
            })
          : newRawLeads;

        enrichedLeads = [...enrichedLeads, ...newlyEnriched];

        deduped = filterAndDeduplicateLeads(enrichedLeads, {
          minInstagramFollowers: params.minInstagramFollowers,
          maxInstagramFollowers: params.maxInstagramFollowers,
          jobTitles: [],
          industry: [],
          country: params.country,
          seniority: [],
          companySize: [],
          maxLeads: targetQualifiedLeads
        });

        if (deduped.finalUniqueLeads.length >= targetQualifiedLeads || allBusinesses.length >= MAX_DISCOVERY_LIMIT) {
          break;
        }

        if (batchIndex === 1 && fetchedBatch.length < 5 && !followerFilterActive) {
          break;
        }
      } catch (err: any) {
        lastMapsError = err;
        if (batchIndex === 1) {
          const apiKey = this.getApiKey();
          const safeErr = redactSecret(err?.message || 'SalesPilot Maps API error', apiKey);
          pipelineTrace.push({
            stage: 'salespilot_maps_api',
            requestReceived: `POST /api/salespilot-maps/search — query: ${safeQuerySummary}`,
            providerInvoked: `SalesPilot Maps API (${endpointCheck.sanitizedOrigin})`,
            responseStatus: 'ERROR',
            recordsProcessed: 1,
            successfulRecords: 0,
            errorMessages: [safeErr],
            durationMs: Date.now() - mapsStart
          });
          throw err;
        }
        break;
      }
    }

    if (!deduped && allBusinesses.length === 0) {
      if (lastMapsError) throw lastMapsError;
      throw new Error('SalesPilot Maps API returned no businesses.');
    }

    if (!deduped) {
      const rawLeads = allBusinesses.map((biz) => this.mapBusinessToRawLead(biz, params));
      enrichedLeads = params.enrichContacts !== false
        ? await LeadEnrichmentService.enrichLeadsBatch(rawLeads, {
            maxLeadsToEnrich: Math.max(rawLeads.length, 25),
            concurrency: enrichOptions.concurrency ?? 8,
            totalBudgetMs: enrichOptions.totalBudgetMs ?? 28000,
            graphCredentials: enrichOptions.graphCredentials
          })
        : rawLeads;
      deduped = filterAndDeduplicateLeads(enrichedLeads, {
        minInstagramFollowers: params.minInstagramFollowers,
        maxInstagramFollowers: params.maxInstagramFollowers,
        jobTitles: [],
        industry: [],
        country: params.country,
        seniority: [],
        companySize: [],
        maxLeads: targetQualifiedLeads
      });
    }

    const businesses = allBusinesses;
    const rawLeadsForTrace = businesses.map((biz) => this.mapBusinessToRawLead(biz, params));

    pipelineTrace.push({
      stage: 'salespilot_maps_api',
      requestReceived: `POST /api/salespilot-maps/search — query: ${safeQuerySummary} (Batches: ${batchIndex}, Total discovered: ${businesses.length})`,
      providerInvoked: `SalesPilot Maps API (${endpointCheck.sanitizedOrigin})`,
      responseStatus: 'HTTP 200 OK',
      recordsProcessed: businesses.length,
      successfulRecords: businesses.length,
      errorMessages: [],
      durationMs: Date.now() - mapsStart
    });

    const discoveryStart = Date.now();
    const withMapsWebsite = rawLeadsForTrace.filter((l) => Boolean(l.businessWebsite)).length;
    const withMapsPhone = rawLeadsForTrace.filter((l) => Boolean(l.businessPhone)).length;
    pipelineTrace.push({
      stage: 'business_discovery',
      requestReceived: `Normalize ${businesses.length} Maps places across ${batchIndex} discovery batches`,
      providerInvoked: 'SalesPilotMapsProvider.mapBusinessToRawLead',
      responseStatus: businesses.length > 0 ? 'OK' : 'EMPTY',
      recordsProcessed: businesses.length,
      successfulRecords: rawLeadsForTrace.length,
      errorMessages:
        businesses.length - withMapsWebsite > 0
          ? [`${businesses.length - withMapsWebsite} places returned without an official website`, `${businesses.length - withMapsPhone} places without phone`]
          : [],
      durationMs: Math.max(1, Date.now() - discoveryStart)
    });

    const enrichStart = Date.now();
    const enrichDurationMs = Date.now() - enrichStart;
    const dedupeStart = Date.now();
    const dedupeDurationMs = Math.max(1, Date.now() - dedupeStart);

    const perLeadDiagnostics = deduped.perLeadDiagnostics || [];

    const sitesAttempted = enrichedLeads.filter((l) => Boolean(l.businessWebsite)).length;
    const sitesSucceeded = enrichedLeads.filter(
      (l) => Boolean(l.businessWebsite && l.enrichedAt && !l.websiteFetchError && !l.enrichmentError)
    ).length;
    const siteErrors = Array.from(
      new Set(
        enrichedLeads
          .map((l) => l.websiteFetchError || l.enrichmentError)
          .filter((e): e is string => Boolean(e))
      )
    ).slice(0, 8);

    pipelineTrace.push({
      stage: 'website_enrichment',
      requestReceived: `Inspect ${sitesAttempted} official business websites`,
      providerInvoked: 'LeadEnrichmentService + InstagramDiscoveryService',
      responseStatus: params.enrichContacts !== false ? 'COMPLETED' : 'SKIPPED',
      recordsProcessed: sitesAttempted,
      successfulRecords: sitesSucceeded,
      errorMessages: siteErrors,
      durationMs: enrichDurationMs
    });

    const emailsExtracted = enrichedLeads.filter((l) => Boolean(l.businessEmail)).length;
    const emailFailures: string[] = Array.from(
      new Set(
        perLeadDiagnostics
          .filter((d: PerLeadEnrichmentDiagnostic) => !d.extractedEmail && d.website)
          .map((d: PerLeadEnrichmentDiagnostic) => `${d.businessName}: ${d.emailExtractionStatus}`)
      )
    ) as string[];

    pipelineTrace.push({
      stage: 'email_extraction',
      requestReceived: `Extract public emails from homepage, /contact, /about, mailto:, and JSON-LD`,
      providerInvoked: 'InstagramDiscoveryService.inspectWebsiteDeep',
      responseStatus: params.enrichContacts !== false ? 'COMPLETED' : 'SKIPPED',
      recordsProcessed: sitesAttempted,
      successfulRecords: emailsExtracted,
      errorMessages: emailFailures,
      durationMs: enrichDurationMs
    });

    const igFound = deduped.searchReport.instagramProfileFound;
    pipelineTrace.push({
      stage: 'instagram_discovery',
      requestReceived: `Discover official Instagram profiles for ${rawLeadsForTrace.length} businesses`,
      providerInvoked: 'InstagramDiscoveryService (Website Links + Wikidata P2003)',
      responseStatus: params.enrichContacts !== false ? 'COMPLETED' : 'SKIPPED',
      recordsProcessed: rawLeadsForTrace.length,
      successfulRecords: igFound,
      errorMessages: igFound < rawLeadsForTrace.length ? [`${rawLeadsForTrace.length - igFound} businesses had no public Instagram profile discovered`] : [],
      durationMs: enrichDurationMs
    });

    const followersRetrieved = deduped.searchReport.followerCountRetrieved;
    const followerErrors = Array.from(
      new Set(
        enrichedLeads
          .map((l) => l.instagramFollowerErrorReason)
          .filter((r): r is string => Boolean(r))
      )
    ).slice(0, 6);

    pipelineTrace.push({
      stage: 'follower_extraction',
      requestReceived: `Retrieve public follower counts for ${igFound} Instagram profiles`,
      providerInvoked: 'Meta Graph API (business_discovery) + Instagram Public Profile + JSON-LD InteractionCounter',
      responseStatus: igFound === 0 ? 'SKIPPED' : followersRetrieved > 0 ? 'PARTIAL_OR_OK' : 'UNAVAILABLE',
      recordsProcessed: igFound,
      successfulRecords: followersRetrieved,
      errorMessages: followerErrors,
      durationMs: enrichDurationMs
    });

    pipelineTrace.push({
      stage: 'validation_and_dedupe',
      requestReceived: `Validate mandatory Email+Phone+Website, follower range (${params.minInstagramFollowers ?? 'any'}..${params.maxInstagramFollowers ?? 'any'}), and deduplicate`,
      providerInvoked: 'filterAndDeduplicateLeads',
      responseStatus: deduped.searchReport.reconciled ? 'RECONCILED' : 'UNRECONCILED',
      recordsProcessed: enrichedLeads.length,
      successfulRecords: deduped.finalUniqueLeads.length,
      errorMessages:
        deduped.exclusionBreakdown.totalExcluded > 0
          ? [`Excluded ${deduped.exclusionBreakdown.totalExcluded} candidates across ${batchIndex} discovery batches`]
          : [],
      durationMs: dedupeDurationMs
    });

    pipelineTrace.push({
      stage: 'final_results',
      requestReceived: `Return qualifying leads to client UI/database`,
      providerInvoked: 'SalesPilotMapsProvider.discoverAndEnrichBusinesses',
      responseStatus: 'HTTP 200 OK',
      recordsProcessed: enrichedLeads.length,
      successfulRecords: deduped.finalUniqueLeads.length,
      errorMessages: [],
      durationMs: Date.now() - mapsStart
    });

    return {
      businesses,
      leads: deduped.finalUniqueLeads,
      metrics: {
        businessesRetrieved: businesses.length,
        validRecordsCount: deduped.validRecordsCount,
        duplicatesRemoved: deduped.totalDuplicatesRemoved,
        finalLeadCount: deduped.finalUniqueLeads.length,
        totalBusinessesDiscovered: deduped.totalBusinessesDiscovered,
        leadsMeetingMandatoryRequirements: deduped.leadsMeetingMandatoryRequirements,
        excludedMissingEmail: deduped.excludedMissingEmail,
        excludedMissingPhone: deduped.excludedMissingPhone,
        excludedMissingWebsite: deduped.excludedMissingWebsite,
        excludedInstagramFollowers: deduped.excludedInstagramFollowers
      },
      exclusionBreakdown: deduped.exclusionBreakdown,
      searchReport: deduped.searchReport,
      perLeadDiagnostics,
      pipelineTrace,
      diagnostics: this.getDiagnostics()
    };
  }
}
