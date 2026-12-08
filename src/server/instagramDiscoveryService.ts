/**
 * Business Instagram Profile Discovery & Deep Website Contact Enrichment Service
 * 
 * Provides verifiable public Instagram business profile discovery and deep website contact inspection using:
 * 1. Verified Wikidata entity statements (P2003, P856, P968, P1329, employer P108)
 * 2. Official business website homepage + sub-page inspection (/contact, /about, /team, /impressum)
 *    for email, phone, contact person, address, contact page URL, LinkedIn, other socials, & Instagram
 * 3. Transparent ownership & verification classification:
 *    Verified, Needs Review, Unverified, Not Found, Lookup Failed, Not Checked
 */

import {
  InstagramPlatformStatus,
  InstagramProfileStatus,
  InstagramSourceStatus,
  InstagramVerificationStatus
} from '../types';
import {
  hasVerifiedContactEvidence,
  isGenuineContactPageUrl,
  isOfficialBusinessWebsiteUrl,
  isValidHttpUrl,
  normalizeOfficialWebsiteUrl
} from '../services/leadNormalizer';
import { WebsiteDiscoveryService } from './websiteDiscoveryService';

export interface InstagramDiscoveryTarget {
  leadId?: string;
  fullName: string;
  companyName?: string;
  businessWebsite?: string;
  profileUrl?: string;
  location?: string;
  city?: string;
  country?: string;
  businessCategory?: string;
  currentUsername?: string;
}

export interface InstagramCandidateMatch {
  username: string;
  profileUrl: string;
  sourceKind: 'json-ld' | 'open-graph' | 'rel-me' | 'anchor' | 'text';
  contextText: string;
  sourceUrl?: string;
}

export interface WebsiteInspectionResult {
  username?: string;
  instagramCandidates?: InstagramCandidateMatch[];
  instagramSourceUrl?: string;
  instagramOwnershipScore?: number;
  email?: string;
  emailVerifiedStatus?: 'Verified Business Email' | 'Unverified Public Email';
  emailSourceUrl?: string;
  phone?: string;
  phoneSourceUrl?: string;
  contactPerson?: string;
  address?: string;
  city?: string;
  country?: string;
  linkedInUrl?: string;
  otherSocialUrls?: string[];
  contactPageUrl?: string;
  fetchError?: string;
  websiteFetchStatus?: string;
  finalUrl?: string;
  sourcePageUrl?: string;
}

export interface InstagramDiscoveryResult {
  instagramUsername?: string;
  instagramProfileUrl?: string;
  instagramVerificationStatus: InstagramVerificationStatus;
  instagramSourceStatus?: InstagramSourceStatus;
  instagramPlatformStatus?: InstagramPlatformStatus;
  instagramPlatformCheckedAt?: string;
  instagramVerificationEvidence: string;
  instagramDiscoverySource: string;
  instagramSourceUrl?: string;
  instagramOwnershipScore?: number;
  instagramLastCheckedAt: string;
  instagramProfileStatus?: InstagramProfileStatus;
  discoveredEmail?: string;
  discoveredEmailStatus?: 'Verified Business Email' | 'Unverified Public Email';
  discoveredEmailSourceUrl?: string;
  discoveredPhone?: string;
  discoveredPhoneSourceUrl?: string;
  businessWebsite?: string;
  contactPerson?: string;
  contactPageUrl?: string;
  sourcePageUrl?: string;
  discoveredAddress?: string;
  discoveredCity?: string;
  discoveredCountry?: string;
  discoveredLinkedInUrl?: string;
  otherSocialUrls?: string[];
  contactVerificationStatus?: 'Available' | 'Not found' | 'Not listed';
  websiteFetchError?: string;
  websiteFetchStatus?: string;
  emailExtractionStatus?: string;
  enrichmentSource?: string;
  enrichedAt?: string;
}

const RESERVED_INSTAGRAM_PATHS = new Set([
  'p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'developer', 'legal',
  'about', 'directory', 'channel', 'tv', 'tags', 'login', 'share', 'sharer', 'help',
  'privacy', 'terms', 'api', 'graphql', 'create', 'direct', 'static', 'v1', 'v2',
  'intent', 'embed', 'oauth', '_next'
]);

const GENERIC_NON_PERSON_PHRASES = new Set([
  'contact us', 'about us', 'privacy policy', 'terms of service', 'learn more',
  'read more', 'get in touch', 'our team', 'customer support', 'sales team',
  'head office', 'main office', 'quick links', 'follow us', 'all rights'
]);

