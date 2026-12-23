import dns from "node:dns/promises";
import net from "node:net";

export interface DnsLookupResult {
  address: string;
  family: number;
}

export type DnsResolver = (hostname: string) => Promise<DnsLookupResult[]>;

export class SecurityValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "SecurityValidationError";
    this.statusCode = statusCode;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

const BLOCKED_SUFFIXES = [".local", ".localhost", ".internal", ".home.arpa", ".lan", ".corp"];

function ipv4ToInt(ip: string): number {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    throw new SecurityValidationError("Invalid IPv4 address");
  }
  return ((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3];
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  const ranges: Array<[string, number]> = [
    ["0.0.0.0", 8],         // Current network
    ["10.0.0.0", 8],        // RFC1918
    ["100.64.0.0", 10],     // CGNAT RFC6598
    ["127.0.0.0", 8],       // Loopback
    ["169.254.0.0", 16],    // Link-local & cloud metadata (169.254.169.254)
    ["172.16.0.0", 12],     // RFC1918
    ["192.0.0.0", 24],      // IETF protocol assignments
    ["192.0.2.0", 24],      // TEST-NET-1
    ["192.88.99.0", 24],    // 6to4 relay
    ["192.168.0.0", 16],    // RFC1918
    ["198.18.0.0", 15],     // Benchmarking
    ["198.51.100.0", 24],   // TEST-NET-2
    ["203.0.113.0", 24],    // TEST-NET-3
    ["224.0.0.0", 4],       // Multicast
    ["240.0.0.0", 4],       // Reserved / Broadcast
  ];
  return ranges.some(([base, prefix]) => inCidr4(ipInt, base, prefix));
}

