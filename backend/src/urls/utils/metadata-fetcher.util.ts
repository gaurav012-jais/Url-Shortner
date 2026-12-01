import { lookup } from 'dns/promises';
import * as http from 'http';
import * as https from 'https';
import * as net from 'net';

/**
 * Checks if an IP address belongs to private, loopback, link-local, carrier-grade NAT,
 * multicast, NAT64, or reserved internal ranges.
 */
export function isPrivateIp(ip: string): boolean {
  let cleanIp = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');

  // Strip zone index if present (e.g. fe80::1%eth0)
  const zoneIdx = cleanIp.indexOf('%');
  if (zoneIdx !== -1) {
    cleanIp = cleanIp.slice(0, zoneIdx);
  }

  // Handle IPv4-mapped IPv6 dotted (::ffff:127.0.0.1) or full hex (0:0:0:0:0:ffff:7f00:1 / ::ffff:7f00:1)
  if (cleanIp.startsWith('::ffff:')) {
    const tail = cleanIp.substring(7);
    if (net.isIPv4(tail)) {
      cleanIp = tail;
    } else {
      const hexParts = tail.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          cleanIp = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
      }
    }
  }

  // IPv4 Checks
  const ipv4Match = cleanIp.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const parts = ipv4Match.slice(1).map(Number);
    if (parts.some((n) => n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // Current network 0.0.0.0/8
    if (a === 10) return true; // Private 10.0.0.0/8
    if (a === 127) return true; // Loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // Private 172.16.0.0/12
    if (a === 192 && b === 168) return true; // Private 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // Carrier-grade NAT 100.64.0.0/10
    if (a >= 224) return true; // Multicast & Reserved
    return false;
  }

  // IPv6 Checks
  if (net.isIPv6(cleanIp)) {
    if (cleanIp === '::1' || cleanIp === '::' || cleanIp === '0:0:0:0:0:0:0:1') return true;
    if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true; // Unique Local Address fc00::/7
    if (/^fe[89ab]/.test(cleanIp)) return true; // Link-local fe80::/10
    if (cleanIp.startsWith('ff')) return true; // Multicast ff00::/8
    if (cleanIp.startsWith('64:ff9b:') || cleanIp.startsWith('::ffff:')) return true; // NAT64 / mapped
    return false;
  }

  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);

export function isBlockedHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (BLOCKED_HOSTNAMES.has(clean)) return true;
  if (
    clean.endsWith('.local') ||
    clean.endsWith('.internal') ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.onion')
  ) {
    return true;
  }
  return isPrivateIp(clean);
}

interface ResolvedTarget {
  address: string;
  family: 4 | 6;
}

/**
 * Resolves DNS once and ensures EVERY returned IP is public, returning a pinned IP
 * to prevent DNS rebinding (TOCTOU) between validation and socket connect.
 */
async function resolveAndValidateUrl(urlStr: string): Promise<ResolvedTarget | null> {
  try {
    const parsed = new URL(urlStr);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;

    const cleanHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (isBlockedHostname(cleanHost)) return null;

    const ipFamily = net.isIP(cleanHost);
    if (ipFamily === 4 || ipFamily === 6) {
      if (isPrivateIp(cleanHost)) return null;
      return { address: cleanHost, family: ipFamily };
    }

    const addresses = await lookup(cleanHost, { all: true });
    if (!addresses || addresses.length === 0) return null;

    for (const record of addresses) {
      if (isPrivateIp(record.address)) {
        return null;
      }
    }

    const first = addresses[0];
    return {
      address: first.address,
      family: first.family === 6 ? 6 : 4,
    };
  } catch {
    return null;
  }
}

interface PinnedFetchResult {
  status: number;
  location?: string;
  body: string;
}

/**
 * Performs an HTTP(S) GET pinned to the already-verified IP address with strict timeout and byte cap.
 */
function fetchWithPinnedIp(
  urlStr: string,
  pinned: ResolvedTarget,
  maxBytes = 256 * 1024,
  timeoutMs = 2500,
): Promise<PinnedFetchResult> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'https:' ? https : http;

    const req = transport.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
        },
        lookup: (_hostname, _options, callback) => {
          callback(null, pinned.address, pinned.family);
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        const locationHeader = res.headers.location;
        const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;

        if ([301, 302, 303, 307, 308].includes(status)) {
          res.resume();
          resolve({ status, location, body: '' });
          return;
        }

        if (status < 200 || status >= 300) {
          res.resume();
          resolve({ status, body: '' });
          return;
        }

        const chunks: Buffer[] = [];
        let bytesRead = 0;

        res.on('data', (chunk: Buffer) => {
          bytesRead += chunk.length;
          if (bytesRead <= maxBytes) {
            chunks.push(chunk);
          } else {
            const overflow = bytesRead - maxBytes;
            const sliceLen = chunk.length - overflow;
            if (sliceLen > 0) chunks.push(chunk.subarray(0, sliceLen));
            res.destroy();
          }
        });

        res.on('end', () => {
          resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
        });

        res.on('close', () => {
          resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
        });

        res.on('error', () => {
          resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Metadata fetch timeout'));
    });

    req.on('error', (err) => reject(err));
    req.end();
  });
}

export async function fetchUrlMetadata(
  targetUrl: string,
): Promise<{ title: string | null; favicon: string | null }> {
  let currentUrl = targetUrl;
  let hops = 0;
  const maxHops = 3;

  try {
    while (hops <= maxHops) {
      const pinned = await resolveAndValidateUrl(currentUrl);
      if (!pinned) {
        return { title: null, favicon: null };
      }

      const response = await fetchWithPinnedIp(currentUrl, pinned, 256 * 1024, 2500);

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (!response.location) break;
        currentUrl = new URL(response.location, currentUrl).toString();
        hops++;
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        return { title: null, favicon: null };
      }

      const html = response.body;

      // Extract title
      let title: string | null = null;
      const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (titleMatch && titleMatch[1]) {
        title = titleMatch[1].trim().substring(0, 255);
      }

      // Extract favicon (strictly HTTP/HTTPS only — blocks javascript:/data: XSS payloads)
      let favicon: string | null = null;
      const faviconMatch =
        html.match(/<link[^>]*rel=["'](?:shortcut )?icon["'][^>]*href=["']([^"']+)["']/i) ||
        html.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["'](?:shortcut )?icon["']/i);

      if (faviconMatch && faviconMatch[1]) {
        const iconPath = faviconMatch[1].trim();
        try {
          const parsedIcon = new URL(iconPath, currentUrl);
          if (['http:', 'https:'].includes(parsedIcon.protocol)) {
            favicon = parsedIcon.toString();
          }
        } catch {
          favicon = null;
        }
      } else {
        try {
          const parsed = new URL(currentUrl);
          favicon = `${parsed.origin}/favicon.ico`;
        } catch {
          favicon = null;
        }
      }

      return { title, favicon };
    }

    return { title: null, favicon: null };
  } catch {
    try {
      const parsed = new URL(targetUrl);
      if (!isBlockedHostname(parsed.hostname)) {
        return {
          title: parsed.hostname,
          favicon: `${parsed.origin}/favicon.ico`,
        };
      }
      return { title: null, favicon: null };
    } catch {
      return { title: null, favicon: null };
    }
  }
}
