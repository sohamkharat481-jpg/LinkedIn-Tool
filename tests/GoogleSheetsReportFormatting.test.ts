import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HEADERS,
  buildFormattedRowCells,
  buildLeadExportRow,
  buildSpreadsheetReportRequests,
  computeOptimalColumnWidths,
  exportLeadsToGoogleSheet
} from '../src/services/sheetsExport';

test('1. buildFormattedRowCells converts URLs, mailto:, tel: links, numeric scores, and normalizes missing values to N/A', () => {
  const sampleLead = {
    id: 'lead-fmt-1',
    fullName: 'Claire Bennett',
    linkedInProfileUrl: 'https://www.linkedin.com/in/claire-bennett-uk',
    currentJobTitle: 'Managing Director',
    seniority: 'Director',
    companyName: 'Bennett & Co',
    businessCategory: 'Management Consulting',
    headline: 'Helping mid-market industrial companies expand across Europe.',
    businessWebsite: 'https://bennettandco.co.uk',
    businessCountry: 'United Kingdom',
    businessCity: 'London',
    businessEmail: 'claire@bennettandco.co.uk',
    businessPhone: '+44 20 7946 0011',
    contactPerson: 'Claire Bennett',
    businessAddress: '10 Fleet St, London',
    contactPageUrl: 'https://bennettandco.co.uk/contact',
    instagramUsername: 'bennettandco_uk',
    instagramProfileUrl: 'https://www.instagram.com/bennettandco_uk/',
    instagramVerificationStatus: 'Source Confirmed',
    otherSocialUrls: ['https://www.linkedin.com/company/bennett-and-co'],
    relevanceScore: 92,
    relevanceExplanation: 'Matches UK Director criteria with verified direct email & phone',
    contactVerificationStatus: 'Available',
    profileUrl: 'https://www.wikidata.org/wiki/Q919191',
    dateAdded: '2026-11-14',
    status: 'Not Contacted',
    notes: ''
  };

  const rawRow = buildLeadExportRow(sampleLead, 'sheets');
  const cells = buildFormattedRowCells(rawRow);
  assert.equal(cells.length, 25);

  // Clickable hyperlinks
  assert.equal(
    cells[1].userEnteredValue.formulaValue,
    '=HYPERLINK("https://www.linkedin.com/in/claire-bennett-uk", "https://www.linkedin.com/in/claire-bennett-uk")'
  );
  assert.equal(
    cells[7].userEnteredValue.formulaValue,
    '=HYPERLINK("https://bennettandco.co.uk", "https://bennettandco.co.uk")'
  );
  assert.equal(
    cells[10].userEnteredValue.formulaValue,
    '=HYPERLINK("mailto:claire@bennettandco.co.uk", "claire@bennettandco.co.uk")'
  );
  assert.equal(
    cells[11].userEnteredValue.formulaValue,
    '=HYPERLINK("tel:+442079460011", "+44 20 7946 0011")'
  );
  assert.equal(
    cells[13].userEnteredValue.formulaValue,
    '=HYPERLINK("https://bennettandco.co.uk/contact", "https://bennettandco.co.uk/contact")'
  );
  assert.equal(
    cells[15].userEnteredValue.formulaValue,
    '=HYPERLINK("https://www.instagram.com/bennettandco_uk/", "https://www.instagram.com/bennettandco_uk/")'
  );
  assert.equal(
    cells[17].userEnteredValue.formulaValue,
    '=HYPERLINK("https://www.linkedin.com/company/bennett-and-co", "https://www.linkedin.com/company/bennett-and-co")'
  );
  assert.equal(
    cells[21].userEnteredValue.formulaValue,
    '=HYPERLINK("https://www.wikidata.org/wiki/Q919191", "https://www.wikidata.org/wiki/Q919191")'
  );

  // Numeric relevance score
  assert.equal(cells[18].userEnteredValue.numberValue, 92);

  // Missing Notes -> consistent muted N/A
  assert.equal(cells[24].userEnteredValue.stringValue, 'N/A');
  assert.equal(cells[24].userEnteredFormat.textFormat.italic, true);

  // Also check explicit "Unavailable" becomes N/A
  const sparseRow = new Array(25).fill('');
  sparseRow[0] = 'John Doe';
  sparseRow[11] = 'Unavailable';
  const sparseCells = buildFormattedRowCells(sparseRow);
  assert.equal(sparseCells[10].userEnteredValue.stringValue, 'N/A');
  assert.equal(sparseCells[11].userEnteredValue.stringValue, 'N/A');
});

