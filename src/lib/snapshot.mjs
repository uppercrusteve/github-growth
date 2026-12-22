import fs from "node:fs";
import path from "node:path";
import { GitHubClient, STAR_ACCEPT } from "./github.mjs";
import { atomicWriteJson, clip, isValidDate, localDate, localIso, mapLimit, readJsonFile, sumBy } from "./util.mjs";

export const SCHEMA_VERSION = 1;
export const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure"]);
const FAILURE_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;
export const FAILURE_REPORT_MS = 7 * 24 * 60 * 60 * 1000;
const TRAFFIC_KEYS = ["views", "clones", "referrers", "popular_paths"];

function failMetric(res, extra = {}) {
  const status = res.status;
  const transient = res.error?.kind === "rate_limited" || res.error?.kind === "server_error" || res.error?.kind === "timeout" || res.error?.kind === "network";
  return {
    status: (status === 403 || status === 404) && !transient ? "unavailable" : "error",
    http_status: typeof status === "number" ? status : null,
    error_kind: res.error?.kind || "error",
    message: clip(res.error?.message || "request failed", 200),
    ...extra,
  };
}

function normalizeReleases(res) {
  if (!res.ok) return failMetric(res);
  if (!Array.isArray(res.data)) {
    return { status: "error", http_status: res.status, error_kind: "invalid_response", message: "expected a JSON array" };
  }
  const latest = res.data.find((r) => r && !r.draft) || null;
  return {
    status: "ok",
    count: res.data.length,
    count_truncated: res.data.length >= 100,
    latest: latest ? {
      tag_name: clip(latest.tag_name, 80),
      name: clip(latest.name, 120),
      published_at: latest.published_at || null,
      html_url: latest.html_url || null,
      prerelease: Boolean(latest.prerelease),
    } : null,
  };
}

function normalizeRuns(res, nowMs) {
  if (!res.ok) return failMetric(res);
  const runs = res.data && Array.isArray(res.data.workflow_runs) ? res.data.workflow_runs : null;
  if (!runs) return { status: "error", http_status: res.status, error_kind: "invalid_response", message: "missing workflow_runs" };
  const normalized = runs
    .filter((r) => r && typeof r === "object")
    .map((r) => ({
      id: r.id ?? null,
      name: clip(r.name || "workflow", 80),
      event: clip(r.event || "", 40),
      status: r.status || "unknown",
      conclusion: r.conclusion ?? null,
      created_at: r.created_at || null,
      updated_at: r.updated_at || null,
      html_url: typeof r.html_url === "string" && r.html_url.startsWith("https://") ? r.html_url : null,
      head_branch: clip(r.head_branch || "", 80),
    }));
  const latest = normalized[0] || null;
  // Newest observed run for each workflow (API returns runs newest-first). This
  // is what decides whether a workflow is still failing or has recovered;
  // failed_runs below is only the historical failure log used for counting.
  const latestByWorkflow = [];
  const seenWorkflow = new Set();
  for (const run of normalized) {
    if (seenWorkflow.has(run.name)) continue;
    seenWorkflow.add(run.name);
    latestByWorkflow.push(run);
  }
  const failedRuns = normalized.filter((r) => {
    if (!FAILED_CONCLUSIONS.has(r.conclusion)) return false;
    const ts = Date.parse(r.updated_at || r.created_at || "");
    return Number.isFinite(ts) && ts >= nowMs - FAILURE_LOOKBACK_MS;
  }).slice(0, 30);
  return {
    status: "ok",
    total_count: typeof res.data.total_count === "number" ? res.data.total_count : normalized.length,
    fetched_runs: normalized.length,
    latest_run: latest,
    latest_by_workflow: latestByWorkflow,
    failed_runs: failedRuns,
  };
}

