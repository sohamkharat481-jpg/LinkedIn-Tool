import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import http from 'node:http';
import express from 'express';
import { apiRouter } from '../src/server/apiHandler';
import {
  clearWorkspaceAuthorizations,
  createSignedTestToken,
  registerWorkspaceAuthorization
} from '../src/server/serverAuthService';
import { saveQualifiedLeads } from '../src/server/leadPersistenceService';
import { dbService } from '../src/services/storage';
import { filterEligibleLeadsForExport } from '../src/services/sheetsExportFilter';
import { LeadRecord } from '../src/types';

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
      resolve();
    });
  });
});

beforeEach(() => {
  dbService.clearAllData();
});

after(() => {
  if (server) server.close();
  clearWorkspaceAuthorizations();
});

function buildQualifiedLead(overrides: Record<string, any> = {}) {
  const suffix = Math.random().toString(36).slice(2, 7);
  return {
    fullName: `Clinic ${suffix}`,
    companyName: `Clinic ${suffix}`,
    currentJobTitle: 'Clinical Nutritionist',
    headline: 'Licensed Dietetics & Wellness Clinic',
    location: 'Mumbai, India',
    profileUrl: `https://maps.google.com/?cid=${suffix}`,
    source: 'SalesPilot Maps API',
    leadType: 'business',
    businessEmail: `care@${suffix}.in`,
    businessPhone: '+91 98200 12345',
    businessWebsite: `https://${suffix}.in`,
    businessCity: 'Mumbai',
    businessCountry: 'India',
    instagramUsername: `clinic_${suffix}`,
    instagramProfileUrl: `https://www.instagram.com/clinic_${suffix}/`,
    instagramProfileStatus: 'PROFILE_FOUND',
    instagramFollowerStatus: 'RETRIEVED',
    instagramFollowers: 1200,
    instagramFollowersSource: 'Instagram Graph API (business_discovery)',
    instagramFollowersRetrievedAt: new Date().toISOString(),
    ...overrides
  };
}

/**
 * Lightweight mock Supabase client supporting table queries, upsert, column-mismatch errors,
 * RLS policy denials, client_leads junction writes, and SELECT readback verification.
 */
