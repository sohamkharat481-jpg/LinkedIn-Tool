import { FieldVerificationStatus, LeadRecord, GoogleSheetExportResult } from '../types';
import { normalizeProfileUrl } from './deduplication';
import {
  extractInstagramHandleFromUrl,
  hasInstagramIdentity,
  normalizeInstagramProfileUrl,
  normalizeLeadRecord,
  isGenuineLinkedInProfileUrl,
  isValidHttpUrl
} from './leadNormalizer';
import {
  ExportFilterInput,
  filterEligibleLeadsForExport
} from './sheetsExportFilter';

export type { ExportFilterInput, ExportFilterResult } from './sheetsExportFilter';
export { filterEligibleLeadsForExport, isDemoOrMockLead } from './sheetsExportFilter';

export const HEADERS = [
  'Full Name',                       // 0 (A)
  'LinkedIn Profile URL',            // 1 (B)
  'Job Title',                       // 2 (C)
  'Seniority',                       // 3 (D)
  'Company Name',                    // 4 (E)
  'Industry',                        // 5 (F)
  'Company Description',             // 6 (G)
  'Company Website',                 // 7 (H)
  'Country',                         // 8 (I)
  'City / Region',                   // 9 (J)
  'Business Email',                  // 10 (K)
  'Business Phone',                  // 11 (L)
  'Additional Business Contact',     // 12 (M)
  'Contact Source URL',              // 13 (N)
  'Instagram ID / Username',         // 14 (O)
  'Instagram Profile URL',           // 15 (P)
  'Instagram Verification Status',   // 16 (Q)
  'Other Public Social Profile URLs',// 17 (R)
  'Relevance Score',                 // 18 (S)
  'Relevance Reason',                // 19 (T)
  'Verification Status',             // 20 (U)
  'Source URL',                      // 21 (V)
  'Date Added',                      // 22 (W)
  'Outreach Status',                 // 23 (X)
  'Notes'                            // 24 (Y)
];

export interface InvalidExportLead {
  index: number;
  id?: string;
  fullName?: string;
  missingFields: string[];
}

export interface LeadExportValidationResult {
  validLeads: LeadRecord[];
  invalidLeads: InvalidExportLead[];
  validationWarnings: string[];
}

const PLACEHOLDER_NAMES = new Set(['anonymous lead', 'unknown', 'n/a', 'unavailable', 'test lead']);

function isInvalidOrPlaceholderName(name?: string): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (trimmed.length < 2) return true;
  if (/^q\d+$/i.test(trimmed)) return true;
  if (PLACEHOLDER_NAMES.has(trimmed.toLowerCase())) return true;
  return false;
}

/**
 * Escapes a string to prevent Google Sheets from interpreting it as a formula.
 */
export function escapeValue(val: any): any {
  if (typeof val === 'string' && val.startsWith('=')) {
    return `'${val}`;
  }
  return val === null || val === undefined ? '' : val;
}

/**
 * Validates and normalizes leads before exporting.
 * Preserves all non-empty source values, never fabricates missing fields,
 * rejects records with placeholder/missing mandatory identity or invalid URLs,
 * and ensures LinkedIn URLs only contain genuine LinkedIn profile links.
 */
export function validateLeadsForExport(leads: any[]): LeadExportValidationResult {
  const validLeads: LeadRecord[] = [];
  const invalidLeads: InvalidExportLead[] = [];
  const validationWarnings: string[] = [];

  if (!Array.isArray(leads)) {
    return { validLeads, invalidLeads, validationWarnings };
  }

  let missingJobTitleCount = 0;
  let missingCompanyNameCount = 0;
  let strippedNonLinkedInCount = 0;

  leads.forEach((rawLead, index) => {
    const normalized = normalizeLeadRecord(rawLead || {});
    const igHandle =
      normalized.instagramUsername ||
      extractInstagramHandleFromUrl(normalized.instagramProfileUrl);
    const igProfileUrl =
      normalized.instagramProfileUrl ||
      normalizeInstagramProfileUrl(undefined, igHandle);
    const hasIg = hasInstagramIdentity(normalized) || Boolean(igHandle && igProfileUrl);

    if (hasIg && igHandle && igProfileUrl) {
      normalized.instagramUsername = normalized.instagramUsername || igHandle;
      normalized.instagramProfileUrl = normalized.instagramProfileUrl || igProfileUrl;
      if (isInvalidOrPlaceholderName(normalized.fullName)) {
        normalized.fullName = `@${igHandle}`;
      }
      if (!normalized.companyName || !normalized.companyName.trim()) {
        normalized.companyName = `@${igHandle}`;
      }
      if (!isValidHttpUrl(normalized.profileUrl)) {
        normalized.profileUrl = igProfileUrl;
      }
    }

    const missingFields: string[] = [];

    if (isInvalidOrPlaceholderName(normalized.fullName)) {
      missingFields.push('fullName');
    }

    const hasValidSourceUrl = isValidHttpUrl(normalized.profileUrl);
    const hasValidLinkedInUrl = isGenuineLinkedInProfileUrl(normalized.linkedInProfileUrl);
    if (!hasValidSourceUrl && !hasValidLinkedInUrl) {
      missingFields.push('profileUrl');
    }

    const rawExplicitLinkedIn =
      rawLead?.linkedInProfileUrl ||
      rawLead?.linkedin_profile_url ||
      rawLead?.linkedinProfileUrl ||
      rawLead?.linkedinUrl ||
      rawLead?.linkedin_url;
    if (
      typeof rawExplicitLinkedIn === 'string' &&
      rawExplicitLinkedIn.trim().length > 0 &&
      !isGenuineLinkedInProfileUrl(rawExplicitLinkedIn)
    ) {
      strippedNonLinkedInCount++;
    }

    if (missingFields.length > 0) {
      invalidLeads.push({
        index,
        id: normalized.id || undefined,
        fullName: normalized.fullName || undefined,
        missingFields
      });
      return;
    }

    if (!normalized.currentJobTitle || !normalized.currentJobTitle.trim()) {
      missingJobTitleCount++;
    }
    if (!normalized.companyName || !normalized.companyName.trim()) {
      missingCompanyNameCount++;
    }

    validLeads.push(normalized);
  });

  if (invalidLeads.length > 0) {
    validationWarnings.push(
      `${invalidLeads.length} lead record(s) rejected due to invalid or missing mandatory fields (${invalidLeads
        .slice(0, 3)
        .map((i) => `row ${i.index + 1}: invalid ${i.missingFields.join(', ')}`)
        .join('; ')}).`
    );
  }
  if (strippedNonLinkedInCount > 0) {
    validationWarnings.push(
      `${strippedNonLinkedInCount} record(s) had non-LinkedIn URLs kept in Source URL and excluded from LinkedIn Profile URL.`
    );
  }
  if (missingJobTitleCount > 0) {
    validationWarnings.push(`${missingJobTitleCount} lead(s) have no documented job title on record.`);
  }
  if (missingCompanyNameCount > 0) {
    validationWarnings.push(`${missingCompanyNameCount} lead(s) have no documented company name on record.`);
  }

  return { validLeads, invalidLeads, validationWarnings };
}

/**
 * Builds the canonical 25-column row array for Google Sheets, CSV, or XLSX exports.
 * LinkedIn Profile URL strictly receives genuine LinkedIn URLs only; generic/Wikidata
 * URLs stay in Contact Source URL and Source URL. Missing fields are never fabricated.
 */
export function buildLeadExportRow(
  rawLead: LeadRecord | Record<string, any>,
  mode: 'sheets' | 'csv' | 'xlsx' = 'sheets'
): any[] {
  const l = normalizeLeadRecord(rawLead as any);

  const igUsernameResolved =
    l.instagramUsername || extractInstagramHandleFromUrl(l.instagramProfileUrl);
  const igProfileUrlResolved =
    l.instagramProfileUrl || normalizeInstagramProfileUrl(undefined, igUsernameResolved) || '';

  const genuineLinkedInUrl = isGenuineLinkedInProfileUrl(l.linkedInProfileUrl)
    ? l.linkedInProfileUrl
    : isGenuineLinkedInProfileUrl(l.profileUrl)
    ? l.profileUrl
    : '';

  const sourceOrProfileUrl = isValidHttpUrl(l.profileUrl)
    ? l.profileUrl
    : genuineLinkedInUrl || (isValidHttpUrl(igProfileUrlResolved) ? igProfileUrlResolved : '');

  const contactSourceUrl = isValidHttpUrl(l.contactPageUrl)
    ? l.contactPageUrl
    : isValidHttpUrl(l.contactSource)
    ? l.contactSource
    : isValidHttpUrl(l.instagramSourceUrl)
    ? l.instagramSourceUrl
    : sourceOrProfileUrl;

  const additionalContactParts: string[] = [];
  if (l.contactPerson) additionalContactParts.push(`Contact: ${l.contactPerson}`);
  if (l.businessAddress) additionalContactParts.push(l.businessAddress);
  const additionalBusinessContact = additionalContactParts.join(' | ');

  const instagramHandle = igUsernameResolved
    ? `@${igUsernameResolved.replace(/^@/, '')}`
    : '';

  const displayFullName =
    isInvalidOrPlaceholderName(l.fullName) && instagramHandle ? instagramHandle : l.fullName;
  const displayCompanyName = l.companyName || (instagramHandle ? instagramHandle : '');

  const otherSocialsValue =
    Array.isArray(l.otherSocialUrls) && l.otherSocialUrls.length > 0
      ? l.otherSocialUrls.filter((u) => isValidHttpUrl(u)).join(', ')
      : '';

  const instagramStatusCell =
    l.instagramSourceStatus || l.instagramPlatformStatus
      ? [
          l.instagramSourceStatus || l.instagramVerificationStatus || '',
          l.instagramPlatformStatus ? `Platform: ${l.instagramPlatformStatus}` : ''
        ]
          .filter(Boolean)
          .join(' | ')
      : l.instagramVerificationStatus || '';

  const row = [
    displayFullName,                                                              // 0 (A): Full Name
    genuineLinkedInUrl,                                                           // 1 (B): LinkedIn Profile URL (LinkedIn URLs only)
    l.currentJobTitle || '',                                                      // 2 (C): Job Title
    l.seniority || '',                                                            // 3 (D): Seniority
    displayCompanyName,                                                           // 4 (E): Company Name
    l.businessCategory || '',                                                     // 5 (F): Industry
    l.headline || '',                                                             // 6 (G): Company Description
    l.businessWebsite || '',                                                      // 7 (H): Company Website
    l.businessCountry || l.location || '',                                        // 8 (I): Country
    l.businessCity || '',                                                         // 9 (J): City / Region
    l.businessEmail || '',                                                        // 10 (K): Business Email
    l.businessPhone || '',                                                        // 11 (L): Business Phone
    additionalBusinessContact,                                                    // 12 (M): Additional Business Contact
    contactSourceUrl,                                                             // 13 (N): Contact Source URL
    instagramHandle,                                                              // 14 (O): Instagram ID / Username
    igProfileUrlResolved,                                                         // 15 (P): Instagram Profile URL
    instagramStatusCell,                                                          // 16 (Q): Instagram Verification Status
    otherSocialsValue,                                                            // 17 (R): Other Public Social Profile URLs
    l.relevanceScore ?? '',                                                       // 18 (S): Relevance Score
    l.relevanceExplanation || '',                                                 // 19 (T): Relevance Reason
    l.contactVerificationStatus || '',                                            // 20 (U): Verification Status
    sourceOrProfileUrl,                                                           // 21 (V): Source URL
    l.dateAdded || '',                                                            // 22 (W): Date Added
    l.status || '',                                                               // 23 (X): Outreach Status
    l.notes || ''                                                                 // 24 (Y): Notes
  ];

  return mode === 'sheets' ? row.map(escapeValue) : row;
}

function isIgnorableUrlCell(val: unknown): boolean {
  if (typeof val !== 'string') return true;
  const lower = val.trim().toLowerCase();
  return !lower || lower === 'unavailable' || lower === 'n/a';
}