function normalizeWorkflows(res) {
  if (!res.ok) return failMetric(res);
  const workflows = res.data && Array.isArray(res.data.workflows) ? res.data.workflows : null;
  if (!workflows) return { status: "error", http_status: res.status, error_kind: "invalid_response", message: "missing workflows" };
  return {
    status: "ok",
    total_count: typeof res.data.total_count === "number" ? res.data.total_count : workflows.length,
    items: workflows.filter((w) => w && typeof w === "object").map((w) => ({
      id: w.id ?? null,
      name: clip(w.name || "workflow", 80),
      path: clip(w.path || "", 160),
      state: w.state || "unknown",
      updated_at: w.updated_at || null,
      html_url: typeof w.html_url === "string" && w.html_url.startsWith("https://") ? w.html_url : null,
    })),
  };
}

async function collectStargazers(client, repoPath, stars) {
  if (stars === 0) return { status: "ok", items: [], truncated: false };
  const res = await client.paginate(`${repoPath}/stargazers`, { accept: STAR_ACCEPT, perPage: 100, maxPages: 10 });
  if (!res.ok) return failMetric(res, { items: null });
  const items = res.items
    .filter((x) => x && typeof x === "object")
    .map((x) => ({
      login: typeof x.user?.login === "string" ? x.user.login : (typeof x.login === "string" ? x.login : null),
      starred_at: typeof x.starred_at === "string" ? x.starred_at : null,
    }))
    .filter((x) => x.login);
  return { status: "ok", items, truncated: Boolean(res.truncated) };
}

async function collectForks(client, repoPath, forks) {
  if (forks === 0) return { status: "ok", items: [], truncated: false };
  const res = await client.paginate(`${repoPath}/forks`, { params: { sort: "newest" }, perPage: 100, maxPages: 5 });
  if (!res.ok) return failMetric(res, { items: null });
  const items = res.items
    .filter((x) => x && typeof x === "object")
    .map((x) => ({
      full_name: typeof x.full_name === "string" ? x.full_name : null,
      html_url: typeof x.html_url === "string" && x.html_url.startsWith("https://") ? x.html_url : null,
      created_at: typeof x.created_at === "string" ? x.created_at : null,
      owner: typeof x.owner?.login === "string" ? x.owner.login : null,
    }))
    .filter((x) => x.full_name);
  return { status: "ok", items, truncated: Boolean(res.truncated) };
}

function trafficFailure(res, kind) {
  const base = failMetric(res);
  return kind === "views" || kind === "clones"
    ? { ...base, count: null, uniques: null, window_days: 14, daily: null }
    : { ...base, items: null };
}

async function collectTrafficMetric(client, repoPath, kind) {
  const endpoints = {
    views: "/traffic/views",
    clones: "/traffic/clones",
    referrers: "/traffic/popular/referrers",
    popular_paths: "/traffic/popular/paths",
  };
  const res = await client.request(repoPath + endpoints[kind]);
  if (!res.ok) return trafficFailure(res, kind);
  const data = res.data;
  if (kind === "views" || kind === "clones") {
    const seriesKey = kind; // "views" | "clones"
    const series = data && Array.isArray(data[seriesKey]) ? data[seriesKey] : null;
    if (!data || typeof data.count !== "number" || typeof data.uniques !== "number" || !series) {
      return { status: "error", http_status: res.status, error_kind: "invalid_response", message: `missing ${kind} fields`, count: null, uniques: null, window_days: 14, daily: null };
    }
    return {
      status: "ok",
      count: data.count,
      uniques: data.uniques,
      window_days: 14,
      daily: series
        .filter((b) => b && typeof b.timestamp === "string")
        .map((b) => ({
          date: b.timestamp.slice(0, 10),
          count: typeof b.count === "number" ? b.count : 0,
          uniques: typeof b.uniques === "number" ? b.uniques : 0,
        })),
    };
  }
  if (!Array.isArray(data)) {
    return { status: "error", http_status: res.status, error_kind: "invalid_response", message: "expected a JSON array", items: null };
  }
  if (kind === "referrers") {
    return {
      status: "ok",
      items: data.map((r) => ({ referrer: clip(r.referrer, 120), count: Number(r.count) || 0, uniques: Number(r.uniques) || 0 }))
        .sort((a, b) => b.count - a.count || b.uniques - a.uniques),
    };
  }
  return {
    status: "ok",
    items: data.map((p) => ({ path: clip(p.path, 200), title: clip(p.title, 120), count: Number(p.count) || 0, uniques: Number(p.uniques) || 0 }))
      .sort((a, b) => b.count - a.count || b.uniques - a.uniques),
  };
}