function createMockSupabaseDbClient(options: {
  clients?: Array<{ id: string; workspace_id: string }>;
  missingColumns?: string[];
  missingClientLeadsColumns?: string[];
  denyLeadsRlsForNames?: string[];
  denyAllLeadsRls?: boolean;
  denyClientLeadsRls?: boolean;
} = {}) {
  const store = {
    clients: new Map<string, any>((options.clients || []).map((c) => [c.id, { ...c }])),
    leads: new Map<string, any>(),
    client_leads: new Map<string, any>()
  };
  const missingCols = new Set(options.missingColumns || []);
  const missingClCols = new Set(options.missingClientLeadsColumns || ['organization_id']);
  const denyNames = new Set((options.denyLeadsRlsForNames || []).map((n) => n.toLowerCase()));
  const capturedUpserts: any[] = [];
  const capturedClientLeadUpserts: any[] = [];

  const from = (table: string) => {
    const filters: Array<(row: any) => boolean> = [];
    let pendingAction: 'select' | 'upsert' = 'select';
    let upsertRows: any[] = [];
    let singleMode: 'maybeSingle' | 'single' | null = null;

    const execute = async (): Promise<{ data: any; error: any }> => {
      if (pendingAction === 'upsert') {
        if (table === 'leads') {
          if (options.denyAllLeadsRls) {
            return { data: null, error: { message: 'new row violates row-level security policy for table "leads"' } };
          }
          for (const row of upsertRows) {
            for (const col of Object.keys(row)) {
              if (missingCols.has(col)) {
                return {
                  data: null,
                  error: { message: `Could not find the '${col}' column of 'leads' in the schema cache` }
                };
              }
            }
            const name = String(row.company_name || row.full_name || '').toLowerCase();
            if (denyNames.has(name)) {
              return { data: null, error: { message: `RLS policy denied insert for ${row.full_name}` } };
            }
          }
          const written: any[] = [];
          for (const row of upsertRows) {
            capturedUpserts.push({ ...row });
            const existing = Array.from(store.leads.values()).find(
              (r) => r.workspace_id === row.workspace_id && r.profile_url === row.profile_url
            );
            const id = existing?.id || row.id;
            const saved = { ...existing, ...row, id };
            store.leads.set(id, saved);
            written.push(saved);
          }
          return { data: written, error: null };
        }

        if (table === 'client_leads') {
          if (options.denyClientLeadsRls) {
            return { data: null, error: { message: 'new row violates row-level security policy for table "client_leads"' } };
          }
          for (const row of upsertRows) {
            for (const col of Object.keys(row)) {
              if (missingClCols.has(col)) {
                return {
                  data: null,
                  error: { message: `Could not find the '${col}' column of 'client_leads' in the schema cache` }
                };
              }
            }
          }
          const written: any[] = [];
          for (const row of upsertRows) {
            capturedClientLeadUpserts.push({ ...row });
            const key = `${row.client_id}::${row.lead_id}`;
            const saved = { ...store.client_leads.get(key), ...row };
            store.client_leads.set(key, saved);
            written.push(saved);
          }
          return { data: written, error: null };
        }
      }

      const sourceRows =
        table === 'clients'
          ? Array.from(store.clients.values())
          : table === 'leads'
          ? Array.from(store.leads.values())
          : Array.from(store.client_leads.values());

      const matched = sourceRows.filter((row) => filters.every((fn) => fn(row)));
      if (singleMode === 'maybeSingle') {
        return { data: matched[0] || null, error: null };
      }
      if (singleMode === 'single') {
        return matched[0]
          ? { data: matched[0], error: null }
          : { data: null, error: { message: 'Row not found' } };
      }
      return { data: matched, error: null };
    };

    const builder: any = {
      select: () => builder,
      upsert: (payload: any) => {
        pendingAction = 'upsert';
        upsertRows = Array.isArray(payload) ? payload : [payload];
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((row) => row?.[col] === val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        const set = new Set(vals);
        filters.push((row) => set.has(row?.[col]));
        return builder;
      },
      maybeSingle: () => {
        singleMode = 'maybeSingle';
        return execute();
      },
      single: () => {
        singleMode = 'single';
        return execute();
      },
      then: (resolve: any, reject: any) => execute().then(resolve, reject)
    };
    return builder;
  };

  return {
    client: { from } as any,
    store,
    capturedUpserts,
    capturedClientLeadUpserts
  };
}

test('1. Valid qualified lead saved and retrieved from CRM database with readback verification', async () => {
  const wsId = '11111111-1111-4111-8111-111111111111';
  const clientId = '22222222-2222-4222-8222-222222222222';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const lead = buildQualifiedLead({
    companyName: 'Arogya Nutri Clinic',
    fullName: 'Arogya Nutri Clinic',
    instagramFollowers: 1450
  });

  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.success, true);
  assert.equal(res.persistenceStatus, 'confirmed');
  assert.equal(res.savedCount, 1);
  assert.equal(res.dbInsertFailures, 0);
  assert.equal(res.leads.length, 1);
  assert.equal(res.leads[0].instagramFollowers, 1450);
  assert.equal(mockDb.store.leads.size, 1);
  assert.equal(mockDb.store.client_leads.size, 1);
  assert.equal(mockDb.capturedUpserts[0].instagram_followers, 1450);
});

test('2. Missing email rejected before DB insert', async () => {
  const wsId = '11111111-1111-4111-8111-111111111112';
  const clientId = '22222222-2222-4222-8222-222222222223';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const lead = buildQualifiedLead({ businessEmail: undefined });
  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.savedCount, 0);
  assert.equal(res.unqualifiedRejected, 1);
  assert.equal(res.rejectedDetails[0].reason, 'missingEmail');
  assert.equal(mockDb.store.leads.size, 0);
});

test('3. Missing phone rejected before DB insert', async () => {
  const wsId = '11111111-1111-4111-8111-111111111113';
  const clientId = '22222222-2222-4222-8222-222222222224';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const lead = buildQualifiedLead({ businessPhone: '' });
  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.savedCount, 0);
  assert.equal(res.unqualifiedRejected, 1);
  assert.equal(res.rejectedDetails[0].reason, 'missingPhone');
  assert.equal(mockDb.store.leads.size, 0);
});

