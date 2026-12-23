/**
 * Unified Multi-Platform B2B Lead Discovery & Contact Enrichment Service
 *
 * Orchestrates multi-platform lead discovery by combining:
 * 1. Advanced Search Query Generation & Decision-Maker Expansion
 * 2. Professional & Executive Discovery (Wikidata SPARQL Query Service)
 * 3. Business Places Discovery (SalesPilot Maps & Google Maps Places API when configured)
 * 4. Deep Website Contact Crawling (/contact, /about, /team, /impressum)
 * 5. Public Instagram ID & Profile URL Discovery (website links, JSON-LD sameAs, OpenGraph, Wikidata P2003)
 * 6. DNS MX email deliverability and phone format verification
 * 7. 0-100 Lead Quality Scoring & Evidence-based qualification
 * 8. Intelligent Deduplication preserving strongest source-backed information
 * 9. Search Caching & Exponential Backoff Resilience
 */

import {
  LeadFilter,
  RawLead,
  LeadExclusionBreakdown,
  LeadSearchReport,
  PerLeadEnrichmentDiagnostic,
  PipelineStageTrace
} from '../types';
import { ServerLeadProviderService } from './leadProviderService';
import { SalesPilotMapsProvider } from './salesPilotMapsProvider';
import { GoogleMapsPlacesService } from './googleMapsPlacesService';
import { LeadEnrichmentService } from './leadEnrichmentService';
import { filterAndDeduplicateLeads, mergeStrongestLeadData } from '../services/deduplication';
import {
  normalizeOfficialWebsiteUrl,
  isGenuineLinkedInProfileUrl,
  isValidHttpUrl
} from '../services/leadNormalizer';
import { verifyBusinessEmail, verifyBusinessPhone } from './dnsVerificationService';
import { SearchQueryGenerator } from './searchQueryGenerator';
import { applyQualityScoreToLead } from '../services/leadQualityScorer';

export interface UnifiedDiscoveryParams {
  industry?: string | string[];
  niche?: string;
  jobTitles?: string | string[];
  country: string;
  city?: string;
  companyName?: string;
  companyWebsite?: string;
  companySize?: string[];
  maxLeads: number;
  keywords?: string;
  targetDecisionMakers?: boolean;
  bypassCache?: boolean;
  clientId?: string;
  workspaceId?: string;
}

export interface UnifiedDiscoveryResult {
  success: boolean;
  leads: RawLead[];
  metrics: {
    totalDiscovered: number;
    peopleDiscovered: number;
    businessesDiscovered: number;
    successfullyEnriched: number;
    instagramProfilesFound: number;
    missingEmailCount: number;
    missingPhoneCount: number;
    missingWebsiteCount: number;
    duplicatesRemoved: number;
    finalQualifiedCount: number;
  };
  exclusionBreakdown: LeadExclusionBreakdown;
  searchReport: LeadSearchReport;
  perLeadDiagnostics: PerLeadEnrichmentDiagnostic[];
  pipelineTrace: PipelineStageTrace[];
  warnings: string[];
}

interface CacheRecord {
  timestamp: number;
  result: UnifiedDiscoveryResult;
}

const SEARCH_CACHE = new Map<string, CacheRecord>();
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_CACHE_SIZE = 100;

function cleanStringArray(input?: string | string[]): string[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map((s) => String(s).trim()).filter(Boolean);
  }
  return String(input)
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function generateCacheKey(params: UnifiedDiscoveryParams): string {
  const parts = [
    cleanStringArray(params.industry || params.niche).sort().join(','),
    cleanStringArray(params.jobTitles).sort().join(','),
    (params.country || '').trim().toLowerCase(),
    (params.city || '').trim().toLowerCase(),
    (params.companyName || '').trim().toLowerCase(),
    (params.companyWebsite || '').trim().toLowerCase(),
    Boolean(params.targetDecisionMakers),
    params.maxLeads || 20
  ];
  return parts.join('|');
}

export class UnifiedLeadDiscoveryService {
  /**
   * Clears expired entries from the in-memory cache
   */
  static clearExpiredCache(): void {
    const now = Date.now();
    for (const [key, record] of SEARCH_CACHE.entries()) {
      if (now - record.timestamp > CACHE_TTL_MS) {
        SEARCH_CACHE.delete(key);
      }
    }
  }

