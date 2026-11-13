import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeLeadRecord } from '../src/services/leadNormalizer';
import {
  HEADERS,
  validateLeadsForExport,
  buildLeadExportRow,
  buildCsvContent,
  buildXlsxRows,
  exportLeadsToGoogleSheet
} from '../src/services/sheetsExport';

test('1. Supabase snake_case DB rows normalize cleanly and export all 25 columns to Google Sheets without blank fields', async () => {
  const dbSnakeCaseRow = {
    id: 'db-lead-101',
    organization_id: 'org-001',
    workspace_id: 'ws-001',
    client_id: 'client-001',
    full_name: 'Dr. Elena Rostova',
    headline: 'Founder & Chief Executive Officer at BioCompute Labs',
    seniority: 'C-Level',
    current_job_title: 'Chief Executive Officer',
    company_name: 'BioCompute Labs GmbH',
    location: 'Germany',
    profile_url: 'http://www.wikidata.org/entity/Q99988877',
    linkedin_profile_url: 'https://www.linkedin.com/in/elena-rostova-biocompute',
    business_category: 'Biotechnology & AI',
    business_website: 'https://biocomputelabs.de',
    business_phone: '+49 30 5550199',
    business_address: 'Friedrichstrasse 100',
    business_city: 'Berlin',
    business_country: 'Germany',
    business_email: 'elena@biocomputelabs.de',
    contact_source: 'Wikidata SPARQL Query Service',
    contact_verification_status: 'Available',
    instagram_username: 'biocomputelabs',
    instagram_profile_url: 'https://www.instagram.com/biocomputelabs/',
    instagram_verification_status: 'Verified',
    relevance_score: 94,
    relevance_explanation: 'Matched C-Level Biotech Founder in Germany with verified contact channels',
    created_at: '2026-11-10T10:00:00.000Z',
    status: 'Interested',
    notes: 'Priority Q4 enterprise outreach'
  };

  const normalized = normalizeLeadRecord(dbSnakeCaseRow);
  assert.equal(normalized.fullName, 'Dr. Elena Rostova');
  assert.equal(normalized.linkedInProfileUrl, 'https://www.linkedin.com/in/elena-rostova-biocompute');
  assert.equal(normalized.profileUrl, 'http://www.wikidata.org/entity/Q99988877');
  assert.equal(normalized.currentJobTitle, 'Chief Executive Officer');
  assert.equal(normalized.seniority, 'C-Level');
  assert.equal(normalized.companyName, 'BioCompute Labs GmbH');
  assert.equal(normalized.businessCategory, 'Biotechnology & AI');
  assert.equal(normalized.headline, 'Founder & Chief Executive Officer at BioCompute Labs');

  const originalFetch = globalThis.fetch;
  const captured: { headerPut: any[][] | null; appendBody: { values: any[][] } | null } = {
    headerPut: null,
    appendBody: null
  };

  try {
    globalThis.fetch = async (url: any, init?: any) => {
      const urlStr = String(url);
      const method = (init?.method || 'GET').toUpperCase();

      if (urlStr.includes('drive/v3/files')) {
        return new Response(JSON.stringify({ files: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (urlStr === 'https://sheets.googleapis.com/v4/spreadsheets' && method === 'POST') {
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-norm-verify-001',
            sheets: [{ properties: { sheetId: 42, title: 'ClientLeads' } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('!A1?valueInputOption=RAW') && method === 'PUT') {
        captured.headerPut = JSON.parse(init.body).values;
        return new Response(JSON.stringify({ updatedRows: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (urlStr === 'https://sheets.googleapis.com/v4/spreadsheets/sheet-norm-verify-001' && method === 'GET') {
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-norm-verify-001',
            sheets: [{ properties: { sheetId: 42, title: 'ClientLeads' } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes(':append')) {
        captured.appendBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet-norm-verify-001',
            updates: {
              updatedRange: 'ClientLeads!A2:Y2',
              updatedRows: 1,
              updatedColumns: 25,
              updatedCells: 25
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes('/values/ClientLeads!A:Y') && method === 'GET') {
        const appendedRows = captured.appendBody?.values || [];
        return new Response(
          JSON.stringify({
            range: 'ClientLeads!A1:Y2',
            majorDimension: 'ROWS',
            values: [HEADERS, ...appendedRows]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes(':batchUpdate')) {
        return new Response(JSON.stringify({ spreadsheetId: 'sheet-norm-verify-001', replies: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return originalFetch(url, init);
    };

    const result = await exportLeadsToGoogleSheet(
      'ya29.valid-test-token',
      'BioCompute Client',
      [dbSnakeCaseRow as any]
    );

    assert.equal(result.success, true);
    assert.equal(result.addedCount, 1);
    assert.equal(result.updatedRows, 1);
    assert.ok(captured.headerPut);
    assert.equal(captured.headerPut[0].length, 25);
    assert.ok(captured.appendBody);

    const exportedRow = captured.appendBody.values[0];
    assert.equal(exportedRow.length, 25);
    assert.equal(exportedRow[0], 'Dr. Elena Rostova');
    assert.equal(exportedRow[1], 'https://www.linkedin.com/in/elena-rostova-biocompute');
    assert.equal(exportedRow[2], 'Chief Executive Officer');
    assert.equal(exportedRow[3], 'C-Level');
    assert.equal(exportedRow[4], 'BioCompute Labs GmbH');
    assert.equal(exportedRow[5], 'Biotechnology & AI');
    assert.equal(exportedRow[6], 'Founder & Chief Executive Officer at BioCompute Labs');
    assert.equal(exportedRow[7], 'https://biocomputelabs.de');
    assert.equal(exportedRow[8], 'Germany');
    assert.equal(exportedRow[9], 'Berlin');
    assert.equal(exportedRow[10], 'elena@biocomputelabs.de');
    assert.equal(exportedRow[11], '+49 30 5550199');
    assert.equal(exportedRow[14], '@biocomputelabs');
    assert.equal(exportedRow[18], 94);
    assert.equal(exportedRow[21], 'http://www.wikidata.org/entity/Q99988877');
    assert.equal(exportedRow[23], 'Interested');
    assert.equal(exportedRow[24], 'Priority Q4 enterprise outreach');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('2. Field aliases normalize without fabricating missing LinkedIn URLs, seniority, or industry', () => {
  const mixedPayload = {
    id: 'lead-alias-1',
    name: 'Markus Weber',
    jobTitle: 'Managing Director',
    company: 'Alpen Robotics AG',
    industryName: 'Industrial Automation',
    companyDescription: 'Autonomous warehouse robotics in Munich',
    profileUrl: 'http://www.wikidata.org/entity/Q1234567',
    businessCountry: 'Germany'
  };

  const normalized = normalizeLeadRecord(mixedPayload);
  assert.equal(normalized.fullName, 'Markus Weber');
  assert.equal(normalized.currentJobTitle, 'Managing Director');
  assert.equal(normalized.companyName, 'Alpen Robotics AG');
  assert.equal(normalized.businessCategory, 'Industrial Automation');
  assert.equal(normalized.headline, 'Autonomous warehouse robotics in Munich');
  assert.equal(normalized.linkedInProfileUrl, undefined, 'Must not fabricate linkedInProfileUrl when absent');
  assert.equal(normalized.profileUrl, 'http://www.wikidata.org/entity/Q1234567');

  const row = buildLeadExportRow(normalized, 'sheets');
  assert.equal(row[0], 'Markus Weber');
  assert.equal(row[1], '', 'LinkedIn Profile URL must stay empty rather than mapping Wikidata URL');
  assert.equal(row[2], 'Managing Director');
  assert.equal(row[3], '', 'Seniority must stay empty when undocumented');
  assert.equal(row[4], 'Alpen Robotics AG');
  assert.equal(row[5], 'Industrial Automation');
  assert.equal(row[6], 'Autonomous warehouse robotics in Munich');
  assert.equal(row[13], 'http://www.wikidata.org/entity/Q1234567', 'Generic URL remains in Contact Source URL');
  assert.equal(row[21], 'http://www.wikidata.org/entity/Q1234567', 'Generic URL remains in Source URL');

  // Legacy polluted DB row where Wikidata URL was accidentally stored in linkedin_profile_url
  const pollutedDbRow = {
    id: 'lead-polluted-1',
    full_name: 'Sabine Meyer',
    current_job_title: 'Entrepreneur',
    profile_url: 'http://www.wikidata.org/entity/Q888777',
    linkedin_profile_url: 'http://www.wikidata.org/entity/Q888777'
  };
  const cleaned = normalizeLeadRecord(pollutedDbRow);
  assert.equal(cleaned.linkedInProfileUrl, undefined);
  assert.equal(cleaned.profileUrl, 'http://www.wikidata.org/entity/Q888777');
  const cleanedRow = buildLeadExportRow(cleaned, 'sheets');
  assert.equal(cleanedRow[1], '', 'Polluted Wikidata URL must be excluded from LinkedIn Profile URL');
  assert.equal(cleanedRow[5], '', 'Industry must not fabricate B2B when absent');
  assert.equal(cleanedRow[21], 'http://www.wikidata.org/entity/Q888777');
});

test('3. Pre-export validation rejects placeholder or incomplete records and aborts if all records fail', async () => {
  const mixedLeads: any[] = [
    {
      id: 'bad-1',
      fullName: '',
      profileUrl: 'http://www.wikidata.org/entity/Q111'
    },
    {
      id: 'bad-2',
      full_name: 'Missing URL Lead'
    },
    {
      id: 'bad-3',
      full_name: 'Anonymous Lead',
      profile_url: 'urn:lead:fake-123'
    },
    {
      id: 'bad-4',
      full_name: 'Q999111',
      profile_url: 'http://www.wikidata.org/entity/Q999111'
    },
    {
      id: 'good-1',
      full_name: 'Valid Executive',
      profile_url: 'http://www.wikidata.org/entity/Q222',
      current_job_title: 'Director',
      company_name: 'Valid Corp'
    }
  ];

  const validation = validateLeadsForExport(mixedLeads);
  assert.equal(validation.invalidLeads.length, 4);
  assert.equal(validation.validLeads.length, 1);
  assert.equal(validation.validLeads[0].fullName, 'Valid Executive');
  assert.ok(validation.validationWarnings.length >= 1);

  await assert.rejects(
    async () => {
      await exportLeadsToGoogleSheet('ya29.valid-test-token', 'Bad Leads Client', [mixedLeads[0], mixedLeads[2]]);
    },
    /failed pre-export validation/i
  );
});

test('4. Read-back verification fails cleanly if Google Sheets returns blank rows or non-LinkedIn URL in Column B', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url: any, init?: any) => {
      const urlStr = String(url);
      const method = (init?.method || 'GET').toUpperCase();

      if (urlStr.includes('drive/v3/files')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      if (urlStr === 'https://sheets.googleapis.com/v4/spreadsheets' && method === 'POST') {
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-blank-readback', sheets: [{ properties: { sheetId: 0, title: 'Leads' } }] }),
          { status: 200 }
        );
      }
      if (urlStr.includes('!A1?valueInputOption=RAW')) {
        return new Response(JSON.stringify({ updatedRows: 1 }), { status: 200 });
      }
      if (urlStr === 'https://sheets.googleapis.com/v4/spreadsheets/sheet-blank-readback' && method === 'GET') {
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-blank-readback', sheets: [{ properties: { sheetId: 0, title: 'Leads' } }] }),
          { status: 200 }
        );
      }
      if (urlStr.includes(':append')) {
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet-blank-readback', updates: { updatedRows: 1 } }),
          { status: 200 }
        );
      }
      if (urlStr.includes('/values/Leads!A:Y') && method === 'GET') {
        // Simulate sheet placing a Wikidata URL in Column B instead of a genuine LinkedIn URL
        return new Response(
          JSON.stringify({
            range: 'Leads!A1:Y2',
            values: [HEADERS, ['Jane Doe', 'http://www.wikidata.org/entity/Q123', 'CEO', 'C-Level', 'Acme']]
          }),
          { status: 200 }
        );
      }
      return originalFetch(url, init);
    };

    await assert.rejects(
      async () => {
        await exportLeadsToGoogleSheet('ya29.valid-test-token', 'Verify Fail Client', [
          {
            id: 'lead-v-1',
            full_name: 'Jane Doe',
            current_job_title: 'CEO',
            company_name: 'Acme',
            profile_url: 'https://www.linkedin.com/in/janedoe'
          } as any
        ]);
      },
      /Read-back verification failed.*non-LinkedIn URL/i
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('5. CSV and XLSX row builders produce matching 25-column records from snake_case DB rows', () => {
  const dbRow: any = {
    id: 'lead-parity-1',
    full_name: 'Priya Nair',
    current_job_title: 'VP of Engineering',
    seniority: 'VP',
    company_name: 'FinStack Solutions',
    business_category: 'Financial Technology',
    headline: 'Scaling cloud payments architecture',
    business_website: 'https://finstack.io',
    business_country: 'India',
    business_city: 'Bengaluru',
    business_email: 'priya@finstack.io',
    business_phone: '+91 80 4000 1234',
    profile_url: 'http://www.wikidata.org/entity/Q776655',
    linkedin_profile_url: 'https://www.linkedin.com/in/priya-nair-finstack',
    relevance_score: 88,
    status: 'Contacted',
    notes: 'Sent intro deck',
    created_at: '2026-11-12T08:00:00.000Z'
  };

  const { csv, validCount, skippedInvalidCount } = buildCsvContent([dbRow]);
  assert.equal(validCount, 1);
  assert.equal(skippedInvalidCount, 0);

  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('Full Name,LinkedIn Profile URL,Job Title,Seniority,Company Name'));
  assert.ok(lines[1].includes('"Priya Nair"'));
  assert.ok(lines[1].includes('"https://www.linkedin.com/in/priya-nair-finstack"'));
  assert.ok(lines[1].includes('"VP of Engineering"'));
  assert.ok(lines[1].includes('"FinStack Solutions"'));
  assert.ok(lines[1].includes('"Financial Technology"'));

  const xlsxRows = buildXlsxRows([dbRow]);
  assert.equal(xlsxRows.length, 1);
  assert.equal(Object.keys(xlsxRows[0]).length, 25);
  assert.equal(xlsxRows[0]['Full Name'], 'Priya Nair');
  assert.equal(xlsxRows[0]['LinkedIn Profile URL'], 'https://www.linkedin.com/in/priya-nair-finstack');
  assert.equal(xlsxRows[0]['Job Title'], 'VP of Engineering');
  assert.equal(xlsxRows[0]['Seniority'], 'VP');
  assert.equal(xlsxRows[0]['Company Name'], 'FinStack Solutions');
  assert.equal(xlsxRows[0]['Industry'], 'Financial Technology');
  assert.equal(xlsxRows[0]['Company Description'], 'Scaling cloud payments architecture');
  assert.equal(xlsxRows[0]['Source URL'], 'http://www.wikidata.org/entity/Q776655');
  assert.equal(xlsxRows[0]['Outreach Status'], 'Contacted');
  assert.equal(xlsxRows[0]['Notes'], 'Sent intro deck');
});
