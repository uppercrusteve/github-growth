#!/usr/bin/env node
// Offline, deterministic demo: runs the real snapshot + report pipeline against
// the synthetic fixtures in tests/helpers.mjs. No network, no real secrets and
// no writes to data/ or outbox/. Used for README examples and the docs sync test.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectSnapshot, finalizeSnapshot } from "../src/lib/snapshot.mjs";
import { buildReport } from "../src/lib/report.mjs";
import { baseFixture, fakeFetch, fixtureHandler } from "../tests/helpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, "..");
const EXAMPLE_FILE = path.join(PROJECT, "docs", "EXAMPLE_REPORT.md");

export const EXAMPLE_BANNER = [
  "> **示例数据**：以下内容由 `npm run demo`（`scripts/demo.mjs`）使用内置合成夹具离线运行当前版本的简报生成器得到。账号 `ownerA`、仓库 `alpha` / `beta` / `profile`、用户 `alice` / `bob` / `dave` / `carol` / `erin` 与所有数值均为虚构示例，仅用于展示输出格式，不代表任何真实账号的数据。",
  "",
  "",
].join("\n");

const BASELINE = { date: "2026-12-20", total_stars: 2, total_forks: 1, total_repos: 3 };

async function collect(cfg, nowIso, date) {
  const result = await collectSnapshot({
    githubToken: cfg.tokens.github,
    gitToken: cfg.tokens.git,
    fetchImpl: fakeFetch(fixtureHandler(cfg)),
    now: new Date(nowIso),
    date,
    concurrency: 4,
    retryDelayMs: 1,
  });
  if (!result.ok) throw new Error(`demo fixture failed: ${JSON.stringify(result.fatal)}`);
  return result.snapshot;
}

function grownFixture() {
  const cfg = baseFixture();
  cfg.stargazers.alpha.push({ login: "dave", starred_at: "2026-12-21T09:30:00Z" });
  cfg.forks.alpha.push({ full_name: "erin/alpha", html_url: "https://github.com/erin/alpha", created_at: "2026-12-21T09:40:00Z", owner: { login: "erin" } });
  cfg.repos[0].stargazers_count = 4;
  cfg.repos[0].forks_count = 2;
  cfg.releases.alpha = [{ tag_name: "v1.1.0", name: "v1.1", draft: false, prerelease: false, html_url: "https://github.com/ownerA/alpha/releases/tag/v1.1.0", published_at: "2026-12-21T09:45:00Z" }];
  cfg.traffic.alpha.views.body.count = 80;
  return cfg;
}

export async function buildExampleDoc() {
  const dayOne = await collect(baseFixture(), "2026-12-21T09:05:00+08:00", "2026-12-21");
  finalizeSnapshot(dayOne, { baseline: BASELINE });
  const dayTwo = await collect(grownFixture(), "2026-12-22T09:05:00+08:00", "2026-12-22");
  finalizeSnapshot(dayTwo, { priors: [dayOne], baseline: BASELINE });
  const experiment = {
    id: "exp-20261221-readme",
    date: "2026-12-21",
    repo: "alpha",
    action: "README 首屏加入演示截图与 30 秒安装命令",
    hypothesis: "首屏演示能提升 views 到 stars 的转化",
    metric: "stars",
    window_days: 7,
    notes: "",
    created_at: "2026-12-21T10:00:00+08:00",
  };
  const report = buildReport({ snapshot: dayTwo, experiments: [experiment], invalidExperiments: [] });
  return `${EXAMPLE_BANNER}${report}`;
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, "\n");
}

const args = process.argv.slice(2);
const mode = args[0];
const doc = await buildExampleDoc();

if (mode === "--check") {
  const target = path.resolve(args[1] || EXAMPLE_FILE);
  if (!fs.existsSync(target)) {
    console.error(`示例文档不存在：${target}`);
    process.exitCode = 1;
  } else {
    const actual = normalizeNewlines(fs.readFileSync(target, "utf8"));
    if (actual !== normalizeNewlines(doc)) {
      console.error(`示例文档与当前输出不一致：${target}\n重新生成：npm run demo -- --write docs/EXAMPLE_REPORT.md`);
      process.exitCode = 1;
    }
  }
} else if (mode === "--write") {
  const target = path.resolve(args[1] || EXAMPLE_FILE);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, doc, "utf8");
  console.log(`已写入 ${target}（合成示例数据，非真实账号）`);
} else {
  process.stdout.write(doc);
}
