import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { SalesPilotMapsProvider } from '../src/server/salesPilotMapsProvider';
import { apiRouter } from '../src/server/apiHandler';
import {
  createSignedTestToken,
  getDeterministicOrganizationId,
  getDeterministicWorkspaceId,
  resolveSupabaseUserContext
} from '../src/server/serverAuthService';
import { authenticatedFetch } from '../src/services/apiClient';
import { setAuthTokenForTesting } from '../src/services/auth';

test('SalesPilotMapsProvider validates endpoint URLs and blocks private SSRF hosts', () => {
  assert.equal(SalesPilotMapsProvider.validateEndpointUrl('').valid, false);
  assert.equal(SalesPilotMapsProvider.validateEndpointUrl('ftp://salespilot.example.com/maps').valid, false);
  assert.equal(SalesPilotMapsProvider.validateEndpointUrl('http://127.0.0.1:3000/api/maps').valid, false);
  assert.equal(SalesPilotMapsProvider.validateEndpointUrl('http://localhost:3000/api/maps').valid, false);
  assert.equal(SalesPilotMapsProvider.validateEndpointUrl('http://169.254.169.254/latest').valid, false);
  assert.equal(SalesPilotMapsProvider.validateEndpointUrl('http://10.0.0.5/api').valid, false);

  const valid = SalesPilotMapsProvider.validateEndpointUrl('https://salespilot.example.com/api/maps/search-places?token=ignore');
  assert.equal(valid.valid, true);
  assert.equal(valid.sanitizedOrigin, 'https://salespilot.example.com/api/maps/search-places');
});

test('SalesPilotMapsProvider diagnostics reflects unconfigured vs configured state without exposing secrets', () => {
  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  SalesPilotMapsProvider.resetDiagnostics();

  delete process.env.SALESPILOT_MAPS_API_URL;
  delete process.env.SALESPILOT_MAPS_API_KEY;
  const unconfigured = SalesPilotMapsProvider.getDiagnostics();
  assert.equal(unconfigured.providerName, 'SalesPilot Maps API');
  assert.equal(unconfigured.connectionStatus, 'Not Configured');
  assert.equal(unconfigured.endpointConfigured, false);
  assert.equal(unconfigured.authStatus, 'Optional / No API Key Configured');

  process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/maps/search-places';
  process.env.SALESPILOT_MAPS_API_KEY = 'sp_live_secret_value_999';
  const configured = SalesPilotMapsProvider.getDiagnostics();
  assert.equal(configured.connectionStatus, 'Connected');
  assert.equal(configured.endpointConfigured, true);
  assert.equal(configured.authStatus, 'API Key Configured');
  assert.equal(JSON.stringify(configured).includes('sp_live_secret_value_999'), false);

  if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
  else delete process.env.SALESPILOT_MAPS_API_URL;
  if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
  else delete process.env.SALESPILOT_MAPS_API_KEY;
});

