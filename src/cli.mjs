#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GitHubClient } from "./lib/github.mjs";
import { loadSecrets } from "./lib/secrets.mjs";
import { runSnapshot } from "./lib/snapshot.mjs";
import { runReport } from "./lib/report.mjs";
import { runDaily } from "./lib/pipeline.mjs";
import { getStatus, formatStatus } from "./lib/status.mjs";
import { appendExperiment, readExperiments } from "./lib/experiments.mjs";
import { isValidDate, localDate, redact } from "./lib/util.mjs";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(SRC_DIR, "..");
const HELP = `github-growth ledger

Usage (run with local node, working directory = project root):
  node src/cli.mjs snapshot   [--date YYYY-MM-DD]   collect API snapshot -> data/<date>.json (atomic)
  node src/cli.mjs report     [--date YYYY-MM-DD]   build Chinese brief -> outbox/<date>.md
  node src/cli.mjs daily      [--date YYYY-MM-DD]   snapshot + report + logs/last_run.json (scheduled entry)
  node src/cli.mjs status     [--date YYYY-MM-DD] [--json]
  node src/cli.mjs experiment add --repo R --action "..." --hypothesis "..." [--metric stars] [--window 7] [--notes "..."] [--date D]
  node src/cli.mjs experiment list [--json]

Options:
  --root DIR       project root override (default: parent of src)
  --secrets FILE   secrets JSON file (default: GITHUB_GROWTH_SECRETS or ./secrets.local.json)
  --api-base URL   GitHub API base (default https://api.github.com; tests use a loopback stub)
  --date DATE      calendar date in Asia/Shanghai (default: today)

Secrets are read from --secrets, GITHUB_GROWTH_SECRETS, ./secrets.local.json, or
GITHUB_GROWTH_GITHUB_TOKEN + GITHUB_GROWTH_GIT_TOKEN. Tokens are sent only in
the Authorization header and never printed or written to snapshots or logs.
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      let key = arg.slice(2);
      let value = true;
      const eq = key.indexOf("=");
      if (eq >= 0) {
        value = key.slice(eq + 1);
        key = key.slice(0, eq);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        value = argv[i + 1];
        i += 1;
      }
      flags[key] = value;
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function opt(flags, key, fallback) {
  return flags[key] !== undefined && flags[key] !== true ? String(flags[key]) : fallback;
}

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const command = positionals[0] || "help";
  if (command === "help" || flags.help === true) {
    console.log(HELP);
    return 0;
  }
  const root = path.resolve(opt(flags, "root", DEFAULT_ROOT));
  const secretsSource = { explicitPath: opt(flags, "secrets", undefined), root };
  const date = opt(flags, "date", localDate(new Date()));
  if (!isValidDate(date)) fail(`invalid --date (expected YYYY-MM-DD): ${date}`);
  const apiBase = opt(flags, "api-base", undefined);

  if (command === "snapshot") {
    const secrets = loadSecrets(secretsSource);
    const result = await runSnapshot({
      projectRoot: root, githubToken: secrets.githubToken, gitToken: secrets.gitToken,
      apiBase, now: new Date(), date,
    });
    if (!result.ok) {
      const err = result.fatal?.error || {};
      console.log(`快照失败（未写入假 0）：环节 ${result.fatal?.scope || "unknown"}${err.http_status ? ` HTTP ${err.http_status}` : ""}${err.kind ? ` ${err.kind}` : ""}${err.message ? `：${redact(err.message, [secrets.githubToken, secrets.gitToken])}` : ""}`);
      console.log(`失败记录：${result.failedPath}`);
      return 2;
    }
    const s = result.snapshot;
    console.log(`快照已保存：${result.path}`);
    console.log(`日期 ${s.date} · 状态 ${s.status} · 仓库 ${s.totals.repos} · Stars ${s.totals.stars} · Forks ${s.totals.forks} · API 缺口 ${s.errors.length} 项`);
    return 0;
  }

  if (command === "report") {
    const result = runReport({ projectRoot: root, date });
    if (result.ok) {
      console.log(`报告已生成：${result.path}`);
      return 0;
    }
    console.log(`报告已生成（数据不可用：${result.reason}）：${result.path}`);
    return 3;
  }

  if (command === "daily") {
    const { result, exitCode } = await runDaily({ projectRoot: root, secretsSource, apiBase });
    console.log(`daily 完成：状态 ${result.status} · 退出码 ${exitCode} · 日期 ${result.date}${result.totals ? ` · Stars ${result.totals.stars} · Forks ${result.totals.forks} · 仓库 ${result.totals.repos}` : " · 无有效总量"}${result.errors_count ? ` · API 缺口 ${result.errors_count}` : ""}`);
    if (result.report_path) console.log(`报告：${result.report_path}`);
    if (result.error) console.log(`错误：${result.error}`);
    return exitCode;
  }

  if (command === "status") {
    const status = getStatus({ projectRoot: root, date });
    if (flags.json === true) console.log(JSON.stringify(status, null, 2));
    else console.log(formatStatus(status));
    return 0;
  }

  if (command === "experiment") {
    const sub = positionals[1];
    const file = path.join(root, "experiments.jsonl");
    if (sub === "add") {
      for (const required of ["repo", "action", "hypothesis"]) {
        if (!opt(flags, required, "")) fail(`experiment add requires --${required}`);
      }
      const record = appendExperiment(file, {
        date,
        repo: opt(flags, "repo", ""),
        action: opt(flags, "action", ""),
        hypothesis: opt(flags, "hypothesis", ""),
        metric: opt(flags, "metric", "stars"),
        window_days: opt(flags, "window", "7"),
        notes: opt(flags, "notes", ""),
        id: opt(flags, "id", undefined),
      });
      console.log(`已登记实验：${record.id} · ${record.date} · ${record.repo} · 窗口 ${record.window_days} 天`);
      console.log(`文件：${file}`);
      return 0;
    }
    if (sub === "list") {
      const { items, invalid } = readExperiments(file);
      if (flags.json === true) console.log(JSON.stringify({ items, invalid }, null, 2));
      else {
        if (items.length === 0) console.log("暂无登记实验。");
        for (const e of items) console.log(`${e.id} · ${e.date} · ${e.repo} · ${e.metric}/${e.window_days}d · ${e.action}`);
        if (invalid.length) console.log(`无效行：${invalid.length}`);
      }
      return 0;
    }
    fail("usage: experiment add|list ...");
  }

  fail(`unknown command: ${command}\n\n${HELP}`);
  return 1;
}

main().then((code) => { process.exitCode = code; }).catch((err) => {
  console.error(`错误：${redact(err?.message || "unexpected error", [])}`);
  process.exitCode = 1;
});
