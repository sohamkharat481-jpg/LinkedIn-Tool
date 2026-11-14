import test from 'node:test';
import assert from 'node:assert/strict';
import { InstagramDiscoveryService } from '../src/server/instagramDiscoveryService';
import { mergeEnrichmentIntoLead } from '../src/server/leadEnrichmentService';
import { buildEnrichmentUpdatePayload } from '../src/server/dataRoutes';
import {
  hasVerifiedContactEvidence,
  isGenuineContactPageUrl,
  isOfficialBusinessWebsiteUrl,
  normalizeLeadRecord
} from '../src/services/leadNormalizer';

test('A. Official domain validation rejects social networks, wikis, directories, and SSRF targets', () => {
  assert.equal(isOfficialBusinessWebsiteUrl('https://www.bain.com/'), true);
  assert.equal(isOfficialBusinessWebsiteUrl('https://news.microsoft.com/exec/satya-nadella/'), true);
  assert.equal(isOfficialBusinessWebsiteUrl('https://www.facebook.com'), false);
  assert.equal(isOfficialBusinessWebsiteUrl('https://www.linkedin.com/company/microsoft'), false);
  assert.equal(isOfficialBusinessWebsiteUrl('https://en.wikipedia.org/wiki/Microsoft'), false);
  assert.equal(isOfficialBusinessWebsiteUrl('https://www.wikidata.org/wiki/Q2283'), false);
  assert.equal(isOfficialBusinessWebsiteUrl('https://www.crunchbase.com/organization/shopify'), false);
  assert.equal(isOfficialBusinessWebsiteUrl('https://facebookwkhpilnemxj7asaniu7vnjjbiltxjqhye3mhbshg7kx5tfyd.onion/'), false);
  assert.equal(isOfficialBusinessWebsiteUrl('http://127.0.0.1:8080/admin'), false);
});

test('B. Email extraction decodes Cloudflare XOR strings, HTML entities, obfuscations, and ranks verified domain emails first', () => {
  const cfHtml = `
    <p><a href="/cdn-cgi/l/email-protection#7b09090f3b0c1e560c1409171f0c121f1e55181416">Microsoft Media Relations</a></p>
  `;
  const decodedCf = InstagramDiscoveryService.decodeCloudflareEmails(cfHtml);
  assert.deepEqual(decodedCf, ['rrt@we-worldwide.com']);
  assert.equal(InstagramDiscoveryService.parseEmailFromHtml(cfHtml), 'rrt@we-worldwide.com');

  const obfAndRankedHtml = `
    <html>
      <body>
        <p>Ignore image@2x.png and noreply@acme-advisory.com and support@gmail.com</p>
        <p>Reach us at contact [at] acme-advisory [dot] io</p>
      </body>
    </html>
  `;
  const best = InstagramDiscoveryService.extractBestEmailFromHtml(
    obfAndRankedHtml,
    'https://acme-advisory.io'
  );
  assert.equal(best?.email, 'contact@acme-advisory.io');
  assert.equal(best?.status, 'Verified Business Email');

  const entityHtml = `<a href="mailto:hello&#64;northbridge.co">Email</a>`;
  assert.equal(InstagramDiscoveryService.parseEmailFromHtml(entityHtml, 'https://northbridge.co'), 'hello@northbridge.co');
});

test('C. Phone extraction handles international formats and ignores SVG path coordinates & timestamps', () => {
  const svgNoiseHtml = `
    <html>
      <body>
        <svg viewBox="0 0 500 500"><path d="M 428.347.775 467.311.778" /></svg>
        <p>Updated 2026-11-14 | Version 24.136 103</p>
        <p>Office Tel: +44 20 7946 0921</p>
      </body>
    </html>
  `;
  assert.equal(InstagramDiscoveryService.parsePhoneFromHtml(svgNoiseHtml), '+44 20 7946 0921');

  const telHtml = `<a href="tel:+1%20(617)%20572-2000">Call Boston</a>`;
  assert.equal(InstagramDiscoveryService.parsePhoneFromHtml(telHtml), '+1 (617) 572-2000');

  const idOnlyHtml = `<a href="tel:1766094313">Tracking ID</a>`;
  assert.equal(InstagramDiscoveryService.parsePhoneFromHtml(idOnlyHtml), undefined);
});

test('D. Instagram extraction supports attribute-order-independent rel=me, JSON-escaped hydration links, and preserves SPA unverified safety', () => {
  const modernHtml = `
    <html>
      <head>
        <link href="https://www.instagram.com/modern_b2b_hq/" rel="me" />
      </head>
      <body>
        <script id="__NEXT_DATA__" type="application/json">
          {"socials":{"instagram":"https:\\/\\/www.instagram.com\\/hydration_backup\\/"}}
        </script>
      </body>
    </html>
  `;
  const candidates = InstagramDiscoveryService.extractInstagramCandidatesFromHtml(modernHtml);
  assert.equal(candidates[0]?.username, 'modern_b2b_hq');
  assert.equal(candidates[0]?.sourceKind, 'rel-me');
  assert.ok(candidates.some((c) => c.username === 'hydration_backup'));
});

