// Network access policy for loopback, RFC1918 private LAN, and Tailscale (CGNAT 100.64.0.0/10 & MagicDNS).
import net from 'node:net';
import os from 'node:os';
import type { RequestHandler } from 'express';
import {
  classifyLocalOrTailscaleIpv4,
  parseIpv4Octets,
  stripIpBracketsAndZone
} from '../../src/utils/parsers/ipAndUrlGuards';

export { classifyLocalOrTailscaleIpv4, parseIpv4Octets };

export function isAllowedClientIp(rawAddr: string): boolean {
  const clean = stripIpBracketsAndZone(rawAddr);
  if (!clean) return false;
  if (classifyLocalOrTailscaleIpv4(clean) !== null) {
    return true;
  }
  if (net.isIP(clean) === 6) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') return true;
    // Unique Local IPv6 (fc00::/7, including Tailscale fd7a:115c:a1e0::/48)
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    // Link-local IPv6 (fe80::/10)
    if (
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb')
    ) {
      return true;
    }
  }
  return false;
}

function isValidHostLabelText(host: string): boolean {
  if (!host || host.length > 253) return false;
  for (let i = 0; i < host.length; i++) {
    const code = host.charCodeAt(i);
    if (code <= 32 || code === 127 || host[i] === '@' || host[i] === '/' || host[i] === '\\') {
      return false;
    }
  }
  return true;
}

export function extractHostFromHeader(hostHeader: string): string {
  const trimmed = String(hostHeader || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx === -1) return '';
    const remainder = trimmed.slice(closeIdx + 1);
    if (remainder !== '' && !remainder.startsWith(':')) return '';
    return trimmed.slice(1, closeIdx);
  }
  const firstColon = trimmed.indexOf(':');
  if (firstColon === -1) return trimmed;
  if (trimmed.indexOf(':', firstColon + 1) !== -1) return '';
  return trimmed.slice(0, firstColon);
}

export function isAllowedNetworkHostName(
  rawHostName: string,
  localHostname: string = os.hostname()
): boolean {
  const clean = stripIpBracketsAndZone(rawHostName).toLowerCase();
  if (!isValidHostLabelText(clean)) return false;
  if (clean === 'localhost') return true;

  const ipKind = classifyLocalOrTailscaleIpv4(clean);
  if (ipKind === 'loopback' || ipKind === 'lan' || ipKind === 'tailscale') {
    return true;
  }
  if (ipKind === 'link-local') {
    return false;
  }

  if (net.isIP(clean) === 6) {
    const lower = clean.toLowerCase();
    if (lower === '::1' || lower === '0:0:0:0:0:0:0:1') return true;
    // Allow Tailscale/ULA IPv6 Host/Origin headers, but reject link-local fe80::/10 in Host headers.
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    return false;
  }

  const cleanLocalHost = localHostname.trim().toLowerCase();
  if (cleanLocalHost && (clean === cleanLocalHost || clean === `${cleanLocalHost}.local`)) {
    return true;
  }
  // Tailscale MagicDNS hostnames (*.ts.net)
  if (clean.endsWith('.ts.net') && clean.length > 7 && !clean.startsWith('.') && !clean.includes('..')) {
    return true;
  }
  // AI Studio / Cloud Run preview proxy hostnames (*.run.app)
  if (clean.endsWith('.run.app') && clean.length > 8 && !clean.startsWith('.') && !clean.includes('..')) {
    return true;
  }
  return false;
}

export function isAllowedHostHeader(
  hostHeader: string,
  localHostname: string = os.hostname()
): boolean {
  const hostName = extractHostFromHeader(hostHeader);
  if (!hostName) return false;
  return isAllowedNetworkHostName(hostName, localHostname);
}

export function isAllowedOriginHeader(
  originHeader: string,
  localHostname: string = os.hostname()
): boolean {
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host =
      parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
        ? parsed.hostname.slice(1, -1)
        : parsed.hostname;
    return isAllowedNetworkHostName(host, localHostname);
  } catch {
    return false;
  }
}

export function createNetworkAccessMiddleware(
  localHostname: string = os.hostname()
): RequestHandler {
  return (req, res, next) => {
    const hostHeader = String(req.headers.host || '');
    const hostName = extractHostFromHeader(hostHeader).toLowerCase();
    const isCloudRunHost =
      isValidHostLabelText(hostName) &&
      hostName.endsWith('.run.app') &&
      hostName.length > 8 &&
      !hostName.startsWith('.') &&
      !hostName.includes('..');
    const remoteAddr = req.socket?.remoteAddress || '';
    if (!isCloudRunHost && remoteAddr && !isAllowedClientIp(remoteAddr)) {
      res.status(403).json({
        error: 'External connection blocked: only loopback, private LAN, and Tailscale clients are permitted.'
      });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');

    // Reject DNS-rebinding requests whose Host header is not loopback, LAN/Tailscale IP, local hostname, *.ts.net, or *.run.app.
    if (!isAllowedHostHeader(hostHeader, localHostname)) {
      res.status(403).json({
        error: 'Request blocked: Host header is not an allowed loopback, LAN, or Tailscale host.'
      });
      return;
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
      const origin = req.headers.origin;
      if (origin !== undefined) {
        if (typeof origin !== 'string' || !isAllowedOriginHeader(origin, localHostname)) {
          res.status(403).json({
            error: 'Cross-origin request blocked by network security policy.'
          });
          return;
        }
      }
    }
    next();
  };
}

export function listReachableNetworkUrls(
  port: number,
  bindHost: string
): {
  loopbackUrl: string;
  lanUrls: string[];
  tailscaleUrls: string[];
} {
  const loopbackUrl = `http://localhost:${port}`;
  const lanUrls: string[] = [];
  const tailscaleUrls: string[] = [];

  const trimmedHost = bindHost.trim();
  const isWildcard = trimmedHost === '0.0.0.0' || trimmedHost === '::';

  if (!isWildcard) {
    const kind = classifyLocalOrTailscaleIpv4(trimmedHost);
    if (kind === 'lan') lanUrls.push(`http://${trimmedHost}:${port}`);
    else if (kind === 'tailscale') tailscaleUrls.push(`http://${trimmedHost}:${port}`);
    return { loopbackUrl, lanUrls, tailscaleUrls };
  }

  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal || entry.family !== 'IPv4') continue;
      const kind = classifyLocalOrTailscaleIpv4(entry.address);
      if (kind === 'lan') {
        lanUrls.push(`http://${entry.address}:${port}`);
      } else if (kind === 'tailscale') {
        tailscaleUrls.push(`http://${entry.address}:${port}`);
      }
    }
  }

  lanUrls.sort();
  tailscaleUrls.sort();
  return { loopbackUrl, lanUrls, tailscaleUrls };
}
