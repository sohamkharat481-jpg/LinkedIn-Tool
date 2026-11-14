import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { apiRouter } from '../src/server/apiHandler';
import { buildEnrichmentUpdatePayload, extractBearerToken } from '../src/server/dataRoutes';
import { getSupabaseClientForRequest } from '../src/services/supabase';
import {
  createSignedTestToken,
  registerWorkspaceAuthorization,
  clearWorkspaceAuthorizations
} from '../src/server/serverAuthService';
import { SupabaseDataService } from '../src/services/supabaseDataService';
import { dbService } from '../src/services/storage';
import { setAuthTokenForTesting } from '../src/services/auth';

let server: http.Server;
let baseUrl: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const address = server.address() as any;
      baseUrl = `http://127.0.0.1:${address.port}`;
      process.env.VITE_API_BASE_URL = baseUrl;
      resolve();
    });
  });
});

beforeEach(() => {
  dbService.clearAllData();
});

after(() => {
  if (server) server.close();
  delete process.env.VITE_API_BASE_URL;
  clearWorkspaceAuthorizations();
  setAuthTokenForTesting(null);
});

test('1. buildEnrichmentUpdatePayload maps all enrichment fields to exact snake_case columns and preserves existing verified DB values', () => {
  const existingDbRow = {
    id: 'lead-1',
    business_email: 'verified@company.com',
    business_phone: '+1-555-0100',
    business_website: 'https://company.com',
    instagram_username: 'company_official',
    instagram_profile_url: 'https://www.instagram.com/company_official/',
    instagram_verification_status: 'Source Confirmed',
    contact_person: 'Jane Doe',
    contact_page_url: 'https://company.com/contact',
    business_address: '100 Market St, San Francisco, CA',
    enrichment_source: 'Official Website Crawler',
    enriched_at: '2026-11-10T10:00:00.000Z'
  };

  // Scenario A: Full fresh enrichment mapping
  const freshPayload = buildEnrichmentUpdatePayload(
    {
      discoveredEmail: 'hello@bain.com',
      discoveredPhone: '+1 617-572-2000',
      businessWebsite: 'https://www.bain.com',
      instagramUsername: '@bainandcompany',
      instagramVerificationStatus: 'Source Confirmed',
      instagramSourceStatus: 'Source Confirmed',
      instagramPlatformStatus: 'Unverified (Login Wall / SPA)',
      contactPerson: 'Manny Maceda',
      contactPageUrl: 'https://www.bain.com/about/offices/',
      discoveredAddress: '131 Dartmouth St, Boston, MA',
      discoveredCity: 'Boston',
      discoveredCountry: 'United States',
      enrichmentSource: 'Official Website Crawler',
      enrichedAt: '2026-11-13T12:00:00.000Z',
      otherSocialUrls: ['https://twitter.com/bainandcompany']
    },
    true
  );

  assert.equal(freshPayload.business_email, 'hello@bain.com');
  assert.equal(freshPayload.business_phone, '+1 617-572-2000');
  assert.equal(freshPayload.business_website, 'https://www.bain.com');
  assert.equal(freshPayload.instagram_username, 'bainandcompany');
  assert.equal(freshPayload.instagram_profile_url, 'https://www.instagram.com/bainandcompany/');
  assert.equal(freshPayload.contact_person, 'Manny Maceda');
  assert.equal(freshPayload.contact_page_url, 'https://www.bain.com/about/offices/');
  assert.equal(freshPayload.business_address, '131 Dartmouth St, Boston, MA');
  assert.equal(freshPayload.enrichment_source, 'Official Website Crawler');
  assert.equal(freshPayload.enriched_at, '2026-11-13T12:00:00.000Z');
  assert.equal(freshPayload.contact_verification_status, 'Available');

  // Scenario B: Lookup Failed / empty result NEVER overwrites previously persisted DB values
  const preservedPayload = buildEnrichmentUpdatePayload(
    {
      instagramUsername: undefined,
      instagramProfileUrl: undefined,
      instagramVerificationStatus: 'Lookup Failed',
      discoveredEmail: '',
      discoveredPhone: '',
      contactPerson: ''
    },
    true,
    existingDbRow
  );

  assert.equal(preservedPayload.business_email, 'verified@company.com');
  assert.equal(preservedPayload.business_phone, '+1-555-0100');
  assert.equal(preservedPayload.business_website, 'https://company.com');
  assert.equal(preservedPayload.instagram_username, 'company_official');
  assert.equal(preservedPayload.instagram_profile_url, 'https://www.instagram.com/company_official/');
  assert.equal(preservedPayload.contact_person, 'Jane Doe');
  assert.equal(preservedPayload.contact_page_url, 'https://company.com/contact');
  assert.equal(preservedPayload.business_address, '100 Market St, San Francisco, CA');
  assert.equal(preservedPayload.enriched_at, '2026-11-10T10:00:00.000Z');
});