test('4. Missing website rejected before DB insert', async () => {
  const wsId = '11111111-1111-4111-8111-111111111114';
  const clientId = '22222222-2222-4222-8222-222222222225';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const lead = buildQualifiedLead({ businessWebsite: undefined });
  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.savedCount, 0);
  assert.equal(res.unqualifiedRejected, 1);
  assert.equal(res.rejectedDetails[0].reason, 'missingWebsite');
  assert.equal(mockDb.store.leads.size, 0);
});

test('5. Below-min Instagram follower count rejected before DB insert', async () => {
  const wsId = '11111111-1111-4111-8111-111111111115';
  const clientId = '22222222-2222-4222-8222-222222222226';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const lead = buildQualifiedLead({ instagramFollowers: 499 });
  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    dbClient: mockDb.client
  });

  assert.equal(res.savedCount, 0);
  assert.equal(res.unqualifiedRejected, 1);
  assert.equal(res.rejectedDetails[0].reason, 'instagramFollowersBelowMin');
  assert.equal(mockDb.store.leads.size, 0);
});

test('6. Above-max Instagram follower count rejected before DB insert', async () => {
  const wsId = '11111111-1111-4111-8111-111111111116';
  const clientId = '22222222-2222-4222-8222-222222222227';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const lead = buildQualifiedLead({ instagramFollowers: 2001 });
  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    dbClient: mockDb.client
  });

  assert.equal(res.savedCount, 0);
  assert.equal(res.unqualifiedRejected, 1);
  assert.equal(res.rejectedDetails[0].reason, 'instagramFollowersAboveMax');
  assert.equal(mockDb.store.leads.size, 0);
});

test('7. Unavailable or null Instagram follower count rejected and never coerced to zero', async () => {
  const wsId = '11111111-1111-4111-8111-111111111117';
  const clientId = '22222222-2222-4222-8222-222222222228';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const leadNull = buildQualifiedLead({
    instagramFollowers: null,
    instagramFollowerStatus: 'FOLLOWER_COUNT_UNAVAILABLE'
  });
  const res = await saveQualifiedLeads([leadNull], 'user-1', wsId, {
    clientId,
    minInstagramFollowers: 0,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    dbClient: mockDb.client
  });

  assert.equal(res.savedCount, 0);
  assert.equal(res.unqualifiedRejected, 1);
  assert.equal(res.rejectedDetails[0].reason, 'instagramFollowersUnavailable');
  assert.equal(mockDb.store.leads.size, 0);
});

test('8. Boundary follower values (min, max, and genuine verified 0) saved cleanly', async () => {
  const wsId = '11111111-1111-4111-8111-111111111118';
  const clientId = '22222222-2222-4222-8222-222222222229';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const leadZero = buildQualifiedLead({ companyName: 'Zero Clinic', instagramFollowers: 0 });
  const leadMin = buildQualifiedLead({ companyName: 'Min Clinic', instagramFollowers: 500 });
  const leadMax = buildQualifiedLead({ companyName: 'Max Clinic', instagramFollowers: 2000 });

  const resZero = await saveQualifiedLeads([leadZero], 'user-1', wsId, {
    clientId,
    minInstagramFollowers: 0,
    maxInstagramFollowers: 500,
    followerFilterActive: true,
    dbClient: mockDb.client
  });
  assert.equal(resZero.savedCount, 1);
  assert.equal(resZero.leads[0].instagramFollowers, 0);

  const resRange = await saveQualifiedLeads([leadMin, leadMax], 'user-1', wsId, {
    clientId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    dbClient: mockDb.client
  });
  assert.equal(resRange.savedCount, 2);
  assert.equal(mockDb.store.leads.size, 3);
});

