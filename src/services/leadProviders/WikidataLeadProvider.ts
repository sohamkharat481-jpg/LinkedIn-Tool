import { LeadFilter, RawLead, SeniorityLevel } from '../../types';
import { LeadProvider } from './LeadProvider';
import { enrichRawLead } from '../b2bRelevanceService';
import { hasVerifiedContactEvidence, isOfficialBusinessWebsiteUrl } from '../leadNormalizer';

const SOURCE_NAME = 'Wikidata SPARQL Query Service';
const PRIMARY_TIMEOUT_MS = 15000;
const FALLBACK_TIMEOUT_MS = 10000;
const USER_AGENT = 'LinkedInLeadFinder/1.0 (https://github.com/sohamkharat481-jpg/LinkedIn-Tool; sohamkharat481@gmail.com)';

// Verified Wikidata QIDs for human occupations and leadership positions
export const OCCUPATION_MAP: Record<string, string[]> = {
  'consultant': ['wd:Q15978655'],
  'management consultant': ['wd:Q15978655'],
  'strategy consultant': ['wd:Q15978655'],
  'adviser': ['wd:Q15978655'],
  'advisor': ['wd:Q15978655'],
  'business coach': ['wd:Q105201291', 'wd:Q2790938', 'wd:Q26831130'],
  'executive coach': ['wd:Q105201291', 'wd:Q2790938', 'wd:Q26831130'],
  'coach': ['wd:Q105201291', 'wd:Q2790938', 'wd:Q26831130'],
  'life coach': ['wd:Q26831130'],
  'entrepreneur': ['wd:Q131524', 'wd:Q43845'],
  'founder': ['wd:Q4479442', 'wd:Q131524'],
  'company founder': ['wd:Q4479442', 'wd:Q131524'],
  'co-founder': ['wd:Q4479442', 'wd:Q131524'],
  'business owner': ['wd:Q131524', 'wd:Q43845'],
  'businessperson': ['wd:Q43845'],
  'ceo': ['wd:Q484876', 'wd:Q43845'],
  'chief executive officer': ['wd:Q484876', 'wd:Q43845'],
  'c-level': ['wd:Q484876', 'wd:Q43845', 'wd:Q1162163', 'wd:Q3455803'],
  'c-suite': ['wd:Q484876', 'wd:Q43845', 'wd:Q1162163', 'wd:Q3455803'],
  'executive': ['wd:Q484876', 'wd:Q43845', 'wd:Q1162163', 'wd:Q3455803'],
  'director': ['wd:Q1162163', 'wd:Q19940089', 'wd:Q3455803', 'wd:Q1622275'],
  'managing director': ['wd:Q19940089', 'wd:Q1162163', 'wd:Q3455803', 'wd:Q1622275'],
  'vp': ['wd:Q42178', 'wd:Q43845', 'wd:Q3455803'],
  'vp of sales': ['wd:Q64155861', 'wd:Q42178', 'wd:Q43845', 'wd:Q3455803'],
  'vice president': ['wd:Q42178', 'wd:Q43845', 'wd:Q3455803'],
  'manager': ['wd:Q2462658', 'wd:Q1622275'],
  'marketing manager': ['wd:Q88206817', 'wd:Q329439', 'wd:Q1622275'],
  'marketer': ['wd:Q88206817', 'wd:Q329439'],
  'clinical director': ['wd:Q1162163', 'wd:Q3455803'],
  'chief medical officer': ['wd:Q484876', 'wd:Q1162163', 'wd:Q3455803'],
  'software engineer': ['wd:Q5482740'],
  'developer': ['wd:Q5482740'],
  'engineer': ['wd:Q8162'],
  'it consultant': ['wd:Q15978655'],
  'sales': ['wd:Q64155861', 'wd:Q43845'],
  'senior': ['wd:Q1162163', 'wd:Q3455803', 'wd:Q1622275', 'wd:Q43845'],
  'dietitian': ['wd:Q1156829', 'wd:Q3329068'],
  'clinical dietitian': ['wd:Q1156829', 'wd:Q3329068'],
  'nutritionist': ['wd:Q3329068', 'wd:Q1156829'],
  'clinical nutritionist': ['wd:Q3329068', 'wd:Q1156829']
};

