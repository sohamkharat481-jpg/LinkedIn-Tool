import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HEADERS,
  STRUCTURED_REPORT_HEADERS,
  buildSpreadsheetReportRequests,
  buildStructuredReportRequests,
  buildStructuredReportRowCells,
  computeLeadOverviewMetrics,
  exportLeadsToGoogleSheet,
  filterEligibleLeadsForExport,
  resolveLeadVerificationBreakdown
} from '../src/services/sheetsExport';
import { LeadRecord } from '../src/types';

function makeLead(overrides: Partial<LeadRecord> = {}): LeadRecord {
  return {
    id: overrides.id || `lead-${Math.random().toString(36).slice(2, 8)}`,
    organizationId: 'org-1',
    workspaceId: 'ws-1',
    clientId: 'client-1',
    fullName: 'Diet Divine Clinic',
    headline: 'Clinical Nutrition & Wellness Studio',
    currentJobTitle: 'Clinical Dietitian',
    companyName: 'Diet Divine',
    location: 'Mumbai, Maharashtra, India',
    profileUrl: 'https://maps.google.com/?cid=1001',
    connectionsOrFollowers: 'N/A',
    lastActivityDate: 'N/A',
    dateAdded: '2026-11-28',
    status: 'Not Contacted',
    notes: '',
    source: 'SalesPilot Maps API',
    businessCategory: 'Clinical Dietitian',
    businessCountry: 'India',
    businessState: 'Maharashtra',
    businessCity: 'Mumbai',
    businessAddress: '12 Linking Rd, Bandra West, Mumbai',
    businessWebsite: 'https://dietdivine.co.in',
    businessPhone: '+91 98200 11223',
    businessEmail: 'care@dietdivine.co.in',
    ...overrides
  };
}

test('1. Strict filter exports ONLY current generated batch leads and excludes old CRM, prior search, mock, and cross-tenant leads', () => {
  const currentBatchId = 'batch_session_20261128';
  const leads: LeadRecord[] = [
    makeLead({
      id: 'new-1',
      companyName: 'Diet Divine',
      profileUrl: 'https://maps.google.com/?cid=1',
      generationBatchId: currentBatchId,
      createdAt: '2026-11-28T04:00:00Z',
      exportEligible: true
    }),
    makeLead({
      id: 'new-2',
      companyName: 'NutriCare Hub',
      profileUrl: 'https://maps.google.com/?cid=2',
      generationBatchId: currentBatchId,
      createdAt: '2026-11-28T04:00:00Z',
      exportEligible: true
    }),
    // Old CRM lead from previous session (no current batch ID)
    makeLead({
      id: 'old-crm-1',
      companyName: 'Legacy CRM Corp',
      profileUrl: 'https://maps.google.com/?cid=99',
      generationBatchId: undefined,
      dateAdded: '2026-10-01'
    }),
    // Old lead from previous search batch
    makeLead({
      id: 'prev-search-1',
      companyName: 'Yesterday Search Clinic',
      profileUrl: 'https://maps.google.com/?cid=98',
      generationBatchId: 'batch_old_yesterday'
    }),
    // Demo/mock lead tagged with same batch ID must still be blocked
    makeLead({
      id: 'mock-1',
      companyName: 'Demo Nutrition',
      businessWebsite: 'https://example.com',
      profileUrl: 'https://example.com/lead',
      source: 'Mock Provider',
      generationBatchId: currentBatchId
    }),
    // Unrelated workspace lead
    makeLead({
      id: 'other-ws-1',
      workspaceId: 'ws-other',
      companyName: 'Other Workspace Co',
      profileUrl: 'https://maps.google.com/?cid=77',
      generationBatchId: currentBatchId
    }),
    // Duplicate record in current batch
    makeLead({
      id: 'new-1-dup',
      companyName: 'Diet Divine',
      profileUrl: 'https://maps.google.com/?cid=1',
      generationBatchId: currentBatchId
    })
  ];

  const result = filterEligibleLeadsForExport({
    leads,
    mode: 'current_generated',
    activeWorkspaceId: 'ws-1',
    activeClientId: 'client-1',
    currentGenerationBatchId: currentBatchId
  });

  assert.equal(result.eligibleLeads.length, 2);
  assert.deepEqual(
    result.eligibleLeads.map((l) => l.id),
    ['new-1', 'new-2']
  );
  assert.equal(result.excludedOldCrmCount, 2);
  assert.equal(result.excludedMockCount, 1);
  assert.equal(result.excludedWorkspaceMismatchCount, 1);
  assert.equal(result.duplicatesRemovedCount, 1);
});

