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
import {
  saveQualifiedLeads,
  scanOrphanedWorkspaceLeads,
  recoverOrphanedWorkspaceLeads
} from '../src/server/leadPersistenceService';
import {
  inspectServiceRoleKey,
  getSupabaseAdminClient,
  testSupabaseHealth
} from '../src/services/supabase';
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
 * Lightweight mock Supabase client supporting table queries, select, insert, update, upsert,
 * missing unique constraints (42P10), column-mismatch errors, RLS policy denials,
 * client_leads junction writes, and SELECT readback verification.
 */
function createMockSupabaseDbClient(options: {
  clients?: Array<{ id: string; workspace_id: string; name?: string }>;
  missingColumns?: string[];
  missingClientLeadsColumns?: string[];
  missingLeadsUniqueConstraint?: boolean;
  missingClientLeadsUniqueConstraint?: boolean;
  denyLeadsRlsForNames?: string[];
  denyAllLeadsRls?: boolean;
  denyClientLeadsRls?: boolean;
  denyClientLeadsForLeadIds?: string[];
  dropReadbackClientLeadsForLeadIds?: string[];
} = {}) {
  const store = {
    clients: new Map<string, any>((options.clients || []).map((c) => [c.id, { ...c }])),
    leads: new Map<string, any>(),
    client_leads: new Map<string, any>()
  };
  const missingCols = new Set(options.missingColumns || []);
  const missingClCols = new Set(options.missingClientLeadsColumns || ['organization_id']);
  const denyNames = new Set((options.denyLeadsRlsForNames || []).map((n) => n.toLowerCase()));
  const denyClLeadIds = new Set(options.denyClientLeadsForLeadIds || []);
  const dropReadbackClLeadIds = new Set(options.dropReadbackClientLeadsForLeadIds || []);
  const capturedUpserts: any[] = [];
  const capturedClientLeadWrites: any[] = [];

  const from = (table: string) => {
    const filters: Array<(row: any) => boolean> = [];
    let pendingAction: 'select' | 'upsert' | 'insert' | 'update' = 'select';
    let writeRows: any[] = [];
    let updatePatch: Record<string, any> | null = null;
    let singleMode: 'maybeSingle' | 'single' | null = null;

    const getSourceRows = () =>
      table === 'clients'
        ? Array.from(store.clients.values())
        : table === 'leads'
        ? Array.from(store.leads.values())
        : Array.from(store.client_leads.values());

    const execute = async (): Promise<{ data: any; error: any }> => {
      if (pendingAction === 'upsert' || pendingAction === 'insert' || pendingAction === 'update') {
        if (table === 'leads') {
          if (pendingAction === 'upsert' && options.missingLeadsUniqueConstraint) {
            return {
              data: null,
              error: {
                code: '42P10',
                message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification'
              }
            };
          }
          if (options.denyAllLeadsRls) {
            return { data: null, error: { message: 'new row violates row-level security policy for table "leads"' } };
          }
          const rowsToCheck = pendingAction === 'update' ? [updatePatch || {}] : writeRows;
          for (const row of rowsToCheck) {
            for (const col of Object.keys(row)) {
              if (missingCols.has(col)) {
                return {
                  data: null,
                  error: { message: `Could not find the '${col}' column of 'leads' in the schema cache` }
                };
              }
            }
            const name = String(row.company_name || row.full_name || '').toLowerCase();
            if (name && denyNames.has(name)) {
              return { data: null, error: { message: `RLS policy denied insert for ${row.full_name}` } };
            }
          }

          if (pendingAction === 'update') {
            const matched = getSourceRows().filter((row) => filters.every((fn) => fn(row)));
            const written: any[] = [];
            for (const existing of matched) {
              const updated = { ...existing, ...updatePatch, id: existing.id };
              store.leads.set(existing.id, updated);
              written.push(updated);
            }
            return { data: written, error: null };
          }

          const written: any[] = [];
          for (const row of writeRows) {
            capturedUpserts.push({ ...row });
            const existing = Array.from(store.leads.values()).find(
              (r) => r.workspace_id === row.workspace_id && r.profile_url === row.profile_url
            );
            if (pendingAction === 'insert' && existing) {
              return {
                data: null,
                error: { code: '23505', message: 'duplicate key value violates unique constraint "unique_workspace_profile_url"' }
              };
            }
            const id = existing?.id || row.id;
            const saved = { ...existing, ...row, id };
            store.leads.set(id, saved);
            written.push(saved);
          }
          return { data: written, error: null };
        }

        if (table === 'client_leads') {
          if (pendingAction === 'upsert' && options.missingClientLeadsUniqueConstraint) {
            return {
              data: null,
              error: {
                code: '42P10',
                message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification'
              }
            };
          }
          if (options.denyClientLeadsRls) {
            return { data: null, error: { message: 'new row violates row-level security policy for table "client_leads"' } };
          }
          const rowsToCheck = pendingAction === 'update' ? [updatePatch || {}] : writeRows;
          for (const row of rowsToCheck) {
            for (const col of Object.keys(row)) {
              if (missingClCols.has(col)) {
                return {
                  data: null,
                  error: { message: `Could not find the '${col}' column of 'client_leads' in the schema cache` }
                };
              }
            }
            if (row.lead_id && denyClLeadIds.has(String(row.lead_id))) {
              return {
                data: null,
                error: { message: `new row violates row-level security policy for table "client_leads" (lead ${row.lead_id})` }
              };
            }
          }

          if (pendingAction === 'update') {
            const matched = getSourceRows().filter((row) => filters.every((fn) => fn(row)));
            const written: any[] = [];
            for (const existing of matched) {
              const updated = { ...existing, ...updatePatch, id: existing.id };
              const key = `${updated.client_id}::${updated.lead_id}`;
              store.client_leads.set(key, updated);
              written.push(updated);
            }
            return { data: written, error: null };
          }

          const written: any[] = [];
          for (const row of writeRows) {
            capturedClientLeadWrites.push({ ...row });
            const key = `${row.client_id}::${row.lead_id}`;
            if (pendingAction === 'insert' && store.client_leads.has(key)) {
              return {
                data: null,
                error: { code: '23505', message: 'duplicate key value violates unique constraint "unique_client_lead"' }
              };
            }
            const saved = { ...store.client_leads.get(key), ...row };
            store.client_leads.set(key, saved);
            written.push(saved);
          }
          return { data: written, error: null };
        }
      }

      const sourceRows = getSourceRows().filter((row) =>
        table === 'client_leads' ? !dropReadbackClLeadIds.has(String(row.lead_id)) : true
      );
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
      order: () => builder,
      limit: () => builder,
      upsert: (payload: any) => {
        pendingAction = 'upsert';
        writeRows = Array.isArray(payload) ? payload : [payload];
        return builder;
      },
      insert: (payload: any) => {
        pendingAction = 'insert';
        writeRows = Array.isArray(payload) ? payload : [payload];
        return builder;
      },
      update: (patch: Record<string, any>) => {
        pendingAction = 'update';
        updatePatch = patch;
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
    capturedClientLeadUpserts: capturedClientLeadWrites,
    capturedClientLeadWrites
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

test('19. Missing unique constraints (Postgres 42P10) on leads & client_leads fall back cleanly without failing', async () => {
  const wsId = '11111111-1111-4111-8111-111111111133';
  const clientId = '22222222-2222-4222-8222-222222222243';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    missingLeadsUniqueConstraint: true,
    missingClientLeadsUniqueConstraint: true
  });

  const lead1 = buildQualifiedLead({ companyName: '42P10 Resilient Clinic One', instagramFollowers: 1100 });
  const lead2 = buildQualifiedLead({ companyName: '42P10 Resilient Clinic Two', instagramFollowers: 1300 });

  const res = await saveQualifiedLeads([lead1, lead2], 'user-prod', wsId, {
    clientId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(res.success, true);
  assert.equal(res.persistenceStatus, 'confirmed');
  assert.equal(res.qualifiedCandidatesCount, 2);
  assert.equal(res.insertedLeadsCount, 2);
  assert.equal(res.linkedClientLeadsCount, 2);
  assert.equal(res.readbackVerifiedCount, 2);
  assert.equal(res.savedCount, 2);
  assert.equal(mockDb.store.leads.size, 2);
  assert.equal(mockDb.store.client_leads.size, 2);
});

test('20. Server-side orphan detection identifies unlinked workspace leads and filters already-linked ones', async () => {
  const wsId = '11111111-1111-4111-8111-111111111134';
  const clientId = '22222222-2222-4222-8222-222222222244';
  const otherWsId = '99999999-9999-4999-8999-999999999999';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }]
  });

  // Linked lead (should NOT appear as orphan)
  mockDb.store.leads.set('lead-linked-1', {
    id: 'lead-linked-1',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=linked1',
    company_name: 'Already Linked Clinic',
    full_name: 'Already Linked Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'linked@clinic.in',
    business_phone: '+91 98200 11111',
    business_website: 'https://linkedclinic.in'
  });
  mockDb.store.client_leads.set(`${clientId}::lead-linked-1`, {
    id: 'cl-1',
    workspace_id: wsId,
    client_id: clientId,
    lead_id: 'lead-linked-1'
  });

  // Qualified orphan in workspace
  mockDb.store.leads.set('lead-orphan-q', {
    id: 'lead-orphan-q',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=orphanq',
    company_name: 'Qualified Orphan Clinic',
    full_name: 'Qualified Orphan Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'orphan@clinic.in',
    business_phone: '+91 98200 22222',
    business_website: 'https://orphanclinic.in'
  });

  // Unqualified orphan (missing website & email)
  mockDb.store.leads.set('lead-orphan-u', {
    id: 'lead-orphan-u',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=orphanbad',
    company_name: 'Unqualified Orphan Clinic',
    full_name: 'Unqualified Orphan Clinic',
    current_job_title: 'Nutritionist',
    business_phone: '+91 98200 33333'
  });

  // Other workspace lead (must stay isolated)
  mockDb.store.leads.set('lead-other-ws', {
    id: 'lead-other-ws',
    workspace_id: otherWsId,
    profile_url: 'https://maps.google.com/?cid=otherws',
    company_name: 'Foreign Workspace Clinic',
    full_name: 'Foreign Workspace Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'other@clinic.in',
    business_phone: '+91 98200 44444',
    business_website: 'https://otherclinic.in'
  });

  const scan = await scanOrphanedWorkspaceLeads('user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(scan.success, true);
  assert.equal(scan.scannedTotal, 3);
  assert.equal(scan.alreadyLinkedCount, 1);
  assert.equal(scan.orphanedFoundCount, 2);
  assert.equal(scan.qualifiedOrphansCount, 1);
  assert.equal(scan.unqualifiedOrphansCount, 1);
  assert.equal(scan.orphans.some((o) => o.id === 'lead-other-ws'), false);
});

test('21. Qualified-only & duplicate-safe server orphan recovery links valid orphans and rejects unqualified/duplicates', async () => {
  const wsId = '11111111-1111-4111-8111-111111111135';
  const clientId = '22222222-2222-4222-8222-222222222245';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    missingClientLeadsUniqueConstraint: true
  });

  // Already linked to client
  mockDb.store.leads.set('lead-existing', {
    id: 'lead-existing',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=existing',
    company_name: 'Existing Linked Clinic',
    full_name: 'Existing Linked Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'existing@dup.in',
    business_phone: '+91 98200 10000',
    business_website: 'https://dup-target.in'
  });
  mockDb.store.client_leads.set(`${clientId}::lead-existing`, {
    id: 'cl-existing',
    workspace_id: wsId,
    client_id: clientId,
    lead_id: 'lead-existing'
  });

  // Orphan 1: Qualified & unique
  mockDb.store.leads.set('orphan-valid-1', {
    id: 'orphan-valid-1',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=valid1',
    company_name: 'Valid Recovery Clinic',
    full_name: 'Valid Recovery Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'care@validrecovery.in',
    business_phone: '+91 98200 20000',
    business_website: 'https://validrecovery.in',
    instagram_profile_url: 'https://www.instagram.com/validrecovery/',
    instagram_followers: 1250,
    instagram_followers_source: 'Instagram Graph API (business_discovery)',
    instagram_follower_status: 'RETRIEVED'
  });

  // Orphan 2: Duplicate website of already-linked lead
  mockDb.store.leads.set('orphan-dup-domain', {
    id: 'orphan-dup-domain',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=dupdomain',
    company_name: 'Duplicate Website Clinic',
    full_name: 'Duplicate Website Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'dup@dup-target.in',
    business_phone: '+91 98200 30000',
    business_website: 'https://www.dup-target.in/',
    instagram_profile_url: 'https://www.instagram.com/duptarget/',
    instagram_followers: 900,
    instagram_followers_source: 'Instagram Graph API (business_discovery)',
    instagram_follower_status: 'RETRIEVED'
  });

  // Orphan 3: Duplicate within batch of Orphan 1
  mockDb.store.leads.set('orphan-dup-batch', {
    id: 'orphan-dup-batch',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=valid1dup',
    company_name: 'Batch Duplicate Clinic',
    full_name: 'Batch Duplicate Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'care2@validrecovery.in',
    business_phone: '+91 98200 40000',
    business_website: 'https://validrecovery.in',
    instagram_profile_url: 'https://www.instagram.com/validrecovery2/',
    instagram_followers: 1100,
    instagram_followers_source: 'Instagram Graph API (business_discovery)',
    instagram_follower_status: 'RETRIEVED'
  });

  // Orphan 4: Unqualified (missing email & out-of-range followers)
  mockDb.store.leads.set('orphan-bad', {
    id: 'orphan-bad',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=bad1',
    company_name: 'Unqualified Orphan',
    full_name: 'Unqualified Orphan',
    current_job_title: 'Nutritionist',
    business_phone: '+91 98200 50000',
    business_website: 'https://badclinic.in',
    instagram_profile_url: 'https://www.instagram.com/badclinic/',
    instagram_followers: 150,
    instagram_followers_source: 'Instagram Graph API (business_discovery)',
    instagram_follower_status: 'RETRIEVED'
  });

  const recRes = await recoverOrphanedWorkspaceLeads('user-1', wsId, {
    clientId,
    minInstagramFollowers: 500,
    maxInstagramFollowers: 2000,
    followerFilterActive: true,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(recRes.success, true);
  assert.equal(recRes.persistenceStatus, 'confirmed');
  assert.equal(recRes.orphanedFoundCount, 4);
  assert.equal(recRes.qualifiedCandidatesCount, 1);
  assert.equal(recRes.linkedClientLeadsCount, 1);
  assert.equal(recRes.readbackVerifiedCount, 1);
  assert.equal(recRes.recoveredCount, 1);
  assert.equal(recRes.savedCount, 1);
  assert.equal(recRes.skippedUnqualifiedCount, 1);
  assert.equal(recRes.duplicatesSkipped, 2);
  assert.equal(recRes.dbInsertFailures, 0);
  assert.equal(recRes.leads.length, 1);
  assert.equal(recRes.leads[0].id, 'orphan-valid-1');
  for (const write of mockDb.capturedClientLeadWrites) {
    assert.equal('organization_id' in write, false, 'recovery client_leads insert must never inject organization_id');
  }
});

test('22. Partial batch recovery and RLS rejection report exact readback vs failed counts', async () => {
  const wsId = '11111111-1111-4111-8111-111111111136';
  const clientId = '22222222-2222-4222-8222-222222222246';
  const mockDb = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    denyClientLeadsForLeadIds: ['orphan-rls-deny']
  });

  mockDb.store.leads.set('orphan-rls-pass', {
    id: 'orphan-rls-pass',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=rlspass',
    company_name: 'Passing Recovery Clinic',
    full_name: 'Passing Recovery Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'pass@recovery.in',
    business_phone: '+91 98200 61111',
    business_website: 'https://passrecovery.in'
  });

  mockDb.store.leads.set('orphan-rls-deny', {
    id: 'orphan-rls-deny',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=rlsdeny',
    company_name: 'Denied Recovery Clinic',
    full_name: 'Denied Recovery Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'deny@recovery.in',
    business_phone: '+91 98200 62222',
    business_website: 'https://denyrecovery.in'
  });

  const partialRes = await recoverOrphanedWorkspaceLeads('user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDb.client
  });

  assert.equal(partialRes.success, true);
  assert.equal(partialRes.persistenceStatus, 'partial');
  assert.equal(partialRes.qualifiedCandidatesCount, 2);
  assert.equal(partialRes.linkedClientLeadsCount, 1);
  assert.equal(partialRes.readbackVerifiedCount, 1);
  assert.equal(partialRes.recoveredCount, 1);
  assert.equal(partialRes.dbInsertFailures, 1);
  assert.equal(partialRes.leads[0].id, 'orphan-rls-pass');
  assert.match(partialRes.failures[0].error, /row-level security/i);
});