export interface SheetReportFormatContext {
  sheetId: number;
  sheetTitle: string;
  clientName: string;
  totalLeadsInSheet: number;
  exportDateLabel: string;
  needsBannerInsert: boolean;
  dataRowsForFormatting: any[][];
  dataStartRowIndex: number;
  allDataRowsForWidths: any[][];
  existingBandedRangeIds?: number[];
  existingConditionalFormatCount?: number;
  existingRowCount?: number;
  existingColumnCount?: number;
}

const REPORT_HEADER_ROWS = 4; // Rows 1-3: Title, Subtitle, Metadata; Row 4: Spacer; Row 5: Column Headers
const COLUMN_COUNT = HEADERS.length; // 25 (A:Y)

const RECOMMENDED_COLUMN_BOUNDS: Record<number, { base: number; min: number; max: number }> = {
  0: { base: 190, min: 170, max: 210 },   // Full Name
  1: { base: 235, min: 210, max: 250 },   // LinkedIn Profile URL
  2: { base: 220, min: 190, max: 240 },   // Job Title
  3: { base: 120, min: 105, max: 145 },   // Seniority
  4: { base: 200, min: 180, max: 225 },   // Company Name
  5: { base: 170, min: 150, max: 205 },   // Industry
  6: { base: 250, min: 220, max: 270 },   // Company Description
  7: { base: 230, min: 200, max: 250 },   // Company Website
  8: { base: 130, min: 115, max: 150 },   // Country
  9: { base: 160, min: 140, max: 185 },   // City / Region
  10: { base: 230, min: 200, max: 250 },  // Business Email
  11: { base: 170, min: 150, max: 190 },  // Business Phone
  12: { base: 240, min: 200, max: 265 },  // Additional Business Contact
  13: { base: 250, min: 220, max: 265 },  // Contact Source URL
  14: { base: 180, min: 160, max: 205 },  // Instagram ID / Username
  15: { base: 250, min: 220, max: 265 },  // Instagram Profile URL
  16: { base: 220, min: 190, max: 255 },  // Instagram Verification Status
  17: { base: 250, min: 220, max: 270 },  // Other Public Social Profile URLs
  18: { base: 120, min: 115, max: 130 },  // Relevance Score
  19: { base: 250, min: 220, max: 270 },  // Relevance Reason
  20: { base: 150, min: 135, max: 175 },  // Verification Status
  21: { base: 250, min: 220, max: 265 },  // Source URL
  22: { base: 125, min: 115, max: 145 },  // Date Added
  23: { base: 145, min: 130, max: 170 },  // Outreach Status
  24: { base: 250, min: 210, max: 270 }   // Notes
};

const WRAPPED_COLUMN_INDICES = new Set([1, 6, 7, 12, 13, 15, 17, 19, 21, 24]);
const CENTERED_COLUMN_INDICES = new Set([3, 8, 16, 18, 20, 22, 23]);

function escapeFormulaString(str: string): string {
  return str.replace(/[\r\n]+/g, ' ').replace(/"/g, '""');
}

function cleanDialablePhone(raw: string): string | null {
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `${hasPlus ? '+' : ''}${digits}`;
}

/**
 * Computes content-aware pixel widths for all 25 columns bounded by readable min/max limits.
 */
export function computeOptimalColumnWidths(rows: any[][]): number[] {
  return HEADERS.map((header, colIdx) => {
    const bounds = RECOMMENDED_COLUMN_BOUNDS[colIdx] || { base: 180, min: 140, max: 250 };
    let maxLen = header.length;
    for (const row of rows) {
      const cell = row?.[colIdx];
      if (cell !== undefined && cell !== null) {
        const text = String(cell).trim();
        if (text.length > maxLen) {
          maxLen = text.length;
        }
      }
    }
    const estimated = Math.round(maxLen * 7.2 + 28);
    return Math.max(bounds.min, Math.min(bounds.max, Math.max(bounds.base, estimated)));
  });
}

/**
 * Converts a raw 25-column data row into Google Sheets CellData objects:
 * - Normalizes blank/unavailable values to consistent "N/A"
 * - Converts URLs, emails (mailto:), and phones (tel:) into clickable HYPERLINK formulas
 * - Preserves numeric Relevance Score for sorting
 */
export function buildFormattedRowCells(rawRow: any[]): any[] {
  const baseFontFamily = 'Roboto';
  const linkColor = { red: 0.114, green: 0.306, blue: 0.847 }; // #1D4ED8
  const mutedColor = { red: 0.58, green: 0.639, blue: 0.722 }; // #94A3B8
  const textColor = { red: 0.059, green: 0.09, blue: 0.165 }; // #0F172A

  return HEADERS.map((_, colIdx) => {
    const rawVal = rawRow?.[colIdx];
    const strVal = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();
    const isCentered = CENTERED_COLUMN_INDICES.has(colIdx);
    const isWrapped = WRAPPED_COLUMN_INDICES.has(colIdx);
    const horizontalAlignment = isCentered ? 'CENTER' : 'LEFT';
    const wrapStrategy = isWrapped ? 'WRAP' : 'CLIP';

    const baseFormat = {
      horizontalAlignment,
      verticalAlignment: 'MIDDLE',
      wrapStrategy,
      padding: { top: 6, bottom: 6, left: 8, right: 8 },
      textFormat: {
        fontFamily: baseFontFamily,
        fontSize: 10,
        foregroundColor: textColor
      }
    };

    // Missing / inconsistent empty values -> consistent muted N/A
    if (!strVal || strVal.toLowerCase() === 'unavailable' || strVal.toLowerCase() === 'n/a') {
      return {
        userEnteredValue: { stringValue: 'N/A' },
        userEnteredFormat: {
          ...baseFormat,
          textFormat: {
            fontFamily: baseFontFamily,
            fontSize: 10,
            italic: true,
            foregroundColor: mutedColor
          }
        }
      };
    }

    // Relevance Score (col 18) -> numeric sortable value
    if (colIdx === 18) {
      const numeric = Number(strVal);
      if (!Number.isNaN(numeric)) {
        return {
          userEnteredValue: { numberValue: numeric },
          userEnteredFormat: {
            ...baseFormat,
            horizontalAlignment: 'CENTER',
            numberFormat: { type: 'NUMBER', pattern: '0' },
            textFormat: {
              fontFamily: baseFontFamily,
              fontSize: 10,
              bold: true,
              foregroundColor: textColor
            }
          }
        };
      }
    }

    // Clickable URL columns: LinkedIn (1), Company Website (7), Contact Source (13), Instagram Profile (15), Source URL (21), single Other Social (17)
    const isUrlCol = colIdx === 1 || colIdx === 7 || colIdx === 13 || colIdx === 15 || colIdx === 21;
    const isSingleOtherSocialUrl = colIdx === 17 && !strVal.includes(',') && isValidHttpUrl(strVal);
    if ((isUrlCol && isValidHttpUrl(strVal)) || isSingleOtherSocialUrl) {
      const cleanUrl = strVal.startsWith('http://') || strVal.startsWith('https://') ? strVal : `https://${strVal}`;
      return {
        userEnteredValue: {
          formulaValue: `=HYPERLINK("${escapeFormulaString(cleanUrl)}", "${escapeFormulaString(cleanUrl)}")`
        },
        userEnteredFormat: {
          ...baseFormat,
          textFormat: {
            fontFamily: baseFontFamily,
            fontSize: 10,
            underline: true,
            foregroundColor: linkColor
          }
        }
      };
    }

    // Clickable mailto: link for Business Email (col 10)
    if (colIdx === 10 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strVal)) {
      return {
        userEnteredValue: {
          formulaValue: `=HYPERLINK("mailto:${escapeFormulaString(strVal)}", "${escapeFormulaString(strVal)}")`
        },
        userEnteredFormat: {
          ...baseFormat,
          textFormat: {
            fontFamily: baseFontFamily,
            fontSize: 10,
            underline: true,
            foregroundColor: linkColor
          }
        }
      };
    }

    // Clickable tel: link for Business Phone (col 11)
    if (colIdx === 11) {
      const dialable = cleanDialablePhone(strVal);
      if (dialable) {
        return {
          userEnteredValue: {
            formulaValue: `=HYPERLINK("tel:${escapeFormulaString(dialable)}", "${escapeFormulaString(strVal)}")`
          },
          userEnteredFormat: {
            ...baseFormat,
            textFormat: {
              fontFamily: baseFontFamily,
              fontSize: 10,
              underline: true,
              foregroundColor: linkColor
            }
          }
        };
      }
    }

    // Default clean text cell
    return {
      userEnteredValue: { stringValue: strVal },
      userEnteredFormat: {
        ...baseFormat,
        textFormat: {
          fontFamily: baseFontFamily,
          fontSize: 10,
          bold: colIdx === 0 || colIdx === 4, // Emphasize Full Name & Company Name
          foregroundColor: textColor
        }
      }
    };
  });
}

function buildConditionalRule(
  sheetId: number,
  startCol: number,
  endCol: number,
  startRow: number,
  conditionType: string,
  values: string[],
  bg: { red: number; green: number; blue: number },
  fg: { red: number; green: number; blue: number },
  bold = true
) {
  return {
    addConditionalFormatRule: {
      rule: {
        ranges: [
          {
            sheetId,
            startRowIndex: startRow,
            startColumnIndex: startCol,
            endColumnIndex: endCol
          }
        ],
        booleanRule: {
          condition: {
            type: conditionType,
            values: values.map((v) => ({ userEnteredValue: v }))
          },
          format: {
            backgroundColor: bg,
            textFormat: { bold, foregroundColor: fg }
          }
        }
      },
      index: 0
    }
  };
}

/**
 * Builds the complete Google Sheets API v4 batchUpdate request sequence
 * for the executive SalesPilot B2B Lead Intelligence Report layout.
 */