test('2. Selected/customized export mode exports ONLY explicitly selected leads and excludes unopted customized or old CRM leads', () => {
  const leads: LeadRecord[] = [
    makeLead({ id: 'crm-old-1', companyName: 'Old Unselected 1', profileUrl: 'https://maps.google.com/?cid=11' }),
    makeLead({
      id: 'crm-custom-unselected',
      companyName: 'Customized But Not Opted In',
      profileUrl: 'https://maps.google.com/?cid=12',
      customizedAt: '2026-11-28T04:10:00Z'
    }),
    makeLead({
      id: 'crm-selected-1',
      companyName: 'Selected Clinic',
      profileUrl: 'https://maps.google.com/?cid=13',
      customizedAt: '2026-11-28T04:11:00Z'
    })
  ];

  // Without includeCustomizedBatch, ONLY explicitly selected IDs are included
  const strictSelected = filterEligibleLeadsForExport({
    leads,
    mode: 'selected_customized',
    activeWorkspaceId: 'ws-1',
    activeClientId: 'client-1',
    selectedLeadIds: ['crm-selected-1'],
    includeCustomizedBatch: false
  });
  assert.deepEqual(
    strictSelected.eligibleLeads.map((l) => l.id),
    ['crm-selected-1']
  );
  assert.equal(strictSelected.excludedOldCrmCount, 2);

  // With includeCustomizedBatch=true, opted-in customized batch leads are also included (still excluding uncustomized old CRM lead)
  const withCustomBatch = filterEligibleLeadsForExport({
    leads,
    mode: 'selected_customized',
    activeWorkspaceId: 'ws-1',
    activeClientId: 'client-1',
    selectedLeadIds: ['crm-selected-1'],
    includeCustomizedBatch: true,
    customizedBatchIds: ['crm-custom-unselected', 'crm-selected-1']
  });
  assert.deepEqual(
    withCustomBatch.eligibleLeads.map((l) => l.id),
    ['crm-custom-unselected', 'crm-selected-1']
  );
  assert.equal(withCustomBatch.excludedOldCrmCount, 1);

  // With 0 selections and includeCustomizedBatch=false, 0 leads exported (never falls back to full CRM dump)
  const noneSelected = filterEligibleLeadsForExport({
    leads,
    mode: 'selected_customized',
    activeWorkspaceId: 'ws-1',
    activeClientId: 'client-1',
    selectedLeadIds: [],
    includeCustomizedBatch: false
  });
  assert.equal(noneSelected.eligibleLeads.length, 0);
});

