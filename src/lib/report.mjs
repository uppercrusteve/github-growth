import fs from "node:fs";
import path from "node:path";
import { readExperiments, selectExperiments, observeExperiment } from "./experiments.mjs";
import { FAILED_CONCLUSIONS, FAILURE_REPORT_MS, failuresForDate, snapshotPath } from "./snapshot.mjs";
import { atomicWriteText, clip, localDate, readJsonFile, sumBy } from "./util.mjs";

const MAX_REPORTED_FAILURE_GROUPS = 6;
const MAX_REPORTED_EXPERIMENTS = 5;

export function mdSafe(value, max = 160) {
  const map = { "`": "'", "*": "\\*", "_": "\\_", "[": "\\[", "]": "\\]", "<": "&lt;", ">": "&gt;", "|": "\\|" };
  return clip(value, max).replace(/[`*_\[\]<>|]/g, (ch) => map[ch]);
}

function mdUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return null;
  return value.replace(/[()\s<>]/g, (ch) => encodeURIComponent(ch));
}

function signed(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n > 0 ? `+${n}` : `${n}`;
}

function utcShort(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const SCOPE_LABELS = {
  "traffic.views": "流量 views",
  "traffic.clones": "流量 clones",
  "traffic.referrers": "流量 referrers（popular/referrers）",
  "traffic.popular_paths": "流量 popular paths",
  "stargazers": "stargazer 明细",
  "forks_list": "fork 明细",
  "releases": "releases",
  "workflows": "workflows 状态",
  "actions": "Actions 状态",
};

function scopeLabel(scope) {
  return SCOPE_LABELS[scope] || scope || "API";
}

function groupErrors(errors) {
  const map = new Map();
  for (const e of errors || []) {
    const key = `${e.scope}|${e.http_status ?? ""}|${e.kind || ""}|${e.message || ""}`;
    if (!map.has(key)) map.set(key, { scope: e.scope, http_status: e.http_status ?? null, kind: e.kind || "", message: e.message || "", count: 0, repos: [] });
    const g = map.get(key);
    g.count += 1;
    if (e.repo) g.repos.push(e.repo);
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

function renderDataGaps(errors) {
  const groups = groupErrors(errors);
  if (groups.length === 0) return [];
  const lines = [`## 数据缺口（${errors.length} 项 API 读取失败，未按 0 计）`];
  for (const g of groups.slice(0, MAX_REPORTED_FAILURE_GROUPS)) {
    const detail = `${g.http_status ? `HTTP ${g.http_status}` : "无 HTTP 状态"}${g.kind ? `，${g.kind}` : ""}${g.message ? `：${clip(g.message, 90)}` : ""}`;
    const repos = g.repos.length ? `（${g.repos.slice(0, 3).map((r) => mdSafe(r, 50)).join("、")}${g.repos.length > 3 ? " 等" : ""}）` : "";
    lines.push(`- ${mdSafe(scopeLabel(g.scope), 60)}：${g.count} 项不可用 — ${mdSafe(detail, 140)}${repos}`);
  }
  if (groups.length > MAX_REPORTED_FAILURE_GROUPS) lines.push(`- 另有 ${groups.length - MAX_REPORTED_FAILURE_GROUPS} 类 API 故障未列出。`);
  lines.push("");
  return lines;
}

function renderCoreMetrics(snapshot) {
  const cmp = snapshot.comparisons || {};
  const prev = cmp.vs_prev_snapshot || null;
  const first = cmp.vs_day_first || null;
  const hist = cmp.vs_history_baseline || null;
  const baselineLabel = hist ? `${hist.baseline_stars} / ${hist.baseline_forks}` : "—";
  const lines = [
    "## 核心指标",
    "",
    `| 指标 | 当前 | 较前一快照 | 较当日首次快照 | 较历史基线 ${baselineLabel} |`,
    "|---|---:|---:|---:|---:|",
  ];
  const row = (label, key) => {
    const prevCell = prev ? signed(prev[`${key}_delta`]) : (snapshot.changes?.has_prev ? "—" : "—（首次运行）");
    const firstCell = first ? signed(first[`${key}_delta`]) : "—（当日首份）";
    const histCell = hist ? signed(hist[`${key}_delta`]) : "—（无基线）";
    lines.push(`| ${label} | ${snapshot.totals[key]} | ${prevCell} | ${firstCell} | ${histCell} |`);
  };
  row("Stars", "stars");
  row("Forks", "forks");
  lines.push("");
  const statusLabel = snapshot.status === "ok" ? "完整" : `部分可用（${(snapshot.errors || []).length} 项 API 读取失败）`;
  const repoDelta = hist && hist.repos_delta !== null && hist.repos_delta !== undefined ? `，较基线 ${signed(hist.repos_delta)}` : "";
  lines.push(`- 快照：${snapshot.captured_at} · 状态：${statusLabel}`);
  lines.push(`- 自有非 fork 仓库：${snapshot.totals.repos} 个${repoDelta} · Open issues（API 计数，含 PR）：${snapshot.totals.open_issues}`);
  lines.push(hist
    ? `- 口径：Stars / Forks 为自有非 fork 仓库合计；历史基线是 ${hist.basis_date || "未知日期"} 的 ${hist.baseline_stars} / ${hist.baseline_forks}。`
    : "- 口径：Stars / Forks 为自有非 fork 仓库合计；本次运行未加载历史基线。");
  lines.push("");
  return lines;
}

function renderGrowthSources(snapshot) {
  const lines = ["## 增长来源"];
  const changes = snapshot.changes || {};
  const src = changes.growth_sources;
  const owner = String(snapshot.owner || "").toLowerCase();
  if (!src) {
    const extStars = [];
    const extForks = [];
    for (const r of snapshot.repos || []) {
      for (const s of r.stargazers?.items || []) {
        if (s.login && s.login.toLowerCase() !== owner) extStars.push({ repo: r.name, ...s });
      }
      for (const f of r.forks_list?.items || []) extForks.push({ repo: r.name, ...f });
    }
    const starText = extStars.length
      ? `${extStars.length} 位：${extStars.slice(0, 5).map((s) => `${mdSafe(s.repo, 40)}/${mdSafe(s.login, 40)}${s.starred_at ? `（${localDate(s.starred_at)}）` : ""}`).join("；")}${extStars.length > 5 ? " 等" : ""}`
      : "0 位";
    const forkText = extForks.length
      ? `${extForks.length} 个：${extForks.slice(0, 5).map((f) => `${mdSafe(f.full_name, 60)}${f.created_at ? `（${localDate(f.created_at)}）` : ""}`).join("；")}${extForks.length > 5 ? " 等" : ""}`
      : "0 个";
    lines.push(`- 首次快照，无更早快照可比。已知外部 stargazers ${starText}；外部 forks ${forkText}。`);
  } else {
    const starsOk = src.stargazers_status === "ok";
    const forksOk = src.forks_status === "ok";
    if (src.new_stargazers.length) {
      lines.push(`- 新 stargazer ${src.new_stargazers.length} 位：${src.new_stargazers.slice(0, 8).map((s) => `${mdSafe(s.repo, 40)}/${mdSafe(s.login, 40)}${s.starred_at ? `（${localDate(s.starred_at)}）` : ""}`).join("；")}${src.new_stargazers.length > 8 ? " 等" : ""}${starsOk ? "" : "（另有仓库 stargazer 明细不可用）"}`);
    } else {
      lines.push(starsOk ? "- 较前一快照：无新增 stargazer。" : "- 较前一快照：未发现新增 stargazer，但部分仓库明细不可用。");
    }
    if (src.new_forks.length) {
      lines.push(`- 新 fork ${src.new_forks.length} 个：${src.new_forks.slice(0, 8).map((f) => mdSafe(f.full_name || f.repo, 70)).join("；")}${forksOk ? "" : "（另有仓库 fork 明细不可用）"}`);
    } else {
      lines.push(forksOk ? "- 较前一快照：无新增 fork。" : "- 较前一快照：未发现新增 fork，但部分仓库明细不可用。");
    }
  }
  for (const rel of changes.new_releases || []) {
    const link = mdUrl(rel.html_url);
    lines.push(`- 新 Release：${mdSafe(rel.repo, 50)} ${mdSafe(rel.tag, 40)}${rel.published_at ? `（${localDate(rel.published_at)}）` : ""}${link ? ` [发布页](${link})` : ""}`);
  }
  lines.push("");
  return lines;
}

export function aggregateTraffic(snapshot) {
  const repos = snapshot.repos || [];
  const agg = {
    repoCount: repos.length,
    views: { ok: 0, total: 0, uniquesSum: 0, top: [], failed: 0, firstError: null },
    clones: { ok: 0, total: 0, uniquesSum: 0, top: [], failed: 0, firstError: null },
    referrers: { ok: 0, failed: 0, items: [], firstError: null },
    paths: { ok: 0, failed: 0, items: [], firstError: null },
  };
  const refMap = new Map();
  for (const r of repos) {
    const t = r.traffic || {};
    for (const kind of ["views", "clones"]) {
      const m = t[kind];
      if (m && m.status === "ok") {
        agg[kind].ok += 1;
        agg[kind].total += m.count;
        agg[kind].uniquesSum += m.uniques;
        if (m.count > 0) agg[kind].top.push({ name: r.name, count: m.count, uniques: m.uniques });
      } else {
        agg[kind].failed += 1;
        agg[kind].firstError ||= { http_status: m?.http_status ?? null, kind: m?.error_kind || "error", message: m?.message || "不可用" };
      }
    }
    const ref = t.referrers;
    if (ref && ref.status === "ok") {
      agg.referrers.ok += 1;
      for (const item of ref.items || []) {
        const key = item.referrer || "(unknown)";
        const cur = refMap.get(key) || { referrer: key, count: 0, uniques: 0 };
        cur.count += item.count;
        cur.uniques += item.uniques;
        refMap.set(key, cur);
      }
    } else {
      agg.referrers.failed += 1;
      agg.referrers.firstError ||= { http_status: ref?.http_status ?? null, kind: ref?.error_kind || "error", message: ref?.message || "不可用" };
    }
    const paths = t.popular_paths;
    if (paths && paths.status === "ok") {
      agg.paths.ok += 1;
      for (const item of paths.items || []) agg.paths.items.push({ ...item, repo: r.name });
    } else {
      agg.paths.failed += 1;
      agg.paths.firstError ||= { http_status: paths?.http_status ?? null, kind: paths?.error_kind || "error", message: paths?.message || "不可用" };
    }
  }
  for (const kind of ["views", "clones"]) agg[kind].top.sort((a, b) => b.count - a.count || b.uniques - a.uniques).splice(3);
  agg.referrers.items = [...refMap.values()].sort((a, b) => b.count - a.count || b.uniques - a.uniques).slice(0, 3);
  agg.paths.items.sort((a, b) => b.count - a.count || b.uniques - a.uniques).splice(3);
  return agg;
}

function trafficErrorText(e) {
  return `${e.http_status ? `HTTP ${e.http_status}` : "无 HTTP 状态"}${e.kind ? `，${mdSafe(e.kind, 30)}` : ""}`;
}

function renderTraffic(agg) {
  const lines = ["## 流量 Top（GitHub Traffic，近 14 天滚动窗口）"];
  const n = agg.repoCount;
  for (const kind of ["views", "clones"]) {
    const m = agg[kind];
    const label = kind === "views" ? "Views" : "Clones";
    if (m.ok === 0) {
      lines.push(`- ${label}：不可用（0/${n} 个仓库可读取；${trafficErrorText(m.firstError || {})}），未按 0 计。`);
    } else {
      const partial = m.failed ? `（可读取 ${m.ok}/${n} 个仓库，${m.failed} 个不可用）` : `（${n}/${n} 个仓库）`;
      lines.push(`- ${label} 合计：${m.total} 次 / ${m.uniquesSum} unique（unique 为仓库加总，跨仓库未去重）${partial}`);
      if (m.top.length) lines.push(`  - 仓库 Top：${m.top.map((x) => `${mdSafe(x.name, 45)} ${x.count}（${x.uniques} unique）`).join("；")}`);
    }
  }
  if (agg.referrers.ok === 0) {
    lines.push(`- 来源（referrers）：不可用（0/${n} 个仓库可读取；${trafficErrorText(agg.referrers.firstError || {})}）。`);
  } else if (agg.referrers.failed) {
    lines.push(`- 来源（referrers）：可读取 ${agg.referrers.ok}/${n} 个仓库${agg.referrers.items.length ? `；Top：${agg.referrers.items.map((x) => `${mdSafe(x.referrer, 50)} ${x.count}（${x.uniques} unique）`).join("；")}` : "，均无来源记录"}。`);
  } else {
    lines.push(agg.referrers.items.length
      ? `- 来源 Top：${agg.referrers.items.map((x) => `${mdSafe(x.referrer, 50)} ${x.count}（${x.uniques} unique）`).join("；")}`
      : "- 来源：可读取仓库均无 referrer 记录。");
  }
  if (agg.paths.ok === 0) {
    lines.push(`- 热门路径：不可用（0/${n} 个仓库可读取；${trafficErrorText(agg.paths.firstError || {})}）。`);
  } else if (agg.paths.failed) {
    lines.push(`- 热门路径：可读取 ${agg.paths.ok}/${n} 个仓库${agg.paths.items.length ? `；Top：${agg.paths.items.map((x) => `${mdSafe(x.repo, 35)} · ${mdSafe(x.title || x.path, 60)} ${x.count}`).join("；")}` : "，均无路径记录"}。`);
  } else {
    lines.push(agg.paths.items.length
      ? `- 热门路径 Top：${agg.paths.items.map((x) => `${mdSafe(x.repo, 35)} · ${mdSafe(x.title || x.path, 60)} ${x.count}（${x.uniques} unique）`).join("；")}`
      : "- 热门路径：可读取仓库均无记录。");
  }
  lines.push("");
  return lines;
}

export function aggregateFailures(snapshot) {
  const nowMs = Date.parse(snapshot.captured_at_utc || snapshot.captured_at);
  const cutoff = nowMs - FAILURE_REPORT_MS;
  const tsOf = (run) => Date.parse(run?.updated_at || run?.created_at || "");
  const pending = [];
  const recovered = [];
  const other = [];
  const unknown = [];
  let unavailable = 0;
  for (const r of snapshot.repos || []) {
    const a = r.actions;
    if (!a || a.status !== "ok") { unavailable += 1; continue; }
    // Latest run per workflow is the source of truth for "still failing?".
    const latestByWorkflow = new Map();
    for (const run of a.latest_by_workflow || []) {
      if (run && run.name && !latestByWorkflow.has(run.name)) latestByWorkflow.set(run.name, run);
    }
    // failed_runs is the historical failure log; only the 7-day window is counted here.
    const hist = new Map();
    for (const run of a.failed_runs || []) {
      const ts = tsOf(run);
      if (!Number.isFinite(ts) || ts < cutoff) continue;
      const g = hist.get(run.name) || { count: 0, last: null };
      g.count += 1;
      if (!g.last || ts > tsOf(g.last)) g.last = run;
      hist.set(run.name, g);
    }
    const handled = new Set();
    for (const [name, latest] of latestByWorkflow) {
      const h = hist.get(name);
      if (FAILED_CONCLUSIONS.has(latest.conclusion)) {
        pending.push({
          repo: r.name, workflow: name,
          count: h?.count || 0,
          latest,
          latest_failure: latest,
          last_failure_at: latest.updated_at || latest.created_at || null,
          latest_known: true,
        });
        handled.add(name);
      } else if (latest.conclusion === "success" && h) {
        recovered.push({
          repo: r.name, workflow: name,
          latest_success: latest,
          recovered_at: latest.updated_at || latest.created_at || null,
          historical_failures: h.count,
          last_failure_at: h.last?.updated_at || h.last?.created_at || null,
        });
        handled.add(name);
      } else if (h) {
        other.push({
          repo: r.name, workflow: name,
          latest,
          historical_failures: h.count,
          last_failure_at: h.last?.updated_at || h.last?.created_at || null,
        });
        handled.add(name);
      }
    }
    for (const [name, h] of hist) {
      if (handled.has(name)) continue;
      // Legacy snapshots or a truncated run page: cannot prove the latest state,
      // so do not label these as "still failing" in next steps.
      unknown.push({
        repo: r.name, workflow: name,
        count: h.count,
        historical_failures: h.count,
        last_failure_at: h.last?.updated_at || h.last?.created_at || null,
        latest: null,
      });
    }
  }
  pending.sort((a, b) => b.count - a.count || String(b.last_failure_at).localeCompare(String(a.last_failure_at)));
  recovered.sort((a, b) => b.historical_failures - a.historical_failures || String(b.recovered_at).localeCompare(String(a.recovered_at)));
  other.sort((a, b) => b.historical_failures - a.historical_failures);
  unknown.sort((a, b) => b.count - a.count);
  return { pending, recovered, other, unknown, groups: pending, unavailable };
}

function renderActions(fails) {
  const lines = ["## Actions 状态（按每个 workflow 的最新 run 判定）"];
  const any = fails.pending.length + fails.recovered.length + fails.other.length + fails.unknown.length;
  if (any === 0) {
    lines.push(fails.unavailable ? `可读取仓库近 7 天无失败记录；${fails.unavailable} 个仓库 Actions 状态不可用。` : "近 7 天无失败记录。");
    lines.push("");
    return lines;
  }
  if (fails.pending.length) {
    lines.push("**待修复（最新 run 仍失败）**");
    for (const g of fails.pending.slice(0, 6)) {
      const link = mdUrl(g.latest?.html_url);
      const history = g.count > 0 ? `近 7 天历史失败 ${g.count} 次` : "近 7 天无新增失败";
      lines.push(`- 待修复：${mdSafe(g.repo, 45)} › ${mdSafe(g.workflow, 40)} — 最新 run 为 ${mdSafe(g.latest?.conclusion || "failure", 30)}（${utcShort(g.latest?.updated_at || g.latest?.created_at)}）；${history}${link ? ` [最新失败日志](${link})` : ""}`);
    }
    if (fails.pending.length > 6) lines.push(`- 另有 ${fails.pending.length - 6} 个仍失败的 workflow 未列出。`);
    lines.push("");
  } else {
    lines.push("待修复：无（没有最新 run 仍失败的 workflow，历史失败不再列入下一步修复）。");
    lines.push("");
  }
  if (fails.recovered.length) {
    lines.push("**已恢复（历史失败后已有更新的 success）**");
    for (const g of fails.recovered.slice(0, 8)) {
      const link = mdUrl(g.latest_success?.html_url);
      lines.push(`- 已恢复：${mdSafe(g.repo, 45)} › ${mdSafe(g.workflow, 40)} — 已恢复（最近 success ${utcShort(g.recovered_at)}；7 天历史失败 ${g.historical_failures} 次）${link ? ` [最近 success](${link})` : ""}`);
    }
    if (fails.recovered.length > 8) lines.push(`- 另有 ${fails.recovered.length - 8} 个已恢复 workflow 未列出。`);
    lines.push("");
  }
  if (fails.other.length) {
    lines.push("**其他（最新 run 不是 failure 也不是 success；不计入待修复）**");
    for (const g of fails.other.slice(0, 5)) {
      lines.push(`- ${mdSafe(g.repo, 45)} › ${mdSafe(g.workflow, 40)} — 最新 ${mdSafe(g.latest?.conclusion || g.latest?.status || "未知", 30)}（${utcShort(g.latest?.updated_at || g.latest?.created_at)}）；7 天历史失败 ${g.historical_failures} 次`);
    }
    lines.push("");
  }
  if (fails.unknown.length) {
    lines.push(`**待确认（有 7 天历史失败但缺少最新 run 信息，暂不计入待修复）**：${fails.unknown.slice(0, 5).map((g) => `${mdSafe(g.repo, 35)} › ${mdSafe(g.workflow, 30)} ${g.count} 次`).join("；")}${fails.unknown.length > 5 ? " 等" : ""}`);
    lines.push("");
  }
  if (fails.unavailable) lines.push(`另有 ${fails.unavailable} 个仓库 Actions 状态不可用。`);
  lines.push("");
  return lines;
}

function metricValue(m) {
  if (!m) return "—";
  if (m.status === "ok") return String(m.value);
  if (m.status === "partial") return `${m.value}（部分）`;
  return "—（不可用）";
}

function renderExperiments(experiments, invalid, snapshot, reportDate) {
  const lines = ["## 7 天实验窗口归因（观察值，非因果）"];
  if (invalid.length) lines.push(`- experiments.jsonl 有 ${invalid.length} 行无效已忽略。`);
  const relevant = selectExperiments(experiments, reportDate)
    .map((exp) => observeExperiment(exp, snapshot, reportDate))
    .sort((a, b) => {
      const rank = { active: 0, completed: 1, upcoming: 2 };
      return rank[a.phase] - rank[b.phase] || b.date.localeCompare(a.date);
    });
  if (relevant.length === 0) {
    lines.push(experiments.length === 0
      ? "暂无登记实验。把增长动作写入 experiments.jsonl 后，这里按 7 天窗口展示 stars / forks / views / clones 观察值。"
      : "近 7 天没有处于窗口内或刚结束的实验。");
    lines.push("");
    return lines;
  }
  for (const o of relevant.slice(0, MAX_REPORTED_EXPERIMENTS)) {
    const phaseText = o.phase === "active" ? `观察中 第 ${o.elapsed_days}/${o.window_days} 天` : o.phase === "completed" ? "窗口已结束" : "尚未开始";
    lines.push(`- \`${mdSafe(o.id, 80)}\` · ${o.date} · ${mdSafe(o.repo, 50)} · ${phaseText} · 窗口 ${o.window_start} → ${o.window_end}`);
    lines.push(`  - 动作：${mdSafe(o.action, 300)}`);
    lines.push(`  - 假设：${mdSafe(o.hypothesis, 300)}`);
    if (o.phase === "upcoming") {
      lines.push("  - 窗口内观察：尚未开始。");
    } else {
      const m = o.metrics;
      lines.push(`  - 窗口内观察（至 ${o.observation_end_exclusive} 不含）：stars ${metricValue(m.stars)} · forks ${metricValue(m.forks)} · views ${metricValue(m.views)} · clones ${metricValue(m.clones)}`);
      const notes = [];
      if (m.stars?.status === "unavailable" || m.forks?.status === "unavailable") notes.push("stars/forks 按 stargazer、fork 的真实时间戳折算到 Asia/Shanghai 日");
      if (m.views?.status === "partial" || m.clones?.status === "partial") notes.push("流量为 UTC 日桶，通常滞后 1–2 天，部分仓库不可用");
      else if (m.views?.status === "unavailable") notes.push("流量 API 不可用，未按 0 计");
      if (notes.length) lines.push(`  - 注：${notes.join("；")}。`);
    }
  }
  if (relevant.length > MAX_REPORTED_EXPERIMENTS) lines.push(`- 另有 ${relevant.length - MAX_REPORTED_EXPERIMENTS} 个实验未展示。`);
  lines.push("");
  return lines;
}

/**
 * Concrete, data-grounded next steps. At most three; no generic filler when
 * there is real signal to act on.
 */
export function nextStepIdeas(snapshot, trafficAgg, fails, experiments = []) {
  const ideas = [];
  const repos = snapshot.repos || [];
  const owner = String(snapshot.owner || "").toLowerCase();
  if (fails.pending.length > 0) {
    const g = fails.pending[0];
    const link = mdUrl(g.latest?.html_url);
    const history = g.count > 0 ? `近 7 天历史失败 ${g.count} 次` : "近 7 天无新增失败";
    ideas.push(`修复 ${mdSafe(g.repo, 45)} › ${mdSafe(g.workflow, 40)}：最新 run 仍为 ${mdSafe(g.latest?.conclusion || "failure", 30)}（${utcShort(g.latest?.updated_at || g.latest?.created_at)}；${history}）${link ? `（[最新失败日志](${link})）` : ""}。先让该 workflow 的最新 run 变为 success，再观察仓库 views 是否回升；已恢复的历史失败不重复列入。`);
  }
  const topView = trafficAgg.views.top[0];
  if (topView) {
    const repo = repos.find((r) => r.name === topView.name);
    const extStars = repo ? (repo.stargazers?.items || []).filter((s) => s.login && s.login.toLowerCase() !== owner).length : 0;
    ideas.push(`给 ${mdSafe(topView.name, 45)} 做 README 首屏转化实验：近 14 天 ${topView.count} 次 views / ${topView.uniques} unique，外部 stargazer 合计 ${extStars} 位；首屏加一张效果截图 + 30 秒安装命令。7 天后对比该仓库新增 stars 与 views→star 转化（实验前 views=${topView.count}）。`);
  }
  let forkRepo = null;
  let forkOwners = [];
  for (const r of repos) {
    const items = r.forks_list?.status === "ok" ? (r.forks_list.items || []) : [];
    if (items.length > forkOwners.length) {
      forkRepo = r.name;
      forkOwners = items.map((f) => f.owner).filter(Boolean);
    }
  }
  if (forkRepo && forkOwners.length) {
    ideas.push(`跟 fork 者对话：${mdSafe(forkRepo, 45)} 有 ${forkOwners.length} 个外部 fork（${forkOwners.slice(0, 3).map((o) => mdSafe(o, 30)).join("、")}）；邀请他们提一条真实使用反馈或 PR，并把问题写进 README FAQ。7 天后看该仓库新增 stars、views 与 referrers 是否出现新来源。`);
  }
  if (ideas.length < 3 && (trafficAgg.views.ok === 0 || trafficAgg.referrers.ok === 0)) {
    const firstErr = trafficAgg.views.firstError || trafficAgg.referrers.firstError || {};
    ideas.push(`先修复流量读取：git_token 调用 traffic API 返回 ${trafficErrorText(firstErr)}；无流量数据时无法判断增长来源。7 天后确认 views / clones / referrers / paths 可读取。`);
  }
  if (ideas.length < 3 && trafficAgg.views.top.length === 0) {
    const candidates = repos.filter((r) => r.pushed_at).sort((a, b) => String(b.pushed_at).localeCompare(String(a.pushed_at)));
    const pick = candidates[0]?.name || repos[0]?.name;
    ideas.push(pick
      ? `做一次外部分发：为最近更新的 ${mdSafe(pick, 45)} 写一条面向使用场景的帖子，投到 1 个相关社区或 awesome 列表并登记 experiments.jsonl；7 天后用 referrers 是否出现新来源验证渠道。`
      : "先确认 github_token 能看到自有非 fork 仓库，再登记第一个增长实验。");
  }
  while (ideas.length < 3 && ideas.length < 1) {
    ideas.push("登记一个 7 天实验：选一个明确动作、一个仓库、一个主指标，7 天后用本报告的窗口观察值复盘。");
  }
  return ideas.slice(0, 3);
}

function footerLines() {
  return [
    "---",
    "口径：流量为 GitHub Traffic 近 14 天滚动窗口（git_token）；stargazer 身份/时间来自 git_token 的 starred_at；新 stargazer/fork 为与前一快照的明细差集；实验窗口是观察值，不代表因果。",
    "",
  ];
}

export function buildReport({ snapshot, experiments = [], invalidExperiments = [] }) {
  const reportDate = snapshot.date;
  const trafficAgg = aggregateTraffic(snapshot);
  const fails = aggregateFailures(snapshot);
  const quiet = snapshot.changes?.quiet === true;
  const lines = [`# GitHub 增长简报 · ${reportDate}`, ""];
  lines.push(...renderCoreMetrics(snapshot));
  if (quiet) {
    lines.push("## 今日变化");
    lines.push("");
    lines.push("较前一快照无变化：stars / forks / 流量 / Actions 失败项均持平，不重复展开。");
    lines.push("");
    if (fails.pending.length) {
      const top = fails.pending.slice(0, 4).map((g) => `${mdSafe(g.repo, 35)} › ${mdSafe(g.workflow, 30)}（最新仍失败${g.count ? `，7 天历史失败 ${g.count} 次` : ""}）`).join("；");
      lines.push(`持续待办：${fails.pending.length} 个 workflow 最新 run 仍失败（${top}${fails.pending.length > 4 ? " 等" : ""}），修复项见下一步。`);
      lines.push("");
    } else if (fails.recovered.length) {
      const top = fails.recovered.slice(0, 4).map((g) => `${mdSafe(g.repo, 35)} › ${mdSafe(g.workflow, 30)}（最近 success ${utcShort(g.recovered_at)}）`).join("；");
      lines.push(`Actions：无待修复 workflow；已恢复 ${fails.recovered.length} 个（${top}${fails.recovered.length > 4 ? " 等" : ""}），不再列入下一步修复。`);
      lines.push("");
    }
    if ((snapshot.errors || []).length) {
      const groups = groupErrors(snapshot.errors);
      lines.push(`数据缺口：${snapshot.errors.length} 项 API 读取失败（${groups.slice(0, 3).map((g) => `${mdSafe(scopeLabel(g.scope), 40)}×${g.count}`).join("、")}${groups.length > 3 ? " 等" : ""}），未按 0 计；详见快照 errors。`);
      lines.push("");
    }
  } else {
    lines.push(...renderGrowthSources(snapshot));
    lines.push(...renderTraffic(trafficAgg));
    lines.push(...renderActions(fails));
    lines.push(...renderDataGaps(snapshot.errors || []));
  }
  lines.push(...renderExperiments(experiments, invalidExperiments, snapshot, reportDate));
  const ideas = nextStepIdeas(snapshot, trafficAgg, fails, experiments);
  lines.push("## 下一步增长实验（最多 3 个）");
  lines.push("");
  ideas.forEach((idea, i) => lines.push(`${i + 1}. ${idea}`));
  lines.push("");
  lines.push(...footerLines());
  return lines.join("\n");
}

export function buildFailureReport({ date, attempts }) {
  const latest = attempts.at(-1);
  const fatal = latest?.fatal || {};
  const err = fatal.error || {};
  const lines = [
    `# GitHub 增长简报 · ${date}`,
    "",
    "## 数据不可用",
    "",
    "- 今日尚无成功快照，因此不给出 Stars / Forks 数值（不使用 0 替代）。",
    `- 最近失败：${mdSafe(latest?.captured_at || "未知时间", 40)} · 环节 ${mdSafe(fatal.scope || "unknown", 40)} · ${err.http_status ? `HTTP ${err.http_status}` : "无 HTTP 状态"}${err.kind ? `，${mdSafe(err.kind, 30)}` : ""}${err.message ? `：${mdSafe(err.message, 160)}` : ""}`,
    `- 当日失败尝试：${attempts.length} 次；详情见 data/failed/ 与 logs/last_run.json。`,
    "- 恢复：检查 github_token 有效性与网络后，运行 `snapshot --date " + date + "`，再运行 `report --date " + date + "`；或等待下一次计划任务（若已配置）。",
    "",
    "## 下一步增长实验（最多 3 个）",
    "",
    "1. 先恢复数据采集：数据缺口期间不做增长归因，也不把缺失值当作 0 或下滑。",
    "",
    "---",
    "口径：自有非 fork 仓库的 Stars / Forks 合计；流量为 GitHub Traffic 近 14 天滚动窗口。",
    "",
  ];
  return lines.join("\n");
}

export function reportPath(projectRoot, date) {
  return path.join(projectRoot, "outbox", `${date}.md`);
}

/** Read the canonical snapshot for a date and write the outbox report (or an explicit failure notice). */
export function runReport({ projectRoot, date }) {
  const snapFile = snapshotPath(path.join(projectRoot, "data"), date);
  const outFile = reportPath(projectRoot, date);
  const expFile = path.join(projectRoot, "experiments.jsonl");
  if (!fs.existsSync(snapFile)) {
    const attempts = failuresForDate(path.join(projectRoot, "data"), date);
    const markdown = buildFailureReport({ date, attempts });
    atomicWriteText(outFile, markdown);
    return { ok: false, wrote: true, reason: attempts.length ? "snapshot_failed" : "no_snapshot", path: outFile, markdown };
  }
  let snapshot;
  try {
    snapshot = readJsonFile(snapFile);
  } catch {
    const attempts = failuresForDate(path.join(projectRoot, "data"), date);
    const markdown = buildFailureReport({ date, attempts });
    atomicWriteText(outFile, markdown);
    return { ok: false, wrote: true, reason: "snapshot_corrupt", path: outFile, markdown };
  }
  if (!snapshot || !snapshot.totals || !Array.isArray(snapshot.repos)) {
    const markdown = buildFailureReport({ date, attempts: [] });
    atomicWriteText(outFile, markdown);
    return { ok: false, wrote: true, reason: "snapshot_invalid", path: outFile, markdown };
  }
  const { items, invalid } = readExperiments(expFile);
  const markdown = buildReport({ snapshot, experiments: items, invalidExperiments: invalid });
  atomicWriteText(outFile, markdown);
  return { ok: true, wrote: true, path: outFile, markdown, snapshotStatus: snapshot.status };
}
