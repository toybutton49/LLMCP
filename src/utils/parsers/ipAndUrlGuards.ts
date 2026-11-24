// Shared deterministic IPv4/IPv6 and public/private address classification (Zero Regex).
import { isAsciiDigit } from './textScanners';

export function stripIpBracketsAndZone(raw: string): string {
  let clean = String(raw || '').trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) {
    clean = clean.slice(0, zoneIdx);
  }
  return clean;
}

export function parseIpv4Octets(rawAddr: string): [number, number, number, number] | null {
  let addr = stripIpBracketsAndZone(rawAddr);
  if (addr.toLowerCase().startsWith('::ffff:')) {
    addr = addr.slice(7);
  }
  const parts = addr.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (part.length === 0 || part.length > 3) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    for (let i = 0; i < part.length; i++) {
      if (!isAsciiDigit(part[i])) return null;
    }
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    octets.push(val);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

export function classifyLocalOrTailscaleIpv4(
  rawAddr: string
): 'loopback' | 'lan' | 'tailscale' | 'link-local' | null {
  const octets = parseIpv4Octets(rawAddr);
  if (!octets) return null;
  const [a, b, c, d] = octets;
  // Cloud metadata endpoint (169.254.169.254) is never an allowed local host or client IP.
  if (a === 169 && b === 254 && c === 169 && d === 254) return null;
  if (a === 127) return 'loopback';
  // RFC 1918 private LAN ranges (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
  if (a === 10) return 'lan';
  if (a === 172 && b >= 16 && b <= 31) return 'lan';
  if (a === 192 && b === 168) return 'lan';
  // Link-local IPv4 (169.254.0.0/16) used by local container ingress (metadata IP already excluded above)
  if (a === 169 && b === 254) return 'link-local';
  // RFC 6598 CGNAT range used by Tailscale (100.64.0.0/10 -> 100.64.0.0 - 100.127.255.255)
  if (a === 100 && b >= 64 && b <= 127) return 'tailscale';
  return null;
}

export function isReservedOrPrivateIpv4Octets(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this" network
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + 255.255.255.255 broadcast
  return false;
}

function isValidHexGroup(group: string): boolean {
  if (group.length < 1 || group.length > 4) return false;
  for (let i = 0; i < group.length; i++) {
    const code = group.charCodeAt(i);
    const isHex =
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 70) ||
      (code >= 97 && code <= 102);
    if (!isHex) return false;
  }
  return true;
}

function parseHextetGroups(segment: string): number[] | null {
  if (!segment) return [];
  const parts = segment.split(':');
  const groups: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.includes('.')) {
      if (i !== parts.length - 1) return null;
      const ipv4 = parseIpv4Octets(part);
      if (!ipv4) return null;
      groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
    } else {
      if (!isValidHexGroup(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
  }
  return groups;
}

export function parseIpv6Hextets(rawAddr: string): number[] | null {
  const clean = stripIpBracketsAndZone(rawAddr).toLowerCase();
  if (!clean || !clean.includes(':')) return null;

  const firstDouble = clean.indexOf('::');
  if (firstDouble === -1) {
    const groups = parseHextetGroups(clean);
    return groups && groups.length === 8 ? groups : null;
  }

  if (clean.indexOf('::', firstDouble + 2) !== -1) return null;
  const leftRaw = clean.slice(0, firstDouble);
  const rightRaw = clean.slice(firstDouble + 2);
  if (leftRaw.includes('.')) return null;

  const left = parseHextetGroups(leftRaw);
  const right = parseHextetGroups(rightRaw);
  if (!left || !right) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function hextetPairToIpv4(hi: number, lo: number): [number, number, number, number] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

export function isReservedOrPrivateIpv6(rawAddr: string): boolean {
  const hextets = parseIpv6Hextets(rawAddr);
  if (!hextets) return false;

  const isZeroPrefix6 = hextets.slice(0, 6).every((h) => h === 0);
  const isAllZeroTop5 = hextets.slice(0, 5).every((h) => h === 0);

  // ::/128 unspecified or ::1/128 loopback or ::/96 IPv4-compatible
  if (isZeroPrefix6 && ((hextets[6] === 0 && hextets[7] <= 1) || hextets[6] !== 0 || hextets[7] !== 0)) {
    if (hextets[6] === 0 && hextets[7] <= 1) return true;
    return isReservedOrPrivateIpv4Octets(hextetPairToIpv4(hextets[6], hextets[7]));
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (isAllZeroTop5 && hextets[5] === 0xffff) {
    return isReservedOrPrivateIpv4Octets(hextetPairToIpv4(hextets[6], hextets[7]));
  }
  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
  if (hextets[0] === 0x0064 && hextets[1] === 0xff9b && (hextets[2] === 0 || hextets[2] === 1)) {
    return true;
  }
  // 100::/64 discard-only
  if (hextets[0] === 0x0100 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0) {
    return true;
  }
  // 2001:db8::/32 documentation
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) {
    return true;
  }
  // 2002::/16 6to4 encoding embedded IPv4 in hextets[1..2]
  if (hextets[0] === 0x2002) {
    return isReservedOrPrivateIpv4Octets(hextetPairToIpv4(hextets[1], hextets[2]));
  }
  // fc00::/7 Unique Local IPv6
  if ((hextets[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 Link-Local & fec0::/10 Deprecated Site-Local
  if ((hextets[0] & 0xffc0) === 0xfe80 || (hextets[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 Multicast
  if ((hextets[0] & 0xff00) === 0xff00) return true;

  return false;
}

export function isPublicIpAddress(rawAddr: string): boolean {
  const clean = stripIpBracketsAndZone(rawAddr);
  if (!clean) return false;
  const ipv4 = parseIpv4Octets(clean);
  if (ipv4) {
    return !isReservedOrPrivateIpv4Octets(ipv4);
  }
  const ipv6 = parseIpv6Hextets(clean);
  if (ipv6) {
    return !isReservedOrPrivateIpv6(clean);
  }
  return false;
}

function normalizeHostForCheck(rawHost: string): string {
  let clean = stripIpBracketsAndZone(rawHost).toLowerCase();
  while (clean.endsWith('.')) {
    clean = clean.slice(0, -1);
  }
  return clean;
}

function isNumericIpLiteralSegment(part: string): boolean {
  if (!part) return false;
  if (part.startsWith('0x')) {
    if (part.length <= 2) return false;
    for (let i = 2; i < part.length; i++) {
      const code = part.charCodeAt(i);
      const isHex = (code >= 48 && code <= 57) || (code >= 97 && code <= 102);
      if (!isHex) return false;
    }
    return true;
  }
  for (let i = 0; i < part.length; i++) {
    if (!isAsciiDigit(part[i])) return false;
  }
  return true;
}

export function isBlockedWebHostname(rawHost: string): boolean {
  const host = normalizeHostForCheck(rawHost);
  if (!host) return true;

  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'metadata' ||
    host === 'instance-data' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.arpa')
  ) {
    return true;
  }

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) {
    return isReservedOrPrivateIpv4Octets(ipv4);
  }

  // Integer / hex / octal / shorthand IPv4 notation (e.g., 2130706433, 0x7f000001, 0177.0.0.1, 127.1)
  if (!host.includes(':')) {
    const dotParts = host.split('.');
    if (dotParts.length >= 1 && dotParts.length <= 4 && dotParts.every(isNumericIpLiteralSegment)) {
      return true;
    }
  }

  if (host.includes(':')) {
    const ipv6 = parseIpv6Hextets(host);
    return ipv6 ? isReservedOrPrivateIpv6(host) : true;
  }

  return false;
}