test('SalesPilot Maps API routes handle discovery, enrichment, verification statuses, diagnostics, and key redaction', async () => {
  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;
  SalesPilotMapsProvider.resetDiagnostics();

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    // 1. Unconfigured endpoint returns 503
    delete process.env.SALESPILOT_MAPS_API_URL;
    delete process.env.SALESPILOT_MAPS_API_KEY;
    const missingEnvRes = await originalFetch(`${baseUrl}/api/salespilot-maps/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ niche: 'Clinical Dietitian', country: 'India', city: 'Mumbai' })
    });
    assert.equal(missingEnvRes.status, 503);

    // 2. Missing niche/country returns 400
    process.env.SALESPILOT_MAPS_API_URL = 'https://salespilot.example.com/api/maps/search-places';
    const badRes = await originalFetch(`${baseUrl}/api/salespilot-maps/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ niche: 'Clinical Dietitian' })
    });
    assert.equal(badRes.status, 400);

    // 3. Mock SalesPilot Maps API + official website contact/social enrichment (zero live/paid requests)
    process.env.SALESPILOT_MAPS_API_KEY = 'sp_secret_test_key_abc123';
    let capturedRequestBody: any = null;
    let capturedHeaders: Record<string, string> = {};

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }

      if (urlStr === 'https://salespilot.example.com/api/maps/search-places') {
        capturedRequestBody = JSON.parse(String(init?.body || '{}'));
        capturedHeaders = (init?.headers || {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            success: true,
            results: [
              {
                businessName: 'NutriCare Mumbai Clinic',
                address: 'Bandra West, Mumbai, Maharashtra 400050, India',
                phone: '+91 22 4000 1234',
                website: 'https://nutricaremumbai.in',
                category: 'Clinical Dietitian',
                sourceReference: 'https://maps.google.com/?cid=987654321',
                city: 'Mumbai',
                state: 'Maharashtra',
                country: 'India'
              },
              {
                businessName: 'PureBalance Nutrition Center',
                address: 'Andheri West, Mumbai, Maharashtra, India',
                category: 'Dietitian',
                sourceReference: 'ChIJPureBalance02'
                // Deliberately omit phone & website to ensure missing fields are never fabricated
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr === 'https://nutricaremumbai.in' || urlStr === 'https://nutricaremumbai.in/') {
        return new Response(
          `<html><body>
            <a href="mailto:care@nutricaremumbai.in">Email Us</a>
            <a href="https://www.instagram.com/nutricaremumbai/">Instagram</a>
            <a href="https://www.linkedin.com/in/dr-ananya-mehta">Founder LinkedIn</a>
          </body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const okRes = await originalFetch(`${baseUrl}/api/salespilot-maps/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        niche: 'Clinical Dietitian',
        country: 'India',
        state: 'Maharashtra',
        city: 'Mumbai',
        radiusMeters: 5000,
        maxResults: 10,
        enrichContacts: true
      })
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();

    assert.equal(okJson.success, true);
    assert.equal(okJson.provider, 'SalesPilot Maps API');
    assert.equal(okJson.count, 1);
    assert.equal(okJson.businesses.length, 2);
    assert.deepEqual(capturedRequestBody, {
      query: 'Clinical Dietitian',
      location: 'Mumbai, Maharashtra, India'
    });
    assert.equal(
      Object.keys(capturedHeaders).some((k) => k.toLowerCase() === 'authorization'),
      false,
      'Authorization header must NOT be sent to SalesPilot M2M endpoint'
    );
    assert.equal(capturedHeaders['X-API-Key'], 'sp_secret_test_key_abc123');
    assert.equal(capturedHeaders['Content-Type'], 'application/json');
    assert.equal(capturedHeaders['Accept'], 'application/json');

    const enrichedLead = okJson.leads.find((l: any) => l.companyName === 'NutriCare Mumbai Clinic');
    assert.ok(enrichedLead);
    assert.equal(enrichedLead.businessEmail, 'care@nutricaremumbai.in');
    assert.equal(enrichedLead.instagramUsername, 'nutricaremumbai');
    assert.equal(enrichedLead.instagramSourceStatus, 'Source Confirmed');
    assert.equal(enrichedLead.contactVerificationStatus, 'Available');
    assert.equal(enrichedLead.linkedInProfileUrl, 'https://www.linkedin.com/in/dr-ananya-mehta');

    // Sparse candidate without phone or website is excluded from qualifying leads and never fabricated
    const excludedSparseInLeads = okJson.leads.find((l: any) => l.companyName === 'PureBalance Nutrition Center');
    assert.equal(excludedSparseInLeads, undefined);
    const rawSparseBusiness = okJson.businesses.find((b: any) => b.businessName === 'PureBalance Nutrition Center');
    assert.ok(rawSparseBusiness);
    assert.equal(rawSparseBusiness.website, undefined);
    assert.equal(rawSparseBusiness.phone, undefined);
    assert.equal(okJson.exclusionBreakdown.missingWebsite, 1);
    assert.equal(okJson.exclusionBreakdown.totalExcluded, 1);
    assert.equal(okJson.searchReport.candidatesDiscovered, 2);
    assert.equal(okJson.searchReport.finalQualifyingLeads, 1);
    assert.equal(okJson.searchReport.reconciled, true);

    // Diagnostics updated
    const diagRes = await originalFetch(`${baseUrl}/api/salespilot-maps/diagnostics`);
    assert.equal(diagRes.status, 200);
    const diagJson = await diagRes.json();
    assert.equal(diagJson.connectionStatus, 'Connected');
    assert.equal(diagJson.lastBusinessesRetrieved, 2);
    assert.equal(diagJson.totalBusinessesRetrieved, 2);
    assert.equal(diagJson.lastError, null);

    // 4. Upstream failure redacts API key in response and diagnostics
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.startsWith(baseUrl)) return originalFetch(input, init);
      return new Response('Forbidden for key sp_secret_test_key_abc123', { status: 403 });
    }) as typeof fetch;

    const failRes = await originalFetch(`${baseUrl}/api/salespilot-maps/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ niche: 'Clinical Dietitian', country: 'India', enrichContacts: false })
    });
    assert.equal(failRes.status, 502);
    const failJson = await failRes.json();
    assert.equal(failJson.error.includes('sp_secret_test_key_abc123'), false);
    assert.ok(failJson.error.includes('[REDACTED]'));
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    SalesPilotMapsProvider.resetDiagnostics();
    server.close();
  }
});

test('Regression: SalesPilot M2M auth sends X-API-Key without Authorization Bearer header and uses { query, location } payload', async () => {
  const prevUrl = process.env.SALESPILOT_MAPS_API_URL;
  const prevKey = process.env.SALESPILOT_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;
  SalesPilotMapsProvider.resetDiagnostics();

  process.env.SALESPILOT_MAPS_API_URL = 'https://sales-pilot-f4uv.vercel.app/api/v1/googlemaps/search';
  process.env.SALESPILOT_MAPS_API_KEY = 'm2m_shared_secret_regression_token';

  let observedMethod = '';
  let observedHeaders: Record<string, string> = {};
  let observedBody: any = null;

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    observedMethod = init?.method || '';
    observedHeaders = (init?.headers || {}) as Record<string, string>;
    observedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(
      JSON.stringify({
        results: [
          {
            name: 'Mumbai Gut & Clinical Nutrition',
            formatted_address: 'Lower Parel, Mumbai, Maharashtra, India',
            formatted_phone_number: '+91 22 5555 0101',
            website: 'https://mumbaigut.in',
            place_id: 'ChIJRegressionPlace01',
            types: ['nutritionist']
          }
        ]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const businesses = await SalesPilotMapsProvider.searchBusinesses({
      niche: 'Clinical Dietitian',
      country: 'India',
      state: 'Maharashtra',
      city: 'Mumbai',
      maxResults: 5
    });

    assert.equal(observedMethod, 'POST');
    assert.equal(
      Object.keys(observedHeaders).some((k) => k.toLowerCase() === 'authorization'),
      false
    );
    assert.equal(observedHeaders['X-API-Key'], 'm2m_shared_secret_regression_token');
    assert.equal(observedHeaders['Content-Type'], 'application/json');
    assert.equal(observedHeaders['Accept'], 'application/json');
    assert.deepEqual(observedBody, {
      query: 'Clinical Dietitian',
      location: 'Mumbai, Maharashtra, India'
    });

    assert.equal(businesses.length, 1);
    assert.equal(businesses[0].businessName, 'Mumbai Gut & Clinical Nutrition');
    assert.equal(businesses[0].address, 'Lower Parel, Mumbai, Maharashtra, India');
    assert.equal(businesses[0].phone, '+91 22 5555 0101');
    assert.equal(businesses[0].website, 'https://mumbaigut.in');
    assert.equal(businesses[0].sourceReference, 'ChIJRegressionPlace01');
    assert.equal(businesses[0].category, 'nutritionist');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl !== undefined) process.env.SALESPILOT_MAPS_API_URL = prevUrl;
    else delete process.env.SALESPILOT_MAPS_API_URL;
    if (prevKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    SalesPilotMapsProvider.resetDiagnostics();
  }
});

test('SalesPilotMapsProvider.computeSha256Fingerprint8 computes exact 8-char SHA-256 fingerprint without exposing secret', () => {
  // 1. Missing or empty values
  assert.deepEqual(SalesPilotMapsProvider.computeSha256Fingerprint8(undefined), {
    configured: false,
    fingerprint: null
  });
  assert.deepEqual(SalesPilotMapsProvider.computeSha256Fingerprint8(''), {
    configured: false,
    fingerprint: null
  });
  assert.deepEqual(SalesPilotMapsProvider.computeSha256Fingerprint8('   \t\n '), {
    configured: false,
    fingerprint: null
  });

  // 2. Valid secret trimming & exact 8-character hex calculation
  const sampleSecret = 'sample-salespilot-shared-token-2026';
  const expectedHash = crypto
    .createHash('sha256')
    .update(sampleSecret, 'utf8')
    .digest('hex')
    .slice(0, 8);

  const resultDirect = SalesPilotMapsProvider.computeSha256Fingerprint8(sampleSecret);
  assert.deepEqual(resultDirect, {
    configured: true,
    fingerprint: expectedHash
  });
  assert.equal(resultDirect.fingerprint!.length, 8);
  assert.match(resultDirect.fingerprint!, /^[0-9a-f]{8}$/);

  // Whitespace trimming produces identical fingerprint
  const resultPadded = SalesPilotMapsProvider.computeSha256Fingerprint8(`  \n\t${sampleSecret}  `);
  assert.deepEqual(resultPadded, {
    configured: true,
    fingerprint: expectedHash
  });
});

test('GET /api/salespilot-maps/auth-fingerprint enforces existing admin auth, Cache-Control: no-store, exact shape, and handles missing config', async () => {
  const prevServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevSpKey = process.env.SALESPILOT_MAPS_API_KEY;

  const testServiceKey = 'test-existing-service-role-key-secret-value';
  const testSpKey = '  sp_m2m_super_secret_token_12345  ';
  process.env.SUPABASE_SERVICE_ROLE_KEY = testServiceKey;
  process.env.SALESPILOT_MAPS_API_KEY = testSpKey;

  const expectedSpFingerprint = crypto
    .createHash('sha256')
    .update(testSpKey.trim(), 'utf8')
    .digest('hex')
    .slice(0, 8);

  const memberToken = createSignedTestToken({
    userId: 'user-member-01',
    email: 'member@example.com',
    role: 'member'
  });
  const adminToken = createSignedTestToken({
    userId: 'user-admin-01',
    email: 'admin@example.com',
    role: 'admin'
  });
  const ownerToken = createSignedTestToken({
    userId: 'user-owner-01',
    email: 'owner@example.com',
    role: 'owner'
  });

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    // 1. Unauthenticated request returns 401 with Cache-Control: no-store
    const unauthRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`);
    assert.equal(unauthRes.status, 401);
    assert.equal(unauthRes.headers.get('cache-control'), 'no-store');

    // 2. Using SALESPILOT_MAPS_API_KEY as x-admin-key is rejected (no new secret / no auth bypass)
    const bypassAttemptRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: { 'x-admin-key': testSpKey.trim() }
    });
    assert.equal(bypassAttemptRes.status, 401);
    assert.equal(bypassAttemptRes.headers.get('cache-control'), 'no-store');

    // 3. Authenticated non-admin member returns 403 Forbidden
    const memberRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: { Authorization: `Bearer ${memberToken}` }
    });
    assert.equal(memberRes.status, 403);
    assert.equal(memberRes.headers.get('cache-control'), 'no-store');

    // 4. Authenticated admin bearer token returns 200 with exact { configured, fingerprint }
    const adminRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.headers.get('cache-control'), 'no-store');
    const adminBody = await adminRes.json();
    assert.deepEqual(Object.keys(adminBody).sort(), ['configured', 'fingerprint']);
    assert.deepEqual(adminBody, {
      configured: true,
      fingerprint: expectedSpFingerprint
    });

    // 5. Authenticated owner bearer token returns 200 with exact { configured, fingerprint }
    const ownerRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: { Authorization: `Bearer ${ownerToken}` }
    });
    assert.equal(ownerRes.status, 200);
    assert.equal(ownerRes.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await ownerRes.json(), {
      configured: true,
      fingerprint: expectedSpFingerprint
    });

    // 6. Existing SUPABASE_SERVICE_ROLE_KEY header auth returns 200 without leaking secrets
    const serviceRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: { 'x-admin-secret': testServiceKey }
    });
    assert.equal(serviceRes.status, 200);
    assert.equal(serviceRes.headers.get('cache-control'), 'no-store');
    const serviceBody = await serviceRes.json();
    assert.deepEqual(serviceBody, {
      configured: true,
      fingerprint: expectedSpFingerprint
    });

    const bodyStr = JSON.stringify(serviceBody);
    assert.equal(bodyStr.includes(testServiceKey), false);
    assert.equal(bodyStr.includes(testSpKey.trim()), false);

    // 7. Missing SALESPILOT_MAPS_API_KEY returns { configured: false, fingerprint: null }
    delete process.env.SALESPILOT_MAPS_API_KEY;
    const missingRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(missingRes.status, 200);
    assert.equal(missingRes.headers.get('cache-control'), 'no-store');
    const missingBody = await missingRes.json();
    assert.deepEqual(Object.keys(missingBody).sort(), ['configured', 'fingerprint']);
    assert.deepEqual(missingBody, {
      configured: false,
      fingerprint: null
    });

    // 8. Whitespace-only SALESPILOT_MAPS_API_KEY also returns { configured: false, fingerprint: null }
    process.env.SALESPILOT_MAPS_API_KEY = '   \n  ';
    const blankRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(blankRes.status, 200);
    assert.deepEqual(await blankRes.json(), {
      configured: false,
      fingerprint: null
    });
  } finally {
    if (prevServiceKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevServiceKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (prevSpKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevSpKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    server.close();
  }
});

