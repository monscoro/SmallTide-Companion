/**
 * Opt-in web research tools (inspired by the PR #15 chat page's browser
 * tools, re-implemented server-side for the companion).
 *
 * Security posture (Startup §§5, 19): DISABLED unless the operator starts
 * the companion with --webtools / STC_WEB_TOOLS=1. When enabled:
 *  - only http/https URLs, no embedded credentials, no localhost/.local,
 *  - hostnames must resolve exclusively to public IPs (SSRF guard; a
 *    residual DNS-rebinding TOCTOU remains because fetch re-resolves —
 *    acceptable for an explicitly enabled local research tool, and the
 *    reason this stays opt-in),
 *  - redirects are NOT followed,
 *  - timeouts and byte/char caps bound every fetch,
 *  - results are returned as plain text for the model; the UI labels the
 *    whole feature as live external data (never frozen into recordings).
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { ToolDefinition } from "../contracts/engine.js";

export const WEB_TOOL_NAMES = ["web_search", "web_fetch", "research_request"] as const;

export const WEB_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the public web. Use FIRST when you need current or external facts you do not reliably know. Returns titles, URLs and snippets.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query" },
          count: { type: "number", description: "Max results (1-10, default 5)" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_fetch",
      description:
        "Fetch one public http(s) page and return its readable text (scripts/styles stripped, truncated). Use after web_search to read a specific result URL.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Public http(s) URL to fetch" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "research_request",
      description:
        "Structured scholarly/web research lookup. kind='wikipedia' (encyclopedia), kind='arxiv' (papers), or kind='hackernews' (tech discussion).",
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["wikipedia", "arxiv", "hackernews"] },
          query: { type: "string", description: "Search terms" },
        },
        required: ["kind", "query"],
      },
    },
  },
];

export interface WebToolResult {
  ok: boolean;
  tool: string;
  output: string;
  error?: string;
}

export interface WebToolOptions {
  fetchFn?: typeof fetch;
  /** DNS resolver for the SSRF guard (injectable for tests). */
  lookupFn?: (hostname: string) => Promise<string[]>;
  timeoutMs?: number;
  maxChars?: number;
}

const USER_AGENT = "smalltide-companion/0.1 (local research tool; opt-in web tools)";

export function isPublicIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    if (a >= 224) return false; // multicast / reserved
    return true;
  }
  if (version === 6) {
    const h = ip.toLowerCase();
    if (h === "::1" || h === "::") return false;
    if (h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return false;
    if (h.startsWith("::ffff:")) {
      const v4 = h.slice("::ffff:".length);
      return isIP(v4) === 4 ? isPublicIp(v4) : false;
    }
    // Global unicast sits in 2000::/3 — first hextet 2000–3fff (4 hex digits).
    return /^[23][0-9a-f]{3}:/.test(h);
  }
  return false;
}

async function defaultLookup(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

/** Validate a user/model-supplied URL for server-side fetching. Throws on refusal. */
export async function validatePublicUrl(
  raw: string,
  lookupFn: (hostname: string) => Promise<string[]> = defaultLookup,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Refusing non-http(s) URL scheme: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error("Refusing URLs with embedded credentials");
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host === "metadata.google.internal") {
    throw new Error(`Refusing local/internal hostname: ${host}`);
  }
  if (isIP(host)) {
    if (!isPublicIp(host)) throw new Error(`Refusing non-public IP address: ${host}`);
    return url;
  }
  const addresses = await lookupFn(host);
  if (addresses.length === 0) throw new Error(`Hostname does not resolve: ${host}`);
  if (!addresses.every(isPublicIp)) {
    throw new Error(`Refusing hostname ${host}: resolves to a non-public address`);
  }
  return url;
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, n) => String.fromCodePoint(parseInt(n, 16)));
}

export function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").trim();
}

export function extractText(html: string, maxChars: number): string {
  const text = stripTags(html);
  return text.length > maxChars ? `${text.slice(0, maxChars)} […truncated]` : text;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Parse DuckDuckGo HTML results (best-effort; upstream markup may change). */
export function parseDdgResults(html: string, count: number): SearchResult[] {
  const results: SearchResult[] = [];
  const anchorRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null && results.length < count) {
    const href = match[1].replace(/&amp;/g, "&");
    let url = href;
    try {
      const u = new URL(href, "https://duckduckgo.com");
      const uddg = u.searchParams.get("uddg");
      if (uddg) url = uddg;
    } catch {
      /* keep raw href */
    }
    const rest = html.slice(match.index + match[0].length, match.index + match[0].length + 600);
    const snip = rest.match(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    results.push({
      title: stripTags(match[2]),
      url,
      snippet: snip ? stripTags(snip[1]) : "",
    });
  }
  return results;
}

async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
  const body = (res as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let out = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      out += decoder.decode(value, { stream: true });
      if (bytes > maxBytes) break;
    }
    out += decoder.decode();
    return out;
  }
  const text = await res.text();
  return text.slice(0, maxBytes);
}

function fail(tool: string, error: string): WebToolResult {
  return { ok: false, tool, output: "", error };
}

