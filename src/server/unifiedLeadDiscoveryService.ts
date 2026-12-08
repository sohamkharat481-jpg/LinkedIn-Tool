/**
 * Unified Multi-Platform B2B Lead Discovery & Contact Enrichment Service
 *
 * Orchestrates multi-platform lead discovery by combining:
 * 1. Professional & Executive Discovery (Wikidata SPARQL Query Service)
 * 2. Business Places Discovery (SalesPilot Maps & Google Maps Places API)
 * 3. Deep Website Contact Crawling (/contact, /about, /team, /impressum)
 * 4. Public Instagram ID & Profile URL Discovery (website links, JSON-LD sameAs, OpenGraph, Wikidata P2003)
 * 5. DNS MX email deliverability and phone format verification
 * 6. Qualification and deduplication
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
import { filterAndDeduplicateLeads } from '../services/deduplication';
import {
  normalizeOfficialWebsiteUrl,
  isGenuineLinkedInProfileUrl,
  isValidHttpUrl
} from '../services/leadNormalizer';
import { verifyBusinessEmail, verifyBusinessPhone } from './dnsVerificationService';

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

export class UnifiedLeadDiscoveryService {
  /**
   * Executes unified multi-platform discovery and contact enrichment.
   */
  static async searchAndEnrich(params: UnifiedDiscoveryParams): Promise<UnifiedDiscoveryResult> {
    const pipelineTrace: PipelineStageTrace[] = [];
    const warnings: string[] = [];

    const targetQualifiedCount = Math.min(Math.max(Number(params.maxLeads) || 20, 1), 200);
    const country = (params.country || '').trim();
    const city = params.city?.trim();
    const companyName = params.companyName?.trim();
    const normalizedInputWebsite = normalizeOfficialWebsiteUrl(params.companyWebsite);
    const jobTitles = cleanStringArray(params.jobTitles);
    const industries = cleanStringArray(params.industry || params.niche);
    const primaryNiche = industries[0] || (jobTitles[0] ? `${jobTitles[0]} Services` : 'Business');

    const filter: LeadFilter = {
      jobTitles: jobTitles.length > 0 ? jobTitles : [primaryNiche],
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

    const startTime = Date.now();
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
        currentJobTitle: jobTitles[0] || industries[0] || 'Business Contact',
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

    // Stage 1: Parallel Multi-Platform Candidate Discovery
    const discoveryStart = Date.now();

    const shouldRunBroadDiscovery = Boolean(country) && (!normalizedInputWebsite || Boolean(industries.length > 0 || jobTitles.length > 0 || companyName));

    const [peopleResult, placesResult] = shouldRunBroadDiscovery
      ? await Promise.allSettled([
      // 1. Wikidata Executive & Professional Search
      (async () => {
        try {
          return await ServerLeadProviderService.fetchCandidateLeads(filter);
        } catch (err: any) {
          warnings.push(`People discovery notice: ${err?.message || 'Wikidata SPARQL lookup had no matching entries'}`);
          return [];
        }
      })(),

      // 2. Maps Place Discovery (SalesPilot Maps with Google Maps fallback)
      (async () => {
        try {
          const salesPilotDiag = SalesPilotMapsProvider.getDiagnostics();
          if (salesPilotDiag.endpointConfigured) {
            const spRes = await SalesPilotMapsProvider.searchBusinesses({
              niche: primaryNiche,
              country,
              city,
              maxResults: Math.min(targetQualifiedCount * 2, 40)
            });
            return spRes.map((b) => SalesPilotMapsProvider.mapBusinessToRawLead(b, { niche: primaryNiche, country, city }));
          }

          const gDiag = GoogleMapsPlacesService.getDiagnostics();
          if (gDiag.authStatus === 'API Key Configured') {
            const places = await GoogleMapsPlacesService.searchPlaces({
              niche: primaryNiche,
              country,
              city,
              maxResults: Math.min(targetQualifiedCount * 2, 20)
            });
            return places.map((p) => ({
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
            }));
          }

          return [];
        } catch (err: any) {
          warnings.push(`Place discovery notice: ${err?.message || 'Maps service skipped'}`);
          return [];
        }
      })()
    ])
      : [{ status: 'fulfilled' as const, value: [] }, { status: 'fulfilled' as const, value: [] }];

    if (peopleResult.status === 'fulfilled') {
      peopleCandidates = peopleResult.value;
    }
    if (placesResult.status === 'fulfilled') {
      businessCandidates = [...businessCandidates, ...placesResult.value];
    }

    const totalDiscoveredCount = peopleCandidates.length + businessCandidates.length;

    pipelineTrace.push({
      stage: 'candidate_discovery',
      requestReceived: `Search prospects in ${city ? `${city}, ${country}` : country}`,
      providerInvoked: 'Wikidata SPARQL + SalesPilot/Google Maps',
      responseStatus: 'OK',
      recordsProcessed: totalDiscoveredCount,
      successfulRecords: totalDiscoveredCount,
      errorMessages: warnings,
      durationMs: Date.now() - discoveryStart
    });

    // Stage 2: Cross-Referencing & Intelligent Deduplication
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
        matchingBiz.fullName = person.fullName;
        matchingBiz.currentJobTitle = person.currentJobTitle || matchingBiz.currentJobTitle;
        matchingBiz.headline = person.headline || matchingBiz.headline;
        if (person.linkedInProfileUrl && isGenuineLinkedInProfileUrl(person.linkedInProfileUrl)) {
          matchingBiz.linkedInProfileUrl = person.linkedInProfileUrl;
        }
        if (person.instagramUsername && !matchingBiz.instagramUsername) {
          matchingBiz.instagramUsername = person.instagramUsername;
          matchingBiz.instagramProfileUrl = person.instagramProfileUrl;
        }
        if (person.businessEmail && !matchingBiz.businessEmail) {
          matchingBiz.businessEmail = person.businessEmail;
        }
        if (person.businessPhone && !matchingBiz.businessPhone) {
          matchingBiz.businessPhone = person.businessPhone;
        }
      } else {
        if (pDomain) seenWebsites.set(pDomain, person);
        if (pComp) seenNames.set(pComp, person);
        mergedList.push(person);
      }
    }

    // Stage 3: Deep Website & Social Contact Enrichment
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

      l.websiteVerificationStatus = l.businessWebsite && isValidHttpUrl(l.businessWebsite)
        ? 'VERIFIED'
        : 'NOT_FOUND';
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

    // Stage 4: Qualification & Deduplication Gate
    const dedupeStart = Date.now();
    const dedupeResult = filterAndDeduplicateLeads(enrichedLeads, filter);

    pipelineTrace.push({
      stage: 'qualification_and_deduplication',
      requestReceived: `Qualify ${enrichedLeads.length} enriched records`,
      providerInvoked: 'filterAndDeduplicateLeads',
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

    return {
      success: true,
      leads: dedupeResult.finalUniqueLeads,
      metrics,
      exclusionBreakdown: dedupeResult.exclusionBreakdown,
      searchReport: dedupeResult.searchReport,
      perLeadDiagnostics: dedupeResult.perLeadDiagnostics || [],
      pipelineTrace,
      warnings
    };
  }
}