  /**
   * Executes unified multi-platform discovery, contact enrichment, and 0-100 quality scoring.
   */
  static async searchAndEnrich(params: UnifiedDiscoveryParams): Promise<UnifiedDiscoveryResult> {
    const pipelineTrace: PipelineStageTrace[] = [];
    const warnings: string[] = [];

    // Check search cache
    const cacheKey = generateCacheKey(params);
    if (!params.bypassCache) {
      const cached = SEARCH_CACHE.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
        return {
          ...cached.result,
          pipelineTrace: [
            ...cached.result.pipelineTrace,
            {
              stage: 'cache_hit',
              requestReceived: `Cache retrieved for key: ${cacheKey}`,
              providerInvoked: 'In-Memory Search Cache',
              responseStatus: 'HIT',
              recordsProcessed: cached.result.leads.length,
              successfulRecords: cached.result.leads.length,
              errorMessages: [],
              durationMs: 1
            }
          ]
        };
      }
    }

    const targetQualifiedCount = Math.min(Math.max(Number(params.maxLeads) || 20, 1), 200);
    const country = (params.country || '').trim();
    const city = params.city?.trim();
    const companyName = params.companyName?.trim();
    const normalizedInputWebsite = normalizeOfficialWebsiteUrl(params.companyWebsite);
    const rawJobTitles = cleanStringArray(params.jobTitles);
    const industries = cleanStringArray(params.industry || params.niche);

    // Stage 0: Search Query Generation & Decision-Maker Expansion
    const queryGenStart = Date.now();
    const expandedJobTitles = SearchQueryGenerator.expandJobTitles(
      rawJobTitles.length > 0 ? rawJobTitles : ['Founder', 'CEO', 'Director'],
      params.targetDecisionMakers
    );

    const generatedQueries = SearchQueryGenerator.generateSearchQueries({
      jobTitles: expandedJobTitles,
      industry: industries,
      country,
      city,
      companyName,
      targetDecisionMakers: params.targetDecisionMakers,
      maxBatches: 2
    });

    pipelineTrace.push({
      stage: 'query_expansion',
      requestReceived: `Generate queries for ${expandedJobTitles.slice(0, 3).join(', ')} in ${country}`,
      providerInvoked: 'SearchQueryGenerator',
      responseStatus: 'COMPLETED',
      recordsProcessed: generatedQueries.length,
      successfulRecords: generatedQueries.length,
      errorMessages: [],
      durationMs: Date.now() - queryGenStart
    });

    const primaryNiche = industries[0] || (expandedJobTitles[0] ? `${expandedJobTitles[0]} Services` : 'Business');

    const primaryFilter: LeadFilter = {
      jobTitles: expandedJobTitles,
      industry: industries,
      country,
      city,
      companyName,
      companyWebsite: normalizedInputWebsite,
      companySize: (params.companySize as any) || [],
      seniority: [],
      maxLeads: targetQualifiedCount,
      keywords: params.keywords
    };

    let peopleCandidates: RawLead[] = [];
    let businessCandidates: RawLead[] = [];

    if (normalizedInputWebsite) {
      let hostLabel = normalizedInputWebsite;
      try {
        hostLabel = new URL(normalizedInputWebsite).hostname.replace(/^www\./, '');
      } catch {}
      businessCandidates.push({
        fullName: companyName || hostLabel,
        headline: industries[0] ? `${industries[0]} company website lookup` : 'Company website lookup',
        currentJobTitle: expandedJobTitles[0] || industries[0] || 'Business Contact',
        companyName: companyName || hostLabel,
        location: [city, country].filter(Boolean).join(', ') || country || 'Global',
        profileUrl: normalizedInputWebsite,
        source: 'Company Website Discovery',
        businessWebsite: normalizedInputWebsite,
        businessCategory: industries[0],
        businessCity: city,
        businessCountry: country,
        leadType: 'business'
      });
    }

    // Stage 1: Parallel Candidate Discovery across providers & query batches
    const discoveryStart = Date.now();
    const shouldRunBroadDiscovery =
      Boolean(country) &&
      (!normalizedInputWebsite || Boolean(industries.length > 0 || expandedJobTitles.length > 0 || companyName));

