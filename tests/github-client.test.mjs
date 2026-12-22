import assert from "node:assert/strict";
import test from "node:test";
import { GitHubClient } from "../src/lib/github.mjs";
import { redact } from "../src/lib/util.mjs";
import { fakeFetch, TOKEN_GITHUB } from "./helpers.mjs";

test("redact removes exact secret strings and Authorization headers", () => {
  const token = "github_pat_SECRET_0123456789";
  const out = redact(`failed with Authorization: Bearer ${token} and raw ${token}`, [token]);
  assert.ok(!out.includes(token));
  assert.ok(out.includes("***"));
  assert.ok(!out.includes("Bearer github_pat_SECRET"));
});

test("GitHubClient sends bearer token only in Authorization and returns JSON data", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), auth: init.headers.Authorization, ua: init.headers["User-Agent"] });
    return new Response(JSON.stringify({ login: "ownerA" }), { status: 200, headers: { "x-ratelimit-remaining": "4999" } });
  };
  const client = new GitHubClient({ token: TOKEN_GITHUB, fetchImpl });
  const res = await client.request("/user");
  assert.equal(res.ok, true);
  assert.equal(res.data.login, "ownerA");
  assert.equal(res.headers.remaining, "4999");
  assert.equal(seen[0].auth, `Bearer ${TOKEN_GITHUB}`);
  assert.equal(seen[0].url, "https://api.github.com/user");
  assert.ok(!seen[0].url.includes(TOKEN_GITHUB));
});

test("HTTP errors map to kinds and never echo the token", async () => {
  const fetchImpl = async (url) => {
    const p = new URL(String(url)).pathname;
    if (p === "/rate") return new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 403, headers: { "x-ratelimit-remaining": "0" } });
    if (p === "/forbidden") return new Response(JSON.stringify({ message: `bad token ${TOKEN_GITHUB}` }), { status: 403 });
    if (p === "/missing") return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    if (p === "/boom") return new Response("upstream failure", { status: 502 });
    return new Response("{}", { status: 200 });
  };
  const client = new GitHubClient({ token: TOKEN_GITHUB, fetchImpl, retryDelayMs: 1 });
  const rate = await client.request("/rate");
  assert.equal(rate.ok, false);
  assert.equal(rate.error.kind, "rate_limited");
  assert.equal(rate.status, 403);
  const forbidden = await client.request("/forbidden");
  assert.equal(forbidden.error.kind, "forbidden");
  assert.ok(!forbidden.error.message.includes(TOKEN_GITHUB));
  assert.ok(forbidden.error.message.includes("***"));
  const missing = await client.request("/missing");
  assert.equal(missing.error.kind, "not_found");
  const boom = await client.request("/boom");
  assert.equal(boom.error.kind, "server_error");
  assert.equal(boom.error.http_status, 502);
});

test("network errors retry once for GET then return a sanitized network error", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    const err = new Error(`connect failed while using ${TOKEN_GITHUB}`);
    err.cause = { code: "ECONNRESET" };
    throw err;
  };
  const client = new GitHubClient({ token: TOKEN_GITHUB, fetchImpl, retryDelayMs: 1 });
  const res = await client.request("/user");
  assert.equal(res.ok, false);
  assert.equal(res.error.kind, "network");
  assert.equal(calls, 2);
  assert.ok(!res.error.message.includes(TOKEN_GITHUB));
  assert.ok(res.error.message.includes("ECONNRESET"));
});

test("timeouts surface as timeout errors without leaking credentials", async () => {
  const fetchImpl = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  });
  const client = new GitHubClient({ token: TOKEN_GITHUB, fetchImpl, timeoutMs: 15, retryDelayMs: 1 });
  const res = await client.request("/user");
  assert.equal(res.ok, false);
  assert.equal(res.error.kind, "timeout");
});

test("paginate follows short pages and reports errors with partial items", async () => {
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    const page = Number(u.searchParams.get("page"));
    if (u.pathname === "/items") {
      if (page === 1) return new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), { status: 200 });
      if (page === 2) return new Response(JSON.stringify([{ id: 3 }]), { status: 200 });
    }
    if (u.pathname === "/broken") {
      if (page === 1) return new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), { status: 200 });
      return new Response(JSON.stringify({ message: "boom" }), { status: 500 });
    }
    return new Response("{}", { status: 404 });
  };
  const client = new GitHubClient({ token: TOKEN_GITHUB, fetchImpl, retryDelayMs: 1 });
  const ok = await client.paginate("/items", { perPage: 2 });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.items.map((x) => x.id), [1, 2, 3]);
  assert.equal(ok.pages, 2);
  const broken = await client.paginate("/broken", { perPage: 2 });
  assert.equal(broken.ok, false);
  assert.equal(broken.items.length, 2);
  assert.equal(broken.error.kind, "server_error");
});