export const COUNTRY_MAP: Record<string, string> = {
  'united states': 'wd:Q30',
  'usa': 'wd:Q30',
  'us': 'wd:Q30',
  'united kingdom': 'wd:Q145',
  'uk': 'wd:Q145',
  'great britain': 'wd:Q145',
  'canada': 'wd:Q16',
  'germany': 'wd:Q183',
  'france': 'wd:Q142',
  'australia': 'wd:Q408',
  'india': 'wd:Q668',
  'singapore': 'wd:Q334',
  'united arab emirates': 'wd:Q878',
  'uae': 'wd:Q878',
  'brazil': 'wd:Q155',
  'netherlands': 'wd:Q55',
  'switzerland': 'wd:Q39',
  'spain': 'wd:Q29',
  'italy': 'wd:Q38',
  'japan': 'wd:Q17'
};

export class WikidataLeadProvider implements LeadProvider {
  readonly providerId = 'wikidata-b2b-provider';
  readonly providerName = 'Wikidata SPARQL Query Service';
  readonly isMock = false;

  async search(filters: LeadFilter): Promise<RawLead[]> {
    const primaryTitle = (filters.jobTitles && filters.jobTitles[0]) ? filters.jobTitles[0] : 'Consultant';

    // Attempt 1: Optimized primary query with subselect pattern
    try {
      const primaryQuery = this.buildOccupationQuery(filters, false);
      const leads = await this.executeSparqlQuery(primaryQuery, PRIMARY_TIMEOUT_MS, filters, primaryTitle, 1);
      if (leads.length > 0) {
        return leads;
      }
      console.warn('[Diagnostic] Wikidata primary query returned 0 leads. Attempting streamlined executive fallback...');
    } catch (primaryErr: any) {
      const isRetryable = primaryErr.isRetryable || primaryErr.name === 'AbortError' || primaryErr.status === 429 || (primaryErr.status >= 500 && primaryErr.status <= 504);
      if (!isRetryable) {
        throw primaryErr;
      }

      const retryAfterMs = primaryErr.retryAfterMs || 1500;
      console.warn(`[Diagnostic] Wikidata primary query failed (${primaryErr.message}). Waiting ${retryAfterMs}ms before fallback attempt...`);
      await new Promise(resolve => setTimeout(resolve, retryAfterMs));
    }

    // Attempt 2: Streamlined executive query with controlled backoff
    try {
      const fallbackQuery = this.buildOccupationQuery(filters, true);
      const fallbackLeads = await this.executeSparqlQuery(fallbackQuery, FALLBACK_TIMEOUT_MS, filters, primaryTitle, 2);
      return fallbackLeads;
    } catch (fallbackErr: any) {
      if (fallbackErr.name === 'AbortError') {
        throw new Error('Wikidata SPARQL query service timed out after retry. Please try again or narrow your search filters.');
      }
      throw fallbackErr;
    }
  }