test('authenticatedFetch & SettingsView diagnostic card enforce active admin session and display only status and fingerprint', async () => {
  const prevApiBase = process.env.VITE_API_BASE_URL;
  const prevSpKey = process.env.SALESPILOT_MAPS_API_KEY;

  const testSpKey = 'sp_m2m_authenticated_fetch_secret_789';
  process.env.SALESPILOT_MAPS_API_KEY = testSpKey;
  const expectedFingerprint = crypto
    .createHash('sha256')
    .update(testSpKey.trim(), 'utf8')
    .digest('hex')
    .slice(0, 8);

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.VITE_API_BASE_URL = baseUrl;

  const adminToken = createSignedTestToken({
    userId: 'settings-admin-user',
    email: 'admin@example.com',
    role: 'admin'
  });
  const memberToken = createSignedTestToken({
    userId: 'settings-member-user',
    email: 'member@example.com',
    role: 'member'
  });

  try {
    // 1. Unauthenticated session via authenticatedFetch -> 401
    setAuthTokenForTesting(null);
    const unauthRes = await authenticatedFetch('/api/salespilot-maps/auth-fingerprint');
    assert.equal(unauthRes.status, 401);

    // 2. Non-admin session via authenticatedFetch -> 403
    setAuthTokenForTesting(memberToken);
    const memberRes = await authenticatedFetch('/api/salespilot-maps/auth-fingerprint');
    assert.equal(memberRes.status, 403);

    // 3. Admin session via authenticatedFetch -> 200 with fingerprint
    setAuthTokenForTesting(adminToken);
    const adminRes = await authenticatedFetch('/api/salespilot-maps/auth-fingerprint');
    assert.equal(adminRes.status, 200);
    const body = await adminRes.json();
    assert.deepEqual(body, {
      configured: true,
      fingerprint: expectedFingerprint
    });
    assert.equal(JSON.stringify(body).includes(testSpKey), false);

    // 4. Verify SettingsView.tsx renders button and uses authenticatedFetch
    const settingsSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/SettingsView.tsx'),
      'utf-8'
    );
    assert.ok(
      settingsSource.includes('Check SalesPilot Maps Secret Fingerprint'),
      'SettingsView.tsx must include Check SalesPilot Maps Secret Fingerprint button'
    );
    assert.ok(
      settingsSource.includes("authenticatedFetch(") &&
        settingsSource.includes("'/api/salespilot-maps/auth-fingerprint'"),
      'SettingsView.tsx must call GET /api/salespilot-maps/auth-fingerprint via authenticatedFetch'
    );
  } finally {
    setAuthTokenForTesting(null);
    if (prevApiBase !== undefined) process.env.VITE_API_BASE_URL = prevApiBase;
    else delete process.env.VITE_API_BASE_URL;
    if (prevSpKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevSpKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    server.close();
  }
});