test('3. Data integrity preserves VERIFIED, FOUND_NOT_VERIFIED, NOT_FOUND without fabricating or auto-verifying discovered contacts', () => {
  const unverifiedDiscovered = makeLead({
    id: 'integrity-1',
    businessPhone: '+91 98200 11223',
    businessEmail: 'care@dietdivine.co.in',
    businessWebsite: 'https://dietdivine.co.in',
    instagramUsername: 'dietdivine',
    instagramProfileUrl: 'https://www.instagram.com/dietdivine/',
    instagramVerificationStatus: 'Needs Review',
    linkedInProfileUrl: undefined
  });

  const v1 = resolveLeadVerificationBreakdown(unverifiedDiscovered);
  assert.equal(v1.phoneStatus, 'FOUND_NOT_VERIFIED', 'Discovered phone must not be auto-marked VERIFIED');
  assert.equal(v1.emailStatus, 'FOUND_NOT_VERIFIED', 'Discovered email must not be auto-marked VERIFIED');
  assert.equal(v1.websiteStatus, 'FOUND_NOT_VERIFIED', 'Discovered website must not be auto-marked VERIFIED');
  assert.equal(v1.instagramStatus, 'FOUND_NOT_VERIFIED');
  assert.equal(v1.instagramDetailLabel, 'FOUND_NOT_VERIFIED (Needs Review)');
  assert.equal(v1.linkedInStatus, 'NOT_FOUND');

  const verifiedLead = makeLead({
    id: 'integrity-2',
    phoneVerificationStatus: 'VERIFIED',
    emailVerificationStatus: 'VERIFIED',
    websiteVerificationStatus: 'VERIFIED',
    instagramProfileUrl: 'https://www.instagram.com/dietdivine_official/',
    instagramVerificationStatus: 'Verified',
    linkedInProfileUrl: 'https://www.linkedin.com/company/diet-divine',
    linkedInVerificationStatus: 'VERIFIED'
  });

  const v2 = resolveLeadVerificationBreakdown(verifiedLead);
  assert.equal(v2.phoneStatus, 'VERIFIED');
  assert.equal(v2.emailStatus, 'VERIFIED');
  assert.equal(v2.websiteStatus, 'VERIFIED');
  assert.equal(v2.instagramStatus, 'VERIFIED');
  assert.equal(v2.linkedInStatus, 'VERIFIED');

  const missingContactLead = makeLead({
    id: 'integrity-3',
    businessPhone: undefined,
    businessEmail: undefined,
    businessWebsite: undefined,
    businessState: undefined
  });

  const overview = computeLeadOverviewMetrics([unverifiedDiscovered, verifiedLead, missingContactLead]);
  assert.equal(overview.totalNewLeads, 3);
  assert.equal(overview.verifiedLeads, 1);
  assert.equal(overview.leadsRequiringVerification, 1);
  assert.equal(overview.missingContactDetails, 1);

  // Verify clickable links & zero fabricated missing state/lastVerifiedAt
  const rowCells = buildStructuredReportRowCells(missingContactLead);
  assert.equal(rowCells.length, 20);
  assert.equal(rowCells[3].userEnteredValue.stringValue, 'N/A', 'Missing State must stay N/A');
  assert.equal(rowCells[7].userEnteredValue.stringValue, 'N/A', 'Missing Phone must stay N/A');
  assert.equal(rowCells[8].userEnteredValue.stringValue, 'N/A', 'Missing Email must stay N/A');
  assert.equal(rowCells[19].userEnteredValue.stringValue, 'N/A', 'Missing Last Verified Date must not be fabricated');

  const clickableCells = buildStructuredReportRowCells(verifiedLead);
  assert.ok(clickableCells[6].userEnteredValue.formulaValue.startsWith('=HYPERLINK("https://dietdivine.co.in"'));
  assert.ok(clickableCells[7].userEnteredValue.formulaValue.startsWith('=HYPERLINK("tel:'));
  assert.ok(clickableCells[8].userEnteredValue.formulaValue.startsWith('=HYPERLINK("mailto:care@dietdivine.co.in"'));
  assert.ok(clickableCells[9].userEnteredValue.formulaValue.startsWith('=HYPERLINK("https://www.instagram.com/dietdivine_official/"'));
  assert.ok(clickableCells[11].userEnteredValue.formulaValue.startsWith('=HYPERLINK("https://www.linkedin.com/company/diet-divine"'));
  assert.ok(clickableCells[18].userEnteredValue.formulaValue.startsWith('=HYPERLINK("https://maps.google.com/'));
});

