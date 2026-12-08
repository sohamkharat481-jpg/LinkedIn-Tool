import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import test, { after, before, beforeEach } from 'node:test';
import { apiRouter } from '../src/server/apiHandler';
import {
  clearWorkspaceAuthorizations,
  createSignedTestToken,
  registerWorkspaceAuthorization
} from '../src/server/serverAuthService';
import { dbService } from '../src/services/storage';
import { PLAN_CATALOG } from '../src/shared/planConfig';
import { checkQuotaBeforeAction, getWorkspacePlanUsageSummary, setWorkspacePlanConfig } from '../src/server/planLimitsService';
import { filterEligibleLeadsForExport } from '../src/services/sheetsExportFilter';
import { buildCsvContent } from '../src/services/sheetsExport';
import { formatUserFriendlyError } from '../src/utils/errorMessages';
import { LeadRecord } from '../src/types';

let server: http.Server;
let baseUrl: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  dbService.clearAllData();
  clearWorkspaceAuthorizations();
  delete process.env.ENFORCE_USAGE_LIMITS;
  delete process.env.SUPPORT_CONTACT_EMAIL;
  delete process.env.SUPPORT_CONTACT_URL;
});

after(() => {
  if (server) server.close();
  clearWorkspaceAuthorizations();
  delete process.env.ENFORCE_USAGE_LIMITS;
});

test('1. Plan catalog & quota service stay flexible by default and enforce limits when configured', async () => {
  assert.ok(PLAN_CATALOG.starter);
  assert.ok(PLAN_CATALOG.growth);
  assert.ok(PLAN_CATALOG.agency);
  assert.ok(PLAN_CATALOG.enterprise);

  const wsId = 'ws-quota-test-1';
  dbService.addOrUpdateWorkspace({
    id: wsId,
    organizationId: 'org-quota-1',
    name: 'Quota Workspace',
    description: ''
  });

  setWorkspacePlanConfig(wsId, 'starter');
  for (let i = 0; i < 4; i++) {
    dbService.addClient(wsId, `Client ${i + 1}`, 'B2B', '');
  }

  const summary = await getWorkspacePlanUsageSummary(wsId, 'org-quota-1', null);
  assert.equal(summary.tier, 'starter');
  assert.equal(summary.usage.clientsCount, 4);
  assert.equal(summary.enforcementEnabled, false);

  const permissive = await checkQuotaBeforeAction('create_client', wsId, 'org-quota-1', null);
  assert.equal(permissive.allowed, true);

  process.env.ENFORCE_USAGE_LIMITS = 'true';
  const strict = await checkQuotaBeforeAction('create_client', wsId, 'org-quota-1', null);
  assert.equal(strict.allowed, false);
  assert.match(strict.reason || '', /Client limit reached/i);
});