function emptyTrafficMetrics(reason) {
  const failure = (kind) => {
    const base = { status: "unavailable", http_status: null, error_kind: "auth", message: clip(reason, 200) };
    return kind === "views" || kind === "clones"
      ? { ...base, count: null, uniques: null, window_days: 14, daily: null }
      : { ...base, items: null };
  };
  return { views: failure("views"), clones: failure("clones"), referrers: failure("referrers"), popular_paths: failure("popular_paths") };
}

function sanitizeRepo(r, ownerLogin) {
  return {
    name: r.name,
    full_name: `${ownerLogin}/${r.name}`,
    html_url: typeof r.html_url === "string" ? r.html_url : `https://github.com/${ownerLogin}/${r.name}`,
    description: clip(r.description ?? "", 300),
    homepage: typeof r.homepage === "string" && r.homepage.trim() ? clip(r.homepage, 200) : null,
    language: r.language || null,
    topics: Array.isArray(r.topics) ? r.topics.slice(0, 20).map((t) => clip(t, 50)) : [],
    stars: Number(r.stargazers_count) || 0,
    forks: Number(r.forks_count) || 0,
    open_issues: Number(r.open_issues_count) || 0,
    watchers: typeof r.subscribers_count === "number" ? r.subscribers_count : null,
    pushed_at: r.pushed_at || null,
    created_at: r.created_at || null,
    updated_at: r.updated_at || null,
    archived: Boolean(r.archived),
    disabled: Boolean(r.disabled),
    fork: false,
    private: Boolean(r.private),
    has_pages: Boolean(r.has_pages),
    default_branch: r.default_branch || null,
  };
}

async function collectOneRepo(client, trafficClient, trafficAuthFail, rawRepo, ownerLogin, nowMs) {
  const repo = sanitizeRepo(rawRepo, ownerLogin);
  const repoPath = `/repos/${encodeURIComponent(ownerLogin)}/${encodeURIComponent(repo.name)}`;
  const errors = [];
  const pushErr = (scope, metric) => {
    if (metric.status !== "ok") {
      errors.push({ scope, repo: repo.full_name, http_status: metric.http_status ?? null, kind: metric.error_kind || "error", message: metric.message || "unavailable" });
    }
  };

  const releases = normalizeReleases(await client.request(`${repoPath}/releases`, { params: { per_page: 100 } }));
  pushErr("releases", releases);

  const workflows = normalizeWorkflows(await client.request(`${repoPath}/actions/workflows`, { params: { per_page: 100 } }));
  pushErr("workflows", workflows);

  const actions = normalizeRuns(await client.request(`${repoPath}/actions/runs`, { params: { per_page: 100 } }), nowMs);
  pushErr("actions", actions);

  const forkList = await collectForks(client, repoPath, repo.forks);
  pushErr("forks_list", forkList);

  let stargazers;
  if (repo.stars === 0) {
    stargazers = { status: "ok", items: [], truncated: false };
  } else if (!trafficClient) {
    stargazers = { status: "error", http_status: null, error_kind: "auth", message: trafficAuthFail || "git_token unavailable", items: null };
  } else {
    stargazers = await collectStargazers(trafficClient, repoPath, repo.stars);
  }
  pushErr("stargazers", stargazers);

  let traffic;
  if (!trafficClient) {
    const metrics = emptyTrafficMetrics(trafficAuthFail || "git_token unavailable");
    traffic = { status: "unavailable", token: "git_token", ...metrics };
    for (const key of TRAFFIC_KEYS) pushErr(`traffic.${key}`, metrics[key]);
  } else {
    const metrics = {};
    for (const key of TRAFFIC_KEYS) {
      metrics[key] = await collectTrafficMetric(trafficClient, repoPath, key);
      pushErr(`traffic.${key}`, metrics[key]);
    }
    const okCount = TRAFFIC_KEYS.filter((k) => metrics[k].status === "ok").length;
    traffic = { status: okCount === TRAFFIC_KEYS.length ? "ok" : okCount === 0 ? "unavailable" : "partial", token: "git_token", ...metrics };
  }

  return { repo: { ...repo, releases, workflows, actions, forks_list: forkList, stargazers, traffic }, errors };
}