test('4. buildStructuredReportRequests generates 4 boxed sections, cell borders, outer section borders, frozen header, filters, banding, and wrapping', () => {
  const leads = [
    makeLead({
      id: 'rpt-1',
      instagramProfileUrl: 'https://www.instagram.com/dietdivine/',
      instagramVerificationStatus: 'Verified',
      linkedInProfileUrl: 'https://www.linkedin.com/company/diet-divine',
      lastVerifiedAt: '2026-11-28T03:00:00Z'
    }),
    makeLead({
      id: 'rpt-2',
      companyName: 'Wellness Studio',
      businessEmail: undefined,
      businessPhone: undefined,
      profileUrl: 'https://maps.google.com/?cid=2002'
    })
  ];

  const requests = buildStructuredReportRequests({
    sheetId: 1001,
    sheetTitle: 'Lead Report',
    clientName: 'Health Agency',
    exportModeLabel: 'Current Generated Leads',
    exportDateLabel: '2026-11-28 04:00 UTC',
    leads,
    needsCreateSheet: true
  });

  // 1. Sheet creation + properties (frozen row 9, hidden gridlines)
  const addSheet = requests.find((r) => r.addSheet)?.addSheet;
  assert.ok(addSheet);
  assert.equal(addSheet.properties.title, 'Lead Report');
  const props = requests.find((r) => r.updateSheetProperties)?.updateSheetProperties?.properties;
  assert.equal(props.gridProperties.frozenRowCount, 9);
  assert.equal(props.gridProperties.hideGridlines, true);

  // 2. Banner + 4 Section Labels + 20 Column Headings
  const headerUpdate = requests.find((r) => r.updateCells && r.updateCells.range.startRowIndex === 0)?.updateCells;
  assert.ok(headerUpdate);
  assert.equal(headerUpdate.rows[3].values[0].userEnteredValue.stringValue, 'A. LEAD OVERVIEW');
  assert.equal(headerUpdate.rows[5].values[0].userEnteredValue.numberValue, 2); // Total New Leads
  assert.equal(headerUpdate.rows[7].values[0].userEnteredValue.stringValue, 'B. BUSINESS INFORMATION');
  assert.equal(headerUpdate.rows[7].values[9].userEnteredValue.stringValue, 'C. SOCIAL MEDIA');
  assert.equal(headerUpdate.rows[7].values[13].userEnteredValue.stringValue, 'D. VERIFICATION');
  assert.equal(
    headerUpdate.rows[8].values.map((v: any) => v.userEnteredValue.stringValue).join('|'),
    STRUCTURED_REPORT_HEADERS.join('|')
  );

  // 3. Borders on every cell + 5 outer section box borders (Title, A, B, C, D)
  const cellBorderRepeats = requests.filter((r) => r.repeatCell?.cell?.userEnteredFormat?.borders);
  assert.ok(cellBorderRepeats.length >= 2, 'Section A and Table cells must all have borders');
  const boxBorders = requests.filter((r) => r.updateBorders);
  assert.equal(boxBorders.length, 5, 'Title, Section A, Section B, Section C, and Section D must have outer box borders');

  // 4. Banding & Basic Filter across all 20 columns with ZERO merges in table header or data rows (>= 8)
  assert.ok(requests.some((r) => r.addBanding?.bandedRange?.range?.endColumnIndex === 20));
  const basicFilter = requests.find((r) => r.setBasicFilter)?.setBasicFilter?.filter?.range;
  assert.equal(basicFilter.startRowIndex, 8);
  assert.equal(basicFilter.startColumnIndex, 0);
  assert.equal(basicFilter.endColumnIndex, 20);
  assert.equal(
    requests.filter((r) => r.mergeCells && r.mergeCells.range.startRowIndex >= 8).length,
    0,
    'No merged cells inside filterable table'
  );

  // 5. Primary Leads sheet also includes outer box borders
  const primaryRequests = buildSpreadsheetReportRequests({
    sheetId: 0,
    sheetTitle: 'Leads',
    clientName: 'Health Agency',
    totalLeadsInSheet: 2,
    exportDateLabel: '2026-11-28 04:00 UTC',
    needsBannerInsert: true,
    dataRowsForFormatting: [],
    dataStartRowIndex: 5,
    allDataRowsForWidths: []
  });
  assert.ok(primaryRequests.filter((r) => r.updateBorders).length >= 2);
});

