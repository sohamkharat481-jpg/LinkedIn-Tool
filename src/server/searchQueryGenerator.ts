/**
 * Advanced Search Query Generator & Expansion Engine
 *
 * Intelligently generates and expands search criteria for B2B lead discovery:
 * 1. Decision-Maker expansion (Founders, CEOs, Managing Directors, VPs, Heads of Dept)
 * 2. Industry & niche semantic expansion with Wikidata occupation mapping
 * 3. Country and city targeting
 * 4. Company-specific executive & decision-maker queries
 * 5. Multi-query batch generation for high-yield, high-relevance results
 */

import { OCCUPATION_MAP, COUNTRY_MAP } from '../services/leadProviders/WikidataLeadProvider';

export interface DecisionMakerCategory {
  id: string;
  label: string;
  roles: string[];
  wikidataOccupations: string[];
}

export const DECISION_MAKER_CATEGORIES: Record<string, DecisionMakerCategory> = {
  founders: {
    id: 'founders',
    label: 'Founders & Entrepreneurs',
    roles: ['founder', 'co-founder', 'company founder', 'entrepreneur', 'business owner'],
    wikidataOccupations: ['wd:Q4479442', 'wd:Q131524', 'wd:Q43845']
  },
  c_level: {
    id: 'c_level',
    label: 'C-Level Executives (CEO, COO, CTO, CMO, CFO)',
    roles: ['ceo', 'chief executive officer', 'c-level', 'c-suite', 'executive'],
    wikidataOccupations: ['wd:Q484876', 'wd:Q43845', 'wd:Q1162163', 'wd:Q3455803']
  },
  directors: {
    id: 'directors',
    label: 'Directors & Managing Directors',
    roles: ['managing director', 'director', 'executive director', 'regional director'],
    wikidataOccupations: ['wd:Q19940089', 'wd:Q1162163', 'wd:Q3455803', 'wd:Q1622275']
  },
  marketing_sales: {
    id: 'marketing_sales',
    label: 'Marketing & Sales Decision Makers',
    roles: ['marketing manager', 'marketer', 'vp of sales', 'marketing director', 'head of growth'],
    wikidataOccupations: ['wd:Q88206817', 'wd:Q329439', 'wd:Q64155861', 'wd:Q42178']
  },
  consultants: {
    id: 'consultants',
    label: 'Advisors & Consultants',
    roles: ['consultant', 'management consultant', 'strategy consultant', 'advisor', 'business coach'],
    wikidataOccupations: ['wd:Q15978655', 'wd:Q105201291', 'wd:Q2790938']
  }
};

export interface ExpandedSearchQuery {
  queryType: 'exact_role' | 'decision_maker' | 'industry_niche' | 'company_executives';
  label: string;
  jobTitles: string[];
  occupationQids: string[];
  countryQid?: string;
  countryName: string;
  cityName?: string;
  companyName?: string;
  sparqlSubselect: string;
}

export class SearchQueryGenerator {
  /**
   * Expands an input role or title into related decision-maker roles.
   */
  static expandJobTitles(inputTitles: string[], targetDecisionMakers = false): string[] {
    const titlesSet = new Set<string>();

    for (const title of inputTitles) {
      const clean = title.trim();
      if (!clean) continue;
      titlesSet.add(clean);

      const lower = clean.toLowerCase();
      if (lower.includes('founder') || lower.includes('co-founder')) {
        titlesSet.add('Founder');
        titlesSet.add('Co-Founder');
        titlesSet.add('Entrepreneur');
        titlesSet.add('CEO');
      } else if (lower === 'ceo' || lower.includes('chief executive')) {
        titlesSet.add('Chief Executive Officer');
        titlesSet.add('CEO');
        titlesSet.add('Managing Director');
        titlesSet.add('Founder');
      } else if (lower.includes('director')) {
        titlesSet.add('Managing Director');
        titlesSet.add('Director');
        titlesSet.add('Executive Director');
      } else if (lower.includes('marketing')) {
        titlesSet.add('Marketing Manager');
        titlesSet.add('Marketing Director');
        titlesSet.add('VP of Marketing');
        titlesSet.add('Chief Marketing Officer');
      } else if (lower.includes('sales')) {
        titlesSet.add('VP of Sales');
        titlesSet.add('Sales Director');
        titlesSet.add('Head of Sales');
      }
    }

    if (targetDecisionMakers) {
      titlesSet.add('Founder');
      titlesSet.add('CEO');
      titlesSet.add('Managing Director');
      titlesSet.add('Director');
    }

    return Array.from(titlesSet);
  }

