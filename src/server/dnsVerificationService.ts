import dns from 'node:dns/promises';
import { FieldVerificationStatus } from '../types';

export interface EmailVerificationDetail {
  status: FieldVerificationStatus;
  isValidSyntax: boolean;
  hasMxRecords: boolean;
  mxHosts?: string[];
  isDisposableOrPlaceholder: boolean;
  isFreeMail: boolean;
  matchesCompanyDomain: boolean;
  explanation: string;
}

export interface PhoneVerificationDetail {
  status: FieldVerificationStatus;
  isValidFormat: boolean;
  normalizedE164?: string;
  countryCode?: string;
  explanation: string;
}

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'icloud.com',
  'aol.com',
  'mail.com',
  'zoho.com',
  'protonmail.com',
  'proton.me',
  'gmx.com',
  'yandex.com'
]);

const PLACEHOLDER_DOMAINS = new Set([
  'example.com',
  'domain.com',
  'company.com',
  'website.com',
  'test.com',
  'sentry.io',
  'wixpress.com'
]);

// In-memory DNS MX cache to avoid hammering DNS servers for identical domains
const mxCache = new Map<string, { hasMx: boolean; hosts: string[]; expiresAt: number }>();
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Validates syntax of an email address according to RFC 5322 basics.
 */
export function isValidEmailSyntax(email: string): boolean {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (trimmed.length > 254 || trimmed.length < 5) return false;
  // RFC 5322 compatible regex
  const regex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
  return regex.test(trimmed);
}

/**
 * Resolves MX records for a domain with timeout and caching.
 */
export async function checkDomainMxRecords(domain: string, timeoutMs = 2500): Promise<{ hasMx: boolean; hosts: string[]; error?: string }> {
  const cleanDomain = domain.toLowerCase().trim();
  if (!cleanDomain || cleanDomain.includes(' ') || !cleanDomain.includes('.')) {
    return { hasMx: false, hosts: [] };
  }

  // Check cache
  const cached = mxCache.get(cleanDomain);
  if (cached && cached.expiresAt > Date.now()) {
    return { hasMx: cached.hasMx, hosts: cached.hosts };
  }

  try {
    const mxPromise = dns.resolveMx(cleanDomain);
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('DNS query timed out')), timeoutMs)
    );

    const records = await Promise.race([mxPromise, timeoutPromise]);
    const hosts = Array.isArray(records)
      ? records.map((r) => r.exchange).filter(Boolean)
      : [];
    const hasMx = hosts.length > 0;

    mxCache.set(cleanDomain, { hasMx, hosts, expiresAt: Date.now() + CACHE_TTL_MS });
    return { hasMx, hosts };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    const code = err?.code;

    // In DNS, if domain has no MX record but has an A record, mail can fall back to the A record (RFC 5321)
    if (code === 'ENODATA' || code === 'ENOTFOUND') {
      try {
        const aRecords = await dns.resolve4(cleanDomain).catch(() => []);
        if (aRecords && aRecords.length > 0) {
          mxCache.set(cleanDomain, { hasMx: true, hosts: [cleanDomain], expiresAt: Date.now() + CACHE_TTL_MS });
          return { hasMx: true, hosts: [cleanDomain] };
        }
      } catch {
        // ignore
      }
      return { hasMx: false, hosts: [], error: 'No MX or mailhost DNS records found.' };
    }

    return { hasMx: false, hosts: [], error: errMsg };
  }
}

/**
 * Performs complete B2B email verification:
 * - Syntax check
 * - Placeholder / disposable check
 * - Corporate domain matching
 * - Live DNS MX record probe
 */