test('9. Duplicate website and duplicate profile URL skipped across batch and DB', async () => {
  const wsId = '11111111-1111-4111-8111-111111111119';
  const clientId = '22222222-2222-4222-8222-222222222230';
  const mockDb = createMockSupabaseDbClient({ clients: [{ id: clientId, workspace_id: wsId }] });

  const lead1 = buildQualifiedLead({
    companyName: 'Dup One',
    profileUrl: 'https://maps.google.com/?cid=dup1',
    businessWebsite: 'https://www.dupclinic.in'
  });
  const leadDupWebsite = buildQualifiedLead({
    companyName: 'Dup Two Same Website',
    profileUrl: 'https://maps.google.com/?cid=dup2',
    businessWebsite: 'https://dupclinic.in/'
  });

  const firstRes = await saveQualifiedLeads([lead1, leadDupWebsite], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });
  assert.equal(firstRes.savedCount, 1);
  assert.equal(firstRes.duplicatesSkipped, 1);

  const secondRes = await saveQualifiedLeads([lead1], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });
  assert.equal(secondRes.savedCount, 0);
  assert.equal(secondRes.duplicatesSkipped, 1);
});

test('10. Database insert / RLS failure returns explicit error and reports 0 saved', async () => {
  const wsId = '11111111-1111-4111-8111-111111111120';
  const clientId = '22222222-2222-4222-8222-222222222231';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    denyAllLeadsRls: true
  });

  const lead = buildQualifiedLead({ companyName: 'Blocked RLS Clinic' });
  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.success, false);
  assert.equal(res.persistenceStatus, 'failed');
  assert.equal(res.savedCount, 0);
  assert.equal(res.dbInsertFailures, 1);
  assert.match(res.failures[0].error, /row-level security/i);
});

test('11. Partial batch failure saves valid leads and reports failed row error accurately', async () => {
  const wsId = '11111111-1111-4111-8111-111111111121';
  const clientId = '22222222-2222-4222-8222-222222222232';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    denyLeadsRlsForNames: ['Failing Row Clinic']
  });

  const goodLead = buildQualifiedLead({ companyName: 'Passing Row Clinic' });
  const failingLead = buildQualifiedLead({ companyName: 'Failing Row Clinic' });

  const res = await saveQualifiedLeads([goodLead, failingLead], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.persistenceStatus, 'partial');
  assert.equal(res.savedCount, 1);
  assert.equal(res.dbInsertFailures, 1);
  assert.equal(res.leads.length, 1);
  assert.equal(res.leads[0].companyName, 'Passing Row Clinic');
  assert.equal(res.failures[0].leadName, 'Failing Row Clinic');
});

test('12. Cross-user / cross-workspace lead write rejected with 403 Forbidden', async () => {
  const userA = 'user-strict-a';
  const wsB = 'ws-strict-b-isolated';
  registerWorkspaceAuthorization(userA, 'ws-strict-a-isolated');
  const tokenA = createSignedTestToken({ userId: userA, email: 'a@example.com' });

  const res = await fetch(`${baseUrl}/api/workspaces/${wsB}/leads/qualified`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenA}`
    },
    body: JSON.stringify({
      clientId: 'client-other',
      leads: [buildQualifiedLead()]
    })
  });

  assert.equal(res.status, 403);
});

test('13. CRM lead list and client leadsCount refresh accurately after saving qualified leads via API', async () => {
  const user = 'user-crm-refresh';
  const ws = 'ws-crm-refresh-test';
  registerWorkspaceAuthorization(user, ws);
  const token = createSignedTestToken({ userId: user, email: 'crm@example.com' });

  const clientRes = await fetch(`${baseUrl}/api/workspaces/${ws}/clients`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ name: 'Nutri CRM Client', niche: 'Dietetics', notes: '' })
  });
  assert.equal(clientRes.status, 201);
  const clientJson = await clientRes.json();
  const clientId = clientJson.client.id;

  const qualifiedLead = buildQualifiedLead({
    companyName: 'Verified NutriHub',
    instagramFollowers: 850
  });
  const unqualifiedLead = buildQualifiedLead({
    companyName: 'Missing Phone NutriHub',
    businessPhone: undefined,
    instagramFollowers: 950
  });

  const saveRes = await fetch(`${baseUrl}/api/workspaces/${ws}/leads/qualified`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      clientId,
      minInstagramFollowers: 500,
      maxInstagramFollowers: 2000,
      followerFilterActive: true,
      leads: [qualifiedLead, unqualifiedLead]
    })
  });
  assert.equal(saveRes.status, 200);
  const saveJson = await saveRes.json();
  assert.equal(saveJson.savedCount, 1);
  assert.equal(saveJson.unqualifiedRejected, 1);
  assert.equal(saveJson.persistenceStatus, 'confirmed');

  const getLeadsRes = await fetch(`${baseUrl}/api/workspaces/${ws}/leads?clientId=${encodeURIComponent(clientId)}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const getLeadsJson = await getLeadsRes.json();
  assert.equal(getLeadsJson.leads.length, 1);
  assert.equal(getLeadsJson.leads[0].companyName, 'Verified NutriHub');
  assert.equal(getLeadsJson.leads[0].instagramFollowers, 850);

  const getClientsRes = await fetch(`${baseUrl}/api/workspaces/${ws}/clients`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const getClientsJson = await getClientsRes.json();
  const updatedClient = getClientsJson.clients.find((c: any) => c.id === clientId);
  assert.equal(updatedClient.leadsCount, 1);
});

test('14. Missing optional DB schema column triggers non-destructive retry preserving contact & website fields', async () => {
  const wsId = '11111111-1111-4111-8111-111111111122';
  const clientId = '22222222-2222-4222-8222-222222222233';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    missingColumns: ['instagram_followers', 'email_source_url']
  });

  const lead = buildQualifiedLead({
    companyName: 'Schema Resilient Clinic',
    businessEmail: 'hello@resilientclinic.in',
    businessPhone: '+91 98200 55566',
    businessWebsite: 'https://resilientclinic.in',
    emailSourceUrl: 'https://resilientclinic.in/contact'
  });

  const res = await saveQualifiedLeads([lead], 'user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.success, true);
  assert.equal(res.savedCount, 1);
  assert.equal(res.leads[0].businessEmail, 'hello@resilientclinic.in');
  assert.equal(res.leads[0].businessPhone, '+91 98200 55566');
  assert.equal(res.leads[0].businessWebsite, 'https://resilientclinic.in');
});