/**
 * Collect a raw snapshot from the GitHub REST API.
 * Returns {ok:true, snapshot} or {ok:false, fatal, errors}. A fatal inventory or
 * authentication failure never fabricates totals.
 */
export async function collectSnapshot(options) {
  const {
    githubToken, gitToken, apiBase, fetchImpl, timeoutMs, retryDelayMs,
    now = new Date(), date = localDate(now), concurrency = 5,
  } = options;
  if (!isValidDate(date)) throw new Error(`invalid date: ${date}`);
  const nowMs = now.getTime();
  const secretsList = [githubToken, gitToken].filter(Boolean);
  const baseOptions = { apiBase, fetchImpl, timeoutMs, retryDelayMs, redactList: secretsList };

  const client = new GitHubClient({ ...baseOptions, token: githubToken });
  const userRes = await client.request("/user");
  if (!userRes.ok) {
    return { ok: false, fatal: { scope: "auth.github_token", error: userRes.error, status: userRes.status ?? null }, errors: [] };
  }
  const ownerLogin = userRes.data?.login;
  if (typeof ownerLogin !== "string" || !ownerLogin) {
    return { ok: false, fatal: { scope: "auth.github_token", error: { kind: "invalid_response", message: "missing login in /user" }, status: userRes.status ?? null }, errors: [] };
  }

  const inventory = await client.paginate("/user/repos", { params: { affiliation: "owner", sort: "updated" }, perPage: 100, maxPages: 10 });
  if (!inventory.ok) {
    return { ok: false, fatal: { scope: "inventory", error: inventory.error, status: inventory.status ?? null }, errors: [] };
  }
  const ownerLower = ownerLogin.toLowerCase();
  const seen = new Map();
  for (const r of inventory.items) {
    if (!r || typeof r !== "object" || typeof r.name !== "string") continue;
    if (r.fork === true) continue;
    if (String(r.owner?.login || "").toLowerCase() !== ownerLower) continue;
    if (!seen.has(r.name)) seen.set(r.name, r);
  }
  const rawRepos = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));

  const trafficClient = new GitHubClient({ ...baseOptions, token: gitToken });
  const tUser = await trafficClient.request("/user");
  let usableTrafficClient = trafficClient;
  let trafficAuth = { ok: tUser.ok, login: tUser.ok ? (tUser.data?.login || null) : null, status: tUser.status ?? null };
  let trafficAuthFail = null;
  if (!tUser.ok) {
    usableTrafficClient = null;
    trafficAuthFail = `git_token auth failed: ${tUser.error?.message || "unauthorized"}`.slice(0, 200);
  }

  const results = await mapLimit(rawRepos, Math.max(1, concurrency), (rawRepo) =>
    collectOneRepo(client, usableTrafficClient, trafficAuthFail, rawRepo, ownerLogin, nowMs));

  const repos = results.map((r) => r.repo);
  const errors = results.flatMap((r) => r.errors);
  const totals = {
    repos: repos.length,
    stars: sumBy(repos, (r) => r.stars),
    forks: sumBy(repos, (r) => r.forks),
    open_issues: sumBy(repos, (r) => r.open_issues),
  };
  const snapshot = {
    schema_version: SCHEMA_VERSION,
    date,
    captured_at: localIso(now),
    captured_at_utc: now.toISOString(),
    timezone: "Asia/Shanghai",
    owner: ownerLogin,
    status: errors.length === 0 ? "ok" : "partial",
    inventory: { pages: inventory.pages, truncated: Boolean(inventory.truncated), scope: "owned non-fork repositories visible to github_token" },
    tokens_used: {
      inventory_stars_forks_forks_list: "github_token",
      traffic_and_stargazer_identities: "git_token",
    },
    traffic_token_login: trafficAuth.login,
    totals,
    repos,
    errors,
  };
  return { ok: true, snapshot };
}