export async function executeWebTool(
  tool: string,
  args: Record<string, unknown>,
  options: WebToolOptions = {},
): Promise<WebToolResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const lookupFn = options.lookupFn ?? defaultLookup;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxChars = options.maxChars ?? 12_000;
  const signal = AbortSignal.timeout(timeoutMs);
  const headers = { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.8,*/*;q=0.5" };

  try {
    if (tool === "web_search") {
      const query = String(args.query ?? "").trim();
      if (!query) return fail(tool, "web_search requires a non-empty query");
      const count = Math.max(1, Math.min(10, Math.floor(Number(args.count ?? 5)) || 5));
      const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
      const res = await fetchFn(url, { headers, signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) return fail(tool, "Search endpoint redirected; not following");
      if (!res.ok) return fail(tool, `Search endpoint responded HTTP ${res.status}`);
      const html = await readBodyCapped(res, 512 * 1024);
      const results = parseDdgResults(html, count);
      if (results.length === 0) {
        return { ok: true, tool, output: `web_search("${query}"): no results could be parsed (the search page layout may have changed or the query matched nothing).` };
      }
      const out = results
        .map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`)
        .join("\n");
      return { ok: true, tool, output: `web_search("${query}"):\n${out}` };
    }

    if (tool === "web_fetch") {
      const rawUrl = String(args.url ?? "").trim();
      if (!rawUrl) return fail(tool, "web_fetch requires a url");
      const url = await validatePublicUrl(rawUrl, lookupFn);
      const res = await fetchFn(url.toString(), { headers, signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        return fail(tool, `Refusing to follow redirect (HTTP ${res.status}) from ${url.hostname}`);
      }
      if (!res.ok) return fail(tool, `Fetch responded HTTP ${res.status} for ${url}`);
      const contentType = res.headers?.get?.("content-type") ?? "";
      if (contentType && !/(text\/html|text\/plain|application\/json|markdown)/i.test(contentType)) {
        return fail(tool, `Unsupported content type "${contentType}" (only HTML/text/JSON pages are fetched)`);
      }
      const body = await readBodyCapped(res, 512 * 1024);
      const isHtml = /text\/html/i.test(contentType) || /^\s*<!doctype html|^\s*<html/i.test(body.slice(0, 200));
      const text = isHtml ? extractText(body, maxChars) : body.slice(0, maxChars);
      return { ok: true, tool, output: `web_fetch(${url}):\n${text}` };
    }

    if (tool === "research_request") {
      const kind = String(args.kind ?? "");
      const query = String(args.query ?? "").trim();
      if (!query) return fail(tool, "research_request requires a query");
      if (kind === "wikipedia") {
        const url = `https://en.wikipedia.org/w/api.php?action=opensearch&limit=5&namespace=0&format=json&search=${encodeURIComponent(query)}`;
        const res = await fetchFn(url, { headers, signal });
        if (!res.ok) return fail(tool, `Wikipedia API responded HTTP ${res.status}`);
        const data = (await res.json()) as [string, string[], string[], string[]];
        const titles = data[1] ?? [];
        const descs = data[2] ?? [];
        const urls = data[3] ?? [];
        if (titles.length === 0) return { ok: true, tool, output: `research_request(wikipedia, "${query}"): no matches.` };
        return {
          ok: true,
          tool,
          output: `research_request(wikipedia, "${query}"):\n${titles.map((t, i) => `${i + 1}. ${t} — ${urls[i] ?? ""}${descs[i] ? `\n   ${descs[i]}` : ""}`).join("\n")}`,
        };
      }
      if (kind === "arxiv") {
        const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=5`;
        const res = await fetchFn(url, { headers, signal });
        if (!res.ok) return fail(tool, `arXiv API responded HTTP ${res.status}`);
        const xml = await readBodyCapped(res, 512 * 1024);
        const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];
        if (entries.length === 0) return { ok: true, tool, output: `research_request(arxiv, "${query}"): no papers found.` };
        const out = entries.map((m, i) => {
          const block = m[1];
          const title = stripTags(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "");
          const id = block.match(/<id>([\s\S]*?)<\/id>/)?.[1]?.trim() ?? "";
          const summary = stripTags(block.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] ?? "").slice(0, 300);
          return `${i + 1}. ${title}\n   ${id}${summary ? `\n   ${summary}…` : ""}`;
        });
        return { ok: true, tool, output: `research_request(arxiv, "${query}"):\n${out.join("\n")}` };
      }
      if (kind === "hackernews") {
        const url = `https://hn.algolia.com/api/v1/search?tags=story&hitsPerPage=5&query=${encodeURIComponent(query)}`;
        const res = await fetchFn(url, { headers, signal });
        if (!res.ok) return fail(tool, `HackerNews API responded HTTP ${res.status}`);
        const data = (await res.json()) as { hits?: Array<{ title?: string; url?: string; points?: number }> };
        const hits = data.hits ?? [];
        if (hits.length === 0) return { ok: true, tool, output: `research_request(hackernews, "${query}"): no stories found.` };
        return {
          ok: true,
          tool,
          output: `research_request(hackernews, "${query}"):\n${hits.map((h, i) => `${i + 1}. ${h.title ?? "(untitled)"} (${h.points ?? 0} points)${h.url ? `\n   ${h.url}` : ""}`).join("\n")}`,
        };
      }
      return fail(tool, `Unknown research kind "${kind}" (expected wikipedia | arxiv | hackernews)`);
    }

    return fail(tool, `Unknown tool "${tool}" (expected ${WEB_TOOL_NAMES.join(", ")})`);
  } catch (err) {
    const e = err as Error & { name?: string };
    if (e?.name === "TimeoutError" || /abort/i.test(e?.name ?? "")) {
      return fail(tool, `Request timed out after ${timeoutMs}ms`);
    }
    return fail(tool, e?.message ?? String(err));
  }
}
