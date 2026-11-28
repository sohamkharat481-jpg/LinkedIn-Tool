import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { apiRouter } from '../src/server/apiHandler';
import { InstagramDiscoveryService } from '../src/server/instagramDiscoveryService';
import {
  buildMergedEnrichmentUpdate,
  discoverLeadInstagramProfile,
  openSafeInstagramUrl
} from '../src/services/instagramProfileActions';
import {
  getSafeVerifiedInstagramUrl,
  normalizeOfficialWebsiteUrl
} from '../src/services/leadNormalizer';
import { LeadRecord } from '../src/types';

function makeDietDivineLead(overrides: Partial<LeadRecord> = {}): LeadRecord {
  return {
    id: 'lead-diet-divine-01',
    organizationId: 'org-test-1',
    workspaceId: 'ws-test-1',
    clientId: 'client-test-1',
    fullName: 'Diet Divine',
    headline: 'Clinical Nutrition & Wellness',
    currentJobTitle: 'Dietitian',
    companyName: 'Diet Divine',
    location: 'India',
    profileUrl: 'https://maps.google.com/?cid=12345',
    connectionsOrFollowers: 'N/A',
    lastActivityDate: 'N/A',
    dateAdded: '2026-11-28',
    status: 'Not Contacted',
    notes: 'Existing note',
    source: 'SalesPilot Maps API',
    businessWebsite: 'dietdivine.co.in',
    businessPhone: '+91 98765 43210',
    ...overrides
  };
}

test('normalizeOfficialWebsiteUrl normalizes bare domains like dietdivine.co.in and blocks unsafe/excluded hosts', () => {
  assert.equal(normalizeOfficialWebsiteUrl('dietdivine.co.in'), 'https://dietdivine.co.in');
  assert.equal(normalizeOfficialWebsiteUrl('  https://dietdivine.co.in/contact  '), 'https://dietdivine.co.in/contact');
  assert.equal(normalizeOfficialWebsiteUrl('javascript:alert(1)'), undefined);
  assert.equal(normalizeOfficialWebsiteUrl('data:text/html,<script>'), undefined);
  assert.equal(normalizeOfficialWebsiteUrl('instagram.com/dietdivine'), undefined);
  assert.equal(normalizeOfficialWebsiteUrl('localhost:3000'), undefined);
  assert.equal(normalizeOfficialWebsiteUrl('127.0.0.1'), undefined);
});

test('openSafeInstagramUrl opens verified Instagram URLs, clears window.opener, detects popup blockers, and blocks unsafe URLs', () => {
  let openedArgs: any[] | null = null;
  const mockPopup = { closed: false, opener: { unsafe: true } as any };

  const ok = openSafeInstagramUrl('https://www.instagram.com/dietdivine_official/', (...args) => {
    openedArgs = args;
    return mockPopup;
  });
  assert.equal(ok.opened, true);
  assert.equal(ok.blocked, false);
  assert.equal(ok.url, 'https://www.instagram.com/dietdivine_official/');
  assert.deepEqual(openedArgs, ['https://www.instagram.com/dietdivine_official/', '_blank']);
  assert.equal(mockPopup.opener, null);

  // Popup blocker returning null reports blocked: true cleanly
  const blocked = openSafeInstagramUrl('https://www.instagram.com/dietdivine_official/', () => null);
  assert.equal(blocked.opened, false);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.url, 'https://www.instagram.com/dietdivine_official/');

  // Unsafe or non-profile URLs are never opened
  let calledUnsafe = false;
  const evil = openSafeInstagramUrl('javascript:alert(1)', () => {
    calledUnsafe = true;
    return mockPopup;
  });
  assert.equal(evil.opened, false);
  assert.equal(evil.url, '');
  assert.equal(calledUnsafe, false);

  const nonIg = openSafeInstagramUrl('https://evil.example.com/dietdivine', () => {
    calledUnsafe = true;
    return mockPopup;
  });
  assert.equal(nonIg.opened, false);
  assert.equal(calledUnsafe, false);

  const reservedPath = openSafeInstagramUrl('https://www.instagram.com/explore/', () => {
    calledUnsafe = true;
    return mockPopup;
  });
  assert.equal(reservedPath.opened, false);
  assert.equal(calledUnsafe, false);
});

