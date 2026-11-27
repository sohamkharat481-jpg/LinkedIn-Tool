import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { GoogleMapsPlacesService } from '../src/server/googleMapsPlacesService';
import { apiRouter } from '../src/server/apiHandler';

test('GoogleMapsPlacesService diagnostics returns valid structure', () => {
  const diag = GoogleMapsPlacesService.getDiagnostics();
  assert.equal(diag.providerName, 'Google Maps Places API (New)');
  assert.ok(typeof diag.requestCount === 'number');
  assert.ok(['Connected', 'Not Configured', 'Error'].includes(diag.connectionStatus));
});

test('GoogleMapsPlacesService searchPlaces throws when API key is missing', async () => {
  const originalKey = process.env.GOOGLE_MAPS_API_KEY;
  const originalViteKey = process.env.VITE_GOOGLE_MAPS_API_KEY;
  delete process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.VITE_GOOGLE_MAPS_API_KEY;

  await assert.rejects(async () => {
    await GoogleMapsPlacesService.searchPlaces({
      niche: 'Clinical Dietitian',
      country: 'India',
      city: 'Mumbai',
      maxResults: 5
    });
  }, /Google Maps API key is not configured/);

  if (originalKey) process.env.GOOGLE_MAPS_API_KEY = originalKey;
  if (originalViteKey) process.env.VITE_GOOGLE_MAPS_API_KEY = originalViteKey;
});

test('Maps API routes (/api/maps/diagnostics, /api/maps/search-places, /api/maps/place-details) handle requests and use pageSize', async () => {
  const originalKey = process.env.GOOGLE_MAPS_API_KEY;
  const originalFetch = globalThis.fetch;

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Diagnostics endpoint works without key
    delete process.env.GOOGLE_MAPS_API_KEY;
    const diagRes = await originalFetch(`${baseUrl}/api/maps/diagnostics`);
    assert.equal(diagRes.status, 200);
    const diagJson = await diagRes.json();
    assert.equal(diagJson.providerName, 'Google Maps Places API (New)');
    assert.equal(diagJson.authStatus, 'Missing API Key');

    // 2. Search returns 400 on missing niche/country
    const badRes = await originalFetch(`${baseUrl}/api/maps/search-places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ niche: 'Clinical Dietitian' })
    });
    assert.equal(badRes.status, 400);

    // 3. Search returns 503 when key is missing
    const unconfRes = await originalFetch(`${baseUrl}/api/maps/search-places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ niche: 'Clinical Dietitian', country: 'India', city: 'Mumbai' })
    });
    assert.equal(unconfRes.status, 503);

    // 4. Mocked Places API (New) verifies pageSize, field masks, and key security
    process.env.GOOGLE_MAPS_API_KEY = 'test-server-only-key-123456';
    let capturedBody: any = null;
    let capturedHeaders: Record<string, string> = {};

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }
      if (urlStr === 'https://places.googleapis.com/v1/places:searchText') {
        capturedBody = JSON.parse(String(init?.body || '{}'));
        capturedHeaders = (init?.headers || {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            places: [
              {
                id: 'ChIJTestPlace01',
                displayName: { text: 'Mumbai Clinical Nutrition Clinic' },
                formattedAddress: 'Bandra West, Mumbai, Maharashtra, India',
                nationalPhoneNumber: '022 1234 5678',
                websiteUri: 'https://clinic.example.in',
                googleMapsUri: 'https://maps.google.com/?cid=12345',
                primaryType: 'nutritionist'
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr === 'https://places.googleapis.com/v1/places/ChIJTestPlace01') {
        return new Response(
          JSON.stringify({
            id: 'ChIJTestPlace01',
            displayName: { text: 'Mumbai Clinical Nutrition Clinic' },
            formattedAddress: 'Bandra West, Mumbai, Maharashtra, India',
            googleMapsUri: 'https://maps.google.com/?cid=12345'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected external fetch URL: ${urlStr}`);
    }) as typeof fetch;

    const okRes = await originalFetch(`${baseUrl}/api/maps/search-places`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ niche: 'Clinical Dietitian', country: 'India', city: 'Mumbai', maxResults: 50 })
    });
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.success, true);
    assert.equal(okJson.count, 1);
    assert.equal(okJson.places[0].placeId, 'ChIJTestPlace01');
    assert.equal(okJson.places[0].businessName, 'Mumbai Clinical Nutrition Clinic');
    assert.equal(capturedBody.pageSize, 20);
    assert.equal(capturedBody.maxResultCount, undefined);
    assert.ok(capturedHeaders['X-Goog-FieldMask'].includes('places.id'));

    const detailsRes = await originalFetch(`${baseUrl}/api/maps/place-details/ChIJTestPlace01`);
    assert.equal(detailsRes.status, 200);
    const detailsJson = await detailsRes.json();
    assert.equal(detailsJson.success, true);
    assert.equal(detailsJson.place.placeId, 'ChIJTestPlace01');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey !== undefined) {
      process.env.GOOGLE_MAPS_API_KEY = originalKey;
    } else {
      delete process.env.GOOGLE_MAPS_API_KEY;
    }
    server.close();
  }
});
