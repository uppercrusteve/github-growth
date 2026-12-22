import fs from "node:fs";
import path from "node:path";
import { loadSecrets } from "./secrets.mjs";
import { runSnapshot, saveFailedAttempt } from "./snapshot.mjs";
import { runReport } from "./report.mjs";
import { atomicWriteJson, localDate, localIso, redact } from "./util.mjs";

/**
 * One scheduled run: snapshot -> report -> logs/last_run.json + logs/daily-<date>.log.
 * Never logs tokens. Returns the last_run record (its exit_code drives process exit).
 */
export async function runDaily(options) {
  const projectRoot = options.projectRoot;
  const started = options.now instanceof Date ? options.now : new Date();
  const date = options.date || localDate(started);
  let secrets = null;
  let exitCode = 1;
  let status = "error";
  let totals = null;
  let snapshotPath = null;
  let reportPath = null;
  let errorsCount = null;
  let errorMessage = null;
  const lines = [];
  try {
    try {
      secrets = loadSecrets(options.secretsSource || { explicitPath: options.secretsPath }, { root: projectRoot });
    } catch (err) {
      errorMessage = redact(err.message, []);
      saveFailedAttempt({ date, now: started, fatal: { scope: "secrets", error: { kind: "config", message: errorMessage } } }, path.join(projectRoot, "data"));
      exitCode = 2;
      status = "failed";
    }
    if (secrets) {
      const snap = await runSnapshot({
        projectRoot,
        githubToken: secrets.githubToken,
        gitToken: secrets.gitToken,
        apiBase: options.apiBase,
        fetchImpl: options.fetchImpl,
        now: started,
        date,
        timeoutMs: options.timeoutMs,
        retryDelayMs: options.retryDelayMs,
        concurrency: options.concurrency,
      });
      if (snap.ok) {
        snapshotPath = snap.path;
        totals = { stars: snap.snapshot.totals.stars, forks: snap.snapshot.totals.forks, repos: snap.snapshot.totals.repos };
        errorsCount = snap.snapshot.errors.length;
        lines.push(`snapshot ok status=${snap.snapshot.status} repos=${totals.repos} stars=${totals.stars} forks=${totals.forks} api_errors=${errorsCount}`);
        status = snap.snapshot.status === "ok" ? "ok" : "partial";
        exitCode = 0;
      } else {
        errorsCount = 1;
        errorMessage = redact(`${snap.fatal?.scope || "snapshot"}: ${snap.fatal?.error?.kind || "error"}${snap.fatal?.error?.http_status ? ` HTTP ${snap.fatal.error.http_status}` : ""} ${snap.fatal?.error?.message || ""}`, [secrets.githubToken, secrets.gitToken]);
        lines.push(`snapshot failed ${errorMessage}`);
        status = "failed";
        exitCode = 2;
      }
      const rep = runReport({ projectRoot, date });
      reportPath = rep.path;
      if (rep.ok) {
        lines.push(`report ok path=${rep.path}`);
      } else {
        lines.push(`report unavailable reason=${rep.reason} path=${rep.path}`);
        if (snap.ok) {
          status = "report_failed";
          exitCode = 3;
        }
      }
    } else {
      const rep = runReport({ projectRoot, date });
      reportPath = rep.path;
      lines.push(`report unavailable reason=${rep.reason} path=${rep.path}`);
    }
  } catch (err) {
    const list = secrets ? [secrets.githubToken, secrets.gitToken] : [];
    errorMessage = redact(err?.message || "unexpected error", list);
    lines.push(`unexpected error ${errorMessage}`);
    status = "error";
    exitCode = 1;
  }
  const finished = new Date();
  const record = {
    date,
    started_at: localIso(started),
    finished_at: localIso(finished),
    exit_code: exitCode,
    status,
    totals: totals || null,
    snapshot_path: snapshotPath,
    report_path: reportPath,
    errors_count: errorsCount,
    ...(errorMessage ? { error: errorMessage } : {}),
  };
  try {
    const logDir = path.join(projectRoot, "logs");
    fs.mkdirSync(logDir, { recursive: true });
    atomicWriteJson(path.join(logDir, "last_run.json"), record);
    fs.appendFileSync(path.join(logDir, `daily-${date}.log`), `[${localIso(finished)}] exit=${exitCode} status=${status} ${lines.join(" | ")}\n`, "utf8");
  } catch {
    /* logging failures must not hide the primary result */
  }
  return { result: record, exitCode };
}