test('POST /api/discover-instagram + Find Profile button handler passes bare domain dietdivine.co.in, verifies profile, opens new tab, and preserves enrichment', async () => {
  const originalFetch = globalThis.fetch;

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    let inspectedWebsite = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();
      if (urlStr.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }

      if (urlStr === 'https://dietdivine.co.in' || urlStr === 'https://dietdivine.co.in/') {
        inspectedWebsite = true;
        return new Response(
          `<html><body>
            <footer>
              <a href="mailto:hello@dietdivine.co.in">Email Diet Divine</a>
              <a href="https://www.instagram.com/dietdivine.official/">Instagram</a>
            </footer>
          </body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }

      if (urlStr === 'https://www.instagram.com/dietdivine.official/') {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Diet Divine (@dietdivine.official)" />
            <meta property="og:url" content="https://www.instagram.com/dietdivine.official/" />
          </head><body></body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        );
      }

      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const lead = makeDietDivineLead();
    const persistedCalls: Array<{ leadId: string; update: any }> = [];
    const openedUrls: string[] = [];

    const outcome = await discoverLeadInstagramProfile({
      lead,
      fetchImpl: originalFetch,
      resolveApiUrl: (ep) => `${baseUrl}${ep}`,
      persistEnrichment: async (leadId, update) => {
        persistedCalls.push({ leadId, update });
      },
      windowOpener: (url) => {
        openedUrls.push(url);
        return { closed: false, opener: null };
      }
    });

    assert.equal(inspectedWebsite, true, 'Bare website dietdivine.co.in must be normalized and inspected');
    assert.equal(outcome.result.instagramUsername, 'dietdivine.official');
    assert.equal(outcome.result.instagramVerificationStatus, 'Verified');
    assert.equal(outcome.result.instagramProfileUrl, 'https://www.instagram.com/dietdivine.official/');
    assert.deepEqual(openedUrls, ['https://www.instagram.com/dietdivine.official/']);
    assert.equal(outcome.tabResult?.opened, true);
    assert.equal(outcome.notice.type, 'success');
    assert.equal(outcome.notice.actionUrl, 'https://www.instagram.com/dietdivine.official/');

    // Existing lead data + newly enriched fields preserved
    assert.equal(persistedCalls.length, 1);
    assert.equal(persistedCalls[0].leadId, lead.id);
    assert.equal(persistedCalls[0].update.businessPhone, '+91 98765 43210');
    assert.equal(persistedCalls[0].update.businessEmail, 'hello@dietdivine.co.in');
    assert.equal(persistedCalls[0].update.businessWebsite, 'https://dietdivine.co.in');

    // Popup-blocked fallback provides direct actionUrl without throwing
    const blockedOutcome = await discoverLeadInstagramProfile({
      lead,
      fetchImpl: originalFetch,
      resolveApiUrl: (ep) => `${baseUrl}${ep}`,
      windowOpener: () => null
    });
    assert.equal(blockedOutcome.tabResult?.opened, false);
    assert.equal(blockedOutcome.tabResult?.blocked, true);
    assert.equal(blockedOutcome.notice.type, 'success');
    assert.equal(blockedOutcome.notice.actionUrl, 'https://www.instagram.com/dietdivine.official/');
    assert.match(blockedOutcome.notice.message, /blocked/i);

    // Company-only lead (no fullName) is also accepted by POST /api/discover-instagram
    const companyOnlyRes = await originalFetch(`${baseUrl}/api/discover-instagram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lead: {
          id: 'lead-company-only',
          companyName: 'Diet Divine',
          businessWebsite: 'dietdivine.co.in'
        }
      })
    });
    assert.equal(companyOnlyRes.status, 200);
    const companyOnlyJson = await companyOnlyRes.json();
    assert.equal(companyOnlyJson.result.instagramUsername, 'dietdivine.official');
  } finally {
    globalThis.fetch = originalFetch;
    server.close();
  }
});