export class InstagramDiscoveryService {
  /**
   * Discovers and verifies the public Instagram profile and full contact info for a single lead
   * using Wikidata statements (person + employer) and deep website crawling.
   */
  static async discoverForLead(
    target: InstagramDiscoveryTarget,
    options: {
      checkPlatform?: boolean;
      inspectBudgetMs?: number;
    } = {}
  ): Promise<InstagramDiscoveryResult> {
    const checkedAt = new Date().toISOString();
    const shouldCheckPlatform = options.checkPlatform !== false;

    const rawExistingWebsite = target.businessWebsite?.trim();
    let officialWebsite = normalizeOfficialWebsiteUrl(rawExistingWebsite);
    let websiteDiscoverySource = officialWebsite ? 'Provided Business Website' : '';
    let resolvedCompanyName = target.companyName?.trim();
    let enwikiTitle: string | undefined;
    let wikidataEmail: string | undefined;
    let wikidataPhone: string | undefined;
    let wikidataSocials: string[] = [];
    let wikidataInsta: { username: string; attributedTo: string; source: string; sourceUrl?: string } | null = null;

    // Preserve rejected social URLs from pre-existing businessWebsite (e.g. facebook.com) into otherSocialUrls instead of website column
    if (rawExistingWebsite && !officialWebsite && /^https?:\/\//i.test(rawExistingWebsite)) {
      wikidataSocials.push(rawExistingWebsite);
    }

    // 1. Rich Wikidata resolution (wbgetentities + multi-predicate SPARQL for person, employer, founded/CEO orgs)
    if (target.profileUrl) {
      const qidMatch = target.profileUrl.match(/Q\d+/i);
      if (qidMatch) {
        const qid = qidMatch[0].toUpperCase();
        try {
          const wd = await WebsiteDiscoveryService.queryWikidataRich(qid, {
            fullName: target.fullName,
            companyName: resolvedCompanyName
          });
          if (wd) {
            if (!resolvedCompanyName && wd.companyName) resolvedCompanyName = wd.companyName;
            if (wd.enwikiTitle) enwikiTitle = wd.enwikiTitle;
            if (!officialWebsite && wd.website && isOfficialBusinessWebsiteUrl(wd.website)) {
              officialWebsite = wd.website;
              websiteDiscoverySource = wd.sourceDetails.find((s) => s.includes('P856')) || 'Wikidata (P856)';
            }
            wikidataEmail = wd.email;
            wikidataPhone = wd.phone;
            if (wd.socialUrls.length > 0) wikidataSocials.push(...wd.socialUrls);
            if (wd.instagram) {
              wikidataInsta = {
                username: wd.instagram,
                attributedTo: wd.instagramFromEmployer
                  ? `${resolvedCompanyName || 'employer'} linked to ${target.fullName} (${qid})`
                  : `${target.fullName} (${qid})`,
                source: wd.instagramFromEmployer ? 'Wikidata Employer (P108/P2003)' : 'Wikidata (P2003)',
                sourceUrl: isValidHttpUrl(target.profileUrl) ? target.profileUrl : `https://www.wikidata.org/wiki/${qid}`
              };
            }
          }
        } catch (err: any) {
          console.warn(`[Diagnostic] Wikidata lookup warning for ${qid}:`, err.message || err);
        }
      }
    }

    // 1b. If still lacking an official business website, resolve via Wikipedia / Wikidata org search / search provider
    if (!officialWebsite && (resolvedCompanyName || enwikiTitle || target.profileUrl)) {
      try {
        const discovered = await WebsiteDiscoveryService.discoverOfficialWebsite({
          fullName: target.fullName,
          companyName: resolvedCompanyName,
          enwikiTitle
        });
        if (discovered?.website && isOfficialBusinessWebsiteUrl(discovered.website)) {
          officialWebsite = discovered.website;
          websiteDiscoverySource = discovered.source;
        }
        // Also pull company Wikidata Instagram/email/phone if still missing
        if (!wikidataInsta && resolvedCompanyName) {
          const wdCo = await WebsiteDiscoveryService.searchWikidataCompanyInfo(resolvedCompanyName);
          if (wdCo?.instagram) {
            wikidataInsta = {
              username: wdCo.instagram,
              attributedTo: `${resolvedCompanyName} linked to ${target.fullName}`,
              source: 'Wikidata Organization (P2003)'
            };
          }
          if (!wikidataEmail && wdCo?.email) wikidataEmail = wdCo.email;
          if (!wikidataPhone && wdCo?.phone) wikidataPhone = wdCo.phone;
        }
      } catch (err: any) {
        console.warn(`[Diagnostic] Website search warning for "${target.fullName}":`, err?.message || err);
      }
    }

    // 2. Scan Official Website Deeply (/contact, /about, /legal, /impressum, /press + homepage)
    let inspection: WebsiteInspectionResult = {};
    const validWebsite =
      officialWebsite && isOfficialBusinessWebsiteUrl(officialWebsite) ? officialWebsite : undefined;
    if (validWebsite) {
      inspection = await this.inspectWebsiteDeep(
        validWebsite,
        {
          fullName: target.fullName,
          companyName: resolvedCompanyName
        },
        options.inspectBudgetMs ?? 7500
      );
    }

    const email = inspection.email || wikidataEmail;
    const phone = inspection.phone || wikidataPhone;
    const contactPerson = inspection.contactPerson;
    // Never treat a bare root homepage URL as contactPageUrl; only genuine contact/legal/about/team subpages qualify
    const contactPageUrl = isGenuineContactPageUrl(inspection.contactPageUrl)
      ? inspection.contactPageUrl
      : isGenuineContactPageUrl(inspection.sourcePageUrl)
      ? inspection.sourcePageUrl
      : undefined;

    const combinedSocials = Array.from(
      new Set([...(inspection.otherSocialUrls || []), ...wikidataSocials].filter((u) => /^https?:\/\//i.test(u)))
    );
    const otherSocialUrls = combinedSocials.length > 0 ? combinedSocials : undefined;

    // Strict contactVerificationStatus semantics: NEVER 'Available' without actual direct contact evidence
    const hasVerifiedContact = hasVerifiedContactEvidence({
      businessEmail: email,
      businessPhone: phone,
      contactPerson,
      contactPageUrl
    });

    const sourceParts: string[] = [];
    if (wikidataInsta) sourceParts.push(wikidataInsta.source);
    if (websiteDiscoverySource && validWebsite && websiteDiscoverySource !== 'Provided Business Website') {
      sourceParts.push(websiteDiscoverySource);
    }
    if (validWebsite && (email || phone || contactPerson || inspection.address || inspection.username)) {
      sourceParts.push('Official Business Website');
    } else if (target.profileUrl && sourceParts.length === 0) {
      sourceParts.push('Wikidata');
    }

    const resolvedWebsiteFetchStatus = !validWebsite
      ? rawExistingWebsite
        ? 'EXCLUDED_NON_OFFICIAL_URL'
        : 'NO_WEBSITE'
      : inspection.websiteFetchStatus || (inspection.fetchError ? `FAILED (${inspection.fetchError})` : 'HTTP 200 OK');

    const resolvedEmailExtractionStatus = (() => {
      if (inspection.email) {
        const src = inspection.emailSourceUrl || '';
        if (!src || src === validWebsite || src === inspection.finalUrl) {
          return 'EXTRACTED_HOMEPAGE';
        }
        try {
          const p = new URL(src).pathname.toLowerCase();
          if (p === '' || p === '/') return 'EXTRACTED_HOMEPAGE';
          if (/(about|team|our-story|who-we-are|leadership)/i.test(p)) return 'EXTRACTED_ABOUT_PAGE';
          if (/(contact|impressum|enquir|inquir|get-in-touch|find-us)/i.test(p)) return 'EXTRACTED_CONTACT_PAGE';
        } catch {}
        return 'EXTRACTED_SUBPAGE';
      }
      if (wikidataEmail) return 'EXTRACTED_WIKIDATA';
      if (!validWebsite) return rawExistingWebsite ? 'SKIPPED_INVALID_WEBSITE' : 'SKIPPED_NO_WEBSITE';
      if (inspection.fetchError) return 'WEBSITE_FETCH_FAILED';
      return 'NOT_FOUND_ON_INSPECTED_PAGES';
    })();

    const enrichmentFields = {
      discoveredEmail: email,
      discoveredEmailStatus: inspection.emailVerifiedStatus,
      discoveredEmailSourceUrl: inspection.emailSourceUrl,
      discoveredPhone: phone,
      discoveredPhoneSourceUrl: inspection.phoneSourceUrl,
      businessWebsite: validWebsite,
      contactPerson,
      contactPageUrl,
      sourcePageUrl: inspection.sourcePageUrl || contactPageUrl,
      discoveredAddress: inspection.address,
      discoveredCity: inspection.city,
      discoveredCountry: inspection.country,
      discoveredLinkedInUrl: inspection.linkedInUrl,
      otherSocialUrls,
      contactVerificationStatus: (hasVerifiedContact
        ? 'Available'
        : validWebsite
        ? 'Not found'
        : 'Not listed') as 'Available' | 'Not found' | 'Not listed',
      websiteFetchError: inspection.fetchError,
      websiteFetchStatus: resolvedWebsiteFetchStatus,
      emailExtractionStatus: resolvedEmailExtractionStatus,
      enrichmentSource: sourceParts.length > 0 ? Array.from(new Set(sourceParts)).join(' + ') : 'Inspection Engine',
      enrichedAt: checkedAt
    };

    // Priority A: Source-confirmed Wikidata Instagram P2003
    if (wikidataInsta) {
      const platformCheck = shouldCheckPlatform
        ? await this.verifyInstagramPlatform(wikidataInsta.username)
        : {
            status: 'Not Checked' as InstagramPlatformStatus,
            checkedAt,
            details: 'Not checked directly against Instagram.com'
          };
      const combinedStatus: InstagramVerificationStatus =
        platformCheck.status === 'Not Found (404)'
          ? 'Needs Review'
          : platformCheck.status === 'Platform Verified'
          ? 'Verified'
          : 'Source Confirmed';

      const profileStatus: InstagramProfileStatus =
        platformCheck.status === 'Not Found (404)' ? 'NOT_FOUND' : 'PROFILE_FOUND';

      return {
        instagramUsername: wikidataInsta.username,
        instagramProfileUrl: `https://www.instagram.com/${wikidataInsta.username}/`,
        instagramVerificationStatus: combinedStatus,
        instagramSourceStatus: 'Source Confirmed',
        instagramPlatformStatus: platformCheck.status,
        instagramPlatformCheckedAt: platformCheck.checkedAt,
        instagramVerificationEvidence: `Source: Confirmed via ${wikidataInsta.source} linked to ${wikidataInsta.attributedTo}. Platform: ${platformCheck.details}.`,
        instagramDiscoverySource: wikidataInsta.source,
        instagramSourceUrl: wikidataInsta.sourceUrl,
        instagramOwnershipScore: 95,
        instagramLastCheckedAt: checkedAt,
        instagramProfileStatus: profileStatus,
        ...enrichmentFields
      };
    }

    // Priority B: Website inspection results
    if (validWebsite) {
      if (inspection.fetchError && !email && !phone && !inspection.username && !contactPerson) {
        return {
          instagramUsername: undefined,
          instagramProfileUrl: undefined,
          instagramVerificationStatus: 'Lookup Failed',
          instagramSourceStatus: 'Lookup Failed',
          instagramPlatformStatus: 'Not Checked',
          instagramVerificationEvidence: `Website lookup failed (${inspection.fetchError}) inspecting official website (${validWebsite})`,
          instagramDiscoverySource: 'Official Business Website Inspection',
          instagramLastCheckedAt: checkedAt,
          instagramProfileStatus: 'LOOKUP_FAILED',
          ...enrichmentFields
        };
      }

      if (inspection.username) {
        const ownership = this.verifyInstagramOwnership(
          inspection.username,
          inspection.instagramCandidates || [],
          { ...target, companyName: resolvedCompanyName || target.companyName },
          validWebsite
        );
        const platformCheck = shouldCheckPlatform
          ? await this.verifyInstagramPlatform(inspection.username)
          : {
              status: 'Not Checked' as InstagramPlatformStatus,
              checkedAt,
              details: 'Not checked directly against Instagram.com'
            };

        const combinedStatus: InstagramVerificationStatus =
          platformCheck.status === 'Not Found (404)'
            ? 'Needs Review'
            : ownership.status === 'Source Confirmed'
            ? platformCheck.status === 'Platform Verified'
              ? 'Verified'
              : 'Source Confirmed'
            : ownership.status;

        const profileStatus: InstagramProfileStatus =
          platformCheck.status === 'Not Found (404)' ? 'NOT_FOUND' : 'PROFILE_FOUND';
        const resolvedSourceUrl = inspection.instagramSourceUrl || inspection.sourcePageUrl || validWebsite;

        return {
          instagramUsername: inspection.username,
          instagramProfileUrl: `https://www.instagram.com/${inspection.username}/`,
          instagramVerificationStatus: combinedStatus,
          instagramSourceStatus: ownership.status === 'Source Confirmed' ? 'Source Confirmed' : 'Needs Review',
          instagramPlatformStatus: platformCheck.status,
          instagramPlatformCheckedAt: platformCheck.checkedAt,
          instagramVerificationEvidence: `Source: ${ownership.reason} (source: ${resolvedSourceUrl}). Platform: ${platformCheck.details}.`,
          instagramDiscoverySource: 'Official Business Website',
          instagramSourceUrl: resolvedSourceUrl,
          instagramOwnershipScore: inspection.instagramOwnershipScore,
          instagramLastCheckedAt: checkedAt,
          instagramProfileStatus: profileStatus,
          ...enrichmentFields
        };
      }

      const candidateHandle =
        target.currentUsername && /^[a-zA-Z0-9._]{2,30}$/.test(target.currentUsername.replace(/^@/, ''))
          ? target.currentUsername.replace(/^@/, '').trim()
          : undefined;
      if (candidateHandle) {
        return {
          instagramUsername: candidateHandle,
          instagramProfileUrl: `https://www.instagram.com/${candidateHandle}/`,
          instagramVerificationStatus: 'Needs Review',
          instagramSourceStatus: 'Unconfirmed',
          instagramPlatformStatus: 'Not Checked',
          instagramVerificationEvidence: `Candidate handle @${candidateHandle} provided for manual review (not found on official website ${validWebsite}).`,
          instagramDiscoverySource: 'Manual / Candidate Suggestion',
          instagramLastCheckedAt: checkedAt,
          instagramProfileStatus: 'NOT_CHECKED',
          ...enrichmentFields
        };
      }

      if (email || phone || contactPerson || inspection.address || inspection.linkedInUrl) {
        return {
          instagramUsername: undefined,
          instagramProfileUrl: undefined,
          instagramVerificationStatus: 'Not Found',
          instagramSourceStatus: 'Not Found',
          instagramPlatformStatus: 'Not Checked',
          instagramVerificationEvidence: `Contact details extracted from official website (${contactPageUrl || validWebsite}), but no Instagram profile found`,
          instagramDiscoverySource: 'Official Business Website Inspection',
          instagramLastCheckedAt: checkedAt,
          instagramProfileStatus: 'NOT_FOUND',
          ...enrichmentFields
        };
      }

      return {
        instagramUsername: undefined,
        instagramProfileUrl: undefined,
        instagramVerificationStatus: 'Not Found',
        instagramSourceStatus: 'Not Found',
        instagramPlatformStatus: 'Not Checked',
        instagramVerificationEvidence: `No public Instagram business link or contact info found on inspected official website (${validWebsite}) or in Wikidata records for "${target.fullName}"`,
        instagramDiscoverySource: 'Official Business Website Inspection',
        instagramLastCheckedAt: checkedAt,
        instagramProfileStatus: 'NOT_FOUND',
        ...enrichmentFields
      };
    }

    // Priority C: Candidate username provided for manual verification
    if (target.currentUsername && /^[a-zA-Z0-9._]{2,30}$/.test(target.currentUsername.replace(/^@/, ''))) {
      const cleanHandle = target.currentUsername.replace(/^@/, '').trim();
      const platformCheck =
        options.checkPlatform === true
          ? await this.verifyInstagramPlatform(cleanHandle)
          : {
              status: 'Not Checked' as InstagramPlatformStatus,
              checkedAt,
              details: 'Candidate handle not yet verified on Instagram.com'
            };
      return {
        instagramUsername: cleanHandle,
        instagramProfileUrl: `https://www.instagram.com/${cleanHandle}/`,
        instagramVerificationStatus: 'Needs Review',
        instagramSourceStatus: 'Unconfirmed',
        instagramPlatformStatus: platformCheck.status,
        instagramPlatformCheckedAt: options.checkPlatform === true ? platformCheck.checkedAt : undefined,
        instagramVerificationEvidence: `Candidate handle @${cleanHandle} provided for manual review before outreach. Platform: ${platformCheck.details}.`,
        instagramDiscoverySource: 'Manual / Candidate Suggestion',
        instagramLastCheckedAt: checkedAt,
        instagramProfileStatus:
          options.checkPlatform === true
            ? platformCheck.status === 'Not Found (404)'
              ? 'NOT_FOUND'
              : 'PROFILE_FOUND'
            : 'NOT_CHECKED',
        ...enrichmentFields
      };
    }

    // Priority D: Nothing found
    return {
      instagramUsername: undefined,
      instagramProfileUrl: undefined,
      instagramVerificationStatus: 'Not Found',
      instagramSourceStatus: 'Not Found',
      instagramPlatformStatus: 'Not Checked',
      instagramVerificationEvidence: `No public Instagram business profile found in Wikidata records or on official website for "${target.fullName}"`,
      instagramDiscoverySource: 'Inspection Engine',
      instagramLastCheckedAt: checkedAt,
      instagramProfileStatus: 'NOT_FOUND',
      ...enrichmentFields
    };
  }

  /**
   * Checks public Instagram.com profile reachability using direct HTTP & OpenGraph metadata inspection.
   * Never requires Meta Graph API tokens or retrieves follower counts.
   */
  public static async verifyInstagramPlatform(
    username: string,
    options: {
      timeoutMs?: number;
    } = {}
  ): Promise<{
    status: InstagramPlatformStatus;
    checkedAt: string;
    details: string;
  }> {
    const checkedAt = new Date().toISOString();
    const clean = username.trim().replace(/^@/, '');
    if (!/^[a-zA-Z0-9._]{2,30}$/.test(clean) || RESERVED_INSTAGRAM_PATHS.has(clean.toLowerCase())) {
      return {
        status: 'Platform Check Failed',
        checkedAt,
        details: `Invalid Instagram handle format (@${clean})`
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2000);

    try {
      const res = await fetch(`https://www.instagram.com/${clean}/`, {
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        },
        signal: controller.signal
      });
      clearTimeout(timer);

      if (res.status === 404) {
        return {
          status: 'Not Found (404)',
          checkedAt,
          details: `Instagram.com returned HTTP 404 for @${clean}`
        };
      }
      if (res.status === 429) {
        return {
          status: 'Unverified (Rate Limited)',
          checkedAt,
          details: `Instagram.com returned HTTP 429 rate limit during platform check for @${clean}`
        };
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location') || '';
        const isLogin = loc.includes('login');
        return {
          status: 'Unverified (Login Wall / SPA)',
          checkedAt,
          details: `Instagram.com redirected HTTP ${res.status} (${isLogin ? 'accounts/login' : loc || 'redirect'}) without public profile metadata`
        };
      }
      if (!res.ok) {
        return {
          status: 'Platform Check Failed',
          checkedAt,
          details: `Instagram.com returned HTTP ${res.status} ${res.statusText}`
        };
      }

      const body = (await res.text()).slice(0, 262144);
      const ogTitleMatch = body.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
      const ogUrlMatch = body.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i);
      const alUrlMatch = body.match(/<meta[^>]+property=["']al:(?:ios|android):url["'][^>]+content=["']([^"']+)["']/i);
      const canonicalMatch = body.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
      const cleanLower = clean.toLowerCase();

      const hasExplicitProfileMeta =
        Boolean(ogTitleMatch?.[1] && ogTitleMatch[1].toLowerCase().includes(cleanLower)) ||
        Boolean(ogUrlMatch?.[1] && ogUrlMatch[1].toLowerCase().includes(`/${cleanLower}`)) ||
        Boolean(alUrlMatch?.[1] && alUrlMatch[1].toLowerCase().includes(cleanLower)) ||
        Boolean(canonicalMatch?.[1] && canonicalMatch[1].toLowerCase().includes(`/${cleanLower}`));

      if (hasExplicitProfileMeta) {
        return {
          status: 'Platform Verified',
          checkedAt,
          details: `Instagram.com HTTP 200 returned explicit profile metadata for @${clean}`
        };
      }

      return {
        status: 'Unverified (Login Wall / SPA)',
        checkedAt,
        details: `Instagram.com returned anonymous HTTP 200 SPA shell without public profile metadata for @${clean}`
      };
    } catch (err: any) {
      clearTimeout(timer);
      const errMsg = err?.name === 'AbortError' ? 'Timed out' : err?.message || 'Network failure';
      return {
        status: 'Platform Check Failed',
        checkedAt,
        details: `Instagram.com check error: ${errMsg}`
      };
    }
  }

  /**
   * Verifies whether a candidate Instagram handle discovered on an official website
   * demonstrably belongs to the intended lead or their company vs being ambiguous/multiple.
   */
  public static verifyInstagramOwnership(
    selectedUsername: string,
    candidates: InstagramCandidateMatch[],
    target: InstagramDiscoveryTarget,
    websiteUrl?: string
  ): { status: InstagramVerificationStatus; reason: string; associatedEntity: 'person' | 'company' | 'unknown' } {
    const distinctHandles = Array.from(new Set(candidates.map((c) => c.username.toLowerCase())));
    const selectedMatch =
      candidates.find((c) => c.username.toLowerCase() === selectedUsername.toLowerCase()) || candidates[0];

    const personTokens = (target.fullName || '')
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/g, ''))
      .filter((t) => t.length >= 3);

    const companyTokens = (target.companyName || '')
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/g, ''))
      .filter((t) => t.length >= 3);

    let hostTokens: string[] = [];
    if (websiteUrl) {
      try {
        const host = new URL(websiteUrl).hostname.replace(/^www\./, '').toLowerCase();
        hostTokens = host
          .split('.')
          .slice(0, -1)
          .join(' ')
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 3);
      } catch {
        // ignore invalid URL
      }
    }

