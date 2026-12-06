import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import http from 'node:http';
import { apiRouter } from '../src/server/apiHandler';
import { InstagramDiscoveryService } from '../src/server/instagramDiscoveryService';
import { createSignedTestToken } from '../src/server/serverAuthService';
import { WikidataLeadProvider } from '../src/services/leadProviders/WikidataLeadProvider';
import { SalesPilotMapsProvider } from '../src/server/salesPilotMapsProvider';
import { GoogleMapsPlacesService } from '../src/server/googleMapsPlacesService';

async function startTestServer() {
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  return { server, baseUrl };
}

test('Meta OAuth 190 / subcode 463 returns REAUTHORIZATION_REQUIRED, preserves Business Account ID, never leaks tokens, and supports Reconnect Instagram', async () => {
  const origFetch = globalThis.fetch;
  const origToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const origAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const origVersion = process.env.INSTAGRAM_GRAPH_API_VERSION;

  const EXPIRED_TOKEN = 'EAAG_EXPIRED_SESSION_TOKEN_SECRET_12345';
  const FRESH_TOKEN = 'EAAG_FRESH_RECONNECTED_TOKEN_SECRET_98765';
  const PRESERVED_ACCOUNT_ID = '17841465081227107';

  const { server, baseUrl } = await startTestServer();

  try {
    InstagramDiscoveryService.resetGraphDiagnostics();
    process.env.INSTAGRAM_ACCESS_TOKEN = EXPIRED_TOKEN;
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = PRESERVED_ACCOUNT_ID;
    process.env.INSTAGRAM_GRAPH_API_VERSION = 'v26.0';

    let metaCallCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();

      // Local test HTTP server calls should pass through using native http or handle explicitly?
      // Wait: mock only Meta Graph API calls and leave localhost calls intact!
      if (url.startsWith(baseUrl)) {
        return origFetch(input, init);
      }

      if (url.includes('graph.facebook.com')) {
        metaCallCount++;
        if (url.includes(encodeURIComponent(EXPIRED_TOKEN))) {
          return new Response(
            JSON.stringify({
              error: {
                message: `Error validating access token: Session has expired on Tuesday, 01-Dec-26 12:00:00 PST. The current time is Saturday, 05-Dec-26. access_token=${EXPIRED_TOKEN}`,
                type: 'OAuthException',
                code: 190,
                error_subcode: 463,
                fbtrace_id: 'TRACE_190_463'
              }
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (url.includes(encodeURIComponent(FRESH_TOKEN))) {
          if (url.includes('fields=id,username,name,followers_count')) {
            return new Response(
              JSON.stringify({
                id: PRESERVED_ACCOUNT_ID,
                username: 'agency_business',
                name: 'Agency Business',
                followers_count: 5400
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.includes('/me/permissions')) {
            return new Response(
              JSON.stringify({
                data: [
                  { permission: 'instagram_basic', status: 'granted' },
                  { permission: 'pages_show_list', status: 'granted' },
                  { permission: 'pages_read_engagement', status: 'granted' }
                ]
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.includes('/me/accounts')) {
            return new Response(
              JSON.stringify({
                data: [
                  {
                    id: '999000111',
                    name: 'Agency Page',
                    instagram_business_account: {
                      id: PRESERVED_ACCOUNT_ID,
                      username: 'agency_business'
                    }
                  }
                ]
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.includes('business_discovery.username(')) {
            return new Response(
              JSON.stringify({
                business_discovery: {
                  username: 'instagram',
                  name: 'Instagram',
                  followers_count: 123456
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
        }
      }

      return origFetch(input, init);
    }) as typeof fetch;

    // 1. Validate endpoint detects Meta 190 / 463 -> REAUTHORIZATION_REQUIRED
    const valRes = await origFetch(`${baseUrl}/instagram-graph/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ testUsername: 'instagram' })
    });
    assert.equal(valRes.status, 200);
    const valJson: any = await valRes.json();
    assert.equal(valJson.connectionStatus, 'REAUTHORIZATION_REQUIRED');
    assert.equal(valJson.businessDiscoveryStatus, 'REAUTHORIZATION_REQUIRED');
    assert.equal(valJson.reauthorizationRequired, true);
    assert.equal(valJson.tokenExpired, true);
    assert.equal(valJson.errorCode, 190);
    assert.equal(valJson.errorSubcode, 463);
    assert.equal(valJson.hasAccountId, true);
    assert.equal(valJson.accountIdMasked, '1784***7107');
    assert.equal(JSON.stringify(valJson).includes(EXPIRED_TOKEN), false);

    // 2. Diagnostics endpoint reflects REAUTHORIZATION_REQUIRED and preserves Business Account ID
    const diagRes = await origFetch(`${baseUrl}/instagram-graph/diagnostics`);
    assert.equal(diagRes.status, 200);
    const diagJson: any = await diagRes.json();
    assert.equal(diagJson.connectionStatus, 'REAUTHORIZATION_REQUIRED');
    assert.equal(diagJson.reauthorizationRequired, true);
    assert.equal(diagJson.hasAccountId, true);
    assert.equal(diagJson.accountIdMasked, '1784***7107');
    assert.equal(JSON.stringify(diagJson).includes(EXPIRED_TOKEN), false);

    // 3. Background discovery lookup skips hammering Meta with the already-known expired token
    const callsBeforeBg = metaCallCount;
    const bgFollower = await InstagramDiscoveryService.fetchFollowerCountViaGraphApi('prospect_biz');
    assert.equal(bgFollower.found, false);
    assert.equal(bgFollower.apiAttempted, false);
    assert.equal(bgFollower.errorCode, 190);
    assert.equal(bgFollower.errorSubcode, 463);
    assert.equal(metaCallCount, callsBeforeBg, 'Must not retry already-expired token automatically');

    // 4. Reconnect endpoint rejects unauthenticated and non-admin callers
    const unauthRes = await origFetch(`${baseUrl}/instagram-graph/reconnect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: FRESH_TOKEN })
    });
    assert.equal(unauthRes.status, 401);

    const memberToken = createSignedTestToken({
      userId: 'member-1',
      email: 'member@example.com',
      role: 'member'
    });
    const nonAdminRes = await origFetch(`${baseUrl}/instagram-graph/reconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memberToken}`
      },
      body: JSON.stringify({ accessToken: FRESH_TOKEN })
    });
    assert.equal(nonAdminRes.status, 403);

    // 5. Authorized admin reconnects Instagram WITHOUT re-entering Account ID (preserves existing ID)
    const adminToken = createSignedTestToken({
      userId: 'admin-1',
      email: 'admin@example.com',
      role: 'admin'
    });
    const reconnectRes = await origFetch(`${baseUrl}/instagram-graph/reconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        accessToken: FRESH_TOKEN,
        testUsername: 'instagram'
      })
    });
    assert.equal(reconnectRes.status, 200);
    const reconnectJson: any = await reconnectRes.json();
    assert.equal(reconnectJson.success, true);
    assert.equal(reconnectJson.connectionStatus, 'Connected');
    assert.equal(reconnectJson.reauthorizationRequired, false);
    assert.equal(reconnectJson.accountIdMasked, '1784***7107');
    assert.equal(reconnectJson.followerCountReturned, true);
    assert.equal(reconnectJson.followerCount, 123456);
    assert.equal(JSON.stringify(reconnectJson).includes(FRESH_TOKEN), false);
    assert.equal(JSON.stringify(reconnectJson).includes(EXPIRED_TOKEN), false);

    // 6. Diagnostics endpoint now reports Connected and still preserves Account ID
    const postDiagRes = await origFetch(`${baseUrl}/instagram-graph/diagnostics`);
    const postDiag: any = await postDiagRes.json();
    assert.equal(postDiag.connectionStatus, 'Connected');
    assert.equal(postDiag.reauthorizationRequired, false);
    assert.equal(postDiag.accountIdMasked, '1784***7107');
    assert.equal(JSON.stringify(postDiag).includes(FRESH_TOKEN), false);

    // 7. Website discovery and other providers remain operational regardless of Meta state
    const htmlParsed = InstagramDiscoveryService.parseInstagramUsernameFromHtml(
      '<a href="https://www.instagram.com/healthy_bakery/">Instagram</a>'
    );
    assert.equal(htmlParsed?.username, 'healthy_bakery');
    assert.ok(typeof WikidataLeadProvider === 'function');
    assert.ok(typeof SalesPilotMapsProvider.getDiagnostics === 'function');
    assert.ok(typeof GoogleMapsPlacesService.getDiagnostics === 'function');
  } finally {
    globalThis.fetch = origFetch;
    if (origToken === undefined) delete process.env.INSTAGRAM_ACCESS_TOKEN;
    else process.env.INSTAGRAM_ACCESS_TOKEN = origToken;
    if (origAccountId === undefined) delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    else process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = origAccountId;
    if (origVersion === undefined) delete process.env.INSTAGRAM_GRAPH_API_VERSION;
    else process.env.INSTAGRAM_GRAPH_API_VERSION = origVersion;
    InstagramDiscoveryService.resetGraphDiagnostics();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('SettingsView diagnostics UI detects 190/463, displays REAUTHORIZATION_REQUIRED, and provides Reconnect Instagram button', () => {
  const settingsSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/SettingsView.tsx'),
    'utf8'
  );

  assert.match(settingsSource, /REAUTHORIZATION_REQUIRED/);
  assert.match(settingsSource, /activeErrorCode === 190/);
  assert.match(settingsSource, /activeErrorSubcode === 463/);
  assert.match(settingsSource, /Reconnect Instagram/);
  assert.match(settingsSource, /\/api\/instagram-graph\/reconnect/);
  assert.match(settingsSource, /type="password"/);
  assert.match(settingsSource, /setIgReconnectToken\(''\)/);
});
