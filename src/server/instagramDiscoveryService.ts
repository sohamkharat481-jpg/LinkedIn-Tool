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
  InstagramSourceStatus,
  InstagramVerificationStatus
} from '../types';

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
  sourceKind: 'json-ld' | 'rel-me' | 'anchor' | 'text';
  contextText: string;
}

export interface WebsiteInspectionResult {
  username?: string;
  instagramCandidates?: InstagramCandidateMatch[];
  email?: string;
  phone?: string;
  contactPerson?: string;
  address?: string;
  city?: string;
  country?: string;
  linkedInUrl?: string;
  otherSocialUrls?: string[];
  contactPageUrl?: string;
  fetchError?: string;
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
  discoveredEmail?: string;
  discoveredPhone?: string;
  businessWebsite?: string;
  contactPerson?: string;
  contactPageUrl?: string;
  sourcePageUrl?: string;
  discoveredAddress?: string;
  discoveredCity?: string;
  discoveredCountry?: string;
  discoveredLinkedInUrl?: string;
  otherSocialUrls?: string[];
  contactVerificationStatus?: 'Available' | 'Not listed';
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
    options: { checkPlatform?: boolean } = {}
  ): Promise<InstagramDiscoveryResult> {
    const checkedAt = new Date().toISOString();
    const shouldCheckPlatform = options.checkPlatform !== false;

    let wikidataWebsite = target.businessWebsite?.trim();
    let wikidataEmail: string | undefined;
    let wikidataPhone: string | undefined;
    let wikidataInsta: { username: string; attributedTo: string; source: string } | null = null;

    // 1. Check Wikidata Statement (P2003 + P856/P968/P1329 + employer P108) if lead has a Wikidata profileUrl
    if (target.profileUrl) {
      const qidMatch = target.profileUrl.match(/Q\d+/i);
      if (qidMatch) {
        const qid = qidMatch[0].toUpperCase();
        try {
          const wd = await this.queryWikidataEntity(qid);
          if (wd) {
            if (!wikidataWebsite && wd.website) wikidataWebsite = wd.website;
            wikidataEmail = wd.email;
            wikidataPhone = wd.phone;
            if (wd.instagram) {
              wikidataInsta = {
                username: wd.instagram,
                attributedTo: wd.instagramFromEmployer
                  ? `${target.companyName || 'employer'} linked to ${target.fullName} (${qid})`
                  : `${target.fullName} (${qid})`,
                source: wd.instagramFromEmployer ? 'Wikidata Employer (P108/P2003)' : 'Wikidata (P2003)'
              };
            }
          }
        } catch (err: any) {
          console.warn(`[Diagnostic] Wikidata lookup warning for ${qid}:`, err.message || err);
        }
      }
    }

    // 2. Scan Official Website Deeply (/contact, /about, /team, /impressum + homepage)
    let inspection: WebsiteInspectionResult = {};
    const validWebsite = wikidataWebsite && /^https?:\/\//i.test(wikidataWebsite) ? wikidataWebsite : undefined;
    if (validWebsite) {
      inspection = await this.inspectWebsiteDeep(validWebsite);
    }

    const email = inspection.email || wikidataEmail;
    const phone = inspection.phone || wikidataPhone;
    const contactPerson = inspection.contactPerson;
    const contactPageUrl = inspection.contactPageUrl || inspection.sourcePageUrl;
    const otherSocialUrls = inspection.otherSocialUrls && inspection.otherSocialUrls.length > 0 ? inspection.otherSocialUrls : undefined;
    const hasAnyContact = Boolean(
      validWebsite ||
        email ||
        phone ||
        contactPerson ||
        contactPageUrl ||
        inspection.address ||
        inspection.linkedInUrl ||
        wikidataInsta ||
        inspection.username
    );

    const enrichmentFields = {
      discoveredEmail: email,
      discoveredPhone: phone,
      businessWebsite: validWebsite,
      contactPerson,
      contactPageUrl,
      sourcePageUrl: inspection.sourcePageUrl || contactPageUrl,
      discoveredAddress: inspection.address,
      discoveredCity: inspection.city,
      discoveredCountry: inspection.country,
      discoveredLinkedInUrl: inspection.linkedInUrl,
      otherSocialUrls,
      contactVerificationStatus: (hasAnyContact ? 'Available' : 'Not listed') as 'Available' | 'Not listed',
      enrichmentSource: wikidataInsta
        ? (validWebsite && (email || phone || contactPerson || inspection.address)
            ? `${wikidataInsta.source} + Official Business Website`
            : wikidataInsta.source)
        : validWebsite
        ? 'Official Business Website'
        : target.profileUrl
        ? 'Wikidata'
        : 'Inspection Engine',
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
        platformCheck.status === 'Platform Verified' ? 'Verified' : 'Source Confirmed';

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
          ...enrichmentFields
        };
      }

      if (inspection.username) {
        const ownership = this.verifyInstagramOwnership(
          inspection.username,
          inspection.instagramCandidates || [],
          target,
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
          ownership.status === 'Source Confirmed'
            ? platformCheck.status === 'Platform Verified'
              ? 'Verified'
              : 'Source Confirmed'
            : ownership.status;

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
      ...enrichmentFields
    };
  }

  /**
   * Directly checks Instagram.com for an authentic profile response vs login-wall SPA shell / 404 / 429.
   * Never fabricates platform verification when Instagram returns an unauthenticated SPA shell without profile metadata.
   */
  public static async verifyInstagramPlatform(
    username: string,
    options: { timeoutMs?: number } = {}
  ): Promise<{ status: InstagramPlatformStatus; checkedAt: string; details: string }> {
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
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 3000);

    try {
      const res = await fetch(`https://www.instagram.com/${clean}/`, {
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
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
        return {
          status: 'Unverified (Login Wall / SPA)',
          checkedAt,
          details: `Instagram.com redirected HTTP ${res.status} (${loc.includes('login') ? 'accounts/login' : loc || 'redirect'}) without public profile metadata`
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
      const canonicalMatch = body.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
      const cleanLower = clean.toLowerCase();

      const hasExplicitProfileMeta =
        Boolean(ogTitleMatch?.[1] && ogTitleMatch[1].toLowerCase().includes(cleanLower)) ||
        Boolean(ogUrlMatch?.[1] && ogUrlMatch[1].toLowerCase().includes(`/${cleanLower}`)) ||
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
        details: `Instagram.com returned anonymous HTTP 200 SPA shell without public profile metadata for @${clean}; authenticated session required for platform confirmation`
      };
    } catch (err: any) {
      clearTimeout(timer);
      return {
        status: 'Platform Check Failed',
        checkedAt,
        details: `Instagram.com check error: ${err?.name === 'AbortError' ? 'Timed out' : err?.message || 'Network failure'}`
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
   * Queries Wikidata for person + employer contact and Instagram properties
   */
  private static async queryWikidataEntity(
    qid: string
  ): Promise<{
    instagram?: string;
    instagramFromEmployer?: boolean;
    website?: string;
    email?: string;
    phone?: string;
  } | null> {
    const sparql = `
      SELECT ?instagram ?employerInstagram ?website ?employerWebsite ?email ?employerEmail ?phone ?employerPhone WHERE {
        OPTIONAL { wd:${qid} wdt:P2003 ?instagram . }
        OPTIONAL { wd:${qid} wdt:P856 ?website . }
        OPTIONAL { wd:${qid} wdt:P968 ?email . }
        OPTIONAL { wd:${qid} wdt:P1329 ?phone . }
        OPTIONAL {
          wd:${qid} wdt:P108 ?emp .
          OPTIONAL { ?emp wdt:P2003 ?employerInstagram . }
          OPTIONAL { ?emp wdt:P856 ?employerWebsite . }
          OPTIONAL { ?emp wdt:P968 ?employerEmail . }
          OPTIONAL { ?emp wdt:P1329 ?employerPhone . }
        }
      } LIMIT 1
    `;
    const url = `https://query.wikidata.org/sparql?query=${encodeURIComponent(sparql)}&format=json`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
      const res = await fetch(url, {
        headers: {
          'Accept': 'application/sparql-results+json',
          'User-Agent': 'LinkedInLeadFinder/1.0 (https://github.com/sohamkharat481-jpg/LinkedIn-Tool; contact@example.com)'
        },
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!res.ok) return null;
      const data = await res.json();
      const b = data?.results?.bindings?.[0];
      if (!b) return null;

      const cleanInsta = (v?: string) => {
        if (!v) return undefined;
        const c = v.trim().replace(/^@/, '');
        return /^[a-zA-Z0-9._]{2,30}$/.test(c) && !RESERVED_INSTAGRAM_PATHS.has(c.toLowerCase()) ? c : undefined;
      };

      const personInsta = cleanInsta(b.instagram?.value);
      const empInsta = cleanInsta(b.employerInstagram?.value);
      const website = b.website?.value || b.employerWebsite?.value;
      const emailRaw = b.email?.value || b.employerEmail?.value;
      const email = emailRaw ? emailRaw.replace(/^mailto:/i, '').trim() : undefined;
      const phone = b.phone?.value || b.employerPhone?.value;

      return {
        instagram: personInsta || empInsta,
        instagramFromEmployer: !personInsta && Boolean(empInsta),
        website: website && /^https?:\/\//i.test(website) ? website : undefined,
        email: email && email.includes('@') ? email : undefined,
        phone: phone && phone.length >= 5 ? phone.trim() : undefined
      };
    } catch {
      clearTimeout(timer);
      return null;
    }
  }

  /**
   * Deep website inspection: Scrapes homepage, discovers contact/about/team/impressum links,
   * and inspects up to 4 pages for email, phone, contact person, address, contact page URL, socials & Instagram.
   */
  public static async inspectWebsiteDeep(websiteUrl: string): Promise<WebsiteInspectionResult> {
    const normalizedRoot = this.sanitizeAndNormalizeUrl(websiteUrl);
    if (!normalizedRoot) {
      return { fetchError: 'Invalid or unsafe website URL' };
    }

    const visitedUrls = new Set<string>();
    const urlsToVisit: string[] = [normalizedRoot];
    let bestUsername: string | undefined;
    let allInstagramCandidates: InstagramCandidateMatch[] = [];
    let bestEmail: string | undefined;
    let bestPhone: string | undefined;
    let bestContactPerson: string | undefined;
    let bestAddress: string | undefined;
    let bestCity: string | undefined;
    let bestCountry: string | undefined;
    let bestLinkedInUrl: string | undefined;
    const otherSocialSet = new Set<string>();
    let contactPageUrl: string | undefined;
    let sourcePageUrl: string | undefined;
    let lastError: string | undefined;

    const maxPages = 4;
    let pagesInspected = 0;

    while (urlsToVisit.length > 0 && pagesInspected < maxPages) {
      const currentUrl = urlsToVisit.shift()!;
      if (visitedUrls.has(currentUrl)) continue;
      visitedUrls.add(currentUrl);
      pagesInspected++;

      const pageResult = await this.fetchAndParsePage(currentUrl);
      if (pageResult.fetchError) {
        lastError = pageResult.fetchError;
        continue;
      }

      if (/contact|impressum|reach/i.test(currentUrl) && !contactPageUrl) {
        contactPageUrl = currentUrl;
      }

      if (pageResult.instagramCandidates && pageResult.instagramCandidates.length > 0) {
        allInstagramCandidates.push(...pageResult.instagramCandidates);
      }

      if (pageResult.username && !bestUsername) {
        bestUsername = pageResult.username;
        sourcePageUrl = sourcePageUrl || currentUrl;
      }
      if (pageResult.email && !bestEmail) {
        bestEmail = pageResult.email;
        sourcePageUrl = sourcePageUrl || currentUrl;
      }
      if (pageResult.phone && !bestPhone) {
        bestPhone = pageResult.phone;
        sourcePageUrl = sourcePageUrl || currentUrl;
      }
      if (pageResult.contactPerson && !bestContactPerson) {
        bestContactPerson = pageResult.contactPerson;
        sourcePageUrl = sourcePageUrl || currentUrl;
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

      // Extract same-domain contact/about/team/impressum links from homepage HTML
      if (currentUrl === normalizedRoot && pageResult.html) {
        const discoveredLinks = this.extractContactSubpageLinks(pageResult.html, normalizedRoot);
        for (const link of discoveredLinks) {
          if (!contactPageUrl && /contact|impressum/i.test(link)) {
            contactPageUrl = link;
          }
          if (!visitedUrls.has(link) && !urlsToVisit.includes(link) && urlsToVisit.length < 5) {
            urlsToVisit.push(link);
          }
        }
      }

      // Stop early only if we already found all key enrichment fields
      if (bestUsername && bestEmail && bestPhone && bestContactPerson && contactPageUrl) break;
    }

    if (
      !bestUsername &&
      !bestEmail &&
      !bestPhone &&
      !bestContactPerson &&
      !bestAddress &&
      lastError
    ) {
      return { fetchError: lastError };
    }

    return {
      username: bestUsername,
      instagramCandidates: allInstagramCandidates.length > 0 ? allInstagramCandidates : undefined,
      email: bestEmail,
      phone: bestPhone,
      contactPerson: bestContactPerson,
      address: bestAddress,
      city: bestCity,
      country: bestCountry,
      linkedInUrl: bestLinkedInUrl,
      otherSocialUrls: otherSocialSet.size > 0 ? Array.from(otherSocialSet) : undefined,
      contactPageUrl: contactPageUrl || sourcePageUrl,
      sourcePageUrl: sourcePageUrl || contactPageUrl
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
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal')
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
  private static async fetchAndParsePage(url: string): Promise<WebsiteInspectionResult & { html?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 (compatible; LeadFinder/1.0)',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        redirect: 'follow',
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!response.ok) {
        return { fetchError: `HTTP status ${response.status} ${response.statusText}` };
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/html') && !contentType.includes('text/plain')) {
        return { fetchError: `Non-HTML content type (${contentType})` };
      }

      // Limit response buffer to ~1MB
      const textBuffer = await response.text();
      const html = textBuffer.length > 1024 * 1024 ? textBuffer.substring(0, 1024 * 1024) : textBuffer;

      const parsed = this.parseContactBundleFromHtml(html);

      return {
        ...parsed,
        html
      };
    } catch (err: any) {
      clearTimeout(timer);
      const msg = err.name === 'AbortError' ? 'Connection timed out after 5000ms' : (err.message || 'Network connection failed');
      return { fetchError: msg };
    }
  }

  /**
   * Pure parser extracting Instagram, email, phone, contact person, address, LinkedIn, and other social URLs from HTML.
   */
  public static parseContactBundleFromHtml(html: string): WebsiteInspectionResult {
    if (!html || typeof html !== 'string') return {};

    const instagramCandidates = this.extractInstagramCandidatesFromHtml(html);
    const username = instagramCandidates[0]?.username;
    const jsonLd = this.parseJsonLdContactData(html);
    const email = this.parseEmailFromHtml(html) || jsonLd.email;
    const phone = this.parsePhoneFromHtml(html) || jsonLd.phone;
    const contactPerson = jsonLd.contactPerson || this.parseContactPersonFromHtml(html);
    const addressInfo = this.parseAddressFromHtml(html, jsonLd);
    const { linkedInUrl, otherSocialUrls } = this.parseOtherSocialsFromHtml(html, jsonLd.sameAsUrls);

    return {
      username,
      instagramCandidates: instagramCandidates.length > 0 ? instagramCandidates : undefined,
      email,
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
  private static parseJsonLdContactData(html: string): {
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

    const visitNode = (node: any) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach(visitNode);
        return;
      }

      if (typeof node.email === 'string' && !result.email) {
        const cleaned = node.email.replace(/^mailto:/i, '').trim().toLowerCase();
        if (cleaned.includes('@') && !this.isInvalidOrPlaceholderEmail(cleaned)) {
          result.email = cleaned;
        }
      }
      if (typeof node.telephone === 'string' && !result.phone) {
        const digits = node.telephone.replace(/\D/g, '');
        if (digits.length >= 7 && digits.length <= 15) {
          result.phone = node.telephone.trim();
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
      if (typeStr.includes('person') && !typeStr.includes('organization') && typeof node.name === 'string' && !result.contactPerson) {
        const cleanPerson = this.sanitizeContactPerson(node.name);
        if (cleanPerson) result.contactPerson = cleanPerson;
      } else if (
        typeStr.includes('contactpoint') &&
        typeof node.name === 'string' &&
        !result.contactPerson
      ) {
        const cleanPerson = this.sanitizeContactPerson(node.name);
        if (cleanPerson) result.contactPerson = cleanPerson;
      }
      if (node.founder && typeof node.founder === 'object') visitNode(node.founder);
      if (node.contactPoint) visitNode(node.contactPoint);
      if (node.employee) visitNode(node.employee);

      if (node.address && typeof node.address === 'object') {
        const a = node.address;
        const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode, a.addressCountry]
          .map((p) => (typeof p === 'string' ? p.trim() : typeof p === 'object' && p?.name ? String(p.name).trim() : ''))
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
   * Extracts relevant same-domain contact/about/team/impressum subpage links from HTML
   */
  public static extractContactSubpageLinks(html: string, rootUrl: string): string[] {
    if (!html || typeof html !== 'string') return [];
    const rootParsed = new URL(rootUrl);
    const links: string[] = [];
    const regex = /href=["']([^"'#\s]+)["']/gi;
    let match: RegExpExecArray | null;

    const keywords = ['contact', 'impressum', 'about', 'team', 'leadership', 'reach', 'staff', 'office'];

    while ((match = regex.exec(html)) !== null) {
      const href = match[1];
      try {
        const absoluteUrl = new URL(href, rootUrl);
        if (absoluteUrl.hostname.toLowerCase() === rootParsed.hostname.toLowerCase()) {
          const pathLower = absoluteUrl.pathname.toLowerCase();
          if (keywords.some((kw) => pathLower.includes(kw))) {
            const clean = absoluteUrl.toString();
            if (!links.includes(clean) && clean !== rootUrl) {
              links.push(clean);
            }
          }
        }
      } catch {}
    }

    // Prioritize /contact & /impressum before /about & /team
    return links.sort((a, b) => {
      const score = (u: string) => (/contact|impressum/i.test(u) ? 0 : /about/i.test(u) ? 1 : 2);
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
      const m = url.match(/instagram\.com\/(?:@)?([a-zA-Z0-9._]{2,30})/i);
      if (m?.[1]) addCandidate(m[1], 'json-ld', 'JSON-LD sameAs');
    }

    // 2. <link rel="me" href="...instagram.com/...">
    const relMeRegex = /<link[^>]+rel=["'][^"']*\bme\b[^"']*["'][^>]+href=["'](?:https?:)?\/\/(?:www\.)?instagram\.com\/(?:@)?([a-zA-Z0-9._]{2,30})[^"']*["']/gi;
    let mRel: RegExpExecArray | null;
    while ((mRel = relMeRegex.exec(html)) !== null) {
      if (mRel[1]) addCandidate(mRel[1], 'rel-me', 'link rel=me');
    }

    // 3. Anchor tags with href, aria-label, title, or inner text
    const anchorRegex = /<a\b([^>]*href=["'](?:https?:)?\/\/(?:www\.)?instagram\.com\/(?:@)?([a-zA-Z0-9._]{2,30})(?:\/|\?[^"']*|#[^"']*)?["'][^>]*)>([\s\S]*?)<\/a>/gi;
    let mAnchor: RegExpExecArray | null;
    while ((mAnchor = anchorRegex.exec(html)) !== null) {
      const attrs = mAnchor[1] || '';
      const handle = mAnchor[2];
      const inner = mAnchor[3] || '';
      const ariaMatch = attrs.match(/(?:aria-label|title)=["']([^"']+)["']/i);
      const context = `${ariaMatch?.[1] || ''} ${inner}`.trim();
      if (handle) addCandidate(handle, 'anchor', context);
    }

    // 4. Fallback bare/quoted instagram.com/<handle> URL patterns in HTML
    const regex = /(?:href=["'])?(?:https?:)?\/\/(?:www\.)?instagram\.com\/(?:@)?([a-zA-Z0-9._]{2,30})(?:\/?\?[^"'\s<>]*|\/?["'/\s?#])/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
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

  /**
   * Parses authentic public email from mailto: links or visible text patterns in HTML
   */
  public static parseEmailFromHtml(html: string): string | undefined {
    if (!html || typeof html !== 'string') return undefined;

    // 1. Check mailto links first (highest fidelity)
    const mailtoRegex = /href=["']mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})["'?]/gi;
    let match: RegExpExecArray | null;

    while ((match = mailtoRegex.exec(html)) !== null) {
      const email = match[1]?.trim().toLowerCase();
      if (!email) continue;
      if (this.isInvalidOrPlaceholderEmail(email)) continue;
      return email;
    }

    // 2. Fallback: scan for visible email patterns in text (strip tags/scripts first to avoid asset filenames)
    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    const textEmailRegex = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
    const matches = visibleText.match(textEmailRegex);
    if (matches) {
      for (const m of matches) {
        const clean = m.toLowerCase().trim();
        if (!this.isInvalidOrPlaceholderEmail(clean)) {
          return clean;
        }
      }
    }

    return undefined;
  }

  private static isInvalidOrPlaceholderEmail(email: string): boolean {
    if (
      email.includes('example.com') ||
      email.includes('wixpress.com') ||
      email.includes('sentry.io') ||
      email.includes('domain.com') ||
      email.includes('yourname') ||
      email.includes('email.com') ||
      email.endsWith('.png') ||
      email.endsWith('.jpg') ||
      email.endsWith('.jpeg') ||
      email.endsWith('.svg') ||
      email.endsWith('.webp') ||
      email.endsWith('.js') ||
      email.endsWith('.css')
    ) {
      return true;
    }
    return false;
  }

  /**
   * Parses authentic public phone from tel: links or visible text patterns in HTML
   */
  public static parsePhoneFromHtml(html: string): string | undefined {
    if (!html || typeof html !== 'string') return undefined;

    // 1. Check tel: links first (highest fidelity)
    const telRegex = /href=["']tel:([+0-9\s().-]{7,25})["']/gi;
    let match: RegExpExecArray | null;

    while ((match = telRegex.exec(html)) !== null) {
      const phone = match[1]?.trim();
      if (!phone) continue;
      const digitsOnly = phone.replace(/\D/g, '');
      if (digitsOnly.length >= 7 && digitsOnly.length <= 15 && (/[\s().-]/.test(phone) || phone.startsWith('+'))) {
        return phone;
      }
    }

    // 2. Fallback: scan for formatted phone patterns in visible text
    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');
    const visiblePhoneRegex = /(?:\+?[1-9]\d{0,2}[-.\s]?)?(?:\(\d{2,4}\)|\d{2,4})[-.\s]\d{3,4}[-.\s]\d{3,4}/g;
    const matches = visibleText.match(visiblePhoneRegex);
    if (matches) {
      for (const m of matches) {
        const clean = m.trim();
        const digits = clean.replace(/\D/g, '');
        if (digits.length >= 10 && digits.length <= 15) {
          return clean;
        }
      }
    }

    return undefined;
  }

  private static sanitizeContactPerson(raw: string): string | undefined {
    const clean = raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length < 4 || clean.length > 60) return undefined;
    if (GENERIC_NON_PERSON_PHRASES.has(clean.toLowerCase())) return undefined;
    if (/\b(foundation|inc|llc|ltd|corp|company|group|partners|labs|gmbh|agency|studio|support|service|sales|office|team|contact)\b/i.test(clean)) return undefined;
    if (/[0-9@/:]/.test(clean)) return undefined;
    const words = clean.split(' ');
    if (words.length < 2 || words.length > 5) return undefined;
    return clean;
  }

  /**
   * Extracts publicly listed contact person names from explicit labeled fields in visible HTML.
   */
  public static parseContactPersonFromHtml(html: string): string | undefined {
    if (!html || typeof html !== 'string') return undefined;
    const visibleText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, '\n');

    const labelPatterns = [
      /(?:Contact Person|Point of Contact|Media Contact|Press Contact|Managing Director|Chief Executive Officer|Founder|Co-Founder)\s*[:\-][ \t]*([A-Z][a-zA-Z'.-]+(?:[ \t]+[A-Z][a-zA-Z'.-]+){1,3})/g
    ];

    for (const pattern of labelPatterns) {
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(visibleText)) !== null) {
        if (m[1]) {
          const valid = this.sanitizeContactPerson(m[1]);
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
      const cleaned = addressTagMatch[1]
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
