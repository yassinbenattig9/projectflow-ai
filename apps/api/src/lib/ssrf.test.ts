import { request as httpRequest, createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkUrl, isPublicIp, postPublic, publicAddresses } from "./ssrf";

describe("which addresses count as public", () => {
  it.each(["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.0.1", "2606:4700:4700::1111", "2a00:1450:4007:80e::200e"])("allows %s", (ip) => expect(isPublicIp(ip)).toBe(true));
  it.each([
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "100.100.100.200", "127.0.0.1", "127.9.9.9", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.192", "192.168.1.1",
    "198.18.0.1", "224.0.0.1", "255.255.255.255", "168.63.129.16",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "::ffff:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "fc00::1", "fd00:ec2::254", "fe80::1", "ff02::1",
    "2001::1", "2001:db8::1", "2002:7f00:1::", "2002:a9fe:a9fe::1", "not-an-ip", "",
  ])("blocks %s", (ip) => expect(isPublicIp(ip)).toBe(false));
});

describe("which URLs are accepted", () => {
  it.each(["http://example.com", "ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", "https://user:pw@example.com/", "https://@@", "nope"])("refuses %s", (u) =>
    expect(() => checkUrl(u)).toThrow());
  // every spelling of a private address, in the URL itself
  it.each(["https://127.0.0.1/", "https://127.1/", "https://2130706433/", "https://0x7f000001/", "https://0177.0.0.1/", "https://[::1]/", "https://[::ffff:127.0.0.1]/",
    "https://169.254.169.254/latest/meta-data/", "https://[fd00:ec2::254]/", "https://192.168.0.1:8443/"])("never connects to %s", async (u) => {
    const request = vi.fn();
    await expect(postPublic(u, {}, "{}", { request: request as never })).rejects.toThrow(/private or reserved/);
    expect(request).not.toHaveBeenCalled();
  });
  it("refuses a name when any of its addresses is private, or when it has none", async () => {
    const u = new URL("https://evil.example/");
    await expect(publicAddresses(u, async () => ["8.8.8.8", "10.0.0.1"])).rejects.toThrow(/private or reserved/);
    await expect(publicAddresses(u, async () => ["8.8.8.8", "::1"])).rejects.toThrow(/private or reserved/);
    await expect(publicAddresses(u, async () => [])).rejects.toThrow(/does not resolve/);
  });
});

describe("the request itself", () => {
  let server: Server, port: number;
  const seen: { url: string; headers: Record<string, unknown>; body: string }[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c)).on("end", () => {
        seen.push({ url: req.url!, headers: req.headers, body });
        if (req.url === "/redirect") return res.writeHead(302, { Location: "/secret" }).end("moved");
        if (req.url === "/huge") { res.writeHead(200); const t = setInterval(() => res.write("x".repeat(1024)), 1); res.on("close", () => clearInterval(t)); return; }
        if (req.url === "/slow") return; // never answers
        res.writeHead(200).end("fine\0");
      });
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => { server.closeAllConnections(); server.close(); });

  // Plain HTTP to the local server, but through the real options: the lookup of the code under test is replaced by one that
  // first proves what it would have connected to.
  const lookups: string[][] = [];
  const local = (path: string, more = {}) => postPublic(`https://hooks.example${path}`, { "x-test": "1" }, '{"a":1}', {
    resolve: async () => ["93.184.216.34"],
    request: (_u, o, cb) => {
      (o.lookup as (h: string, o: object, cb: (e: null, a: { address: string }[]) => void) => void)("hooks.example", { all: true }, (_e, a) => lookups.push(a.map((x) => x.address)));
      return httpRequest({ ...o, lookup: undefined, host: "127.0.0.1", port, path } as never, cb);
    },
    ...more,
  });

  it("sends the body once and returns the answer", async () => {
    expect(await local("/ok")).toEqual({ status: 200, body: "fine" });
    expect(seen.at(-1)).toMatchObject({ url: "/ok", body: '{"a":1}', headers: { "content-type": "application/json", "x-test": "1" } });
  });
  it("connects only to the address it checked, whatever DNS says next", async () => {
    const answers = [["93.184.216.34"], ["127.0.0.1"]];
    const resolve = vi.fn(async () => answers.shift()!);
    lookups.length = 0;
    await local("/ok", { resolve });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(lookups).toEqual([["93.184.216.34"]]);
  });
  it("does not follow redirects", async () => {
    seen.length = 0;
    expect((await local("/redirect")).status).toBe(302);
    expect(seen.map((s) => s.url)).toEqual(["/redirect"]);
  });
  it("stops reading an endless answer", async () => {
    expect((await local("/huge", { maxBytes: 2000 })).body).toHaveLength(2000);
  });
  it("gives up after the deadline", async () => {
    await expect(local("/slow", { timeoutMs: 150 })).rejects.toThrow(/No answer within 0.15 seconds/);
  });
});
