import { describe, expect, it } from "vitest";
import {
  executeWebTool,
  extractText,
  isPublicIp,
  parseDdgResults,
  validatePublicUrl,
} from "../../src/server/webtools.js";

const publicLookup = async () => ["93.184.216.34"];
const privateLookup = async () => ["10.0.0.5"];

describe("SSRF guard (validatePublicUrl / isPublicIp)", () => {
  it("accepts public hosts and IPs", async () => {
    await expect(validatePublicUrl("https://example.com/page", publicLookup)).resolves.toBeInstanceOf(URL);
    await expect(validatePublicUrl("https://93.184.216.34/x")).resolves.toBeInstanceOf(URL);
    expect(isPublicIp("8.8.8.8")).toBe(true);
  });

  it("refuses private / loopback / link-local / CGNAT targets", async () => {
    await expect(validatePublicUrl("https://example.com/", privateLookup)).rejects.toThrow(/non-public/);
    await expect(validatePublicUrl("http://127.0.0.1:7606/health")).rejects.toThrow(/non-public/);
    await expect(validatePublicUrl("http://192.168.1.1/admin")).rejects.toThrow(/non-public/);
    await expect(validatePublicUrl("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/non-public/);
    expect(isPublicIp("100.64.0.1")).toBe(false);
    expect(isPublicIp("::1")).toBe(false);
    expect(isPublicIp("fe80::1")).toBe(false);
    expect(isPublicIp("fd00::1")).toBe(false);
    // Real-world global unicast (2000::/3) must pass — regression: the
    // first-hextet check used 2 hex digits instead of 4 and rejected
    // e.g. GitHub Pages (2606:50c0:…) and Fastly (2600:9000:…) hosts.
    expect(isPublicIp("2606:50c0:8000::153")).toBe(true);
    expect(isPublicIp("2600:9000:2251:f200:0:8a28:1580:93a1")).toBe(true);
    expect(isPublicIp("2001:4860:4860::8888")).toBe(true);
  });

  it("refuses localhost, credentials and non-http schemes", async () => {
    await expect(validatePublicUrl("http://localhost:8080/", publicLookup)).rejects.toThrow(/local/);
    await expect(validatePublicUrl("https://user:pw@example.com/", publicLookup)).rejects.toThrow(/credentials/);
    await expect(validatePublicUrl("ftp://example.com/file", publicLookup)).rejects.toThrow(/scheme/);
    await expect(validatePublicUrl("file:///etc/passwd", publicLookup)).rejects.toThrow(/scheme/);
  });

  it("refuses hostnames resolving to a MIX of public and private addresses", async () => {
    const mixed = async () => ["93.184.216.34", "127.0.0.1"];
    await expect(validatePublicUrl("https://example.com/", mixed)).rejects.toThrow(/non-public/);
  });
});

describe("text extraction + DDG parsing", () => {
  it("strips scripts/styles/tags and decodes entities", () => {
    const html = `<html><head><style>x{}</style><script>evil()</script></head><body><p>Hello &amp; <b>world</b> &#8212; ok</p></body></html>`;
    expect(extractText(html, 1000)).toBe("Hello & world — ok");
  });

  it("parses DDG result links (uddg redirect decoded) and snippets", () => {
    const html = `
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=x">Title &amp; One</a>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Snippet <b>one</b></a>
      <a class="result__a" href="https://example.org/b">Second</a>`;
    const results = parseDdgResults(html, 5);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ title: "Title & One", url: "https://example.com/a" });
    expect(results[0].snippet).toContain("Snippet one");
    expect(results[1].url).toBe("https://example.org/b");
  });
});

function fakeFetch(handler: (url: string) => unknown): typeof fetch {
  return (async (input: RequestInfo | URL) => handler(String(input))) as typeof fetch;
}
function fakeRes(opts: { status?: number; contentType?: string; body?: string; json?: unknown }): Response {
  return {
    ok: (opts.status ?? 200) < 300,
    status: opts.status ?? 200,
    headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? (opts.contentType ?? "text/html") : null) },
    text: async () => opts.body ?? "",
    json: async () => opts.json,
    body: null,
  } as unknown as Response;
}

describe("executeWebTool", () => {
  it("web_fetch returns extracted text and refuses redirects", async () => {
    const okFetch = fakeFetch(() => fakeRes({ body: "<html><body><p>Visible text</p><script>x()</script></body></html>" }));
    const r = await executeWebTool("web_fetch", { url: "https://example.com/page" }, { fetchFn: okFetch, lookupFn: publicLookup });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("Visible text");
    expect(r.output).not.toContain("x()");

    const redirectFetch = fakeFetch(() => fakeRes({ status: 302 }));
    const r2 = await executeWebTool("web_fetch", { url: "https://example.com/out" }, { fetchFn: redirectFetch, lookupFn: publicLookup });
    expect(r2.ok).toBe(false);
    expect(r2.error).toMatch(/redirect/i);
  });

  it("web_fetch refuses private targets before fetching", async () => {
    const r = await executeWebTool("web_fetch", { url: "http://127.0.0.1:7606/health" }, { lookupFn: publicLookup });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/non-public/);
  });

  it("research_request wikipedia formats opensearch JSON", async () => {
    const fetchFn = fakeFetch(() =>
      fakeRes({
        contentType: "application/json",
        json: ["smalltide", ["Smalltide"], ["A tide"], ["https://en.wikipedia.org/wiki/Smalltide"]],
      }),
    );
    const r = await executeWebTool("research_request", { kind: "wikipedia", query: "smalltide" }, { fetchFn });
    expect(r.ok).toBe(true);
    expect(r.output).toContain("Smalltide");
    expect(r.output).toContain("https://en.wikipedia.org/wiki/Smalltide");
  });

  it("unknown tool and missing args fail cleanly (ok=false, no throw)", async () => {
    expect((await executeWebTool("nope", {})).ok).toBe(false);
    expect((await executeWebTool("web_search", {})).ok).toBe(false);
    expect((await executeWebTool("research_request", { kind: "moon", query: "x" })).ok).toBe(false);
  });
});
