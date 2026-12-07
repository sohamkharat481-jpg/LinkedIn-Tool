import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import http from 'node:http';
import { apiRouter } from '../src/server/apiHandler';
import { InstagramDiscoveryService } from '../src/server/instagramDiscoveryService';
import { InstagramCredentialService } from '../src/server/instagramCredentialService';
import {
  createSignedTestToken,
  getDeterministicOrganizationId,
  getDeterministicWorkspaceId
} from '../src/server/serverAuthService';

function createPersistentMockSupabaseAdmin(opts: {
  workspaces: Array<{ id: string; organization_id: string; owner_id: string; name: string }>;
  clients: Array<{ id: string; workspace_id: string; organization_id: string; name: string; created_at: string }>;
  failWrites?: boolean;
}) {
  const rows: Array<Record<string, any>> = [];
  let failWriteFlag = Boolean(opts.failWrites);

  const makeQuery = (table: string) => {
    const filters: Array<{ col: string; val: any }> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let pendingOp: 'select' | 'upsert' | 'update' = 'select';
    let payloadData: any = null;

    const getSource = (): Array<Record<string, any>> => {
      if (table === 'workspaces') return opts.workspaces;
      if (table === 'clients') return opts.clients;
      if (table === 'instagram_integrations') return rows;
      return [];
    };

    const run = async (): Promise<{ data: any; error: any }> => {
      if (pendingOp === 'upsert' && table === 'instagram_integrations') {
        if (failWriteFlag) {
          return { data: null, error: { message: 'Simulated database write error', code: '57P01' } };
        }
        const existingIdx = rows.findIndex(
          (r) =>
            r.workspace_id === payloadData.workspace_id &&
            r.client_id === payloadData.client_id
        );
        const now = new Date().toISOString();
        const saved = {
          id: existingIdx >= 0 ? rows[existingIdx].id : `ig-row-${rows.length + 1}`,
          created_at: existingIdx >= 0 ? rows[existingIdx].created_at : now,
          ...payloadData,
          updated_at: payloadData.updated_at || now
        };
        if (existingIdx >= 0) rows[existingIdx] = saved;
        else rows.push(saved);
        return { data: { ...saved }, error: null };
      }

      if (pendingOp === 'update' && table === 'instagram_integrations') {
        for (const r of rows) {
          if (filters.every((f) => r[f.col] === f.val)) {
            Object.assign(r, payloadData);
          }
        }
        return { data: null, error: null };
      }

      let filtered = getSource().filter((r) => filters.every((f) => r[f.col] === f.val));
      if (orderCol) {
        filtered = [...filtered].sort((a, b) => {
          const av = String(a[orderCol!] || '');
          const bv = String(b[orderCol!] || '');
          return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (limitCount !== null) {
        filtered = filtered.slice(0, limitCount);
      }
      return { data: filtered.map((r) => ({ ...r })), error: null };
    };

    const builder: any = {
      select: () => builder,
      eq: (col: string, val: any) => {
        filters.push({ col, val });
        return builder;
      },
      order: (col: string, o?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = o?.ascending !== false;
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      upsert: (payload: any) => {
        pendingOp = 'upsert';
        payloadData = payload;
        return builder;
      },
      update: (payload: any) => {
        pendingOp = 'update';
        payloadData = payload;
        return builder;
      },
      single: async () => {
        const res = await run();
        const first = Array.isArray(res.data) ? res.data[0] : res.data;
        return { data: first ?? null, error: res.error };
      },
      maybeSingle: async () => {
        const res = await run();
        const first = Array.isArray(res.data) ? res.data[0] : res.data;
        return { data: first ?? null, error: res.error };
      },
      then: (resolve: any, reject: any) => run().then(resolve, reject)
    };
    return builder;
  };

  return {
    rows,
    setFailWrites: (v: boolean) => {
      failWriteFlag = v;
    },
    from: (table: string) => makeQuery(table)
  };
}

async function startServer() {
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}/api` };
}

test('E2E Instagram persistence survives cold restarts, overrides expired env token, enforces key stability, and isolates tenants', async () => {
  const origFetch = globalThis.fetch;
  const origLog = console.log;
  const origWarn = console.warn;
  const origErr = console.error;
  const origEnvToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const origEnvAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const origEncKey = process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY;
  const origLegacyKey = process.env.ENCRYPTION_KEY;

  const EXPIRED_ENV_TOKEN = 'EAAG_OLD_EXPIRED_ENV_TOKEN_2026_12_01';
  const FRESH_USER_A_TOKEN = 'EAAG_FRESH_USER_A_PERSISTED_TOKEN_889900';
  const ACCOUNT_ID_A = '17841465081227107';

  const USER_A = 'tenant-owner-a';
  const WS_A = getDeterministicWorkspaceId(USER_A);
  const ORG_A = getDeterministicOrganizationId(USER_A);
  const CLIENT_A = 'client-a-1';

  const USER_B = 'tenant-owner-b';
  const WS_B = getDeterministicWorkspaceId(USER_B);
  const ORG_B = getDeterministicOrganizationId(USER_B);
  const CLIENT_B = 'client-b-1';

  const KEY_V1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const KEY_V2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  const capturedLogs: string[] = [];
  const captureFn =
    (orig: (...args: any[]) => void) =>
    (...args: any[]) => {
      capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      orig(...args);
    };
  console.log = captureFn(origLog);
  console.warn = captureFn(origWarn);
  console.error = captureFn(origErr);

  const mockDb = createPersistentMockSupabaseAdmin({
    workspaces: [
      { id: WS_A, organization_id: ORG_A, owner_id: USER_A, name: 'Workspace A' },
      { id: WS_B, organization_id: ORG_B, owner_id: USER_B, name: 'Workspace B' }
    ],
    clients: [
      { id: CLIENT_A, workspace_id: WS_A, organization_id: ORG_A, name: 'Client A', created_at: '2026-12-01T00:00:00Z' },
      { id: CLIENT_B, workspace_id: WS_B, organization_id: ORG_B, name: 'Client B', created_at: '2026-12-01T00:00:00Z' }
    ]
  });

  const { server, baseUrl } = await startServer();

  try {
    InstagramDiscoveryService.resetGraphDiagnostics();
    InstagramCredentialService.setAdminClientOverrideForTest(mockDb);
    delete process.env.ENCRYPTION_KEY;
    process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY = KEY_V1;
    process.env.INSTAGRAM_ACCESS_TOKEN = EXPIRED_ENV_TOKEN;
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = ACCOUNT_ID_A;

    let envTokenCallsAfterReconnect = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith(baseUrl)) {
        return origFetch(input, init);
      }

      if (url.includes('graph.facebook.com')) {
        if (url.includes(encodeURIComponent(EXPIRED_ENV_TOKEN))) {
          envTokenCallsAfterReconnect++;
          return new Response(
            JSON.stringify({
              error: {
                message: 'Session has expired on Tuesday, 01-Dec-26',
                type: 'OAuthException',
                code: 190,
                error_subcode: 463
              }
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (url.includes(encodeURIComponent(FRESH_USER_A_TOKEN))) {
          if (url.includes('fields=id,username,name,followers_count')) {
            return new Response(
              JSON.stringify({
                id: ACCOUNT_ID_A,
                username: 'agency_a_official',
                name: 'Agency A',
                followers_count: 9200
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
                    id: '111222333',
                    name: 'Agency Page A',
                    instagram_business_account: { id: ACCOUNT_ID_A, username: 'agency_a_official' }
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
                  username: 'prospect_brand',
                  name: 'Prospect Brand',
                  followers_count: 42500
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
        }
      }

      if (url.includes('prospectbrand.example.com')) {
        return new Response(
          '<html><body><a href="https://www.instagram.com/prospect_brand/">Instagram</a></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }

      return origFetch(input, init);
    }) as typeof fetch;

    const tokenUserA = createSignedTestToken({ userId: USER_A, email: 'a@example.com', role: 'owner' });
    const tokenUserB = createSignedTestToken({ userId: USER_B, email: 'b@example.com', role: 'owner' });

    // 1. Simulate persistence failure first: must NEVER claim success or report persistedInDatabase=true
    mockDb.setFailWrites(true);
    const failSaveRes = await origFetch(`${baseUrl}/instagram-graph/reconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUserA}`,
        'x-workspace-id': WS_A,
        'x-client-id': CLIENT_A
      },
      body: JSON.stringify({
        accessToken: FRESH_USER_A_TOKEN,
        testUsername: 'prospect_brand',
        workspaceId: WS_A,
        clientId: CLIENT_A
      })
    });
    assert.equal(failSaveRes.status, 500);
    const failSaveJson: any = await failSaveRes.json();
    assert.equal(failSaveJson.success, false);
    assert.equal(failSaveJson.persistedInDatabase, false);
    assert.equal(mockDb.rows.length, 0);

    // 2. Real save succeeds: encrypts token (AES-256-GCM), writes to Supabase, reads back, decrypts, validates with Meta
    mockDb.setFailWrites(false);
    const saveRes = await origFetch(`${baseUrl}/instagram-graph/reconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUserA}`,
        'x-workspace-id': WS_A,
        'x-client-id': CLIENT_A
      },
      body: JSON.stringify({
        accessToken: FRESH_USER_A_TOKEN,
        testUsername: 'prospect_brand',
        workspaceId: WS_A,
        clientId: CLIENT_A
      })
    });
    assert.equal(saveRes.status, 200);
    const saveJson: any = await saveRes.json();
    assert.equal(saveJson.success, true);
    assert.equal(saveJson.persistedInDatabase, true);
    assert.equal(saveJson.readbackVerified, true);
    assert.equal(saveJson.tokenSource, 'supabase');
    assert.equal(saveJson.connectionStatus, 'Connected');
    assert.equal(saveJson.followerCount, 42500);

    // Verify database stored encrypted ciphertext, never plaintext token
    assert.equal(mockDb.rows.length, 1);
    assert.notEqual(mockDb.rows[0].encrypted_access_token, FRESH_USER_A_TOKEN);
    assert.equal(mockDb.rows[0].encrypted_access_token.includes(FRESH_USER_A_TOKEN), false);
    assert.equal(mockDb.rows[0].instagram_user_id, ACCOUNT_ID_A);
    assert.equal(mockDb.rows[0].connection_status, 'Connected');

    // 3. Simulate serverless cold restart / browser refresh while OLD expired env token stays in process.env
    InstagramDiscoveryService.resetGraphDiagnostics();
    envTokenCallsAfterReconnect = 0;

    // 3a. Diagnostics after cold restart loads Supabase persisted state (Connected, NOT expired env token)
    const diagAfterRefreshRes = await origFetch(
      `${baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_A}&clientId=${CLIENT_A}`,
      {
        headers: {
          Authorization: `Bearer ${tokenUserA}`,
          'x-workspace-id': WS_A,
          'x-client-id': CLIENT_A
        }
      }
    );
    assert.equal(diagAfterRefreshRes.status, 200);
    const diagAfterRefresh: any = await diagAfterRefreshRes.json();
    assert.equal(diagAfterRefresh.connectionStatus, 'Connected');
    assert.equal(diagAfterRefresh.reauthorizationRequired, false);
    assert.equal(diagAfterRefresh.tokenSource, 'supabase');
    assert.equal(diagAfterRefresh.persistedInDatabase, true);
    assert.equal(diagAfterRefresh.accountIdMasked, '1784***7107');

    // 3b. Validate after cold restart uses decrypted Supabase token (never expired env token)
    const valAfterRefreshRes = await origFetch(`${baseUrl}/instagram-graph/validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUserA}`,
        'x-workspace-id': WS_A,
        'x-client-id': CLIENT_A
      },
      body: JSON.stringify({
        testUsername: 'prospect_brand',
        workspaceId: WS_A,
        clientId: CLIENT_A
      })
    });
    assert.equal(valAfterRefreshRes.status, 200);
    const valAfterRefresh: any = await valAfterRefreshRes.json();
    assert.equal(valAfterRefresh.success, true);
    assert.equal(valAfterRefresh.connectionStatus, 'Connected');
    assert.equal(valAfterRefresh.followerCount, 42500);
    assert.equal(valAfterRefresh.tokenSource, 'supabase');
    assert.equal(envTokenCallsAfterReconnect, 0, 'Must NEVER hit expired env token when Supabase token exists');

    // 3c. Discovery endpoint uses decrypted Supabase token after cold restart and returns follower count
    const discoverRes = await origFetch(`${baseUrl}/discover-instagram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUserA}`,
        'x-workspace-id': WS_A,
        'x-client-id': CLIENT_A
      },
      body: JSON.stringify({
        workspaceId: WS_A,
        clientId: CLIENT_A,
        lead: {
          id: 'lead-1',
          fullName: 'Prospect Brand',
          companyName: 'Prospect Brand',
          businessWebsite: 'https://prospectbrand.example.com'
        }
      })
    });
    assert.equal(discoverRes.status, 200);
    const discoverJson: any = await discoverRes.json();
    assert.equal(discoverJson.success, true);
    assert.equal(discoverJson.result.instagramUsername, 'prospect_brand');
    assert.equal(discoverJson.result.instagramFollowers, 42500);
    assert.equal(envTokenCallsAfterReconnect, 0);

    // 4. Tenant isolation: User B cannot access User A's workspace credentials or diagnostics
    const crossTenantDiagRes = await origFetch(
      `${baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_A}&clientId=${CLIENT_A}`,
      {
        headers: {
          Authorization: `Bearer ${tokenUserB}`,
          'x-workspace-id': WS_A,
          'x-client-id': CLIENT_A
        }
      }
    );
    assert.equal(crossTenantDiagRes.status, 403);

    // Unauthenticated call must never access Workspace A's persisted token
    const unauthDiagRes = await origFetch(
      `${baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_A}&clientId=${CLIENT_A}`
    );
    const unauthDiag: any = await unauthDiagRes.json();
    assert.equal(unauthDiag.persistedInDatabase, false);
    assert.notEqual(unauthDiag.tokenSource, 'supabase');

    // 5. Encryption key mismatch across deployments must surface explicit decryption error
    //    and NEVER fall back to expired process.env.INSTAGRAM_ACCESS_TOKEN
    process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY = KEY_V2;
    const keyMismatchDiagRes = await origFetch(
      `${baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_A}&clientId=${CLIENT_A}`,
      {
        headers: {
          Authorization: `Bearer ${tokenUserA}`,
          'x-workspace-id': WS_A,
          'x-client-id': CLIENT_A
        }
      }
    );
    const keyMismatchDiag: any = await keyMismatchDiagRes.json();
    assert.equal(keyMismatchDiag.connectionStatus, 'Error');
    assert.equal(keyMismatchDiag.hasAccessToken, false);
    assert.equal(keyMismatchDiag.tokenSource, 'supabase');
    assert.match(keyMismatchDiag.lastError || '', /decrypt|key/i);

    const keyMismatchValRes = await origFetch(`${baseUrl}/instagram-graph/validate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUserA}`,
        'x-workspace-id': WS_A,
        'x-client-id': CLIENT_A
      },
      body: JSON.stringify({
        testUsername: 'prospect_brand',
        workspaceId: WS_A,
        clientId: CLIENT_A
      })
    });
    assert.equal(keyMismatchValRes.status, 500);
    assert.equal(envTokenCallsAfterReconnect, 0, 'Decryption error must block fallback to expired env token');

    // Also verify discovery during decryption error still extracts website Instagram without falling back to env token
    const discoverDuringKeyErrRes = await origFetch(`${baseUrl}/discover-instagram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUserA}`,
        'x-workspace-id': WS_A,
        'x-client-id': CLIENT_A
      },
      body: JSON.stringify({
        workspaceId: WS_A,
        clientId: CLIENT_A,
        lead: {
          id: 'lead-2',
          fullName: 'Prospect Brand',
          companyName: 'Prospect Brand',
          businessWebsite: 'https://prospectbrand.example.com'
        }
      })
    });
    assert.equal(discoverDuringKeyErrRes.status, 200);
    const discoverDuringKeyErr: any = await discoverDuringKeyErrRes.json();
    assert.equal(discoverDuringKeyErr.result.instagramUsername, 'prospect_brand');
    assert.equal(envTokenCallsAfterReconnect, 0);

    // 6. Verify no secrets or ciphertexts were ever logged to console
    const allLogsJoined = capturedLogs.join('\n');
    assert.equal(allLogsJoined.includes(FRESH_USER_A_TOKEN), false);
    assert.equal(allLogsJoined.includes(EXPIRED_ENV_TOKEN), false);
    assert.equal(allLogsJoined.includes(mockDb.rows[0].encrypted_access_token), false);
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
    console.warn = origWarn;
    console.error = origErr;
    InstagramCredentialService.setAdminClientOverrideForTest(null);
    if (origEnvToken === undefined) delete process.env.INSTAGRAM_ACCESS_TOKEN;
    else process.env.INSTAGRAM_ACCESS_TOKEN = origEnvToken;
    if (origEnvAccountId === undefined) delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    else process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = origEnvAccountId;
    if (origEncKey === undefined) delete process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY;
    else process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY = origEncKey;
    if (origLegacyKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = origLegacyKey;
    InstagramDiscoveryService.resetGraphDiagnostics();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('E2E client isolation, multi-instance readback, revoked/expired non-revival, Meta refresh, and lead save independence', async () => {
  const origFetch = globalThis.fetch;
  const origEnvToken = process.env.INSTAGRAM_ACCESS_TOKEN;
  const origEnvAccountId = process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  const origEncKey = process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY;
  const origLegacyKey = process.env.ENCRYPTION_KEY;
  const origMetaAppId = process.env.META_APP_ID;
  const origMetaAppSecret = process.env.META_APP_SECRET;

  const USER_ID = '550e8400-e29b-41d4-a716-446655440099';
  const WS_ID = getDeterministicWorkspaceId(USER_ID);
  const ORG_ID = getDeterministicOrganizationId(USER_ID);
  const CLIENT_1 = '11111111-1111-4111-8111-111111111111';
  const CLIENT_2 = '22222222-2222-4222-8222-222222222222';
  const ACCOUNT_1 = '17841465081227107';
  const ACCOUNT_2 = '17841465099999999';

  const SHORT_FB_TOKEN = 'EAAG_SHORT_LIVED_TOKEN_CLIENT_1_AAA';
  const LONG_FB_TOKEN = 'EAAG_LONG_LIVED_UPGRADED_CLIENT_1_BBB';
  const REVOKED_FB_TOKEN = 'EAAG_REVOKED_CLIENT_1_CCC';
  const IG_NEAR_EXPIRY_TOKEN = 'IGAA_NEAR_EXPIRY_TOKEN_CLIENT_2_DDD';
  const IG_REFRESHED_TOKEN = 'IGAA_REFRESHED_TOKEN_CLIENT_2_EEE';

  const mockDb = createPersistentMockSupabaseAdmin({
    workspaces: [{ id: WS_ID, organization_id: ORG_ID, owner_id: USER_ID, name: 'Agency WS' }],
    clients: [
      { id: CLIENT_1, workspace_id: WS_ID, organization_id: ORG_ID, name: 'Client One', created_at: '2026-12-01T00:00:00Z' },
      { id: CLIENT_2, workspace_id: WS_ID, organization_id: ORG_ID, name: 'Client Two', created_at: '2026-12-01T00:00:01Z' }
    ]
  });

  // Start two independent Express server instances sharing only the persistent DB
  const instance1 = await startServer();
  const instance2 = await startServer();

  try {
    InstagramDiscoveryService.resetGraphDiagnostics();
    InstagramCredentialService.setAdminClientOverrideForTest(mockDb);
    delete process.env.INSTAGRAM_ACCESS_TOKEN;
    delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    delete process.env.ENCRYPTION_KEY;
    process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
    process.env.META_APP_ID = 'meta-app-id-test';
    process.env.META_APP_SECRET = 'meta-app-secret-test';

    let revokedTokenCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith(instance1.baseUrl) || url.startsWith(instance2.baseUrl)) {
        return origFetch(input, init);
      }

      // Meta token exchange endpoint (fb_exchange_token)
      if (url.includes('graph.facebook.com') && url.includes('grant_type=fb_exchange_token')) {
        return new Response(
          JSON.stringify({ access_token: LONG_FB_TOKEN, token_type: 'bearer', expires_in: 5184000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      // Meta Instagram Login refresh endpoint (ig_refresh_token)
      if (url.includes('graph.instagram.com/refresh_access_token') && url.includes(encodeURIComponent(IG_NEAR_EXPIRY_TOKEN))) {
        return new Response(
          JSON.stringify({ access_token: IG_REFRESHED_TOKEN, token_type: 'bearer', expires_in: 5184000 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('graph.facebook.com')) {
        if (url.includes(encodeURIComponent(REVOKED_FB_TOKEN))) {
          revokedTokenCalls++;
          return new Response(
            JSON.stringify({
              error: {
                message: 'Error validating access token: The user has not authorized application.',
                type: 'OAuthException',
                code: 190,
                error_subcode: 458
              }
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          );
        }

        const isShort = url.includes(encodeURIComponent(SHORT_FB_TOKEN));
        const isLong = url.includes(encodeURIComponent(LONG_FB_TOKEN));
        if (isShort || isLong) {
          if (url.includes('fields=id,username,name,followers_count')) {
            return new Response(
              JSON.stringify({ id: ACCOUNT_1, username: 'client_one_ig', name: 'Client One', followers_count: 3400 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.includes('/me/permissions')) {
            return new Response(
              JSON.stringify({ data: [{ permission: 'instagram_basic', status: 'granted' }, { permission: 'pages_show_list', status: 'granted' }, { permission: 'pages_read_engagement', status: 'granted' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.includes('/me/accounts')) {
            return new Response(
              JSON.stringify({ data: [{ id: '999', name: 'Page One', instagram_business_account: { id: ACCOUNT_1, username: 'client_one_ig' } }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.includes('business_discovery.username(')) {
            return new Response(
              JSON.stringify({ business_discovery: { username: 'instagram', name: 'Instagram', followers_count: 680000000 } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
        }
      }

      if (url.includes('graph.instagram.com') && (url.includes(encodeURIComponent(IG_NEAR_EXPIRY_TOKEN)) || url.includes(encodeURIComponent(IG_REFRESHED_TOKEN)))) {
        return new Response(
          JSON.stringify({ id: ACCOUNT_2, user_id: ACCOUNT_2, username: 'client_two_ig', name: 'Client Two', followers_count: 1850 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('fallbackbrand.example.com')) {
        return new Response(
          '<html><body><a href="https://www.instagram.com/fallback_brand_ig/">Instagram</a><a href="mailto:hello@fallbackbrand.example.com">Email</a></body></html>',
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }

      return origFetch(input, init);
    }) as typeof fetch;

    const ownerToken = createSignedTestToken({ userId: USER_ID, email: 'agency@example.com', role: 'owner' });

    // 1. Missing/placeholder encryption key must fail explicitly without persisting
    process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY = 'your-32-character-encryption-key-here';
    const placeholderKeyRes = await origFetch(`${instance1.baseUrl}/instagram-graph/reconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'x-workspace-id': WS_ID,
        'x-client-id': CLIENT_1
      },
      body: JSON.stringify({ accessToken: SHORT_FB_TOKEN, igBusinessAccountId: ACCOUNT_1, workspaceId: WS_ID, clientId: CLIENT_1 })
    });
    assert.equal(placeholderKeyRes.status, 500);
    const placeholderKeyJson: any = await placeholderKeyRes.json();
    assert.equal(placeholderKeyJson.success, false);
    assert.equal(placeholderKeyJson.persistedInDatabase, false);

    // Restore valid key and verify Facebook Login exchange upgrades short -> long-lived token and persists tokenExpiresAt
    process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
    const reconnectClient1 = await origFetch(`${instance1.baseUrl}/instagram-graph/reconnect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'x-workspace-id': WS_ID,
        'x-client-id': CLIENT_1
      },
      body: JSON.stringify({ accessToken: SHORT_FB_TOKEN, igBusinessAccountId: ACCOUNT_1, testUsername: 'instagram', workspaceId: WS_ID, clientId: CLIENT_1 })
    });
    assert.equal(reconnectClient1.status, 200);
    const rc1Json: any = await reconnectClient1.json();
    assert.equal(rc1Json.success, true);
    assert.equal(rc1Json.persistedInDatabase, true);
    assert.equal(rc1Json.readbackVerified, true);
    assert.ok(rc1Json.tokenExpiresAt, 'tokenExpiresAt should be populated from fb_exchange_token');

    // 2. Multi-instance check: server instance 2 reads encrypted credentials persisted by instance 1
    const diagFromInstance2 = await origFetch(
      `${instance2.baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_ID}&clientId=${CLIENT_1}`,
      { headers: { Authorization: `Bearer ${ownerToken}`, 'x-workspace-id': WS_ID, 'x-client-id': CLIENT_1 } }
    );
    assert.equal(diagFromInstance2.status, 200);
    const diag2Json: any = await diagFromInstance2.json();
    assert.equal(diag2Json.connectionStatus, 'Connected');
    assert.equal(diag2Json.persistedInDatabase, true);
    assert.equal(diag2Json.tokenSource, 'supabase');
    assert.ok(diag2Json.tokenExpiresAt);

    // 3. Strict per-client isolation inside the SAME workspace: CLIENT_2 must NOT inherit CLIENT_1's token
    const client2UnconfiguredDiag = await origFetch(
      `${instance2.baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_ID}&clientId=${CLIENT_2}`,
      { headers: { Authorization: `Bearer ${ownerToken}`, 'x-workspace-id': WS_ID, 'x-client-id': CLIENT_2 } }
    );
    assert.equal(client2UnconfiguredDiag.status, 200);
    const c2DiagJson: any = await client2UnconfiguredDiag.json();
    assert.equal(c2DiagJson.persistedInDatabase, false);
    assert.equal(c2DiagJson.connectionStatus, 'Not Configured');
    assert.equal(c2DiagJson.tokenSource, 'none');

    // 4. Instagram Login (graph.instagram.com) near-expiry auto-refresh updates ciphertext & tokenExpiresAt in DB
    const twoDaysAhead = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    await InstagramCredentialService.saveAndVerifyInstagramToken({
      accessToken: IG_NEAR_EXPIRY_TOKEN,
      igBusinessAccountId: ACCOUNT_2,
      igUsername: 'client_two_ig',
      connectionStatus: 'Connected',
      workspaceId: WS_ID,
      clientId: CLIENT_2,
      tokenExpiresAt: twoDaysAhead
    });
    const oldCiphertextC2 = mockDb.rows.find((r) => r.client_id === CLIENT_2)!.encrypted_access_token;

    const refreshedDiagRes = await origFetch(
      `${instance2.baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_ID}&clientId=${CLIENT_2}`,
      { headers: { Authorization: `Bearer ${ownerToken}`, 'x-workspace-id': WS_ID, 'x-client-id': CLIENT_2 } }
    );
    const refreshedDiagJson: any = await refreshedDiagRes.json();
    assert.equal(refreshedDiagJson.connectionStatus, 'Connected');
    const updatedRowC2 = mockDb.rows.find((r) => r.client_id === CLIENT_2)!;
    assert.notEqual(updatedRowC2.encrypted_access_token, oldCiphertextC2);
    const resolvedC2 = await InstagramCredentialService.resolvePersistedInstagramCredential({
      workspaceId: WS_ID,
      clientId: CLIENT_2
    });
    assert.equal(resolvedC2.accessToken, IG_REFRESHED_TOKEN);

    // 5. Revoked token (190/458) persists REAUTHORIZATION_REQUIRED / DB='Revoked' and never revives
    await InstagramCredentialService.saveAndVerifyInstagramToken({
      accessToken: REVOKED_FB_TOKEN,
      igBusinessAccountId: ACCOUNT_1,
      igUsername: 'client_one_ig',
      connectionStatus: 'Connected',
      workspaceId: WS_ID,
      clientId: CLIENT_1
    });

    const validateRevoked = await origFetch(`${instance1.baseUrl}/instagram-graph/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}`, 'x-workspace-id': WS_ID, 'x-client-id': CLIENT_1 },
      body: JSON.stringify({ testUsername: 'instagram', workspaceId: WS_ID, clientId: CLIENT_1 })
    });
    const revokedValJson: any = await validateRevoked.json();
    assert.equal(revokedValJson.connectionStatus, 'REAUTHORIZATION_REQUIRED');
    assert.equal(revokedValJson.tokenRevoked, true);
    assert.equal(mockDb.rows.find((r) => r.client_id === CLIENT_1)!.connection_status, 'Revoked');

    const diagRevokedAfterRefresh = await origFetch(
      `${instance2.baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_ID}&clientId=${CLIENT_1}`,
      { headers: { Authorization: `Bearer ${ownerToken}`, 'x-workspace-id': WS_ID, 'x-client-id': CLIENT_1 } }
    );
    const revokedDiagJson: any = await diagRevokedAfterRefresh.json();
    assert.equal(revokedDiagJson.connectionStatus, 'REAUTHORIZATION_REQUIRED');
    assert.equal(revokedDiagJson.tokenRevoked, true);
    assert.equal(revokedDiagJson.accountIdMasked, '1784***7107');

    // 6. Expired timestamp token_expires_at <= now is flagged REAUTHORIZATION_REQUIRED before calling Meta
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    await InstagramCredentialService.saveAndVerifyInstagramToken({
      accessToken: REVOKED_FB_TOKEN,
      igBusinessAccountId: ACCOUNT_1,
      igUsername: 'client_one_ig',
      connectionStatus: 'Connected',
      workspaceId: WS_ID,
      clientId: CLIENT_1,
      tokenExpiresAt: pastIso
    });
    revokedTokenCalls = 0;
    const expiredTsDiag = await origFetch(
      `${instance1.baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_ID}&clientId=${CLIENT_1}`,
      { headers: { Authorization: `Bearer ${ownerToken}`, 'x-workspace-id': WS_ID, 'x-client-id': CLIENT_1 } }
    );
    const expiredTsJson: any = await expiredTsDiag.json();
    assert.equal(expiredTsJson.connectionStatus, 'REAUTHORIZATION_REQUIRED');
    assert.equal(revokedTokenCalls, 0);

    // 7. While Instagram auth is REAUTHORIZATION_REQUIRED, website discovery & saving discovered leads still succeed
    const discoverRes = await origFetch(`${instance1.baseUrl}/discover-instagram`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'x-workspace-id': WS_ID,
        'x-client-id': CLIENT_1
      },
      body: JSON.stringify({
        workspaceId: WS_ID,
        clientId: CLIENT_1,
        lead: {
          id: 'lead-fallback-1',
          fullName: 'Fallback Brand Studio',
          companyName: 'Fallback Brand Studio',
          businessWebsite: 'https://fallbackbrand.example.com'
        }
      })
    });
    assert.equal(discoverRes.status, 200);
    const discoverJson: any = await discoverRes.json();
    assert.equal(discoverJson.success, true);
    assert.equal(discoverJson.result.instagramUsername, 'fallback_brand_ig');
    assert.equal(revokedTokenCalls, 0, 'Expired/Revoked persisted token must not repeatedly call Meta during discovery');

    const saveLeadsRes = await origFetch(`${instance1.baseUrl}/workspaces/${WS_ID}/leads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
        'x-workspace-id': WS_ID,
        'x-client-id': CLIENT_1
      },
      body: JSON.stringify({
        clientId: CLIENT_1,
        strictQualification: true,
        leads: [
          {
            fullName: 'Fallback Brand Studio',
            companyName: 'Fallback Brand Studio',
            currentJobTitle: 'Founder',
            location: 'Austin, USA',
            profileUrl: 'https://fallbackbrand.example.com',
            businessWebsite: 'https://fallbackbrand.example.com',
            businessEmail: 'hello@fallbackbrand.example.com',
            businessPhone: '+1-512-555-0199',
            instagramUsername: discoverJson.result.instagramUsername,
            instagramProfileUrl: discoverJson.result.instagramProfileUrl,
            source: 'SalesPilot Maps API',
            leadType: 'business'
          }
        ]
      })
    });
    assert.equal(saveLeadsRes.status, 200);
    const saveLeadsJson: any = await saveLeadsRes.json();
    assert.equal(saveLeadsJson.success, true);
    assert.equal(saveLeadsJson.savedCount, 1);

    // 8. Tampered ciphertext / authTag in DB surfaces explicit decryption error cleanly
    const row1 = mockDb.rows.find((r) => r.client_id === CLIENT_1)!;
    row1.encrypted_access_token = `${row1.encrypted_access_token.slice(0, 25)}${'0'.repeat(32)}${row1.encrypted_access_token.slice(57)}`;
    const tamperedDiagRes = await origFetch(
      `${instance2.baseUrl}/instagram-graph/diagnostics?workspaceId=${WS_ID}&clientId=${CLIENT_1}`,
      { headers: { Authorization: `Bearer ${ownerToken}`, 'x-workspace-id': WS_ID, 'x-client-id': CLIENT_1 } }
    );
    const tamperedDiagJson: any = await tamperedDiagRes.json();
    assert.equal(tamperedDiagJson.connectionStatus, 'Error');
    assert.equal(tamperedDiagJson.hasAccessToken, false);
    assert.match(tamperedDiagJson.lastError || '', /decrypt/i);
  } finally {
    globalThis.fetch = origFetch;
    InstagramCredentialService.setAdminClientOverrideForTest(null);
    if (origEnvToken === undefined) delete process.env.INSTAGRAM_ACCESS_TOKEN;
    else process.env.INSTAGRAM_ACCESS_TOKEN = origEnvToken;
    if (origEnvAccountId === undefined) delete process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    else process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = origEnvAccountId;
    if (origEncKey === undefined) delete process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY;
    else process.env.INSTAGRAM_TOKEN_ENCRYPTION_KEY = origEncKey;
    if (origLegacyKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = origLegacyKey;
    if (origMetaAppId === undefined) delete process.env.META_APP_ID;
    else process.env.META_APP_ID = origMetaAppId;
    if (origMetaAppSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = origMetaAppSecret;
    InstagramDiscoveryService.resetGraphDiagnostics();
    await new Promise<void>((resolve) => instance1.server.close(() => resolve()));
    await new Promise<void>((resolve) => instance2.server.close(() => resolve()));
  }
});

