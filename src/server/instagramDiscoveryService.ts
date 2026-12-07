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

import crypto from 'node:crypto';
import {
  InstagramFollowerErrorCategory,
  InstagramFollowerStatus,
  InstagramGraphAuthModel,
  InstagramGraphConnectionStatus,
  InstagramGraphDiagnostics,
  InstagramGraphPageAssociation,
  InstagramGraphPermissionDiagnostics,
  InstagramGraphRequestDiagnostic,
  InstagramGraphValidationResult,
  InstagramPlatformStatus,
  InstagramProfileStatus,
  InstagramSourceStatus,
  InstagramVerificationStatus
} from '../types';
import {
  hasVerifiedContactEvidence,
  isGenuineContactPageUrl,
  isOfficialBusinessWebsiteUrl,
  normalizeOfficialWebsiteUrl
} from '../services/leadNormalizer';
import { WebsiteDiscoveryService } from './websiteDiscoveryService';
import {
  InstagramCredentialService,
  type PersistedInstagramCredentialResolution
} from './instagramCredentialService';
import { hasEncryptionKeyConfigured } from './cryptoService';

export interface GraphCredentialsOverride {
  accessToken?: string;
  igBusinessAccountId?: string;
  blockEnvFallbackReason?: string;
}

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
  graphCredentials?: GraphCredentialsOverride;
}

export interface InstagramCandidateMatch {
  username: string;
  profileUrl: string;
  sourceKind: 'json-ld' | 'rel-me' | 'anchor' | 'text';
  contextText: string;
}

