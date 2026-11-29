/**
 * Official Website & Organization Resolution Service
 *
 * Resolves and validates official business websites for leads using:
 * 1. Rich Wikidata entity graph resolution (wbgetentities + SPARQL across P856, P108, P1416, ^P112, ^P169, ^P488, ^P127)
 * 2. Wikidata wbsearchentities company resolution when leads have companyName but no QID website
 * 3. Wikipedia API sitelink / search external-links extraction
 * 4. Configured search providers (Serper, Tavily, Google CSE, Bing) with public DuckDuckGo HTML fallback
 * 5. Strict official domain validation (rejecting social networks, wikis, aggregators, directories, and SSRF targets)
 */

import { isOfficialBusinessWebsiteUrl } from '../services/leadNormalizer';

export interface RichWikidataEntityInfo {
  website?: string;
  candidateWebsites: string[];
  instagram?: string;
  instagramFromEmployer?: boolean;
  instagramFollowers?: number;
  instagramFollowersSource?: string;
  instagramFollowersRetrievedAt?: string;
  email?: string;
  phone?: string;
  companyName?: string;
  enwikiTitle?: string;
  socialUrls: string[];
  sourceDetails: string[];
}

export interface DiscoveredWebsiteResult {
  website: string;
  source: string;
  verifiedReachable: boolean;
}

const WIKIDATA_UA =
  'LinkedInLeadFinder/1.0 (https://github.com/sohamkharat481-jpg/LinkedIn-Tool; contact@example.com)';

const RESERVED_IG = new Set([
  'p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'developer', 'legal',
  'about', 'directory', 'channel', 'tv', 'tags', 'login', 'share', 'sharer', 'help',
  'privacy', 'terms', 'api', 'graphql', 'create', 'direct', 'static', 'v1', 'v2',
  'intent', 'embed', 'oauth', '_next'
]);

function cleanInstagramHandle(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const clean = raw.trim().replace(/^@/, '');
  if (/^[a-zA-Z0-9._]{2,30}$/.test(clean) && !RESERVED_IG.has(clean.toLowerCase())) {
    return clean;
  }
  return undefined;
}

export function normalizeCleanUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/^(utm_|fbclid|gclid|ref|mc_cid|mc_eid)/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractSignificantTokens(text?: string): string[] {
  if (!text) return [];
  const stop = new Set([
    'the', 'and', 'for', 'inc', 'llc', 'ltd', 'corp', 'corporation', 'group',
    'company', 'co', 'partners', 'ventures', 'capital', 'global', 'international',
    'holdings', 'solutions', 'services', 'consulting', 'technologies', 'labs'
  ]);
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stop.has(t));
}

function scoreWebsiteCandidateForTarget(
  url: string,
  targetName?: string,
  companyName?: string
): number {
  let score = 0;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    const companyTokens = extractSignificantTokens(companyName);
    const personTokens = extractSignificantTokens(targetName);

    for (const tok of companyTokens) {
      if (host.includes(tok)) score += 45;
    }
    for (const tok of personTokens) {
      if (host.includes(tok)) score += 25;
    }

    // Strongly prefer clean root/home URLs over deep news/press paths
    if (!path || path === '') {
      score += 20;
    } else if (path.split('/').filter(Boolean).length === 1) {
      score += 8;
    } else if (/\/\d{4}\//.test(path) || path.length > 50) {
      score -= 25;
    }

    if (parsed.protocol === 'https:') score += 5;
  } catch {
    return -100;
  }
  return score;
}

function pickBestOfficialWebsite(
  candidates: string[],
  fullName?: string,
  companyName?: string
): string | undefined {
  const validUnique = Array.from(
    new Set(
      candidates
        .map((c) => normalizeCleanUrl(c))
        .filter((u): u is string => Boolean(u && isOfficialBusinessWebsiteUrl(u)))
    )
  );
  if (validUnique.length === 0) return undefined;

  validUnique.sort(
    (a, b) =>
      scoreWebsiteCandidateForTarget(b, fullName, companyName) -
      scoreWebsiteCandidateForTarget(a, fullName, companyName)
  );
  return validUnique[0];
}