test('2. Workspace update, preferences persistence, RBAC plan update, and tenant isolation work end-to-end', async () => {
  const ownerId = 'user-saas-owner';
  const memberId = 'user-saas-member';
  const otherOwnerId = 'user-saas-other';
  const wsA = 'ws-saas-tenant-a';
  const wsB = 'ws-saas-tenant-b';

  registerWorkspaceAuthorization(ownerId, wsA);
  registerWorkspaceAuthorization(memberId, wsA);
  registerWorkspaceAuthorization(otherOwnerId, wsB);

  const ownerToken = createSignedTestToken({ userId: ownerId, email: 'owner@acme.com', role: 'owner' });
  const memberToken = createSignedTestToken({ userId: memberId, email: 'member@acme.com', role: 'member' });

  // Update workspace branding & preferences
  const updateRes = await fetch(`${baseUrl}/api/workspaces/${wsA}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerToken}`
    },
    body: JSON.stringify({
      name: 'Acme Agency Workspace',
      agencyName: 'Acme Growth Partners',
      industry: 'B2B SaaS & Software'
    })
  });
  assert.equal(updateRes.status, 200);
  const updatedJson = await updateRes.json();
  assert.equal(updatedJson.workspace.name, 'Acme Agency Workspace');
  assert.equal(updatedJson.workspace.agencyName, 'Acme Growth Partners');

  // Save onboarding & discovery preferences
  const prefRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/preferences`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerToken}`
    },
    body: JSON.stringify({
      defaultCountry: 'United Kingdom',
      defaultMaxLeads: 35,
      onboardingCompleted: true,
      onboardingCompletedSteps: [1, 2, 3, 4, 5, 6, 7]
    })
  });
  assert.equal(prefRes.status, 200);

  const getPrefRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/preferences`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(getPrefRes.status, 200);
  const prefJson = await getPrefRes.json();
  assert.equal(prefJson.preferences.defaultCountry, 'United Kingdom');
  assert.equal(prefJson.preferences.onboardingCompleted, true);

  // Member cannot change workspace plan (403), owner can (200)
  const memberPlanRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/plan`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${memberToken}`
    },
    body: JSON.stringify({ tier: 'growth' })
  });
  assert.equal(memberPlanRes.status, 403);

  const ownerPlanRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/plan`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerToken}`
    },
    body: JSON.stringify({ tier: 'growth' })
  });
  assert.equal(ownerPlanRes.status, 200);
  const ownerPlanJson = await ownerPlanRes.json();
  assert.equal(ownerPlanJson.plan.tier, 'growth');

  // Cross-workspace access rejected with 403
  const crossRes = await fetch(`${baseUrl}/api/workspaces/${wsB}/preferences`, {
    headers: { Authorization: `Bearer ${ownerToken}` }
  });
  assert.equal(crossRes.status, 403);
});

test('3. Client reassignment & follow-up updates enforce workspace isolation and persist correctly', async () => {
  const userId = 'user-reassign-1';
  const wsA = 'ws-reassign-a';
  const wsB = 'ws-reassign-b';
  registerWorkspaceAuthorization(userId, wsA);
  const token = createSignedTestToken({ userId, email: 'ops@acme.com', role: 'owner' });

  const client1 = dbService.addClient(wsA, 'Client Alpha', 'SaaS', '');
  const client2 = dbService.addClient(wsA, 'Client Beta', 'Agency', '');
  const foreignClient = dbService.addClient(wsB, 'Foreign Client', 'Other', '');

  const leadId = 'lead-reassign-001';
  dbService.saveLeadsForClient('org-1', wsA, client1.id, [
    {
      id: leadId,
      organizationId: 'org-1',
      workspaceId: wsA,
      clientId: client1.id,
      fullName: 'Aarav Patel',
      headline: 'Founder at CloudScale',
      currentJobTitle: 'Founder',
      companyName: 'CloudScale Systems',
      location: 'Austin, United States',
      profileUrl: 'https://www.linkedin.com/in/aarav-patel-saas',
      connectionsOrFollowers: '500+',
      lastActivityDate: '2026-10-01',
      dateAdded: '2026-10-01',
      status: 'Not Contacted',
      notes: '',
      source: 'Website Crawler',
      businessEmail: 'aarav@cloudscale.io'
    }
  ]);

  // Move lead to Client Beta inside same workspace -> 200
  const moveRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/leads/${leadId}/client`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ targetClientId: client2.id, sourceClientId: client1.id })
  });
  assert.equal(moveRes.status, 200);
  const updatedLeads = dbService.getAllLeads(wsA);
  assert.equal(updatedLeads[0].clientId, client2.id);

  // Attempt moving lead to client from another workspace -> 403
  const crossMoveRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/leads/${leadId}/client`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ targetClientId: foreignClient.id })
  });
  assert.equal(crossMoveRes.status, 403);

  // Update follow-up schedule -> 200
  const followRes = await fetch(`${baseUrl}/api/workspaces/${wsA}/leads/${leadId}/followup`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      followUpStatus: 'Scheduled',
      followUpDate: '2026-12-20',
      clientId: client2.id
    })
  });
  assert.equal(followRes.status, 200);
  const leadsAfterFollow = dbService.getAllLeads(wsA);
  assert.equal(leadsAfterFollow[0].followUpStatus, 'Scheduled');
  assert.equal(leadsAfterFollow[0].followUpDate, '2026-12-20');
});

test('4. Complete client export mode & CSV builder handle Instagram-only leads safely', () => {
  const wsId = 'ws-export-complete';
  const clientId = 'client-export-1';
  const otherClientId = 'client-export-2';

  const leads: LeadRecord[] = [
    {
      id: 'lead-ig-only',
      organizationId: 'org-1',
      workspaceId: wsId,
      clientId,
      fullName: 'Studio Bloom',
      headline: 'Boutique Design Studio',
      currentJobTitle: 'Owner',
      companyName: 'Studio Bloom',
      location: 'London, United Kingdom',
      profileUrl: 'https://www.instagram.com/studiobloom_uk/',
      instagramUsername: 'studiobloom_uk',
      instagramProfileUrl: 'https://www.instagram.com/studiobloom_uk/',
      connectionsOrFollowers: '',
      lastActivityDate: '2026-10-01',
      dateAdded: '2026-10-01',
      status: 'Not Contacted',
      notes: '',
      source: 'Public Website Links'
    },
    {
      id: 'lead-other-client',
      organizationId: 'org-1',
      workspaceId: wsId,
      clientId: otherClientId,
      fullName: 'Other Client Co',
      headline: 'Other Co',
      currentJobTitle: 'CEO',
      companyName: 'Other Co',
      location: 'US',
      profileUrl: 'https://otherco.io',
      businessWebsite: 'https://otherco.io',
      businessEmail: 'hello@otherco.io',
      businessPhone: '+1-415-555-0199',
      connectionsOrFollowers: '',
      lastActivityDate: '2026-10-01',
      dateAdded: '2026-10-01',
      status: 'Not Contacted',
      notes: '',
      source: 'Business Maps'
    }
  ];

  const filtered = filterEligibleLeadsForExport({
    leads,
    mode: 'complete_client',
    activeWorkspaceId: wsId,
    activeClientId: clientId
  });

  assert.equal(filtered.eligibleLeads.length, 1);
  assert.equal(filtered.eligibleLeads[0].id, 'lead-ig-only');
  assert.equal(filtered.excludedClientMismatchCount, 1);

  const csvRes = buildCsvContent(filtered.eligibleLeads);
  assert.equal(csvRes.validCount, 1);
  assert.match(csvRes.csv, /@studiobloom_uk/);
  assert.match(csvRes.csv, /https:\/\/www\.instagram\.com\/studiobloom_uk\//);
});

test('5. Configurable support config API & plain-English error formatter expose no secrets', async () => {
  process.env.SUPPORT_CONTACT_EMAIL = 'support@agencyplatform.io';
  process.env.SUPPORT_HOURS = '24/7 Priority Desk';

  const res = await fetch(`${baseUrl}/api/support-config`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.supportEmail, 'support@agencyplatform.io');
  assert.equal(json.supportHours, '24/7 Priority Desk');

  assert.match(
    formatUserFriendlyError(new Error('HTTP 401 Missing Authorization header')),
    /sign-in session expired/i
  );
  assert.match(
    formatUserFriendlyError(new Error('Failed to fetch')),
    /internet connection/i
  );
  assert.match(
    formatUserFriendlyError(new Error('Database service unavailable (503)')),
    /temporarily unavailable/i
  );
});

test('6. UI SaaS quality checks: zero window.alert/confirm, mobile responsiveness, privacy preserved', () => {
  const componentsDir = path.resolve(process.cwd(), 'src/components');
  const componentFiles = fs.readdirSync(componentsDir).filter((f) => f.endsWith('.tsx'));

  for (const file of componentFiles) {
    const content = fs.readFileSync(path.join(componentsDir, file), 'utf8');
    assert.equal(
      /\bwindow\.(alert|confirm)\s*\(/.test(content) || /\balert\s*\(/.test(content),
      false,
      `${file} should use accessible UI modals/toasts instead of alert() or window.confirm()`
    );
  }

  // Mobile slide-over drawer & hamburger menu
  const sidebarSrc = fs.readFileSync(path.join(componentsDir, 'Sidebar.tsx'), 'utf8');
  assert.match(sidebarSrc, /Close navigation menu/);
  assert.match(sidebarSrc, /mobileOpen/);

  const topBarSrc = fs.readFileSync(path.join(componentsDir, 'TopBar.tsx'), 'utf8');
  assert.match(topBarSrc, /Open navigation menu/);
  assert.match(topBarSrc, /min-h-\[44px\]/);

  // Ensure founder personal email is not leaked into customer UI views
  for (const customerFile of [
    'OnboardingWizard.tsx',
    'HelpCenterView.tsx',
    'DashboardView.tsx',
    'SettingsView.tsx',
    'AuthPage.tsx',
    'LeadFinderView.tsx',
    'LeadsTableView.tsx',
    'ClientManagementView.tsx'
  ]) {
    const src = fs.readFileSync(path.join(componentsDir, customerFile), 'utf8');
    assert.equal(
      src.includes('sohamkharat481@gmail.com'),
      false,
      `${customerFile} must not contain hardcoded founder personal email`
    );
  }
});
