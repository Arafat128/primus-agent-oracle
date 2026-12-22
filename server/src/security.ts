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

export function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().split("%")[0];
  if (ip === "::" || ip === "::1") return true;

  // Handle IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice(7);
    if (net.isIP(tail) === 4) {
      return isPrivateOrReservedIpv4(tail);
    }
    const hexParts = tail.split(":");
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
    }
    return true;
  }

  // First 16-bit group check
  const firstGroupHex = ip.split(":")[0] || "0";
  const firstGroup = parseInt(firstGroupHex, 16);
  if (Number.isNaN(firstGroup)) return true;

  // fc00::/7 (ULA: fc00..fdff)
  if ((firstGroup & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-local: fe80..febf)
  if ((firstGroup & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (Deprecated site-local)
  if ((firstGroup & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (Multicast)
  if ((firstGroup & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 (Documentation)
  if (ip.startsWith("2001:db8:") || ip.startsWith("2001:0db8:")) return true;
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (ip.startsWith("64:ff9b:") || ip.startsWith("0064:ff9b:")) return true;
  // 100::/64 (Discard-Only)
  if (ip.startsWith("100:") || ip.startsWith("0100:")) return true;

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

export async function validatePublicHttpsUrl(
  rawUrl: string,
  resolver: DnsResolver = defaultResolver,
  opts?: { trustedPresetHost?: boolean }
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
  const hostname = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;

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

  if (!opts?.trustedPresetHost) {
    for (const entry of addresses) {
      if (isPrivateOrReservedIp(entry.address)) {
        throw new SecurityValidationError("Target hostname resolves to a private or reserved IP range");
      }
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

  constructor(maxRequests: number, windowMs: number) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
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

    // Opportunistic pruning
    if (this.hits.size > 5000) {
      for (const [k, arr] of this.hits.entries()) {
        const filtered = arr.filter((ts) => ts > cutoff);
        if (filtered.length === 0) this.hits.delete(k);
        else this.hits.set(k, filtered);
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - recent.length),
      retryAfterSec: 0,
    };
  }
}