export interface WebsiteInspectionResult {
  username?: string;
  instagramCandidates?: InstagramCandidateMatch[];
  instagramFollowersFromWebsite?: number;
  instagramFollowersSource?: string;
  instagramFollowersRetrievedAt?: string;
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
  instagramLastCheckedAt: string;
  instagramProfileStatus?: InstagramProfileStatus;
  instagramFollowerStatus?: InstagramFollowerStatus;
  instagramFollowers?: number;
  instagramFollowersSource?: string;
  instagramFollowersRetrievedAt?: string;
  instagramFollowerErrorReason?: string;
  instagramFollowerApiAttempted?: boolean;
  instagramFollowerErrorCategory?: InstagramFollowerErrorCategory;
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
      graphCredentials?: GraphCredentialsOverride;
    } = {}
  ): Promise<InstagramDiscoveryResult> {
    const effectiveGraphCredentials = options.graphCredentials ?? target.graphCredentials;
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
    let wikidataInsta: { username: string; attributedTo: string; source: string } | null = null;
    let wikidataFollowerInfo: { count: number; source: string; retrievedAt?: string } | undefined;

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
                source: wd.instagramFromEmployer ? 'Wikidata Employer (P108/P2003)' : 'Wikidata (P2003)'
              };
            }
            if (wd.instagramFollowers !== undefined) {
              wikidataFollowerInfo = {
                count: wd.instagramFollowers,
                source: wd.instagramFollowersSource || 'Wikidata (P8687)',
                retrievedAt: wd.instagramFollowersRetrievedAt || checkedAt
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

    const resolveFollowerMetadata = (platformCheck: {
      status: InstagramPlatformStatus;
      checkedAt: string;
      details: string;
      followerCount?: number;
      followerStatus?: InstagramFollowerStatus;
      followerSource?: string;
      followerRetrievedAt?: string;
      followerFailureReason?: string;
      followerApiAttempted?: boolean;
      followerErrorCategory?: InstagramFollowerErrorCategory;
    }) => {
      if (platformCheck.followerCount !== undefined) {
        return {
          instagramFollowerStatus: 'RETRIEVED' as InstagramFollowerStatus,
          instagramFollowers: platformCheck.followerCount,
          instagramFollowersSource: platformCheck.followerSource || 'Instagram Public Profile',
          instagramFollowersRetrievedAt: platformCheck.followerRetrievedAt || platformCheck.checkedAt,
          instagramFollowerErrorReason: undefined,
          instagramFollowerApiAttempted: Boolean(platformCheck.followerApiAttempted),
          instagramFollowerErrorCategory: undefined
        };
      }
      if (inspection.instagramFollowersFromWebsite !== undefined) {
        return {
          instagramFollowerStatus: 'RETRIEVED' as InstagramFollowerStatus,
          instagramFollowers: inspection.instagramFollowersFromWebsite,
          instagramFollowersSource:
            inspection.instagramFollowersSource || 'Website JSON-LD (InteractionCounter)',
          instagramFollowersRetrievedAt: inspection.instagramFollowersRetrievedAt || checkedAt,
          instagramFollowerErrorReason: undefined,
          instagramFollowerApiAttempted: Boolean(platformCheck.followerApiAttempted),
          instagramFollowerErrorCategory: undefined
        };
      }
      if (wikidataFollowerInfo !== undefined) {
        return {
          instagramFollowerStatus: 'RETRIEVED' as InstagramFollowerStatus,
          instagramFollowers: wikidataFollowerInfo.count,
          instagramFollowersSource: wikidataFollowerInfo.source,
          instagramFollowersRetrievedAt: wikidataFollowerInfo.retrievedAt || checkedAt,
          instagramFollowerErrorReason: undefined,
          instagramFollowerApiAttempted: Boolean(platformCheck.followerApiAttempted),
          instagramFollowerErrorCategory: undefined
        };
      }
      return {
        instagramFollowerStatus: (shouldCheckPlatform
          ? 'FOLLOWER_COUNT_UNAVAILABLE'
          : 'NOT_CHECKED') as InstagramFollowerStatus,
        instagramFollowers: undefined,
        instagramFollowersSource: undefined,
        instagramFollowersRetrievedAt: platformCheck.followerRetrievedAt || checkedAt,
        instagramFollowerErrorReason:
          platformCheck.followerFailureReason ||
          (shouldCheckPlatform
            ? 'Public follower count unavailable from Instagram or website metadata'
            : 'Follower count lookup skipped'),
        instagramFollowerApiAttempted: Boolean(platformCheck.followerApiAttempted),
        instagramFollowerErrorCategory:
          platformCheck.followerErrorCategory ||
          (shouldCheckPlatform ? ('UNAVAILABLE' as InstagramFollowerErrorCategory) : undefined)
      };
    };

    // Priority A: Source-confirmed Wikidata Instagram P2003
    if (wikidataInsta) {
      const platformCheck = shouldCheckPlatform
        ? await this.verifyInstagramPlatform(wikidataInsta.username, {
            graphCredentials: effectiveGraphCredentials
          })
        : {
            status: 'Not Checked' as InstagramPlatformStatus,
            checkedAt,
            details: 'Not checked directly against Instagram.com',
            followerStatus: 'NOT_CHECKED' as InstagramFollowerStatus,
            followerRetrievedAt: checkedAt,
            followerApiAttempted: false
          };
      const combinedStatus: InstagramVerificationStatus =
        platformCheck.status === 'Not Found (404)'
          ? 'Needs Review'
          : platformCheck.status === 'Platform Verified'
          ? 'Verified'
          : 'Source Confirmed';

      const followerMeta = resolveFollowerMetadata(platformCheck);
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
        instagramLastCheckedAt: checkedAt,
        instagramProfileStatus: profileStatus,
        ...followerMeta,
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
          instagramFollowerStatus: 'NOT_CHECKED',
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
          ? await this.verifyInstagramPlatform(inspection.username, {
              graphCredentials: effectiveGraphCredentials
            })
          : {
              status: 'Not Checked' as InstagramPlatformStatus,
              checkedAt,
              details: 'Not checked directly against Instagram.com',
              followerStatus: 'NOT_CHECKED' as InstagramFollowerStatus,
              followerRetrievedAt: checkedAt
            };

        const combinedStatus: InstagramVerificationStatus =
          platformCheck.status === 'Not Found (404)'
            ? 'Needs Review'
            : ownership.status === 'Source Confirmed'
            ? platformCheck.status === 'Platform Verified'
              ? 'Verified'
              : 'Source Confirmed'
            : ownership.status;

        const followerMeta = resolveFollowerMetadata(platformCheck);
        const profileStatus: InstagramProfileStatus =
          platformCheck.status === 'Not Found (404)' ? 'NOT_FOUND' : 'PROFILE_FOUND';

        return {
          instagramUsername: inspection.username,
          instagramProfileUrl: `https://www.instagram.com/${inspection.username}/`,
          instagramVerificationStatus: combinedStatus,
          instagramSourceStatus: ownership.status === 'Source Confirmed' ? 'Source Confirmed' : 'Needs Review',
          instagramPlatformStatus: platformCheck.status,
          instagramPlatformCheckedAt: platformCheck.checkedAt,
          instagramVerificationEvidence: `Source: ${ownership.reason} (source: ${inspection.sourcePageUrl || validWebsite}). Platform: ${platformCheck.details}.`,
          instagramDiscoverySource: 'Official Business Website',
          instagramLastCheckedAt: checkedAt,
          instagramProfileStatus: profileStatus,
          ...followerMeta,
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
          instagramFollowerStatus: 'NOT_CHECKED',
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
          instagramFollowerStatus: 'NOT_CHECKED',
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
        instagramFollowerStatus: 'NOT_CHECKED',
        ...enrichmentFields
      };
    }

    // Priority C: Candidate username provided for manual verification
    if (target.currentUsername && /^[a-zA-Z0-9._]{2,30}$/.test(target.currentUsername.replace(/^@/, ''))) {
      const cleanHandle = target.currentUsername.replace(/^@/, '').trim();
      const platformCheck =
        options.checkPlatform === true
          ? await this.verifyInstagramPlatform(cleanHandle, {
              graphCredentials: effectiveGraphCredentials
            })
          : {
              status: 'Not Checked' as InstagramPlatformStatus,
              checkedAt,
              details: 'Candidate handle not yet verified on Instagram.com',
              followerStatus: 'NOT_CHECKED' as InstagramFollowerStatus,
              followerRetrievedAt: checkedAt
            };
      const followerMeta =
        options.checkPlatform === true
          ? resolveFollowerMetadata(platformCheck)
          : {
              instagramFollowerStatus: 'NOT_CHECKED' as InstagramFollowerStatus,
              instagramFollowers: undefined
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
        ...followerMeta,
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
      instagramFollowerStatus: 'NOT_CHECKED',
      ...enrichmentFields
    };
  }

  private static parseFormattedFollowerNumber(rawNum: string, suffix = ''): number | undefined {
    const cleanedRaw = rawNum.trim();
    if (!cleanedRaw) return undefined;
    // Handle comma decimals with shorthand suffix like "15,5k" vs thousands separators "1,250"
    const normalizedNumStr =
      suffix && /^\d+,\d{1,2}$/.test(cleanedRaw)
        ? cleanedRaw.replace(',', '.')
        : cleanedRaw.replace(/,/g, '');
    const num = parseFloat(normalizedNumStr);
    if (!Number.isFinite(num) || num < 0) return undefined;
    const mult = suffix.toLowerCase();
    let multiplier = 1;
    if (mult === 'k') multiplier = 1000;
    else if (mult === 'm') multiplier = 1000000;
    else if (mult === 'b') multiplier = 1000000000;
    return Math.round(num * multiplier);
  }

  /**
   * Parses public numeric Instagram follower counts from HTML meta tags or structured data.
   * Supports patterns: "1,234 Followers", "15.5k Followers", "1.2M Followers", "follower_count": 1234.
   * Never guesses or fabricates follower counts.
   */
  public static extractFollowerCountFromHtml(body: string): number | undefined {
    if (!body || typeof body !== 'string') return undefined;

    const followerLabelRegex =
      /([0-9][0-9.,]*)\s*([kKmMbB]?)\s+(?:Followers?|abonn[eé]s|seguidores|seguaci)/i;
    const labeledFollowerRegex =
      /Followers?\s*[:\-]\s*([0-9][0-9.,]*)\s*([kKmMbB]?)/i;

    // 1. og:description or name="description" pattern: "1,234 Followers" or "1.2M Followers"
    const metaDescMatch =
      body.match(/<meta[^>]+(?:property=["']og:description["']|name=["']description["'])[^>]+content=["']([^"']+)["']/i) ||
      body.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property=["']og:description["']|name=["']description["'])/i);

    if (metaDescMatch?.[1]) {
      const desc = this.decodeHtmlEntities(metaDescMatch[1]);
      const followerMatch = desc.match(followerLabelRegex) || desc.match(labeledFollowerRegex);
      if (followerMatch) {
        const parsed = this.parseFormattedFollowerNumber(followerMatch[1], followerMatch[2] || '');
        if (parsed !== undefined) return parsed;
      }
    }

    // 2. Direct description or text match in body
    const directMatch = body.match(followerLabelRegex) || body.match(labeledFollowerRegex);
    if (directMatch) {
      const parsed = this.parseFormattedFollowerNumber(directMatch[1], directMatch[2] || '');
      if (parsed !== undefined) return parsed;
    }

    // 3. JSON metadata / script tags: "edge_followed_by":{"count":1234}, "followed_by":{"count":1234}, "follower_count":1234
    const edgeMatch =
      body.match(/"edge_followed_by"\s*:\s*\{\s*"count"\s*:\s*(\d+)/i) ||
      body.match(/"followed_by"\s*:\s*\{\s*"count"\s*:\s*(\d+)/i);
    if (edgeMatch?.[1]) {
      const count = parseInt(edgeMatch[1], 10);
      if (!Number.isNaN(count)) return count;
    }

    const countMatch =
      body.match(/"follower_count"\s*:\s*(\d+)/i) ||
      body.match(/"followers_count"\s*:\s*(\d+)/i) ||
      body.match(/"followersCount"\s*:\s*(\d+)/i);
    if (countMatch?.[1]) {
      const count = parseInt(countMatch[1], 10);
      if (!Number.isNaN(count)) return count;
    }

    // 4. Schema.org InteractionCounter + FollowAction on Instagram profile page
    if (/FollowAction/i.test(body)) {
      const interactionMatch = body.match(/"userInteractionCount"\s*:\s*"?(\d+)"?/i);
      if (interactionMatch?.[1]) {
        const count = parseInt(interactionMatch[1], 10);
        if (!Number.isNaN(count)) return count;
      }
    }

    return undefined;
  }

  private static lastGraphCheckAt: string | null = null;
  private static lastGraphConnectionStatus: InstagramGraphConnectionStatus | null = null;
  private static lastGraphConnectedAccountVerified: boolean | null = null;
  private static lastGraphBusinessDiscoveryStatus: InstagramGraphConnectionStatus | null = null;
  private static lastGraphBusinessDiscoveryAccessible: boolean | null = null;
  private static lastGraphAuthenticated: boolean | null = null;
  private static lastGraphError: string | null = null;
  private static lastGraphErrorCode: number | null = null;
  private static lastGraphErrorSubcode: number | null = null;
  private static lastGraphFbtraceId: string | null = null;
  private static lastGraphTestedUsername: string | null = null;
  private static lastGraphFollowerCountReturned: boolean | null = null;
  private static lastGraphFollowerCount: number | null = null;
  private static lastGraphEndpointHost: 'graph.facebook.com' | 'graph.instagram.com' = 'graph.facebook.com';
  private static lastGraphAccountProfile: InstagramGraphDiagnostics['lastAccountProfile'] = null;
  private static lastGraphRequestDiagnostic: InstagramGraphRequestDiagnostic | null = null;
  private static lastGraphPermissionDiagnostics: InstagramGraphPermissionDiagnostics | null = null;
  private static lastGraphPageAssociation: InstagramGraphPageAssociation | null = null;
  private static lastGraphDiagnosisSummary: string | null = null;
  private static graphApiSuccesses = 0;
  private static graphApiPermissionErrors = 0;
  private static graphApiUnavailableProfiles = 0;
  private static graphApiAuthFailures = 0;
  private static graphApiRateLimits = 0;
  private static verifiedConnectedAccountCache = new Map<
    string,
    { accountId: string; username: string; followersCount: number; retrievedAt: string }
  >();

  private static expiredTokenSha256: string | null = null;

  private static hashTokenFingerprint(token?: string): string | null {
    if (!token || !token.trim()) return null;
    return crypto.createHash('sha256').update(token.trim()).digest('hex');
  }

  public static isExpiredTokenGraphError(
    errorCode?: number | null,
    errorSubcode?: number | null,
    rawMsg?: string
  ): boolean {
    const code = typeof errorCode === 'number' ? errorCode : Number(errorCode);
    const subcode = typeof errorSubcode === 'number' ? errorSubcode : Number(errorSubcode);
    const msg = String(rawMsg || '').toLowerCase();

    if (code === 190 && subcode === 463) {
      return true;
    }
    if (
      code === 190 &&
      /session has expired|access token has expired|token has expired|error validating access token:\s*session has expired/i.test(
        msg
      )
    ) {
      return true;
    }
    if (subcode === 463 && /expired/i.test(msg)) {
      return true;
    }
    return false;
  }

  public static isRevokedTokenGraphError(
    errorCode?: number | null,
    errorSubcode?: number | null,
    rawMsg?: string
  ): boolean {
    const code = typeof errorCode === 'number' ? errorCode : Number(errorCode);
    const subcode = typeof errorSubcode === 'number' ? errorSubcode : Number(errorSubcode);
    const msg = String(rawMsg || '').toLowerCase();

    if (code === 190 && (subcode === 458 || subcode === 459 || subcode === 460 || subcode === 467)) {
      return true;
    }
    if (
      code === 190 &&
      /has been invalidated|user has not authorized application|not authorized application|changed their password|revoked/i.test(
        msg
      )
    ) {
      return true;
    }
    return false;
  }

  public static resetGraphDiagnostics(): void {
    this.lastGraphCheckAt = null;
    this.lastGraphConnectionStatus = null;
    this.lastGraphConnectedAccountVerified = null;
    this.lastGraphBusinessDiscoveryStatus = null;
    this.lastGraphBusinessDiscoveryAccessible = null;
    this.lastGraphAuthenticated = null;
    this.lastGraphError = null;
    this.lastGraphErrorCode = null;
    this.lastGraphErrorSubcode = null;
    this.lastGraphFbtraceId = null;
    this.lastGraphTestedUsername = null;
    this.lastGraphFollowerCountReturned = null;
    this.lastGraphFollowerCount = null;
    this.lastGraphEndpointHost = 'graph.facebook.com';
    this.lastGraphAccountProfile = null;
    this.lastGraphRequestDiagnostic = null;
    this.lastGraphPermissionDiagnostics = null;
    this.lastGraphPageAssociation = null;
    this.lastGraphDiagnosisSummary = null;
    this.graphApiSuccesses = 0;
    this.graphApiPermissionErrors = 0;
    this.graphApiUnavailableProfiles = 0;
    this.graphApiAuthFailures = 0;
    this.graphApiRateLimits = 0;
    this.expiredTokenSha256 = null;
    this.verifiedConnectedAccountCache.clear();
  }

  private static redactGraphSecret(message: string, secret?: string): string {
    let cleaned = String(message || 'Instagram Graph API error').replace(
      /access_token=[^&\s"']+/gi,
      'access_token=[REDACTED]'
    );
    if (secret && secret.trim().length >= 4) {
      const s = secret.trim();
      cleaned = cleaned.replaceAll(s, '[REDACTED]');
      const encoded = encodeURIComponent(s);
      if (encoded !== s) {
        cleaned = cleaned.replaceAll(encoded, '[REDACTED]');
      }
    }
    return cleaned;
  }

  private static maskAccountId(accountId?: string): string | null {
    if (!accountId || !accountId.trim()) return null;
    const trimmed = accountId.trim();
    if (trimmed.length <= 7) return '***';
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
  }

  private static isPlaceholderCredential(value?: string): boolean {
    if (!value) return true;
    const trimmed = value.trim();
    if (!trimmed) return true;
    if (/^<.+>$/.test(trimmed)) return true;
    if (
      /^(?:your[-_]|placeholder|changeme|replace[-_]|example[-_]|sample[-_]|insert[-_]|enter[-_]|dummy[-_]|xxx+)/i.test(
        trimmed
      )
    ) {
      return true;
    }
    if (
      /^(?:your_?token|your_?access_?token|your_?account_?id|instagram_?access_?token|instagram_?business_?account_?id)$/i.test(
        trimmed
      )
    ) {
      return true;
    }
    return false;
  }

  private static readonly DEFAULT_PRODUCTION_IG_BUSINESS_ACCOUNT_ID = '17841465081227107';

  private static inspectGraphCredentials(override?: GraphCredentialsOverride): {
    accessToken?: string;
    igBusinessAccountId?: string;
    tokenPlaceholderDetected: boolean;
    accountIdPlaceholderDetected: boolean;
    blockEnvFallbackReason?: string;
  } {
    if (override?.blockEnvFallbackReason) {
      const explicitAccountId = override.igBusinessAccountId?.trim();
      const accountIdPlaceholder = Boolean(
        explicitAccountId && this.isPlaceholderCredential(explicitAccountId)
      );
      return {
        accessToken: undefined,
        igBusinessAccountId: explicitAccountId && !accountIdPlaceholder ? explicitAccountId : undefined,
        tokenPlaceholderDetected: false,
        accountIdPlaceholderDetected: accountIdPlaceholder,
        blockEnvFallbackReason: override.blockEnvFallbackReason
      };
    }

    const rawToken =
      override?.accessToken?.trim() ||
      process.env.INSTAGRAM_ACCESS_TOKEN?.trim() ||
      process.env.META_INSTAGRAM_ACCESS_TOKEN?.trim() ||
      undefined;
    const rawAccountId =
      override?.igBusinessAccountId?.trim() ||
      process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID?.trim() ||
      process.env.META_IG_USER_ID?.trim() ||
      process.env.INSTAGRAM_USER_ID?.trim() ||
      undefined;

    const tokenPlaceholderDetected = Boolean(rawToken && this.isPlaceholderCredential(rawToken));
    const accountIdPlaceholderDetected = Boolean(rawAccountId && this.isPlaceholderCredential(rawAccountId));
    const cleanToken = rawToken && !tokenPlaceholderDetected ? rawToken : undefined;
    let cleanAccountId = rawAccountId && !accountIdPlaceholderDetected ? rawAccountId : undefined;

    if (!cleanAccountId && cleanToken && process.env.VERCEL_ENV === 'production') {
      cleanAccountId = this.DEFAULT_PRODUCTION_IG_BUSINESS_ACCOUNT_ID;
    }

    return {
      accessToken: cleanToken,
      igBusinessAccountId: cleanAccountId,
      tokenPlaceholderDetected,
      accountIdPlaceholderDetected
    };
  }

  private static resolveGraphCredentials(override?: GraphCredentialsOverride): {
    accessToken?: string;
    igBusinessAccountId?: string;
    blockEnvFallbackReason?: string;
  } {
    const { accessToken, igBusinessAccountId, blockEnvFallbackReason } =
      this.inspectGraphCredentials(override);
    return { accessToken, igBusinessAccountId, blockEnvFallbackReason };
  }

  private static resolveGraphApiVersion(): string {
    const raw = process.env.INSTAGRAM_GRAPH_API_VERSION?.trim();
    if (raw && /^v\d+\.\d+$/.test(raw)) return raw;
    return 'v26.0';
  }

  private static detectGraphHost(accessToken?: string): 'graph.facebook.com' | 'graph.instagram.com' {
    if (accessToken && /^IG[A-Z0-9]/i.test(accessToken.trim())) {
      return 'graph.instagram.com';
    }
    return 'graph.facebook.com';
  }

  private static mapCategoryToConnectionStatus(
    category?: InstagramFollowerErrorCategory,
    details?: { errorCode?: number | null; errorSubcode?: number | null; errorMessage?: string | null }
  ): Exclude<InstagramGraphConnectionStatus, 'Not Configured' | 'Not Tested' | 'Connected'> {
    if (category === 'AUTH_ERROR') {
      if (
        this.isExpiredTokenGraphError(
          details?.errorCode,
          details?.errorSubcode,
          details?.errorMessage || undefined
        ) ||
        this.isRevokedTokenGraphError(
          details?.errorCode,
          details?.errorSubcode,
          details?.errorMessage || undefined
        )
      ) {
        return 'REAUTHORIZATION_REQUIRED';
      }
      return 'Authentication Failed';
    }
    if (category === 'PERMISSION_ERROR') return 'Permission Error';
    if (category === 'RATE_LIMIT') return 'Rate Limited';
    return 'Error';
  }

  private static resolveMetaAppCredentials(): { appId: string; appSecret: string } | null {
    const rawAppId =
      process.env.META_APP_ID?.trim() ||
      process.env.FACEBOOK_APP_ID?.trim() ||
      process.env.INSTAGRAM_APP_ID?.trim() ||
      '';
    const rawAppSecret =
      process.env.META_APP_SECRET?.trim() ||
      process.env.FACEBOOK_APP_SECRET?.trim() ||
      process.env.INSTAGRAM_APP_SECRET?.trim() ||
      '';
    if (
      !rawAppId ||
      !rawAppSecret ||
      this.isPlaceholderCredential(rawAppId) ||
      this.isPlaceholderCredential(rawAppSecret)
    ) {
      return null;
    }
    return { appId: rawAppId, appSecret: rawAppSecret };
  }

  private static async exchangeLongLivedFacebookToken(params: {
    accessToken: string;
    apiVersion: string;
    timeoutMs: number;
  }): Promise<{ upgraded: boolean; accessToken: string; tokenExpiresAt: string | null }> {
    const appCreds = this.resolveMetaAppCredentials();
    if (!appCreds) {
      return { upgraded: false, accessToken: params.accessToken, tokenExpiresAt: null };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(params.timeoutMs, 4000));
    try {
      const url = `https://graph.facebook.com/${params.apiVersion}/oauth/access_token?grant_type=fb_exchange_token&client_id=${encodeURIComponent(
        appCreds.appId
      )}&client_secret=${encodeURIComponent(
        appCreds.appSecret
      )}&fb_exchange_token=${encodeURIComponent(params.accessToken)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
      const payload: any = await res.json().catch(() => null);
      if (res.ok && typeof payload?.access_token === 'string' && payload.access_token.trim()) {
        const expiresInSec =
          typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
            ? payload.expires_in
            : null;
        return {
          upgraded: true,
          accessToken: payload.access_token.trim(),
          tokenExpiresAt: expiresInSec ? new Date(Date.now() + expiresInSec * 1000).toISOString() : null
        };
      }
    } catch {
      // Non-fatal: retain already-validated token
    } finally {
      clearTimeout(timer);
    }
    return { upgraded: false, accessToken: params.accessToken, tokenExpiresAt: null };
  }

  private static async inspectTokenExpirationViaDebugToken(params: {
    accessToken: string;
    apiVersion: string;
    timeoutMs: number;
  }): Promise<string | null> {
    const appCreds = this.resolveMetaAppCredentials();
    if (!appCreds) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(params.timeoutMs, 3500));
    try {
      const appToken = `${appCreds.appId}|${appCreds.appSecret}`;
      const url = `https://graph.facebook.com/${params.apiVersion}/debug_token?input_token=${encodeURIComponent(
        params.accessToken
      )}&access_token=${encodeURIComponent(appToken)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
      const payload: any = await res.json().catch(() => null);
      const expiresAtUnix = payload?.data?.expires_at;
      if (res.ok && typeof expiresAtUnix === 'number' && Number.isFinite(expiresAtUnix) && expiresAtUnix > 0) {
        return new Date(expiresAtUnix * 1000).toISOString();
      }
    } catch {
      // Optional metadata inspection
    } finally {
      clearTimeout(timer);
    }
    return null;
  }

  private static async refreshInstagramLoginToken(params: {
    accessToken: string;
    timeoutMs: number;
  }): Promise<{ refreshed: boolean; accessToken: string; tokenExpiresAt: string | null }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(params.timeoutMs, 4000));
    try {
      const url = `https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(
        params.accessToken
      )}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
      const payload: any = await res.json().catch(() => null);
      if (res.ok && typeof payload?.access_token === 'string' && payload.access_token.trim()) {
        const expiresInSec =
          typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) && payload.expires_in > 0
            ? payload.expires_in
            : null;
        return {
          refreshed: true,
          accessToken: payload.access_token.trim(),
          tokenExpiresAt: expiresInSec ? new Date(Date.now() + expiresInSec * 1000).toISOString() : null
        };
      }
    } catch {
      // Non-fatal: retain already-validated token
    } finally {
      clearTimeout(timer);
    }
    return { refreshed: false, accessToken: params.accessToken, tokenExpiresAt: null };
  }

  /**
   * Automatically refreshes a valid near-expiry persisted token ONLY when supported by Meta
   * (Instagram Login ig_refresh_token for valid tokens within 7 days of expiration).
   * Never attempts to auto-revive an already-expired or revoked token.
   */
  public static async refreshPersistedTokenIfNeeded(
    persisted: PersistedInstagramCredentialResolution
  ): Promise<PersistedInstagramCredentialResolution> {
    if (
      !persisted.found ||
      !persisted.accessToken ||
      persisted.connectionStatus !== 'Connected' ||
      !persisted.workspaceId ||
      !persisted.clientId ||
      !persisted.tokenExpiresAt
    ) {
      return persisted;
    }

    const expiresAtMs = Date.parse(persisted.tokenExpiresAt);
    const nowMs = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs || expiresAtMs - nowMs > sevenDaysMs) {
      return persisted;
    }

    if (this.detectGraphHost(persisted.accessToken) !== 'graph.instagram.com') {
      return persisted;
    }

    const refreshRes = await this.refreshInstagramLoginToken({
      accessToken: persisted.accessToken,
      timeoutMs: 4000
    });
    if (!refreshRes.refreshed) {
      return persisted;
    }

    const stored = await InstagramCredentialService.updatePersistedRefreshedToken({
      workspaceId: persisted.workspaceId,
      clientId: persisted.clientId,
      accessToken: refreshRes.accessToken,
      tokenExpiresAt: refreshRes.tokenExpiresAt
    });
    if (!stored.updated) {
      return persisted;
    }

    return {
      ...persisted,
      accessToken: refreshRes.accessToken,
      tokenExpiresAt: stored.tokenExpiresAt || refreshRes.tokenExpiresAt || persisted.tokenExpiresAt
    };
  }

  private static resolveAuthModel(
    host: 'graph.facebook.com' | 'graph.instagram.com'
  ): InstagramGraphAuthModel {
    return host === 'graph.instagram.com'
      ? 'Instagram Login (graph.instagram.com)'
      : 'Facebook Login (graph.facebook.com)';
  }

  private static readonly FACEBOOK_LOGIN_BUSINESS_DISCOVERY_SCOPES = [
    'instagram_basic',
    'pages_show_list',
    'pages_read_engagement'
  ];

  private static buildSanitizedGraphEndpoint(
    host: 'graph.facebook.com' | 'graph.instagram.com',
    apiVersion: string,
    nodeId: string,
    fields?: string
  ): string {
    const base = `https://${host}/${apiVersion}/${encodeURIComponent(nodeId)}`;
    return fields ? `${base}?fields=${fields}` : base;
  }

  private static async inspectFacebookLoginPermissionsAndPages(params: {
    accessToken: string;
    igBusinessAccountId: string;
    apiVersion: string;
    timeoutMs: number;
  }): Promise<{
    permissionDiagnostics: InstagramGraphPermissionDiagnostics;
    pageAssociation: InstagramGraphPageAssociation;
  }> {
    const { accessToken, igBusinessAccountId, apiVersion, timeoutMs } = params;
    const authModel: InstagramGraphAuthModel = 'Facebook Login (graph.facebook.com)';
    const permEndpointSanitized = `https://graph.facebook.com/${apiVersion}/me/permissions`;
    const pagesEndpointSanitized = `https://graph.facebook.com/${apiVersion}/me/accounts`;

    const fetchWithTimeout = async (url: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: controller.signal
        });
        const payload: any = await res.json().catch(() => null);
        return { res, payload };
      } finally {
        clearTimeout(timer);
      }
    };

    const permUrl = `${permEndpointSanitized}?access_token=${encodeURIComponent(accessToken)}`;
    const pagesUrl = `${pagesEndpointSanitized}?fields=id,name,instagram_business_account{id,username,followers_count},connected_instagram_account{id,username}&access_token=${encodeURIComponent(
      accessToken
    )}`;

    const [permResult, pagesResult] = await Promise.allSettled([
      fetchWithTimeout(permUrl),
      fetchWithTimeout(pagesUrl)
    ]);

    let permissionDiagnostics: InstagramGraphPermissionDiagnostics;
    if (permResult.status === 'fulfilled') {
      const { res, payload } = permResult.value;
      if (res.ok && !payload?.error && Array.isArray(payload?.data)) {
        const granted = payload.data
          .filter((item: any) => item?.status === 'granted' && typeof item?.permission === 'string')
          .map((item: any) => item.permission);
        const declined = payload.data
          .filter(
            (item: any) =>
              item?.status &&
              item.status !== 'granted' &&
              typeof item?.permission === 'string'
          )
          .map((item: any) => `${item.permission} (${item.status})`);
        const missingRequired = this.FACEBOOK_LOGIN_BUSINESS_DISCOVERY_SCOPES.filter(
          (scope) => !granted.includes(scope)
        );
        permissionDiagnostics = {
          authModel,
          checked: true,
          endpoint: permEndpointSanitized,
          grantedPermissions: granted,
          declinedPermissions: declined,
          requiredPermissions: [...this.FACEBOOK_LOGIN_BUSINESS_DISCOVERY_SCOPES],
          missingRequiredPermissions: missingRequired,
          allRequiredGranted: missingRequired.length === 0,
          checkError: null
        };
      } else {
        const rawErr =
          payload?.error?.message || `Meta /me/permissions returned HTTP ${res.status}`;
        const trace = payload?.error?.fbtrace_id ? ` [fbtrace_id: ${payload.error.fbtrace_id}]` : '';
        permissionDiagnostics = {
          authModel,
          checked: true,
          endpoint: permEndpointSanitized,
          grantedPermissions: [],
          declinedPermissions: [],
          requiredPermissions: [...this.FACEBOOK_LOGIN_BUSINESS_DISCOVERY_SCOPES],
          missingRequiredPermissions: [...this.FACEBOOK_LOGIN_BUSINESS_DISCOVERY_SCOPES],
          allRequiredGranted: null,
          checkError: this.redactGraphSecret(`${rawErr}${trace}`, accessToken)
        };
      }
    } else {
      permissionDiagnostics = {
        authModel,
        checked: true,
        endpoint: permEndpointSanitized,
        grantedPermissions: [],
        declinedPermissions: [],
        requiredPermissions: [...this.FACEBOOK_LOGIN_BUSINESS_DISCOVERY_SCOPES],
        missingRequiredPermissions: [...this.FACEBOOK_LOGIN_BUSINESS_DISCOVERY_SCOPES],
        allRequiredGranted: null,
        checkError: this.redactGraphSecret(
          permResult.reason?.message || 'Failed to query /me/permissions',
          accessToken
        )
      };
    }

    let pageAssociation: InstagramGraphPageAssociation;
    if (pagesResult.status === 'fulfilled') {
      const { res, payload } = pagesResult.value;
      if (res.ok && !payload?.error && Array.isArray(payload?.data)) {
        const pages = payload.data.map((page: any) => {
          const linkedIg = page?.instagram_business_account || page?.connected_instagram_account || null;
          const linkedIgId = typeof linkedIg?.id === 'string' ? linkedIg.id : null;
          return {
            pageIdMasked: this.maskAccountId(String(page?.id || '')) || 'unknown',
            pageName: typeof page?.name === 'string' ? page.name : 'Unnamed Page',
            igBusinessAccountIdMasked: linkedIgId ? this.maskAccountId(linkedIgId) : null,
            igUsername: typeof linkedIg?.username === 'string' ? linkedIg.username : null,
            matchesTarget: linkedIgId === igBusinessAccountId
          };
        });
        const matchedTargetAccount = pages.some((p: any) => p.matchesTarget);
        pageAssociation = {
          checked: true,
          endpoint: pagesEndpointSanitized,
          status: matchedTargetAccount ? 'Linked' : 'Not Linked',
          matchedTargetAccount,
          pages,
          checkError: null
        };
      } else {
        const rawErr =
          payload?.error?.message || `Meta /me/accounts returned HTTP ${res.status}`;
        const trace = payload?.error?.fbtrace_id ? ` [fbtrace_id: ${payload.error.fbtrace_id}]` : '';
        pageAssociation = {
          checked: true,
          endpoint: pagesEndpointSanitized,
          status: 'Unavailable',
          matchedTargetAccount: false,
          pages: [],
          checkError: this.redactGraphSecret(`${rawErr}${trace}`, accessToken)
        };
      }
    } else {
      pageAssociation = {
        checked: true,
        endpoint: pagesEndpointSanitized,
        status: 'Unavailable',
        matchedTargetAccount: false,
        pages: [],
        checkError: this.redactGraphSecret(
          pagesResult.reason?.message || 'Failed to query /me/accounts',
          accessToken
        )
      };
    }

    return { permissionDiagnostics, pageAssociation };
  }

  private static buildPermissionDiagnosisSummary(params: {
    errorCode: number | null;
    errorCategory?: InstagramFollowerErrorCategory;
    permissionDiagnostics?: InstagramGraphPermissionDiagnostics | null;
    pageAssociation?: InstagramGraphPageAssociation | null;
    targetAccountIdMasked: string | null;
  }): string | null {
    const {
      errorCode,
      errorCategory,
      permissionDiagnostics,
      pageAssociation,
      targetAccountIdMasked
    } = params;

    if (errorCategory !== 'PERMISSION_ERROR' && errorCode !== 10) return null;

    const parts: string[] = [];
    if (permissionDiagnostics?.checked) {
      if (permissionDiagnostics.missingRequiredPermissions.length > 0 && permissionDiagnostics.allRequiredGranted === false) {
        parts.push(
          `Missing required Facebook Login permission(s) on token: ${permissionDiagnostics.missingRequiredPermissions.join(
            ', '
          )}. Granted: ${
            permissionDiagnostics.grantedPermissions.length > 0
              ? permissionDiagnostics.grantedPermissions.join(', ')
              : 'none'
          }.`
        );
      } else if (permissionDiagnostics.allRequiredGranted === true) {
        parts.push(
          `All required Facebook Login scopes (${permissionDiagnostics.requiredPermissions.join(
            ', '
          )}) are granted on the token, yet Meta returned (#10) on business_discovery — this indicates Meta App Access Tier restriction (Standard Access / Development Mode only allows business_discovery against accounts/apps with an Admin, Developer, or Tester role; external public Business Discovery requires Meta App Review Advanced Access for instagram_basic and pages_read_engagement) or missing instagram_manage_insights / Business Portfolio Page assignment.`
        );
      } else if (permissionDiagnostics.checkError) {
        parts.push(`Could not inspect /me/permissions (${permissionDiagnostics.checkError}).`);
      }
    }

    if (pageAssociation?.checked && pageAssociation.status === 'Not Linked') {
      parts.push(
        `No Facebook Page in /me/accounts matched Instagram Business Account ${
          targetAccountIdMasked || ''
        }. Confirm the Instagram Professional account is linked to the Facebook Page and selected during Facebook Login.`
      );
    }

    return parts.length > 0 ? parts.join(' ') : null;
  }

  public static buildPersistedDiagnostics(
    persisted: PersistedInstagramCredentialResolution
  ): InstagramGraphDiagnostics {
    const accountId = persisted.igBusinessAccountId?.trim() || undefined;
    const hasAccountId = Boolean(accountId);
    const accountIdValidFormat = Boolean(accountId && /^\d{5,30}$/.test(accountId));
    const accountIdMasked = this.maskAccountId(accountId);
    const encryptionConfigured = hasEncryptionKeyConfigured();
    const apiVersion = this.resolveGraphApiVersion();

    if (persisted.decryptionError) {
      return {
        configured: false,
        hasAccessToken: false,
        hasAccountId,
        accountIdValidFormat,
        accountIdMasked,
        apiVersion,
        endpointHost: 'graph.facebook.com',
        authModel: this.resolveAuthModel('graph.facebook.com'),
        connectionStatus: 'Error',
        connectedAccountVerified: false,
        businessDiscoveryStatus: 'Error',
        businessDiscoveryAccessible: false,
        authenticated: false,
        lastCheckedAt: persisted.updatedAt || null,
        lastError: persisted.decryptionError,
        lastErrorCode: null,
        lastErrorSubcode: null,
        lastFbtraceId: null,
        lastTestedUsername: null,
        lastFollowerCountReturned: null,
        lastFollowerCount: null,
        lastAccountProfile: null,
        lastRequestDiagnostic: null,
        permissionDiagnostics: null,
        pageAssociation: null,
        diagnosisSummary: persisted.decryptionError,
        reauthorizationRequired: false,
        tokenExpired: false,
        tokenSource: 'supabase',
        persistedInDatabase: true,
        encryptionConfigured,
        runtimeStats: {
          apiSuccesses: this.graphApiSuccesses,
          permissionErrors: this.graphApiPermissionErrors,
          unavailableProfiles: this.graphApiUnavailableProfiles,
          authFailures: this.graphApiAuthFailures,
          rateLimits: this.graphApiRateLimits
        }
      };
    }

    const hasAccessToken = Boolean(persisted.accessToken);
    const endpointHost = persisted.accessToken
      ? this.detectGraphHost(persisted.accessToken)
      : 'graph.facebook.com';
    const authModel = this.resolveAuthModel(endpointHost);
    const status = persisted.connectionStatus || 'Not Tested';
    const isRevoked = persisted.dbConnectionStatus === 'Revoked';
    const isReauth = status === 'REAUTHORIZATION_REQUIRED';
    const isConnected = status === 'Connected' && hasAccessToken && accountIdValidFormat;

    return {
      configured: Boolean(hasAccessToken && hasAccountId && accountIdValidFormat),
      hasAccessToken,
      hasAccountId,
      accountIdValidFormat,
      accountIdMasked,
      apiVersion,
      endpointHost,
      authModel,
      connectionStatus: status,
      connectedAccountVerified: isConnected,
      businessDiscoveryStatus: status,
      businessDiscoveryAccessible: isConnected && endpointHost === 'graph.facebook.com',
      authenticated: isConnected,
      lastCheckedAt: persisted.updatedAt || null,
      lastError: isReauth
        ? isRevoked
          ? 'Persisted Instagram Graph API token was revoked by Meta (REAUTHORIZATION_REQUIRED). Reconnect Instagram to issue a fresh access token.'
          : 'Persisted Instagram Graph API session has expired (REAUTHORIZATION_REQUIRED). Reconnect Instagram to issue a fresh access token.'
        : status === 'Error'
        ? 'Persisted Instagram Graph API integration reported an error. Validate or reconnect Instagram.'
        : null,
      lastErrorCode: isReauth ? 190 : null,
      lastErrorSubcode: isReauth ? (isRevoked ? 458 : 463) : null,
      lastFbtraceId: null,
      lastTestedUsername: null,
      lastFollowerCountReturned: null,
      lastFollowerCount: null,
      lastAccountProfile: persisted.igUsername
        ? { id: accountIdMasked || undefined, username: persisted.igUsername }
        : null,
      lastRequestDiagnostic: null,
      permissionDiagnostics: null,
      pageAssociation: null,
      diagnosisSummary: isReauth
        ? isRevoked
          ? 'Persisted Meta OAuth token was revoked (190). Reconnect Instagram while other discovery providers continue working.'
          : 'Persisted Meta OAuth session expired (190/463). Reconnect Instagram while other discovery providers continue working.'
        : isConnected
        ? 'Instagram credentials are encrypted and persisted in Supabase.'
        : null,
      reauthorizationRequired: isReauth,
      tokenExpired: isReauth && !isRevoked,
      tokenRevoked: isRevoked,
      tokenExpiresAt: persisted.tokenExpiresAt || null,
      tokenSource: 'supabase',
      persistedInDatabase: true,
      encryptionConfigured,
      runtimeStats: {
        apiSuccesses: this.graphApiSuccesses,
        permissionErrors: this.graphApiPermissionErrors,
        unavailableProfiles: this.graphApiUnavailableProfiles,
        authFailures: this.graphApiAuthFailures,
        rateLimits: this.graphApiRateLimits
      }
    };
  }

  public static getGraphApiDiagnostics(override?: GraphCredentialsOverride): InstagramGraphDiagnostics {
    const { accessToken, igBusinessAccountId, blockEnvFallbackReason } =
      this.inspectGraphCredentials(override);
    const hasAccessToken = Boolean(accessToken);
    const hasAccountId = Boolean(igBusinessAccountId);
    const accountIdValidFormat = Boolean(igBusinessAccountId && /^\d{5,30}$/.test(igBusinessAccountId));
    const configured = Boolean(hasAccessToken && hasAccountId && accountIdValidFormat);
    const endpointHost = accessToken ? this.detectGraphHost(accessToken) : this.lastGraphEndpointHost;
    const authModel = this.resolveAuthModel(endpointHost);
    const tokenSource = override?.accessToken ? 'supabase' : hasAccessToken ? 'environment' : 'none';
    const encryptionConfigured = hasEncryptionKeyConfigured();

    if (blockEnvFallbackReason) {
      return {
        configured: false,
        hasAccessToken: false,
        hasAccountId,
        accountIdValidFormat,
        accountIdMasked: this.maskAccountId(igBusinessAccountId),
        apiVersion: this.resolveGraphApiVersion(),
        endpointHost,
        authModel,
        connectionStatus: 'Error',
        connectedAccountVerified: false,
        businessDiscoveryStatus: 'Error',
        businessDiscoveryAccessible: false,
        authenticated: false,
        lastCheckedAt: null,
        lastError: blockEnvFallbackReason,
        lastErrorCode: null,
        lastErrorSubcode: null,
        lastFbtraceId: null,
        lastTestedUsername: null,
        lastFollowerCountReturned: null,
        lastFollowerCount: null,
        lastAccountProfile: null,
        lastRequestDiagnostic: null,
        permissionDiagnostics: null,
        pageAssociation: null,
        diagnosisSummary: blockEnvFallbackReason,
        reauthorizationRequired: false,
        tokenExpired: false,
        tokenSource: 'supabase',
        persistedInDatabase: true,
        encryptionConfigured,
        runtimeStats: {
          apiSuccesses: this.graphApiSuccesses,
          permissionErrors: this.graphApiPermissionErrors,
          unavailableProfiles: this.graphApiUnavailableProfiles,
          authFailures: this.graphApiAuthFailures,
          rateLimits: this.graphApiRateLimits
        }
      };
    }

    const connectionStatus: InstagramGraphConnectionStatus = !hasAccessToken || !hasAccountId
      ? 'Not Configured'
      : !accountIdValidFormat
      ? 'Error'
      : this.lastGraphCheckAt === null || this.lastGraphConnectionStatus === null
      ? 'Not Tested'
      : this.lastGraphConnectionStatus;

    const businessDiscoveryStatus: InstagramGraphConnectionStatus = !hasAccessToken || !hasAccountId
      ? 'Not Configured'
      : !accountIdValidFormat
      ? 'Error'
      : this.lastGraphCheckAt === null || this.lastGraphBusinessDiscoveryStatus === null
      ? 'Not Tested'
      : this.lastGraphBusinessDiscoveryStatus;

    return {
      configured,
      hasAccessToken,
      hasAccountId,
      accountIdValidFormat,
      accountIdMasked: this.maskAccountId(igBusinessAccountId),
      apiVersion: this.resolveGraphApiVersion(),
      endpointHost,
      authModel,
      connectionStatus,
      connectedAccountVerified: configured ? Boolean(this.lastGraphConnectedAccountVerified) : false,
      businessDiscoveryStatus,
      businessDiscoveryAccessible: configured ? Boolean(this.lastGraphBusinessDiscoveryAccessible) : false,
      authenticated: configured ? this.lastGraphAuthenticated : false,
      lastCheckedAt: this.lastGraphCheckAt,
      lastError: this.lastGraphError,
      lastErrorCode: this.lastGraphErrorCode,
      lastErrorSubcode: this.lastGraphErrorSubcode,
      lastFbtraceId: this.lastGraphFbtraceId,
      lastTestedUsername: this.lastGraphTestedUsername,
      lastFollowerCountReturned: this.lastGraphFollowerCountReturned,
      lastFollowerCount: this.lastGraphFollowerCount,
      lastAccountProfile: this.lastGraphAccountProfile,
      lastRequestDiagnostic: this.lastGraphRequestDiagnostic,
      permissionDiagnostics: this.lastGraphPermissionDiagnostics,
      pageAssociation: this.lastGraphPageAssociation,
      diagnosisSummary: this.lastGraphDiagnosisSummary,
      reauthorizationRequired: connectionStatus === 'REAUTHORIZATION_REQUIRED',
      tokenExpired: connectionStatus === 'REAUTHORIZATION_REQUIRED',
      tokenSource,
      persistedInDatabase: Boolean(override?.accessToken),
      encryptionConfigured,
      runtimeStats: {
        apiSuccesses: this.graphApiSuccesses,
        permissionErrors: this.graphApiPermissionErrors,
        unavailableProfiles: this.graphApiUnavailableProfiles,
        authFailures: this.graphApiAuthFailures,
        rateLimits: this.graphApiRateLimits
      }
    };
  }

  public static isGraphApiConfigured(override?: GraphCredentialsOverride): boolean {
    if (override?.blockEnvFallbackReason) return false;
    const { accessToken, igBusinessAccountId } = this.resolveGraphCredentials(override);
    return Boolean(accessToken && igBusinessAccountId && /^\d{5,30}$/.test(igBusinessAccountId));
  }

  public static classifyGraphApiError(
    httpStatus: number,
    errorPayload: any,
    rawMsg: string
  ): InstagramFollowerErrorCategory {
    const code = Number(errorPayload?.error?.code);
    const subcode = Number(errorPayload?.error?.error_subcode);
    const msg = String(rawMsg || '').toLowerCase();

    if (
      httpStatus === 401 ||
      code === 190 ||
      /validating access token|session is invalid|user logged out|access token has expired|invalid oauth|cannot parse access token/i.test(
        msg
      )
    ) {
      return 'AUTH_ERROR';
    }
    if (
      httpStatus === 429 ||
      code === 4 ||
      code === 17 ||
      code === 32 ||
      code === 613 ||
      /rate limit|too many calls|limit reached|request limit/i.test(msg)
    ) {
      return 'RATE_LIMIT';
    }
    if (
      code === 803 ||
      subcode === 2207013 ||
      /cannot find user|invalid user id|does not exist|personal account|private account|not a business or creator|user not found/i.test(
        msg
      )
    ) {
      return 'NOT_FOUND';
    }
    if (
      httpStatus === 403 ||
      code === 10 ||
      code === 200 ||
      code === 294 ||
      /permission|not authorized|capability|business_discovery|pages_read_engagement|instagram_basic|advanced access|requires.*business/i.test(
        msg
      )
    ) {
      return 'PERMISSION_ERROR';
    }
    if (/timed out|timeout|abort/i.test(msg)) {
      return 'TIMEOUT';
    }
    return 'UNAVAILABLE';
  }

  /**
   * Executes a live, secret-safe Meta Instagram Graph API authentication & `business_discovery`
   * diagnostic check against a real eligible public Business/Creator Instagram profile.
   * Never exposes INSTAGRAM_ACCESS_TOKEN and never reports Connected until a real request succeeds.
   */
  public static async validateGraphApiToken(options: {
    testUsername?: string;
    timeoutMs?: number;
    accessToken?: string;
    igBusinessAccountId?: string;
  } = {}): Promise<InstagramGraphValidationResult> {
    const startTime = Date.now();
    const checkedAt = new Date().toISOString();
    const isEnvCheck = !options.accessToken;
    const {
      accessToken,
      igBusinessAccountId,
      tokenPlaceholderDetected,
      accountIdPlaceholderDetected
    } = this.inspectGraphCredentials(options);
    const hasAccessToken = Boolean(accessToken);
    const hasAccountId = Boolean(igBusinessAccountId);
    const accountIdValidFormat = Boolean(igBusinessAccountId && /^\d{5,30}$/.test(igBusinessAccountId));
    const configured = Boolean(hasAccessToken && hasAccountId && accountIdValidFormat);
    const accountIdMasked = this.maskAccountId(igBusinessAccountId);
    const apiVersion = this.resolveGraphApiVersion();
    const endpointHost = this.detectGraphHost(accessToken);
    const authModel = this.resolveAuthModel(endpointHost);

    const rawCandidate = options.testUsername?.trim().replace(/^@/, '') || 'instagram';
    if (!/^[a-zA-Z0-9._]{2,30}$/.test(rawCandidate) || RESERVED_INSTAGRAM_PATHS.has(rawCandidate.toLowerCase())) {
      return {
        configured,
        hasAccessToken,
        hasAccountId,
        accountIdValidFormat,
        accountIdMasked,
        apiVersion,
        endpointHost,
        authModel,
        connectionStatus: 'Error',
        connectedAccountVerified: false,
        businessDiscoveryStatus: 'Error',
        authenticated: false,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: rawCandidate,
        followerCountReturned: false,
        followerCount: null,
        errorCategory: 'UNAVAILABLE',
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage: `Invalid test Instagram username format (@${rawCandidate}).`,
        checkedAt,
        durationMs: Date.now() - startTime
      };
    }

    if (!hasAccessToken || !hasAccountId || !accessToken || !igBusinessAccountId) {
      const missingParts: string[] = [];
      if (!hasAccessToken) {
        missingParts.push(
          tokenPlaceholderDetected ? 'INSTAGRAM_ACCESS_TOKEN (placeholder detected)' : 'INSTAGRAM_ACCESS_TOKEN'
        );
      }
      if (!hasAccountId) {
        missingParts.push(
          accountIdPlaceholderDetected
            ? 'INSTAGRAM_BUSINESS_ACCOUNT_ID (placeholder detected)'
            : 'INSTAGRAM_BUSINESS_ACCOUNT_ID'
        );
      }
      const errorMessage = `${missingParts.join(' and ')} ${
        missingParts.length > 1 ? 'are' : 'is'
      } not configured with valid Meta credentials on the server.`;

      if (isEnvCheck) {
        this.lastGraphCheckAt = checkedAt;
        this.lastGraphConnectionStatus = 'Not Configured';
        this.lastGraphConnectedAccountVerified = false;
        this.lastGraphBusinessDiscoveryStatus = 'Not Configured';
        this.lastGraphBusinessDiscoveryAccessible = false;
        this.lastGraphAuthenticated = false;
        this.lastGraphError = errorMessage;
        this.lastGraphErrorCode = null;
        this.lastGraphErrorSubcode = null;
        this.lastGraphFbtraceId = null;
        this.lastGraphTestedUsername = rawCandidate;
        this.lastGraphFollowerCountReturned = false;
        this.lastGraphFollowerCount = null;
        this.lastGraphEndpointHost = endpointHost;
        this.lastGraphAccountProfile = null;
        this.lastGraphRequestDiagnostic = null;
        this.lastGraphPermissionDiagnostics = null;
        this.lastGraphPageAssociation = null;
        this.lastGraphDiagnosisSummary = null;
      }

      return {
        configured: false,
        hasAccessToken,
        hasAccountId,
        accountIdValidFormat,
        accountIdMasked,
        apiVersion,
        endpointHost,
        authModel,
        connectionStatus: 'Not Configured',
        connectedAccountVerified: false,
        businessDiscoveryStatus: 'Not Configured',
        authenticated: false,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: rawCandidate,
        followerCountReturned: false,
        followerCount: null,
        errorCategory: 'NOT_CONFIGURED',
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage,
        checkedAt,
        durationMs: Date.now() - startTime
      };
    }

    if (!accountIdValidFormat) {
      const errorMessage =
        'INSTAGRAM_BUSINESS_ACCOUNT_ID must be a numeric Instagram Business/Creator Graph API user ID.';
      if (isEnvCheck) {
        this.lastGraphCheckAt = checkedAt;
        this.lastGraphConnectionStatus = 'Error';
        this.lastGraphConnectedAccountVerified = false;
        this.lastGraphBusinessDiscoveryStatus = 'Error';
        this.lastGraphBusinessDiscoveryAccessible = false;
        this.lastGraphAuthenticated = false;
        this.lastGraphError = errorMessage;
        this.lastGraphErrorCode = null;
        this.lastGraphErrorSubcode = null;
        this.lastGraphFbtraceId = null;
        this.lastGraphTestedUsername = rawCandidate;
        this.lastGraphFollowerCountReturned = false;
        this.lastGraphFollowerCount = null;
        this.lastGraphEndpointHost = endpointHost;
        this.lastGraphAccountProfile = null;
        this.lastGraphRequestDiagnostic = null;
        this.lastGraphPermissionDiagnostics = null;
        this.lastGraphPageAssociation = null;
        this.lastGraphDiagnosisSummary = null;
      }
      return {
        configured: false,
        hasAccessToken,
        hasAccountId,
        accountIdValidFormat: false,
        accountIdMasked,
        apiVersion,
        endpointHost,
        authModel,
        connectionStatus: 'Error',
        connectedAccountVerified: false,
        businessDiscoveryStatus: 'Error',
        authenticated: false,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: rawCandidate,
        followerCountReturned: false,
        followerCount: null,
        errorCategory: 'NOT_CONFIGURED',
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage,
        checkedAt,
        durationMs: Date.now() - startTime
      };
    }

    // Step 1: Verify connected-account profile endpoint (separate from external Business Discovery)
    const timeoutMs = options.timeoutMs ?? 5000;
    const authController = new AbortController();
    const authTimer = setTimeout(() => authController.abort(), timeoutMs);
    const authFields =
      endpointHost === 'graph.instagram.com'
        ? 'user_id,id,username,name,followers_count'
        : 'id,username,name,followers_count';
    const sanitizedAuthEndpoint = this.buildSanitizedGraphEndpoint(
      endpointHost,
      apiVersion,
      igBusinessAccountId,
      authFields
    );
    const authEndpoint = `${sanitizedAuthEndpoint}&access_token=${encodeURIComponent(accessToken)}`;

    let accountProfile: InstagramGraphValidationResult['accountProfile'];

    try {
      const authRes = await fetch(authEndpoint, {
        headers: { Accept: 'application/json' },
        signal: authController.signal
      });
      clearTimeout(authTimer);
      const authPayload: any = await authRes.json().catch(() => null);

      if (!authRes.ok || authPayload?.error) {
        const rawErr =
          authPayload?.error?.message || `Instagram Graph API returned HTTP ${authRes.status}`;
        const safeErr = this.redactGraphSecret(`Instagram Graph API: ${rawErr}`, accessToken);
        const category = this.classifyGraphApiError(authRes.status, authPayload, rawErr);
        const errorCode =
          typeof authPayload?.error?.code === 'number' ? authPayload.error.code : null;
        const errorSubcode =
          typeof authPayload?.error?.error_subcode === 'number'
            ? authPayload.error.error_subcode
            : null;
        const connStatus = this.mapCategoryToConnectionStatus(category, {
          errorCode,
          errorSubcode,
          errorMessage: rawErr
        });
        const reauthorizationRequired = connStatus === 'REAUTHORIZATION_REQUIRED';
        const tokenRevoked =
          reauthorizationRequired &&
          this.isRevokedTokenGraphError(errorCode, errorSubcode, rawErr);
        const tokenExpired = reauthorizationRequired && !tokenRevoked;
        const reauthSummary = reauthorizationRequired
          ? tokenRevoked
            ? `Meta OAuth token was revoked or invalidated (code ${errorCode ?? 190}${errorSubcode ? ` / subcode ${errorSubcode}` : ''}). Reconnect Instagram to authorize a new token; your existing Business Account ID is preserved and all other discovery providers continue working.`
            : 'Meta OAuth session expired (code 190 / subcode 463). Reconnect Instagram to issue a fresh access token; your existing Business Account ID is preserved and all other discovery providers continue working.'
          : null;
        const errorType =
          typeof authPayload?.error?.type === 'string' ? authPayload.error.type : null;
        const fbtraceId =
          typeof authPayload?.error?.fbtrace_id === 'string'
            ? authPayload.error.fbtrace_id
            : null;
        const requestDiagnostic: InstagramGraphRequestDiagnostic = {
          endpoint: sanitizedAuthEndpoint,
          requestedFields: authFields,
          httpStatus: authRes.status,
          errorType,
          errorCode,
          errorSubcode,
          fbtraceId,
          errorMessage: safeErr,
          occurredAt: checkedAt
        };

        const extraDiag =
          endpointHost === 'graph.facebook.com' && category !== 'AUTH_ERROR'
            ? await this.inspectFacebookLoginPermissionsAndPages({
                accessToken,
                igBusinessAccountId,
                apiVersion,
                timeoutMs
              })
            : { permissionDiagnostics: null, pageAssociation: null };

        if (isEnvCheck) {
          this.lastGraphCheckAt = checkedAt;
          this.lastGraphConnectionStatus = connStatus;
          this.lastGraphConnectedAccountVerified = false;
          this.lastGraphBusinessDiscoveryStatus = connStatus;
          this.lastGraphBusinessDiscoveryAccessible = false;
          this.lastGraphAuthenticated = category === 'AUTH_ERROR' ? false : null;
          this.lastGraphError = safeErr;
          this.lastGraphErrorCode = errorCode;
          this.lastGraphErrorSubcode = errorSubcode;
          this.lastGraphFbtraceId = fbtraceId;
          this.lastGraphTestedUsername = rawCandidate;
          this.lastGraphFollowerCountReturned = false;
          this.lastGraphFollowerCount = null;
          this.lastGraphEndpointHost = endpointHost;
          this.lastGraphAccountProfile = null;
          this.lastGraphRequestDiagnostic = requestDiagnostic;
          this.lastGraphPermissionDiagnostics = extraDiag.permissionDiagnostics;
          this.lastGraphPageAssociation = extraDiag.pageAssociation;
          this.lastGraphDiagnosisSummary = reauthSummary;
          if (reauthorizationRequired) {
            this.expiredTokenSha256 = this.hashTokenFingerprint(accessToken);
          }
          if (category === 'AUTH_ERROR') this.graphApiAuthFailures++;
          else if (category === 'PERMISSION_ERROR') this.graphApiPermissionErrors++;
          else if (category === 'RATE_LIMIT') this.graphApiRateLimits++;
        }

        return {
          configured: true,
          hasAccessToken,
          hasAccountId,
          accountIdValidFormat: true,
          accountIdMasked,
          apiVersion,
          endpointHost,
          authModel,
          connectionStatus: connStatus,
          connectedAccountVerified: false,
          businessDiscoveryStatus: connStatus,
          authenticated: false,
          reauthorizationRequired,
          tokenExpired,
          tokenRevoked,
          businessDiscoveryTested: false,
          businessDiscoveryAccessible: false,
          testedUsername: rawCandidate,
          followerCountReturned: false,
          followerCount: null,
          errorCategory: category,
          errorCode,
          errorSubcode,
          fbtraceId,
          errorMessage: safeErr,
          requestDiagnostic,
          permissionDiagnostics: extraDiag.permissionDiagnostics,
          pageAssociation: extraDiag.pageAssociation,
          diagnosisSummary: reauthSummary,
          checkedAt,
          durationMs: Date.now() - startTime
        };
      }

      const resolvedProfileId = authPayload?.id || authPayload?.user_id;
      if (!resolvedProfileId) {
        const safeErr = 'Instagram Graph API authentication check did not return a valid account ID.';
        const requestDiagnostic: InstagramGraphRequestDiagnostic = {
          endpoint: sanitizedAuthEndpoint,
          requestedFields: authFields,
          httpStatus: authRes.status,
          errorType: null,
          errorCode: null,
          errorSubcode: null,
          fbtraceId: null,
          errorMessage: safeErr,
          occurredAt: checkedAt
        };
        if (isEnvCheck) {
          this.lastGraphCheckAt = checkedAt;
          this.lastGraphConnectionStatus = 'Error';
          this.lastGraphConnectedAccountVerified = false;
          this.lastGraphBusinessDiscoveryStatus = 'Error';
          this.lastGraphBusinessDiscoveryAccessible = false;
          this.lastGraphAuthenticated = false;
          this.lastGraphError = safeErr;
          this.lastGraphErrorCode = null;
          this.lastGraphErrorSubcode = null;
          this.lastGraphFbtraceId = null;
          this.lastGraphTestedUsername = rawCandidate;
          this.lastGraphFollowerCountReturned = false;
          this.lastGraphFollowerCount = null;
          this.lastGraphEndpointHost = endpointHost;
          this.lastGraphAccountProfile = null;
          this.lastGraphRequestDiagnostic = requestDiagnostic;
        }
        return {
          configured: true,
          hasAccessToken,
          hasAccountId,
          accountIdValidFormat: true,
          accountIdMasked,
          apiVersion,
          endpointHost,
          authModel,
          connectionStatus: 'Error',
          connectedAccountVerified: false,
          businessDiscoveryStatus: 'Error',
          authenticated: false,
          businessDiscoveryTested: false,
          businessDiscoveryAccessible: false,
          testedUsername: rawCandidate,
          followerCountReturned: false,
          followerCount: null,
          errorCategory: 'UNAVAILABLE',
          errorCode: null,
          errorSubcode: null,
          fbtraceId: null,
          errorMessage: safeErr,
          requestDiagnostic,
          checkedAt,
          durationMs: Date.now() - startTime
        };
      }

      const connectedFollowersCount =
        typeof authPayload.followers_count === 'number' && Number.isFinite(authPayload.followers_count)
          ? Math.round(authPayload.followers_count)
          : undefined;
      const connectedUsername =
        typeof authPayload.username === 'string' ? authPayload.username : undefined;

      accountProfile = {
        id: this.maskAccountId(String(resolvedProfileId)) || undefined,
        username: connectedUsername,
        name: typeof authPayload.name === 'string' ? authPayload.name : undefined,
        followersCount: connectedFollowersCount
      };

      if (connectedUsername && connectedFollowersCount !== undefined) {
        this.verifiedConnectedAccountCache.set(connectedUsername.toLowerCase(), {
          accountId: igBusinessAccountId,
          username: connectedUsername,
          followersCount: connectedFollowersCount,
          retrievedAt: checkedAt
        });
      }
      if (isEnvCheck) {
        this.lastGraphEndpointHost = endpointHost;
        this.lastGraphAccountProfile = accountProfile;
        this.lastGraphConnectedAccountVerified = true;
      }
    } catch (err: any) {
      clearTimeout(authTimer);
      const rawMsg =
        err?.name === 'AbortError'
          ? 'Instagram Graph API authentication check timed out'
          : err?.message || 'Instagram Graph API network failure';
      const safeErr = this.redactGraphSecret(rawMsg, accessToken);
      const category: InstagramFollowerErrorCategory =
        err?.name === 'AbortError' ? 'TIMEOUT' : 'UNAVAILABLE';
      const requestDiagnostic: InstagramGraphRequestDiagnostic = {
        endpoint: sanitizedAuthEndpoint,
        requestedFields: authFields,
        httpStatus: null,
        errorType: err?.name || 'NetworkError',
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage: safeErr,
        occurredAt: checkedAt
      };

      if (isEnvCheck) {
        this.lastGraphCheckAt = checkedAt;
        this.lastGraphConnectionStatus = 'Error';
        this.lastGraphConnectedAccountVerified = false;
        this.lastGraphBusinessDiscoveryStatus = 'Error';
        this.lastGraphBusinessDiscoveryAccessible = false;
        this.lastGraphAuthenticated = false;
        this.lastGraphError = safeErr;
        this.lastGraphErrorCode = null;
        this.lastGraphErrorSubcode = null;
        this.lastGraphFbtraceId = null;
        this.lastGraphTestedUsername = rawCandidate;
        this.lastGraphFollowerCountReturned = false;
        this.lastGraphFollowerCount = null;
        this.lastGraphEndpointHost = endpointHost;
        this.lastGraphAccountProfile = null;
        this.lastGraphRequestDiagnostic = requestDiagnostic;
      }

      return {
        configured: true,
        hasAccessToken,
        hasAccountId,
        accountIdValidFormat: true,
        accountIdMasked,
        apiVersion,
        endpointHost,
        authModel,
        connectionStatus: 'Error',
        connectedAccountVerified: false,
        businessDiscoveryStatus: 'Error',
        authenticated: false,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: rawCandidate,
        followerCountReturned: false,
        followerCount: null,
        errorCategory: category,
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage: safeErr,
        requestDiagnostic,
        checkedAt,
        durationMs: Date.now() - startTime
      };
    }

    // Instagram Login API (graph.instagram.com) supports connected account data only, not external business_discovery
    if (endpointHost === 'graph.instagram.com') {
      const igPermDiag: InstagramGraphPermissionDiagnostics = {
        authModel,
        checked: false,
        endpoint: `https://graph.instagram.com/${apiVersion}/me`,
        grantedPermissions: [],
        declinedPermissions: [],
        requiredPermissions: [],
        missingRequiredPermissions: [],
        allRequiredGranted: null,
        checkError:
          'Instagram Login (graph.instagram.com) does not support Facebook Login /me/permissions or external business_discovery.'
      };
      const igPageAssoc: InstagramGraphPageAssociation = {
        checked: false,
        endpoint: `https://graph.facebook.com/${apiVersion}/me/accounts`,
        status: 'Not Applicable',
        matchedTargetAccount: false,
        pages: [],
        checkError: null
      };

      const matchesConnected =
        Boolean(accountProfile?.username) &&
        accountProfile!.username!.toLowerCase() === rawCandidate.toLowerCase() &&
        accountProfile?.followersCount !== undefined;

      if (matchesConnected) {
        const verifiedCount = accountProfile!.followersCount!;
        if (isEnvCheck) {
          this.lastGraphCheckAt = checkedAt;
          this.lastGraphConnectionStatus = 'Connected';
          this.lastGraphConnectedAccountVerified = true;
          this.lastGraphBusinessDiscoveryStatus = 'Permission Error';
          this.lastGraphBusinessDiscoveryAccessible = false;
          this.lastGraphAuthenticated = true;
          this.lastGraphError = null;
          this.lastGraphErrorCode = null;
          this.lastGraphErrorSubcode = null;
          this.lastGraphFbtraceId = null;
          this.lastGraphTestedUsername = rawCandidate;
          this.lastGraphFollowerCountReturned = true;
          this.lastGraphFollowerCount = verifiedCount;
          this.lastGraphRequestDiagnostic = null;
          this.lastGraphPermissionDiagnostics = igPermDiag;
          this.lastGraphPageAssociation = igPageAssoc;
          this.lastGraphDiagnosisSummary = null;
          this.graphApiSuccesses++;
        }
        return {
          configured: true,
          hasAccessToken,
          hasAccountId,
          accountIdValidFormat: true,
          accountIdMasked,
          apiVersion,
          endpointHost,
          authModel,
          connectionStatus: 'Connected',
          connectedAccountVerified: true,
          businessDiscoveryStatus: 'Permission Error',
          authenticated: true,
          accountProfile,
          businessDiscoveryTested: false,
          businessDiscoveryAccessible: false,
          testedUsername: rawCandidate,
          followerCountReturned: true,
          followerCount: verifiedCount,
          errorCode: null,
          errorSubcode: null,
          fbtraceId: null,
          errorMessage: null,
          permissionDiagnostics: igPermDiag,
          pageAssociation: igPageAssoc,
          checkedAt,
          durationMs: Date.now() - startTime
        };
      }

      const igLoginLimitationMsg =
        `Connected account @${accountProfile?.username || accountIdMasked} authenticated via graph.instagram.com (${
          accountProfile?.followersCount !== undefined
            ? `${accountProfile.followersCount} followers`
            : 'followers unavailable'
        }), but external prospect business_discovery for @${rawCandidate} requires a Meta Facebook Login token (instagram_basic + pages_show_list + pages_read_engagement) on graph.facebook.com.`;
      if (isEnvCheck) {
        this.lastGraphCheckAt = checkedAt;
        this.lastGraphConnectionStatus = 'Permission Error';
        this.lastGraphConnectedAccountVerified = true;
        this.lastGraphBusinessDiscoveryStatus = 'Permission Error';
        this.lastGraphBusinessDiscoveryAccessible = false;
        this.lastGraphAuthenticated = true;
        this.lastGraphError = igLoginLimitationMsg;
        this.lastGraphErrorCode = null;
        this.lastGraphErrorSubcode = null;
        this.lastGraphFbtraceId = null;
        this.lastGraphTestedUsername = rawCandidate;
        this.lastGraphFollowerCountReturned = false;
        this.lastGraphFollowerCount = null;
        this.lastGraphRequestDiagnostic = null;
        this.lastGraphPermissionDiagnostics = igPermDiag;
        this.lastGraphPageAssociation = igPageAssoc;
        this.lastGraphDiagnosisSummary = igLoginLimitationMsg;
        this.graphApiPermissionErrors++;
      }
      return {
        configured: true,
        hasAccessToken,
        hasAccountId,
        accountIdValidFormat: true,
        accountIdMasked,
        apiVersion,
        endpointHost,
        authModel,
        connectionStatus: 'Permission Error',
        connectedAccountVerified: true,
        businessDiscoveryStatus: 'Permission Error',
        authenticated: true,
        accountProfile,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: rawCandidate,
        followerCountReturned: false,
        followerCount: null,
        errorCategory: 'PERMISSION_ERROR',
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage: igLoginLimitationMsg,
        permissionDiagnostics: igPermDiag,
        pageAssociation: igPageAssoc,
        diagnosisSummary: igLoginLimitationMsg,
        checkedAt,
        durationMs: Date.now() - startTime
      };
    }

    // Step 1b & Step 2 (Facebook Login / graph.facebook.com):
    // Check granted permissions (/me/permissions), Facebook Page linkage (/me/accounts),
    // AND execute live external business_discovery separately from connected-account verification.
    const [permAndPages, discoveryRes] = await Promise.all([
      this.inspectFacebookLoginPermissionsAndPages({
        accessToken,
        igBusinessAccountId,
        apiVersion,
        timeoutMs
      }),
      this.fetchFollowerCountViaGraphApi(rawCandidate, {
        timeoutMs,
        accessToken,
        igBusinessAccountId,
        isValidationCall: true,
        trackEnvStats: isEnvCheck
      })
    ]);

    const { permissionDiagnostics, pageAssociation } = permAndPages;

    if (
      discoveryRes.found &&
      discoveryRes.followerCount !== undefined &&
      discoveryRes.source === 'Instagram Graph API (business_discovery)'
    ) {
      if (isEnvCheck) {
        this.expiredTokenSha256 = null;
        this.lastGraphCheckAt = checkedAt;
        this.lastGraphConnectionStatus = 'Connected';
        this.lastGraphConnectedAccountVerified = true;
        this.lastGraphBusinessDiscoveryStatus = 'Connected';
        this.lastGraphBusinessDiscoveryAccessible = true;
        this.lastGraphAuthenticated = true;
        this.lastGraphError = null;
        this.lastGraphErrorCode = null;
        this.lastGraphErrorSubcode = null;
        this.lastGraphFbtraceId = null;
        this.lastGraphTestedUsername = rawCandidate;
        this.lastGraphFollowerCountReturned = true;
        this.lastGraphFollowerCount = discoveryRes.followerCount;
        this.lastGraphRequestDiagnostic = null;
        this.lastGraphPermissionDiagnostics = permissionDiagnostics;
        this.lastGraphPageAssociation = pageAssociation;
        this.lastGraphDiagnosisSummary = null;
      }

      return {
        configured: true,
        hasAccessToken,
        hasAccountId,
        accountIdValidFormat: true,
        accountIdMasked,
        apiVersion,
        endpointHost,
        authModel,
        connectionStatus: 'Connected',
        connectedAccountVerified: true,
        businessDiscoveryStatus: 'Connected',
        authenticated: true,
        reauthorizationRequired: false,
        tokenExpired: false,
        accountProfile,
        businessDiscoveryTested: true,
        businessDiscoveryAccessible: true,
        testedUsername: rawCandidate,
        followerCountReturned: true,
        followerCount: discoveryRes.followerCount,
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage: null,
        requestDiagnostic: null,
        permissionDiagnostics,
        pageAssociation,
        diagnosisSummary: null,
        checkedAt,
        durationMs: Date.now() - startTime
      };
    }

    const connStatus = this.mapCategoryToConnectionStatus(discoveryRes.errorCategory, {
      errorCode: discoveryRes.errorCode,
      errorSubcode: discoveryRes.errorSubcode,
      errorMessage: discoveryRes.errorReason
    });
    const reauthorizationRequired = connStatus === 'REAUTHORIZATION_REQUIRED';
    const tokenRevoked =
      reauthorizationRequired &&
      this.isRevokedTokenGraphError(
        discoveryRes.errorCode,
        discoveryRes.errorSubcode,
        discoveryRes.errorReason
      );
    const tokenExpired = reauthorizationRequired && !tokenRevoked;
    const safeErr =
      discoveryRes.errorReason ||
      `business_discovery did not return followers_count for @${rawCandidate}`;
    const diagnosisSummary = reauthorizationRequired
      ? tokenRevoked
        ? `Meta OAuth token was revoked or invalidated (code ${discoveryRes.errorCode ?? 190}${discoveryRes.errorSubcode ? ` / subcode ${discoveryRes.errorSubcode}` : ''}). Reconnect Instagram to authorize a new token; your existing Business Account ID is preserved and all other discovery providers continue working.`
        : 'Meta OAuth session expired (code 190 / subcode 463). Reconnect Instagram to issue a fresh access token; your existing Business Account ID is preserved and all other discovery providers continue working.'
      : this.buildPermissionDiagnosisSummary({
          errorCode: discoveryRes.errorCode ?? null,
          errorCategory: discoveryRes.errorCategory,
          permissionDiagnostics,
          pageAssociation,
          targetAccountIdMasked: accountIdMasked
        });

    if (isEnvCheck) {
      this.lastGraphCheckAt = checkedAt;
      this.lastGraphConnectionStatus = connStatus;
      this.lastGraphConnectedAccountVerified = true;
      this.lastGraphBusinessDiscoveryStatus = connStatus;
      this.lastGraphBusinessDiscoveryAccessible = false;
      this.lastGraphAuthenticated = discoveryRes.errorCategory === 'AUTH_ERROR' ? false : true;
      this.lastGraphError = safeErr;
      this.lastGraphErrorCode = discoveryRes.errorCode ?? null;
      this.lastGraphErrorSubcode = discoveryRes.errorSubcode ?? null;
      this.lastGraphFbtraceId = discoveryRes.fbtraceId ?? null;
      this.lastGraphTestedUsername = rawCandidate;
      this.lastGraphFollowerCountReturned = false;
      this.lastGraphFollowerCount = null;
      this.lastGraphRequestDiagnostic = discoveryRes.requestDiagnostic ?? null;
      this.lastGraphPermissionDiagnostics = permissionDiagnostics;
      this.lastGraphPageAssociation = pageAssociation;
      this.lastGraphDiagnosisSummary = diagnosisSummary;
      if (reauthorizationRequired) {
        this.expiredTokenSha256 = this.hashTokenFingerprint(accessToken);
      }
    }

    return {
      configured: true,
      hasAccessToken,
      hasAccountId,
      accountIdValidFormat: true,
      accountIdMasked,
      apiVersion,
      endpointHost,
      authModel,
      connectionStatus: connStatus,
      connectedAccountVerified: true,
      businessDiscoveryStatus: connStatus,
      authenticated: discoveryRes.errorCategory !== 'AUTH_ERROR',
      reauthorizationRequired,
      tokenExpired,
      tokenRevoked,
      accountProfile,
      businessDiscoveryTested: true,
      businessDiscoveryAccessible: false,
      testedUsername: rawCandidate,
      followerCountReturned: false,
      followerCount: null,
      errorCategory: discoveryRes.errorCategory,
      errorCode: discoveryRes.errorCode ?? null,
      errorSubcode: discoveryRes.errorSubcode ?? null,
      fbtraceId: discoveryRes.fbtraceId ?? null,
      errorMessage: safeErr,
      requestDiagnostic: discoveryRes.requestDiagnostic ?? null,
      permissionDiagnostics,
      pageAssociation,
      diagnosisSummary,
      checkedAt,
      durationMs: Date.now() - startTime
    };
  }

  /**
   * Reconnects the Instagram Graph API with a new access token, persists encrypted credentials
   * in Supabase (`public.instagram_integrations`), reads back & decrypts from Supabase, and validates
   * the decrypted token against the Meta Graph API before reporting success.
   */
  public static async reconnectGraphToken(options: {
    accessToken?: string;
    igBusinessAccountId?: string;
    testUsername?: string;
    timeoutMs?: number;
    workspaceId?: string;
    organizationId?: string | null;
    clientId?: string;
    userId?: string;
    requirePersistence?: boolean;
  }): Promise<InstagramGraphValidationResult> {
    const candidateToken = options.accessToken?.trim();
    const encryptionConfigured = hasEncryptionKeyConfigured();

    let existingPersistedAccountId: string | undefined;
    if (options.workspaceId || options.userId) {
      try {
        const existingPersisted =
          await InstagramCredentialService.resolvePersistedInstagramCredential({
            workspaceId: options.workspaceId,
            organizationId: options.organizationId,
            clientId: options.clientId,
            userId: options.userId
          });
        if (existingPersisted.found && existingPersisted.igBusinessAccountId) {
          existingPersistedAccountId = existingPersisted.igBusinessAccountId;
        }
      } catch {
        // Fall back to explicit override / env ID if lookup unavailable
      }
    }

    const { igBusinessAccountId: envAccountId } = this.inspectGraphCredentials();
    const explicitAccountId = options.igBusinessAccountId?.trim();
    const preservedAccountId =
      (explicitAccountId && !this.isPlaceholderCredential(explicitAccountId)
        ? explicitAccountId
        : existingPersistedAccountId || envAccountId) || this.DEFAULT_PRODUCTION_IG_BUSINESS_ACCOUNT_ID;

    if (!candidateToken || this.isPlaceholderCredential(candidateToken)) {
      const accountIdValidFormat = /^\d{5,30}$/.test(preservedAccountId);
      const masked = this.maskAccountId(preservedAccountId);
      const apiVersion = this.resolveGraphApiVersion();
      return {
        configured: false,
        hasAccessToken: false,
        hasAccountId: Boolean(preservedAccountId),
        accountIdValidFormat,
        accountIdMasked: masked,
        apiVersion,
        endpointHost: this.lastGraphEndpointHost,
        authModel: this.resolveAuthModel(this.lastGraphEndpointHost),
        connectionStatus: this.lastGraphConnectionStatus === 'REAUTHORIZATION_REQUIRED'
          ? 'REAUTHORIZATION_REQUIRED'
          : 'Authentication Failed',
        connectedAccountVerified: false,
        businessDiscoveryStatus: this.lastGraphBusinessDiscoveryStatus === 'REAUTHORIZATION_REQUIRED'
          ? 'REAUTHORIZATION_REQUIRED'
          : 'Authentication Failed',
        authenticated: false,
        reauthorizationRequired: true,
        tokenExpired: true,
        persistedInDatabase: false,
        readbackVerified: false,
        encryptionConfigured,
        businessDiscoveryTested: false,
        businessDiscoveryAccessible: false,
        testedUsername: options.testUsername?.trim().replace(/^@/, '') || 'instagram',
        followerCountReturned: false,
        followerCount: null,
        errorCategory: 'AUTH_ERROR',
        errorCode: 190,
        errorSubcode: 463,
        fbtraceId: null,
        errorMessage: 'A valid non-placeholder Meta Instagram Graph API access token is required to reconnect.',
        checkedAt: new Date().toISOString(),
        durationMs: 0
      };
    }

    // Step 1: Validate submitted token against Meta Graph API before touching the database
    const preSaveValidation = await this.validateGraphApiToken({
      accessToken: candidateToken,
      igBusinessAccountId: preservedAccountId,
      testUsername: options.testUsername,
      timeoutMs: options.timeoutMs ?? 6000
    });

    const metaAuthenticated =
      preSaveValidation.authenticated &&
      preSaveValidation.connectionStatus !== 'REAUTHORIZATION_REQUIRED' &&
      preSaveValidation.connectionStatus !== 'Authentication Failed';

    if (!metaAuthenticated) {
      return {
        ...preSaveValidation,
        persistedInDatabase: false,
        readbackVerified: false,
        encryptionConfigured
      };
    }

    // Step 1b: Supported Meta token lifecycle exchange / expiration tracking (only on verified valid token)
    let tokenToPersist = candidateToken;
    let tokenExpiresAt: string | null = null;
    const timeoutMs = options.timeoutMs ?? 6000;
    const apiVersion = this.resolveGraphApiVersion();

    if (preSaveValidation.endpointHost === 'graph.instagram.com') {
      const refreshed = await this.refreshInstagramLoginToken({
        accessToken: candidateToken,
        timeoutMs
      });
      if (refreshed.refreshed) {
        tokenToPersist = refreshed.accessToken;
        tokenExpiresAt = refreshed.tokenExpiresAt;
      }
    } else {
      const exchanged = await this.exchangeLongLivedFacebookToken({
        accessToken: candidateToken,
        apiVersion,
        timeoutMs
      });
      if (exchanged.upgraded) {
        tokenToPersist = exchanged.accessToken;
        tokenExpiresAt = exchanged.tokenExpiresAt;
      }
      if (!tokenExpiresAt) {
        tokenExpiresAt = await this.inspectTokenExpirationViaDebugToken({
          accessToken: tokenToPersist,
          apiVersion,
          timeoutMs
        });
      }
    }

    // Step 2: Persist encrypted token in Supabase, read back saved row, and decrypt server-side
    const requirePersistence = options.requirePersistence !== false;
    if (!requirePersistence) {
      return {
        ...preSaveValidation,
        persistedInDatabase: false,
        readbackVerified: false,
        tokenExpiresAt,
        tokenSource: 'environment',
        encryptionConfigured
      };
    }

    const saved = await InstagramCredentialService.saveAndVerifyInstagramToken({
      accessToken: tokenToPersist,
      igBusinessAccountId: preservedAccountId,
      igUsername: preSaveValidation.accountProfile?.username || null,
      connectionStatus: preSaveValidation.connectionStatus,
      workspaceId: options.workspaceId,
      organizationId: options.organizationId,
      clientId: options.clientId,
      userId: options.userId,
      tokenExpiresAt
    });

    // Step 3: Re-validate using the decrypted token that was actually read back from Supabase
    const postReadbackValidation = await this.validateGraphApiToken({
      accessToken: saved.decryptedToken,
      igBusinessAccountId: saved.igBusinessAccountId,
      testUsername: options.testUsername,
      timeoutMs
    });

    const readbackMetaOk =
      postReadbackValidation.authenticated &&
      postReadbackValidation.connectionStatus !== 'REAUTHORIZATION_REQUIRED' &&
      postReadbackValidation.connectionStatus !== 'Authentication Failed';

    if (!readbackMetaOk) {
      await InstagramCredentialService.updatePersistedConnectionStatus({
        workspaceId: saved.workspaceId,
        clientId: saved.clientId,
        connectionStatus: postReadbackValidation.connectionStatus,
        reauthReason: postReadbackValidation.tokenRevoked ? 'Revoked' : 'Expired',
        igUsername: postReadbackValidation.accountProfile?.username || null
      });
      throw new Error(
        postReadbackValidation.errorMessage ||
          'Post-readback Meta Graph API verification failed for decrypted Supabase token.'
      );
    }

    await InstagramCredentialService.updatePersistedConnectionStatus({
      workspaceId: saved.workspaceId,
      clientId: saved.clientId,
      connectionStatus: postReadbackValidation.connectionStatus,
      igUsername: postReadbackValidation.accountProfile?.username || saved.igUsername || null,
      tokenExpiresAt
    });

    return {
      ...postReadbackValidation,
      tokenSource: 'supabase',
      tokenExpiresAt,
      persistedInDatabase: saved.persisted,
      readbackVerified: saved.readbackVerified,
      encryptionConfigured: true
    };
  }

  /**
   * Authorized Meta Instagram Graph API (`business_discovery` + connected account fallback) lookup
   * for Business/Creator account follower counts. Never fabricates data or leaks access tokens.
   */
  public static async fetchFollowerCountViaGraphApi(
    username: string,
    options: {
      timeoutMs?: number;
      accessToken?: string;
      igBusinessAccountId?: string;
      blockEnvFallbackReason?: string;
      isValidationCall?: boolean;
      trackEnvStats?: boolean;
    } = {}
  ): Promise<{
    found: boolean;
    followerCount?: number;
    source?: string;
    retrievedAt: string;
    errorReason?: string;
    errorCategory?: InstagramFollowerErrorCategory;
    errorCode?: number | null;
    errorSubcode?: number | null;
    fbtraceId?: string | null;
    requestDiagnostic?: InstagramGraphRequestDiagnostic | null;
    apiAttempted: boolean;
  }> {
    const retrievedAt = new Date().toISOString();
    if (options.blockEnvFallbackReason) {
      return {
        found: false,
        retrievedAt,
        errorReason: options.blockEnvFallbackReason,
        errorCategory: 'AUTH_ERROR',
        errorCode: /190|expired|REAUTHORIZATION_REQUIRED/i.test(options.blockEnvFallbackReason)
          ? 190
          : null,
        errorSubcode: /463|expired|REAUTHORIZATION_REQUIRED/i.test(options.blockEnvFallbackReason)
          ? 463
          : null,
        apiAttempted: false
      };
    }

    const isEnvLookup = !options.accessToken && !options.igBusinessAccountId;
    const trackEnvStats = options.trackEnvStats ?? isEnvLookup;
    const clean = username.trim().replace(/^@/, '');
    if (!/^[a-zA-Z0-9._]{2,30}$/.test(clean) || RESERVED_INSTAGRAM_PATHS.has(clean.toLowerCase())) {
      return {
        found: false,
        retrievedAt,
        errorReason: `Invalid Instagram handle format (@${clean})`,
        errorCategory: 'UNAVAILABLE',
        apiAttempted: false
      };
    }

    const { accessToken, igBusinessAccountId } = this.resolveGraphCredentials(options);
    if (!accessToken || !igBusinessAccountId || !/^\d{5,30}$/.test(igBusinessAccountId)) {
      return {
        found: false,
        retrievedAt,
        errorReason:
          'Authorized Instagram Graph API credentials (INSTAGRAM_ACCESS_TOKEN / numeric INSTAGRAM_BUSINESS_ACCOUNT_ID) are not configured',
        errorCategory: 'NOT_CONFIGURED',
        apiAttempted: false
      };
    }

    // Do not repeatedly retry an already-known expired token on background pipeline calls
    const tokenFingerprint = this.hashTokenFingerprint(accessToken);
    if (
      !options.isValidationCall &&
      isEnvLookup &&
      this.lastGraphConnectionStatus === 'REAUTHORIZATION_REQUIRED' &&
      this.expiredTokenSha256 &&
      tokenFingerprint &&
      this.expiredTokenSha256 === tokenFingerprint
    ) {
      return {
        found: false,
        retrievedAt,
        errorReason:
          this.lastGraphError ||
          'Instagram Graph API session has expired (REAUTHORIZATION_REQUIRED). Reconnect Instagram while other discovery providers continue.',
        errorCategory: 'AUTH_ERROR',
        errorCode: this.lastGraphErrorCode ?? 190,
        errorSubcode: this.lastGraphErrorSubcode ?? 463,
        fbtraceId: this.lastGraphFbtraceId,
        requestDiagnostic: this.lastGraphRequestDiagnostic,
        apiAttempted: false
      };
    }

    const version = this.resolveGraphApiVersion();
    const endpointHost = this.detectGraphHost(accessToken);

    // Handle Instagram Login (graph.instagram.com) tokens: connected account lookup only
    if (endpointHost === 'graph.instagram.com') {
      const cached = this.verifiedConnectedAccountCache.get(clean.toLowerCase());
      if (!options.isValidationCall && cached && cached.accountId === igBusinessAccountId) {
        if (trackEnvStats) this.graphApiSuccesses++;
        return {
          found: true,
          followerCount: cached.followersCount,
          source: 'Instagram Graph API (Connected Account)',
          retrievedAt: cached.retrievedAt,
          apiAttempted: true
        };
      }
      if (trackEnvStats) this.graphApiPermissionErrors++;
      return {
        found: false,
        retrievedAt,
        errorReason: `Instagram Login token (graph.instagram.com) cannot query external profile @${clean}; Meta Business Discovery requires a Facebook Login token (instagram_basic + pages_show_list + pages_read_engagement) on graph.facebook.com`,
        errorCategory: 'PERMISSION_ERROR',
        apiAttempted: true
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 3000);
    const requestedFields = `business_discovery.username(${clean}){followers_count,username,name}`;
    const sanitizedEndpoint = this.buildSanitizedGraphEndpoint(
      'graph.facebook.com',
      version,
      igBusinessAccountId,
      `business_discovery.username(${encodeURIComponent(clean)}){followers_count,username,name}`
    );
    const endpoint = `${sanitizedEndpoint}&access_token=${encodeURIComponent(accessToken)}`;

    try {
      const res = await fetch(endpoint, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timer);

      const payload: any = await res.json().catch(() => null);
      if (!res.ok || payload?.error) {
        const rawErr =
          payload?.error?.message || `Instagram Graph API returned HTTP ${res.status}`;
        const safeErr = this.redactGraphSecret(`Instagram Graph API: ${rawErr}`, accessToken);
        const errorCategory = this.classifyGraphApiError(res.status, payload, rawErr);
        const errorCode = typeof payload?.error?.code === 'number' ? payload.error.code : null;
        const errorSubcode =
          typeof payload?.error?.error_subcode === 'number' ? payload.error.error_subcode : null;
        const errorType =
          typeof payload?.error?.type === 'string' ? payload.error.type : null;
        const fbtraceId =
          typeof payload?.error?.fbtrace_id === 'string' ? payload.error.fbtrace_id : null;
        const requestDiagnostic: InstagramGraphRequestDiagnostic = {
          endpoint: sanitizedEndpoint,
          requestedFields,
          httpStatus: res.status,
          errorType,
          errorCode,
          errorSubcode,
          fbtraceId,
          errorMessage: safeErr,
          occurredAt: retrievedAt
        };

        // During non-validation pipeline lookups, if target handle is the connected account itself
        // and business_discovery was permission-blocked, return the verified connected account count.
        // During validation checks, never mask business_discovery permission failure with connected cache.
        if (errorCategory === 'PERMISSION_ERROR' && !options.isValidationCall) {
          const cached = this.verifiedConnectedAccountCache.get(clean.toLowerCase());
          if (cached && cached.accountId === igBusinessAccountId) {
            if (trackEnvStats) this.graphApiSuccesses++;
            return {
              found: true,
              followerCount: cached.followersCount,
              source: 'Instagram Graph API (Connected Account)',
              retrievedAt: cached.retrievedAt,
              apiAttempted: true
            };
          }
        }

        if (trackEnvStats) {
          if (errorCategory === 'AUTH_ERROR') this.graphApiAuthFailures++;
          else if (errorCategory === 'PERMISSION_ERROR') this.graphApiPermissionErrors++;
          else if (errorCategory === 'RATE_LIMIT') this.graphApiRateLimits++;
          else if (errorCategory === 'NOT_FOUND' || errorCategory === 'UNAVAILABLE') {
            this.graphApiUnavailableProfiles++;
          }

          this.lastGraphRequestDiagnostic = requestDiagnostic;

          // Do not overwrite a valid Connected token status merely because one target prospect profile was personal/unavailable
          const isTargetOnlyUnavailable =
            !options.isValidationCall &&
            (errorCategory === 'NOT_FOUND' || errorCategory === 'UNAVAILABLE') &&
            this.lastGraphConnectionStatus === 'Connected';

          if (!isTargetOnlyUnavailable) {
            const mappedStatus = this.mapCategoryToConnectionStatus(errorCategory, {
              errorCode,
              errorSubcode,
              errorMessage: rawErr
            });
            this.lastGraphCheckAt = retrievedAt;
            this.lastGraphConnectionStatus = mappedStatus;
            this.lastGraphBusinessDiscoveryStatus = mappedStatus;
            this.lastGraphBusinessDiscoveryAccessible = false;
            if (errorCategory === 'AUTH_ERROR') {
              this.lastGraphAuthenticated = false;
            }
            if (mappedStatus === 'REAUTHORIZATION_REQUIRED') {
              this.expiredTokenSha256 = tokenFingerprint;
            }
            this.lastGraphError = safeErr;
            this.lastGraphErrorCode = errorCode;
            this.lastGraphErrorSubcode = errorSubcode;
            this.lastGraphFbtraceId = fbtraceId;
            this.lastGraphTestedUsername = clean;
            this.lastGraphFollowerCountReturned = false;
            this.lastGraphFollowerCount = null;
          }
        }

        return {
          found: false,
          retrievedAt,
          errorReason: safeErr,
          errorCategory,
          errorCode,
          errorSubcode,
          fbtraceId,
          requestDiagnostic,
          apiAttempted: true
        };
      }

      const rawCount = payload?.business_discovery?.followers_count;
      if (typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0) {
        const rounded = Math.round(rawCount);
        if (trackEnvStats) {
          this.graphApiSuccesses++;
          this.lastGraphCheckAt = retrievedAt;
          this.lastGraphConnectionStatus = 'Connected';
          this.lastGraphBusinessDiscoveryStatus = 'Connected';
          this.lastGraphBusinessDiscoveryAccessible = true;
          this.lastGraphAuthenticated = true;
          this.lastGraphError = null;
          this.lastGraphErrorCode = null;
          this.lastGraphErrorSubcode = null;
          this.lastGraphFbtraceId = null;
          this.lastGraphTestedUsername = clean;
          this.lastGraphFollowerCountReturned = true;
          this.lastGraphFollowerCount = rounded;
          this.lastGraphRequestDiagnostic = null;
        }
        return {
          found: true,
          followerCount: rounded,
          source: 'Instagram Graph API (business_discovery)',
          retrievedAt,
          apiAttempted: true
        };
      }

      const missingCountReason = `Instagram Graph API business_discovery did not return followers_count for @${clean} (profile may be personal, private, or ineligible)`;
      const requestDiagnostic: InstagramGraphRequestDiagnostic = {
        endpoint: sanitizedEndpoint,
        requestedFields,
        httpStatus: res.status,
        errorType: null,
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage: missingCountReason,
        occurredAt: retrievedAt
      };
      if (trackEnvStats) {
        this.graphApiUnavailableProfiles++;
        this.lastGraphRequestDiagnostic = requestDiagnostic;
        const isTargetOnlyUnavailable =
          !options.isValidationCall && this.lastGraphConnectionStatus === 'Connected';
        if (!isTargetOnlyUnavailable) {
          this.lastGraphCheckAt = retrievedAt;
          this.lastGraphConnectionStatus = 'Error';
          this.lastGraphBusinessDiscoveryStatus = 'Error';
          this.lastGraphBusinessDiscoveryAccessible = false;
          this.lastGraphError = missingCountReason;
          this.lastGraphErrorCode = null;
          this.lastGraphErrorSubcode = null;
          this.lastGraphFbtraceId = null;
          this.lastGraphTestedUsername = clean;
          this.lastGraphFollowerCountReturned = false;
          this.lastGraphFollowerCount = null;
        }
      }
      return {
        found: false,
        retrievedAt,
        errorReason: missingCountReason,
        errorCategory: 'UNAVAILABLE',
        requestDiagnostic,
        apiAttempted: true
      };
    } catch (err: any) {
      clearTimeout(timer);
      const rawMsg =
        err?.name === 'AbortError'
          ? 'Instagram Graph API lookup timed out'
          : err?.message || 'Instagram Graph API network failure';
      const safeErr = this.redactGraphSecret(rawMsg, accessToken);
      const errorCategory: InstagramFollowerErrorCategory =
        err?.name === 'AbortError' ? 'TIMEOUT' : 'UNAVAILABLE';
      const requestDiagnostic: InstagramGraphRequestDiagnostic = {
        endpoint: sanitizedEndpoint,
        requestedFields,
        httpStatus: null,
        errorType: err?.name || 'NetworkError',
        errorCode: null,
        errorSubcode: null,
        fbtraceId: null,
        errorMessage: safeErr,
        occurredAt: retrievedAt
      };
      if (trackEnvStats) {
        this.graphApiUnavailableProfiles++;
        this.lastGraphRequestDiagnostic = requestDiagnostic;
        if (options.isValidationCall || this.lastGraphConnectionStatus !== 'Connected') {
          this.lastGraphCheckAt = retrievedAt;
          this.lastGraphConnectionStatus = 'Error';
          this.lastGraphBusinessDiscoveryStatus = 'Error';
          this.lastGraphBusinessDiscoveryAccessible = false;
          this.lastGraphError = safeErr;
          this.lastGraphErrorCode = null;
          this.lastGraphErrorSubcode = null;
          this.lastGraphFbtraceId = null;
          this.lastGraphTestedUsername = clean;
          this.lastGraphFollowerCountReturned = false;
          this.lastGraphFollowerCount = null;
        }
      }
      return {
        found: false,
        retrievedAt,
        errorReason: safeErr,
        errorCategory,
        requestDiagnostic,
        apiAttempted: true
      };
    }
  }

  /**
   * Checks Instagram follower count & platform authenticity using:
   * 1. Authorized Meta Instagram Graph API (`business_discovery`) when configured
   * 2. Direct public Instagram.com check (handling login walls / SPA shells / 404 / 429 cleanly)
   * Never bypasses authentication or fabricates follower counts.
   */
  public static async verifyInstagramPlatform(
    username: string,
    options: {
      timeoutMs?: number;
      graphCredentials?: GraphCredentialsOverride;
    } = {}
  ): Promise<{
    status: InstagramPlatformStatus;
    checkedAt: string;
    details: string;
    followerCount?: number;
    followerStatus: 'RETRIEVED' | 'FOLLOWER_COUNT_UNAVAILABLE';
    followerSource?: string;
    followerRetrievedAt: string;
    followerFailureReason?: string;
    followerApiAttempted?: boolean;
    followerErrorCategory?: InstagramFollowerErrorCategory;
  }> {
    const checkedAt = new Date().toISOString();
    const clean = username.trim().replace(/^@/, '');
    if (!/^[a-zA-Z0-9._]{2,30}$/.test(clean) || RESERVED_INSTAGRAM_PATHS.has(clean.toLowerCase())) {
      const reason = `Invalid Instagram handle format (@${clean})`;
      return {
        status: 'Platform Check Failed',
        checkedAt,
        details: reason,
        followerStatus: 'FOLLOWER_COUNT_UNAVAILABLE',
        followerRetrievedAt: checkedAt,
        followerFailureReason: reason,
        followerApiAttempted: false,
        followerErrorCategory: 'UNAVAILABLE'
      };
    }

    let graphErrorReason: string | undefined;
    let graphErrorCategory: InstagramFollowerErrorCategory | undefined;
    const blockReason = options.graphCredentials?.blockEnvFallbackReason;
    const graphConfigured = !blockReason && this.isGraphApiConfigured(options.graphCredentials);
    if (blockReason) {
      graphErrorReason = blockReason;
      graphErrorCategory = 'AUTH_ERROR';
    } else if (graphConfigured) {
      const graphRes = await this.fetchFollowerCountViaGraphApi(clean, {
        timeoutMs: options.timeoutMs ?? 3000,
        ...options.graphCredentials
      });
      if (graphRes.found && graphRes.followerCount !== undefined) {
        return {
          status: 'Platform Verified',
          checkedAt,
          details: `Meta Instagram Graph API (business_discovery) verified @${clean} (${graphRes.followerCount.toLocaleString()} followers)`,
          followerCount: graphRes.followerCount,
          followerStatus: 'RETRIEVED',
          followerSource: graphRes.source || 'Instagram Graph API (business_discovery)',
          followerRetrievedAt: graphRes.retrievedAt,
          followerApiAttempted: true
        };
      }
      graphErrorReason = graphRes.errorReason;
      graphErrorCategory = graphRes.errorCategory;
    } else {
      graphErrorCategory = 'NOT_CONFIGURED';
    }

    const withGraphContext = (baseReason: string): string =>
      graphErrorReason ? `${graphErrorReason}; ${baseReason}` : baseReason;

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
          details: `Instagram.com returned HTTP 404 for @${clean}`,
          followerStatus: 'FOLLOWER_COUNT_UNAVAILABLE',
          followerRetrievedAt: checkedAt,
          followerFailureReason: withGraphContext(`Instagram returned HTTP 404 for @${clean}`),
          followerApiAttempted: graphConfigured,
          followerErrorCategory: graphErrorCategory || 'NOT_FOUND'
        };
      }
      if (res.status === 429) {
        return {
          status: 'Unverified (Rate Limited)',
          checkedAt,
          details: `Instagram.com returned HTTP 429 rate limit during platform check for @${clean}`,
          followerStatus: 'FOLLOWER_COUNT_UNAVAILABLE',
          followerRetrievedAt: checkedAt,
          followerFailureReason: withGraphContext(
            'Instagram rate-limited unauthenticated server request (HTTP 429)'
          ),
          followerApiAttempted: graphConfigured,
          followerErrorCategory:
            graphErrorCategory === 'AUTH_ERROR' || graphErrorCategory === 'PERMISSION_ERROR'
              ? graphErrorCategory
              : 'RATE_LIMIT'
        };
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location') || '';
        const isLogin = loc.includes('login');
        return {
          status: 'Unverified (Login Wall / SPA)',
          checkedAt,
          details: `Instagram.com redirected HTTP ${res.status} (${isLogin ? 'accounts/login' : loc || 'redirect'}) without public profile metadata`,
          followerStatus: 'FOLLOWER_COUNT_UNAVAILABLE',
          followerRetrievedAt: checkedAt,
          followerFailureReason: withGraphContext(
            isLogin
              ? 'Instagram redirected to accounts/login auth wall without exposing public follower count'
              : `Instagram redirected (HTTP ${res.status}) without exposing public follower count`
          ),
          followerApiAttempted: graphConfigured,
          followerErrorCategory: graphErrorCategory || 'UNAVAILABLE'
        };
      }
      if (!res.ok) {
        return {
          status: 'Platform Check Failed',
          checkedAt,
          details: `Instagram.com returned HTTP ${res.status} ${res.statusText}`,
          followerStatus: 'FOLLOWER_COUNT_UNAVAILABLE',
          followerRetrievedAt: checkedAt,
          followerFailureReason: withGraphContext(
            `Instagram returned HTTP ${res.status} ${res.statusText}`
          ),
          followerApiAttempted: graphConfigured,
          followerErrorCategory: graphErrorCategory || 'UNAVAILABLE'
        };
      }

      const body = (await res.text()).slice(0, 262144);
      const followerCount = this.extractFollowerCountFromHtml(body);
      const ogTitleMatch = body.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
      const ogUrlMatch = body.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i);
      const canonicalMatch = body.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
      const cleanLower = clean.toLowerCase();

      const hasExplicitProfileMeta =
        Boolean(ogTitleMatch?.[1] && ogTitleMatch[1].toLowerCase().includes(cleanLower)) ||
        Boolean(ogUrlMatch?.[1] && ogUrlMatch[1].toLowerCase().includes(`/${cleanLower}`)) ||
        Boolean(canonicalMatch?.[1] && canonicalMatch[1].toLowerCase().includes(`/${cleanLower}`));

      const hasFollowers = followerCount !== undefined;

      if (hasExplicitProfileMeta) {
        return {
          status: 'Platform Verified',
          checkedAt,
          details: `Instagram.com HTTP 200 returned explicit profile metadata for @${clean}${hasFollowers ? ` (${followerCount!.toLocaleString()} followers)` : ''}`,
          followerCount,
          followerStatus: hasFollowers ? 'RETRIEVED' : 'FOLLOWER_COUNT_UNAVAILABLE',
          followerSource: hasFollowers ? 'Instagram Public Profile' : undefined,
          followerRetrievedAt: checkedAt,
          followerFailureReason: hasFollowers
            ? undefined
            : withGraphContext('Instagram profile metadata omitted numeric follower count'),
          followerApiAttempted: graphConfigured,
          followerErrorCategory: hasFollowers ? undefined : graphErrorCategory || 'UNAVAILABLE'
        };
      }

      return {
        status: 'Unverified (Login Wall / SPA)',
        checkedAt,
        details: `Instagram.com returned anonymous HTTP 200 SPA shell without public profile metadata for @${clean}; authenticated session required for platform confirmation`,
        followerCount,
        followerStatus: hasFollowers ? 'RETRIEVED' : 'FOLLOWER_COUNT_UNAVAILABLE',
        followerSource: hasFollowers ? 'Instagram Public Profile' : undefined,
        followerRetrievedAt: checkedAt,
        followerFailureReason: hasFollowers
          ? undefined
          : withGraphContext(
              'Instagram returned anonymous SPA shell without public follower metadata (auth wall)'
            ),
        followerApiAttempted: graphConfigured,
        followerErrorCategory: hasFollowers ? undefined : graphErrorCategory || 'UNAVAILABLE'
      };
    } catch (err: any) {
      clearTimeout(timer);
      const errMsg = err?.name === 'AbortError' ? 'Timed out' : err?.message || 'Network failure';
      return {
        status: 'Platform Check Failed',
        checkedAt,
        details: `Instagram.com check error: ${errMsg}`,
        followerStatus: 'FOLLOWER_COUNT_UNAVAILABLE',
        followerRetrievedAt: checkedAt,
        followerFailureReason: withGraphContext(`Instagram lookup failed: ${errMsg}`),
        followerApiAttempted: graphConfigured,
        followerErrorCategory:
          graphErrorCategory || (err?.name === 'AbortError' ? 'TIMEOUT' : 'UNAVAILABLE')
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

    if (selectedMatch?.sourceKind === 'json-ld' || selectedMatch?.sourceKind === 'rel-me') {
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
    targets: InstagramDiscoveryTarget[],
    options: { graphCredentials?: GraphCredentialsOverride } = {}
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
            results[key] = await this.discoverForLead(target, {
              graphCredentials: target.graphCredentials ?? options.graphCredentials
            });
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
    let websiteFollowers: number | undefined;
    let websiteFollowersSource: string | undefined;
    let websiteFollowersRetrievedAt: string | undefined;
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
        allInstagramCandidates.push(...pageResult.instagramCandidates);
        if (!sourcePageUrl) sourcePageUrl = effectiveUrl;
      }

      if (pageResult.instagramFollowersFromWebsite !== undefined && websiteFollowers === undefined) {
        websiteFollowers = pageResult.instagramFollowersFromWebsite;
        websiteFollowersSource = pageResult.instagramFollowersSource;
        websiteFollowersRetrievedAt = pageResult.instagramFollowersRetrievedAt;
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
    const bestUsername = this.pickBestInstagramCandidate(
      allInstagramCandidates,
      targetHint?.fullName,
      targetHint?.companyName,
      effectiveRoot
    );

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
      instagramFollowersFromWebsite: websiteFollowers,
      instagramFollowersSource: websiteFollowersSource,
      instagramFollowersRetrievedAt: websiteFollowersRetrievedAt,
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
      sourcePageUrl: chosenEmail?.sourceUrl || phoneSourceUrl || sourcePageUrl || contactPageUrl,
      websiteFetchStatus: homepageFetchStatus || 'HTTP 200 OK',
      finalUrl: effectiveRoot
    };
  }

  private static pickBestInstagramCandidate(
    candidates: InstagramCandidateMatch[],
    fullName?: string,
    companyName?: string,
    websiteUrl?: string
  ): string | undefined {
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
      if (c.sourceKind === 'json-ld' || c.sourceKind === 'rel-me') score += 50;
      else if (c.sourceKind === 'anchor') score += 20;
      else score += 5;

      if (hostTokens.some((t) => h.includes(t))) score += 45;
      if (companyTokens.some((t) => h.includes(t))) score += 40;
      if (personTokens.some((t) => h.includes(t))) score += 35;
      score += Math.min((freq.get(h) || 1) * 10, 30);
      // Slight tie-breaker preferring earlier appearances on homepage/footer
      score -= idx * 0.01;
      return { username: c.username, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored[0]?.username;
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

    const instagramCandidates = this.extractInstagramCandidatesFromHtml(html);
    const username = instagramCandidates[0]?.username;
    const jsonLd = this.parseJsonLdContactData(html, companyName);
    const bestEmailResult = this.extractBestEmailFromHtml(html, websiteUrl, jsonLd.email);
    const phone = this.parsePhoneFromHtml(html) || jsonLd.phone;
    const contactPerson = jsonLd.contactPerson || this.parseContactPersonFromHtml(html, companyName);
    const addressInfo = this.parseAddressFromHtml(html, jsonLd);
    const { linkedInUrl, otherSocialUrls } = this.parseOtherSocialsFromHtml(html, jsonLd.sameAsUrls);

    return {
      username,
      instagramCandidates: instagramCandidates.length > 0 ? instagramCandidates : undefined,
      instagramFollowersFromWebsite: jsonLd.instagramFollowers,
      instagramFollowersSource: jsonLd.instagramFollowersSource,
      instagramFollowersRetrievedAt: jsonLd.instagramFollowersRetrievedAt,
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
    instagramFollowers?: number;
    instagramFollowersSource?: string;
    instagramFollowersRetrievedAt?: string;
  } {
    const result: {
      email?: string;
      phone?: string;
      contactPerson?: string;
      address?: string;
      city?: string;
      country?: string;
      sameAsUrls: string[];
      instagramFollowers?: number;
      instagramFollowersSource?: string;
      instagramFollowersRetrievedAt?: string;
    } = { sameAsUrls: [] };

    const scriptRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let match: RegExpExecArray | null;
    const visited = new Set<any>();

    const extractInteractionFollowerCount = (stat: any, nodeContextUrls: string[]) => {
      if (!stat || typeof stat !== 'object') return;
      if (Array.isArray(stat)) {
        stat.forEach((s) => extractInteractionFollowerCount(s, nodeContextUrls));
        return;
      }
      const typeStr = String(stat['@type'] || '').toLowerCase();
      const interactionType = JSON.stringify(stat.interactionType || '').toLowerCase();
      if (!typeStr.includes('interactioncounter') && !interactionType.includes('followaction')) return;

      const serviceUrls = [
        stat.url,
        stat.interactionService?.url,
        stat.interactionService?.sameAs,
        stat.interactionService?.name,
        stat.name,
        ...nodeContextUrls
      ]
        .flat()
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.toLowerCase());

      // Strict scoping: only accept if explicitly scoped to Instagram
      const isInstagramScoped =
        serviceUrls.some((s) => s.includes('instagram.com') || s.includes('instagr.am') || s === 'instagram') &&
        !serviceUrls.some((s) =>
          s === stat.interactionService?.name?.toLowerCase() &&
          (s.includes('facebook') || s.includes('twitter') || s.includes('youtube') || s.includes('linkedin'))
        );

      const explicitStatInstagram = [stat.url, stat.interactionService?.url, stat.interactionService?.sameAs, stat.interactionService?.name, stat.name]
        .flat()
        .some((v) => typeof v === 'string' && /instagram/i.test(v));

      if (!isInstagramScoped && !explicitStatInstagram) return;
      // Avoid attributing Facebook/Twitter stats on an Organization node that happens to list sameAs Instagram
      if (!explicitStatInstagram && nodeContextUrls.some((u) => !u.includes('instagram') && /facebook|twitter|x\.com|youtube|linkedin/i.test(u))) {
        return;
      }

      const rawCount = stat.userInteractionCount;
      const numeric =
        typeof rawCount === 'number'
          ? Math.round(rawCount)
          : typeof rawCount === 'string' && /^\d+$/.test(rawCount.trim())
          ? parseInt(rawCount.trim(), 10)
          : NaN;

      if (Number.isFinite(numeric) && numeric >= 0 && result.instagramFollowers === undefined) {
        result.instagramFollowers = numeric;
        result.instagramFollowersSource = 'Website JSON-LD (InteractionCounter)';
        result.instagramFollowersRetrievedAt = new Date().toISOString();
      }
    };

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

      const nodeContextUrls: string[] = [];
      if (typeof node['@id'] === 'string') nodeContextUrls.push(node['@id']);
      if (typeof node.url === 'string') nodeContextUrls.push(node.url);

      if (typeof node.sameAs === 'string' && /^https?:\/\//i.test(node.sameAs)) {
        result.sameAsUrls.push(node.sameAs.trim());
        nodeContextUrls.push(node.sameAs.trim());
      } else if (Array.isArray(node.sameAs)) {
        for (const s of node.sameAs) {
          if (typeof s === 'string' && /^https?:\/\//i.test(s)) {
            result.sameAsUrls.push(s.trim());
            nodeContextUrls.push(s.trim());
          }
        }
      }

      if (node.interactionStatistic) {
        extractInteractionFollowerCount(node.interactionStatistic, nodeContextUrls);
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
  public static extractInstagramCandidatesFromHtml(html: string): InstagramCandidateMatch[] {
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
        contextText: contextText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)
      });
    };

    // 1. JSON-LD sameAs URLs (highest provenance on official websites)
    const jsonLd = this.parseJsonLdContactData(html);
    for (const url of jsonLd.sameAsUrls) {
      const m = url.match(/(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})/i);
      if (m?.[1]) addCandidate(m[1], 'json-ld', 'JSON-LD sameAs');
    }

    // 2. <link ... rel="me" ... href="...instagram.com/..."> (attribute-order independent)
    const linkTagRegex = /<link\b([^>]+)>/gi;
    let mLink: RegExpExecArray | null;
    while ((mLink = linkTagRegex.exec(html)) !== null) {
      const attrs = mLink[1];
      if (!/\brel=["'][^"']*\bme\b[^"']*["']/i.test(attrs)) continue;
      const hrefMatch = attrs.match(/href=["'](?:https?:)?\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})[^"']*["']/i);
      if (hrefMatch?.[1]) addCandidate(hrefMatch[1], 'rel-me', 'link rel=me');
    }

    // 3. <a ... href="...instagram.com/..."> tags (attribute-order independent)
    const anchorTagRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let mAnchor: RegExpExecArray | null;
    while ((mAnchor = anchorTagRegex.exec(html)) !== null) {
      const attrs = mAnchor[1] || '';
      const inner = mAnchor[2] || '';
      const hrefMatch = attrs.match(/href=["'](?:https?:)?\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:@)?([a-zA-Z0-9._]{2,30})(?:\/|\?[^"']*|#[^"']*)?["']/i);
      if (!hrefMatch?.[1]) continue;
      const ariaMatch = attrs.match(/(?:aria-label|title)=["']([^"']+)["']/i);
      const context = `${ariaMatch?.[1] || ''} ${inner}`.trim();
      addCandidate(hrefMatch[1], 'anchor', context);
    }

    // 4. Modern React/Next.js/Nuxt escaped JSON hydration URLs (instagram.com\/handle or \u002Fhandle)
    const normalizedScriptHtml = html
      .replace(/\\u002[fF]/g, '/')
      .replace(/\\\//g, '/');

    // 5. Fallback bare/quoted instagram.com/<handle> URL patterns in HTML/hydration JSON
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
