import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import { SalesPilotMapsProvider } from '../src/server/salesPilotMapsProvider';
import { apiRouter } from '../src/server/apiHandler';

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
    assert.equal(okJson.count, 2);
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

    const sparseLead = okJson.leads.find((l: any) => l.companyName === 'PureBalance Nutrition Center');
    assert.ok(sparseLead);
    assert.equal(sparseLead.businessWebsite, undefined);
    assert.equal(sparseLead.businessPhone, undefined);
    assert.equal(sparseLead.businessEmail, undefined);
    assert.equal(sparseLead.contactVerificationStatus, 'Not listed');
    assert.equal(sparseLead.instagramVerificationStatus, 'Not Found');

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
    fingerprint8: null
  });
  assert.deepEqual(SalesPilotMapsProvider.computeSha256Fingerprint8(''), {
    configured: false,
    fingerprint8: null
  });
  assert.deepEqual(SalesPilotMapsProvider.computeSha256Fingerprint8('    '), {
    configured: false,
    fingerprint8: null
  });

  // 2. Valid secret trimming & exact 8-character hex calculation
  const sampleSecret = 'sample-salespilot-shared-token-2026';
  const expectedHash = crypto
    .createHash('sha256')
    .update(sampleSecret, 'utf8')
    .digest('hex')
    .slice(0, 8);

  const resultDirect = SalesPilotMapsProvider.computeSha256Fingerprint8(sampleSecret);
  assert.equal(resultDirect.configured, true);
  assert.equal(resultDirect.fingerprint8, expectedHash);
  assert.equal(resultDirect.fingerprint8.length, 8);
  assert.match(resultDirect.fingerprint8, /^[0-9a-f]{8}$/);

  // Whitespace trimming produces identical fingerprint
  const resultPadded = SalesPilotMapsProvider.computeSha256Fingerprint8(`  \n\t${sampleSecret}  `);
  assert.equal(resultPadded.configured, true);
  assert.equal(resultPadded.fingerprint8, expectedHash);
});

test('SalesPilot Maps auth fingerprint diagnostic endpoints enforce admin authorization and never leak secrets', async () => {
  const prevAdminKey = process.env.ADMIN_SECRET_KEY;
  const prevSpKey = process.env.SALESPILOT_MAPS_API_KEY;
  const prevLtKey = process.env.LINKEDIN_TOOL_MAPS_API_KEY;

  const testAdminKey = 'super_secret_admin_test_key_xyz';
  const testSpKey = 'sp_m2m_super_secret_token_12345';
  process.env.ADMIN_SECRET_KEY = testAdminKey;
  process.env.SALESPILOT_MAPS_API_KEY = testSpKey;
  delete process.env.LINKEDIN_TOOL_MAPS_API_KEY;

  const expectedSpFingerprint = crypto
    .createHash('sha256')
    .update(testSpKey, 'utf8')
    .digest('hex')
    .slice(0, 8);

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    // 1. Unauthenticated request to /salespilot-maps/auth-fingerprint returns 401
    const unauthRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`);
    assert.equal(unauthRes.status, 401);
    const unauthBody = await unauthRes.json();
    assert.ok(unauthBody.error.includes('Unauthorized admin access'));

    // 2. Unauthenticated request to /admin/auth-fingerprint returns 401
    const unauthAdminRes = await fetch(`${baseUrl}/api/admin/auth-fingerprint`);
    assert.equal(unauthAdminRes.status, 401);

    // 3. Authorized request using x-admin-key returns 200 with fingerprint and status
    const authRes = await fetch(`${baseUrl}/api/salespilot-maps/auth-fingerprint`, {
      headers: {
        'x-admin-key': testAdminKey
      }
    });
    assert.equal(authRes.status, 200);
    const authBody = await authRes.json();

    assert.equal(authBody.success, true);
    assert.equal(authBody.service, 'LinkedIn-Tool');
    assert.deepEqual(authBody.salesPilotMapsApiKey, {
      configured: true,
      fingerprint8: expectedSpFingerprint
    });
    assert.deepEqual(authBody.linkedinToolMapsApiKey, {
      configured: false,
      fingerprint8: null
    });

    // 4. CRITICAL: Confirm neither secret appears in the payload
    const bodyStr = JSON.stringify(authBody);
    assert.equal(bodyStr.includes(testAdminKey), false);
    assert.equal(bodyStr.includes(testSpKey), false);
  } finally {
    if (prevAdminKey !== undefined) process.env.ADMIN_SECRET_KEY = prevAdminKey;
    else delete process.env.ADMIN_SECRET_KEY;
    if (prevSpKey !== undefined) process.env.SALESPILOT_MAPS_API_KEY = prevSpKey;
    else delete process.env.SALESPILOT_MAPS_API_KEY;
    if (prevLtKey !== undefined) process.env.LINKEDIN_TOOL_MAPS_API_KEY = prevLtKey;
    else delete process.env.LINKEDIN_TOOL_MAPS_API_KEY;
    server.close();
  }
});