test('2. computeOptimalColumnWidths respects recommended widths and max caps', () => {
  const longText = 'A'.repeat(400);
  const widths = computeOptimalColumnWidths([
    [
      'Alexandar Longname-Executive',
      'https://www.linkedin.com/in/alexandar-longname',
      'Chief Technology & Strategy Officer',
      'C-Level',
      'Global Industrial Robotics Corp',
      'Automation',
      longText,
      'https://globalrobotics.com',
      'Germany',
      'Munich / Bavaria',
      'alex@globalrobotics.com',
      '+49 89 5550199',
      longText,
      'https://globalrobotics.com/contact',
      '@globalrobotics',
      'https://www.instagram.com/globalrobotics/',
      'Source Confirmed',
      longText,
      95,
      longText,
      'Available',
      'https://www.wikidata.org/wiki/Q123',
      '2026-11-14',
      'Not Contacted',
      longText
    ]
  ]);

  assert.equal(widths.length, 25);
  assert.ok(widths[0] >= 190 && widths[0] <= 210, 'Full Name bounded near 190px');
  assert.ok(widths[2] >= 220 && widths[2] <= 240, 'Job Title bounded near 220px');
  assert.ok(widths[4] >= 200 && widths[4] <= 225, 'Company bounded near 200px');
  assert.ok(widths[8] >= 130 && widths[8] <= 150, 'Country bounded near 130px');
  assert.ok(widths[9] >= 160 && widths[9] <= 185, 'City / Region bounded near 160px');
  assert.ok(widths[18] >= 115 && widths[18] <= 130, 'Relevance Score near 120px');
  assert.ok(widths[6] <= 270, 'Description capped to prevent excessively wide columns');
  assert.ok(widths[24] <= 270, 'Notes capped to prevent excessively wide columns');
});