export function buildSpreadsheetReportRequests(ctx: SheetReportFormatContext): any[] {
  const {
    sheetId,
    clientName,
    totalLeadsInSheet,
    exportDateLabel,
    needsBannerInsert,
    dataRowsForFormatting,
    dataStartRowIndex,
    allDataRowsForWidths,
    existingBandedRangeIds = [],
    existingConditionalFormatCount = 0,
    existingRowCount = 1000,
    existingColumnCount = COLUMN_COUNT
  } = ctx;

  const headerRowIndex = REPORT_HEADER_ROWS; // 4 (Row 5 in UI)
  const firstDataRowIndex = REPORT_HEADER_ROWS + 1; // 5 (Row 6 in UI)
  const totalSheetRowsWithData = firstDataRowIndex + Math.max(totalLeadsInSheet, dataRowsForFormatting.length);

  const darkNavy = { red: 0.059, green: 0.09, blue: 0.165 }; // #0F172A
  const slateNavy = { red: 0.118, green: 0.161, blue: 0.231 }; // #1E293B
  const accentBlue = { red: 0.145, green: 0.388, blue: 0.922 }; // #2563EB
  const softBlueTint = { red: 0.937, green: 0.965, blue: 1.0 }; // #EFF6FF
  const deepBlueText = { red: 0.118, green: 0.227, blue: 0.541 }; // #1E3A8A
  const skyBlueText = { red: 0.576, green: 0.773, blue: 0.992 }; // #93C5FD
  const white = { red: 1, green: 1, blue: 1 };
  const altBandTint = { red: 0.973, green: 0.98, blue: 0.988 }; // #F8FAFC
  const subtleBorderColor = { red: 0.886, green: 0.91, blue: 0.941 }; // #E2E8F0

  const requests: any[] = [];

  // 1. Insert 4 header banner rows at top if converting a fresh/unformatted sheet
  if (needsBannerInsert) {
    requests.push({
      insertDimension: {
        range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: REPORT_HEADER_ROWS },
        inheritFromBefore: false
      }
    });
  }

  // 2. Delete stale conditional formatting rules & banded ranges before re-applying cleanly
  for (let i = 0; i < existingConditionalFormatCount; i++) {
    requests.push({
      deleteConditionalFormatRule: { sheetId, index: 0 }
    });
  }
  for (const bandedRangeId of existingBandedRangeIds) {
    requests.push({
      deleteBanding: { bandedRangeId }
    });
  }

  // 3. Sheet properties: Freeze top 5 rows (banner + table headers), hide gridlines, ensure row/col bounds, navy tab accent
  requests.push({
    updateSheetProperties: {
      properties: {
        sheetId,
        gridProperties: {
          frozenRowCount: firstDataRowIndex,
          hideGridlines: true,
          rowCount: Math.max(existingRowCount, totalSheetRowsWithData + 25),
          columnCount: Math.max(existingColumnCount, COLUMN_COUNT)
        },
        tabColorStyle: { rgbColor: darkNavy }
      },
      fields: 'gridProperties.frozenRowCount,gridProperties.hideGridlines,gridProperties.rowCount,gridProperties.columnCount,tabColorStyle'
    }
  });

  // 4. Merge report banner sections (ONLY above the filterable data table — never inside data rows)
  const bannerMerges = [
    { startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: COLUMN_COUNT },
    { startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: COLUMN_COUNT },
    { startRowIndex: 2, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: 6 },
    { startRowIndex: 2, endRowIndex: 3, startColumnIndex: 6, endColumnIndex: 15 },
    { startRowIndex: 2, endRowIndex: 3, startColumnIndex: 15, endColumnIndex: COLUMN_COUNT },
    { startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: COLUMN_COUNT }
  ];
  for (const m of bannerMerges) {
    requests.push({
      unmergeCells: { range: { sheetId, ...m } }
    });
    requests.push({
      mergeCells: { range: { sheetId, ...m }, mergeType: 'MERGE_ALL' }
    });
  }

  // 5. Populate & style top executive report banner (Rows 1–4) and table column headers (Row 5)
  requests.push({
    updateCells: {
      range: {
        sheetId,
        startRowIndex: 0,
        endRowIndex: REPORT_HEADER_ROWS + 1,
        startColumnIndex: 0,
        endColumnIndex: COLUMN_COUNT
      },
      fields: 'userEnteredValue,userEnteredFormat',
      rows: [
        // Row 1: Report Title
        {
          values: Array.from({ length: COLUMN_COUNT }, (_, idx) => ({
            userEnteredValue: idx === 0 ? { stringValue: 'LINKEDIN LEAD INTELLIGENCE REPORT' } : { stringValue: '' },
            userEnteredFormat: {
              backgroundColor: darkNavy,
              horizontalAlignment: 'LEFT',
              verticalAlignment: 'MIDDLE',
              padding: { top: 8, bottom: 4, left: 12, right: 12 },
              textFormat: { fontFamily: 'Roboto', fontSize: 14, bold: true, foregroundColor: white }
            }
          }))
        },
        // Row 2: Subtitle
        {
          values: Array.from({ length: COLUMN_COUNT }, (_, idx) => ({
            userEnteredValue: idx === 0 ? { stringValue: 'Generated by SalesPilot' } : { stringValue: '' },
            userEnteredFormat: {
              backgroundColor: slateNavy,
              horizontalAlignment: 'LEFT',
              verticalAlignment: 'MIDDLE',
              padding: { top: 4, bottom: 6, left: 12, right: 12 },
              textFormat: { fontFamily: 'Roboto', fontSize: 10, bold: true, foregroundColor: skyBlueText }
            }
          }))
        },
        // Row 3: Metadata Strip (Client, Export Date, Total Leads)
        {
          values: Array.from({ length: COLUMN_COUNT }, (_, idx) => {
            let label = '';
            if (idx === 0) label = `Client: ${clientName}`;
            else if (idx === 6) label = `Export Date: ${exportDateLabel}`;
            else if (idx === 15) label = `Total Leads: ${totalLeadsInSheet}`;
            return {
              userEnteredValue: { stringValue: label },
              userEnteredFormat: {
                backgroundColor: softBlueTint,
                horizontalAlignment: idx >= 15 ? 'RIGHT' : idx >= 6 ? 'CENTER' : 'LEFT',
                verticalAlignment: 'MIDDLE',
                padding: { top: 5, bottom: 5, left: 12, right: 12 },
                borders: {
                  bottom: { style: 'SOLID_MEDIUM', color: accentBlue }
                },
                textFormat: { fontFamily: 'Roboto', fontSize: 10, bold: true, foregroundColor: deepBlueText }
              }
            };
          })
        },
        // Row 4: Clean Spacer Row
        {
          values: Array.from({ length: COLUMN_COUNT }, () => ({
            userEnteredValue: { stringValue: '' },
            userEnteredFormat: { backgroundColor: white }
          }))
        },
        // Row 5: Table Column Headers
        {
          values: HEADERS.map((h, colIdx) => ({
            userEnteredValue: { stringValue: h },
            userEnteredFormat: {
              backgroundColor: darkNavy,
              horizontalAlignment: CENTERED_COLUMN_INDICES.has(colIdx) ? 'CENTER' : 'LEFT',
              verticalAlignment: 'MIDDLE',
              wrapStrategy: 'WRAP',
              padding: { top: 7, bottom: 7, left: 8, right: 8 },
              borders: {
                bottom: { style: 'SOLID_MEDIUM', color: accentBlue },
                right: { style: 'SOLID', color: slateNavy }
              },
              textFormat: { fontFamily: 'Roboto', fontSize: 10, bold: true, foregroundColor: white }
            }
          }))
        }
      ]
    }
  });

  // 6. Format & hyperlink newly written / converted data rows (N/A, mailto:, tel:, https:// links, numeric scores)
  if (dataRowsForFormatting.length > 0) {
    requests.push({
      updateCells: {
        range: {
          sheetId,
          startRowIndex: dataStartRowIndex,
          endRowIndex: dataStartRowIndex + dataRowsForFormatting.length,
          startColumnIndex: 0,
          endColumnIndex: COLUMN_COUNT
        },
        fields: 'userEnteredValue,userEnteredFormat',
        rows: dataRowsForFormatting.map((r) => ({
          values: buildFormattedRowCells(r)
        }))
      }
    });
  }

  // 7. Apply consistent borders, vertical alignment, and text wrapping across the full table via repeatCell
  requests.push({
    repeatCell: {
      range: {
        sheetId,
        startRowIndex: firstDataRowIndex,
        endRowIndex: totalSheetRowsWithData,
        startColumnIndex: 0,
        endColumnIndex: COLUMN_COUNT
      },
      cell: {
        userEnteredFormat: {
          verticalAlignment: 'MIDDLE',
          borders: {
            top: { style: 'SOLID', color: subtleBorderColor },
            bottom: { style: 'SOLID', color: subtleBorderColor },
            left: { style: 'SOLID', color: subtleBorderColor },
            right: { style: 'SOLID', color: subtleBorderColor }
          }
        }
      },
      fields: 'userEnteredFormat(verticalAlignment,borders)'
    }
  });

  // Visible outer box borders around top executive banner and full Leads data table
  const outerBoxBorder = { style: 'SOLID_MEDIUM', color: darkNavy };
  requests.push(
    {
      updateBorders: {
        range: {
          sheetId,
          startRowIndex: 0,
          endRowIndex: 3,
          startColumnIndex: 0,
          endColumnIndex: COLUMN_COUNT
        },
        top: outerBoxBorder,
        bottom: outerBoxBorder,
        left: outerBoxBorder,
        right: outerBoxBorder
      }
    },
    {
      updateBorders: {
        range: {
          sheetId,
          startRowIndex: headerRowIndex,
          endRowIndex: totalSheetRowsWithData,
          startColumnIndex: 0,
          endColumnIndex: COLUMN_COUNT
        },
        top: outerBoxBorder,
        bottom: outerBoxBorder,
        left: outerBoxBorder,
        right: outerBoxBorder
      }
    }
  );

  // Explicit wrap strategy for long text/URL columns
  for (const colIdx of WRAPPED_COLUMN_INDICES) {
    requests.push({
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: firstDataRowIndex,
          endRowIndex: totalSheetRowsWithData,
          startColumnIndex: colIdx,
          endColumnIndex: colIdx + 1
        },
        cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } },
        fields: 'userEnteredFormat.wrapStrategy'
      }
    });
  }

  // 8. Column widths (content-aware with recommended widths & max caps) + Row heights
  const widths = computeOptimalColumnWidths(allDataRowsForWidths);
  widths.forEach((pixelSize, colIdx) => {
    requests.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: colIdx, endIndex: colIdx + 1 },
        properties: { pixelSize },
        fields: 'pixelSize'
      }
    });
  });

  const maxDataCellLines = allDataRowsForWidths.reduce((maxLines, row) => {
    let rowMax = 1;
    for (const colIdx of WRAPPED_COLUMN_INDICES) {
      const val = String(row?.[colIdx] ?? '').trim();
      if (val.length > 45) {
        const colPx = widths[colIdx] || 220;
        const charsPerLine = Math.max(24, Math.floor(colPx / 7));
        const lines = Math.ceil(val.length / charsPerLine);
        if (lines > rowMax) rowMax = lines;
      }
    }
    return Math.max(maxLines, rowMax);
  }, 1);
  const dynamicDataRowHeight = Math.max(36, Math.min(84, 18 + maxDataCellLines * 16));

  const rowHeights: Array<{ start: number; end: number; px: number }> = [
    { start: 0, end: 1, px: 38 },
    { start: 1, end: 2, px: 24 },
    { start: 2, end: 3, px: 28 },
    { start: 3, end: 4, px: 10 },
    { start: 4, end: 5, px: 36 },
    { start: firstDataRowIndex, end: totalSheetRowsWithData, px: dynamicDataRowHeight }
  ];
  for (const rh of rowHeights) {
    if (rh.end > rh.start) {
      requests.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: 'ROWS', startIndex: rh.start, endIndex: rh.end },
          properties: { pixelSize: rh.px },
          fields: 'pixelSize'
        }
      });
    }
  }

  // 9. Alternating light row banding on the data table
  requests.push({
    addBanding: {
      bandedRange: {
        range: {
          sheetId,
          startRowIndex: headerRowIndex,
          endRowIndex: totalSheetRowsWithData,
          startColumnIndex: 0,
          endColumnIndex: COLUMN_COUNT
        },
        rowProperties: {
          headerColor: darkNavy,
          firstBandColor: white,
          secondBandColor: altBandTint
        }
      }
    }
  });

  // 10. Enable filter & sorting across all 25 columns of the data table
  requests.push({
    setBasicFilter: {
      filter: {
        range: {
          sheetId,
          startRowIndex: headerRowIndex,
          endRowIndex: totalSheetRowsWithData,
          startColumnIndex: 0,
          endColumnIndex: COLUMN_COUNT
        }
      }
    }
  });

  // 11. Conditional formatting rules for verification statuses, outreach status, relevance scores & N/A
  const emeraldBg = { red: 0.863, green: 0.988, blue: 0.906 }; // #DCFCE7
  const emeraldFg = { red: 0.086, green: 0.396, blue: 0.204 }; // #166534
  const amberBg = { red: 0.996, green: 0.953, blue: 0.78 }; // #FEF3C7
  const amberFg = { red: 0.573, green: 0.251, blue: 0.055 }; // #92400E
  const roseBg = { red: 0.996, green: 0.886, blue: 0.886 }; // #FEE2E2
  const roseFg = { red: 0.6, green: 0.106, blue: 0.106 }; // #991B1B
  const slateBg = { red: 0.945, green: 0.961, blue: 0.976 }; // #F1F5F9
  const slateFg = { red: 0.278, green: 0.333, blue: 0.412 }; // #475569
  const blueBg = { red: 0.859, green: 0.918, blue: 0.996 }; // #DBEAFE
  const blueFg = { red: 0.118, green: 0.251, blue: 0.686 }; // #1E40AF

  // Status Columns: Instagram Verification Status (16) & Verification Status (20)
  for (const statusCol of [16, 20]) {
    requests.push(
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Verified'], emeraldBg, emeraldFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Source Confirmed'], emeraldBg, emeraldFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Available'], emeraldBg, emeraldFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Needs Review'], amberBg, amberFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Unverified'], amberBg, amberFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Not Found'], roseBg, roseFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Not found'], roseBg, roseFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Lookup Failed'], roseBg, roseFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, firstDataRowIndex, 'TEXT_CONTAINS', ['Not listed'], slateBg, slateFg, false)
    );
  }

  // Outreach Status (col 23)
  requests.push(
    buildConditionalRule(sheetId, 23, 24, firstDataRowIndex, 'TEXT_EQ', ['Interested'], emeraldBg, emeraldFg),
    buildConditionalRule(sheetId, 23, 24, firstDataRowIndex, 'TEXT_EQ', ['Converted'], emeraldBg, emeraldFg),
    buildConditionalRule(sheetId, 23, 24, firstDataRowIndex, 'TEXT_EQ', ['Contacted'], blueBg, blueFg),
    buildConditionalRule(sheetId, 23, 24, firstDataRowIndex, 'TEXT_EQ', ['Not Contacted'], slateBg, slateFg, false)
  );

  // Relevance Score (col 18) readability pills
  requests.push(
    buildConditionalRule(sheetId, 18, 19, firstDataRowIndex, 'NUMBER_GREATER_THAN_EQ', ['80'], emeraldBg, emeraldFg),
    buildConditionalRule(sheetId, 18, 19, firstDataRowIndex, 'NUMBER_BETWEEN', ['50', '79'], blueBg, blueFg),
    buildConditionalRule(sheetId, 18, 19, firstDataRowIndex, 'NUMBER_LESS', ['50'], slateBg, slateFg, false)
  );

  return requests;
}