  private async executeSparqlQuery(
    sparqlQuery: string,
    timeoutMs: number,
    filters: LeadFilter,
    primaryTitle: string,
    attempt: number
  ): Promise<RawLead[]> {
    const sparqlUrl = `https://query.wikidata.org/sparql?query=${encodeURIComponent(sparqlQuery)}&format=json`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const startTime = Date.now();

    try {
      const response = await fetch(sparqlUrl, {
        headers: {
          'Accept': 'application/sparql-results+json',
          'User-Agent': USER_AGENT
        },
        signal: controller.signal
      });

      clearTimeout(timeoutId);
      const durationMs = Date.now() - startTime;

      if (!response.ok) {
        const retryAfterHeader = response.headers.get('Retry-After');
        let retryAfterMs = 1500;
        if (retryAfterHeader) {
          const parsedSeconds = parseInt(retryAfterHeader, 10);
          if (!isNaN(parsedSeconds) && parsedSeconds > 0 && parsedSeconds <= 5) {
            retryAfterMs = parsedSeconds * 1000;
          }
        }

        const err: any = new Error(`Wikidata SPARQL query failed with HTTP ${response.status}`);
        err.status = response.status;
        err.retryAfterMs = retryAfterMs;
        err.isRetryable = response.status === 429 || (response.status >= 500 && response.status <= 504);
        console.error(`[Diagnostic] Wikidata HTTP Error ${response.status} in ${durationMs}ms (Attempt ${attempt})`);
        throw err;
      }

      const data = await response.json();
      const rawResultsCount = Array.isArray(data?.results?.bindings) ? data.results.bindings.length : 0;
      console.log(`[Diagnostic] Raw bindings received: ${rawResultsCount}`, JSON.stringify(data.results.bindings.slice(0, 2)));

      if (!data?.results?.bindings || !Array.isArray(data.results.bindings)) {
        console.warn(`[Diagnostic] Wikidata Search HTTP 200 in ${durationMs}ms (Attempt ${attempt}) | Raw bindings: 0 | Mapped unique leads: 0`);
        return [];
      }

      const bindings = data?.results?.bindings || [];
      await this.enrichBindingsWithEmployers(bindings);

      const seenUrls = new Set<string>();
      const leads: RawLead[] = [];

      const maxLeads = Math.min(Math.max(Number(filters.maxLeads) || 20, 1), 100);
      for (const binding of bindings) {
        if (leads.length >= maxLeads) break;
        const lead = this.toLead(binding, primaryTitle, filters);
        if (lead && !seenUrls.has(lead.profileUrl)) {
          seenUrls.add(lead.profileUrl);
          leads.push(lead);
        }
      }

      console.log(`[Diagnostic] Wikidata Search HTTP ${response.status} in ${durationMs}ms (Attempt ${attempt}) | Raw bindings: ${rawResultsCount} | Mapped unique leads: ${leads.length}`);
      return leads;
    } catch (e: any) {
      clearTimeout(timeoutId);
      const elapsedMs = Date.now() - startTime;
      if (e.name === 'AbortError') {
        console.error(`[Diagnostic] Wikidata Search Timeout after ${elapsedMs}ms (Attempt ${attempt}, Limit: ${timeoutMs}ms)`);
        const abortErr: any = new Error(`Wikidata SPARQL query service timed out after ${Math.round(elapsedMs / 1000)}s.`);
        abortErr.name = 'AbortError';
        abortErr.isRetryable = true;
        throw abortErr;
      }
      console.error(`[Diagnostic] Wikidata Search Error after ${elapsedMs}ms (Attempt ${attempt}):`, e.message || e);
      throw e;
    }
  }

