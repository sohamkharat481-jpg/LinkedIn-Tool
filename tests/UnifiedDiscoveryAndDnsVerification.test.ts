import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  isValidEmailSyntax,
  verifyBusinessEmail,
  verifyBusinessPhone
} from '../src/server/dnsVerificationService';
import { apiRouter } from '../src/server/apiHandler';
import { createSignedTestToken } from '../src/server/serverAuthService';
import { exportLeadsToCsv } from '../src/services/sheetsExport';
import type { LeadRecord } from '../src/types';

test('DnsVerificationService - Email syntax validation', () => {
  // Valid emails
  assert.equal(isValidEmailSyntax('hello@company.com'), true);
  assert.equal(isValidEmailSyntax('john.doe+tag@sub.domain.org'), true);
  assert.equal(isValidEmailSyntax('sales@acme-corp.co.uk'), true);

  // Invalid emails
  assert.equal(isValidEmailSyntax(''), false);
  assert.equal(isValidEmailSyntax('invalid-email'), false);
  assert.equal(isValidEmailSyntax('@domain.com'), false);
  assert.equal(isValidEmailSyntax('hello@'), false);
  assert.equal(isValidEmailSyntax('spaces in@address.com'), false);
});

test('DnsVerificationService - Placeholder domain rejection', async () => {
  const placeholderRes = await verifyBusinessEmail('user@example.com');
  assert.equal(placeholderRes.status, 'NOT_FOUND');
  assert.equal(placeholderRes.explanation?.includes('placeholder'), true);
});

test('DnsVerificationService - Nonexistent domain MX resolution', async () => {
  const result = await verifyBusinessEmail('admin@nonexistent-domain-xyz-123456789.org');
  assert.equal(result.status, 'FOUND_NOT_VERIFIED');
  assert.equal(result.hasMxRecords, false);
});

test('DnsVerificationService - Real domain MX resolution (e.g. google.com)', async () => {
  const result = await verifyBusinessEmail('support@google.com');
  assert.ok(['VERIFIED', 'FOUND_NOT_VERIFIED', 'LOOKUP_FAILED'].includes(result.status));
});

test('DnsVerificationService - Phone normalization and validation', () => {
  // Valid US numbers
  const usRes = verifyBusinessPhone('(415) 555-2671', 'United States');
  assert.equal(usRes.status, 'VERIFIED');
  assert.equal(usRes.normalizedE164, '+14155552671');

  // Valid UK numbers
  const ukRes = verifyBusinessPhone('+44 20 7946 0991', 'United Kingdom');
  assert.equal(ukRes.status, 'VERIFIED');
  assert.equal(ukRes.normalizedE164, '+442079460991');

  // Valid India numbers
  const inRes = verifyBusinessPhone('+919876543210', 'India');
  assert.equal(inRes.status, 'VERIFIED');
  assert.equal(inRes.normalizedE164, '+919876543210');

  // Invalid / too short numbers
  const invalidRes = verifyBusinessPhone('123', 'United States');
  assert.equal(invalidRes.status, 'LOOKUP_FAILED');

  // Empty string
  const emptyRes = verifyBusinessPhone('');
  assert.equal(emptyRes.status, 'NOT_FOUND');
});

test('CSV Export utility exports all required multi-platform columns properly escaped', () => {
  const mockLeads: LeadRecord[] = [
    {
      id: 'lead-csv-1',
      organizationId: 'org-1',
      workspaceId: 'ws-1',
      clientId: 'client-1',
      fullName: 'Jane "CEO" Doe',
      currentJobTitle: 'Founder & CEO',
      companyName: 'Acme Technologies, Inc.',
      linkedInProfileUrl: 'https://www.linkedin.com/in/janedoe',
      businessEmail: 'jane@acmetechnologies.com',
      businessPhone: '+14155552671',
      businessWebsite: 'https://acmetechnologies.com',
      location: 'San Francisco, United States',
      instagramUsername: 'acmetech',
      instagramProfileUrl: 'https://instagram.com/acmetech',
      instagramSourceUrl: 'https://acmetechnologies.com',
      emailVerificationStatus: 'VERIFIED',
      phoneVerificationStatus: 'VERIFIED',
      websiteVerificationStatus: 'VERIFIED',
      dateAdded: new Date().toISOString(),
      status: 'Not Contacted'
    } as any
  ];

  const csv = exportLeadsToCsv('Acme Client', mockLeads);
  assert.ok(csv);
  assert.ok(csv.includes('Full Name'));
  assert.ok(csv.includes('Job Title'));
  assert.ok(csv.includes('Company Name'));
  assert.ok(csv.includes('LinkedIn Profile URL'));
  assert.ok(csv.includes('Business Email'));
  assert.ok(csv.includes('Business Phone'));
  assert.ok(csv.includes('Verification Status'));

  // Ensure CSV quotes escaping handles embedded quotes and commas
  assert.ok(csv.includes('"Jane ""CEO"" Doe"'));
  assert.ok(csv.includes('"Acme Technologies, Inc."'));
});