test('2. extractBearerToken and getSupabaseClientForRequest attach caller JWT instead of anonymous anonKey when service role key is absent', () => {
  const token = extractBearerToken({
    headers: { Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.sig12345678901234567890' }
  } as any);
  assert.ok(token?.startsWith('eyJ'));

  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevSrv = process.env.SUPABASE_SERVICE_ROLE_KEY;

  try {
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anonkeypayloadforunitest123456.anonsig';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    const userJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLXV1aWQtMSIsInJvbGUiOiJhdXRoZW50aWNhdGVkIn0.usersignature';
    const client = getSupabaseClientForRequest(userJwt) as any;
    assert.ok(client, 'Client should be created');
    const authHeader = client.headers?.Authorization || client.rest?.headers?.Authorization;
    assert.equal(authHeader, `Bearer ${userJwt}`, 'Caller Supabase JWT must be forwarded on PostgREST client');
  } finally {
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    else delete process.env.SUPABASE_URL;
    if (prevAnon !== undefined) process.env.SUPABASE_ANON_KEY = prevAnon;
    else delete process.env.SUPABASE_ANON_KEY;
    if (prevSrv !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSrv;
  }
});

test('3. End-to-end single-lead enrichment -> PATCH persistence -> DB read-back verification', async () => {
  const userId = 'user-enrich-e2e';
  const wsId = 'ws-enrich-e2e';
  registerWorkspaceAuthorization(userId, wsId);

  const token = createSignedTestToken({ userId, email: 'enrich@example.com' });
  setAuthTokenForTesting(token);

  const client = await SupabaseDataService.createClient(wsId, 'B2B Client', 'Consulting', 'Test');
  const seedLead = {
    id: 'lead-bain-001',
    organizationId: 'org-1',
    workspaceId: wsId,
    clientId: client.id,
    fullName: 'Bain & Company',
    headline: 'Global management consultancy',
    currentJobTitle: 'Management Consulting',
    companyName: 'Bain & Company',
    location: 'Boston, United States',
    profileUrl: 'http://www.wikidata.org/entity/Q788031',
    connectionsOrFollowers: 'N/A',
    lastActivityDate: 'N/A',
    dateAdded: new Date().toISOString(),
    status: 'Not Contacted' as const,
    notes: '',
    source: 'Wikidata'
  };

  await SupabaseDataService.saveLeadsForClient(wsId, client.id, [seedLead]);

  const enrichmentPayload = {
    businessEmail: 'info@bain.com',
    businessPhone: '+1 617-572-2000',
    businessWebsite: 'https://www.bain.com/',
    instagramUsername: 'bainandcompany',
    instagramProfileUrl: 'https://www.instagram.com/bainandcompany/',
    instagramVerificationStatus: 'Source Confirmed' as const,
    instagramSourceStatus: 'Source Confirmed' as const,
    instagramPlatformStatus: 'Unverified (Login Wall / SPA)' as const,
    contactPerson: 'Christophe De Vusser',
    contactPageUrl: 'https://www.bain.com/about/offices/',
    businessAddress: '131 Dartmouth St, Boston, MA',
    enrichmentSource: 'Official Website Crawler',
    enrichedAt: '2026-11-13T12:00:00.000Z'
  };

  const persisted = await SupabaseDataService.updateLeadEnrichment(wsId, seedLead.id, enrichmentPayload);
  assert.ok(persisted, 'Expected updated lead from PATCH response');
  assert.equal(persisted?.businessEmail, 'info@bain.com');

  const readBackLeads = await SupabaseDataService.getAllLeads(wsId, client.id);
  assert.equal(readBackLeads.length, 1);
  assert.equal(readBackLeads[0].businessEmail, 'info@bain.com');
  assert.equal(readBackLeads[0].businessPhone, '+1 617-572-2000');
  assert.equal(readBackLeads[0].businessWebsite, 'https://www.bain.com/');
  assert.equal(readBackLeads[0].instagramUsername, 'bainandcompany');
  assert.equal(readBackLeads[0].contactPerson, 'Christophe De Vusser');
  assert.equal(readBackLeads[0].contactPageUrl, 'https://www.bain.com/about/offices/');
  assert.equal(readBackLeads[0].businessAddress, '131 Dartmouth St, Boston, MA');
  assert.equal(readBackLeads[0].enrichmentSource, 'Official Website Crawler');
  assert.equal(readBackLeads[0].enrichedAt, '2026-11-13T12:00:00.000Z');
});

test('4. Batch enrichment endpoint (/workspaces/:wsId/leads/enrich) enriches & persists lead without fabricating missing data', async () => {
  const userId = 'user-batch-enrich';
  const wsId = 'ws-batch-enrich';
  registerWorkspaceAuthorization(userId, wsId);

  const token = createSignedTestToken({ userId, email: 'batch@example.com' });
  setAuthTokenForTesting(token);

  const client = await SupabaseDataService.createClient(wsId, 'Batch Client', 'Nonprofit', 'Test');
  const seedLead = {
    id: 'lead-wikimedia-001',
    organizationId: 'org-1',
    workspaceId: wsId,
    clientId: client.id,
    fullName: 'Wikimedia Foundation',
    headline: 'Nonprofit charitable organization hosting Wikipedia',
    currentJobTitle: 'Nonprofit Organization',
    companyName: 'Wikimedia Foundation',
    location: 'San Francisco, United States',
    profileUrl: 'http://www.wikidata.org/entity/Q180',
    businessWebsite: 'https://wikimediafoundation.org/',
    connectionsOrFollowers: 'N/A',
    lastActivityDate: 'N/A',
    dateAdded: new Date().toISOString(),
    status: 'Not Contacted' as const,
    notes: '',
    source: 'Wikidata'
  };

  await SupabaseDataService.saveLeadsForClient(wsId, client.id, [seedLead]);

  const enrichRes = await SupabaseDataService.enrichWorkspaceLeads(wsId, [seedLead.id]);
  assert.equal(enrichRes.processed, 1);
  assert.equal(enrichRes.updatedCount, 1);
  assert.equal(enrichRes.failures.length, 0);

  const persisted = await SupabaseDataService.getAllLeads(wsId, client.id);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].businessWebsite, 'https://wikimediafoundation.org/');
  assert.ok(persisted[0].enrichedAt, 'enrichedAt must be persisted after batch enrichment');
});