export function summarizeSnapshot(s) {
  return {
    date: s.date,
    captured_at: s.captured_at,
    status: s.status,
    stars: s.totals?.stars ?? null,
    forks: s.totals?.forks ?? null,
    repos: s.totals?.repos ?? null,
  };
}

function delta(current, ref) {
  if (!ref) return null;
  return {
    stars_delta: current.stars - ref.stars,
    forks_delta: current.forks - ref.forks,
    repos_delta: current.repos - ref.repos,
  };
}

function forkChanged(a, b) {
  const norm = (runs) => runs.map((r) => `${r.id ?? ""}|${r.name}|${r.conclusion}|${r.updated_at || ""}`).sort().join("\n");
  return norm(a) !== norm(b);
}

function diffSources(current, prev) {
  const curStars = [];
  const prevStars = new Set();
  const curForks = [];
  const prevForks = new Set();
  let starsComparable = true;
  let forksComparable = true;
  for (const r of prev.repos || []) {
    if (r.stargazers?.status === "ok") for (const s of r.stargazers.items || []) prevStars.add(`${r.name}:${s.login}`);
    if (r.forks_list?.status === "ok") for (const f of r.forks_list.items || []) prevForks.add(`${r.name}:${f.full_name}`);
  }
  for (const r of current.repos || []) {
    const sOk = r.stargazers?.status === "ok";
    const prevRepo = (prev.repos || []).find((p) => p.name === r.name);
    const prevSOk = prevRepo ? prevRepo.stargazers?.status === "ok" : true;
    if (sOk && prevSOk) {
      for (const s of r.stargazers.items || []) {
        if (!prevStars.has(`${r.name}:${s.login}`)) curStars.push({ repo: r.name, login: s.login, starred_at: s.starred_at });
      }
    } else if (r.stars > 0 || (prevRepo && prevRepo.stars > 0)) {
      starsComparable = false;
    }
    const fOk = r.forks_list?.status === "ok";
    const prevFOk = prevRepo ? prevRepo.forks_list?.status === "ok" : true;
    if (fOk && prevFOk) {
      for (const f of r.forks_list.items || []) {
        if (!prevForks.has(`${r.name}:${f.full_name}`)) curForks.push({ repo: r.name, full_name: f.full_name, created_at: f.created_at, owner: f.owner });
      }
    } else if (r.forks > 0 || (prevRepo && prevRepo.forks > 0)) {
      forksComparable = false;
    }
  }
  return {
    prev_captured_at: prev.captured_at || null,
    prev_date: prev.date || null,
    new_stargazers: curStars,
    new_forks: curForks,
    stargazers_status: starsComparable ? "ok" : "partial",
    forks_status: forksComparable ? "ok" : "partial",
  };
}

function newReleases(current, prev) {
  const out = [];
  if (!prev) return out;
  for (const r of current.repos || []) {
    if (r.releases?.status !== "ok" || !r.releases.latest) continue;
    const prevRepo = (prev.repos || []).find((p) => p.name === r.name);
    const prevTag = prevRepo?.releases?.status === "ok" ? prevRepo.releases.latest?.tag_name ?? null : undefined;
    if (prevTag !== undefined && prevTag !== r.releases.latest.tag_name) {
      out.push({ repo: r.name, tag: r.releases.latest.tag_name, published_at: r.releases.latest.published_at, html_url: r.releases.latest.html_url });
    }
  }
  return out;
}

function trafficFingerprint(s) {
  const rows = [];
  for (const r of s.repos || []) {
    const t = r.traffic || {};
    const part = (m) => (m && m.status === "ok" ? (m.items ? JSON.stringify(m.items) : `${m.count}/${m.uniques}`) : `!${m?.status || "missing"}:${m?.http_status ?? ""}`);
    rows.push(`${r.name}|${part(t.views)}|${part(t.clones)}|${part(t.referrers)}|${part(t.popular_paths)}`);
  }
  return rows.join("\n");
}