export interface LeadVerificationBreakdown {
  phoneStatus: FieldVerificationStatus;
  emailStatus: FieldVerificationStatus;
  websiteStatus: FieldVerificationStatus;
  instagramStatus: FieldVerificationStatus;
  linkedInStatus: FieldVerificationStatus;
  instagramDetailLabel: string;
  linkedInDetailLabel: string;
}

export interface LeadOverviewMetrics {
  totalNewLeads: number;
  verifiedLeads: number;
  leadsRequiringVerification: number;
  missingContactDetails: number;
}

/**
 * Resolves per-channel verification statuses while strictly preserving VERIFIED,
 * FOUND_NOT_VERIFIED, and NOT_FOUND without auto-marking discovered info as verified.
 */
export function resolveLeadVerificationBreakdown(rawLead: LeadRecord | Record<string, any>): LeadVerificationBreakdown {
  const l = normalizeLeadRecord(rawLead as any);

  const phoneStatus: FieldVerificationStatus = l.phoneVerificationStatus
    ? l.phoneVerificationStatus
    : l.businessPhone && l.businessPhone.trim().length > 0
    ? 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const emailStatus: FieldVerificationStatus = l.emailVerificationStatus
    ? l.emailVerificationStatus
    : l.businessEmail && l.businessEmail.trim().length > 0
    ? 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const websiteStatus: FieldVerificationStatus = l.websiteVerificationStatus
    ? l.websiteVerificationStatus
    : isValidHttpUrl(l.businessWebsite)
    ? 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const hasInstagram = Boolean(
    (l.instagramProfileUrl && isValidHttpUrl(l.instagramProfileUrl)) ||
      (l.instagramUsername && l.instagramUsername.trim().length > 0)
  );
  const isInstagramVerified =
    l.instagramVerificationStatus === 'Verified' ||
    l.instagramPlatformStatus === 'Platform Verified';

  const instagramStatus: FieldVerificationStatus = isInstagramVerified
    ? 'VERIFIED'
    : hasInstagram && l.instagramVerificationStatus !== 'Not Found' && l.instagramPlatformStatus !== 'Not Found (404)'
    ? 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const instagramDetailLabel =
    instagramStatus === 'VERIFIED'
      ? 'VERIFIED'
      : instagramStatus === 'FOUND_NOT_VERIFIED'
      ? l.instagramVerificationStatus && l.instagramVerificationStatus !== 'Not Checked'
        ? `FOUND_NOT_VERIFIED (${l.instagramVerificationStatus})`
        : 'FOUND_NOT_VERIFIED'
      : 'NOT_FOUND';

  const hasGenuineLinkedIn = isGenuineLinkedInProfileUrl(l.linkedInProfileUrl || l.profileUrl);
  const linkedInStatus: FieldVerificationStatus = l.linkedInVerificationStatus
    ? l.linkedInVerificationStatus
    : hasGenuineLinkedIn
    ? 'FOUND_NOT_VERIFIED'
    : 'NOT_FOUND';

  const linkedInDetailLabel = linkedInStatus;

  return {
    phoneStatus,
    emailStatus,
    websiteStatus,
    instagramStatus,
    linkedInStatus,
    instagramDetailLabel,
    linkedInDetailLabel
  };
}

/**
 * Computes Section A Lead Overview KPIs strictly from the exported lead records.
 */
export function computeLeadOverviewMetrics(leads: LeadRecord[]): LeadOverviewMetrics {
  let verifiedLeads = 0;
  let leadsRequiringVerification = 0;
  let missingContactDetails = 0;

  for (const lead of leads) {
    const b = resolveLeadVerificationBreakdown(lead);
    const statuses = [b.phoneStatus, b.emailStatus, b.websiteStatus, b.instagramStatus, b.linkedInStatus];
    if (statuses.some((s) => s === 'VERIFIED')) {
      verifiedLeads++;
    }
    if (statuses.some((s) => s === 'FOUND_NOT_VERIFIED')) {
      leadsRequiringVerification++;
    }
    if (b.phoneStatus === 'NOT_FOUND' && b.emailStatus === 'NOT_FOUND') {
      missingContactDetails++;
    }
  }

  return {
    totalNewLeads: leads.length,
    verifiedLeads,
    leadsRequiringVerification,
    missingContactDetails
  };
}

export const STRUCTURED_REPORT_HEADERS = [
  // B. Business Information (0..8)
  'Business Name',
  'Category',
  'Country',
  'State',
  'City',
  'Address',
  'Website',
  'Phone',
  'Email',
  // C. Social Media (9..12)
  'Instagram Profile',
  'Instagram Verification Status',
  'LinkedIn Profile',
  'LinkedIn Verification Status',
  // D. Verification (13..19)
  'Phone Status',
  'Email Status',
  'Website Status',
  'Instagram Status',
  'LinkedIn Status',
  'Source',
  'Last Verified Date'
];

const STRUCTURED_COL_COUNT = STRUCTURED_REPORT_HEADERS.length; // 20 (A..T)
const STRUCTURED_TABLE_HEADER_ROW = 8; // 0-based index (Row 9 in Sheets UI)
const STRUCTURED_FIRST_DATA_ROW = 9; // 0-based index (Row 10 in Sheets UI)
const STRUCTURED_WRAPPED_COLS = new Set([0, 1, 5, 6, 8, 9, 10, 11, 18]);
const STRUCTURED_CENTERED_COLS = new Set([2, 3, 10, 12, 13, 14, 15, 16, 17, 19]);

const STRUCTURED_COL_BOUNDS: Record<number, { base: number; min: number; max: number }> = {
  0: { base: 210, min: 180, max: 250 }, // Business Name
  1: { base: 170, min: 140, max: 220 }, // Category
  2: { base: 125, min: 110, max: 155 }, // Country
  3: { base: 120, min: 100, max: 150 }, // State
  4: { base: 135, min: 115, max: 170 }, // City
  5: { base: 240, min: 200, max: 290 }, // Address
  6: { base: 230, min: 195, max: 270 }, // Website
  7: { base: 165, min: 145, max: 195 }, // Phone
  8: { base: 225, min: 195, max: 260 }, // Email
  9: { base: 235, min: 200, max: 275 }, // Instagram Profile
  10: { base: 215, min: 185, max: 250 }, // Instagram Verification Status
  11: { base: 235, min: 200, max: 275 }, // LinkedIn Profile
  12: { base: 185, min: 165, max: 220 }, // LinkedIn Verification Status
  13: { base: 155, min: 140, max: 175 }, // Phone Status
  14: { base: 155, min: 140, max: 175 }, // Email Status
  15: { base: 155, min: 140, max: 175 }, // Website Status
  16: { base: 155, min: 140, max: 175 }, // Instagram Status
  17: { base: 155, min: 140, max: 175 }, // LinkedIn Status
  18: { base: 215, min: 180, max: 260 }, // Source
  19: { base: 165, min: 145, max: 195 } // Last Verified Date
};

export function buildStructuredReportRowCells(rawLead: LeadRecord | Record<string, any>): any[] {
  const l = normalizeLeadRecord(rawLead as any);
  const v = resolveLeadVerificationBreakdown(l);

  const genuineLinkedInUrl = isGenuineLinkedInProfileUrl(l.linkedInProfileUrl)
    ? l.linkedInProfileUrl
    : isGenuineLinkedInProfileUrl(l.profileUrl)
    ? l.profileUrl
    : '';

  const instagramUrl = l.instagramProfileUrl && isValidHttpUrl(l.instagramProfileUrl)
    ? l.instagramProfileUrl
    : '';
  const instagramText = instagramUrl
    ? instagramUrl
    : l.instagramUsername
    ? `@${l.instagramUsername.replace(/^@/, '')}`
    : '';

  const sourceUrl = isValidHttpUrl(l.profileUrl)
    ? l.profileUrl
    : isValidHttpUrl(l.contactPageUrl)
    ? l.contactPageUrl
    : isValidHttpUrl(l.contactSource)
    ? l.contactSource
    : '';
  const sourceLabel = l.source || l.enrichmentSource || sourceUrl || '';
  const lastVerifiedLabel = l.lastVerifiedAt
    ? l.lastVerifiedAt.replace('T', ' ').slice(0, 16)
    : '';

  const rawValues: string[] = [
    l.companyName || l.fullName || '',     // 0 Business Name
    l.businessCategory || l.currentJobTitle || '', // 1 Category
    l.businessCountry || l.location || '', // 2 Country
    l.businessState || '',                 // 3 State
    l.businessCity || '',                  // 4 City
    l.businessAddress || '',               // 5 Address
    l.businessWebsite || '',               // 6 Website
    l.businessPhone || '',                 // 7 Phone
    l.businessEmail || '',                 // 8 Email
    instagramText,                         // 9 Instagram Profile
    v.instagramDetailLabel,                // 10 Instagram Verification Status
    genuineLinkedInUrl,                    // 11 LinkedIn Profile
    v.linkedInDetailLabel,                 // 12 LinkedIn Verification Status
    v.phoneStatus,                         // 13 Phone Status
    v.emailStatus,                         // 14 Email Status
    v.websiteStatus,                       // 15 Website Status
    v.instagramStatus,                     // 16 Instagram Status
    v.linkedInStatus,                      // 17 LinkedIn Status
    sourceLabel,                           // 18 Source
    lastVerifiedLabel                      // 19 Last Verified Date
  ];

  const baseFontFamily = 'Roboto';
  const linkColor = { red: 0.114, green: 0.306, blue: 0.847 };
  const mutedColor = { red: 0.58, green: 0.639, blue: 0.722 };
  const textColor = { red: 0.059, green: 0.09, blue: 0.165 };

  return rawValues.map((val, colIdx) => {
    const strVal = String(val ?? '').trim();
    const isCentered = STRUCTURED_CENTERED_COLS.has(colIdx);
    const isWrapped = STRUCTURED_WRAPPED_COLS.has(colIdx);
    const baseFormat = {
      horizontalAlignment: isCentered ? 'CENTER' : 'LEFT',
      verticalAlignment: 'MIDDLE',
      wrapStrategy: isWrapped ? 'WRAP' : 'CLIP',
      padding: { top: 6, bottom: 6, left: 8, right: 8 },
      textFormat: {
        fontFamily: baseFontFamily,
        fontSize: 10,
        foregroundColor: textColor
      }
    };

    if (!strVal || strVal.toLowerCase() === 'unavailable' || strVal.toLowerCase() === 'n/a') {
      return {
        userEnteredValue: { stringValue: 'N/A' },
        userEnteredFormat: {
          ...baseFormat,
          textFormat: {
            fontFamily: baseFontFamily,
            fontSize: 10,
            italic: true,
            foregroundColor: mutedColor
          }
        }
      };
    }

    // Clickable URL links: Website (6), Instagram Profile (9), LinkedIn Profile (11)
    if ((colIdx === 6 || colIdx === 9 || colIdx === 11) && isValidHttpUrl(strVal)) {
      return {
        userEnteredValue: {
          formulaValue: `=HYPERLINK("${escapeFormulaString(strVal)}", "${escapeFormulaString(strVal)}")`
        },
        userEnteredFormat: {
          ...baseFormat,
          textFormat: {
            fontFamily: baseFontFamily,
            fontSize: 10,
            underline: true,
            foregroundColor: linkColor
          }
        }
      };
    }

    // Clickable Source link when valid source URL is present (col 18)
    if (colIdx === 18 && sourceUrl && isValidHttpUrl(sourceUrl)) {
      return {
        userEnteredValue: {
          formulaValue: `=HYPERLINK("${escapeFormulaString(sourceUrl)}", "${escapeFormulaString(strVal)}")`
        },
        userEnteredFormat: {
          ...baseFormat,
          textFormat: {
            fontFamily: baseFontFamily,
            fontSize: 10,
            underline: true,
            foregroundColor: linkColor
          }
        }
      };
    }

    // Clickable mailto: link for Email (col 8)
    if (colIdx === 8 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(strVal)) {
      return {
        userEnteredValue: {
          formulaValue: `=HYPERLINK("mailto:${escapeFormulaString(strVal)}", "${escapeFormulaString(strVal)}")`
        },
        userEnteredFormat: {
          ...baseFormat,
          textFormat: {
            fontFamily: baseFontFamily,
            fontSize: 10,
            underline: true,
            foregroundColor: linkColor
          }
        }
      };
    }

    // Clickable tel: link for Phone (col 7)
    if (colIdx === 7) {
      const dialable = cleanDialablePhone(strVal);
      if (dialable) {
        return {
          userEnteredValue: {
            formulaValue: `=HYPERLINK("tel:${escapeFormulaString(dialable)}", "${escapeFormulaString(strVal)}")`
          },
          userEnteredFormat: {
            ...baseFormat,
            textFormat: {
              fontFamily: baseFontFamily,
              fontSize: 10,
              underline: true,
              foregroundColor: linkColor
            }
          }
        };
      }
    }

    return {
      userEnteredValue: { stringValue: escapeValue(strVal) },
      userEnteredFormat: {
        ...baseFormat,
        textFormat: {
          fontFamily: baseFontFamily,
          fontSize: 10,
          bold: colIdx === 0,
          foregroundColor: textColor
        }
      }
    };
  });
}

