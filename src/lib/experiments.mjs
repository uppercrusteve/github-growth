import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { addDays, clip, diffDays, isValidDate, localDate, localIso } from "./util.mjs";

export const ALLOWED_METRICS = ["stars", "forks", "stars+forks", "views", "clones", "views+clones", "all"];
const ALL_REPO_TOKENS = new Set(["all", "*", "*/*", "profile"]);

export function validateExperiment(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("experiment must be an object");
  const out = {};
  out.id = typeof input.id === "string" && input.id.trim() ? clip(input.id, 80) : null;
  if (!isValidDate(input.date)) throw new Error("experiment.date must be YYYY-MM-DD");
  out.date = input.date;
  if (typeof input.repo !== "string" || !input.repo.trim()) throw new Error("experiment.repo is required");
  out.repo = clip(input.repo, 120);
  if (typeof input.action !== "string" || !input.action.trim()) throw new Error("experiment.action is required");
  out.action = clip(input.action, 400);
  if (typeof input.hypothesis !== "string" || !input.hypothesis.trim()) throw new Error("experiment.hypothesis is required");
  out.hypothesis = clip(input.hypothesis, 400);
  const metric = input.metric === undefined ? "stars" : input.metric;
  if (!ALLOWED_METRICS.includes(metric)) throw new Error(`experiment.metric must be one of ${ALLOWED_METRICS.join(", ")}`);
  out.metric = metric;
  const windowDays = input.window_days === undefined ? 7 : Number(input.window_days);
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 30) throw new Error("experiment.window_days must be an integer 1..30");
  out.window_days = windowDays;
  out.notes = typeof input.notes === "string" ? clip(input.notes, 300) : "";
  return out;
}

export function readExperiments(file) {
  if (!fs.existsSync(file)) return { items: [], invalid: [] };
  const items = [];
  const invalid = [];
  const lines = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      const valid = validateExperiment(parsed);
      if (!valid.id) throw new Error("experiment.id is required");
      items.push({ ...valid, created_at: typeof parsed.created_at === "string" ? parsed.created_at : null });
    } catch (err) {
      invalid.push({ line: index + 1, reason: clip(err.message, 160) });
    }
  });
  return { items, invalid };
}

export function appendExperiment(file, input) {
  const valid = validateExperiment(input);
  if (!valid.id) valid.id = `exp-${valid.date.replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
  const record = { ...valid, created_at: localIso(new Date()) };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  return record;
}

function scopeRepos(snapshot, repoToken) {
  const repos = snapshot.repos || [];
  if (ALL_REPO_TOKENS.has(repoToken)) return repos;
  return repos.filter((r) => r.name === repoToken || r.full_name === repoToken);
}

function eventMetric(scope, field, statusKey, dateField, start, endExclusive) {
  if (scope.length === 0) return { value: null, status: "unavailable", available_repos: 0, total_repos: 0, note: "仓库不在快照中" };
  let value = 0;
  let ok = 0;
  let failed = 0;
  for (const r of scope) {
    const block = r[statusKey];
    if (!block || block.status !== "ok" || !Array.isArray(block.items)) {
      failed += 1;
      continue;
    }
    ok += 1;
    for (const item of block.items) {
      const day = item[dateField] ? localDate(item[dateField]) : null;
      if (day && day >= start && day < endExclusive) value += 1;
    }
  }
  if (ok === 0) return { value: null, status: "unavailable", available_repos: 0, total_repos: scope.length, note: "API 明细不可用" };
  return {
    value,
    status: failed === 0 ? "ok" : "partial",
    available_repos: ok,
    total_repos: scope.length,
    ...(failed ? { note: `${failed} 个仓库明细不可用，数值为可读取部分` } : {}),
  };
}

function trafficMetric(scope, kind, start, endExclusive) {
  if (scope.length === 0) return { value: null, status: "unavailable", available_repos: 0, total_repos: 0, note: "仓库不在快照中" };
  let value = 0;
  let ok = 0;
  const failedNames = [];
  for (const r of scope) {
    const metric = r.traffic?.[kind];
    if (!metric || metric.status !== "ok" || !Array.isArray(metric.daily)) {
      failedNames.push(r.name);
      continue;
    }
    ok += 1;
    for (const bucket of metric.daily) {
      if (bucket.date >= start && bucket.date < endExclusive) value += Number(bucket.count) || 0;
    }
  }
  if (ok === 0) return { value: null, status: "unavailable", available_repos: 0, total_repos: scope.length, note: "traffic API 不可用" };
  return {
    value,
    status: failedNames.length === 0 ? "ok" : "partial",
    available_repos: ok,
    total_repos: scope.length,
    ...(failedNames.length ? { note: `${failedNames.length} 个仓库流量不可用，数值为可读取部分` } : {}),
  };
}

/**
 * Observe one experiment over its window [date, date + window_days) in local calendar days.
 * star/fork events use their real timestamps converted to Asia/Shanghai.
 * Traffic uses GitHub's UTC daily buckets and sums buckets whose date falls in the window.
 * These are observational window totals, not causal attribution.
 */
export function observeExperiment(exp, snapshot, reportDate) {
  const windowDays = exp.window_days || 7;
  const daysSinceStart = diffDays(exp.date, reportDate);
  const scope = scopeRepos(snapshot, exp.repo);
  const base = {
    id: exp.id,
    date: exp.date,
    repo: exp.repo,
    action: exp.action,
    hypothesis: exp.hypothesis,
    metric: exp.metric,
    window_days: windowDays,
    window_start: exp.date,
    window_end: addDays(exp.date, windowDays - 1),
  };
  if (daysSinceStart < 0) {
    return {
      ...base,
      phase: "upcoming",
      elapsed_days: 0,
      observation_end_exclusive: exp.date,
      metrics: { stars: null, forks: null, views: null, clones: null },
    };
  }
  const elapsed = Math.min(daysSinceStart + 1, windowDays);
  const endExclusive = addDays(exp.date, elapsed);
  const phase = daysSinceStart >= windowDays ? "completed" : "active";
  const metrics = {
    stars: eventMetric(scope, null, "stargazers", "starred_at", exp.date, endExclusive),
    forks: eventMetric(scope, null, "forks_list", "created_at", exp.date, endExclusive),
    views: trafficMetric(scope, "views", exp.date, endExclusive),
    clones: trafficMetric(scope, "clones", exp.date, endExclusive),
  };
  return {
    ...base,
    phase,
    elapsed_days: elapsed,
    observation_start: exp.date,
    observation_end_exclusive: endExclusive,
    repo_found: scope.length > 0,
    metrics,
    caveat: "窗口内观察值，仅相关性，不代表因果；流量为 UTC 日桶，通常滞后 1-2 天。",
  };
}

/** Experiments relevant to a report date: active, or ended/starting within 7 days. */
export function selectExperiments(experiments, reportDate) {
  return experiments.filter((exp) => {
    const diff = diffDays(exp.date, reportDate);
    const windowDays = exp.window_days || 7;
    return diff >= -7 && diff <= windowDays + 7;
  });
}