function failedFingerprint(s) {
  const rows = [];
  for (const r of s.repos || []) {
    const a = r.actions;
    const latestWf = (a?.latest_by_workflow || []).map((w) => `${w.name}:${w.conclusion}:${w.updated_at || ""}`).join(",");
    rows.push(`${r.name}|${a?.status || "missing"}|${latestWf}|${a?.status === "ok" ? forkChanged(a.failed_runs || [], []) : ""}|${(a?.failed_runs || []).map((f) => `${f.id}:${f.conclusion}`).join(",")}`);
  }
  return rows.join("\n");
}

function errorsFingerprint(s) {
  return (s.errors || []).map((e) => `${e.scope}|${e.repo || ""}|${e.http_status ?? ""}|${e.kind || ""}|${e.message || ""}`).sort().join("\n");
}

/**
 * Attach multi-basis comparisons to a freshly collected snapshot.
 * priors: other canonical snapshots (full objects) already stored on disk.
 */
export function finalizeSnapshot(snapshot, { priors = [], baseline = null } = {}) {
  const cur = { date: snapshot.date, captured_at: snapshot.captured_at, stars: snapshot.totals.stars, forks: snapshot.totals.forks, repos: snapshot.totals.repos };
  const earlierOrSame = priors.filter((p) => p.date <= snapshot.date);
  const todayPrior = earlierOrSame.filter((p) => p.date === snapshot.date).sort((a, b) => String(a.captured_at).localeCompare(String(b.captured_at))).at(-1) || null;
  const older = earlierOrSame.filter((p) => p.date < snapshot.date).sort((a, b) => (a.date === b.date ? String(a.captured_at).localeCompare(String(b.captured_at)) : a.date.localeCompare(b.date))).at(-1) || null;
  const dayFirstSummary = todayPrior ? (todayPrior.day_first || summarizeSnapshot(todayPrior)) : null;
  const prevFull = todayPrior || older;
  const prevSummary = prevFull ? summarizeSnapshot(prevFull) : null;

  const vsDayFirst = dayFirstSummary ? { ref_date: dayFirstSummary.date, ref_captured_at: dayFirstSummary.captured_at, ref_stars: dayFirstSummary.stars, ref_forks: dayFirstSummary.forks, ...delta(cur, dayFirstSummary) } : null;
  const vsPrev = prevSummary ? { ref_date: prevSummary.date, ref_captured_at: prevSummary.captured_at, same_day: prevSummary.date === snapshot.date, ref_stars: prevSummary.stars, ref_forks: prevSummary.forks, ...delta(cur, prevSummary) } : null;
  let vsBaseline = null;
  if (baseline && Number.isFinite(baseline.total_stars) && Number.isFinite(baseline.total_forks)) {
    vsBaseline = {
      basis_date: baseline.date || null,
      baseline_stars: baseline.total_stars,
      baseline_forks: baseline.total_forks,
      baseline_repos: Number.isFinite(baseline.total_repos) ? baseline.total_repos : null,
      stars_delta: cur.stars - baseline.total_stars,
      forks_delta: cur.forks - baseline.total_forks,
      repos_delta: Number.isFinite(baseline.total_repos) ? cur.repos - baseline.total_repos : null,
    };
  }

  snapshot.day_first = todayPrior ? (todayPrior.day_first || summarizeSnapshot(todayPrior)) : summarizeSnapshot(snapshot);
  snapshot.comparisons = { vs_day_first: vsDayFirst, vs_prev_snapshot: vsPrev, vs_history_baseline: vsBaseline };
  snapshot.changes = {
    has_prev: Boolean(prevFull),
    vs_prev: vsPrev,
    growth_sources: prevFull ? diffSources(snapshot, prevFull) : null,
    new_releases: prevFull ? newReleases(snapshot, prevFull) : [],
    quiet: null,
  };
  let quiet = null;
  if (prevFull && vsPrev) {
    const src = snapshot.changes.growth_sources;
    const srcQuiet = src.new_stargazers.length === 0 && src.new_forks.length === 0;
    const trafficQuiet = trafficFingerprint(snapshot) === trafficFingerprint(prevFull);
    const actionsQuiet = failedFingerprint(snapshot) === failedFingerprint(prevFull);
    const errorsQuiet = errorsFingerprint(snapshot) === errorsFingerprint(prevFull);
    quiet = vsPrev.stars_delta === 0 && vsPrev.forks_delta === 0 && srcQuiet && trafficQuiet && actionsQuiet && errorsQuiet;
  }
  snapshot.changes.quiet = quiet;
  return snapshot;
}