test('3. buildSpreadsheetReportRequests emits all 6 Google Sheets API formatting features with zero merges inside filterable table', () => {
  const sampleRow = buildLeadExportRow(
    {
      id: 'lead-req-1',
      fullName: 'Satya Nadella',
      companyName: 'Microsoft',
      currentJobTitle: 'Chief Executive Officer',
      businessWebsite: 'https://www.microsoft.com/',
      businessEmail: 'contact@microsoft.com',
      businessPhone: '+1-425-882-8080',
      profileUrl: 'https://www.wikidata.org/wiki/Q7426870',
      instagramUsername: 'microsoft',
      instagramProfileUrl: 'https://www.instagram.com/microsoft/',
      instagramVerificationStatus: 'Source Confirmed',
      contactVerificationStatus: 'Available',
      relevanceScore: 95
    },
    'sheets'
  );

  const requests = buildSpreadsheetReportRequests({
    sheetId: 7,
    sheetTitle: 'Leads',
    clientName: 'Enterprise Tech',
    totalLeadsInSheet: 1,
    exportDateLabel: '2026-11-14 03:03 UTC',
    needsBannerInsert: true,
    dataRowsForFormatting: [sampleRow],
    dataStartRowIndex: 5,
    allDataRowsForWidths: [sampleRow]
  });

  // Verify all 6 required request types exist
  assert.ok(requests.some((r) => Boolean(r.updateSheetProperties)));
  assert.ok(requests.some((r) => Boolean(r.repeatCell)));
  assert.ok(requests.some((r) => Boolean(r.updateDimensionProperties)));
  assert.ok(requests.some((r) => Boolean(r.addBanding)));
  assert.ok(requests.some((r) => Boolean(r.setBasicFilter)));
  assert.ok(requests.some((r) => Boolean(r.addConditionalFormatRule)));

  const sheetProps = requests.find((r) => r.updateSheetProperties)?.updateSheetProperties?.properties;
  assert.equal(sheetProps.gridProperties.frozenRowCount, 5);
  assert.equal(sheetProps.gridProperties.hideGridlines, true);

  // Verify report title, SalesPilot subtitle, and metadata values
  const bannerUpdate = requests.find(
    (r) => r.updateCells && r.updateCells.range.startRowIndex === 0
  )?.updateCells;
  assert.equal(bannerUpdate.rows[0].values[0].userEnteredValue.stringValue, 'LINKEDIN LEAD INTELLIGENCE REPORT');
  assert.equal(bannerUpdate.rows[1].values[0].userEnteredValue.stringValue, 'Generated by SalesPilot');
  assert.equal(bannerUpdate.rows[2].values[0].userEnteredValue.stringValue, 'Client: Enterprise Tech');
  assert.equal(bannerUpdate.rows[2].values[6].userEnteredValue.stringValue, 'Export Date: 2026-11-14 03:03 UTC');
  assert.equal(bannerUpdate.rows[2].values[15].userEnteredValue.stringValue, 'Total Leads: 1');
  assert.equal(bannerUpdate.rows[4].values.map((v: any) => v.userEnteredValue.stringValue).join('|'), HEADERS.join('|'));

  // Verify basic filter starts on header row 5 (index 4) across all 25 columns
  const filterReq = requests.find((r) => r.setBasicFilter)?.setBasicFilter?.filter?.range;
  assert.equal(filterReq.startRowIndex, 4);
  assert.equal(filterReq.startColumnIndex, 0);
  assert.equal(filterReq.endColumnIndex, 25);

  // Verify ZERO merged cells inside the filterable data table (rows >= 4)
  const badMerges = requests
    .filter((r) => r.mergeCells)
    .filter((r) => r.mergeCells.range.startRowIndex >= 4);
  assert.equal(badMerges.length, 0, 'No merged cells allowed inside the filterable data table');
});

