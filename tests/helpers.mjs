import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const TOKEN_GITHUB = "tok_github_FIXTURE_0123456789abcdef";
export const TOKEN_GIT = "tok_git_FIXTURE_fedcba9876543210";
export const OWNER = "ownerA";

export function tempRoot(prefix = "growth-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function writeSecrets(root, githubToken = TOKEN_GITHUB, gitToken = TOKEN_GIT) {
  const file = path.join(root, "secrets.local.json");
  // BOM on purpose: the real shared secrets file carries a UTF-8 BOM.
  fs.writeFileSync(file, `\uFEFF${JSON.stringify({ github_token: githubToken, git_token: gitToken, smtp_password: "irrelevant" })}\n`, "utf8");
  return file;
}

export function writeBaseline(root, { date = "2026-12-20", stars = 1, forks = 1, repos = 2 } = {}) {
  writeJson(path.join(root, "baseline", "history_baseline.json"), {
    date, total_stars: stars, total_forks: forks, total_repos: repos, source: "fixture",
  });
}

export function makeRepo(name, overrides = {}) {
  return {
    id: Math.abs([...name].reduce((a, c) => a * 31 + c.charCodeAt(0), 7)) % 1000000,
    name,
    full_name: `${OWNER}/${name}`,
    owner: { login: OWNER },
    html_url: `https://github.com/${OWNER}/${name}`,
    description: `${name} fixture repo`,
    homepage: null,
    language: "JavaScript",
    topics: ["fixture"],
    stargazers_count: 0,
    forks_count: 0,
    open_issues_count: 0,
    subscribers_count: 0,
    pushed_at: "2026-12-20T00:00:00Z",
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    archived: false,
    disabled: false,
    fork: false,
    private: false,
    has_pages: false,
    default_branch: "main",
    ...overrides,
  };
}

export function makeRun(name, conclusion, updatedAt, id = Math.floor(Math.random() * 1e9), repo = "profile") {
  return {
    id, name, event: "schedule", status: "completed", conclusion,
    created_at: updatedAt, updated_at: updatedAt,
    html_url: `https://github.com/${OWNER}/${repo}/actions/runs/${id}`,
    head_branch: "main",
  };
}

export function baseFixture() {
  return {
    tokens: { github: TOKEN_GITHUB, git: TOKEN_GIT, ownerLogin: OWNER, gitLogin: OWNER },
    repos: [
      makeRepo("alpha", { stargazers_count: 3, forks_count: 1, open_issues_count: 2 }),
      makeRepo("beta"),
      makeRepo("profile"),
      makeRepo("gamma-fork", { fork: true, stargazers_count: 99, forks_count: 99 }),
      makeRepo("other", { owner: { login: "someoneelse" }, full_name: "someoneelse/other", stargazers_count: 50 }),
    ],
    releases: {
      alpha: [{ tag_name: "v1.0.0", name: "v1", draft: false, prerelease: false, html_url: `https://github.com/${OWNER}/alpha/releases/tag/v1.0.0`, published_at: "2026-12-01T00:00:00Z" }],
      beta: [],
      profile: [],
    },
    workflows: {
      alpha: [{ id: 101, name: "CI", path: ".github/workflows/ci.yml", state: "active", html_url: `https://github.com/${OWNER}/alpha/actions/workflows/ci.yml`, updated_at: "2026-12-01T00:00:00Z" }],
      profile: [
        { id: 102, name: "stats", path: ".github/workflows/stats.yml", state: "active", html_url: `https://github.com/${OWNER}/profile/actions/workflows/stats.yml`, updated_at: "2026-12-01T00:00:00Z" },
        { id: 103, name: "skill-radar", path: ".github/workflows/skill-radar.yml", state: "active", html_url: `https://github.com/${OWNER}/profile/actions/workflows/skill-radar.yml`, updated_at: "2026-12-01T00:00:00Z" },
      ],
    },
    runs: {
      alpha: [],
      beta: [],
      profile: [
        makeRun("stats", "failure", "2026-12-21T07:29:46Z", 50751660873),
        makeRun("skill-radar", "success", "2026-12-20T01:03:34Z", 50706558469),
        makeRun("stats", "failure", "2026-12-01T07:00:00Z", 50000000001),
      ],
    },
    stargazers: {
      alpha: [
        { login: "alice", starred_at: "2026-12-20T10:00:00Z" },
        { login: "bob", starred_at: "2026-12-21T10:00:00Z" },
        { login: "ownerA", starred_at: "2026-08-02T00:00:00Z" },
      ],
    },
    forks: {
      alpha: [{ full_name: "carol/alpha", html_url: "https://github.com/carol/alpha", created_at: "2026-12-19T00:00:00Z", owner: { login: "carol" } }],
    },
    traffic: {
      alpha: {
        views: { status: 200, body: { count: 75, uniques: 41, views: [
          { timestamp: "2026-12-20T00:00:00Z", count: 10, uniques: 5 },
          { timestamp: "2026-12-21T00:00:00Z", count: 5, uniques: 3 },
        ] } },
        clones: { status: 200, body: { count: 7, uniques: 6, clones: [
          { timestamp: "2026-12-20T00:00:00Z", count: 4, uniques: 4 },
          { timestamp: "2026-12-21T00:00:00Z", count: 3, uniques: 2 },
        ] } },
        referrers: { status: 200, body: [
          { referrer: "github.com", count: 20, uniques: 12 },
          { referrer: "Baidu", count: 2, uniques: 2 },
        ] },
        popular_paths: { status: 200, body: [
          { path: `/${OWNER}/alpha`, title: "Overview", count: 30, uniques: 20 },
        ] },
      },
      beta: {
        views: { status: 404, body: { message: "Not Found" } },
        clones: { status: 403, body: { message: "Resource not accessible by personal access token" } },
        referrers: { status: 200, body: [] },
        popular_paths: { status: 200, body: [] },
      },
      // profile uses default zero traffic
    },
  };
}

