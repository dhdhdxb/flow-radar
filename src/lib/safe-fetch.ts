import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { assertPublicHttpUrl, isPrivateIp } from "./ssrf";

const MAX_REDIRECTS = 4;

type SafeFetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxHeaderSize?: number;
  checkPublic?: boolean;
};

export async function safeFetchText(url: string, init: SafeFetchInit = {}): Promise<string> {
  const response = await safeFetch(url, init);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.body;
}

export async function safeFetch(
  url: string,
  init: SafeFetchInit = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (init.checkPublic !== false) await assertPublicHttpUrl(current);
    else await assertResolvesPublic(current);
    const response = await requestOnce(current, init);
    if (response.status >= 300 && response.status < 400) {
      const location = headerValue(response.headers.location);
      if (!location) throw new Error("重定向无效");
      current = new URL(location, current).toString();
      continue;
    }
    return response;
  }
  throw new Error("重定向过多");
}

async function assertResolvesPublic(raw: string): Promise<void> {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("只允许 http 或 https 链接");
  }
  await assertPublicHttpUrl(url.toString());
}

function requestOnce(
  raw: string,
  init: SafeFetchInit,
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  const url = new URL(raw);
  const lib = url.protocol === "https:" ? https : http;
  const timeoutMs = init.timeoutMs ?? 12000;
  const maxBytes = init.maxBytes ?? 2_000_000;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: init.method ?? "GET",
        headers: init.headers,
        lookup: safeLookup,
        timeout: timeoutMs,
        maxHeaderSize: init.maxHeaderSize,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy();
            reject(new Error("响应过大"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            headers: res.headers,
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("抓取超时"));
    });
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}

function safeLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | dns.LookupAddress[],
    family?: number,
  ) => void,
): void {
  dns.lookup(hostname, { all: true }, (err, addresses) => {
    if (err) {
      callback(err, "", 4);
      return;
    }
    const list = Array.isArray(addresses) ? addresses : [];
    if (list.length === 0 || list.some((item) => isPrivateIp(item.address))) {
      callback(new Error("不允许访问内网地址"), "", 4);
      return;
    }
    if (options.all) {
      callback(null, list);
      return;
    }
    callback(null, list[0].address, list[0].family);
  });
}

function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}
