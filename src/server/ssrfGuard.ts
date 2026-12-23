/**
 * SSRF Protection Utility for Web Crawling and Enrichment
 *
 * Prevents requests to:
 * - Loopback addresses (127.0.0.0/8, ::1)
 * - Private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
 * - Link-local & cloud metadata endpoints (169.254.0.0/16, metadata.google.internal)
 * - Localhost and internal development domain patterns (*.local, *.internal, *.localhost)
 * - Non-HTTP/HTTPS protocols (file:, ftp:, gopher:, data:, javascript:)
 */

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
  'metadata.google.internal',
  '169.254.169.254'
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.onion',
  '.i2p',
  '.bit',
  '.crypto'
];

/**
 * Checks whether an IP address belongs to private, loopback, or link-local ranges.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = ip.replace(/^\[|\]$/g, '').trim();

  // IPv4 checks
  const ipv4Match = cleanIp.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octet1 = parseInt(ipv4Match[1], 10);
    const octet2 = parseInt(ipv4Match[2], 10);

    if (octet1 === 127) return true; // 127.0.0.0/8 Loopback
    if (octet1 === 10) return true;  // 10.0.0.0/8 Private
    if (octet1 === 0) return true;   // 0.0.0.0/8 Broadcast / Current
    if (octet1 === 169 && octet2 === 254) return true; // 169.254.0.0/16 Link-local / Cloud metadata
    if (octet1 === 192 && octet2 === 168) return true; // 192.168.0.0/16 Private
    if (octet1 === 172 && octet2 >= 16 && octet2 <= 31) return true; // 172.16.0.0/12 Private
    if (octet1 === 100 && octet2 >= 64 && octet2 <= 127) return true; // 100.64.0.0/10 Carrier-grade NAT
    if (octet1 >= 224) return true; // Multicast / Reserved
  }

  // IPv6 checks
  const lowerIp = cleanIp.toLowerCase();
  if (
    lowerIp === '::1' ||
    lowerIp === '::' ||
    lowerIp.startsWith('fc00:') ||
    lowerIp.startsWith('fd') ||
    lowerIp.startsWith('fe80:')
  ) {
    return true;
  }

  return false;
}

/**
 * Validates a target URL against SSRF vulnerabilities before making any external HTTP request.
 */
export function isSafeUrlForCrawling(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();

  // Explicitly check for non-http/https protocols
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
      return false;
    }
  }

  try {
    const toParse = trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`;
    const parsed = new URL(toParse);
    
    // Only HTTP and HTTPS are permitted
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }

    const hostname = parsed.hostname.toLowerCase();

    // Check blocked exact hostnames
    if (BLOCKED_HOSTNAMES.has(hostname)) {
      return false;
    }

    // Check blocked domain suffixes
    for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
      if (hostname.endsWith(suffix)) {
        return false;
      }
    }

    // Check IP addresses directly
    if (isPrivateOrReservedIp(hostname)) {
      return false;
    }

    // Check port numbers (only allow standard web ports 80, 443, 8080, 8443)
    if (parsed.port) {
      const portNum = parseInt(parsed.port, 10);
      if (![80, 443, 8080, 8443].includes(portNum)) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}