  /**
   * Resolves relevant Wikidata occupation QIDs for a set of job titles.
   */
  static resolveOccupationQids(jobTitles: string[]): string[] {
    const qidSet = new Set<string>();

    for (const title of jobTitles) {
      const lower = title.toLowerCase().trim();
      if (OCCUPATION_MAP[lower]) {
        for (const qid of OCCUPATION_MAP[lower]) {
          qidSet.add(qid);
        }
      } else {
        // Partial matching
        for (const [key, qids] of Object.entries(OCCUPATION_MAP)) {
          if (lower.includes(key) || key.includes(lower)) {
            for (const q of qids) {
              qidSet.add(q);
            }
          }
        }
      }
    }

    // Default to businessperson & entrepreneur if none matched
    if (qidSet.size === 0) {
      qidSet.add('wd:Q43845');  // businessperson
      qidSet.add('wd:Q131524'); // entrepreneur
      qidSet.add('wd:Q484876'); // CEO
    }

    return Array.from(qidSet);
  }

  /**
   * Resolves country QID from country name.
   */
  static resolveCountryQid(countryName?: string): string | undefined {
    if (!countryName) return undefined;
    const clean = countryName.toLowerCase().trim();
    return COUNTRY_MAP[clean];
  }

  /**
   * Generates multiple search query strategies for a given search requirement.
   */
  static generateSearchQueries(params: {
    jobTitles?: string[];
    industry?: string[];
    country: string;
    city?: string;
    companyName?: string;
    targetDecisionMakers?: boolean;
    maxBatches?: number;
  }): ExpandedSearchQuery[] {
    const country = params.country.trim();
    const countryQid = this.resolveCountryQid(country);
    const city = params.city?.trim();
    const company = params.companyName?.trim();
    const inputTitles = (params.jobTitles || []).map((t) => t.trim()).filter(Boolean);
    const industries = (params.industry || []).map((i) => i.trim()).filter(Boolean);

    const queries: ExpandedSearchQuery[] = [];
    const maxBatches = params.maxBatches || 3;

    // 1. Primary Targeted Query
    const expandedTitles = this.expandJobTitles(inputTitles.length > 0 ? inputTitles : ['Founder', 'CEO'], params.targetDecisionMakers);
    const occupationQids = this.resolveOccupationQids(expandedTitles);

    queries.push({
      queryType: 'exact_role',
      label: `Targeted Search: ${expandedTitles.slice(0, 3).join(', ')} in ${city ? `${city}, ${country}` : country}`,
      jobTitles: expandedTitles,
      occupationQids,
      countryQid,
      countryName: country,
      cityName: city,
      companyName: company,
      sparqlSubselect: this.buildSubselectSparql({
        occupationQids,
        countryQid,
        city,
        company
      })
    });

    // 2. Decision Maker & Leadership Query (if not already exclusively targeting decision makers)
    if (queries.length < maxBatches && (!inputTitles.some((t) => /founder|ceo/i.test(t)) || params.targetDecisionMakers)) {
      const execQids = [
        ...DECISION_MAKER_CATEGORIES.founders.wikidataOccupations,
        ...DECISION_MAKER_CATEGORIES.c_level.wikidataOccupations,
        ...DECISION_MAKER_CATEGORIES.directors.wikidataOccupations
      ];
      const uniqueExecQids = Array.from(new Set(execQids));

      queries.push({
        queryType: 'decision_maker',
        label: `Executive Decision Makers in ${city ? `${city}, ${country}` : country}`,
        jobTitles: ['Founder', 'CEO', 'Managing Director', 'Executive Director', 'VP'],
        occupationQids: uniqueExecQids,
        countryQid,
        countryName: country,
        cityName: city,
        companyName: company,
        sparqlSubselect: this.buildSubselectSparql({
          occupationQids: uniqueExecQids,
          countryQid,
          city,
          company
        })
      });
    }

    // 3. Company-specific query if companyName is provided
    if (queries.length < maxBatches && company) {
      queries.push({
        queryType: 'company_executives',
        label: `Company Leadership: ${company}`,
        jobTitles: expandedTitles,
        occupationQids,
        countryQid,
        countryName: country,
        cityName: city,
        companyName: company,
        sparqlSubselect: this.buildSubselectSparql({
          occupationQids,
          countryQid: undefined, // search globally for company leaders if targeting specific company
          city: undefined,
          company
        })
      });
    }

    return queries.slice(0, maxBatches);
  }

  /**
   * Builds an optimized SPARQL WHERE clause block for candidate retrieval.
   */
  private static buildSubselectSparql(params: {
    occupationQids: string[];
    countryQid?: string;
    city?: string;
    company?: string;
  }): string {
    const valuesClause = `VALUES ?occ { ${params.occupationQids.join(' ')} }`;
    const countryConstraint = params.countryQid ? `?item wdt:P27 ${params.countryQid} .` : '';
    
    return `
      ?item wdt:P106 ?occ .
      ${valuesClause}
      ${countryConstraint}
      ?item wdt:P31 wd:Q5 .
    `.trim();
  }
}