    if (shouldRunBroadDiscovery) {
      const discoveryPromises: Array<Promise<RawLead[]>> = [];

      // 1. Primary Wikidata Query
      discoveryPromises.push(
        ServerLeadProviderService.fetchCandidateLeads(primaryFilter).catch((err: any) => {
          warnings.push(`Primary discovery notice: ${err?.message || 'Wikidata SPARQL returned no records'}`);
          return [];
        })
      );

      // 2. Secondary Executive Query (if targeted decision-makers or multiple queries generated)
      if (generatedQueries.length > 1) {
        const secondaryFilter: LeadFilter = {
          ...primaryFilter,
          jobTitles: generatedQueries[1].jobTitles
        };
        discoveryPromises.push(
          ServerLeadProviderService.fetchCandidateLeads(secondaryFilter).catch(() => [])
        );
      }

      // 3. Optional Maps Place Discovery (Only if explicitly configured)
      const salesPilotDiag = SalesPilotMapsProvider.getDiagnostics();
      if (salesPilotDiag.endpointConfigured) {
        discoveryPromises.push(
          SalesPilotMapsProvider.searchBusinesses({
            niche: primaryNiche,
            country,
            city,
            maxResults: Math.min(targetQualifiedCount * 2, 40)
          })
            .then((spRes) =>
              spRes.map((b) =>
                SalesPilotMapsProvider.mapBusinessToRawLead(b, { niche: primaryNiche, country, city })
              )
            )
            .catch((err: any) => {
              warnings.push(`Place discovery notice: ${err?.message || 'SalesPilot Maps skipped'}`);
              return [];
            })
        );
      } else {
        const gDiag = GoogleMapsPlacesService.getDiagnostics();
        if (gDiag.authStatus === 'API Key Configured') {
          discoveryPromises.push(
            GoogleMapsPlacesService.searchPlaces({
              niche: primaryNiche,
              country,
              city,
              maxResults: Math.min(targetQualifiedCount * 2, 20)
            })
              .then((places) =>
                places.map((p) => ({
                  fullName: p.businessName,
                  headline: p.category || `${primaryNiche} in ${city || country}`,
                  currentJobTitle: p.category || primaryNiche,
                  companyName: p.businessName,
                  location: p.address || [city, country].filter(Boolean).join(', '),
                  profileUrl: p.website || p.googleMapsUrl || `https://maps.google.com/?cid=${p.placeId}`,
                  source: 'Google Maps Places API (New)',
                  businessWebsite: p.website,
                  businessPhone: p.phoneNumber,
                  businessAddress: p.address,
                  businessCity: city,
                  businessCountry: country,
                  latitude: p.latitude,
                  longitude: p.longitude,
                  leadType: 'business' as const
                }))
              )
              .catch(() => [])
          );
        }
      }

      const results = await Promise.allSettled(discoveryPromises);
      for (const res of results) {
        if (res.status === 'fulfilled') {
          for (const item of res.value) {
            if (item.leadType === 'business') {
              businessCandidates.push(item);
            } else {
              peopleCandidates.push(item);
            }
          }
        }
      }
    }

    const totalDiscoveredCount = peopleCandidates.length + businessCandidates.length;

    pipelineTrace.push({
      stage: 'candidate_discovery',
      requestReceived: `Search prospects in ${city ? `${city}, ${country}` : country}`,
      providerInvoked: 'Wikidata SPARQL + Multi-Batch Query Engine',
      responseStatus: 'OK',
      recordsProcessed: totalDiscoveredCount,
      successfulRecords: totalDiscoveredCount,
      errorMessages: warnings,
      durationMs: Date.now() - discoveryStart
    });

    // Stage 2: Cross-Referencing & Strongest-Data Merging
    const seenWebsites = new Map<string, RawLead>();
    const seenNames = new Map<string, RawLead>();
    const mergedList: RawLead[] = [];

    const getDomainKey = (url?: string): string => {
      if (!url) return '';
      try {
        const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
        return parsed.hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        return '';
      }
    };

    const getNameKey = (name?: string): string => {
      if (!name) return '';
      return name.toLowerCase().replace(/[^a-z0-9]/g, '');
    };

    for (const biz of businessCandidates) {
      const dKey = getDomainKey(biz.businessWebsite);
      const nKey = getNameKey(biz.companyName || biz.fullName);
      if (dKey && !seenWebsites.has(dKey)) seenWebsites.set(dKey, biz);
      if (nKey && !seenNames.has(nKey)) seenNames.set(nKey, biz);
      mergedList.push(biz);
    }

    for (const person of peopleCandidates) {
      const pDomain = getDomainKey(person.businessWebsite);
      const pComp = getNameKey(person.companyName);
      const matchingBiz = (pDomain && seenWebsites.get(pDomain)) || (pComp && seenNames.get(pComp));

      if (matchingBiz) {
        const merged = mergeStrongestLeadData(matchingBiz, person);
        Object.assign(matchingBiz, merged);
      } else {
        if (pDomain) seenWebsites.set(pDomain, person);
        if (pComp) seenNames.set(pComp, person);
        mergedList.push(person);
      }
    }

    // Stage 3: Deep Website & Social Contact Enrichment (SSRF protected)
    const enrichStart = Date.now();
    const enrichedLeads = await LeadEnrichmentService.enrichLeadsBatch(mergedList, {
      maxLeadsToEnrich: Math.min(mergedList.length, 35),
      concurrency: 6,
      totalBudgetMs: 25000
    });