test('23. Failed recovery and readback mismatch return 0 recovered/saved and persistenceStatus=failed', async () => {
  const wsId = '11111111-1111-4111-8111-111111111137';
  const clientId = '22222222-2222-4222-8222-222222222247';

  // Case A: RLS denies client_leads completely
  const mockDenied = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    denyClientLeadsRls: true
  });
  mockDenied.store.leads.set('orphan-all-denied', {
    id: 'orphan-all-denied',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=alldenied',
    company_name: 'Blocked Client Link Clinic',
    full_name: 'Blocked Client Link Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'blocked@recovery.in',
    business_phone: '+91 98200 71111',
    business_website: 'https://blockedrecovery.in'
  });

  const deniedRes = await recoverOrphanedWorkspaceLeads('user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockDenied.client
  });
  assert.equal(deniedRes.success, false);
  assert.equal(deniedRes.persistenceStatus, 'failed');
  assert.equal(deniedRes.recoveredCount, 0);
  assert.equal(deniedRes.savedCount, 0);
  assert.equal(deniedRes.readbackVerifiedCount, 0);
  assert.equal(deniedRes.dbInsertFailures, 1);

  // Case B: Insert/link succeeded silently or failed readback SELECT visibility check
  const mockReadbackDrop = createMockSupabaseDbClient({
    clients: [{ id: clientId, workspace_id: wsId }],
    dropReadbackClientLeadsForLeadIds: ['orphan-ghost-link']
  });
  mockReadbackDrop.store.leads.set('orphan-ghost-link', {
    id: 'orphan-ghost-link',
    workspace_id: wsId,
    profile_url: 'https://maps.google.com/?cid=ghostlink',
    company_name: 'Ghost Link Clinic',
    full_name: 'Ghost Link Clinic',
    current_job_title: 'Nutritionist',
    business_email: 'ghost@recovery.in',
    business_phone: '+91 98200 72222',
    business_website: 'https://ghostrecovery.in'
  });

  const ghostRes = await recoverOrphanedWorkspaceLeads('user-1', wsId, {
    clientId,
    strictQualification: true,
    dbClient: mockReadbackDrop.client
  });
  assert.equal(ghostRes.success, false);
  assert.equal(ghostRes.persistenceStatus, 'failed');
  assert.equal(ghostRes.linkedClientLeadsCount, 1);
  assert.equal(ghostRes.readbackVerifiedCount, 0);
  assert.equal(ghostRes.recoveredCount, 0);
  assert.equal(ghostRes.savedCount, 0);
  assert.match(ghostRes.failures[0].error, /not visible in client_leads junction after readback/i);
});