  async testConnection(): Promise<void> {
    const query = 'SELECT ?item WHERE { ?item wdt:P31 wd:Q5 . } LIMIT 1';
    const sparqlUrl = `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}&format=json`;
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await fetch(sparqlUrl, {
        headers: {
          'Accept': 'application/sparql-results+json',
          'User-Agent': USER_AGENT
        },
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (!response.ok) throw new Error(`Wikidata connection test failed with HTTP ${response.status}`);
    } catch (err: any) {
      clearTimeout(timeoutId);
      throw new Error(err.name === 'AbortError' ? 'Wikidata connection test timed out.' : err.message);
    }
  }

  public resolveQidsForTitles(titles: string[]): string[] {
    const qidSet = new Set<string>();

    for (const raw of titles) {
      const norm = raw.toLowerCase().trim();
      const exactMatch = OCCUPATION_MAP[norm];
      if (exactMatch && exactMatch.length > 0) {
        exactMatch.forEach(q => qidSet.add(q));
        continue;
      }

      // Check partial keyword matching
      let matched = false;
      for (const [key, qids] of Object.entries(OCCUPATION_MAP)) {
        if (norm.includes(key) || key.includes(norm)) {
          qids.forEach(q => qidSet.add(q));
          matched = true;
        }
      }

      // Safe fallback for unmapped professional terms
      if (!matched) {
        qidSet.add('wd:Q15978655'); // Consultant
        qidSet.add('wd:Q43845');    // Businessperson
      }
    }

    return Array.from(qidSet);
  }

  public buildOccupationQuery(filters: LeadFilter, isFallback = false): string {
    let occValues: string;
    if (isFallback) {
      // High-yield, fast-executing business executive QIDs
      occValues = 'wd:Q4479442 wd:Q484876 wd:Q131524 wd:Q43845';
    } else {
      const rawTitles = filters.jobTitles && filters.jobTitles.length > 0 ? filters.jobTitles : ['consultant'];
      const titleCandidates = [...rawTitles];
      if (filters.seniority && filters.seniority.length > 0) {
        filters.seniority.forEach(s => titleCandidates.push(s));
      }
      const qids = this.resolveQidsForTitles(titleCandidates);
      occValues = qids.join(' ');
      console.log(`[Diagnostic] Generated Occupation QIDs: ${occValues}`);
    }

    const limit = Math.min(Math.max(Number(filters.maxLeads) || 20, 1), 100);
    const countryNorm = (filters.country || '').toLowerCase().trim();
    const countryQid = COUNTRY_MAP[countryNorm];
    const countryClause = countryQid ? `?item wdt:P27 ${countryQid} .` : '';
    
    const cityNorm = (filters.city || '').toLowerCase().trim();
    const cityClause = cityNorm ? `?item wdt:P19 ?city . ?city rdfs:label ?cityFilterLabel . FILTER(CONTAINS(LCASE(?cityFilterLabel), "${cityNorm}"))` : '';

    const innerLimit = Math.min(Math.max(limit * 2, limit + 25), 150);

    const query = `
      SELECT DISTINCT 
        ?item ?itemLabel ?itemDescription ?occLabel ?website ?countryLabel ?cityLabel 
        ?employer ?employerLabel ?dateOfBirth ?email ?phone ?linkedin ?instagram ?twitterHandle
      WHERE {
        {
          SELECT DISTINCT ?item ?occ WHERE {
            ?item wdt:P106 ?occ .
            VALUES ?occ { ${occValues} }
            ${countryClause}
            ${cityClause}
            ?item wdt:P31 wd:Q5 .
          }
          LIMIT ${innerLimit}
        }
        OPTIONAL { ?item wdt:P570 ?deathDate . }
        FILTER(!BOUND(?deathDate))
        OPTIONAL { ?item schema:description ?itemDescription . FILTER(LANG(?itemDescription) = "en") }
        OPTIONAL { ?item wdt:P856 ?website . }
        OPTIONAL { ?item wdt:P27 ?country . }
        OPTIONAL { ?item wdt:P19 ?city . }
        OPTIONAL { ?item wdt:P108 ?employer . }
        OPTIONAL { ?item wdt:P569 ?dateOfBirth . }
        OPTIONAL { ?item wdt:P968 ?email . }
        OPTIONAL { ?item wdt:P1329 ?phone . }
        OPTIONAL { ?item wdt:P6634 ?linkedin . }
        OPTIONAL { ?item wdt:P2003 ?instagram . }
        OPTIONAL { ?item wdt:P2002 ?twitterHandle . }
        SERVICE wikibase:label { 
          bd:serviceParam wikibase:language "en,en-US,en-GB". 
          ?country rdfs:label ?countryLabel .
          ?city rdfs:label ?cityLabel .
          ?employer rdfs:label ?employerLabel .
          ?occ rdfs:label ?occLabel .
          ?item rdfs:label ?itemLabel .
        }
      }
      LIMIT ${limit * 2}
    `;
    console.log(`[Diagnostic] Final SPARQL Query: ${query}`);
    return query;
  }

  private async enrichBindingsWithEmployers(bindings: any[]): Promise<void> {
    const employerQids = Array.from(
      new Set(
        bindings
          .map((b) => b?.employer?.value)
          .filter((v): v is string => typeof v === 'string' && /\/entity\/Q\d+$/i.test(v))
          .map((v) => `wd:${v.split('/').pop()}`)
      )
    ).slice(0, 25);

    if (employerQids.length === 0) return;

    const sparql = `
      SELECT ?employer ?employerWebsite ?employerEmail ?employerPhone ?employerInstagram ?employerLinkedin ?employerAddress ?employerHqLabel ?employerTwitter WHERE {
        VALUES ?employer { ${employerQids.join(' ')} }
        OPTIONAL { ?employer wdt:P856 ?employerWebsite . }
        OPTIONAL { ?employer wdt:P968 ?employerEmail . }
        OPTIONAL { ?employer wdt:P1329 ?employerPhone . }
        OPTIONAL { ?employer wdt:P2003 ?employerInstagram . }
        OPTIONAL { ?employer wdt:P4264 ?employerLinkedin . }
        OPTIONAL { ?employer wdt:P6375 ?employerAddress . }
        OPTIONAL { ?employer wdt:P159 ?employerHq . }
        OPTIONAL { ?employer wdt:P2002 ?employerTwitter . }
        SERVICE wikibase:label {
          bd:serviceParam wikibase:language "en,en-US,en-GB".
          ?employerHq rdfs:label ?employerHqLabel .
        }
      }
    `;
    const sparqlUrl = `https://query.wikidata.org/sparql?query=${encodeURIComponent(sparql)}&format=json`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    try {
      const res = await fetch(sparqlUrl, {
        headers: {
          'Accept': 'application/sparql-results+json',
          'User-Agent': USER_AGENT
        },
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (!res.ok) return;

      const data = await res.json();
      const empMap = new Map<string, any>();
      for (const row of data?.results?.bindings || []) {
        const uri = row?.employer?.value;
        if (uri && !empMap.has(uri)) {
          empMap.set(uri, row);
        }
      }

      for (const b of bindings) {
        const uri = b?.employer?.value;
        const emp = uri ? empMap.get(uri) : undefined;
        if (!emp) continue;
        for (const field of [
          'employerWebsite',
          'employerEmail',
          'employerPhone',
          'employerInstagram',
          'employerLinkedin',
          'employerAddress',
          'employerHqLabel',
          'employerTwitter'
        ]) {
          if (!b[field] && emp[field]) {
            b[field] = emp[field];
          }
        }
      }
    } catch {
      clearTimeout(timeoutId);
    }
  }

  private formatOccupationLabel(rawOcc?: string): string {
    if (!rawOcc) return '';
    const trimmed = rawOcc.trim();
    if (!trimmed || /^Q\d+$/i.test(trimmed)) return '';
    return trimmed
      .split(/\s+/)
      .map((word) => (word.length > 0 ? word[0].toUpperCase() + word.slice(1) : ''))
      .join(' ');
  }

  private toLead(binding: any, _requestedTitle: string, filters: LeadFilter): RawLead | null {
    if (!binding.item || !binding.item.value) {
        return null;
    }
    
    const itemUri = binding.item.value;
    const itemQid = itemUri.split('/').pop() || 'Unknown';

    if (!binding.itemLabel || !binding.itemLabel.value) {
        console.log(`[Mapping Diagnostic] Discarding ${itemQid}: Missing label`);
        return null;
    }
    
    // Filter out obviously non-person labels or internal placeholder IDs
    const label = binding.itemLabel.value.trim();
    if (!label || /^Q\d+$/.test(label) || label.includes('/') || label.includes(' - ') || label.split(' ').length < 2) {
        console.log(`[Mapping Diagnostic] Discarding ${itemQid}: Non-person or placeholder label '${label}'`);
        return null;
    }

    // Filter out deceased individuals if any slipped past SPARQL filter
    if (binding.deathDate && binding.deathDate.value) {
        console.log(`[Mapping Diagnostic] Discarding ${label} (${itemQid}): Deceased detected`);
        return null;
    }

    const description = binding.itemDescription?.value ? binding.itemDescription.value.trim() : '';
    const documentedOccupation = this.formatOccupationLabel(binding.occLabel?.value);

    const rawEmployer = binding.employerLabel?.value ? binding.employerLabel.value.trim() : undefined;
    const employer = rawEmployer && !/^Q\d+$/i.test(rawEmployer) ? rawEmployer : '';

    const rawWebsite = binding.website?.value ? binding.website.value.trim() : undefined;
    const rawEmployerWebsite = binding.employerWebsite?.value ? binding.employerWebsite.value.trim() : undefined;
    const rawCandidates = [rawWebsite, rawEmployerWebsite]
      .filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u)))
      .map((u) => u.replace(/^https?:\/\//i, (m: string) => m.toLowerCase()));
    const website = rawCandidates.find((u) => isOfficialBusinessWebsiteUrl(u));
    const nonWebsiteSocials = rawCandidates.filter((u) => !isOfficialBusinessWebsiteUrl(u));
    
    const rawEmail = binding.email?.value ? binding.email.value.replace(/^mailto:/i, '').trim() : undefined;
    const rawEmployerEmail = binding.employerEmail?.value ? binding.employerEmail.value.replace(/^mailto:/i, '').trim() : undefined;
    const chosenEmail = rawEmail || rawEmployerEmail;
    const email = chosenEmail && chosenEmail.includes('@') ? chosenEmail : undefined;

    const rawPhone = binding.phone?.value ? binding.phone.value.trim() : undefined;
    const rawEmployerPhone = binding.employerPhone?.value ? binding.employerPhone.value.trim() : undefined;
    const chosenPhone = rawPhone || rawEmployerPhone;
    const phone = chosenPhone && chosenPhone.length >= 5 ? chosenPhone : undefined;

    const rawLinkedin = binding.linkedin?.value ? binding.linkedin.value.trim() : undefined;
    const linkedInProfileUrl = rawLinkedin
      ? (rawLinkedin.startsWith('http') ? rawLinkedin : `https://www.linkedin.com/in/${rawLinkedin}`)
      : undefined;

    const otherSocialUrls: string[] = [...nonWebsiteSocials];
    const rawEmployerLinkedin = binding.employerLinkedin?.value ? binding.employerLinkedin.value.trim() : undefined;
    if (rawEmployerLinkedin) {
      otherSocialUrls.push(
        rawEmployerLinkedin.startsWith('http')
          ? rawEmployerLinkedin
          : `https://www.linkedin.com/company/${rawEmployerLinkedin}`
      );
    }
    const rawTwitter = binding.twitterHandle?.value ? binding.twitterHandle.value.trim().replace(/^@/, '') : undefined;
    if (rawTwitter && /^[a-zA-Z0-9_]{1,20}$/.test(rawTwitter)) {
      otherSocialUrls.push(`https://x.com/${rawTwitter}`);
    }
    const rawEmployerTwitter = binding.employerTwitter?.value ? binding.employerTwitter.value.trim().replace(/^@/, '') : undefined;
    if (rawEmployerTwitter && /^[a-zA-Z0-9_]{1,20}$/.test(rawEmployerTwitter)) {
      const url = `https://x.com/${rawEmployerTwitter}`;
      if (!otherSocialUrls.includes(url)) otherSocialUrls.push(url);
    }
    
    const rawPersonInstagram = binding.instagram?.value ? binding.instagram.value.trim().replace(/^@/, '') : undefined;
    const rawEmployerInstagram = binding.employerInstagram?.value ? binding.employerInstagram.value.trim().replace(/^@/, '') : undefined;
    const isPersonInsta = Boolean(rawPersonInstagram && /^[a-zA-Z0-9._]{2,30}$/.test(rawPersonInstagram));
    const isEmployerInsta = !isPersonInsta && Boolean(rawEmployerInstagram && /^[a-zA-Z0-9._]{2,30}$/.test(rawEmployerInstagram));

    const instagramUsername = isPersonInsta
      ? rawPersonInstagram
      : isEmployerInsta
      ? rawEmployerInstagram
      : undefined;
    const instagramProfileUrl = instagramUsername ? `https://www.instagram.com/${instagramUsername}/` : undefined;
    const instagramDiscoverySource = isPersonInsta
      ? 'Wikidata (P2003)'
      : isEmployerInsta
      ? 'Wikidata Employer (P108/P2003)'
      : undefined;
    const instagramSourceStatus = instagramUsername ? 'Source Confirmed' : undefined;
    const instagramPlatformStatus = instagramUsername ? 'Not Checked' : undefined;
    const instagramVerificationStatus = instagramUsername ? 'Source Confirmed' : undefined;
    const instagramVerificationEvidence = isPersonInsta
      ? `Source: Official Wikidata statement (P2003) confirmed for ${label}. Platform: Not checked on Instagram.com.`
      : isEmployerInsta
      ? `Source: Official Wikidata employer statement (P108 -> P2003) confirmed for ${employer || label}. Platform: Not checked on Instagram.com.`
      : undefined;
    const instagramLastCheckedAt = instagramUsername ? new Date().toISOString() : undefined;

    const rawCountry = binding.countryLabel?.value ? binding.countryLabel.value.trim() : '';
    const country = rawCountry && !/^Q\d+$/i.test(rawCountry) ? rawCountry : '';
    const rawCity = binding.cityLabel?.value ? binding.cityLabel.value.trim() : undefined;
    const rawEmployerHq = binding.employerHqLabel?.value ? binding.employerHqLabel.value.trim() : undefined;
    const city = rawCity && !/^Q\d+$/i.test(rawCity)
      ? rawCity
      : rawEmployerHq && !/^Q\d+$/i.test(rawEmployerHq)
      ? rawEmployerHq
      : undefined;
    const businessAddress = binding.employerAddress?.value ? binding.employerAddress.value.trim() : undefined;
    const dateOfBirth = binding.dateOfBirth?.value;

    const hasContact = hasVerifiedContactEvidence({
      businessEmail: email,
      businessPhone: phone
    });
    const contactVerificationStatus = hasContact ? 'Available' : 'Not listed';
    const hasWikidataEnrichment = Boolean(hasContact || website || instagramUsername || businessAddress);
    const nowIso = new Date().toISOString();

    // Infer seniority ONLY from documented occupation, employer, or Wikidata description
    let inferredSeniority: SeniorityLevel | undefined;
    const titleLower = `${employer} ${description} ${documentedOccupation}`.toLowerCase();
    if (/\b(ceo|chief executive|founder|co-founder)\b/.test(titleLower)) inferredSeniority = 'C-Level';
    else if (/\b(vp|vice president)\b/.test(titleLower)) inferredSeniority = 'VP';
    else if (/\bdirector\b/.test(titleLower)) inferredSeniority = 'Director';
    else if (/\bsenior\b/.test(titleLower)) inferredSeniority = 'Senior';
    else if (/\bmanager\b/.test(titleLower)) inferredSeniority = 'Manager';

    const baseLead: RawLead = {
      fullName: label,
      headline: description,
      currentJobTitle: documentedOccupation,
      seniority: inferredSeniority,
      companyName: employer,
      location: country,
      businessAddress,
      businessCity: city,
      businessCountry: country || undefined,
      profileUrl: itemUri,
      connectionsOrFollowers: 'N/A',
      lastActivityDate: 'N/A',
      source: SOURCE_NAME,
      businessWebsite: website,
      businessEmail: email,
      businessPhone: phone,
      linkedInProfileUrl,
      contactSource: SOURCE_NAME,
      contactVerificationStatus,
      enrichmentSource: hasWikidataEnrichment ? 'Wikidata SPARQL' : undefined,
      enrichedAt: hasWikidataEnrichment ? nowIso : undefined,
      otherSocialUrls: otherSocialUrls.length > 0 ? otherSocialUrls : undefined,
      instagramUsername,
      instagramProfileUrl,
      instagramVerificationStatus,
      instagramSourceStatus,
      instagramPlatformStatus,
      instagramVerificationEvidence,
      instagramDiscoverySource,
      instagramLastCheckedAt
    };

    const enriched = enrichRawLead(baseLead, filters, undefined, undefined, dateOfBirth);
    return enriched;
  }
}