test('Discovery returning Not Found, Needs Review, Lookup Failed, or HTTP error never fabricates URLs, never opens unverified tabs, and preserves existing records', async () => {
  const lead = makeDietDivineLead({
    businessEmail: 'care@dietdivine.co.in',
    businessPhone: '+91 98765 43210'
  });

  // 1. Not Found -> shows "Profile not found", does not open any tab
  let openerCalled = false;
  const notFoundOutcome = await discoverLeadInstagramProfile({
    lead,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          success: true,
          result: {
            instagramVerificationStatus: 'Not Found',
            instagramSourceStatus: 'Not Found',
            instagramPlatformStatus: 'Not Checked',
            instagramVerificationEvidence: 'No public Instagram found',
            instagramDiscoverySource: 'Official Business Website Inspection',
            instagramLastCheckedAt: new Date().toISOString(),
            businessWebsite: 'https://dietdivine.co.in'
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch,
    resolveApiUrl: (ep) => `http://127.0.0.1:3000${ep}`,
    windowOpener: () => {
      openerCalled = true;
      return { closed: false };
    }
  });
  assert.equal(openerCalled, false);
  assert.equal(notFoundOutcome.tabResult, undefined);
  assert.equal(notFoundOutcome.notice.type, 'warning');
  assert.match(notFoundOutcome.notice.message, /Profile not found/i);
  assert.equal(notFoundOutcome.notice.actionUrl, undefined);
  assert.equal(notFoundOutcome.mergedUpdate.businessEmail, 'care@dietdivine.co.in');
  assert.equal(notFoundOutcome.mergedUpdate.businessWebsite, 'https://dietdivine.co.in');

  // 2. Needs Review (unverified candidate) -> never marks verified and never auto-opens tab
  const needsReviewOutcome = await discoverLeadInstagramProfile({
    lead,
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          success: true,
          result: {
            instagramUsername: 'diet_partner_other',
            instagramProfileUrl: 'https://www.instagram.com/diet_partner_other/',
            instagramVerificationStatus: 'Needs Review',
            instagramSourceStatus: 'Needs Review',
            instagramPlatformStatus: 'Unverified (Login Wall / SPA)',
            instagramVerificationEvidence: 'Multiple handles found',
            instagramDiscoverySource: 'Official Business Website',
            instagramLastCheckedAt: new Date().toISOString()
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch,
    resolveApiUrl: (ep) => `http://127.0.0.1:3000${ep}`,
    windowOpener: () => {
      openerCalled = true;
      return { closed: false };
    }
  });
  assert.equal(openerCalled, false);
  assert.equal(needsReviewOutcome.notice.type, 'warning');
  assert.match(needsReviewOutcome.notice.message, /Needs verification/i);
  assert.equal(needsReviewOutcome.notice.actionUrl, undefined);
  assert.equal(getSafeVerifiedInstagramUrl(needsReviewOutcome.result), undefined);

  // 3. Lookup Failed preserves pre-existing verified handle & enrichment data
  const leadWithExisting = makeDietDivineLead({
    instagramUsername: 'dietdivine_verified',
    instagramProfileUrl: 'https://www.instagram.com/dietdivine_verified/',
    instagramVerificationStatus: 'Verified'
  });
  const preservedOnFailure = buildMergedEnrichmentUpdate(leadWithExisting, {
    instagramVerificationStatus: 'Lookup Failed',
    instagramVerificationEvidence: 'Website timeout'
  });
  assert.equal(preservedOnFailure.instagramUsername, 'dietdivine_verified');
  assert.equal(preservedOnFailure.instagramProfileUrl, 'https://www.instagram.com/dietdivine_verified/');
  assert.equal(preservedOnFailure.businessWebsite, 'https://dietdivine.co.in');
  assert.equal(preservedOnFailure.businessPhone, '+91 98765 43210');

  // 4. Server 500 failure throws cleanly without overwriting lead data
  let persistCalledOnError = false;
  await assert.rejects(
    () =>
      discoverLeadInstagramProfile({
        lead,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: 'Discovery service error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
          })) as typeof fetch,
        resolveApiUrl: (ep) => `http://127.0.0.1:3000${ep}`,
        persistEnrichment: async () => {
          persistCalledOnError = true;
        },
        windowOpener: () => {
          openerCalled = true;
          return { closed: false };
        }
      }),
    /Discovery service error/
  );
  assert.equal(persistCalledOnError, false);
  assert.equal(openerCalled, false);
});

test('InstagramDiscoveryService downgrades 404 Instagram handles to Needs Review instead of Verified/Source Confirmed', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    if (urlStr === 'https://dietdivine.co.in' || urlStr === 'https://dietdivine.co.in/') {
      return new Response(
        `<a href="https://www.instagram.com/dietdivine_missing/">Instagram</a>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      );
    }
    if (urlStr === 'https://www.instagram.com/dietdivine_missing/') {
      return new Response('Not Found', { status: 404 });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  try {
    const res = await InstagramDiscoveryService.discoverForLead({
      fullName: 'Diet Divine',
      companyName: 'Diet Divine',
      businessWebsite: 'dietdivine.co.in'
    });
    assert.equal(res.instagramPlatformStatus, 'Not Found (404)');
    assert.equal(res.instagramVerificationStatus, 'Needs Review');
    assert.equal(getSafeVerifiedInstagramUrl(res), undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('LeadsTableView.tsx wires Find Profile to discoverLeadInstagramProfile and renders Profile not found / Needs verification states', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/LeadsTableView.tsx'),
    'utf-8'
  );
  assert.ok(source.includes('discoverLeadInstagramProfile'), 'LeadsTableView must call discoverLeadInstagramProfile');
  assert.ok(source.includes('Find Profile'), 'LeadsTableView must render Find Profile button');
  assert.ok(source.includes('Profile not found'), 'LeadsTableView must render Profile not found state');
  assert.ok(source.includes('Needs verification'), 'LeadsTableView must render Needs verification state');
  assert.ok(source.includes('enrichmentNotice.actionUrl'), 'LeadsTableView must render safe fallback action link when popup is blocked');
});
