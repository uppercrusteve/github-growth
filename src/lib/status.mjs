import fs from "node:fs";
import path from "node:path";
import { readExperiments } from "./experiments.mjs";
import { failedDates, failuresForDate, loadSnapshots } from "./snapshot.mjs";
import { diffDays } from "./util.mjs";

export function getStatus({ projectRoot, date }) {
  const dataDir = path.join(projectRoot, "data");
  const snapFile = path.join(dataDir, `${date}.json`);
  const reportFile = path.join(projectRoot, "outbox", `${date}.md`);
  const expFile = path.join(projectRoot, "experiments.jsonl");
  const lastRunFile = path.join(projectRoot, "logs", "last_run.json");
  let snapshot = null;
  if (fs.existsSync(snapFile)) {
    try {
      const s = JSON.parse(fs.readFileSync(snapFile, "utf8").replace(/^\uFEFF/, ""));
      snapshot = {
        path: snapFile,
        status: s.status,
        captured_at: s.captured_at,
        totals: s.totals || null,
        errors: (s.errors || []).length,
        vs_prev: s.comparisons?.vs_prev_snapshot || null,
        vs_history_baseline: s.comparisons?.vs_history_baseline || null,
      };
    } catch {
      snapshot = { path: snapFile, status: "corrupt" };
    }
  }
  const failed = failuresForDate(dataDir, date).map((f) => ({
    file: f.file,
    captured_at: f.captured_at,
    scope: f.fatal?.scope || "unknown",
    message: f.fatal?.error?.message || "",
    http_status: f.fatal?.error?.http_status ?? null,
  }));
  const snapshots = loadSnapshots(dataDir);
  const latestDate = snapshots.map((s) => s.date).sort().at(-1) || null;
  const expRead = readExperiments(expFile);
  const active = expRead.items.filter((e) => {
    const d = diffDays(e.date, date);
    return d >= 0 && d < (e.window_days || 7);
  }).length;
  let lastRun = null;
  if (fs.existsSync(lastRunFile)) {
    try { lastRun = JSON.parse(fs.readFileSync(lastRunFile, "utf8").replace(/^\uFEFF/, "")); } catch { lastRun = null; }
  }
  const reportExists = fs.existsSync(reportFile);
  return {
    date,
    snapshot,
    failed_attempts_today: failed,
    report: { path: reportFile, exists: reportExists, updated_at: reportExists ? fs.statSync(reportFile).mtime.toISOString() : null },
    data: { snapshot_files: snapshots.length, latest_snapshot_date: latestDate, failed_dates: failedDates(dataDir) },
    experiments: { total: expRead.items.length, active, invalid_lines: expRead.invalid.length },
    last_run: lastRun,
  };
}

export function formatStatus(s) {
  const lines = [`GitHub 增长账本状态 · ${s.date}（Asia/Shanghai）`];
  if (s.snapshot && s.snapshot.status !== "corrupt") {
    lines.push(`快照：${s.snapshot.path} · ${s.snapshot.captured_at} · 状态 ${s.snapshot.status}`);
    lines.push(`总计：Stars ${s.snapshot.totals.stars} · Forks ${s.snapshot.totals.forks} · 自有非 fork 仓库 ${s.snapshot.totals.repos} · API 缺口 ${s.snapshot.errors} 项`);
    if (s.snapshot.vs_prev) lines.push(`较前一快照：Stars ${s.snapshot.vs_prev.stars_delta >= 0 ? "+" : ""}${s.snapshot.vs_prev.stars_delta} · Forks ${s.snapshot.vs_prev.forks_delta >= 0 ? "+" : ""}${s.snapshot.vs_prev.forks_delta}（${s.snapshot.vs_prev.ref_date}）`);
    if (s.snapshot.vs_history_baseline) lines.push(`较历史基线：Stars ${s.snapshot.vs_history_baseline.stars_delta >= 0 ? "+" : ""}${s.snapshot.vs_history_baseline.stars_delta} · Forks ${s.snapshot.vs_history_baseline.forks_delta >= 0 ? "+" : ""}${s.snapshot.vs_history_baseline.forks_delta}`);
  } else {
    lines.push(`快照：${s.snapshot ? "文件损坏" : "今日尚无成功快照"}`);
  }
  lines.push(`今日失败尝试：${s.failed_attempts_today.length} 次`);
  for (const f of s.failed_attempts_today.slice(-3)) {
    lines.push(`  - ${f.captured_at} · ${f.scope}${f.http_status ? ` · HTTP ${f.http_status}` : ""}${f.message ? ` · ${f.message}` : ""}`);
  }
  lines.push(`报告：${s.report.exists ? `${s.report.path}（更新于 ${s.report.updated_at}）` : "尚未生成"}`);
  lines.push(`历史：成功快照 ${s.data.snapshot_files} 份，最新 ${s.data.latest_snapshot_date || "—"}；失败日期 ${s.data.failed_dates.length ? s.data.failed_dates.join("、") : "无"}`);
  lines.push(`实验：登记 ${s.experiments.total} 个，今日窗口内 ${s.experiments.active} 个${s.experiments.invalid_lines ? `，无效行 ${s.experiments.invalid_lines}` : ""}`);
  if (s.last_run) {
    lines.push(`最近计划运行：${s.last_run.finished_at || s.last_run.started_at || "—"} · 状态 ${s.last_run.status} · 退出码 ${s.last_run.exit_code}${s.last_run.error ? ` · ${s.last_run.error}` : ""}`);
  } else {
    lines.push("最近计划运行：尚无 logs/last_run.json 记录");
  }
  return lines.join("\n");
}
