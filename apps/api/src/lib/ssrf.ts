import { Resolver } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import type { RequestOptions } from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";

/**
 * POST to an address a customer typed, without letting it reach anything but the public internet: HTTPS only, every address
 * the name resolves to is checked, the socket connects to exactly those addresses (a second DNS answer can't swap them),
 * no redirects, a deadline and a cap on what is read back.
 */

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], // private, CGNAT, loopback, link-local + metadata
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], // special use, documentation
  ["224.0.0.0", 4], ["240.0.0.0", 4], // multicast, reserved, broadcast
  ["168.63.129.16", 32], // Azure's platform address: public range, internal service
] as const) blocked.addSubnet(net, bits, "ipv4");
// IPv6 is an allow-list: only global unicast (2000::/3), minus the ranges in it that tunnel to IPv4 or are special use.
// Everything else (::1, fc00::/7, fe80::/10, ::ffff:0:0/96, 64:ff9b::/96, multicast) falls outside it.
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked.addSubnet(net, bits, "ipv6"); // Teredo + IETF, documentation, 6to4, documentation

export function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  return v === 6 && global6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

/** Refused by a rule of ours (as opposed to a network failure): the message is meant for the admin who typed the address. */
export class BlockedUrl extends Error {}

export function checkUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new BlockedUrl("This is not a valid web address"); }
  if (u.protocol !== "https:") throw new BlockedUrl("The address must start with https://");
  if (u.username || u.password) throw new BlockedUrl("Remove the user name and password from the address");
  if (raw.length > 2000) throw new BlockedUrl("This address is too long");
  return u;
}

type Address = { address: string; family: 4 | 6 };
export type Resolve = (host: string) => Promise<string[]>;
// c-ares, not the system resolver: it has its own timeout and ignores the hosts file
const dns: Resolve = async (host) => {
  const r = new Resolver({ timeout: 2000, tries: 2 });
  const [v4, v6] = await Promise.allSettled([r.resolve4(host), r.resolve6(host)]);
  return [...(v4.status === "fulfilled" ? v4.value : []), ...(v6.status === "fulfilled" ? v6.value : [])];
};

/** The addresses of a URL's host. Throws when there are none, or when even one of them is not public. */
export async function publicAddresses(u: URL, resolve: Resolve = dns): Promise<Address[]> {
  const host = u.hostname.replace(/^\[|\]$/g, ""); // WHATWG URL already turned 0x7f.1, 2130706433… into dotted form
  const ips = isIP(host) ? [host] : await resolve(host);
  if (!ips.length) throw new BlockedUrl("This host name does not resolve to an address");
  if (!ips.every(isPublicIp)) throw new BlockedUrl("This address points to a private or reserved network");
  return ips.map((address) => ({ address, family: isIP(address) as 4 | 6 }));
}

export interface Reply { status: number; body: string }
interface Deps { resolve?: Resolve; request?: (u: URL, o: RequestOptions, cb: (r: IncomingMessage) => void) => ClientRequest; timeoutMs?: number; maxBytes?: number }

/** `deps` exist for the tests (a local server is, rightly, unreachable otherwise). */
export async function postPublic(raw: string, headers: Record<string, string>, body: string, deps: Deps = {}): Promise<Reply> {
  const { resolve, request = httpsRequest, timeoutMs = 10_000, maxBytes = 4096 } = deps;
  const u = checkUrl(raw);
  const signal = AbortSignal.timeout(timeoutMs);
  const addresses = await publicAddresses(u, resolve);
  return new Promise<Reply>((ok, fail) => {
    const req = request(u, {
      method: "POST", agent: false, signal,
      headers: { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "User-Agent": "ProjectFlow-Webhooks/1" },
      // the only addresses this socket can use are the ones checked above; the certificate is still checked against the host name
      lookup: (_host, o, cb) => (o.all ? cb(null, addresses) : cb(null, addresses[0]!.address, addresses[0]!.family)),
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const done = () => { ok({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).subarray(0, maxBytes).toString("utf8").replace(/\0/g, "") }); req.destroy(); };
      res.on("data", (c: Buffer) => { chunks.push(c); size += c.length; if (size >= maxBytes) done(); });
      res.on("end", done);
      res.on("error", fail);
    });
    req.on("error", (e) => fail(signal.aborted ? new Error(`No answer within ${timeoutMs / 1000} seconds`) : e));
    req.end(body);
  });
}