test('24. Database orphan endpoints enforce workspace isolation (403), bad bounds (400), and DB-backed recovery', async () => {
  const userA = 'user-orphan-api-a';
  const wsA = 'ws-orphan-api-a';
  const wsB = 'ws-orphan-api-b';
  registerWorkspaceAuthorization(userA, wsA);
  const tokenA = createSignedTestToken({ userId: userA, email: 'api-a@example.com' });

  const client = dbService.addClient(wsA, 'Recovery Target Client', 'Wellness', '');
  dbService.syncLeadsForWorkspace(wsA, [
    {
      ...(buildQualifiedLead({ companyName: 'DB API Orphan Lead' }) as any),
      id: 'api-orphan-1',
      workspaceId: wsA,
      clientId: '',
      status: 'Not Contacted',
      notes: '',
      dateAdded: '2026-12-01'
    }
  ]);

  // Cross-workspace scan forbidden
  const crossScanRes = await fetch(`${baseUrl}/api/workspaces/${wsB}/leads/orphans`, {
    headers: { Authorization: `Bearer ${tokenA}` }
  });
  assert.equal(crossScanRes.status, 403);

  // Authorized scan finds orphan
  const scanRes = await fetch(
    `${baseUrl}/api/workspaces/${wsA}/leads/orphans?clientId=${encodeURIComponent(client.id)}`,
    { headers: { Authorization: `Bearer ${tokenA}` } }
  );
  assert.equal(scanRes.status, 200);
  const scanJson = await scanRes.json();
  assert.equal(scanJson.orphanedFoundCount, 1);
  assert.equal(scanJson.qualifiedOrphansCount, 1);

  // Missing clientId rejected with 400
  const missingClientRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/leads/recover`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({})
  });
  assert.equal(missingClientRes.status, 400);

  // Valid recovery succeeds & CRM lead query returns recovered lead
  const recoverRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/leads/recover`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
    body: JSON.stringify({ clientId: client.id })
  });
  assert.equal(recoverRes.status, 200);
  const recoverJson = await recoverRes.json();
  assert.equal(recoverJson.recoveredCount, 1);
  assert.equal(recoverJson.readbackVerifiedCount, 1);
  assert.equal(recoverJson.leads[0].id, 'api-orphan-1');

  const crmLeadsRes = await fetch(
    `${baseUrl}/api/workspaces/${wsA}/leads?clientId=${encodeURIComponent(client.id)}`,
    { headers: { Authorization: `Bearer ${tokenA}` } }
  );
  const crmLeadsJson = await crmLeadsRes.json();
  assert.equal(crmLeadsJson.leads.length, 1);
  assert.equal(crmLeadsJson.leads[0].id, 'api-orphan-1');
});