const TRAFFIC_PATHS = {
  views: "/traffic/views",
  clones: "/traffic/clones",
  referrers: "/traffic/popular/referrers",
  popular_paths: "/traffic/popular/paths",
};

/**
 * Returns a handler (url, init) -> {status, body, headers} emulating GitHub REST.
 * No real network involved. Unknown routes return 404 JSON.
 */
export function fixtureHandler(config) {
  const cfg = structuredClone(config);
  return async (urlString, init = {}) => {
    const url = new URL(urlString);
    const auth = String(init.headers?.Authorization || init.headers?.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    const pathname = decodeURIComponent(url.pathname);
    const json = (status, body, headers = {}) => ({ status, body, headers: { "content-type": "application/json", ...headers } });
    const validGithub = cfg.validGithubToken || cfg.tokens.github;
    const validGit = cfg.validGitToken || cfg.tokens.git;

    if (pathname === "/user") {
      if (token === validGithub) return json(200, { login: cfg.tokens.ownerLogin });
      if (token === validGit) return json(200, { login: cfg.tokens.gitLogin || cfg.tokens.ownerLogin });
      return json(401, { message: "Bad credentials" });
    }
    if (pathname === "/user/repos") {
      if (token !== validGithub) return json(401, { message: "Bad credentials" });
      return json(200, cfg.repos);
    }
    const m = pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (!m) return json(404, { message: "Not Found" });
    const owner = m[1];
    const repo = m[2];
    const rest = m[3] || "";
    const known = cfg.repos.some((r) => r.name === repo && r.owner?.login === owner);
    if (!known && !rest.startsWith("/traffic/")) return json(404, { message: "Not Found" });

    if (rest === "/releases") {
      if (token !== validGithub) return json(403, { message: "Resource not accessible by personal access token" });
      return json(200, cfg.releases?.[repo] || []);
    }
    if (rest === "/actions/workflows") {
      if (token !== validGithub) return json(403, { message: "Resource not accessible by personal access token" });
      const workflows = cfg.workflows?.[repo] || [];
      return json(200, { total_count: workflows.length, workflows });
    }
    if (rest === "/actions/runs") {
      if (token !== validGithub) return json(403, { message: "Resource not accessible by personal access token" });
      const runs = cfg.runs?.[repo] || [];
      return json(200, { total_count: runs.length, workflow_runs: runs });
    }
    if (rest === "/forks") {
      if (token !== validGithub) return json(403, { message: "Resource not accessible by personal access token" });
      return json(200, cfg.forks?.[repo] || []);
    }
    if (rest === "/stargazers") {
      const accept = String(init.headers?.Accept || init.headers?.accept || "");
      if (token !== validGit) return json(403, { message: "Resource not accessible by personal access token" });
      if (!accept.includes("star+json")) return json(200, (cfg.stargazers?.[repo] || []).map((s) => ({ login: s.login })));
      const err = cfg.stargazerErrors?.[repo];
      if (err) return json(err.status, err.body || { message: "error" });
      return json(200, (cfg.stargazers?.[repo] || []).map((s) => ({ starred_at: s.starred_at, user: { login: s.login } })));
    }
    for (const [kind, suffix] of Object.entries(TRAFFIC_PATHS)) {
      if (rest === suffix) {
        if (token !== validGit) return json(403, { message: "Resource not accessible by personal access token" });
        if (cfg.trafficRawErrors?.[`${repo}:${kind}`]) {
          const e = cfg.trafficRawErrors[`${repo}:${kind}`];
          return json(e.status, e.body || { message: "error" }, e.headers || {});
        }
        const plan = cfg.traffic?.[repo]?.[kind];
        if (plan) return json(plan.status, plan.body, plan.headers || {});
        if (kind === "views") return json(200, { count: 0, uniques: 0, views: [] });
        if (kind === "clones") return json(200, { count: 0, uniques: 0, clones: [] });
        return json(200, []);
      }
    }
    return json(404, { message: "Not Found" });
  };
}

/** Adapter for GitHubClient.fetchImpl (in-process, no sockets). */
export function fakeFetch(handler) {
  return async (url, init) => {
    const r = await handler(String(url), init);
    return new Response(JSON.stringify(r.body ?? null), { status: r.status || 200, headers: r.headers || { "content-type": "application/json" } });
  };
}

/** Loopback HTTP stub for CLI end-to-end tests. Binds 127.0.0.1 on an ephemeral port. */
export async function startStub(configOrHandler) {
  const cfg = typeof configOrHandler === "function" ? null : structuredClone(configOrHandler);
  const handler = typeof configOrHandler === "function" ? configOrHandler : fixtureHandler(cfg);
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let r;
    try {
      r = await handler(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
    } catch {
      r = { status: 500, body: { message: "stub error" } };
    }
    res.writeHead(r.status || 200, { "content-type": "application/json", ...(r.headers || {}) });
    res.end(JSON.stringify(r.body ?? null));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