export function computeStructuredColumnWidths(leads: LeadRecord[]): number[] {
  const sampleRows = leads.map((l) => {
    const v = resolveLeadVerificationBreakdown(l);
    return [
      l.companyName || l.fullName || '',
      l.businessCategory || l.currentJobTitle || '',
      l.businessCountry || l.location || '',
      l.businessState || '',
      l.businessCity || '',
      l.businessAddress || '',
      l.businessWebsite || '',
      l.businessPhone || '',
      l.businessEmail || '',
      l.instagramProfileUrl || (l.instagramUsername ? `@${l.instagramUsername}` : ''),
      v.instagramDetailLabel,
      l.linkedInProfileUrl || '',
      v.linkedInDetailLabel,
      v.phoneStatus,
      v.emailStatus,
      v.websiteStatus,
      v.instagramStatus,
      v.linkedInStatus,
      l.source || l.profileUrl || '',
      l.lastVerifiedAt || ''
    ];
  });

  return STRUCTURED_REPORT_HEADERS.map((header, colIdx) => {
    const bounds = STRUCTURED_COL_BOUNDS[colIdx] || { base: 165, min: 135, max: 245 };
    let maxLen = header.length;
    for (const row of sampleRows) {
      const text = String(row?.[colIdx] ?? '').trim();
      if (text.length > maxLen) maxLen = text.length;
    }
    const estimated = Math.round(maxLen * 7.2 + 28);
    return Math.max(bounds.min, Math.min(bounds.max, Math.max(bounds.base, estimated)));
  });
}

export interface StructuredReportFormatContext {
  sheetId: number;
  sheetTitle?: string;
  clientName: string;
  exportModeLabel: string;
  exportDateLabel: string;
  leads: LeadRecord[];
  needsCreateSheet: boolean;
  existingRowCount?: number;
  existingColumnCount?: number;
  existingBandedRangeIds?: number[];
  existingConditionalFormatCount?: number;
}

/**
 * Builds Google Sheets API v4 requests for the 4-section "Lead Report" tab:
 * A. Lead Overview, B. Business Information, C. Social Media, D. Verification
 * with outer box borders, cell borders, frozen filterable header row, wrapping,
 * alternating rows, clickable links, and preserved verification statuses.
 */