    const handleLower = selectedUsername.toLowerCase();
    const contextLower = (selectedMatch?.contextText || '').toLowerCase();

    const matchesPerson = personTokens.some((t) => handleLower.includes(t) || contextLower.includes(t));
    const matchesCompany =
      companyTokens.some((t) => handleLower.includes(t) || contextLower.includes(t)) ||
      hostTokens.some((t) => handleLower.includes(t));

    const associatedEntity: 'person' | 'company' | 'unknown' = matchesPerson
      ? 'person'
      : matchesCompany
      ? 'company'
      : 'unknown';

    if (distinctHandles.length > 1 && !matchesPerson && !matchesCompany) {
      return {
        status: 'Needs Review',
        reason: `Multiple Instagram handles (${distinctHandles.map((h) => '@' + h).join(', ')}) found on site; ownership for ${target.fullName} requires review`,
        associatedEntity: 'unknown'
      };
    }

    if (
      selectedMatch?.sourceKind === 'json-ld' ||
      selectedMatch?.sourceKind === 'open-graph' ||
      selectedMatch?.sourceKind === 'rel-me'
    ) {
      return {
        status: 'Source Confirmed',
        reason: `Confirmed via structured ${selectedMatch.sourceKind} metadata linked to ${
          associatedEntity === 'company' && target.companyName ? target.companyName : target.fullName
        }`,
        associatedEntity
      };
    }

