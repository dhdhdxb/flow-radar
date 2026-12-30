import dns from "node:dns/promises";
import net from "node:net";

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.google.com",
]);

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function inCidr(ip: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

export function isPrivateIp(ip: string): boolean {
  const value = ip.toLowerCase().replace(/^::ffff:/, "");
  if (net.isIP(value) === 4) {
    return (
      inCidr(value, "0.0.0.0", 8) ||
      inCidr(value, "10.0.0.0", 8) ||
      inCidr(value, "127.0.0.0", 8) ||
      inCidr(value, "169.254.0.0", 16) ||
      inCidr(value, "172.16.0.0", 12) ||
      inCidr(value, "192.168.0.0", 16) ||
      inCidr(value, "100.64.0.0", 10) ||
      inCidr(value, "192.0.0.0", 24) ||
      inCidr(value, "192.0.2.0", 24) ||
      inCidr(value, "198.51.100.0", 24) ||
      inCidr(value, "203.0.113.0", 24) ||
      inCidr(value, "224.0.0.0", 4)
    );
  }
  if (net.isIP(value) === 6) {
    return (
      value === "::1" ||
      value === "::" ||
      value.startsWith("fc") ||
      value.startsWith("fd") ||
      value.startsWith("fe80") ||
      value.startsWith("ff")
    );
  }
  return true;
}

export async function assertPublicHttpUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("链接格式无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("只允许 http 或 https 链接");
  }
  if (url.username || url.password) {
    throw new Error("链接不能包含账号信息");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan")
  ) {
    throw new Error("不允许访问内网地址");
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("不允许访问内网地址");
    return url;
  }
  const records = await dns.lookup(host, { all: true });
  if (records.length === 0) throw new Error("无法解析该域名");
  for (const record of records) {
    if (isPrivateIp(record.address)) throw new Error("不允许访问内网地址");
  }
  return url;
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}
