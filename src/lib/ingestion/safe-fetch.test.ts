import { lookup as dnsLookup } from "node:dns";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPublicAddress } from "./ip";
import { createSafeFetch, guardLookup, safeFetch } from "./safe-fetch";

// A real local HTTP server. Routes describe what each test needs.
let server: Server;
let base: string; // http://localhost:<port>
let hits: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? "/";
    hits.push(path);
    const send = (status: number, type: string, body: string, headers = {}) => {
      res.writeHead(status, { "content-type": type, ...headers });
      res.end(body);
    };
    if (path === "/page") return send(200, "text/html; charset=utf-8", "<h1>Hello café</h1>");
    if (path === "/latin1") {
      res.writeHead(200, { "content-type": "text/html; charset=iso-8859-1" });
      return res.end(Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in Latin-1
    }
    if (path === "/redirect") return send(301, "text/plain", "", { location: "/page" });
    if (path === "/loop") return send(302, "text/plain", "", { location: "/loop" });
    if (path === "/to-metadata") {
      return send(302, "text/plain", "", { location: "http://169.254.169.254/latest/meta-data/" });
    }
    if (path === "/image") return send(200, "image/png", "png-bytes");
    if (path === "/missing") return send(404, "text/html", "not found");
    if (path === "/big") return send(200, "text/html", "x".repeat(5_000));
    if (path === "/big-chunked") {
      // No Content-Length: the size limit has to be enforced while reading.
      res.writeHead(200, { "content-type": "text/html" });
      for (let i = 0; i < 5; i++) res.write("y".repeat(1_000));
      return res.end();
    }
    if (path === "/slow") {
      setTimeout(() => send(200, "text/html", "late"), 2_000);
      return;
    }
    return send(404, "text/plain", "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

/** Production rules, except that our local test server (localhost) is reachable. */
const testFetch = createSafeFetch({
  checkUrl: (url) => {
    const host = new URL(url).hostname;
    if (host === "localhost") return null;
    if (host === "169.254.169.254") return "IP addresses aren't allowed";
    return null;
  },
  lookup: dnsLookup,
  isAllowedAddress: (address) => address === "127.0.0.1" || address === "::1",
});

const html = { accept: ["text/html"] } as const;

describe("safe fetch", () => {
  it("fetches an HTML page and decodes UTF-8", async () => {
    const result = await testFetch(`${base}/page`, html);
    expect(result).toMatchObject({ ok: true, status: 200, contentType: "text/html" });
    expect(result.ok && result.body).toBe("<h1>Hello café</h1>");
  });

  it("decodes using the charset from Content-Type", async () => {
    const result = await testFetch(`${base}/latin1`, html);
    expect(result.ok && result.body).toBe("café");
  });

  it("follows redirects and reports the final URL", async () => {
    const result = await testFetch(`${base}/redirect`, html);
    expect(result).toMatchObject({ ok: true, url: `${base}/page` });
  });

  it("re-checks the policy on every redirect hop", async () => {
    hits = [];
    const result = await testFetch(`${base}/to-metadata`, html);
    expect(result).toMatchObject({ ok: false, reason: "blocked" });
    expect(result.url).toBe("http://169.254.169.254/latest/meta-data/");
  });

  it("stops redirect loops", async () => {
    const result = await testFetch(`${base}/loop`, { ...html, maxRedirects: 3 });
    expect(result).toMatchObject({ ok: false, reason: "too_many_redirects" });
  });

  it("rejects content types it wasn't asked for", async () => {
    const result = await testFetch(`${base}/image`, html);
    expect(result).toMatchObject({ ok: false, reason: "wrong_content_type" });
  });

  it("reports HTTP errors with the status", async () => {
    const result = await testFetch(`${base}/missing`, html);
    expect(result).toMatchObject({ ok: false, reason: "http_error", status: 404 });
  });

  it("refuses a body larger than the limit (Content-Length known)", async () => {
    const result = await testFetch(`${base}/big`, { ...html, maxBytes: 1_000 });
    expect(result).toMatchObject({ ok: false, reason: "too_large" });
  });

  it("refuses a body larger than the limit (streamed, no Content-Length)", async () => {
    const result = await testFetch(`${base}/big-chunked`, { ...html, maxBytes: 2_500 });
    expect(result).toMatchObject({ ok: false, reason: "too_large" });
  });

  it("times out slow sites", async () => {
    const result = await testFetch(`${base}/slow`, { ...html, timeoutMs: 200 });
    expect(result).toMatchObject({ ok: false, reason: "timeout" });
  });
});

describe("connect-time IP check (DNS rebinding)", () => {
  it("blocks a hostname that resolves to a private address, before any request is sent", async () => {
    // "rebind.test" passes the URL check, but DNS answers with our own machine.
    const rebindingDns = ((
      _host: string,
      _options: object,
      callback: (...args: unknown[]) => void,
    ) => callback(null, [{ address: "127.0.0.1", family: 4 }])) as unknown as typeof dnsLookup;
    const port = (server.address() as AddressInfo).port;
    const strictFetch = createSafeFetch({
      checkUrl: () => null,
      lookup: rebindingDns,
      isAllowedAddress: isPublicAddress,
    });

    hits = [];
    const result = await strictFetch(`http://rebind.test:${port}/page`, html);
    expect(result).toMatchObject({ ok: false, reason: "blocked" });
    expect(result.ok || result.message).toContain("127.0.0.1");
    expect(hits).toEqual([]); // the server never saw the request
  });

  it("blocks when any one of several resolved addresses is private", () => {
    const dns = ((_h: string, _o: object, cb: (...args: unknown[]) => void) =>
      cb(null, [
        { address: "93.184.215.14", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ])) as unknown as typeof dnsLookup;
    const lookup = guardLookup(dns, isPublicAddress);
    return new Promise<void>((resolve) => {
      lookup("mixed.test", { all: true }, (error) => {
        expect(error?.message).toContain("10.0.0.5");
        resolve();
      });
    });
  });

  it("returns the first address when the caller didn't ask for all of them", () => {
    const dns = ((_h: string, _o: object, cb: (...args: unknown[]) => void) =>
      cb(null, [{ address: "93.184.215.14", family: 4 }])) as unknown as typeof dnsLookup;
    const lookup = guardLookup(dns, isPublicAddress);
    return new Promise<void>((resolve) => {
      lookup("ok.test", {}, (error, address, family) => {
        expect(error).toBeNull();
        expect(address).toBe("93.184.215.14");
        expect(family).toBe(4);
        resolve();
      });
    });
  });
});

describe("production policy", () => {
  it("blocks internal targets without any network access", async () => {
    for (const url of [
      "http://localhost/",
      "http://127.0.0.1/",
      "http://169.254.169.254/",
      "http://example.com:8080/",
    ]) {
      const result = await safeFetch(url, html);
      expect(result, url).toMatchObject({ ok: false, reason: "blocked" });
    }
  });
});