export function buildStructuredReportRequests(ctx: StructuredReportFormatContext): any[] {
  const {
    sheetId,
    sheetTitle = 'Lead Report',
    clientName,
    exportModeLabel,
    exportDateLabel,
    leads,
    needsCreateSheet,
    existingRowCount = 1000,
    existingColumnCount = STRUCTURED_COL_COUNT,
    existingBandedRangeIds = [],
    existingConditionalFormatCount = 0
  } = ctx;

  const overview = computeLeadOverviewMetrics(leads);
  const totalEndRow = STRUCTURED_FIRST_DATA_ROW + Math.max(1, leads.length);

  const darkNavy = { red: 0.059, green: 0.09, blue: 0.165 }; // #0F172A
  const slateNavy = { red: 0.118, green: 0.161, blue: 0.231 }; // #1E293B
  const indigoBanner = { red: 0.118, green: 0.227, blue: 0.541 }; // #1E3A8A
  const violetBanner = { red: 0.298, green: 0.114, blue: 0.584 }; // #4C1D95
  const tealBanner = { red: 0.024, green: 0.373, blue: 0.275 }; // #065F46
  const accentBlue = { red: 0.145, green: 0.388, blue: 0.922 }; // #2563EB
  const softBlueTint = { red: 0.937, green: 0.965, blue: 1.0 }; // #EFF6FF
  const kpiHeaderBg = { red: 0.886, green: 0.91, blue: 0.941 }; // #E2E8F0
  const white = { red: 1, green: 1, blue: 1 };
  const altBandTint = { red: 0.973, green: 0.98, blue: 0.988 }; // #F8FAFC
  const subtleBorderColor = { red: 0.796, green: 0.835, blue: 0.882 }; // #CBD5E1
  const deepBlueText = { red: 0.118, green: 0.227, blue: 0.541 };

  const emeraldBg = { red: 0.863, green: 0.988, blue: 0.906 };
  const emeraldFg = { red: 0.086, green: 0.396, blue: 0.204 };
  const amberBg = { red: 0.996, green: 0.953, blue: 0.78 };
  const amberFg = { red: 0.573, green: 0.251, blue: 0.055 };
  const roseBg = { red: 0.996, green: 0.886, blue: 0.886 };
  const roseFg = { red: 0.6, green: 0.106, blue: 0.106 };

  const requests: any[] = [];

  if (needsCreateSheet) {
    requests.push({
      addSheet: {
        properties: {
          sheetId,
          title: sheetTitle,
          index: 1,
          gridProperties: {
            rowCount: Math.max(1000, STRUCTURED_FIRST_DATA_ROW + leads.length + 25),
            columnCount: STRUCTURED_COL_COUNT,
            frozenRowCount: STRUCTURED_FIRST_DATA_ROW,
            hideGridlines: true
          },
          tabColorStyle: { rgbColor: tealBanner }
        }
      }
    });
  } else {
    for (let i = 0; i < existingConditionalFormatCount; i++) {
      requests.push({ deleteConditionalFormatRule: { sheetId, index: 0 } });
    }
    for (const bandedRangeId of existingBandedRangeIds) {
      requests.push({ deleteBanding: { bandedRangeId } });
    }
    // Clear previous data rows on existing Lead Report tab within current bounds
    const clearEnd = Math.max(STRUCTURED_FIRST_DATA_ROW + 1, Math.min(existingRowCount, Math.max(500, totalEndRow + 50)));
    requests.push({
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: STRUCTURED_FIRST_DATA_ROW,
          endRowIndex: clearEnd,
          startColumnIndex: 0,
          endColumnIndex: Math.min(existingColumnCount, STRUCTURED_COL_COUNT)
        },
        cell: {},
        fields: 'userEnteredValue,userEnteredFormat'
      }
    });
  }

  // Sheet properties: freeze header row (index 8 -> frozenRowCount 9), hide gridlines, ensure row/col bounds
  requests.push({
    updateSheetProperties: {
      properties: {
        sheetId,
        gridProperties: {
          frozenRowCount: STRUCTURED_FIRST_DATA_ROW,
          hideGridlines: true,
          rowCount: Math.max(existingRowCount, totalEndRow + 25),
          columnCount: Math.max(existingColumnCount, STRUCTURED_COL_COUNT)
        },
        tabColorStyle: { rgbColor: tealBanner }
      },
      fields: 'gridProperties.frozenRowCount,gridProperties.hideGridlines,gridProperties.rowCount,gridProperties.columnCount,tabColorStyle'
    }
  });

  // Top banner, Section A Overview, and Section B/C/D Group Header merges (ONLY rows 0..7, never >= 8)
  const merges = [
    { startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: STRUCTURED_COL_COUNT },
    { startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 7 },
    { startRowIndex: 1, endRowIndex: 2, startColumnIndex: 7, endColumnIndex: 14 },
    { startRowIndex: 1, endRowIndex: 2, startColumnIndex: 14, endColumnIndex: STRUCTURED_COL_COUNT },
    { startRowIndex: 2, endRowIndex: 3, startColumnIndex: 0, endColumnIndex: STRUCTURED_COL_COUNT },
    // Section A: Lead Overview boxed card (cols 0..8)
    { startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 8 },
    { startRowIndex: 4, endRowIndex: 5, startColumnIndex: 0, endColumnIndex: 2 },
    { startRowIndex: 4, endRowIndex: 5, startColumnIndex: 2, endColumnIndex: 4 },
    { startRowIndex: 4, endRowIndex: 5, startColumnIndex: 4, endColumnIndex: 6 },
    { startRowIndex: 4, endRowIndex: 5, startColumnIndex: 6, endColumnIndex: 8 },
    { startRowIndex: 5, endRowIndex: 6, startColumnIndex: 0, endColumnIndex: 2 },
    { startRowIndex: 5, endRowIndex: 6, startColumnIndex: 2, endColumnIndex: 4 },
    { startRowIndex: 5, endRowIndex: 6, startColumnIndex: 4, endColumnIndex: 6 },
    { startRowIndex: 5, endRowIndex: 6, startColumnIndex: 6, endColumnIndex: 8 },
    { startRowIndex: 6, endRowIndex: 7, startColumnIndex: 0, endColumnIndex: STRUCTURED_COL_COUNT },
    // Section B/C/D Header Banners (row 7)
    { startRowIndex: 7, endRowIndex: 8, startColumnIndex: 0, endColumnIndex: 9 },
    { startRowIndex: 7, endRowIndex: 8, startColumnIndex: 9, endColumnIndex: 13 },
    { startRowIndex: 7, endRowIndex: 8, startColumnIndex: 13, endColumnIndex: 20 }
  ];

  for (const m of merges) {
    if (!needsCreateSheet) {
      requests.push({ unmergeCells: { range: { sheetId, ...m } } });
    }
    requests.push({ mergeCells: { range: { sheetId, ...m }, mergeType: 'MERGE_ALL' } });
  }

  // Write top banner, Section A KPIs, Section B/C/D headers, and row 8 column headings
  const kpiLabels = [
    { startCol: 0, label: 'Total New Leads', val: overview.totalNewLeads, bg: softBlueTint, fg: deepBlueText },
    { startCol: 2, label: 'Verified Leads', val: overview.verifiedLeads, bg: emeraldBg, fg: emeraldFg },
    { startCol: 4, label: 'Leads Requiring Verification', val: overview.leadsRequiringVerification, bg: amberBg, fg: amberFg },
    { startCol: 6, label: 'Missing Contact Details', val: overview.missingContactDetails, bg: roseBg, fg: roseFg }
  ];

  requests.push({
    updateCells: {
      range: {
        sheetId,
        startRowIndex: 0,
        endRowIndex: STRUCTURED_FIRST_DATA_ROW,
        startColumnIndex: 0,
        endColumnIndex: STRUCTURED_COL_COUNT
      },
      fields: 'userEnteredValue,userEnteredFormat',
      rows: [
        // Row 0: Title
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, (_, idx) => ({
            userEnteredValue: idx === 0 ? { stringValue: 'B2B LEAD INTELLIGENCE & VERIFICATION REPORT' } : { stringValue: '' },
            userEnteredFormat: {
              backgroundColor: darkNavy,
              horizontalAlignment: 'LEFT',
              verticalAlignment: 'MIDDLE',
              padding: { top: 8, bottom: 8, left: 12, right: 12 },
              textFormat: { fontFamily: 'Roboto', fontSize: 14, bold: true, foregroundColor: white }
            }
          }))
        },
        // Row 1: Metadata strip
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, (_, idx) => {
            let text = '';
            if (idx === 0) text = `Client: ${clientName}`;
            else if (idx === 7) text = `Scope: ${exportModeLabel}`;
            else if (idx === 14) text = `Generated: ${exportDateLabel}`;
            return {
              userEnteredValue: { stringValue: text },
              userEnteredFormat: {
                backgroundColor: softBlueTint,
                horizontalAlignment: idx >= 14 ? 'RIGHT' : idx >= 7 ? 'CENTER' : 'LEFT',
                verticalAlignment: 'MIDDLE',
                padding: { top: 5, bottom: 5, left: 12, right: 12 },
                textFormat: { fontFamily: 'Roboto', fontSize: 10, bold: true, foregroundColor: deepBlueText }
              }
            };
          })
        },
        // Row 2: Spacer
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, () => ({
            userEnteredValue: { stringValue: '' },
            userEnteredFormat: { backgroundColor: white }
          }))
        },
        // Row 3: Section A Header
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, (_, idx) => ({
            userEnteredValue: idx === 0 ? { stringValue: 'A. LEAD OVERVIEW' } : { stringValue: '' },
            userEnteredFormat: {
              backgroundColor: idx < 8 ? slateNavy : white,
              horizontalAlignment: 'LEFT',
              verticalAlignment: 'MIDDLE',
              padding: { top: 6, bottom: 6, left: 10, right: 10 },
              textFormat: { fontFamily: 'Roboto', fontSize: 10, bold: true, foregroundColor: white }
            }
          }))
        },
        // Row 4: Overview KPI Labels
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, (_, idx) => {
            const kpi = kpiLabels.find((k) => idx >= k.startCol && idx < k.startCol + 2);
            return {
              userEnteredValue: kpi && idx === kpi.startCol ? { stringValue: kpi.label } : { stringValue: '' },
              userEnteredFormat: {
                backgroundColor: kpi ? kpiHeaderBg : white,
                horizontalAlignment: 'CENTER',
                verticalAlignment: 'MIDDLE',
                padding: { top: 5, bottom: 5, left: 6, right: 6 },
                textFormat: { fontFamily: 'Roboto', fontSize: 9, bold: true, foregroundColor: darkNavy }
              }
            };
          })
        },
        // Row 5: Overview KPI Counts
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, (_, idx) => {
            const kpi = kpiLabels.find((k) => idx >= k.startCol && idx < k.startCol + 2);
            return {
              userEnteredValue: kpi && idx === kpi.startCol ? { numberValue: kpi.val } : { stringValue: '' },
              userEnteredFormat: {
                backgroundColor: kpi ? kpi.bg : white,
                horizontalAlignment: 'CENTER',
                verticalAlignment: 'MIDDLE',
                numberFormat: kpi ? { type: 'NUMBER', pattern: '#,##0' } : undefined,
                textFormat: kpi
                  ? { fontFamily: 'Roboto', fontSize: 13, bold: true, foregroundColor: kpi.fg }
                  : { fontFamily: 'Roboto', fontSize: 10 }
              }
            };
          })
        },
        // Row 6: Spacer
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, () => ({
            userEnteredValue: { stringValue: '' },
            userEnteredFormat: { backgroundColor: white }
          }))
        },
        // Row 7: Section B, C, D Banners
        {
          values: Array.from({ length: STRUCTURED_COL_COUNT }, (_, idx) => {
            let label = '';
            let bg = indigoBanner;
            if (idx < 9) {
              if (idx === 0) label = 'B. BUSINESS INFORMATION';
              bg = indigoBanner;
            } else if (idx < 13) {
              if (idx === 9) label = 'C. SOCIAL MEDIA';
              bg = violetBanner;
            } else {
              if (idx === 13) label = 'D. VERIFICATION';
              bg = tealBanner;
            }
            return {
              userEnteredValue: { stringValue: label },
              userEnteredFormat: {
                backgroundColor: bg,
                horizontalAlignment: 'CENTER',
                verticalAlignment: 'MIDDLE',
                padding: { top: 6, bottom: 6, left: 8, right: 8 },
                textFormat: { fontFamily: 'Roboto', fontSize: 10, bold: true, foregroundColor: white }
              }
            };
          })
        },
        // Row 8: Column Headings (Frozen & Filterable)
        {
          values: STRUCTURED_REPORT_HEADERS.map((h, colIdx) => ({
            userEnteredValue: { stringValue: h },
            userEnteredFormat: {
              backgroundColor: darkNavy,
              horizontalAlignment: STRUCTURED_CENTERED_COLS.has(colIdx) ? 'CENTER' : 'LEFT',
              verticalAlignment: 'MIDDLE',
              wrapStrategy: 'WRAP',
              padding: { top: 7, bottom: 7, left: 8, right: 8 },
              borders: {
                bottom: { style: 'SOLID_MEDIUM', color: accentBlue },
                right: { style: 'SOLID', color: slateNavy }
              },
              textFormat: { fontFamily: 'Roboto', fontSize: 10, bold: true, foregroundColor: white }
            }
          }))
        }
      ]
    }
  });

  // Data Rows (starting at row index 9)
  if (leads.length > 0) {
    requests.push({
      updateCells: {
        range: {
          sheetId,
          startRowIndex: STRUCTURED_FIRST_DATA_ROW,
          endRowIndex: STRUCTURED_FIRST_DATA_ROW + leads.length,
          startColumnIndex: 0,
          endColumnIndex: STRUCTURED_COL_COUNT
        },
        fields: 'userEnteredValue,userEnteredFormat',
        rows: leads.map((lead) => ({
          values: buildStructuredReportRowCells(lead)
        }))
      }
    });
  }

  // Borders on every cell inside Section A Overview and Section B/C/D Table
  const cellBorder = { style: 'SOLID', color: subtleBorderColor };
  const sectionBoxBorder = { style: 'SOLID_MEDIUM', color: darkNavy };

  requests.push(
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 3, endRowIndex: 6, startColumnIndex: 0, endColumnIndex: 8 },
        cell: {
          userEnteredFormat: {
            borders: { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder }
          }
        },
        fields: 'userEnteredFormat.borders'
      }
    },
    {
      repeatCell: {
        range: {
          sheetId,
          startRowIndex: STRUCTURED_TABLE_HEADER_ROW,
          endRowIndex: totalEndRow,
          startColumnIndex: 0,
          endColumnIndex: STRUCTURED_COL_COUNT
        },
        cell: {
          userEnteredFormat: {
            verticalAlignment: 'MIDDLE',
            borders: { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder }
          }
        },
        fields: 'userEnteredFormat(verticalAlignment,borders)'
      }
    }
  );

  // Outer visible box borders around Title, Section A Overview, Section B, Section C, Section D
  requests.push(
    {
      updateBorders: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: STRUCTURED_COL_COUNT },
        top: sectionBoxBorder,
        bottom: sectionBoxBorder,
        left: sectionBoxBorder,
        right: sectionBoxBorder
      }
    },
    {
      updateBorders: {
        range: { sheetId, startRowIndex: 3, endRowIndex: 6, startColumnIndex: 0, endColumnIndex: 8 },
        top: sectionBoxBorder,
        bottom: sectionBoxBorder,
        left: sectionBoxBorder,
        right: sectionBoxBorder
      }
    },
    {
      updateBorders: {
        range: { sheetId, startRowIndex: 7, endRowIndex: totalEndRow, startColumnIndex: 0, endColumnIndex: 9 },
        top: sectionBoxBorder,
        bottom: sectionBoxBorder,
        left: sectionBoxBorder,
        right: sectionBoxBorder
      }
    },
    {
      updateBorders: {
        range: { sheetId, startRowIndex: 7, endRowIndex: totalEndRow, startColumnIndex: 9, endColumnIndex: 13 },
        top: sectionBoxBorder,
        bottom: sectionBoxBorder,
        left: sectionBoxBorder,
        right: sectionBoxBorder
      }
    },
    {
      updateBorders: {
        range: { sheetId, startRowIndex: 7, endRowIndex: totalEndRow, startColumnIndex: 13, endColumnIndex: 20 },
        top: sectionBoxBorder,
        bottom: sectionBoxBorder,
        left: sectionBoxBorder,
        right: sectionBoxBorder
      }
    }
  );

  // Column widths & row heights
  const widths = computeStructuredColumnWidths(leads);
  widths.forEach((pixelSize, colIdx) => {
    requests.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: colIdx, endIndex: colIdx + 1 },
        properties: { pixelSize },
        fields: 'pixelSize'
      }
    });
  });

  const rowHeights = [
    { start: 0, end: 1, px: 38 },
    { start: 1, end: 2, px: 26 },
    { start: 2, end: 3, px: 12 },
    { start: 3, end: 4, px: 28 },
    { start: 4, end: 5, px: 26 },
    { start: 5, end: 6, px: 34 },
    { start: 6, end: 7, px: 14 },
    { start: 7, end: 8, px: 28 },
    { start: 8, end: 9, px: 36 }
  ];
  for (const rh of rowHeights) {
    requests.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'ROWS', startIndex: rh.start, endIndex: rh.end },
        properties: { pixelSize: rh.px },
        fields: 'pixelSize'
      }
    });
  }

  // Per-row height based on wrapped content to ensure zero overlapping/cut-off text
  leads.forEach((lead, idx) => {
    const rowIdx = STRUCTURED_FIRST_DATA_ROW + idx;
    const textLengths = [
      lead.businessAddress?.length || 0,
      lead.businessWebsite?.length || 0,
      lead.businessCategory?.length || 0,
      lead.instagramProfileUrl?.length || 0,
      lead.linkedInProfileUrl?.length || 0,
      lead.companyName?.length || 0
    ];
    const maxChars = Math.max(0, ...textLengths);
    const estLines = Math.max(1, Math.ceil(maxChars / 32));
    const px = Math.max(36, Math.min(84, 18 + estLines * 16));
    requests.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'ROWS', startIndex: rowIdx, endIndex: rowIdx + 1 },
        properties: { pixelSize: px },
        fields: 'pixelSize'
      }
    });
  });

  // Alternating row backgrounds
  requests.push({
    addBanding: {
      bandedRange: {
        range: {
          sheetId,
          startRowIndex: STRUCTURED_TABLE_HEADER_ROW,
          endRowIndex: totalEndRow,
          startColumnIndex: 0,
          endColumnIndex: STRUCTURED_COL_COUNT
        },
        rowProperties: {
          headerColor: darkNavy,
          firstBandColor: white,
          secondBandColor: altBandTint
        }
      }
    }
  });

  // Filters enabled on all 20 table column headers
  requests.push({
    setBasicFilter: {
      filter: {
        range: {
          sheetId,
          startRowIndex: STRUCTURED_TABLE_HEADER_ROW,
          endRowIndex: totalEndRow,
          startColumnIndex: 0,
          endColumnIndex: STRUCTURED_COL_COUNT
        }
      }
    }
  });

  // Conditional formatting for VERIFIED / FOUND_NOT_VERIFIED / NOT_FOUND across Social & Verification columns
  for (const statusCol of [10, 12, 13, 14, 15, 16, 17]) {
    requests.push(
      buildConditionalRule(sheetId, statusCol, statusCol + 1, STRUCTURED_FIRST_DATA_ROW, 'TEXT_CONTAINS', ['FOUND_NOT_VERIFIED'], amberBg, amberFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, STRUCTURED_FIRST_DATA_ROW, 'TEXT_CONTAINS', ['NOT_FOUND'], roseBg, roseFg),
      buildConditionalRule(sheetId, statusCol, statusCol + 1, STRUCTURED_FIRST_DATA_ROW, 'TEXT_EQ', ['VERIFIED'], emeraldBg, emeraldFg)
    );
  }

  return requests;
}