test('25. Service-role validation never reports anon, publishable, placeholder, or invalid strings as service_role', async () => {
  const makeJwt = (role: string) => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ role, iss: 'supabase', ref: 'test' })).toString('base64url');
    return `${header}.${payload}.signature`;
  };

  assert.equal(inspectServiceRoleKey('').status, 'MISSING');
  assert.equal(inspectServiceRoleKey('').hasServiceRoleKey, false);

  assert.equal(inspectServiceRoleKey(makeJwt('anon')).status, 'ANON_OR_PUBLISHABLE');
  assert.equal(inspectServiceRoleKey(makeJwt('anon')).hasServiceRoleKey, false);

  assert.equal(inspectServiceRoleKey('sb_publishable_1234567890abcdef1234567890').status, 'ANON_OR_PUBLISHABLE');
  assert.equal(inspectServiceRoleKey('sb_publishable_1234567890abcdef1234567890').hasServiceRoleKey, false);

  assert.equal(inspectServiceRoleKey('random-non-jwt-string-longer-than-20-chars').status, 'INVALID');
  assert.equal(inspectServiceRoleKey('random-non-jwt-string-longer-than-20-chars').hasServiceRoleKey, false);

  assert.equal(inspectServiceRoleKey(makeJwt('service_role')).status, 'VALID_SERVICE_ROLE');
  assert.equal(inspectServiceRoleKey(makeJwt('service_role')).hasServiceRoleKey, true);

  assert.equal(inspectServiceRoleKey('sb_secret_1234567890abcdef1234567890').status, 'VALID_SERVICE_ROLE');
  assert.equal(inspectServiceRoleKey('sb_secret_1234567890abcdef1234567890').hasServiceRoleKey, true);

  // Test getSupabaseAdminClient & testSupabaseHealth with a bogus anon key in SUPABASE_SERVICE_ROLE_KEY
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevSvc = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.SUPABASE_URL = 'https://your-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = makeJwt('anon');
    process.env.SUPABASE_SERVICE_ROLE_KEY = makeJwt('anon');

    assert.equal(getSupabaseAdminClient(), null);
    const diag = await testSupabaseHealth();
    assert.equal(diag.hasServiceRoleKey, false);
    assert.equal(diag.serviceRoleKeyStatus, 'ANON_OR_PUBLISHABLE');
    assert.equal(diag.authMode, 'USER_JWT_WITH_RLS');
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevAnon;
    if (prevSvc === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSvc;
  }
});