export function snapshotPath(dataDir, date) {
  return path.join(dataDir, `${date}.json`);
}

export function loadSnapshots(dataDir) {
  if (!fs.existsSync(dataDir)) return [];
  const names = fs.readdirSync(dataDir).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n));
  const out = [];
  for (const name of names) {
    try {
      const parsed = readJsonFile(path.join(dataDir, name));
      if (parsed && parsed.date === name.slice(0, 10) && parsed.totals && Array.isArray(parsed.repos)) out.push(parsed);
    } catch { /* skip corrupt prior snapshot; report will flag missing date */ }
  }
  return out;
}

export function loadBaseline(projectRoot) {
  const file = path.join(projectRoot, "baseline", "history_baseline.json");
  if (!fs.existsSync(file)) return null;
  try {
    const b = readJsonFile(file);
    return b && Number.isFinite(b.total_stars) && Number.isFinite(b.total_forks) ? b : null;
  } catch {
    return null;
  }
}

export function failedPath(dataDir, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:.]/g, "");
  return path.join(dataDir, "failed", `${stamp}-${process.pid}.json`);
}

export function saveFailedAttempt({ date, now = new Date(), fatal, snapshot = null }, dataDir) {
  const file = failedPath(dataDir, now);
  atomicWriteJson(file, {
    status: "failed",
    date,
    captured_at: localIso(now),
    captured_at_utc: now.toISOString(),
    totals: null,
    fatal: fatal || { scope: "unknown", error: { kind: "error", message: "snapshot failed" } },
    note: "Core inventory/auth failed. Totals are null, not zero. No canonical snapshot was overwritten.",
    ...(snapshot ? { partial: snapshot } : {}),
  });
  return file;
}

export function failuresForDate(dataDir, date) {
  const dir = path.join(dataDir, "failed");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const f = readJsonFile(path.join(dir, name));
      if (f && f.date === date && f.status === "failed") out.push({ ...f, file: path.join(dir, name) });
    } catch { /* ignore corrupt failed log */ }
  }
  return out;
}

/**
 * Full snapshot command: collect, compare against priors + baseline, write atomically.
 * Generic failure: failed attempt goes to data/failed/, canonical stays untouched (or absent).
 */
export async function runSnapshot({ projectRoot, githubToken, gitToken, apiBase, fetchImpl, now = new Date(), date = localDate(now), timeoutMs, retryDelayMs, concurrency = 5 }) {
  const dataDir = path.join(projectRoot, "data");
  const baseline = loadBaseline(projectRoot);
  const collected = await collectSnapshot({ githubToken, gitToken, apiBase, fetchImpl, now, date, timeoutMs, retryDelayMs, concurrency });
  if (!collected.ok) {
    const file = saveFailedAttempt({ date, now, fatal: collected.fatal }, dataDir);
    return { ok: false, exitCode: 2, date, failedPath: file, fatal: collected.fatal };
  }
  const priors = loadSnapshots(dataDir).filter((p) => p.date <= date);
  finalizeSnapshot(collected.snapshot, { priors, baseline });
  const file = snapshotPath(dataDir, date);
  atomicWriteJson(file, collected.snapshot);
  return { ok: true, exitCode: 0, date, snapshot: collected.snapshot, path: file };
}

/** Distinct calendar dates that have at least one failed attempt (helper for status). */
export function failedDates(dataDir) {
  const dir = path.join(dataDir, "failed");
  if (!fs.existsSync(dir)) return [];
  const dates = new Set();
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    try {
      const f = readJsonFile(path.join(dir, name));
      if (f && f.status === "failed" && f.date) dates.add(f.date);
    } catch { /* ignore */ }
  }
  return [...dates].sort();
}