export interface FormatSpreadsheetResult {
  formattingApplied: boolean;
  formattingWarning?: string;
  sheetTabs?: Array<{ sheetId: number; title: string }>;
  batchUpdateRepliesCount: number;
}

function summarizeBatchRequests(requests: any[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of requests) {
    if (!r || typeof r !== 'object') continue;
    const key = Object.keys(r)[0] || 'unknown';
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}

async function executeBatchUpdate(
  accessToken: string,
  spreadsheetId: string,
  requests: any[]
): Promise<{ ok: boolean; status: number; data?: any; errorMessage?: string }> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests })
    }
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let parsedErrMsg = errText;
    try {
      const errJson = JSON.parse(errText);
      if (errJson?.error?.message) {
        parsedErrMsg = `${errJson.error.status || res.status}: ${errJson.error.message}`;
      }
    } catch {
      // leave raw text
    }
    return {
      ok: false,
      status: res.status,
      errorMessage: `Sheets batchUpdate returned HTTP ${res.status}: ${parsedErrMsg}`
    };
  }
  const data = await res.json().catch(() => ({}));
  return { ok: true, status: res.status, data };
}

/**
 * Applies professional executive report formatting (both Leads tab and 4-section Lead Report tab)
 * via Google Sheets API v4 batchUpdate, verifies replies, and reads back spreadsheet metadata.
 */
async function formatSpreadsheet(
  accessToken: string,
  spreadsheetId: string,
  ctx: SheetReportFormatContext,
  structuredReportCtx?: StructuredReportFormatContext
): Promise<FormatSpreadsheetResult> {
  const leadsRequests = buildSpreadsheetReportRequests(ctx);
  const structuredRequests = structuredReportCtx ? buildStructuredReportRequests(structuredReportCtx) : [];
  const combinedRequests = [...leadsRequests, ...structuredRequests];

  console.log(
    `[Sheets Export] Submitting batchUpdate for spreadsheetId=${spreadsheetId} | Leads (sheetId=${ctx.sheetId})${
      structuredReportCtx
        ? `, Lead Report (sheetId=${structuredReportCtx.sheetId}, needsCreateSheet=${structuredReportCtx.needsCreateSheet})`
        : ''
    } | Request summary:`,
    summarizeBatchRequests(combinedRequests)
  );

  let batchResult = await executeBatchUpdate(accessToken, spreadsheetId, combinedRequests);
  let warningMessage: string | undefined;

  if (!batchResult.ok) {
    warningMessage = batchResult.errorMessage || 'Sheets batchUpdate formatting failed.';
    console.warn(`[Sheets Export] Combined batchUpdate rejected for spreadsheetId=${spreadsheetId}: ${warningMessage}`);

    // Fallback: if combined batchUpdate failed (e.g. legacy Leads tab anomaly), still create/format Lead Report independently
    if (structuredRequests.length > 0) {
      console.warn(`[Sheets Export] Attempting isolated Lead Report batchUpdate recovery for spreadsheetId=${spreadsheetId}...`);
      const recoveryResult = await executeBatchUpdate(accessToken, spreadsheetId, structuredRequests);
      if (recoveryResult.ok) {
        batchResult = recoveryResult;
        warningMessage = `Leads tab formatting hit a partial issue (${warningMessage}), but 4-section Lead Report tab was created and formatted.`;
      } else {
        throw new Error(`${warningMessage} | Lead Report recovery failed: ${recoveryResult.errorMessage}`);
      }
    } else {
      throw new Error(warningMessage);
    }
  }

  const replies: any[] = Array.isArray(batchResult.data?.replies) ? batchResult.data.replies : [];
  const addSheetReply = replies.find((r) => Boolean(r?.addSheet?.properties));
  if (addSheetReply) {
    console.log(
      `[Sheets Export] AddSheet confirmed: title="${addSheetReply.addSheet.properties.title}", sheetId=${addSheetReply.addSheet.properties.sheetId}`
    );
  }
  console.log(
    `[Sheets Export] batchUpdate succeeded for spreadsheetId=${spreadsheetId} | replies=${replies.length}`
  );

  // Read back spreadsheet metadata to verify actual tabs on Google Sheets
  let sheetTabs: Array<{ sheetId: number; title: string }> | undefined;
  try {
    const verifyRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (verifyRes.ok) {
      const verifyData = await verifyRes.json();
      if (Array.isArray(verifyData?.sheets)) {
        const parsedTabs: Array<{ sheetId: number; title: string }> = verifyData.sheets.map((s: any) => ({
          sheetId: Number(s?.properties?.sheetId ?? 0),
          title: String(s?.properties?.title ?? '')
        }));
        sheetTabs = parsedTabs;
        console.log(`[Sheets Export] Read-back tabs for spreadsheetId=${spreadsheetId}:`, parsedTabs);

        if (structuredReportCtx && replies.length > 0) {
          const hasReportTab = parsedTabs.some((t) => t.title === (structuredReportCtx.sheetTitle || 'Lead Report'));
          if (!hasReportTab) {
            warningMessage = `Google Sheets metadata read-back did not include "${structuredReportCtx.sheetTitle || 'Lead Report'}".`;
            console.warn(`[Sheets Export] ${warningMessage}`);
          }
        }
      }
    }
  } catch (verifyErr: any) {
    console.warn('[Sheets Export] Post-batchUpdate metadata read-back skipped:', verifyErr?.message || verifyErr);
  }

  return {
    formattingApplied: !warningMessage,
    formattingWarning: warningMessage,
    sheetTabs,
    batchUpdateRepliesCount: replies.length
  };
}

export interface ExportToGoogleSheetOptions {
  filterOptions?: Omit<ExportFilterInput, 'leads'>;
  exportModeLabel?: string;
}