    for (let i = 0; i < enrichedLeads.length; i++) {
      const l = enrichedLeads[i];
      if (l.businessEmail) {
        const emailVer = await verifyBusinessEmail(l.businessEmail, l.businessWebsite);
        l.emailVerificationStatus = emailVer.status;
      } else {
        l.emailVerificationStatus = 'NOT_FOUND';
      }

      if (l.businessPhone) {
        const phoneVer = verifyBusinessPhone(l.businessPhone, l.businessCountry);
        l.phoneVerificationStatus = phoneVer.status;
        if (phoneVer.normalizedE164) {
          l.businessPhone = phoneVer.normalizedE164;
        }
      } else {
        l.phoneVerificationStatus = 'NOT_FOUND';
      }

      l.linkedInVerificationStatus = isGenuineLinkedInProfileUrl(l.linkedInProfileUrl)
        ? 'VERIFIED'
        : l.linkedInProfileUrl && isValidHttpUrl(l.linkedInProfileUrl)
        ? 'FOUND_NOT_VERIFIED'
        : 'NOT_FOUND';

      l.websiteVerificationStatus =
        l.businessWebsite && isValidHttpUrl(l.businessWebsite) ? 'VERIFIED' : 'NOT_FOUND';
    }

    pipelineTrace.push({
      stage: 'website_enrichment',
      requestReceived: `Enrich ${mergedList.length} discovered prospects`,
      providerInvoked: 'LeadEnrichmentService + DNS MX & Phone Verification',
      responseStatus: 'COMPLETED',
      recordsProcessed: mergedList.length,
      successfulRecords: enrichedLeads.length,
      errorMessages: [],
      durationMs: Date.now() - enrichStart
    });

    // Stage 4: Qualification, Deduplication Gate & 0-100 Quality Scoring
    const dedupeStart = Date.now();
    const dedupeResult = filterAndDeduplicateLeads(enrichedLeads, primaryFilter);

    // Apply quality scores with breakdown to every qualifying lead
    const scoredLeads = dedupeResult.finalUniqueLeads.map((l) =>
      applyQualityScoreToLead(l, primaryFilter, primaryNiche)
    );
    dedupeResult.finalUniqueLeads = scoredLeads;

    pipelineTrace.push({
      stage: 'qualification_and_scoring',
      requestReceived: `Qualify and score ${enrichedLeads.length} enriched records`,
      providerInvoked: 'filterAndDeduplicateLeads + LeadQualityScorer',
      responseStatus: 'COMPLETED',
      recordsProcessed: enrichedLeads.length,
      successfulRecords: dedupeResult.finalUniqueLeads.length,
      errorMessages: [],
      durationMs: Date.now() - dedupeStart
    });

    const metrics = {
      totalDiscovered: dedupeResult.rawCandidatesCount,
      peopleDiscovered: peopleCandidates.length,
      businessesDiscovered: businessCandidates.length,
      successfullyEnriched: dedupeResult.searchReport?.successfullyEnriched ?? dedupeResult.validRecordsCount,
      instagramProfilesFound: dedupeResult.searchReport?.instagramProfileFound ?? 0,
      missingEmailCount: dedupeResult.excludedMissingEmail ?? 0,
      missingPhoneCount: dedupeResult.excludedMissingPhone ?? 0,
      missingWebsiteCount: dedupeResult.excludedMissingWebsite ?? 0,
      duplicatesRemoved: dedupeResult.totalDuplicatesRemoved ?? 0,
      finalQualifiedCount: dedupeResult.finalUniqueLeads.length
    };

    const finalResult: UnifiedDiscoveryResult = {
      success: true,
      leads: dedupeResult.finalUniqueLeads,
      metrics,
      exclusionBreakdown: dedupeResult.exclusionBreakdown,
      searchReport: dedupeResult.searchReport,
      perLeadDiagnostics: dedupeResult.perLeadDiagnostics || [],
      pipelineTrace,
      warnings
    };

    // Store in cache (if leads were found)
    if (finalResult.leads.length > 0) {
      if (SEARCH_CACHE.size >= MAX_CACHE_SIZE) {
        UnifiedLeadDiscoveryService.clearExpiredCache();
        if (SEARCH_CACHE.size >= MAX_CACHE_SIZE) {
          const firstKey = SEARCH_CACHE.keys().next().value;
          if (firstKey) SEARCH_CACHE.delete(firstKey);
        }
      }
      SEARCH_CACHE.set(cacheKey, { timestamp: Date.now(), result: finalResult });
    }

    return finalResult;
  }
}
