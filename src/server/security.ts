/**
 * Local security boundaries (Startup §19).
 *
 * The companion is a local research tool: loopback by default, explicit
 * proxy allowlist, upstream URL validation, Host/Origin guards against
 * DNS-rebinding and browser-triggered cross-origin calls. Secrets (the
 * optional upstream API key) live server-side only and are never logged
 * or sent to the browser.
 */

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h === "::1" ||
    h === "127.0.0.1" ||
    h.startsWith("127.")
  );
}

const BLOCKED_HOSTS = new Set(["169.254.169.254", "metadata.google.internal"]);

export function validateUpstreamUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid upstream URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Upstream URL must use http or https");
  }
  if (url.username || url.password) {
    throw new Error("Upstream URL must not embed credentials; use STC_UPSTREAM_API_KEY");
  }
  const host = url.hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(host) || host.endsWith(".internal") && host.includes("metadata")) {
    throw new Error("Upstream URL points at a cloud metadata endpoint; refused");
  }
  if (url.port) {
    const port = Number(url.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Upstream URL has an invalid port");
    }
  }
  // Normalize to origin form (no path/query) — SmallTide serves API at root.
  return `${url.protocol}//${url.host}`;
}

/**
 * Guard for mutating /api calls: Host must be loopback (or explicitly
 * allowed non-loopback deployment), and any Origin header must be same-host.
 * Returns an error string, or null when the request may proceed.
 */
export function checkMutatingRequest(input: {
  hostHeader?: string;
  originHeader?: string;
  allowNonLoopback: boolean;
}): string | null {
  const hostHeader = input.hostHeader ?? "";
  const hostname = hostHeader.replace(/:\d+$/, "");
  if (!input.allowNonLoopback && !isLoopbackHostname(hostname)) {
    return "Host header is not a loopback hostname; refusing (DNS-rebinding guard). " +
      "Set STC_ALLOW_NONLOOPBACK=1 only if you understand the exposure.";
  }
  if (input.originHeader) {
    let originHost = "";
    try {
      originHost = new URL(input.originHeader).host;
    } catch {
      return "Malformed Origin header";
    }
    if (originHost !== hostHeader) {
      return "Cross-origin request refused";
    }
  }
  return null;
}