function extractClaimStrings(entity: any, prop: string): string[] {
  const claims = entity?.claims?.[prop];
  if (!Array.isArray(claims)) return [];
  const ranked = [...claims].sort((a, b) => {
    const rankScore = (r?: string) => (r === 'preferred' ? 0 : r === 'normal' ? 1 : 2);
    return rankScore(a?.rank) - rankScore(b?.rank);
  });
  const out: string[] = [];
  for (const c of ranked) {
    if (c?.rank === 'deprecated') continue;
    const val = c?.mainsnak?.datavalue?.value;
    if (typeof val === 'string' && val.trim()) {
      out.push(val.trim());
    }
  }
  return out;
}

function extractClaimEntityIds(entity: any, prop: string): string[] {
  const claims = entity?.claims?.[prop];
  if (!Array.isArray(claims)) return [];
  const ranked = [...claims].sort((a, b) => {
    const rankScore = (r?: string) => (r === 'preferred' ? 0 : r === 'normal' ? 1 : 2);
    return rankScore(a?.rank) - rankScore(b?.rank);
  });
  const out: string[] = [];
  for (const c of ranked) {
    if (c?.rank === 'deprecated') continue;
    const id = c?.mainsnak?.datavalue?.value?.id;
    if (typeof id === 'string' && /^Q\d+$/i.test(id)) {
      out.push(id.toUpperCase());
    }
  }
  return out;
}

function extractInstagramFollowerClaim(
  entity: any,
  expectedInstagramHandle?: string
): { count: number; source: string; retrievedAt?: string } | undefined {
  const claims = entity?.claims?.P8687;
  if (!Array.isArray(claims)) return undefined;

  const ranked = [...claims].sort((a, b) => {
    const rankScore = (r?: string) => (r === 'preferred' ? 0 : r === 'normal' ? 1 : 2);
    return rankScore(a?.rank) - rankScore(b?.rank);
  });

  for (const c of ranked) {
    if (c?.rank === 'deprecated') continue;
    const rawAmount = c?.mainsnak?.datavalue?.value?.amount;
    const numericCount = rawAmount !== undefined ? Math.round(Math.abs(Number(rawAmount))) : NaN;
    if (!Number.isFinite(numericCount) || numericCount < 0) continue;

    const qualifiers = c?.qualifiers || {};
    const qP2003: any[] = Array.isArray(qualifiers.P2003) ? qualifiers.P2003 : [];
    const qP553: any[] = Array.isArray(qualifiers.P553) ? qualifiers.P553 : [];
    const qP6552: any[] = Array.isArray(qualifiers.P6552) ? qualifiers.P6552 : [];

    const hasInstagramServiceQualifier = [...qP553, ...qP6552].some(
      (q) => String(q?.datavalue?.value?.id || '').toUpperCase() === 'Q209330'
    );
    const hasMatchingHandleQualifier = qP2003.some((q) => {
      const h = String(q?.datavalue?.value || '').trim().replace(/^@/, '').toLowerCase();
      return Boolean(h) && (!expectedInstagramHandle || h === expectedInstagramHandle.toLowerCase());
    });

    if (!hasInstagramServiceQualifier && !hasMatchingHandleQualifier) {
      continue;
    }

    const qTime = qualifiers.P585?.[0]?.datavalue?.value?.time;
    let retrievedAt: string | undefined;
    if (typeof qTime === 'string') {
      const isoMatch = qTime.match(/\+?(\d{4}-\d{2}-\d{2})/);
      if (isoMatch) {
        const parsed = new Date(isoMatch[1]);
        if (!Number.isNaN(parsed.getTime())) retrievedAt = parsed.toISOString();
      }
    }

    return {
      count: numericCount,
      source: 'Wikidata (P8687)',
      retrievedAt
    };
  }
  return undefined;
}