    return {
      status: 'Source Confirmed',
      reason: `Confirmed via official website link${
        associatedEntity === 'person'
          ? ` matching ${target.fullName}`
          : associatedEntity === 'company' && target.companyName
          ? ` matching company ${target.companyName}`
          : ''
      }`,
      associatedEntity
    };
  }

  /**
   * Batch discovers Instagram profiles & contact info for an array of leads with rate-limit and concurrency control.
   */
  static async discoverBatch(
    targets: InstagramDiscoveryTarget[]
  ): Promise<Record<string, InstagramDiscoveryResult>> {
    const results: Record<string, InstagramDiscoveryResult> = {};
    const limit = Math.min(targets.length, 30);

    const chunkSize = 4;
    for (let i = 0; i < limit; i += chunkSize) {
      const chunk = targets.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(async (target) => {
          const key = target.leadId || target.profileUrl || target.fullName;
          try {
            results[key] = await this.discoverForLead(target);
          } catch (err: any) {
            results[key] = {
              instagramVerificationStatus: 'Lookup Failed',
              instagramVerificationEvidence: `Discovery process encountered error: ${err.message || 'Unknown network error'}`,
              instagramDiscoverySource: 'Inspection Engine',
              instagramLastCheckedAt: new Date().toISOString()
            };
          }
        })
      );
    }

    return results;
  }

  /**
   * Decodes common HTML entities and numeric character references safely.
   */
  public static decodeHtmlEntities(input: string): string {
    if (!input) return '';
    return input
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = Number(dec);
        return code >= 9 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const code = parseInt(hex, 16);
        return code >= 9 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      })
      .replace(/&commat;/gi, '@')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&ndash;|&mdash;|&#8209;|&#8211;/gi, '-')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;|&#39;/gi, "'");
  }

  /**
   * Decodes Cloudflare-protected email strings (`data-cfemail="..."` or `/cdn-cgi/l/email-protection#...`).
   */
  public static decodeCloudflareEmails(html: string): string[] {
    if (!html || typeof html !== 'string') return [];
    const decoded: string[] = [];
    const cfRegex = /(?:data-cfemail=["']|email-protection#)([0-9a-fA-F]{6,})/gi;
    let m: RegExpExecArray | null;
    while ((m = cfRegex.exec(html)) !== null) {
      const hex = m[1];
      if (!hex || hex.length % 2 !== 0 || hex.length > 200) continue;
      try {
        const key = parseInt(hex.slice(0, 2), 16);
        let email = '';
        for (let i = 2; i < hex.length; i += 2) {
          email += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
        }
        const clean = email.trim().toLowerCase();
        if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/i.test(clean) && !this.isInvalidOrPlaceholderEmail(clean)) {
          decoded.push(clean);
        }
      } catch {
        // ignore invalid hex
      }
    }
    return Array.from(new Set(decoded));
  }

  /**
   * Deep website inspection: Scrapes homepage, discovers contact/legal/privacy/about/team/press/impressum links,
   * and probes fallback contact/about paths in parallel for email, phone, contact person, address,
   * contact page URL, socials & Instagram.
   */
  public static async inspectWebsiteDeep(
    websiteUrl: string,
    targetHint?: { fullName?: string; companyName?: string },
    budgetMs = 7500
  ): Promise<WebsiteInspectionResult> {
    const normalizedRoot = this.sanitizeAndNormalizeUrl(websiteUrl);
    if (!normalizedRoot) {
      return {
        fetchError: 'Invalid or unsafe website URL',
        websiteFetchStatus: 'INVALID_OR_UNSAFE_URL'
      };
    }

    const inspectDeadline = Date.now() + budgetMs;

    const getOriginFromUrl = (raw: string) => {
      try {
        const p = new URL(raw);
        return `${p.protocol}//${p.host}`;
      } catch {
        return raw;
      }
    };

    const normalizeSeenKey = (raw: string) => {
      try {
        const p = new URL(raw);
        const h = p.hostname.toLowerCase().replace(/^www\./, '');
        const path = p.pathname.replace(/\/+$/, '');
        return `${h}${path}${p.search}`;
      } catch {
        return raw.replace(/\/+$/, '').toLowerCase();
      }
    };

    const allInstagramCandidates: InstagramCandidateMatch[] = [];
    const emailCandidates: Array<{
      email: string;
      status: 'Verified Business Email' | 'Unverified Public Email';
      sourceUrl: string;
      score: number;
    }> = [];

    let bestPhone: string | undefined;
    let phoneSourceUrl: string | undefined;
    let bestContactPerson: string | undefined;
    let bestAddress: string | undefined;
    let bestCity: string | undefined;
    let bestCountry: string | undefined;
    let bestLinkedInUrl: string | undefined;
    const otherSocialSet = new Set<string>();
    let contactPageUrl: string | undefined;
    let sourcePageUrl: string | undefined;
    let homepageError: string | undefined;
    let homepageFetchStatus: string | undefined;
    let lastError: string | undefined;
    let anyPageSucceeded = false;

    const processPageResult = (
      currentUrl: string,
      pageResult: WebsiteInspectionResult & { html?: string },
      isHomepage = false
    ) => {
      const effectiveUrl = pageResult.finalUrl || currentUrl;
      if (pageResult.fetchError) {
        if (isHomepage) {
          homepageError = pageResult.fetchError;
          homepageFetchStatus = pageResult.websiteFetchStatus;
        }
        lastError = pageResult.fetchError;
        return;
      }
      anyPageSucceeded = true;
      if (isHomepage && pageResult.websiteFetchStatus) {
        homepageFetchStatus = pageResult.websiteFetchStatus;
      }

      if (isGenuineContactPageUrl(effectiveUrl) && (!contactPageUrl || /contact|impressum/i.test(effectiveUrl))) {
        contactPageUrl = effectiveUrl;
      }

      if (pageResult.instagramCandidates && pageResult.instagramCandidates.length > 0) {
        for (const cand of pageResult.instagramCandidates) {
          allInstagramCandidates.push({
            ...cand,
            sourceUrl: cand.sourceUrl || effectiveUrl
          });
        }
        if (!sourcePageUrl) sourcePageUrl = effectiveUrl;
      }

      if (pageResult.email) {
        const emailMatchScore = this.scoreEmailForDomain(
          pageResult.email,
          effectiveUrl || normalizedRoot,
          pageResult.emailVerifiedStatus || 'Verified Business Email',
          isGenuineContactPageUrl(effectiveUrl)
        );
        emailCandidates.push({
          email: pageResult.email,
          status: pageResult.emailVerifiedStatus || 'Verified Business Email',
          sourceUrl: effectiveUrl,
          score: emailMatchScore
        });
        if (!sourcePageUrl) sourcePageUrl = effectiveUrl;
      }

      if (pageResult.phone && !bestPhone) {
        bestPhone = pageResult.phone;
        phoneSourceUrl = effectiveUrl;
        sourcePageUrl = sourcePageUrl || effectiveUrl;
      }
      if (pageResult.contactPerson && !bestContactPerson) {
        bestContactPerson = pageResult.contactPerson;
        sourcePageUrl = sourcePageUrl || effectiveUrl;
      }
      if (pageResult.address && !bestAddress) {
        bestAddress = pageResult.address;
      }
      if (pageResult.city && !bestCity) {
        bestCity = pageResult.city;
      }
      if (pageResult.country && !bestCountry) {
        bestCountry = pageResult.country;
      }
      if (pageResult.linkedInUrl && !bestLinkedInUrl) {
        bestLinkedInUrl = pageResult.linkedInUrl;
      }
      if (pageResult.otherSocialUrls) {
        for (const sUrl of pageResult.otherSocialUrls) {
          otherSocialSet.add(sUrl);
        }
      }
    };

    // 1. Fetch homepage first with generous bounded timeout so redirects & subpage links resolve cleanly
    const homepageTimeout = Math.min(4800, Math.max(2500, Math.round(budgetMs * 0.65)));
    const homepageResult = await this.fetchAndParsePage(
      normalizedRoot,
      normalizedRoot,
      targetHint?.companyName,
      homepageTimeout
    );
    const effectiveRoot = homepageResult.finalUrl || normalizedRoot;
    const rootOrigin = getOriginFromUrl(effectiveRoot);
    processPageResult(normalizedRoot, homepageResult, true);

    // 2. Collect discovered subpages + high-signal fallback contact/about/team paths
    const subpageQueue: string[] = [];
    const seenKeys = new Set<string>([
      normalizeSeenKey(normalizedRoot),
      normalizeSeenKey(effectiveRoot)
    ]);

    if (homepageResult.html) {
      const discoveredLinks = this.extractContactSubpageLinks(homepageResult.html, effectiveRoot);
      for (const link of discoveredLinks) {
        if (!contactPageUrl && isGenuineContactPageUrl(link)) {
          contactPageUrl = link;
        }
        const key = normalizeSeenKey(link);
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          subpageQueue.push(link);
        }
      }
    }

    const commonPaths = [
      '/contact',
      '/contact-us',
      '/about',
      '/about-us',
      '/get-in-touch',
      '/team',
      '/impressum',
      '/legal'
    ];
    for (const path of commonPaths) {
      const fallbackUrl = `${rootOrigin}${path}`;
      const key = normalizeSeenKey(fallbackUrl);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        subpageQueue.push(fallbackUrl);
      }
    }

    const hasEssentialSignals = () =>
      emailCandidates.length > 0 &&
      allInstagramCandidates.length > 0 &&
      Boolean(bestPhone) &&
      Boolean(contactPageUrl || anyPageSucceeded);

    // 3. Inspect top 6 prioritized subpages with bounded per-host concurrency (2 at a time)
    // so shared WordPress/PHP hosts do not throttle or time out from a 5-request burst.
    const topSubpages = subpageQueue.slice(0, 6);
    for (let i = 0; i < topSubpages.length; i += 2) {
      if (hasEssentialSignals()) break;
      const remainingBudgetMs = inspectDeadline - Date.now();
      if (remainingBudgetMs <= 350) break;

      const pair = topSubpages.slice(i, i + 2);
      const subpageTimeout = Math.min(4200, Math.max(1200, remainingBudgetMs));
      const settled = await Promise.allSettled(
        pair.map((subUrl) =>
          this.fetchAndParsePage(subUrl, effectiveRoot, targetHint?.companyName, subpageTimeout).then(
            (res) => ({ url: subUrl, res })
          )
        )
      );

      for (const item of settled) {
        if (item.status === 'fulfilled') {
          processPageResult(item.value.url, item.value.res, false);
        }
      }
    }

    // Choose best email candidate across inspected pages
    emailCandidates.sort((a, b) => b.score - a.score);
    const chosenEmail = emailCandidates[0];

    // Choose best Instagram candidate across all inspected pages matching company/person/host tokens
    const bestIgMatch = this.pickBestInstagramCandidate(
      allInstagramCandidates,
      targetHint?.fullName,
      targetHint?.companyName,
      effectiveRoot
    );
    const bestUsername = bestIgMatch?.username;

    if (
      !anyPageSucceeded &&
      !bestUsername &&
      !chosenEmail &&
      !bestPhone &&
      !bestContactPerson &&
      !bestAddress &&
      (homepageError || lastError)
    ) {
      const primaryErr = homepageError || lastError;
      return {
        fetchError: primaryErr,
        websiteFetchStatus: homepageFetchStatus || `FAILED (${primaryErr})`,
        finalUrl: effectiveRoot
      };
    }

    return {
      username: bestUsername,
      instagramCandidates: allInstagramCandidates.length > 0 ? allInstagramCandidates : undefined,
      instagramSourceUrl: bestIgMatch?.sourceUrl || sourcePageUrl || effectiveRoot,
      instagramOwnershipScore: bestIgMatch?.ownershipScore,
      email: chosenEmail?.email,
      emailVerifiedStatus: chosenEmail?.status,
      emailSourceUrl: chosenEmail?.sourceUrl,
      phone: bestPhone,
      phoneSourceUrl,
      contactPerson: bestContactPerson,
      address: bestAddress,
      city: bestCity,
      country: bestCountry,
      linkedInUrl: bestLinkedInUrl,
      otherSocialUrls: otherSocialSet.size > 0 ? Array.from(otherSocialSet) : undefined,
      contactPageUrl: isGenuineContactPageUrl(contactPageUrl) ? contactPageUrl : undefined,
      sourcePageUrl: bestIgMatch?.sourceUrl || chosenEmail?.sourceUrl || phoneSourceUrl || sourcePageUrl || contactPageUrl,
      websiteFetchStatus: homepageFetchStatus || 'HTTP 200 OK',
      finalUrl: effectiveRoot
    };
  }

  private static pickBestInstagramCandidate(
    candidates: InstagramCandidateMatch[],
    fullName?: string,
    companyName?: string,
    websiteUrl?: string
  ): { username: string; sourceUrl?: string; ownershipScore: number } | undefined {
    if (!candidates || candidates.length === 0) return undefined;

    const personTokens = (fullName || '')
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/g, ''))
      .filter((t) => t.length >= 3);
    const companyTokens = (companyName || '')
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/g, ''))
      .filter((t) => t.length >= 3);
    let hostTokens: string[] = [];
    if (websiteUrl) {
      try {
        const host = new URL(websiteUrl).hostname.replace(/^www\./, '').toLowerCase();
        hostTokens = host
          .split('.')
          .slice(0, -1)
          .join(' ')
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 3);
      } catch {}
    }

    const freq = new Map<string, number>();
    for (const c of candidates) {
      const k = c.username.toLowerCase();
      freq.set(k, (freq.get(k) || 0) + 1);
    }

    const scored = candidates.map((c, idx) => {
      const h = c.username.toLowerCase();
      let score = 0;
      if (c.sourceKind === 'json-ld') score += 55;
      else if (c.sourceKind === 'open-graph') score += 50;
      else if (c.sourceKind === 'rel-me') score += 45;
      else if (c.sourceKind === 'anchor') score += 20;
      else score += 5;

      if (hostTokens.some((t) => h.includes(t))) score += 45;
      if (companyTokens.some((t) => h.includes(t))) score += 40;
      if (personTokens.some((t) => h.includes(t))) score += 35;
      score += Math.min((freq.get(h) || 1) * 10, 30);
      // Slight tie-breaker preferring earlier appearances on homepage/footer
      score -= idx * 0.01;
      return { username: c.username, sourceUrl: c.sourceUrl, score };
    });

    scored.sort((a, b) => b.score - a.score);
    const top = scored[0];
    if (!top) return undefined;
    return {
      username: top.username,
      sourceUrl: top.sourceUrl,
      ownershipScore: Math.min(100, Math.max(0, Math.round(top.score)))
    };
  }

  /**
   * Safe URL sanitizer & SSRF prevention validator
   */
  public static sanitizeAndNormalizeUrl(rawUrl: string): string | null {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    let trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    }

    try {
      const parsed = new URL(trimmed);
      const hostname = parsed.hostname.toLowerCase();

      // Prevent SSRF, localhost, private IP ranges, unsafe protocols
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '0.0.0.0' ||
        hostname.startsWith('10.') ||
        hostname.startsWith('192.168.') ||
        hostname.startsWith('169.254.') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal') ||
        hostname.endsWith('.onion') ||
        hostname.endsWith('.i2p') ||
        hostname.endsWith('.bit') ||
        hostname.endsWith('.crypto')
      ) {
        return null;
      }

      return parsed.toString();
    } catch {
      return null;
    }
  }

  /**
   * Fetches a single page with strict timeout, size limit, and HTML validation
   */
  private static async fetchAndParsePage(
    url: string,
    websiteUrl?: string,
    companyName?: string,
    timeoutMs = 5000
  ): Promise<WebsiteInspectionResult & { html?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        },
        redirect: 'follow',
        signal: controller.signal
      });

      const finalUrl = response.url || url;

      if (!response.ok) {
        const statusStr = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
        return {
          fetchError: `HTTP status ${response.status} ${response.statusText}`.trim(),
          websiteFetchStatus: statusStr,
          finalUrl
        };
      }
      const contentType = response.headers.get('content-type') || '';
      if (contentType && !contentType.includes('text/html') && !contentType.includes('text/plain') && !contentType.includes('application/xhtml+xml')) {
        return {
          fetchError: `Non-HTML content type (${contentType})`,
          websiteFetchStatus: `NON_HTML (${contentType.split(';')[0]})`,
          finalUrl
        };
      }

      // Allow up to 8MB so modern SSR frameworks (Wix, Elementor, Next.js) keep footer/contact mailto links intact
      const textBuffer = await response.text();
      const maxHtmlBytes = 8 * 1024 * 1024;
      const html = textBuffer.length > maxHtmlBytes ? textBuffer.substring(0, maxHtmlBytes) : textBuffer;

      const parsed = this.parseContactBundleFromHtml(html, finalUrl || websiteUrl || url, companyName);

      return {
        ...parsed,
        websiteFetchStatus: `HTTP ${response.status} OK`,
        finalUrl,
        html
      };
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      const msg = isTimeout
        ? `Connection timed out after ${timeoutMs}ms`
        : err?.message || 'Network connection failed';
      return {
        fetchError: msg,
        websiteFetchStatus: isTimeout ? `TIMEOUT (${timeoutMs}ms)` : `NETWORK_ERROR (${msg.slice(0, 60)})`
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Pure parser extracting Instagram, email, phone, contact person, address, LinkedIn, and other social URLs from HTML.
   */
  public static parseContactBundleFromHtml(
    html: string,
    websiteUrl?: string,
    companyName?: string
  ): WebsiteInspectionResult {
    if (!html || typeof html !== 'string') return {};

    const instagramCandidates = this.extractInstagramCandidatesFromHtml(html, websiteUrl);
    const bestIg = this.pickBestInstagramCandidate(instagramCandidates, undefined, companyName, websiteUrl);
    const username = bestIg?.username || instagramCandidates[0]?.username;
    const jsonLd = this.parseJsonLdContactData(html, companyName);
    const bestEmailResult = this.extractBestEmailFromHtml(html, websiteUrl, jsonLd.email);
    const phone = this.parsePhoneFromHtml(html) || jsonLd.phone;
    const contactPerson = jsonLd.contactPerson || this.parseContactPersonFromHtml(html, companyName);
    const addressInfo = this.parseAddressFromHtml(html, jsonLd);
    const { linkedInUrl, otherSocialUrls } = this.parseOtherSocialsFromHtml(html, jsonLd.sameAsUrls);

    return {
      username,
      instagramCandidates: instagramCandidates.length > 0 ? instagramCandidates : undefined,
      instagramSourceUrl: bestIg?.sourceUrl || websiteUrl,
      instagramOwnershipScore: bestIg?.ownershipScore,
      email: bestEmailResult?.email,
      emailVerifiedStatus: bestEmailResult?.status,
      phone,
      contactPerson,
      address: addressInfo.address,
      city: addressInfo.city,
      country: addressInfo.country,
      linkedInUrl,
      otherSocialUrls
    };
  }

  /**
   * Extracts JSON-LD structured Organization / Person / LocalBusiness / ContactPoint metadata safely.
   */
  private static parseJsonLdContactData(
    html: string,
    companyName?: string
  ): {
    email?: string;
    phone?: string;
    contactPerson?: string;
    address?: string;
    city?: string;
    country?: string;
    sameAsUrls: string[];
  } {
    const result: {
      email?: string;
      phone?: string;
      contactPerson?: string;
      address?: string;
      city?: string;
      country?: string;
      sameAsUrls: string[];
    } = { sameAsUrls: [] };

    const scriptRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    const visited = new Set<any>();

    const visitNode = (node: any) => {
      if (!node || typeof node !== 'object') return;
      if (visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        node.forEach(visitNode);
        return;
      }

      const rawEmails = Array.isArray(node.email) ? node.email : [node.email];
      for (const rawEmail of rawEmails) {
        if (typeof rawEmail === 'string' && !result.email) {
          const cleaned = this.decodeHtmlEntities(rawEmail)
            .replace(/^mailto:/i, '')
            .trim()
            .toLowerCase();
          if (cleaned.includes('@') && !this.isInvalidOrPlaceholderEmail(cleaned)) {
            result.email = cleaned;
          }
        }
      }
      if (typeof node.telephone === 'string' && !result.phone) {
        const digits = node.telephone.replace(/\D/g, '');
        if (digits.length >= 7 && digits.length <= 15) {
          result.phone = this.cleanPhoneFormatting(node.telephone);
        }
      }

      if (typeof node.sameAs === 'string' && /^https?:\/\//i.test(node.sameAs)) {
        result.sameAsUrls.push(node.sameAs.trim());
      } else if (Array.isArray(node.sameAs)) {
        for (const s of node.sameAs) {
          if (typeof s === 'string' && /^https?:\/\//i.test(s)) {
            result.sameAsUrls.push(s.trim());
          }
        }
      }

      const typeStr = String(node['@type'] || '').toLowerCase();
      if (
        typeStr.includes('person') &&
        !typeStr.includes('organization') &&
        typeof node.name === 'string' &&
        !result.contactPerson
      ) {
        const cleanPerson = this.sanitizeContactPerson(node.name, companyName);
        if (cleanPerson) result.contactPerson = cleanPerson;
      } else if (
        typeStr.includes('contactpoint') &&
        typeof node.name === 'string' &&
        !result.contactPerson
      ) {
        const cleanPerson = this.sanitizeContactPerson(node.name, companyName);
        if (cleanPerson) result.contactPerson = cleanPerson;
      }
      if (node.founder && typeof node.founder === 'object') visitNode(node.founder);
      if (node.contactPoint) visitNode(node.contactPoint);
      if (node.employee) visitNode(node.employee);
      if (node.member) visitNode(node.member);
      if (node.author && typeof node.author === 'object') visitNode(node.author);
      if (node.mainEntity) visitNode(node.mainEntity);
      if (node.mainEntityOfPage) visitNode(node.mainEntityOfPage);
      if (node.department) visitNode(node.department);
      if (node.subOrganization) visitNode(node.subOrganization);
      if (node.parentOrganization) visitNode(node.parentOrganization);
      if (node.publisher) visitNode(node.publisher);
      if (node.itemListElement) visitNode(node.itemListElement);

      if (node.address && typeof node.address === 'object') {
        const a = node.address;
        const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry]
          .map((p) =>
            typeof p === 'string' ? p.trim() : typeof p === 'object' && p?.name ? String(p.name).trim() : ''
          )
          .filter(Boolean);
        if (parts.length > 0 && !result.address) {
          result.address = parts.join(', ');
        }
        if (typeof a.addressLocality === 'string' && a.addressLocality.trim() && !result.city) {
          result.city = a.addressLocality.trim();
        }
        const countryVal = typeof a.addressCountry === 'string' ? a.addressCountry : a.addressCountry?.name;
        if (typeof countryVal === 'string' && countryVal.trim() && !result.country) {
          result.country = countryVal.trim();
        }
      }

      if (Array.isArray(node['@graph'])) {
        node['@graph'].forEach(visitNode);
      }
    };

    while ((match = scriptRegex.exec(html)) !== null) {
      try {
        const parsed = JSON.parse(match[1].trim());
        visitNode(parsed);
      } catch {
        // ignore malformed JSON-LD block
      }
    }

    return result;
  }

  /**
   * Extracts relevant same-domain contact/legal/privacy/about/team/press/impressum subpage links from HTML
   */
  public static extractContactSubpageLinks(html: string, rootUrl: string): string[] {
    if (!html || typeof html !== 'string') return [];
    const rootParsed = new URL(rootUrl);
    const normHost = (h: string) => h.toLowerCase().replace(/^www\./, '');
    const rootHostNorm = normHost(rootParsed.hostname);
    const rootLangMatch = rootParsed.pathname.match(/^\/([a-z]{2}(?:-[a-z]{2})?)\//i);
    const rootLang = rootLangMatch ? rootLangMatch[1].toLowerCase() : null;
    const links: string[] = [];
    // Only inspect anchor (<a href="...">) navigation links — never <link rel="preload" href="*.woff2">
    const regex = /<a\b[^>]*\bhref=["']([^"'\s<>]+)["']/gi;
    let match: RegExpExecArray | null;

    const contactKeywordPattern =
      /(?:^|[\/_-])(contact(?:-?us)?|impressum|legal|privacy(?:-?policy)?|about(?:-?us|(?=[a-z0-9-]*))?|team|our-team|leadership|people|reach(?:-?us)?|staff|office|offices|press|media|support|company|get-in-touch|find-us|inquiries|enquiries|our-story|who-we-are|connect)(?:$|[\/_-])/i;

    while ((match = regex.exec(html)) !== null) {
      const href = match[1];
      if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:') || href.startsWith('javascript:')) {
        continue;
      }
      try {
        const absoluteUrl = new URL(href, rootUrl);
        absoluteUrl.hash = '';
        if (normHost(absoluteUrl.hostname) === rootHostNorm) {
          const pathLower = absoluteUrl.pathname.toLowerCase();
          // Skip static assets & document downloads
          if (/\.(css|js|mjs|woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|avif|ico|pdf|zip|xml|json|mp4|mp3)$/i.test(pathLower)) {
            continue;
          }
          // Skip app directories / category listings / blog archives / service articles
          if (/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:apps|categories|integrations|templates|blog|post|posts|news|articles|plans-and-packages|docs|marketplace|directory|tag|tags)\b/i.test(pathLower)) {
            continue;
          }
          // Skip foreign-language duplicates like /es/about, /fr/contact unless root URL is localized
          const langPrefixMatch = pathLower.match(/^\/(es|fr|de|it|nl|pt|pt-br|ja|ko|zh|ru|ar|pl|tr|sv|da|fi|no)\//i);
          if (langPrefixMatch && langPrefixMatch[1].toLowerCase() !== rootLang) {
            continue;
          }
          if (contactKeywordPattern.test(pathLower)) {
            const clean = absoluteUrl.toString();
            if (!links.includes(clean) && clean !== rootUrl) {
              links.push(clean);
            }
          }
        }
      } catch {}
    }

    // Prioritize /contact & /impressum, then /about & /team, then /legal & /privacy
    return links.sort((a, b) => {
      const score = (u: string) =>
        /contact|get-in-touch|impressum|enquir|inquir/i.test(u)
          ? 0
          : /about|team|leadership|our-story|who-we-are|office/i.test(u)
          ? 1
          : /press|legal|privacy/i.test(u)
          ? 2
          : 3;
      return score(a) - score(b);
    });
  }

  /**
   * Backward-compatible alias
   */
  public static async inspectWebsite(
    websiteUrl: string,
    _fullName: string
  ): Promise<WebsiteInspectionResult> {
    return this.inspectWebsiteDeep(websiteUrl);
  }

  /**
   * Backward-compatible alias
   */
  public static async extractFromWebsite(
    websiteUrl: string,
    _fullName: string
  ): Promise<{ username: string } | null> {
    const res = await this.inspectWebsiteDeep(websiteUrl);
    return res.username ? { username: res.username } : null;
  }

  /**
   * Extracts all genuine Instagram candidates with source kind and surrounding context
   */
  public static extractInstagramCandidatesFromHtml(
    html: string,
    pageUrl?: string
  ): InstagramCandidateMatch[] {
    if (!html || typeof html !== 'string') return [];
    const candidates: InstagramCandidateMatch[] = [];
    const seen = new Set<string>();

    const addCandidate = (
      rawHandle: string,
      sourceKind: InstagramCandidateMatch['sourceKind'],
      contextText: string
    ) => {
      const handle = rawHandle.trim().replace(/^@/, '').replace(/\.+$/, '');
      if (!handle || !/^[a-zA-Z0-9._]{2,30}$/.test(handle)) return;
      const lower = handle.toLowerCase();
      if (RESERVED_INSTAGRAM_PATHS.has(lower)) return;
      if (/\.(png|jpe?g|gif|js|css|svg|webp|ico)$/i.test(lower)) return;
      if (seen.has(lower)) return;
      seen.add(lower);
      candidates.push({
        username: handle,
        profileUrl: `https://www.instagram.com/${handle}/`,
        sourceKind,
        contextText: contextText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160),
        sourceUrl: pageUrl
      });
    };

    const extractFromMetaContent = (content: string, tagName: string): void => {
      const decoded = this.decodeHtmlEntities(content).trim();
      if (!decoded) return;
      if (/^instagram:\/\//i.test(decoded)) {
        const userMatch =
          decoded.match(/[?&]username=([a-zA-Z0-9._]{2,30})/i) ||
          decoded.match(/^instagram:\/\/(?:user\/)?([a-zA-Z0-9._]{2,30})/i);
        if (userMatch?.[1]) addCandidate(userMatch[1], 'open-graph', `${tagName} ${decoded}`);
        return;
      }
      const urlMatch = decoded.match(/(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})/i);
      if (urlMatch?.[1]) {
        addCandidate(urlMatch[1], 'open-graph', `${tagName} ${decoded}`);
        return;
      }
      if (/^instagram:/i.test(tagName)) {
        addCandidate(decoded, 'open-graph', `${tagName} ${decoded}`);
      }
    };

    // 1. JSON-LD sameAs URLs (highest provenance on official websites)
    const jsonLd = this.parseJsonLdContactData(html);
    for (const url of jsonLd.sameAsUrls) {
      const m = url.match(/(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})/i);
      if (m?.[1]) addCandidate(m[1], 'json-ld', 'JSON-LD sameAs');
    }

    // 2. OpenGraph & <meta> tags (og:url, og:see_also, al:ios:url, al:android:url, instagram:username/site/creator)
    const metaTagRegex = /<meta\b([^>]+)>/gi;
    let mMeta: RegExpExecArray | null;
    while ((mMeta = metaTagRegex.exec(html)) !== null) {
      const attrs = mMeta[1];
      const propMatch = attrs.match(/(?:property|name)=["']([^"']+)["']/i);
      const contentMatch = attrs.match(/content=["']([^"']+)["']/i);
      if (!propMatch?.[1] || !contentMatch?.[1]) continue;
      const metaKey = propMatch[1].trim().toLowerCase();
      if (
        [
          'og:url',
          'og:see_also',
          'al:ios:url',
          'al:android:url',
          'twitter:url',
          'instagram:username',
          'instagram:creator',
          'instagram:site'
        ].includes(metaKey)
      ) {
        extractFromMetaContent(contentMatch[1], metaKey);
      }
    }

    // 3. <link ... rel="me" | rel="canonical" ... href="...instagram.com/...">
    const linkTagRegex = /<link\b([^>]+)>/gi;
    let mLink: RegExpExecArray | null;
    while ((mLink = linkTagRegex.exec(html)) !== null) {
      const attrs = mLink[1];
      const isRelMe = /\brel=["'][^"']*\bme\b[^"']*["']/i.test(attrs);
      const isCanonical = /\brel=["'][^"']*\bcanonical\b[^"']*["']/i.test(attrs);
      if (!isRelMe && !isCanonical) continue;
      const hrefMatch = attrs.match(/href=["'](?:https?:)?\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})[^"']*["']/i);
      if (hrefMatch?.[1]) {
        addCandidate(hrefMatch[1], isCanonical ? 'open-graph' : 'rel-me', isCanonical ? 'link canonical' : 'link rel=me');
      }
    }

    // 4. <a ... href="...instagram.com/..." | "instagram://..."> tags (attribute-order independent)
    const anchorTagRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let mAnchor: RegExpExecArray | null;
    while ((mAnchor = anchorTagRegex.exec(html)) !== null) {
      const attrs = mAnchor[1] || '';
      const inner = mAnchor[2] || '';
      const ariaMatch = attrs.match(/(?:aria-label|title)=["']([^"']+)["']/i);
      const context = `${ariaMatch?.[1] || ''} ${inner}`.trim();
      const hrefMatch = attrs.match(/href=["'](?:https?:)?\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})(?:\/|\?[^"']*|#[^"']*)?["']/i);
      if (hrefMatch?.[1]) {
        addCandidate(hrefMatch[1], 'anchor', context);
        continue;
      }
      const deepLinkMatch = attrs.match(/href=["']instagram:\/\/(?:user\?username=|user\/)?([a-zA-Z0-9._]{2,30})["']/i);
      if (deepLinkMatch?.[1]) {
        addCandidate(deepLinkMatch[1], 'anchor', context);
      }
    }

    // 5. Modern React/Next.js/Nuxt escaped JSON hydration URLs (instagram.com\/handle or \u002Fhandle)
    const normalizedScriptHtml = html
      .replace(/\\u002[fF]/g, '/')
      .replace(/\\\//g, '/');

    // 6. Fallback bare/quoted instagram.com/<handle> URL patterns in HTML/hydration JSON
    const regex = /(?:https?:)?\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})(?:\/?\?[^"'\s<>]*|\/?["'/\s?#])/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(normalizedScriptHtml)) !== null) {
      if (match[1]) addCandidate(match[1], 'text', match[0]);
    }

    return candidates;
  }

  /**
   * Backward-compatible parser returning the primary genuine Instagram handle from HTML text.
   */
  public static parseInstagramUsernameFromHtml(html: string): { username: string } | null {
    const candidates = this.extractInstagramCandidatesFromHtml(html);
    return candidates.length > 0 ? { username: candidates[0].username } : null;
  }

  private static scoreEmailForDomain(
    email: string,
    websiteUrl?: string,
    status: 'Verified Business Email' | 'Unverified Public Email' = 'Verified Business Email',
    isFromContactPage = false
  ): number {
    let score = status === 'Verified Business Email' ? 30 : 5;
    if (isFromContactPage) score += 15;

    const [local = '', domain = ''] = email.toLowerCase().split('@');
    if (websiteUrl) {
      try {
        const siteHost = new URL(websiteUrl).hostname.replace(/^www\./, '').toLowerCase();
        if (domain === siteHost || siteHost.endsWith(`.${domain}`) || domain.endsWith(`.${siteHost}`)) {
          score += 75;
        }
      } catch {}
    }

    if (/^(contact|info|hello|hi|sales|business|office|team|press|media|support|partners)\b/.test(local)) {
      score += 25;
    } else if (/^(legal|privacy|security)\b/.test(local)) {
      score += 12;
    }
    if (/\b(gmail\.com|yahoo\.com|yahoo\.co\.in|hotmail\.com|outlook\.com|aol\.com|icloud\.com)\b/.test(domain)) {
      score -= 20;
    }
    return score;
  }

  /**
   * Extracts ranked authentic public email + verification classification from HTML.
   */
  public static extractBestEmailFromHtml(
    html: string,
    websiteUrl?: string,
    jsonLdEmail?: string
  ): { email: string; status: 'Verified Business Email' | 'Unverified Public Email' } | undefined {
    if (!html || typeof html !== 'string') return undefined;

    const candidates: Array<{
      email: string;
      status: 'Verified Business Email' | 'Unverified Public Email';
      score: number;
    }> = [];
    const seen = new Set<string>();

    let siteHost = '';
    if (websiteUrl) {
      try {
        siteHost = new URL(websiteUrl).hostname.replace(/^www\./, '').toLowerCase();
      } catch {}
    }

    const addEmail = (rawEmail: string, explicitSource: boolean) => {
      const clean = this.decodeHtmlEntities(rawEmail)
        .replace(/^mailto:/i, '')
        .split('?')[0]
        .trim()
        .toLowerCase();
      if (!clean || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12}$/i.test(clean)) return;
      if (this.isInvalidOrPlaceholderEmail(clean)) return;
      if (seen.has(clean)) return;
      seen.add(clean);

      const emailDomain = clean.split('@')[1] || '';
      const sameDomain =
        Boolean(siteHost) &&
        (emailDomain === siteHost || siteHost.endsWith(`.${emailDomain}`) || emailDomain.endsWith(`.${siteHost}`));
      const isFreeMail = /^(gmail\.com|yahoo\.com|hotmail\.com|outlook\.com|aol\.com|icloud\.com)$/i.test(emailDomain);
      const status: 'Verified Business Email' | 'Unverified Public Email' =
        sameDomain || (explicitSource && !isFreeMail)
          ? 'Verified Business Email'
          : 'Unverified Public Email';

      const baseScore = this.scoreEmailForDomain(clean, websiteUrl, status) + (explicitSource ? 20 : 0);
      candidates.push({ email: clean, status, score: baseScore });
    };

    // 1. Cloudflare protected emails (data-cfemail & email-protection#)
    for (const cfEmail of this.decodeCloudflareEmails(html)) {
      addEmail(cfEmail, true);
    }

    // 2. mailto: links (including HTML-entity encoded e.g. &#109;&#97;&#105;&#108;&#116;&#111;&#58; and %40, and JS onclick mailto strings)
    const hrefRegex = /(?:href=|['"])([^"'>\n]*mailto:[^"'>\n]+|&#109;&#97;&#105;&#108;&#116;&#111;&#58;[^"'>\n]+)/gi;
    let match: RegExpExecArray | null;
    while ((match = hrefRegex.exec(html)) !== null) {
      const rawCaptured = match[1].replace(/^["']|["']$/g, '');
      const decodedEntities = this.decodeHtmlEntities(rawCaptured).trim();
      const mailtoIdx = decodedEntities.toLowerCase().indexOf('mailto:');
      if (mailtoIdx === -1) continue;
      const rawAddress = decodedEntities.slice(mailtoIdx + 7);
      try {
        const decodedUri = decodeURIComponent(rawAddress);
        addEmail(decodedUri, true);
      } catch {
        addEmail(rawAddress, true);
      }
    }

    // 3. JSON-LD email
    if (jsonLdEmail) {
      addEmail(jsonLdEmail, true);
    }

    // 3b. Microdata itemprop="email", business:contact_data:email meta tags, and data-email attributes
    const metaEmailPatterns = [
      /<meta[^>]+property=["']business:contact_data:email["'][^>]+content=["']([^"']+)["']/gi,
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']business:contact_data:email["']/gi,
      /itemprop=["']email["'][^>]*content=["']([^"']+)["']/gi,
      /itemprop=["']email["'][^>]*>([^<]{4,120})</gi,
      /data-email=["']([^"']+)["']/gi
    ];
    for (const pat of metaEmailPatterns) {
      let mMeta: RegExpExecArray | null;
      while ((mMeta = pat.exec(html)) !== null) {
        if (mMeta[1]) addEmail(mMeta[1], true);
      }
    }

    // 4. Structured hydration JSON fields (unescape \u0040 first)
    const hydrationNormalized = html.replace(/\\u0040/gi, '@');
    const hydrationRegex =
      /"(?:email|contactEmail|supportEmail|pressEmail|businessEmail|publicEmail|officeEmail|inquiryEmail|clinicEmail)"\s*:\s*"([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12})"/gi;
    let mHyd: RegExpExecArray | null;
    while ((mHyd = hydrationRegex.exec(hydrationNormalized)) !== null) {
      if (mHyd[1]) addEmail(mHyd[1], true);
    }

    // 5. Visible text (strip scripts, styles, svg, tags, decode HTML entities)
    const visibleText = this.decodeHtmlEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
    );

    const textEmailRegex = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,12}\b/g;
    for (const m of visibleText.match(textEmailRegex) || []) {
      addEmail(m, false);
    }

    // 6. Explicit obfuscated visible emails including multi-dot TLDs: "info [at] clinic [dot] co [dot] in"
    const obfRegex =
      /\b([a-zA-Z0-9._%+-]{2,40})\s*(?:\[at\]|\(at\)|\{at\})\s*([a-zA-Z0-9-]+(?:\s*(?:\[dot\]|\(dot\)|\{dot\}|\.)\s*[a-zA-Z0-9-]+)+)\b/gi;
    let mObf: RegExpExecArray | null;
    while ((mObf = obfRegex.exec(visibleText)) !== null) {
      const normalizedDomain = mObf[2].replace(/\s*(?:\[dot\]|\(dot\)|\{dot\}|\.)\s*/gi, '.');
      addEmail(`${mObf[1]}@${normalizedDomain}`, false);
    }

    if (candidates.length === 0) return undefined;
    candidates.sort((a, b) => b.score - a.score);
    return { email: candidates[0].email, status: candidates[0].status };
  }

  /**
   * Parses authentic public email from mailto:, Cloudflare-protected, obfuscated, or visible text patterns in HTML
   */
  public static parseEmailFromHtml(html: string, websiteUrl?: string): string | undefined {
    return this.extractBestEmailFromHtml(html, websiteUrl)?.email;
  }

  private static isInvalidOrPlaceholderEmail(email: string): boolean {
    const lower = email.toLowerCase().trim();
    const [local = '', domain = ''] = lower.split('@');
    if (!local || !domain || !domain.includes('.')) return true;
    const tld = domain.split('.').pop() || '';
    if (!/^[a-z]{2,12}$/.test(tld)) return true;
    if (/^[0-9a-f]{24,}$/i.test(local)) return true;
    if (
      lower.includes('example.com') ||
      lower.includes('example.org') ||
      lower.includes('example.net') ||
      lower.includes('example.edu') ||
      lower.includes('wixpress.com') ||
      lower.includes('sentry.io') ||
      lower.includes('sentry-next.') ||
      lower.includes('domain.com') ||
      lower.includes('yourdomain.') ||
      lower.includes('yoursite.') ||
      lower.includes('yourname') ||
      lower.includes('email.com') ||
      domain === 'government.com' ||
      domain === 'company.com' ||
      domain === 'business.com' ||
      domain === 'website.com' ||
      /^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|user|name|test|demo)$/.test(local) ||
      /\.(png|jpe?g|gif|svg|webp|ico|js|css|woff2?|ttf|eot|map|pdf)$/i.test(lower)
    ) {
      return true;
    }
    return false;
  }

  private static cleanPhoneFormatting(raw: string): string {
    return this.decodeHtmlEntities(raw)
      .replace(/^tel:/i, '')
      .replace(/[\u2010-\u2015\u2212]/g, '-')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private static isPlausiblePhoneNumber(raw: string): boolean {
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return false;
    // Reject obvious ISO dates like 2026-11-14 or 01-01-2025
    if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(raw.trim())) return false;
    // Reject all-identical digits (e.g., 0000000000) or sequential dummy
    if (/^(\d)\1{6,}$/.test(digits) || digits === '1234567890') return false;
    return true;
  }

  /**
   * Parses authentic public phone from tel:, microdata, or visible text patterns in HTML
   */
  public static parsePhoneFromHtml(html: string): string | undefined {
    if (!html || typeof html !== 'string') return undefined;

    // 1. Check tel: links first (highest fidelity)
    const telRegex = /href=["']tel:([^"'>]{5,40})["']/gi;
    let match: RegExpExecArray | null;

    while ((match = telRegex.exec(html)) !== null) {
      let decodedTel = match[1];
      try {
        decodedTel = decodeURIComponent(decodedTel);
      } catch {}
      const phone = this.cleanPhoneFormatting(decodedTel);
      if (!phone || !this.isPlausiblePhoneNumber(phone)) continue;
      if (/[\s().-]/.test(phone) || phone.startsWith('+')) {
        return phone;
      }
    }

    // 2. Microdata itemprop="telephone"
    const microRegex = /itemprop=["']telephone["'][^>]*>([^<]{7,35})</gi;
    let mMicro: RegExpExecArray | null;
    while ((mMicro = microRegex.exec(html)) !== null) {
      const phone = this.cleanPhoneFormatting(mMicro[1]);
      if (this.isPlausiblePhoneNumber(phone) && (/[\s().+-]/.test(phone))) {
        return phone;
      }
    }

    // 3. Fallback: scan visible text AFTER stripping scripts, styles, SVGs, templates, noscript
    const visibleText = this.decodeHtmlEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<template[\s\S]*?<\/template>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
    );

    // Pattern A: International numbers starting with '+' or parenthesized area code '(555) 123-4567'
    const intlOrParenRegex =
      /(?:\+\d{1,3}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?(?:\d{1,5}[\s.-]?){2,4}\d{2,6}|\(\d{2,5}\)[\s.-]?\d{3,4}[\s.-]\d{3,4})/g;
    for (const m of visibleText.match(intlOrParenRegex) || []) {
      const clean = this.cleanPhoneFormatting(m);
      const digits = clean.replace(/\D/g, '');
      if (digits.length >= 10 && digits.length <= 15 && this.isPlausiblePhoneNumber(clean)) {
        return clean;
      }
    }

    // Pattern B: Unparenthesized local separated numbers ONLY when preceded by phone context keywords
    const contextPhoneRegex =
      /(?:tel(?:ephone)?|phone|call|office|fax|mobile|reach|contact|whatsapp)\s*[:\-]?\s*((?:\d{2,4}[\s.-]){2,3}\d{3,5})/gi;
    let mCtx: RegExpExecArray | null;
    while ((mCtx = contextPhoneRegex.exec(visibleText)) !== null) {
      if (mCtx[1]) {
        const clean = this.cleanPhoneFormatting(mCtx[1]);
        const digits = clean.replace(/\D/g, '');
        if (digits.length >= 10 && digits.length <= 15 && this.isPlausiblePhoneNumber(clean)) {
          return clean;
        }
      }
    }

    return undefined;
  }

  private static sanitizeContactPerson(raw: string, companyName?: string): string | undefined {
    const clean = this.decodeHtmlEntities(raw).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length < 4 || clean.length > 60) return undefined;
    const lower = clean.toLowerCase();
    if (GENERIC_NON_PERSON_PHRASES.has(lower)) return undefined;
    if (companyName && lower === companyName.trim().toLowerCase()) return undefined;
    if (
      /\b(foundation|inc|llc|ltd|corp|corporation|company|group|partners|labs|gmbh|agency|studio|support|service|sales|office|team|contact|policy|privacy|terms|cookie|settings|relations|department|desk|executive|officer|director|manager|united states|united kingdom|new york|san francisco|london)\b/i.test(
        clean
      )
    ) {
      return undefined;
    }
    if (/[0-9@/:|]/.test(clean)) return undefined;
    const words = clean.split(' ');
    if (words.length < 2 || words.length > 4) return undefined;
    if (!words.every((w) => /^[A-Z][a-zA-Z'.-]{1,}$/.test(w))) return undefined;
    return clean;
  }

  /**
   * Extracts publicly listed contact person names from inline labels, <dt>/<dd> pairs, and adjacent role/name lines.
   */
  public static parseContactPersonFromHtml(html: string, companyName?: string): string | undefined {
    if (!html || typeof html !== 'string') return undefined;

    // 1. Definition list (<dt>Founder</dt><dd>Jane Doe</dd>)
    const dtDdRegex =
      /<dt[^>]*>\s*(?:Contact Person|Point of Contact|Media Contact|Press Contact|Managing Director|Chief Executive Officer|CEO|Founder|Co-Founder)\s*:?\s*<\/dt>\s*<dd[^>]*>([\s\S]{3,80}?)<\/dd>/gi;
    let mDt: RegExpExecArray | null;
    while ((mDt = dtDdRegex.exec(html)) !== null) {
      const valid = this.sanitizeContactPerson(mDt[1], companyName);
      if (valid) return valid;
    }

    // 2. Visible text lines preserving tag boundaries as newlines
    const visibleText = this.decodeHtmlEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<[^>]+>/g, '\n')
    );

    const roleLabels =
      '(?:Contact Person|Point of Contact|Media Contact|Press Contact|Managing Director|Chief Executive Officer|Co-Founder|Founder)';
    const labelPatterns = [
      // Same-line explicit "Contact Person: Priya Sharma" or "Founder - Alex Rivera"
      new RegExp(
        `${roleLabels}\\s*[:\\-][ \\t]*([A-Z][a-zA-Z'.-]+(?:[ \\t]+[A-Z][a-zA-Z'.-]+){1,3})`,
        'g'
      ),
      // Adjacent line after tag boundary: "Founder\nJohn Doe"
      new RegExp(
        `(?:^|\\n)\\s*${roleLabels}\\s*[:\\-]?\\s*\\n+\\s*([A-Z][a-zA-Z'.-]+(?:[ \\t]+[A-Z][a-zA-Z'.-]+){1,2})\\s*(?:\\n|$)`,
        'g'
      )
    ];

    for (const pattern of labelPatterns) {
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(visibleText)) !== null) {
        if (m[1]) {
          const valid = this.sanitizeContactPerson(m[1], companyName);
          if (valid) return valid;
        }
      }
    }

    return undefined;
  }

  /**
   * Extracts address, city, and country from JSON-LD PostalAddress or <address> elements.
   */
  private static parseAddressFromHtml(
    html: string,
    jsonLd: { address?: string; city?: string; country?: string }
  ): { address?: string; city?: string; country?: string } {
    if (jsonLd.address) {
      return {
        address: jsonLd.address,
        city: jsonLd.city,
        country: jsonLd.country
      };
    }

    const addressTagMatch = html.match(/<address[^>]*>([\s\S]*?)<\/address>/i);
    if (addressTagMatch?.[1]) {
      const cleaned = this.decodeHtmlEntities(addressTagMatch[1])
        .replace(/<[^>]+>/g, ', ')
        .replace(/\s+/g, ' ')
        .replace(/\s*,\s*,+/g, ', ')
        .replace(/^,\s*|,\s*$/g, '')
        .trim();
      if (cleaned.length >= 6 && cleaned.length <= 200) {
        return { address: cleaned, city: jsonLd.city, country: jsonLd.country };
      }
    }

    return { city: jsonLd.city, country: jsonLd.country };
  }

  /**
   * Extracts genuine LinkedIn profile/company URLs and other social links from HTML & JSON-LD sameAs.
   */
  public static parseOtherSocialsFromHtml(
    html: string,
    sameAsUrls: string[] = []
  ): { linkedInUrl?: string; otherSocialUrls?: string[] } {
    let linkedInUrl: string | undefined;
    const otherSocials = new Set<string>();

    const collectedUrls = [...sameAsUrls];
    const hrefRegex = /href=["']((?:https?:)?\/\/[^"'\s<>]+)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = hrefRegex.exec(html)) !== null) {
      const u = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
      collectedUrls.push(u);
    }

    for (const rawUrl of collectedUrls) {
      try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
        const path = parsed.pathname.replace(/\/+$/, '');

        if (host.endsWith('linkedin.com')) {
          if (/^\/(in|pub)\/[a-zA-Z0-9._%-]+$/i.test(path)) {
            if (!linkedInUrl) linkedInUrl = `https://www.linkedin.com${path}`;
          } else if (/^\/company\/[a-zA-Z0-9._%-]+$/i.test(path)) {
            otherSocials.add(`https://www.linkedin.com${path}`);
          }
        } else if (host === 'twitter.com' || host === 'x.com') {
          if (/^\/[a-zA-Z0-9_]{1,20}$/i.test(path) && !/^\/(intent|share|home|explore|search|i)$/i.test(path)) {
            otherSocials.add(`https://${host}${path}`);
          }
        } else if (host === 'facebook.com' || host === 'fb.com') {
          if (/^\/[a-zA-Z0-9._-]{2,}$/i.test(path) && !/^\/(sharer\.php|share\.php|dialog|tr)$/i.test(path)) {
            otherSocials.add(`https://www.facebook.com${path}`);
          }
        } else if (host === 'youtube.com') {
          if (/^\/(@[a-zA-Z0-9._-]+|channel\/[a-zA-Z0-9_-]+|c\/[a-zA-Z0-9._-]+)$/i.test(path)) {
            otherSocials.add(`https://www.youtube.com${path}`);
          }
        }
      } catch {
        // ignore invalid URL
      }
    }

    return {
      linkedInUrl,
      otherSocialUrls: otherSocials.size > 0 ? Array.from(otherSocials) : undefined
    };
  }
}