export async function verifyBusinessEmail(
  email?: string,
  businessWebsiteUrl?: string
): Promise<EmailVerificationDetail> {
  if (!email || !email.trim()) {
    return {
      status: 'NOT_FOUND',
      isValidSyntax: false,
      hasMxRecords: false,
      isDisposableOrPlaceholder: false,
      isFreeMail: false,
      matchesCompanyDomain: false,
      explanation: 'No email address listed or discovered.'
    };
  }

  const cleanEmail = email.trim().toLowerCase();
  const isValidSyntax = isValidEmailSyntax(cleanEmail);

  if (!isValidSyntax) {
    return {
      status: 'LOOKUP_FAILED',
      isValidSyntax: false,
      hasMxRecords: false,
      isDisposableOrPlaceholder: false,
      isFreeMail: false,
      matchesCompanyDomain: false,
      explanation: 'Email address has invalid syntax.'
    };
  }

  const emailDomain = cleanEmail.split('@')[1] || '';
  const isFreeMail = FREE_EMAIL_DOMAINS.has(emailDomain);
  const isDisposableOrPlaceholder = PLACEHOLDER_DOMAINS.has(emailDomain);

  if (isDisposableOrPlaceholder) {
    return {
      status: 'NOT_FOUND',
      isValidSyntax: true,
      hasMxRecords: false,
      isDisposableOrPlaceholder: true,
      isFreeMail: false,
      matchesCompanyDomain: false,
      explanation: 'Email domain is a known placeholder/test domain.'
    };
  }

  let matchesCompanyDomain = false;
  if (businessWebsiteUrl) {
    try {
      const url = new URL(businessWebsiteUrl.startsWith('http') ? businessWebsiteUrl : `https://${businessWebsiteUrl}`);
      const websiteHost = url.hostname.toLowerCase().replace(/^www\./, '');
      matchesCompanyDomain = emailDomain === websiteHost || websiteHost.endsWith(`.${emailDomain}`) || emailDomain.endsWith(`.${websiteHost}`);
    } catch {
      matchesCompanyDomain = false;
    }
  }

  // Live DNS MX check
  const mxResult = await checkDomainMxRecords(emailDomain);

  if (mxResult.hasMx) {
    if (matchesCompanyDomain && !isFreeMail) {
      return {
        status: 'VERIFIED',
        isValidSyntax: true,
        hasMxRecords: true,
        mxHosts: mxResult.hosts,
        isDisposableOrPlaceholder: false,
        isFreeMail: false,
        matchesCompanyDomain: true,
        explanation: `Verified corporate domain matching website with live mail server MX (${mxResult.hosts[0] || 'active'}).`
      };
    }

    if (isFreeMail) {
      return {
        status: 'FOUND_NOT_VERIFIED',
        isValidSyntax: true,
        hasMxRecords: true,
        mxHosts: mxResult.hosts,
        isDisposableOrPlaceholder: false,
        isFreeMail: true,
        matchesCompanyDomain: false,
        explanation: 'Valid public mail provider (e.g. Gmail/Yahoo), but not a dedicated custom corporate domain.'
      };
    }

    return {
      status: 'VERIFIED',
      isValidSyntax: true,
      hasMxRecords: true,
      mxHosts: mxResult.hosts,
      isDisposableOrPlaceholder: false,
      isFreeMail: false,
      matchesCompanyDomain: false,
      explanation: `Valid domain with active MX mail exchangers (${mxResult.hosts[0] || 'active'}).`
    };
  }

  if (mxResult.error && mxResult.error.includes('timed out')) {
    return {
      status: 'LOOKUP_FAILED',
      isValidSyntax: true,
      hasMxRecords: false,
      isDisposableOrPlaceholder: false,
      isFreeMail,
      matchesCompanyDomain,
      explanation: 'DNS MX server query timed out.'
    };
  }

  return {
    status: 'FOUND_NOT_VERIFIED',
    isValidSyntax: true,
    hasMxRecords: false,
    isDisposableOrPlaceholder: false,
    isFreeMail,
    matchesCompanyDomain,
    explanation: 'Email found on web source, but DNS MX resolution returned no active mail exchangers.'
  };
}

/**
 * Normalizes phone numbers to international standard and verifies formatting.
 * Strictly avoids claiming carrier or HLR verification without a carrier partner.
 */
export function verifyBusinessPhone(
  phone?: string,
  countryHint?: string
): PhoneVerificationDetail {
  if (!phone || !phone.trim()) {
    return {
      status: 'NOT_FOUND',
      isValidFormat: false,
      explanation: 'No phone number listed or discovered.'
    };
  }

  const raw = phone.trim();
  // Strip non-digit chars except leading plus
  const hasPlus = raw.startsWith('+');
  const digits = raw.replace(/\D/g, '');

  // Must have at least 7 digits (local minimum) and at most 15 digits (ITU-T E.164 maximum)
  if (digits.length < 7 || digits.length > 15) {
    return {
      status: 'LOOKUP_FAILED',
      isValidFormat: false,
      explanation: 'Phone number has invalid length (must contain 7 to 15 digits).'
    };
  }

  // Common country prefixes
  let countryCode: string | undefined;
  if (hasPlus) {
    if (digits.startsWith('1') && digits.length === 11) countryCode = '+1 (US/CA)';
    else if (digits.startsWith('44')) countryCode = '+44 (UK)';
    else if (digits.startsWith('91')) countryCode = '+91 (IN)';
    else if (digits.startsWith('49')) countryCode = '+49 (DE)';
    else if (digits.startsWith('33')) countryCode = '+33 (FR)';
    else if (digits.startsWith('61')) countryCode = '+61 (AU)';
    else countryCode = `+${digits.slice(0, 3)}`;
  }

  // Format into clean E.164-style display
  const normalizedE164 = hasPlus ? `+${digits}` : digits.length === 10 && (!countryHint || countryHint.toLowerCase().includes('united states') || countryHint.toLowerCase().includes('us')) ? `+1${digits}` : digits;

  return {
    status: 'VERIFIED',
    isValidFormat: true,
    normalizedE164,
    countryCode,
    explanation: 'Valid standardized telecommunications number format. (Note: carrier routing not checked).'
  };
}
