import { LeadRecord, GoogleSheetExportResult } from '../types';
import { normalizeProfileUrl } from './deduplication';
import {
  normalizeLeadRecord,
  isGenuineLinkedInProfileUrl,
  isValidHttpUrl
} from './leadNormalizer';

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

  const genuineLinkedInUrl = isGenuineLinkedInProfileUrl(l.linkedInProfileUrl)
    ? l.linkedInProfileUrl
    : isGenuineLinkedInProfileUrl(l.profileUrl)
    ? l.profileUrl
    : '';

  const sourceOrProfileUrl = isValidHttpUrl(l.profileUrl)
    ? l.profileUrl
    : genuineLinkedInUrl;

  const contactSourceUrl = isValidHttpUrl(l.contactPageUrl)
    ? l.contactPageUrl
    : isValidHttpUrl(l.contactSource)
    ? l.contactSource
    : sourceOrProfileUrl;

  const additionalContactParts: string[] = [];
  if (l.contactPerson) additionalContactParts.push(`Contact: ${l.contactPerson}`);
  if (l.businessAddress) additionalContactParts.push(l.businessAddress);
  const additionalBusinessContact = additionalContactParts.join(' | ');

  const instagramHandle = l.instagramUsername
    ? `@${l.instagramUsername.replace(/^@/, '')}`
    : '';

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
    l.fullName,                                                                   // 0 (A): Full Name
    genuineLinkedInUrl,                                                           // 1 (B): LinkedIn Profile URL (LinkedIn URLs only)
    l.currentJobTitle || '',                                                      // 2 (C): Job Title
    l.seniority || '',                                                            // 3 (D): Seniority
    l.companyName || '',                                                          // 4 (E): Company Name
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
    l.instagramProfileUrl || '',                                                  // 15 (P): Instagram Profile URL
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

/**
 * Applies professional formatting to the Google Sheet.
 */
async function formatSpreadsheet(accessToken: string, spreadsheetId: string, sheetId: number) {
  const requests = [
    // 1. Bold and background for header row
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: {
          userEnteredFormat: {
            backgroundColor: { red: 0.93, green: 0.95, blue: 0.98 },
            textFormat: { bold: true, fontSize: 10 }
          }
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat)'
      }
    },
    // 2. Freeze the first row
    {
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
        fields: 'gridProperties.frozenRowCount'
      }
    },
    // 3. Set column widths
    {
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 },
        properties: { pixelSize: 150 },
        fields: 'pixelSize'
      }
    },
    {
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: 1, endIndex: 2 },
        properties: { pixelSize: 250 },
        fields: 'pixelSize'
      }
    },
    {
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: 2, endIndex: 8 },
        properties: { pixelSize: 180 },
        fields: 'pixelSize'
      }
    },
    {
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: 24, endIndex: 25 },
        properties: { pixelSize: 300 },
        fields: 'pixelSize'
      }
    },
    // 4. Enable text wrapping for Notes and Company Description
    {
      repeatCell: {
        range: { sheetId, startColumnIndex: 6, endColumnIndex: 7 },
        cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } },
        fields: 'userEnteredFormat.wrapStrategy'
      }
    },
    {
      repeatCell: {
        range: { sheetId, startColumnIndex: 24, endColumnIndex: 25 },
        cell: { userEnteredFormat: { wrapStrategy: 'WRAP' } },
        fields: 'userEnteredFormat.wrapStrategy'
      }
    },
    // 5. Enable basic filter for the entire range
    {
      setBasicFilter: {
        filter: { range: { sheetId, startRowIndex: 0 } }
      }
    }
  ];

  await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests })
  });
}

export async function exportLeadsToGoogleSheet(
  accessToken: string,
  clientName: string,
  leads: LeadRecord[],
  existingSpreadsheetId?: string
): Promise<GoogleSheetExportResult> {
  if (!accessToken) {
    throw new Error('Google OAuth Access Token is missing. Please sign in with Google first.');
  }

  if (!leads || leads.length === 0) {
    return {
      success: false,
      spreadsheetId: existingSpreadsheetId || '',
      spreadsheetUrl: existingSpreadsheetId ? `https://docs.google.com/spreadsheets/d/${existingSpreadsheetId}` : '',
      addedCount: 0,
      skippedDuplicatesCount: 0,
      message: 'Export failed: Zero leads available or selected for export.'
    };
  }

  // Step 0: Normalize and validate leads before contacting Google APIs
  const validation = validateLeadsForExport(leads);
  if (validation.validationWarnings.length > 0) {
    console.warn('[Export Validation]', validation.validationWarnings.join(' | '));
  }

  if (validation.validLeads.length === 0) {
    const sampleMissing = validation.invalidLeads
      .slice(0, 3)
      .map((item) => `row ${item.index + 1} (${item.missingFields.join(', ')})`)
      .join('; ');
    throw new Error(
      `Export aborted: All ${leads.length} lead record(s) failed pre-export validation (${sampleMissing}).`
    );
  }

  try {
    let spreadsheetId = existingSpreadsheetId;
    let sheetId = 0;
    let sheetTitle = 'Leads';
    let isNewSheet = false;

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

    // Get Sheet ID and Title if available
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
          }
        }
      }
    }

    if (!spreadsheetId) throw new Error('Unable to obtain a valid Google Spreadsheet ID.');

    // Step 2: Fetch existing rows across A:Y to avoid duplicates cleanly
    const existingProfileUrls = new Set<string>();
    if (!isNewSheet) {
      const readRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(sheetTitle)}!A:Y`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (readRes.ok) {
        const readData = await readRes.json();
        const rows: string[][] = Array.isArray(readData?.values) ? readData.values : [];
        for (let i = 1; i < rows.length; i++) {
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
    if (leadsToAdd.length > 0) {
      const valueRows = leadsToAdd.map((l) => buildLeadExportRow(l, 'sheets'));

      const encodedSheet = encodeURIComponent(sheetTitle);
      console.log(`[Export Diagnostic] Submitting ${valueRows.length} rows to spreadsheet ${spreadsheetId} on sheet '${sheetTitle}'`);
      const appendRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodedSheet}!A1:append?valueInputOption=USER_ENTERED`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ range: `${sheetTitle}!A1`, majorDimension: 'ROWS', values: valueRows })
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
          console.log(
            `[Export Diagnostic] Read-back verification (A:Y): found ${readRows.length} total rows in sheet (expected at least ${leadsToAdd.length + 1}).`
          );
          if (readRows.length <= 1 && leadsToAdd.length > 0) {
            throw new Error('Read-back verification failed: Sheet data rows are blank after append.');
          }

          // Verify actual cell contents on the appended rows
          const writtenSlice = readRows.slice(Math.max(1, readRows.length - valueRows.length));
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

    // Step 5: Format Spreadsheet
    await formatSpreadsheet(accessToken, spreadsheetId, sheetId);

    return {
      success: true,
      spreadsheetId,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
      addedCount: leadsToAdd.length,
      skippedDuplicatesCount,
      updatedRows: updatedRowsCount,
      skippedInvalidCount: validation.invalidLeads.length,
      validationWarnings: validation.validationWarnings.length > 0 ? validation.validationWarnings : undefined,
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
