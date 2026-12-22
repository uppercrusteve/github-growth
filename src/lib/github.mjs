import { redact, sleep } from "./util.mjs";

export const DEFAULT_API_BASE = "https://api.github.com";
export const DEFAULT_ACCEPT = "application/vnd.github+json";
export const STAR_ACCEPT = "application/vnd.github.star+json";

function normalizeApiBase(apiBase) {
  let parsed;
  try {
    parsed = new URL(apiBase || DEFAULT_API_BASE);
  } catch {
    throw new Error("invalid api base URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("api base must use http or https");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("api base must not carry credentials, query or fragment");
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

function errorKind(status) {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  return "http_error";
}

/**
 * Small GitHub REST client around global fetch (Node/undici handles the local
 * TLS stack reliably on Windows). The token only ever lives in this closure and
 * in the Authorization header; it is never returned in results or error text.
 */
export class GitHubClient {
  constructor(options = {}) {
    this.token = typeof options.token === "string" ? options.token : "";
    this.apiBase = normalizeApiBase(options.apiBase || DEFAULT_API_BASE);
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 20000;
    this.retryDelayMs = Number.isFinite(options.retryDelayMs) ? options.retryDelayMs : 250;
    this.userAgent = options.userAgent || "github-growth-ledger/1.0";
    this.redactList = Array.isArray(options.redactList) ? options.redactList.filter(Boolean) : [];
    if (this.token) this.redactList = [...this.redactList, this.token];
  }

  sanitize(text) {
    return redact(text, this.redactList);
  }

  async request(pathname, options = {}) {
    if (!this.token) {
      return { ok: false, status: null, data: null, headers: {}, error: { kind: "config", message: "token missing" } };
    }
    if (typeof pathname !== "string" || !pathname.startsWith("/") || pathname.startsWith("//")) {
      throw new Error("path must start with a single '/'");
    }
    let target;
    try {
      target = new URL(this.apiBase + pathname);
    } catch {
      return { ok: false, status: null, data: null, headers: {}, error: { kind: "config", message: "invalid request path" } };
    }
    if (options.params && typeof options.params === "object") {
      for (const [key, value] of Object.entries(options.params)) {
        if (value !== undefined && value !== null) target.searchParams.set(key, String(value));
      }
    }
    const method = options.method || "GET";
    const headers = {
      Accept: options.accept || DEFAULT_ACCEPT,
      Authorization: `Bearer ${this.token}`,
      "User-Agent": this.userAgent,
      "X-GitHub-Api-Version": "2022-11-28",
    };
    const maxAttempts = method === "GET" ? 2 : 1;
    let lastError = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(target, { method, headers, redirect: "manual", signal: controller.signal });
        const text = await res.text();
        let data = null;
        let parseError = false;
        if (text) {
          try { data = JSON.parse(text); } catch { parseError = true; }
        }
        const remaining = res.headers?.get?.("x-ratelimit-remaining");
        if (res.status >= 200 && res.status < 300) {
          if (parseError) {
            return { ok: false, status: res.status, data: null, headers: {}, error: { kind: "invalid_json", http_status: res.status, message: "response was not valid JSON" } };
          }
          return { ok: true, status: res.status, data, headers: { remaining, link: res.headers?.get?.("link") || null } };
        }
        const messageRaw = (data && typeof data === "object" && typeof data.message === "string")
          ? data.message
          : (text.slice(0, 200) || "request failed");
        let kind = errorKind(res.status);
        if (res.status === 403 && (remaining === "0" || /rate limit/i.test(messageRaw))) kind = "rate_limited";
        if (res.status >= 500) kind = "server_error";
        lastError = { kind, http_status: res.status, message: this.sanitize(messageRaw).slice(0, 300) };
        if (res.status >= 500 && attempt + 1 < maxAttempts) {
          await sleep(this.retryDelayMs);
          continue;
        }
        return { ok: false, status: res.status, data: parseError ? null : data, headers: { remaining }, error: lastError };
      } catch (err) {
        const aborted = controller.signal.aborted;
        const cause = err && err.cause;
        const detail = aborted
          ? `request timed out after ${this.timeoutMs} ms`
          : this.sanitize(`${err?.message || "fetch failed"}${cause?.code ? ` (${cause.code})` : ""}`);
        lastError = { kind: aborted ? "timeout" : "network", http_status: null, message: detail.slice(0, 300) };
        if (attempt + 1 < maxAttempts) {
          await sleep(this.retryDelayMs);
          continue;
        }
        return { ok: false, status: null, data: null, headers: {}, error: lastError };
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, status: null, data: null, headers: {}, error: lastError || { kind: "network", message: "request failed" } };
  }

  /** Follow page=1..maxPages until a short page is returned. Returns items + first error. */
  async paginate(pathname, options = {}) {
    const perPage = options.perPage || 100;
    const maxPages = options.maxPages || 10;
    const items = [];
    let pages = 0;
    for (let page = 1; page <= maxPages; page += 1) {
      const res = await this.request(pathname, {
        accept: options.accept,
        params: { ...(options.params || {}), per_page: perPage, page },
      });
      if (!res.ok) return { ok: false, items, error: res.error, status: res.status };
      if (!Array.isArray(res.data)) {
        return { ok: false, items, status: res.status, error: { kind: "invalid_response", http_status: res.status, message: "expected a JSON array" } };
      }
      pages += 1;
      items.push(...res.data);
      if (res.data.length < perPage) return { ok: true, items, pages, truncated: false };
    }
    return { ok: true, items, pages, truncated: true };
  }
}