test('15. Google Sheets export includes ONLY saved, qualified, current-run workspace leads', () => {
  const batchId = 'batch-verified-1';
  const savedQualified: LeadRecord = {
    ...(buildQualifiedLead({ companyName: 'Saved Export Clinic' }) as any),
    id: 'uuid-saved-1',
    organizationId: 'org-1',
    workspaceId: 'ws-export',
    clientId: 'client-export',
    generationBatchId: batchId,
    exportEligible: true
  };
  const unsavedInMemoryOnly: LeadRecord = {
    ...(buildQualifiedLead({ companyName: 'Unsaved Memory Clinic' }) as any),
    id: '',
    organizationId: 'org-1',
    workspaceId: 'ws-export',
    clientId: 'client-export',
    generationBatchId: batchId,
    exportEligible: true
  };
  const missingContactSaved: LeadRecord = {
    ...(buildQualifiedLead({ companyName: 'Unqualified Saved', businessEmail: undefined }) as any),
    id: 'uuid-bad-2',
    organizationId: 'org-1',
    workspaceId: 'ws-export',
    clientId: 'client-export',
    generationBatchId: batchId
  };
  const otherWorkspaceLead: LeadRecord = {
    ...(buildQualifiedLead({ companyName: 'Other Workspace Clinic' }) as any),
    id: 'uuid-other-ws',
    organizationId: 'org-2',
    workspaceId: 'ws-other',
    clientId: 'client-export',
    generationBatchId: batchId
  };

  const filtered = filterEligibleLeadsForExport({
    leads: [savedQualified, unsavedInMemoryOnly, missingContactSaved, otherWorkspaceLead],
    mode: 'current_generated',
    activeWorkspaceId: 'ws-export',
    activeClientId: 'client-export',
    currentGenerationBatchId: batchId
  });

  assert.equal(filtered.eligibleLeads.length, 1);
  assert.equal(filtered.eligibleLeads[0].id, 'uuid-saved-1');
  assert.equal(filtered.eligibleLeads[0].companyName, 'Saved Export Clinic');
});