test('5. persistEnrichmentPatchToDb fails loudly (never returns ok:true) when Supabase RLS returns 0 rows, and confirms read-back when updated', async () => {
  const { persistEnrichmentPatchToDb } = await import('../src/server/dataRoutes');

  // Mock Supabase client simulating RLS hiding the row (SELECT returns null)
  const rlsBlockedSelectClient: any = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null })
          })
        })
      })
    })
  };
  const blockedRes = await persistEnrichmentPatchToDb(rlsBlockedSelectClient, 'ws-1', 'lead-1', {
    businessEmail: 'a@b.com'
  });
  assert.equal(blockedRes.ok, false);
  if (!blockedRes.ok) {
    assert.equal(blockedRes.status, 404);
    assert.match(blockedRes.error, /RLS|not found/i);
  }

  // Mock Supabase client simulating UPDATE matching 0 rows (WITH CHECK / UPDATE RLS policy denial)
  const rlsBlockedUpdateClient: any = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { id: 'lead-1', workspace_id: 'ws-1' }, error: null })
          })
        })
      }),
      update: () => ({
        eq: () => ({
          eq: () => ({
            select: () => ({
              maybeSingle: async () => ({ data: null, error: null })
            })
          })
        })
      })
    })
  };
  const blockedUpdRes = await persistEnrichmentPatchToDb(rlsBlockedUpdateClient, 'ws-1', 'lead-1', {
    businessEmail: 'a@b.com'
  });
  assert.equal(blockedUpdRes.ok, false);
  if (!blockedUpdRes.ok) {
    assert.equal(blockedUpdRes.status, 403);
    assert.match(blockedUpdRes.error, /0 rows/i);
  }

  // Mock Supabase client simulating successful UPDATE + read-back row
  let capturedUpdate: any = null;
  const workingClient: any = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: 'lead-1', workspace_id: 'ws-1', full_name: 'Acme Corp' },
              error: null
            })
          })
        })
      }),
      update: (payload: any) => {
        capturedUpdate = payload;
        return {
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({
                  data: { id: 'lead-1', workspace_id: 'ws-1', full_name: 'Acme Corp', ...payload },
                  error: null
                })
              })
            })
          })
        };
      }
    })
  };
  const okRes = await persistEnrichmentPatchToDb(workingClient, 'ws-1', 'lead-1', {
    businessEmail: 'team@acme.com',
    instagramUsername: 'acme_hq'
  });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(capturedUpdate.business_email, 'team@acme.com');
    assert.equal(capturedUpdate.instagram_username, 'acme_hq');
    assert.equal(okRes.row.business_email, 'team@acme.com');
    assert.equal(okRes.row.instagram_username, 'acme_hq');
  }
});