export async function exportLeadsToGoogleSheet(
  accessToken: string,
  clientName: string,
  leads: LeadRecord[],
  existingSpreadsheetId?: string,
  options?: ExportToGoogleSheetOptions
): Promise<GoogleSheetExportResult> {
  if (!accessToken) {
    throw new Error('Google OAuth Access Token is missing. Please sign in with Google first.');
  }

  let candidateLeads = Array.isArray(leads) ? leads : [];
  if (options?.filterOptions) {
    const filtered = filterEligibleLeadsForExport({
      ...options.filterOptions,
      leads: candidateLeads
    });
    candidateLeads = filtered.eligibleLeads;
  }

  if (!candidateLeads || candidateLeads.length === 0) {
    return {
      success: false,
      spreadsheetId: existingSpreadsheetId || '',
      spreadsheetUrl: existingSpreadsheetId ? `https://docs.google.com/spreadsheets/d/${existingSpreadsheetId}` : '',
      addedCount: 0,
      skippedDuplicatesCount: 0,
      message: 'Export failed: Zero leads available or eligible for export.'
    };
  }

  // Step 0: Normalize and validate leads before contacting Google APIs
  const validation = validateLeadsForExport(candidateLeads);
  if (validation.validationWarnings.length > 0) {
    console.warn('[Export Validation]', validation.validationWarnings.join(' | '));
  }

  if (validation.validLeads.length === 0) {
    const sampleMissing = validation.invalidLeads
      .slice(0, 3)
      .map((item) => `row ${item.index + 1} (${item.missingFields.join(', ')})`)
      .join('; ');
    throw new Error(
      `Export aborted: All ${candidateLeads.length} lead record(s) failed pre-export validation (${sampleMissing}).`
    );
  }

  try {
    let spreadsheetId = existingSpreadsheetId;
    let sheetId = 0;
    let sheetTitle = 'Leads';
    let isNewSheet = false;
    let existingLeadsRowCount = 1000;
    let existingLeadsColumnCount = COLUMN_COUNT;
    let existingBandedRangeIds: number[] = [];
    let existingConditionalFormatCount = 0;
    let reportSheetId = 1001;
    let reportNeedsCreateSheet = true;
    let reportExistingRowCount = 1000;
    let reportExistingColumnCount = STRUCTURED_COL_COUNT;
    let reportExistingBandedRangeIds: number[] = [];
    let reportExistingConditionalFormatCount = 0;

    // Step 1: Resolve Spreadsheet
    if (!spreadsheetId) {
      const searchTitle = `LinkedIn Leads - ${clientName}`;
      const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=name='${encodeURIComponent(searchTitle)}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );

      if (searchRes.ok) {
        const searchData = await searchRes.json();
        if (searchData.files && searchData.files.length > 0) {
          spreadsheetId = searchData.files[0].id;
        }
      }

      if (!spreadsheetId) {
        const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            properties: { title: `LinkedIn Leads - ${clientName}` },
            sheets: [{ properties: { title: 'Leads' } }]
          })
        });
        if (!createRes.ok) throw new Error('Failed to create Google Sheet.');
        const createData = await createRes.json();
        spreadsheetId = createData.spreadsheetId;
        const firstSheetProps = Array.isArray(createData.sheets) ? createData.sheets[0]?.properties : undefined;
        sheetId = firstSheetProps?.sheetId ?? 0;
        sheetTitle = firstSheetProps?.title || 'Leads';
        isNewSheet = true;

        // Write Headers
        const headerRes = await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(sheetTitle)}!A1?valueInputOption=RAW`,
          {
            method: 'PUT',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ values: [HEADERS] })
          }
        );
        if (!headerRes.ok) throw new Error(`Failed to write headers: ${await headerRes.text()}`);
      }
    }

    // Get Sheet ID, Title, and existing formatting metadata if available
    if (spreadsheetId) {
      const getRes = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}`, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (getRes.ok) {
        const getData = await getRes.json();
        if (Array.isArray(getData?.sheets) && getData.sheets.length > 0) {
          const sheet = getData.sheets.find((s: any) => s?.properties?.title === 'Leads') || getData.sheets[0];
          if (sheet?.properties) {
            sheetId = sheet.properties.sheetId ?? sheetId;
            sheetTitle = sheet.properties.title || sheetTitle;
            existingLeadsRowCount = sheet.properties.gridProperties?.rowCount ?? existingLeadsRowCount;
            existingLeadsColumnCount = sheet.properties.gridProperties?.columnCount ?? existingLeadsColumnCount;
          }
          if (Array.isArray(sheet?.bandedRanges)) {
            existingBandedRangeIds = sheet.bandedRanges
              .map((b: any) => b?.bandedRangeId)
              .filter((id: any): id is number => typeof id === 'number');
          }
          if (Array.isArray(sheet?.conditionalFormats)) {
            existingConditionalFormatCount = sheet.conditionalFormats.length;
          }

          const existingReportSheet = getData.sheets.find((s: any) => s?.properties?.title === 'Lead Report');
          if (existingReportSheet?.properties) {
            reportNeedsCreateSheet = false;
            reportSheetId = existingReportSheet.properties.sheetId ?? reportSheetId;
            reportExistingRowCount = existingReportSheet.properties.gridProperties?.rowCount ?? 1000;
            reportExistingColumnCount = existingReportSheet.properties.gridProperties?.columnCount ?? STRUCTURED_COL_COUNT;
            if (Array.isArray(existingReportSheet?.bandedRanges)) {
              reportExistingBandedRangeIds = existingReportSheet.bandedRanges
                .map((b: any) => b?.bandedRangeId)
                .filter((id: any): id is number => typeof id === 'number');
            }
            if (Array.isArray(existingReportSheet?.conditionalFormats)) {
              reportExistingConditionalFormatCount = existingReportSheet.conditionalFormats.length;
            }
          } else {
            const usedSheetIds = new Set<number>(
              getData.sheets
                .map((s: any) => Number(s?.properties?.sheetId))
                .filter((id: number) => Number.isInteger(id))
            );
            let candidateSheetId = 1001;
            while (usedSheetIds.has(candidateSheetId)) {
              candidateSheetId++;
            }
            reportSheetId = candidateSheetId;
            reportNeedsCreateSheet = true;
          }
        }
      }
    }

    if (!spreadsheetId) throw new Error('Unable to obtain a valid Google Spreadsheet ID.');

    // Step 2: Fetch existing rows across A:Y to avoid duplicates cleanly and detect report header layout
    const existingProfileUrls = new Set<string>();
    let hasReportBanner = false;
    let existingHeaderRowIndex = 0;
    let existingDataRows: any[][] = [];

    if (!isNewSheet) {
      const readRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(sheetTitle)}!A:Y`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (readRes.ok) {
        const readData = await readRes.json();
        const rows: string[][] = Array.isArray(readData?.values) ? readData.values : [];
        const detectedHeaderIdx = rows.findIndex((r) => String(r?.[0] ?? '').trim() === 'Full Name');
        hasReportBanner = detectedHeaderIdx >= REPORT_HEADER_ROWS;
        existingHeaderRowIndex = detectedHeaderIdx >= 0 ? detectedHeaderIdx : 0;
        existingDataRows = rows.slice(existingHeaderRowIndex + 1);

        for (let i = existingHeaderRowIndex + 1; i < rows.length; i++) {
          for (const colIdx of [1, 13, 21]) {
            const cellVal = rows[i]?.[colIdx];
            if (!isIgnorableUrlCell(cellVal)) {
              const norm = normalizeProfileUrl(cellVal);
              if (norm) existingProfileUrls.add(norm);
            }
          }
        }
      }
    }

    // Step 3: Deduplicate normalized valid leads
    const leadsToAdd: LeadRecord[] = [];
    let skippedDuplicatesCount = 0;
    for (const lead of validation.validLeads) {
      const primaryUrl = lead.linkedInProfileUrl || lead.profileUrl;
      const primaryKey = primaryUrl ? normalizeProfileUrl(primaryUrl) : '';
      const sourceKey = lead.profileUrl ? normalizeProfileUrl(lead.profileUrl) : '';

      const isDuplicate =
        (primaryKey && existingProfileUrls.has(primaryKey)) ||
        (sourceKey && existingProfileUrls.has(sourceKey));

      if (isDuplicate) {
        skippedDuplicatesCount++;
      } else {
        leadsToAdd.push(lead);
        if (primaryKey) existingProfileUrls.add(primaryKey);
        if (sourceKey) existingProfileUrls.add(sourceKey);
      }
    }

    // Step 4: Append Data & Verify Read-Back
    let updatedRowsCount = 0;
    let valueRows: any[][] = [];
    if (leadsToAdd.length > 0) {
      valueRows = leadsToAdd.map((l) => buildLeadExportRow(l, 'sheets'));

      const encodedSheet = encodeURIComponent(sheetTitle);
      const appendAnchor = hasReportBanner ? `${sheetTitle}!A${existingHeaderRowIndex + 1}` : `${sheetTitle}!A1`;
      const appendCellRef = hasReportBanner ? `A${existingHeaderRowIndex + 1}` : 'A1';
      console.log(`[Export Diagnostic] Submitting ${valueRows.length} rows to spreadsheet ${spreadsheetId} on sheet '${sheetTitle}'`);
      const appendRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodedSheet}!${appendCellRef}:append?valueInputOption=USER_ENTERED`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ range: appendAnchor, majorDimension: 'ROWS', values: valueRows })
        }
      );
      if (!appendRes.ok) throw new Error(`Failed to write rows: ${await appendRes.text()}`);

      const appendData = await appendRes.json();
      console.log('[Export Diagnostic] Append response:', appendData);
      updatedRowsCount = appendData?.updates?.updatedRows || 0;
      if (updatedRowsCount === 0 && valueRows.length > 0) {
        throw new Error('Google Sheets API reported 0 updated rows despite having data to append.');
      }

      // Read-back verification: Read A:Y covering all 25 columns and verify cell contents
      const readBackRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodedSheet}!A:Y`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (readBackRes.ok) {
        const readBackData = await readBackRes.json();
        const hasValuesPayload = Array.isArray(readBackData?.values) || typeof readBackData?.range === 'string';
        if (hasValuesPayload) {
          const readRows: any[][] = Array.isArray(readBackData.values) ? readBackData.values : [];
          const readHeaderIdx = readRows.findIndex((r) => String(r?.[0] ?? '').trim() === 'Full Name');
          const dataStartIdx = readHeaderIdx >= 0 ? readHeaderIdx + 1 : 1;
          const dataRowsRead = readRows.slice(dataStartIdx);
          console.log(
            `[Export Diagnostic] Read-back verification (A:Y): found ${readRows.length} total rows in sheet (expected at least ${leadsToAdd.length + dataStartIdx}).`
          );
          if (dataRowsRead.length === 0 && leadsToAdd.length > 0) {
            throw new Error('Read-back verification failed: Sheet data rows are blank after append.');
          }

          // Verify actual cell contents on the appended rows
          const writtenSlice = readRows.slice(Math.max(dataStartIdx, readRows.length - valueRows.length));
          if (writtenSlice.length < valueRows.length) {
            throw new Error(
              `Read-back verification failed: Expected ${valueRows.length} appended data row(s) in A:Y, found ${writtenSlice.length}.`
            );
          }

          for (let i = 0; i < valueRows.length; i++) {
            const expectedRow = valueRows[i];
            const actualRow = writtenSlice[i] || [];
            const actualName = String(actualRow[0] ?? '').trim();
            const actualProfileUrl = String(actualRow[1] ?? '').trim();
            const actualSourceUrl = String(actualRow[21] ?? '').trim();

            if (!actualName || (!actualProfileUrl && !actualSourceUrl)) {
              throw new Error(
                `Read-back verification failed: Row ${i + 1} in A:Y is missing mandatory cell data (Full Name or Profile URL).`
              );
            }
            if (actualProfileUrl && !isGenuineLinkedInProfileUrl(actualProfileUrl)) {
              throw new Error(
                `Read-back verification failed: Row ${i + 1} in A:Y placed a non-LinkedIn URL in LinkedIn Profile URL (${actualProfileUrl}).`
              );
            }
            if (expectedRow[2] && !String(actualRow[2] ?? '').trim()) {
              throw new Error(
                `Read-back verification failed: Row ${i + 1} in A:Y lost Job Title during export.`
              );
            }
            if (expectedRow[4] && !String(actualRow[4] ?? '').trim()) {
              throw new Error(
                `Read-back verification failed: Row ${i + 1} in A:Y lost Company Name during export.`
              );
            }
            const enrichedColumnChecks: [number, string][] = [
              [7, 'Company Website'],
              [10, 'Business Email'],
              [11, 'Business Phone'],
              [12, 'Additional Business Contact'],
              [13, 'Contact Source URL'],
              [14, 'Instagram ID / Username'],
              [15, 'Instagram Profile URL']
            ];
            for (const [colIdx, colName] of enrichedColumnChecks) {
              if (expectedRow[colIdx] && !String(actualRow[colIdx] ?? '').trim()) {
                throw new Error(
                  `Read-back verification failed: Row ${i + 1} in A:Y lost ${colName} during export.`
                );
              }
            }
          }
        }
      }
    }

    // Step 5: Apply Executive B2B Report Formatting & 4-Section Lead Report tab
    let formattingApplied = false;
    let formattingWarning: string | undefined;
    let sheetTabs: Array<{ sheetId: number; title: string }> | undefined;

    try {
      const exportDateLabel = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
      const totalLeadsInSheet = existingDataRows.length + leadsToAdd.length;
      const needsBannerInsert = !hasReportBanner;
      const firstDataRowAfterBanner = REPORT_HEADER_ROWS + 1;
      const dataRowsForFormatting = needsBannerInsert
        ? [...existingDataRows, ...valueRows]
        : valueRows;
      const dataStartRowIndex = needsBannerInsert
        ? firstDataRowAfterBanner
        : firstDataRowAfterBanner + existingDataRows.length;

      const reportLeads = leadsToAdd.length > 0 ? leadsToAdd : validation.validLeads;
      const structuredCtx: StructuredReportFormatContext | undefined =
        reportLeads.length > 0
          ? {
              sheetId: reportSheetId,
              sheetTitle: 'Lead Report',
              clientName,
              exportModeLabel: options?.exportModeLabel || 'Eligible Export Batch',
              exportDateLabel,
              leads: reportLeads,
              needsCreateSheet: reportNeedsCreateSheet,
              existingRowCount: reportExistingRowCount,
              existingColumnCount: reportExistingColumnCount,
              existingBandedRangeIds: reportExistingBandedRangeIds,
              existingConditionalFormatCount: reportExistingConditionalFormatCount
            }
          : undefined;

      const formatResult = await formatSpreadsheet(
        accessToken,
        spreadsheetId,
        {
          sheetId,
          sheetTitle,
          clientName,
          totalLeadsInSheet,
          exportDateLabel,
          needsBannerInsert,
          dataRowsForFormatting,
          dataStartRowIndex,
          allDataRowsForWidths: [...existingDataRows, ...valueRows],
          existingBandedRangeIds,
          existingConditionalFormatCount,
          existingRowCount: existingLeadsRowCount,
          existingColumnCount: existingLeadsColumnCount
        },
        structuredCtx
      );
      formattingApplied = formatResult.formattingApplied;
      formattingWarning = formatResult.formattingWarning;
      sheetTabs = formatResult.sheetTabs;
    } catch (formatErr: any) {
      formattingApplied = false;
      formattingWarning = formatErr?.message || String(formatErr);
      console.warn(
        '[Export Formatting Warning] Lead data persisted safely, but report formatting failed:',
        formattingWarning
      );
    }

    return {
      success: true,
      spreadsheetId,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
      addedCount: leadsToAdd.length,
      skippedDuplicatesCount,
      updatedRows: updatedRowsCount,
      skippedInvalidCount: validation.invalidLeads.length,
      validationWarnings: validation.validationWarnings.length > 0 ? validation.validationWarnings : undefined,
      formattingApplied,
      formattingWarning,
      sheetTabs,
      message:
        validation.invalidLeads.length > 0
          ? `Export completed — ${leadsToAdd.length} leads added (${validation.invalidLeads.length} incomplete record(s) skipped).`
          : `Export completed — ${leadsToAdd.length} leads added.`
    };
  } catch (error: any) {
    console.error('Google Sheets export error:', error);
    throw new Error(error.message || 'Google Sheets export failed.');
  }
}

export function buildCsvContent(leads: LeadRecord[]): { csv: string; validCount: number; skippedInvalidCount: number } {
  const validation = validateLeadsForExport(leads);
  const csvRows = [
    HEADERS.join(','),
    ...validation.validLeads.map((lead) => {
      const row = buildLeadExportRow(lead, 'csv');
      return row.map((val) => `"${String(val ?? '').replace(/"/g, '""')}"`).join(',');
    })
  ];
  return {
    csv: csvRows.join('\n'),
    validCount: validation.validLeads.length,
    skippedInvalidCount: validation.invalidLeads.length
  };
}

export function exportLeadsToCsv(clientName: string, leads: LeadRecord[]): string | undefined {
  if (!leads || leads.length === 0) return undefined;
  const { csv } = buildCsvContent(leads);
  if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute(
      'download',
      `leads_${clientName.replace(/\s+/g, '_').toLowerCase()}_${new Date().toISOString().split('T')[0]}.csv`
    );
    link.click();
  }
  return csv;
}

export function buildXlsxRows(leads: LeadRecord[]): Record<string, any>[] {
  const validation = validateLeadsForExport(leads);
  return validation.validLeads.map((lead) => {
    const obj: Record<string, any> = {};
    const values = buildLeadExportRow(lead, 'xlsx');
    HEADERS.forEach((h, i) => {
      obj[h] = values[i];
    });
    return obj;
  });
}

export async function exportLeadsToXlsx(clientName: string, leads: LeadRecord[]) {
  if (!leads || leads.length === 0) return;
  const XLSX = await import('xlsx');
  const data = buildXlsxRows(leads);
  const worksheet = XLSX.utils.json_to_sheet(data);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Leads');
  XLSX.writeFile(
    workbook,
    `leads_${clientName.replace(/\s+/g, '_').toLowerCase()}_${new Date().toISOString().split('T')[0]}.xlsx`
  );
}