test('16. Production schema parity: 3 qualified leads + 16 unmigrated leads cols link cleanly in client_leads without organization_id', async () => {
  const wsId = '11111111-1111-4111-8111-111111111130';
  const clientId = '22222222-2222-4222-8222-222222222240';
  const searchId = '33333333-3333-4333-8333-333333333350';
  const orgId = '44444444-4444-4444-8444-444444444460';

  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    missingClientLeadsColumns: ['organization_id'],
    missingColumns: [
      'organization_id',
      'client_id',
      'search_id',
      'business_state',
      'email_source_url',
      'phone_verification_status',
      'email_verification_status',
      'website_verification_status',
      'linkedin_verification_status',
      'last_verified_at',
      'instagram_profile_status',
      'instagram_follower_status',
      'instagram_followers',
      'instagram_followers_source',
      'instagram_followers_retrieved_at',
      'instagram_follower_error_reason'
    ]
  });

  const qualified = [1, 2, 3].map((n) =>
    buildQualifiedLead({
      companyName: `Prod Qualified Clinic ${n}`,
      fullName: `Prod Qualified Clinic ${n}`,
      businessState: 'MH',
      emailSourceUrl: `https://prodclinic${n}.in/contact`,
      phoneVerificationStatus: 'verified',
      emailVerificationStatus: 'verified',
      websiteVerificationStatus: 'verified',
      linkedinVerificationStatus: 'unverified',
      lastVerifiedAt: new Date().toISOString(),
      instagramFollowers: 800 + n * 100
    })
  );
  const unqualified = buildQualifiedLead({
    companyName: 'Prod Unqualified Clinic',
    businessEmail: undefined,
    instagramFollowers: 1000
  });

  const res = await saveQualifiedLeads([...qualified, unqualified], 'user-prod', wsId, {
    clientId,
    searchId,
    organizationId: orgId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.success, true);
  assert.equal(res.persistenceStatus, 'confirmed');
  assert.equal(res.savedCount, 3);
  assert.equal(res.unqualifiedRejected, 1);
  assert.equal(res.dbInsertFailures, 0);
  assert.equal(res.leads.length, 3);
  assert.equal(mockDb.store.leads.size, 3);
  assert.equal(mockDb.store.client_leads.size, 3);
  for (const clUpsert of mockDb.capturedClientLeadUpserts) {
    assert.equal('organization_id' in clUpsert, false, 'client_leads upsert must never include organization_id');
    assert.equal(clUpsert.workspace_id, wsId);
    assert.equal(clUpsert.client_id, clientId);
    assert.equal(clUpsert.search_id, searchId);
  }
});

test('17. client_leads linking failure returns explicit failure and never claims leads were saved', async () => {
  const wsId = '11111111-1111-4111-8111-111111111131';
  const clientId = '22222222-2222-4222-8222-222222222241';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    denyClientLeadsRls: true
  });

  const leads = [1, 2, 3].map((n) => buildQualifiedLead({ companyName: `Denied Link Clinic ${n}` }));
  const res = await saveQualifiedLeads(leads, 'user-prod', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.success, false);
  assert.equal(res.persistenceStatus, 'failed');
  assert.equal(res.savedCount, 0);
  assert.equal(res.dbInsertFailures, 3);
  assert.match(res.failures[0].error, /Failed to link lead to client in client_leads/i);
});

test('18. Orphaned leads in public.leads without client_leads link are recovered and linked cleanly on retry', async () => {
  const wsId = '11111111-1111-4111-8111-111111111132';
  const clientId = '22222222-2222-4222-8222-222222222242';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }]
  });

  const existingLeadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const lead = buildQualifiedLead({
    companyName: 'Orphaned Earlier Run Clinic',
    profileUrl: 'https://maps.google.com/?cid=orphan1',
    businessWebsite: 'https://orphan1.in'
  });

  // Seed public.leads row with NO corresponding client_leads link (simulating prior failed client_leads step)
  mockDb.store.leads.set(existingLeadId, {
    id: existingLeadId,
    workspace_id: wsId,
    profile_url: lead.profileUrl,
    company_name: lead.companyName,
    full_name: lead.fullName,
    current_job_title: lead.currentJobTitle,
    business_website: lead.businessWebsite,
    business_email: lead.businessEmail,
    business_phone: lead.businessPhone
  });

  const res = await saveQualifiedLeads([lead], 'user-prod', wsId, {
    clientId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.success, true);
  assert.equal(res.savedCount, 1);
  assert.equal(res.duplicatesSkipped, 0);
  assert.equal(mockDb.store.client_leads.size, 1);
  assert.equal(res.leads[0].id, existingLeadId);
});