export class WebsiteDiscoveryService {
  /**
   * Fetches rich Wikidata claims & Wikipedia sitelinks via wbgetentities + multi-predicate SPARQL.
   */
  static async queryWikidataRich(
    qid: string,
    target: { fullName?: string; companyName?: string } = {}
  ): Promise<RichWikidataEntityInfo | null> {
    const cleanQid = qid.toUpperCase();
    const candidateWebsites: string[] = [];
    const socialUrls: string[] = [];
    const sourceDetails: string[] = [];
    let personInsta: string | undefined;
    let employerInsta: string | undefined;
    let instagramFollowerInfo: { count: number; source: string; retrievedAt?: string } | undefined;
    let email: string | undefined;
    let phone: string | undefined;
    let resolvedCompanyName = target.companyName;
    let enwikiTitle: string | undefined;
    const orgQids = new Set<string>();

    // Step 1: Fast Wikidata wbgetentities API for direct claims & sitelinks
    const entity = await this.fetchWikidataEntities([cleanQid]).then((m) => m.get(cleanQid));
    if (entity) {
      enwikiTitle = entity?.sitelinks?.enwiki?.title;
      const entityLabel = entity?.labels?.en?.value;
      const instanceOf = extractClaimEntityIds(entity, 'P31');
      const isHuman = instanceOf.includes('Q5');
      if (!isHuman && !resolvedCompanyName && entityLabel) {
        resolvedCompanyName = entityLabel;
      }

      for (const w of extractClaimStrings(entity, 'P856')) {
        if (isOfficialBusinessWebsiteUrl(w)) {
          candidateWebsites.push(w);
          sourceDetails.push(`Wikidata ${cleanQid} P856`);
        } else {
          socialUrls.push(w);
        }
      }
      for (const ig of extractClaimStrings(entity, 'P2003')) {
        const clean = cleanInstagramHandle(ig);
        if (clean && !personInsta) {
          personInsta = clean;
          sourceDetails.push(`Wikidata ${cleanQid} P2003`);
        }
      }
      if (personInsta) {
        instagramFollowerInfo = extractInstagramFollowerClaim(entity, personInsta);
      }
      for (const em of extractClaimStrings(entity, 'P968')) {
        const cleanEm = em.replace(/^mailto:/i, '').trim().toLowerCase();
        if (cleanEm.includes('@') && !email) email = cleanEm;
      }
      for (const ph of extractClaimStrings(entity, 'P1329')) {
        if (ph.replace(/\D/g, '').length >= 7 && !phone) phone = ph.trim();
      }

      for (const orgId of [
        ...extractClaimEntityIds(entity, 'P108'),
        ...extractClaimEntityIds(entity, 'P1416')
      ]) {
        orgQids.add(orgId);
      }
    }

    // Step 2: Multi-predicate SPARQL (reverse founded ^P112, CEO ^P169, chair ^P488, owner ^P127, plus P108/P1416)
    const sparql = `
      SELECT DISTINCT ?org ?orgLabel ?website ?orgWebsite ?instagram ?orgInstagram ?email ?orgEmail ?phone ?orgPhone WHERE {
        { wd:${cleanQid} wdt:P856 ?website . }
        UNION { wd:${cleanQid} wdt:P2003 ?instagram . }
        UNION { wd:${cleanQid} wdt:P968 ?email . }
        UNION { wd:${cleanQid} wdt:P1329 ?phone . }
        UNION {
          { wd:${cleanQid} wdt:P108 ?org . }
          UNION { wd:${cleanQid} wdt:P1416 ?org . }
          UNION { ?org wdt:P112 wd:${cleanQid} . }
          UNION { ?org wdt:P169 wd:${cleanQid} . }
          UNION { ?org wdt:P488 wd:${cleanQid} . }
          UNION { ?org wdt:P127 wd:${cleanQid} . }
          OPTIONAL { ?org wdt:P856 ?orgWebsite . }
          OPTIONAL { ?org wdt:P2003 ?orgInstagram . }
          OPTIONAL { ?org wdt:P968 ?orgEmail . }
          OPTIONAL { ?org wdt:P1329 ?orgPhone . }
          OPTIONAL { ?org rdfs:label ?orgLabel . FILTER(LANG(?orgLabel) = "en") }
        }
      } LIMIT 25
    `;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(
        `https://query.wikidata.org/sparql?query=${encodeURIComponent(sparql)}&format=json`,
        {
          headers: {
            Accept: 'application/sparql-results+json',
            'User-Agent': WIKIDATA_UA
          },
          signal: controller.signal
        }
      );
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        for (const b of data?.results?.bindings || []) {
          const orgUri = b?.org?.value;
          const matchedQid = typeof orgUri === 'string' ? orgUri.split('/').pop() : undefined;
          if (matchedQid && /^Q\d+$/i.test(matchedQid)) orgQids.add(matchedQid.toUpperCase());
          if (!resolvedCompanyName && b?.orgLabel?.value && !/^Q\d+$/i.test(b.orgLabel.value)) {
            resolvedCompanyName = b.orgLabel.value.trim();
          }
          for (const w of [b?.website?.value, b?.orgWebsite?.value]) {
            if (typeof w === 'string' && isOfficialBusinessWebsiteUrl(w)) {
              candidateWebsites.push(w);
              sourceDetails.push(`Wikidata SPARQL (${matchedQid || cleanQid})`);
            }
          }
          if (!personInsta) {
            const pIg = cleanInstagramHandle(b?.instagram?.value);
            if (pIg) personInsta = pIg;
          }
          if (!employerInsta) {
            const oIg = cleanInstagramHandle(b?.orgInstagram?.value);
            if (oIg) {
              employerInsta = oIg;
              sourceDetails.push(`Wikidata Org P2003 (${matchedQid || 'org'})`);
            }
          }
          for (const em of [b?.email?.value, b?.orgEmail?.value]) {
            if (typeof em === 'string' && !email) {
              const cleanEm = em.replace(/^mailto:/i, '').trim().toLowerCase();
              if (cleanEm.includes('@')) email = cleanEm;
            }
          }
          for (const ph of [b?.phone?.value, b?.orgPhone?.value]) {
            if (typeof ph === 'string' && !phone && ph.replace(/\D/g, '').length >= 7) {
              phone = ph.trim();
            }
          }
        }
      }
    } catch {
      // Fall through cleanly; wbgetentities data above is still preserved
    }

    // Step 3: Batch-fetch linked org entities via wbgetentities when we need website/IG/company sitelink
    if (orgQids.size > 0 && (candidateWebsites.length === 0 || (!personInsta && !employerInsta) || !enwikiTitle)) {
      const orgMap = await this.fetchWikidataEntities(Array.from(orgQids).slice(0, 6));
      for (const [orgId, orgEnt] of orgMap.entries()) {
        const orgLabel = orgEnt?.labels?.en?.value;
        if (!resolvedCompanyName && orgLabel) resolvedCompanyName = orgLabel;
        if (!enwikiTitle && orgEnt?.sitelinks?.enwiki?.title) {
          enwikiTitle = orgEnt.sitelinks.enwiki.title;
        }
        for (const w of extractClaimStrings(orgEnt, 'P856')) {
          if (isOfficialBusinessWebsiteUrl(w)) {
            candidateWebsites.push(w);
            sourceDetails.push(`Wikidata Employer ${orgId} P856`);
          }
        }
        if (!employerInsta) {
          for (const ig of extractClaimStrings(orgEnt, 'P2003')) {
            const clean = cleanInstagramHandle(ig);
            if (clean) {
              employerInsta = clean;
              sourceDetails.push(`Wikidata Employer ${orgId} P2003`);
              if (!instagramFollowerInfo) {
                instagramFollowerInfo = extractInstagramFollowerClaim(orgEnt, clean);
              }
              break;
            }
          }
        }
        if (!email) {
          for (const em of extractClaimStrings(orgEnt, 'P968')) {
            const cleanEm = em.replace(/^mailto:/i, '').trim().toLowerCase();
            if (cleanEm.includes('@')) {
              email = cleanEm;
              break;
            }
          }
        }
        if (!phone) {
          for (const ph of extractClaimStrings(orgEnt, 'P1329')) {
            if (ph.replace(/\D/g, '').length >= 7) {
              phone = ph.trim();
              break;
            }
          }
        }
      }
    }

    const bestWebsite = pickBestOfficialWebsite(
      candidateWebsites,
      target.fullName,
      resolvedCompanyName
    );

    if (!bestWebsite && !personInsta && !employerInsta && !email && !phone && !enwikiTitle && !resolvedCompanyName) {
      return null;
    }

    return {
      website: bestWebsite,
      candidateWebsites: Array.from(new Set(candidateWebsites)),
      instagram: personInsta || employerInsta,
      instagramFromEmployer: !personInsta && Boolean(employerInsta),
      instagramFollowers: instagramFollowerInfo?.count,
      instagramFollowersSource: instagramFollowerInfo?.source,
      instagramFollowersRetrievedAt: instagramFollowerInfo?.retrievedAt,
      email,
      phone,
      companyName: resolvedCompanyName,
      enwikiTitle,
      socialUrls: Array.from(new Set(socialUrls)),
      sourceDetails
    };
  }

  private static async fetchWikidataEntities(qids: string[]): Promise<Map<string, any>> {
    const out = new Map<string, any>();
    if (qids.length === 0) return out;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(
        qids.join('|')
      )}&props=claims|sitelinks|labels&languages=en&format=json`;
      const res = await fetch(url, {
        headers: { 'User-Agent': WIKIDATA_UA, Accept: 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return out;
      const data = await res.json();
      for (const [id, ent] of Object.entries<any>(data?.entities || {})) {
        if (ent && !(ent as any).missing) {
          out.set(id.toUpperCase(), ent);
        }
      }
    } catch {
      clearTimeout(timer);
    }
    return out;
  }

  /**
   * Searches Wikidata entities by companyName (or fullName) when a lead lacks a website/QID match.
   */
  static async searchWikidataCompanyInfo(
    companyName: string
  ): Promise<{ website?: string; instagram?: string; email?: string; phone?: string; enwikiTitle?: string } | null> {
    const trimmed = companyName?.trim();
    if (!trimmed || trimmed.length < 2) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const searchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(
        trimmed
      )}&language=en&limit=5&format=json`;
      const res = await fetch(searchUrl, {
        headers: { 'User-Agent': WIKIDATA_UA, Accept: 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return null;

      const data = await res.json();
      const hits: any[] = data?.search || [];
      const companyTokens = extractSignificantTokens(trimmed);
      const qids = hits
        .filter((h) => {
          const label = String(h?.label || '').toLowerCase();
          return companyTokens.length === 0 || companyTokens.some((t) => label.includes(t));
        })
        .map((h) => String(h.id))
        .filter((id) => /^Q\d+$/i.test(id))
        .slice(0, 4);

      if (qids.length === 0) return null;
      const entities = await this.fetchWikidataEntities(qids);

      for (const qid of qids) {
        const ent = entities.get(qid.toUpperCase());
        if (!ent) continue;
        // Skip human entities when specifically looking for company info
        const p31 = extractClaimEntityIds(ent, 'P31');
        if (p31.includes('Q5')) continue;

        const websites = extractClaimStrings(ent, 'P856').filter((w) =>
          isOfficialBusinessWebsiteUrl(w)
        );
        const instagrams = extractClaimStrings(ent, 'P2003')
          .map((i) => cleanInstagramHandle(i))
          .filter((i): i is string => Boolean(i));
        const emails = extractClaimStrings(ent, 'P968')
          .map((e) => e.replace(/^mailto:/i, '').trim().toLowerCase())
          .filter((e) => e.includes('@'));
        const phones = extractClaimStrings(ent, 'P1329').filter(
          (p) => p.replace(/\D/g, '').length >= 7
        );
        const enwikiTitle = ent?.sitelinks?.enwiki?.title;

        if (websites.length > 0 || instagrams.length > 0 || emails.length > 0 || phones.length > 0 || enwikiTitle) {
          return {
            website: pickBestOfficialWebsite(websites, undefined, trimmed),
            instagram: instagrams[0],
            email: emails[0],
            phone: phones[0],
            enwikiTitle
          };
        }
      }
      return null;
    } catch {
      clearTimeout(timer);
      return null;
    }
  }

  /**
   * Resolves an official website from Wikipedia external links for a known title or query.
   */
  static async resolveWebsiteFromWikipedia(
    titleOrQuery: string,
    target: { fullName?: string; companyName?: string } = {},
    isExactTitle = true
  ): Promise<string | undefined> {
    const queryText = titleOrQuery?.trim();
    if (!queryText) return undefined;

    try {
      let pageTitle = isExactTitle ? queryText : undefined;

      if (!pageTitle) {
        const searchCtrl = new AbortController();
        const searchTimer = setTimeout(() => searchCtrl.abort(), 3500);
        try {
          const searchRes = await fetch(
            `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
              queryText
            )}&srlimit=3&format=json`,
            { headers: { 'User-Agent': WIKIDATA_UA }, signal: searchCtrl.signal }
          );
          clearTimeout(searchTimer);
          if (searchRes.ok) {
            const searchJson = await searchRes.json();
            pageTitle = searchJson?.query?.search?.[0]?.title;
          }
        } catch {
          clearTimeout(searchTimer);
        }
      }

      if (!pageTitle) return undefined;

      const extCtrl = new AbortController();
      const extTimer = setTimeout(() => extCtrl.abort(), 3500);
      const extRes = await fetch(
        `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(
          pageTitle
        )}&prop=extlinks&ellimit=40&format=json`,
        { headers: { 'User-Agent': WIKIDATA_UA }, signal: extCtrl.signal }
      );
      clearTimeout(extTimer);
      if (!extRes.ok) return undefined;

      const extJson = await extRes.json();
      const pages = extJson?.query?.pages || {};
      const urls: string[] = [];
      for (const page of Object.values<any>(pages)) {
        for (const link of page?.extlinks || []) {
          const raw = link?.url || link?.['*'];
          if (typeof raw === 'string' && isOfficialBusinessWebsiteUrl(raw)) {
            urls.push(raw);
          }
        }
      }

      const relevantTokens = [
        ...extractSignificantTokens(target.companyName),
        ...extractSignificantTokens(target.fullName)
      ];
      // Require strong domain token match when pulling from Wikipedia extlinks so random citations are never picked
      const matchingUrls = urls.filter((u) => {
        try {
          const host = new URL(u).hostname.toLowerCase().replace(/^www\./, '');
          return relevantTokens.some((tok) => host.includes(tok));
        } catch {
          return false;
        }
      });

      return pickBestOfficialWebsite(matchingUrls, target.fullName, target.companyName);
    } catch {
      return undefined;
    }
  }

  /**
   * Resolves an official business website using configured search providers
   * (Serper, Tavily, Google CSE, Bing) or public search endpoints (Wikidata/Wikipedia/DuckDuckGo),
   * strictly validating domain eligibility and live HTTP reachability before accepting.
   */
  static async discoverOfficialWebsite(target: {
    fullName: string;
    companyName?: string;
    enwikiTitle?: string;
  }): Promise<DiscoveredWebsiteResult | null> {
    const searchSubject = (target.companyName || target.fullName || '').trim();
    if (!searchSubject) return null;

    const candidates: Array<{ url: string; source: string }> = [];

    // 1. Wikipedia exact sitelink or Wikipedia search external links
    if (target.enwikiTitle) {
      const wikiUrl = await this.resolveWebsiteFromWikipedia(target.enwikiTitle, target, true);
      if (wikiUrl) candidates.push({ url: wikiUrl, source: 'Wikipedia Official External Link' });
    }
    if (target.companyName && candidates.length === 0) {
      const wdCompany = await this.searchWikidataCompanyInfo(target.companyName);
      if (wdCompany?.website) {
        candidates.push({ url: wdCompany.website, source: 'Wikidata Organization (P856)' });
      } else if (wdCompany?.enwikiTitle) {
        const wikiCoUrl = await this.resolveWebsiteFromWikipedia(wdCompany.enwikiTitle, target, true);
        if (wikiCoUrl) candidates.push({ url: wikiCoUrl, source: 'Wikipedia Company External Link' });
      }
    }

    // 2. Configured commercial search APIs (if env keys are set)
    if (candidates.length === 0) {
      const query = `${searchSubject} official website`;
      const apiResults = await this.queryConfiguredSearchProviders(query);
      for (const r of apiResults) {
        if (isOfficialBusinessWebsiteUrl(r.url)) {
          candidates.push(r);
        }
      }
    }

    // 3. Wikipedia search fallback + public DuckDuckGo HTML fallback when no paid search API configured
    if (candidates.length === 0) {
      const wikiSearchUrl = await this.resolveWebsiteFromWikipedia(searchSubject, target, false);
      if (wikiSearchUrl) {
        candidates.push({ url: wikiSearchUrl, source: 'Wikipedia Search External Link' });
      }
    }

    if (candidates.length === 0) {
      const ddgResults = await this.queryDuckDuckGoHtml(`${searchSubject} official website`);
      for (const r of ddgResults) {
        if (isOfficialBusinessWebsiteUrl(r)) {
          candidates.push({ url: r, source: 'Public Web Search' });
        }
      }
    }

    // Rank candidates and verify live reachability before persisting
    const deduped = Array.from(
      new Map(
        candidates
          .map((c) => ({ url: normalizeCleanUrl(c.url), source: c.source }))
          .filter((c): c is { url: string; source: string } => Boolean(c.url && isOfficialBusinessWebsiteUrl(c.url)))
          .map((c) => [c.url, c])
      ).values()
    );

    deduped.sort(
      (a, b) =>
        scoreWebsiteCandidateForTarget(b.url, target.fullName, target.companyName) -
        scoreWebsiteCandidateForTarget(a.url, target.fullName, target.companyName)
    );

    const structuredSources = new Set([
      'Wikipedia Official External Link',
      'Wikidata Organization (P856)',
      'Wikipedia Company External Link',
      'Wikipedia Search External Link'
    ]);

    for (const candidate of deduped.slice(0, 4)) {
      const rootOrigin = (() => {
        try {
          const p = new URL(candidate.url);
          return `${p.protocol}//${p.host}/`;
        } catch {
          return candidate.url;
        }
      })();
      const urlToVerify =
        scoreWebsiteCandidateForTarget(rootOrigin, target.fullName, target.companyName) >=
        scoreWebsiteCandidateForTarget(candidate.url, target.fullName, target.companyName)
          ? rootOrigin
          : candidate.url;

      const probe = await this.verifyLiveWebsiteReachable(urlToVerify);
      if (!probe.reachable) continue;

      if (
        !structuredSources.has(candidate.source) &&
        !this.isCredibleSearchMatch(urlToVerify, probe.title, target)
      ) {
        continue;
      }

      return {
        website: urlToVerify,
        source: candidate.source,
        verifiedReachable: true
      };
    }

    return null;
  }

  /**
   * Prevents unrelated web search results (e.g. DuckDuckGo fuzzy hits on synthetic/generic names)
   * from being persisted as an official business website unless the host or <title> corroborates the lead.
   */
  public static isCredibleSearchMatch(
    url: string,
    pageTitle: string,
    target: { fullName?: string; companyName?: string }
  ): boolean {
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const hostRoot = host.split('.').slice(0, -1).join('');
      const titleLower = (pageTitle || '').toLowerCase();

      const genericSearchNoise = new Set([
        'web', 'app', 'net', 'pro', 'one', 'new', 'hub', 'lab', 'unknown',
        'entity', 'without', 'links', 'none', 'test', 'demo', 'sample', 'advisory',
        'digital', 'media', 'agency', 'studio', 'tech'
      ]);

      const buildDistinctiveTokens = (input?: string) =>
        extractSignificantTokens(input).filter((t) => t.length >= 3 && !genericSearchNoise.has(t));

      const companyTokens = buildDistinctiveTokens(target.companyName);
      const personTokens = buildDistinctiveTokens(target.fullName);
      const subjectTokens = companyTokens.length > 0 ? companyTokens : personTokens;
      if (subjectTokens.length === 0) return false;

      const slug = (target.companyName || target.fullName || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');

      // Exact brand slug match in domain host (e.g. adityabirla in adityabirla.com)
      if (slug.length >= 5 && hostRoot.includes(slug)) {
        return true;
      }

      // Exact full company/person name in <title>
      const rawSubject = (target.companyName || target.fullName || '').trim().toLowerCase();
      if (rawSubject.length >= 5 && titleLower.includes(rawSubject)) {
        return true;
      }

      // All distinctive tokens appear in the host or in the page title
      if (
        subjectTokens.every((tok) => hostRoot.includes(tok)) ||
        (subjectTokens.length >= 2 && subjectTokens.every((tok) => titleLower.includes(tok)))
      ) {
        return true;
      }

      // Single strong distinctive token (>= 5 chars) matching domain root AND appearing in title
      if (
        subjectTokens.some((tok) => tok.length >= 5 && hostRoot.includes(tok) && titleLower.includes(tok))
      ) {
        return true;
      }

      return false;
    } catch {
      return false;
    }
  }

  private static async verifyLiveWebsiteReachable(
    url: string
  ): Promise<{ reachable: boolean; title: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml'
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return { reachable: false, title: '' };
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
        return { reachable: false, title: '' };
      }
      const chunk = (await res.text()).slice(0, 65536);
      const titleMatch = chunk.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() || '';
      return { reachable: true, title };
    } catch {
      clearTimeout(timer);
      return { reachable: false, title: '' };
    }
  }

  private static async queryConfiguredSearchProviders(
    query: string
  ): Promise<Array<{ url: string; source: string }>> {
    const results: Array<{ url: string; source: string }> = [];

    if (process.env.SERPER_API_KEY) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch('https://google.serper.dev/search', {
          method: 'POST',
          headers: {
            'X-API-KEY': process.env.SERPER_API_KEY,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ q: query, num: 5 }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          for (const item of data?.organic || []) {
            if (typeof item?.link === 'string') {
              results.push({ url: item.link, source: 'Serper Search' });
            }
          }
          if (results.length > 0) return results;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    if (process.env.TAVILY_API_KEY) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: process.env.TAVILY_API_KEY,
            query,
            max_results: 5
          }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          for (const item of data?.results || []) {
            if (typeof item?.url === 'string') {
              results.push({ url: item.url, source: 'Tavily Search' });
            }
          }
          if (results.length > 0) return results;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    if (process.env.GOOGLE_SEARCH_API_KEY && process.env.GOOGLE_SEARCH_CX) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(
          process.env.GOOGLE_SEARCH_API_KEY
        )}&cx=${encodeURIComponent(process.env.GOOGLE_SEARCH_CX)}&q=${encodeURIComponent(query)}&num=5`;
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          for (const item of data?.items || []) {
            if (typeof item?.link === 'string') {
              results.push({ url: item.link, source: 'Google Custom Search' });
            }
          }
          if (results.length > 0) return results;
        }
      } catch {
        clearTimeout(timer);
      }
    }

    if (process.env.BING_SEARCH_API_KEY) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch(
          `https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=5`,
          {
            headers: { 'Ocp-Apim-Subscription-Key': process.env.BING_SEARCH_API_KEY },
            signal: controller.signal
          }
        );
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          for (const item of data?.webPages?.value || []) {
            if (typeof item?.url === 'string') {
              results.push({ url: item.url, source: 'Bing Search' });
            }
          }
        }
      } catch {
        clearTimeout(timer);
      }
    }

    return results;
  }

  private static async queryDuckDuckGoHtml(query: string): Promise<string[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html'
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return [];
      const html = await res.text();
      if (/anomaly-modal|captcha/i.test(html)) return [];

      const urls: string[] = [];
      const regex = /href=["']([^"']+)["']/gi;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(html)) !== null) {
        const href = m[1];
        if (href.includes('uddg=')) {
          try {
            const parsed = new URL(href, 'https://duckduckgo.com');
            const target = parsed.searchParams.get('uddg');
            if (target && /^https?:\/\//i.test(target)) urls.push(target);
          } catch {}
        } else if (/^https?:\/\//i.test(href) && !href.includes('duckduckgo.com')) {
          urls.push(href);
        }
      }
      return Array.from(new Set(urls)).slice(0, 8);
    } catch {
      clearTimeout(timer);
      return [];
    }
  }
}