function createMockDbClient(tables: Record<string, any[]>) {
  return {
    from(table: string) {
      const rows = [...(tables[table] || [])];
      const filters: Array<(row: any) => boolean> = [];
      let rowLimit: number | null = null;

      const builder: any = {
        select() {
          return builder;
        },
        eq(col: string, val: any) {
          filters.push((row) => row?.[col] === val);
          return builder;
        },
        limit(n: number) {
          rowLimit = n;
          return builder;
        },
        async maybeSingle() {
          const filtered = rows.filter((r) => filters.every((fn) => fn(r)));
          return { data: filtered.length > 0 ? filtered[0] : null, error: null };
        },
        then(resolve: any, reject: any) {
          let filtered = rows.filter((r) => filters.every((fn) => fn(r)));
          if (rowLimit !== null) {
            filtered = filtered.slice(0, rowLimit);
          }
          return Promise.resolve({ data: filtered, error: null }).then(resolve, reject);
        }
      };

      return builder;
    }
  };
}

test('Regression: resolveSupabaseUserContext resolves authoritative owner/admin context without trusting user_metadata', async () => {
  const userId = '00000000-0000-4000-8000-000000000101';

  // 1. Owner with empty team_members but organizations.owner_id = userId -> resolves 'owner'
  const orgOwnerDb = createMockDbClient({
    team_members: [],
    organizations: [{ id: 'org-owned-1', owner_id: userId }],
    workspaces: [],
    users: []
  });
  assert.deepEqual(await resolveSupabaseUserContext({ id: userId }, orgOwnerDb), {
    organizationId: 'org-owned-1',
    role: 'owner'
  });

  // 2. Owner with empty team_members & organizations but workspaces.owner_id = userId -> resolves 'owner'
  const wsOwnerDb = createMockDbClient({
    team_members: [],
    organizations: [],
    workspaces: [{ id: 'ws-owned-1', organization_id: 'org-from-ws-1', owner_id: userId }],
    users: []
  });
  assert.deepEqual(await resolveSupabaseUserContext({ id: userId }, wsOwnerDb), {
    organizationId: 'org-from-ws-1',
    role: 'owner'
  });

  // 3. Owner with empty team_members, organizations & workspaces but users.role = 'owner' -> resolves 'owner'
  const usersOwnerDb = createMockDbClient({
    team_members: [],
    organizations: [],
    workspaces: [],
    users: [{ id: userId, organization_id: 'org-from-users-1', role: 'owner' }]
  });
  assert.deepEqual(await resolveSupabaseUserContext({ id: userId }, usersOwnerDb), {
    organizationId: 'org-from-users-1',
    role: 'owner'
  });

  // 4. Multi-org user with ['member', 'owner'] in team_members -> prefers 'owner'
  const multiOrgDb = createMockDbClient({
    team_members: [
      { user_id: userId, organization_id: 'org-invited-member', role: 'member' },
      { user_id: userId, organization_id: 'org-primary-owner', role: 'owner' }
    ],
    organizations: [],
    workspaces: [],
    users: []
  });
  assert.deepEqual(await resolveSupabaseUserContext({ id: userId }, multiOrgDb), {
    organizationId: 'org-primary-owner',
    role: 'owner'
  });

  // 5. Client-writable user_metadata.role: 'owner' NEVER promotes a DB 'member'
  const memberOnlyDb = createMockDbClient({
    team_members: [{ user_id: userId, organization_id: 'org-member-only', role: 'member' }],
    organizations: [],
    workspaces: [],
    users: [{ id: userId, organization_id: 'org-member-only', role: 'member' }]
  });
  const spoofedSupabaseUser: any = {
    id: userId,
    user_metadata: { role: 'owner' },
    app_metadata: {}
  };
  assert.deepEqual(await resolveSupabaseUserContext(spoofedSupabaseUser, memberOnlyDb), {
    organizationId: 'org-member-only',
    role: 'member'
  });

  // 6. Server-controlled app_metadata.role: 'admin' resolves 'admin'
  assert.deepEqual(
    await resolveSupabaseUserContext(
      { id: userId, app_metadata: { role: 'admin' } },
      createMockDbClient({ team_members: [], organizations: [], workspaces: [], users: [] })
    ),
    { organizationId: undefined, role: 'admin' }
  );
});

