import { describe, expect, it } from "vitest";
import {
  isPrivateOrReservedIp,
  SecurityValidationError,
  SlidingWindowRateLimiter,
  validateJsonPath,
  validatePublicHttpsUrl,
  type DnsResolver,
} from "../src/security.js";

const publicDns: DnsResolver = async () => [{ address: "93.184.216.34", family: 4 }];
const privateDns: DnsResolver = async () => [{ address: "10.0.0.12", family: 4 }];
const metadataDns: DnsResolver = async () => [{ address: "169.254.169.254", family: 4 }];
const mixedDns: DnsResolver = async () => [
  { address: "93.184.216.34", family: 4 },
  { address: "127.0.0.1", family: 4 },
];
const ipv6UlaDns: DnsResolver = async () => [{ address: "fd12:3456:789a::1", family: 6 }];
const ipv4MappedLoopbackDns: DnsResolver = async () => [{ address: "::ffff:127.0.0.1", family: 6 }];

describe("SSRF & URL validation", () => {
  it("accepts valid public HTTPS URLs on port 443", async () => {
    const out = await validatePublicHttpsUrl("https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT", publicDns);
    expect(out).toBe("https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT");
  });

  it("rejects non-HTTPS schemes", async () => {
    await expect(validatePublicHttpsUrl("http://example.com/api", publicDns)).rejects.toThrow(SecurityValidationError);
    await expect(validatePublicHttpsUrl("file:///etc/passwd", publicDns)).rejects.toThrow(SecurityValidationError);
    await expect(validatePublicHttpsUrl("ftp://example.com/a", publicDns)).rejects.toThrow(SecurityValidationError);
  });

  it("rejects non-443 ports and embedded credentials", async () => {
    await expect(validatePublicHttpsUrl("https://example.com:8443/api", publicDns)).rejects.toThrow("port 443");
    await expect(validatePublicHttpsUrl("https://user:pass@example.com/api", publicDns)).rejects.toThrow("Credentials");
  });

  it("rejects direct IP literals and internal hostnames", async () => {
    await expect(validatePublicHttpsUrl("https://127.0.0.1/api", publicDns)).rejects.toThrow("Direct IP literals");
    await expect(validatePublicHttpsUrl("https://169.254.169.254/latest/meta-data/", publicDns)).rejects.toThrow(
      "Direct IP literals"
    );
    await expect(validatePublicHttpsUrl("https://[::1]/api", publicDns)).rejects.toThrow("Direct IP literals");
    await expect(validatePublicHttpsUrl("https://localhost/api", publicDns)).rejects.toThrow("Private or internal");
    await expect(validatePublicHttpsUrl("https://service.internal/api", publicDns)).rejects.toThrow(
      "Private or internal"
    );
    await expect(validatePublicHttpsUrl("https://printer.local/api", publicDns)).rejects.toThrow("Private or internal");
  });

  it("rejects hostnames that resolve to private, loopback, metadata, or ULA IPs", async () => {
    await expect(validatePublicHttpsUrl("https://evil.example.com/api", privateDns)).rejects.toThrow(
      "private or reserved"
    );
    await expect(validatePublicHttpsUrl("https://meta.example.com/api", metadataDns)).rejects.toThrow(
      "private or reserved"
    );
    await expect(validatePublicHttpsUrl("https://rebind.example.com/api", mixedDns)).rejects.toThrow(
      "private or reserved"
    );
    await expect(validatePublicHttpsUrl("https://ula.example.com/api", ipv6UlaDns)).rejects.toThrow(
      "private or reserved"
    );
    await expect(validatePublicHttpsUrl("https://mapped.example.com/api", ipv4MappedLoopbackDns)).rejects.toThrow(
      "private or reserved"
    );
  });

  it("classifies private and public IPs accurately", () => {
    expect(isPrivateOrReservedIp("10.1.2.3")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("1.1.1.1")).toBe(false);
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false);
  });
});

describe("JSONPath validation", () => {
  it("accepts clean JSONPath expressions", () => {
    expect(validateJsonPath("$.data[0].last")).toBe("$.data[0].last");
    expect(validateJsonPath("$.stargazers_count")).toBe("$.stargazers_count");
    expect(validateJsonPath("$.bitcoin['usd']")).toBe("$.bitcoin['usd']");
  });

  it("rejects malformed or injection-like JSONPath expressions", () => {
    expect(() => validateJsonPath("data.last")).toThrow(SecurityValidationError);
    expect(() => validateJsonPath("$.data[?(@.price>0)]")).toThrow(SecurityValidationError);
    expect(() => validateJsonPath("$..password")).toThrow(SecurityValidationError);
    expect(() => validateJsonPath("$.a;rm -rf /")).toThrow(SecurityValidationError);
  });
});

describe("SlidingWindowRateLimiter", () => {
  it("enforces max requests within window and resets after window", () => {
    const limiter = new SlidingWindowRateLimiter(2, 10_000);
    expect(limiter.check("1.2.3.4", 1000).allowed).toBe(true);
    expect(limiter.check("1.2.3.4", 2000).allowed).toBe(true);
    const blocked = limiter.check("1.2.3.4", 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBe(8);
    expect(limiter.check("1.2.3.4", 11_001).allowed).toBe(true);
  });
});