test('5. exportLeadsToGoogleSheet with filterOptions exports ONLY current eligible leads and applies Lead Report + Leads batchUpdate', async () => {
  const originalFetch = globalThis.fetch;
  let appendedValues: any[][] = [];
  let batchUpdateRequests: any[] = [];

  const batchId = 'batch_e2e_1';
  const currentLead = makeLead({
    id: 'e2e-new-1',
    companyName: 'Diet Divine',
    profileUrl: 'https://maps.google.com/?cid=501',
    generationBatchId: batchId,
    exportEligible: true
  });
  const oldCrmLead = makeLead({
    id: 'e2e-old-crm',
    companyName: 'Old Unrelated CRM',
    profileUrl: 'https://maps.google.com/?cid=599',
    generationBatchId: 'batch_old'
  });

  try {
    globalThis.fetch = (async (url: any, init?: any) => {
      const urlStr = String(url);
      const method = (init?.method || 'GET').toUpperCase();

      if (urlStr.includes('drive/v3/files')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (urlStr.endsWith('/spreadsheets') && method === 'POST') {
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-upgrade-e2e',
            sheets: [{ properties: { sheetId: 0, title: 'Leads' } }]
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('!A1?valueInputOption=RAW') && method === 'PUT') {
        return new Response(JSON.stringify({ updatedRows: 1 }), { status: 200 });
      }
      if (urlStr.endsWith('/spreadsheets/sheet-upgrade-e2e') && method === 'GET') {
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-upgrade-e2e',
            sheets: [{ properties: { sheetId: 0, title: 'Leads' } }]
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes(':append')) {
        appendedValues = JSON.parse(init.body).values;
        return new Response(
          JSON.stringify({ updates: { updatedRows: appendedValues.length } }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/values/Leads!A:Y') && method === 'GET') {
        return new Response(
          JSON.stringify({ range: 'Leads!A1:Y2', values: [HEADERS, ...appendedValues] }),
          { status: 200 }
        );
      }
      if (urlStr.includes(':batchUpdate')) {
        batchUpdateRequests = JSON.parse(init.body).requests;
        return new Response(JSON.stringify({ replies: [] }), { status: 200 });
      }
      return originalFetch(url, init);
    }) as any;

    const result = await exportLeadsToGoogleSheet(
      'ya29.valid-test-token',
      'Diet Client',
      [currentLead, oldCrmLead],
      undefined,
      {
        exportModeLabel: 'Current Generated Leads',
        filterOptions: {
          mode: 'current_generated',
          activeWorkspaceId: 'ws-1',
          activeClientId: 'client-1',
          currentGenerationBatchId: batchId
        }
      }
    );

    assert.equal(result.success, true);
    assert.equal(result.addedCount, 1);
    assert.equal(appendedValues.length, 1);
    assert.equal(appendedValues[0][0], 'Diet Divine Clinic');

    // Confirm batchUpdate both formats 'Leads' (sheetId 0) and creates/formats 4-section 'Lead Report'
    const addedReportSheet = batchUpdateRequests.find((r) => r.addSheet?.properties?.title === 'Lead Report');
    assert.ok(addedReportSheet, 'Must create 4-section Lead Report tab');
    const reportSheetId = addedReportSheet.addSheet.properties.sheetId;
    assert.ok(
      batchUpdateRequests.some(
        (r) => r.setBasicFilter?.filter?.range?.sheetId === reportSheetId && r.setBasicFilter.filter.range.endColumnIndex === 20
      ),
      'Must enable filter on Lead Report headers'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('6. All Google Sheets API v4 batchUpdate integer fields (fontSize, pixelSize, sheetId, indices) are valid int32 and read-back confirms Leads + Lead Report tabs', async () => {
  const { buildSpreadsheetReportRequests, buildLeadExportRow } = await import('../src/services/sheetsExport');

  const sampleLead = makeLead({
    id: 'schema-1',
    companyName: 'Diet Divine',
    businessWebsite: 'https://dietdivine.co.in',
    businessEmail: 'care@dietdivine.co.in',
    businessPhone: '+91 98200 11223',
    instagramProfileUrl: 'https://www.instagram.com/dietdivine/',
    instagramVerificationStatus: 'Verified',
    linkedInProfileUrl: 'https://www.linkedin.com/company/diet-divine',
    linkedInVerificationStatus: 'VERIFIED'
  });

  const leadsRow = buildLeadExportRow(sampleLead, 'sheets');
  const combined = [
    ...buildSpreadsheetReportRequests({
      sheetId: 0,
      sheetTitle: 'Leads',
      clientName: 'Schema Check Client',
      totalLeadsInSheet: 1,
      exportDateLabel: '2026-11-28 12:30 UTC',
      needsBannerInsert: true,
      dataRowsForFormatting: [leadsRow],
      dataStartRowIndex: 5,
      allDataRowsForWidths: [leadsRow]
    }),
    ...buildStructuredReportRequests({
      sheetId: 1001,
      sheetTitle: 'Lead Report',
      clientName: 'Schema Check Client',
      exportModeLabel: 'Current Generated Leads',
      exportDateLabel: '2026-11-28 12:30 UTC',
      leads: [sampleLead],
      needsCreateSheet: true
    })
  ];

  const INT32_FIELDS = new Set([
    'fontSize',
    'pixelSize',
    'rowCount',
    'columnCount',
    'frozenRowCount',
    'sheetId',
    'index',
    'startRowIndex',
    'endRowIndex',
    'startColumnIndex',
    'endColumnIndex',
    'top',
    'bottom',
    'left',
    'right'
  ]);

  function assertValidInt32Fields(node: any, path = 'root') {
    if (Array.isArray(node)) {
      node.forEach((item, idx) => assertValidInt32Fields(item, `${path}[${idx}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, val] of Object.entries(node)) {
        // Ignore border objects whose keys are top/bottom/left/right
        const isPaddingScalar = INT32_FIELDS.has(key) && typeof val === 'number';
        if (isPaddingScalar) {
          assert.ok(
            Number.isInteger(val) && val >= -2147483648 && val <= 2147483647,
            `Google Sheets API v4 field "${path}.${key}" must be int32, got ${val}`
          );
        }
        assertValidInt32Fields(val, `${path}.${key}`);
      }
    }
  }

  assertValidInt32Fields(combined);

  // Also test high existing sheetId (near int32 max) doesn't overflow AND post-batchUpdate read-back reports both tabs
  const originalFetch = globalThis.fetch;
  let capturedAddSheetId = 0;
  let getCount = 0;
  let appendedRows: any[][] = [];

  try {
    globalThis.fetch = (async (url: any, init?: any) => {
      const urlStr = String(url);
      const method = (init?.method || 'GET').toUpperCase();

      if (urlStr.endsWith('/spreadsheets/sheet-high-id') && method === 'GET') {
        getCount++;
        if (getCount === 1) {
          return new Response(
            JSON.stringify({
              spreadsheetId: 'sheet-high-id',
              sheets: [{ properties: { sheetId: 2147483640, title: 'Leads' } }]
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-high-id',
            sheets: [
              { properties: { sheetId: 2147483640, title: 'Leads' } },
              { properties: { sheetId: capturedAddSheetId, title: 'Lead Report' } }
            ]
          }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/values/Leads!A:Y') && method === 'GET') {
        return new Response(
          JSON.stringify({ range: 'Leads!A1:Y2', values: [HEADERS, ...appendedRows] }),
          { status: 200 }
        );
      }
      if (urlStr.includes(':append')) {
        appendedRows = JSON.parse(init.body).values;
        return new Response(JSON.stringify({ updates: { updatedRows: appendedRows.length } }), { status: 200 });
      }
      if (urlStr.includes(':batchUpdate')) {
        const reqs = JSON.parse(init.body).requests;
        const addReq = reqs.find((r: any) => r.addSheet);
        capturedAddSheetId = addReq.addSheet.properties.sheetId;
        assert.ok(capturedAddSheetId > 0 && capturedAddSheetId <= 2147483647, 'reportSheetId must stay inside int32 range');
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-high-id',
            replies: reqs.map((r: any) =>
              r.addSheet ? { addSheet: { properties: { sheetId: capturedAddSheetId, title: 'Lead Report' } } } : {}
            )
          }),
          { status: 200 }
        );
      }
      return originalFetch(url, init);
    }) as any;

    const res = await exportLeadsToGoogleSheet(
      'ya29.valid-test-token',
      'High ID Client',
      [sampleLead],
      'sheet-high-id'
    );

    assert.equal(res.success, true);
    assert.equal(res.formattingApplied, true);
    assert.deepEqual(
      res.sheetTabs?.map((t) => t.title),
      ['Leads', 'Lead Report']
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