test('Regression: GET /api/salespilot-maps/auth-fingerprint authorizes owner for own tenant, blocks cross-tenant access, and rejects spoofed role headers', async () => {
  const prevSpKey = process.env.SALESPILOT_MAPS_API_KEY;
  const testSpKey = 'sp_regression_tenant_auth_secret_456';
  process.env.SALESPILOT_MAPS_API_KEY = testSpKey;
  const expectedFingerprint = crypto
    .createHash('sha256')
    .update(testSpKey.trim(), 'utf8')
    .digest('hex')
    .slice(0, 8);

  const ownerAId = 'owner-tenant-a';
  const ownerBId = 'owner-tenant-b';
  const memberAId = 'member-tenant-a';

  const orgAId = getDeterministicOrganizationId(ownerAId);
  const wsAId = getDeterministicWorkspaceId(ownerAId);
  const orgBId = getDeterministicOrganizationId(ownerBId);
  const wsBId = getDeterministicWorkspaceId(ownerBId);

  const ownerAToken = createSignedTestToken({ userId: ownerAId, email: 'ownerA@example.com', role: 'owner' });
  const ownerBToken = createSignedTestToken({ userId: ownerBId, email: 'ownerB@example.com', role: 'owner' });
  const memberToken = createSignedTestToken({ userId: memberAId, email: 'memberA@example.com', role: 'member' });

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    // 1. Owner A accessing with their own deterministic organization/workspace headers -> 200
    const ownTenantRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: {
        Authorization: `Bearer ${ownerAToken}`,
        'x-organization-id': orgAId,
        'x-workspace-id': wsAId
      }
    });
    assert.equal(ownTenantRes.status, 200);
    assert.equal(ownTenantRes.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await ownTenantRes.json(), {
      configured: true,
      fingerprint: expectedFingerprint
    });

    // 2. Owner A accessing with their own deterministic workspace header -> 200
    const ownWsRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: {
        Authorization: `Bearer ${ownerAToken}`,
        'x-workspace-id': wsAId
      }
    });
    assert.equal(ownWsRes.status, 200);

    // 3. Cross-tenant access: Owner B requesting Org A via header or query -> 403 Forbidden
    const crossOrgHeaderRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: {
        Authorization: `Bearer ${ownerBToken}`,
        'x-organization-id': orgAId
      }
    });
    assert.equal(crossOrgHeaderRes.status, 403);
    assert.equal(crossOrgHeaderRes.headers.get('cache-control'), 'no-store');

    const crossOrgQueryRes = await fetch(
      `${baseUrl}/api/salespilot-maps/auth-fingerprint?organizationId=${encodeURIComponent(orgAId)}`,
      { headers: { Authorization: `Bearer ${ownerBToken}` } }
    );
    assert.equal(crossOrgQueryRes.status, 403);

    // 4. Cross-tenant access: Owner B requesting Workspace A via header or query -> 403 Forbidden
    const crossWsHeaderRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: {
        Authorization: `Bearer ${ownerBToken}`,
        'x-workspace-id': wsAId
      }
    });
    assert.equal(crossWsHeaderRes.status, 403);

    const crossWsQueryRes = await fetch(
      `${baseUrl}/api/salespilot-maps/auth-fingerprint?workspaceId=${encodeURIComponent(wsAId)}`,
      { headers: { Authorization: `Bearer ${ownerBToken}` } }
    );
    assert.equal(crossWsQueryRes.status, 403);

    // 5. Member attempting to spoof client-supplied role headers/query -> 403 Forbidden
    const spoofedRoleRes = await fetch(
      `${baseUrl}/api/salespilot-maps/auth-fingerprint?role=owner`,
      {
        headers: {
          Authorization: `Bearer ${memberToken}`,
          'x-role': 'owner',
          'x-user-role': 'admin'
        }
      }
    );
    assert.equal(spoofedRoleRes.status, 403);
    assert.equal(spoofedRoleRes.headers.get('cache-control'), 'no-store');

    // Sanity check: Owner B with their own tenant still gets 200
    const ownerBOwnRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: {
        Authorization: `Bearer ${ownerBToken}`,
        'x-organization-id': orgBId,
        'x-workspace-id': wsBId
      }
    });
    assert.equal(ownerBOwnRes.status, 200);
  } finally {
    if (prevSpKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevSpKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    server.close();
  }
});