test('E. Contact subpage extraction handles # fragments, multi-line Contact Person labels, and rejects homepage root as contact_page_url', () => {
  const htmlWithHashLinks = `
    <html>
      <head>
        <link rel="preload" as="font" href="/assets/contact/brand.woff2" />
      </head>
      <body>
        <footer>
          <a href="/legal#privacy-policy">Privacy</a>
          <a href="/es/about">Spanish About</a>
          <a href="/apps/categories/contacts">App Directory Contacts</a>
          <a href="/about/offices/">Offices</a>
          <a href="/contact-us">Contact</a>
        </footer>
        <div>
          <h3>Chief Executive Officer</h3>
          <p>Marcus Sterling</p>
        </div>
      </body>
    </html>
  `;
  const sublinks = InstagramDiscoveryService.extractContactSubpageLinks(htmlWithHashLinks, 'https://buffer.com/');
  assert.ok(sublinks.includes('https://buffer.com/contact-us'));
  assert.ok(sublinks.includes('https://buffer.com/legal'));
  assert.ok(sublinks.includes('https://buffer.com/about/offices/'));
  assert.ok(!sublinks.some((u) => u.includes('.woff2')), 'Preloaded font assets must not be queued as contact subpages');
  assert.ok(!sublinks.some((u) => u.includes('/apps/categories/contacts')), 'App category listings should be skipped');
  assert.ok(!sublinks.some((u) => u.includes('/es/about')), 'Foreign localized clone should be skipped for English root');

  const person = InstagramDiscoveryService.parseContactPersonFromHtml(htmlWithHashLinks, 'Buffer');
  assert.equal(person, 'Marcus Sterling');

  assert.equal(isGenuineContactPageUrl('https://buffer.com/'), false);
  assert.equal(isGenuineContactPageUrl('https://news.microsoft.com/exec/satya-nadella/'), false);
  assert.equal(isGenuineContactPageUrl('https://zapier.com/apps/categories/contacts'), false);
  assert.equal(isGenuineContactPageUrl('https://buffer.com/legal'), true);
  assert.equal(isGenuineContactPageUrl('https://www.bain.com/about/offices/'), true);
});

test('F. Strict contact_verification_status never reports Available when email, phone, contact_person, and contact_page_url are NULL', () => {
  assert.equal(
    hasVerifiedContactEvidence({
      businessEmail: null,
      businessPhone: null,
      contactPerson: null,
      contactPageUrl: null
    }),
    false
  );

  // Homepage-only lead must NOT be marked Available
  const normalizedWebsiteOnly = normalizeLeadRecord({
    id: 'lead-website-only',
    fullName: 'Sheryl Sandberg',
    profileUrl: 'https://www.wikidata.org/wiki/Q234653',
    businessWebsite: 'https://37signals.com',
    instagramUsername: 'example_ig',
    contact_verification_status: 'Available' // stale false positive from legacy DB row
  });
  assert.equal(normalizedWebsiteOnly.contactVerificationStatus, 'Not listed');
  assert.equal(normalizedWebsiteOnly.contactPageUrl, undefined);

  // Merge enrichment with only website and failed/empty contact channels must not report Available
  const baseLead: import('../src/types').RawLead = {
    fullName: 'Test Entity',
    headline: 'Entrepreneur',
    currentJobTitle: 'Founder',
    companyName: 'Test Co',
    location: 'United States',
    profileUrl: 'https://www.wikidata.org/wiki/Q999999'
  };
  const mergedNoContact = mergeEnrichmentIntoLead(
    baseLead,
    {
      businessWebsite: 'https://37signals.com',
      instagramVerificationStatus: 'Not Found',
      instagramVerificationEvidence: 'No contact links found',
      instagramDiscoverySource: 'Official Business Website Inspection',
      instagramLastCheckedAt: '2026-11-14T00:00:00.000Z',
      contactVerificationStatus: 'Not found'
    }
  );
  assert.equal(mergedNoContact.contactVerificationStatus, 'Not found');

  // DB payload builder rejects social URLs from business_website and sets strict contact_verification_status
  const dbPayload = buildEnrichmentUpdatePayload({
    businessWebsite: 'https://www.facebook.com',
    instagramUsername: 'sherylsandberg',
    discoveredEmail: '',
    discoveredPhone: '',
    contactPerson: '',
    contactPageUrl: 'https://37signals.com/'
  });
  assert.equal(dbPayload.business_website, undefined);
  assert.equal(dbPayload.contact_page_url, undefined);
  assert.equal(dbPayload.contact_verification_status, 'Not listed');

  // With verified email/phone, status IS Available
  const dbPayloadAvailable = buildEnrichmentUpdatePayload({
    businessWebsite: 'https://buffer.com/',
    discoveredEmail: 'hello@buffer.com',
    contactPageUrl: 'https://buffer.com/legal'
  });
  assert.equal(dbPayloadAvailable.business_website, 'https://buffer.com/');
  assert.equal(dbPayloadAvailable.contact_page_url, 'https://buffer.com/legal');
  assert.equal(dbPayloadAvailable.contact_verification_status, 'Available');
});