function parseIpv6Groups(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase().split("%")[0];
  if (!ip) return null;
  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        if (i !== tokens.length - 1 || net.isIP(tok) !== 4) return null;
        const p = tok.split(".").map(Number);
        out.push((p[0] << 8) | p[1], (p[2] << 8) | p[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(doubleColonParts[0]);
  const right = doubleColonParts.length === 2 ? parseSide(doubleColonParts[1]) : [];
  if (!left || !right) return null;

  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const g = parseIpv6Groups(rawIp);
  if (!g) return true;

  const isZero = (start: number, end: number) => {
    for (let i = start; i < end; i++) if (g[i] !== 0) return false;
    return true;
  };

  // ::/128 (Unspecified), ::1/128 (Loopback), ::/96 (IPv4-compatible, deprecated)
  if (isZero(0, 6)) return true;

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (isZero(0, 5) && g[5] === 0xffff) {
    return isPrivateOrReservedIpv4(groupsToIpv4(g[6], g[7]));
  }

  // ::ffff:0:0:0/96 (IPv4-translated)
  if (isZero(0, 4) && g[4] === 0xffff && g[5] === 0) return true;

  // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64)
  if (g[0] === 0x0064 && g[1] === 0xff9b && (isZero(2, 6) || g[2] === 0x0001)) return true;

  // 100::/64 (Discard-Only)
  if (g[0] === 0x0100 && isZero(1, 4)) return true;

  // 2001::/32 (Teredo), 2001:2::/48 (Benchmarking), 2001:10::/28 & 2001:20::/28 (ORCHID), 2001:db8::/32 (Docs)
  if (g[0] === 0x2001) {
    if (g[1] === 0x0000) return true;
    if (g[1] === 0x0002 && g[2] === 0x0000) return true;
    if ((g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020) return true;
    if (g[1] === 0x0db8) return true;
  }

  // 2002::/16 (6to4) - check embedded IPv4 address
  if (g[0] === 0x2002) {
    return isPrivateOrReservedIpv4(groupsToIpv4(g[1], g[2]));
  }

  // fc00::/7 (ULA), fe80::/10 (Link-local), fec0::/10 (Site-local), ff00::/8 (Multicast)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateOrReservedIpv4(ip);
  if (family === 6) return isPrivateOrReservedIpv6(ip);
  return true;
}

const defaultResolver: DnsResolver = async (hostname: string) => {
  return dns.lookup(hostname, { all: true, verbatim: true });
};

/**
 * Pre-flight SSRF guard for user-supplied and preset URLs.
 *
 * This check resolves DNS once and rejects hostnames that currently map to private
 * or reserved addresses. The later zkTLS fetch is performed by Primus proxyTLS,
 * which re-resolves the hostname independently. A DNS-rebinding attacker can
 * therefore return a public IP at check time and a private IP at fetch time.
 * Treat this as a best-effort filter, not an SSRF-proof guarantee.
 *
 * Preset hosts are pinned by hostname in the attest path, and they still go
 * through the same private/reserved IP check as custom URLs.
 */
export async function validatePublicHttpsUrl(
  rawUrl: string,
  resolver: DnsResolver = defaultResolver
): Promise<string> {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new SecurityValidationError("URL is required");
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 1024) {
    throw new SecurityValidationError("URL exceeds maximum length of 1024 characters");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SecurityValidationError("Invalid URL format");
  }

  if (parsed.protocol !== "https:") {
    throw new SecurityValidationError("Only HTTPS URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw new SecurityValidationError("Credentials in URL are not allowed");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new SecurityValidationError("Only default HTTPS port 443 is allowed");
  }

  const rawHost = parsed.hostname.toLowerCase();
  const unwrapped = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  const hostname = unwrapped.replace(/\.+$/, "");

  if (!hostname || hostname.length > 253) {
    throw new SecurityValidationError("Invalid hostname");
  }
  if (net.isIP(hostname) !== 0) {
    throw new SecurityValidationError("Direct IP literals are not allowed; use a public domain name");
  }
  if (BLOCKED_HOSTNAMES.has(hostname) || BLOCKED_SUFFIXES.some((s) => hostname.endsWith(s))) {
    throw new SecurityValidationError("Private or internal hostnames are not allowed");
  }
  if (!hostname.includes(".")) {
    throw new SecurityValidationError("Hostname must be a fully qualified public domain");
  }

  let addresses: DnsLookupResult[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new SecurityValidationError("Failed to resolve target hostname");
  }

  if (!addresses || addresses.length === 0) {
    throw new SecurityValidationError("Target hostname did not resolve to any IP address");
  }

  for (const entry of addresses) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new SecurityValidationError("Target hostname resolves to a private or reserved IP range");
    }
  }

  return parsed.toString();
}

const JSONPATH_RE = /^\$(\.[a-zA-Z0-9_-]{1,64}|\[\d{1,6}\]|\['[^'\\]{1,64}'\]|\["[^"\\]{1,64}"\]){1,16}$/;

export function validateJsonPath(rawPath: string): string {
  if (!rawPath || typeof rawPath !== "string") {
    throw new SecurityValidationError("JSONPath is required");
  }
  const trimmed = rawPath.trim();
  if (trimmed.length > 200) {
    throw new SecurityValidationError("JSONPath exceeds maximum length of 200 characters");
  }
  if (!JSONPATH_RE.test(trimmed)) {
    throw new SecurityValidationError(
      "Invalid JSONPath format. Expected expressions like $.data[0].last or $.stargazers_count"
    );
  }
  return trimmed;
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private lastPruneAt = 0;

  constructor(maxRequests: number, windowMs: number, maxKeys = 5000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.maxKeys = Math.max(1, maxKeys);
  }

  check(key: string, now = Date.now()): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= this.maxRequests) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, recent);
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    recent.push(now);
    this.hits.set(key, recent);

    // Bounded pruning + LRU-like eviction to prevent unbounded memory and O(N^2) scans
    if (this.hits.size > this.maxKeys) {
      const pruneInterval = Math.min(this.windowMs, 30_000);
      if (now - this.lastPruneAt >= pruneInterval) {
        this.lastPruneAt = now;
        for (const [k, arr] of this.hits.entries()) {
          const filtered = arr.filter((ts) => ts > cutoff);
          if (filtered.length === 0) this.hits.delete(k);
          else this.hits.set(k, filtered);
        }
      }
      while (this.hits.size > this.maxKeys) {
        const oldestKey = this.hits.keys().next().value;
        if (oldestKey === undefined) break;
        this.hits.delete(oldestKey);
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - recent.length),
      retryAfterSec: 0,
    };
  }
}