test('4. Re-exporting to an already formatted sheet appends below headers and replaces stale banding/conditional rules cleanly', async () => {
  const originalFetch = globalThis.fetch;
  let capturedBatchRequests: any[] = [];
  let capturedAppendRange = '';

  const lead1 = {
    id: 'lead-re-1',
    fullName: 'Elena Vance',
    linkedInProfileUrl: 'https://www.linkedin.com/in/elena-vance',
    currentJobTitle: 'Founder',
    companyName: 'Vance Advisory',
    profileUrl: 'https://www.wikidata.org/wiki/Q10101'
  };

  try {
    globalThis.fetch = (async (url: any, init?: any) => {
      const urlStr = String(url);
      const method = (init?.method || 'GET').toUpperCase();

      if (urlStr.endsWith('/spreadsheets/sheet-existing-fmt') && method === 'GET') {
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-existing-fmt',
            sheets: [
              {
                properties: { sheetId: 12, title: 'Leads' },
                bandedRanges: [{ bandedRangeId: 991 }],
                conditionalFormats: [{}, {}]
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/values/Leads!A:Y') && method === 'GET') {
        // First read (dedup): sheet already has 4-row banner + header at index 4 + 1 existing row at index 5
        if (!capturedAppendRange) {
          return new Response(
            JSON.stringify({
              range: 'Leads!A1:Y6',
              values: [
                ['LINKEDIN LEAD INTELLIGENCE REPORT'],
                ['Generated by SalesPilot'],
                ['Client: Existing', '', '', '', '', '', 'Export Date: ...', '', '', '', '', '', '', '', '', 'Total Leads: 1'],
                [],
                HEADERS,
                ['Existing Person', 'https://www.linkedin.com/in/existing-person']
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        // Read-back after append
        return new Response(
          JSON.stringify({
            range: 'Leads!A1:Y7',
            values: [
              ['LINKEDIN LEAD INTELLIGENCE REPORT'],
              ['Generated by SalesPilot'],
              ['Client: Existing'],
              [],
              HEADERS,
              ['Existing Person', 'https://www.linkedin.com/in/existing-person'],
              buildLeadExportRow(lead1, 'sheets')
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes(':append')) {
        capturedAppendRange = JSON.parse(init.body).range;
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-existing-fmt', updates: { updatedRows: 1 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes(':batchUpdate')) {
        capturedBatchRequests = JSON.parse(init.body).requests;
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-existing-fmt', replies: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(url, init);
    }) as any;

    const res = await exportLeadsToGoogleSheet(
      'ya29.valid-test-token',
      'Existing Client',
      [lead1 as any],
      'sheet-existing-fmt'
    );

    assert.equal(res.success, true);
    assert.equal(res.addedCount, 1);
    assert.equal(capturedAppendRange, 'Leads!A5', 'Must append anchored on row 5 table headers so spacer row 4 is not overwritten');
    assert.equal(
      capturedBatchRequests.some((r) => Boolean(r.insertDimension)),
      false,
      'Should NOT insert another 4-row banner when banner already exists'
    );
    assert.ok(
      capturedBatchRequests.some((r) => r.deleteBanding?.bandedRangeId === 991),
      'Should clear stale banding before re-adding'
    );
    assert.equal(
      capturedBatchRequests.filter((r) => Boolean(r.deleteConditionalFormatRule)).length,
      2,
      'Should clear stale conditional format rules before re-adding'
    );
    const dataUpdate = capturedBatchRequests.find(
      (r) => r.updateCells && r.updateCells.range.startRowIndex === 6
    )?.updateCells;
    assert.ok(dataUpdate, 'Should format the newly appended row at row index 6');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('5. Formatting batchUpdate failure never fails a verified data export', async () => {
  const originalFetch = globalThis.fetch;
  const lead = {
    id: 'lead-resilient-1',
    fullName: 'Marcus Sterling',
    linkedInProfileUrl: 'https://www.linkedin.com/in/marcus-sterling',
    currentJobTitle: 'CEO',
    companyName: 'Sterling Corp',
    profileUrl: 'https://www.wikidata.org/wiki/Q555111'
  };

  try {
    globalThis.fetch = (async (url: any, init?: any) => {
      const urlStr = String(url);
      const method = (init?.method || 'GET').toUpperCase();
      if (urlStr.includes('drive/v3/files')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (urlStr.endsWith('/spreadsheets') && method === 'POST') {
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-fmt-fail', sheets: [{ properties: { sheetId: 0, title: 'Leads' } }] }),
          { status: 200 }
        );
      }
      if (urlStr.includes('!A1?valueInputOption=RAW')) {
        return new Response(JSON.stringify({ updatedRows: 1 }), { status: 200 });
      }
      if (urlStr.endsWith('/spreadsheets/sheet-fmt-fail') && method === 'GET') {
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-fmt-fail', sheets: [{ properties: { sheetId: 0, title: 'Leads' } }] }),
          { status: 200 }
        );
      }
      if (urlStr.includes(':append')) {
        return new Response(JSON.stringify({ updates: { updatedRows: 1 } }), { status: 200 });
      }
      if (urlStr.includes('!A:Y') && method === 'GET') {
        return new Response(
          JSON.stringify({ range: 'Leads!A1:Y2', values: [HEADERS, buildLeadExportRow(lead, 'sheets')] }),
          { status: 200 }
        );
      }
      if (urlStr.includes(':batchUpdate')) {
        return new Response(JSON.stringify({ error: { message: 'Transient formatting quota error' } }), { status: 500 });
      }
      return originalFetch(url, init);
    }) as any;

    const res = await exportLeadsToGoogleSheet('ya29.valid-test-token', 'Resilient Client', [lead as any]);
    assert.equal(res.success, true);
    assert.equal(res.addedCount, 1);
    assert.equal(res.spreadsheetId, 'sheet-fmt-fail');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
