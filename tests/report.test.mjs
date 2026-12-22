import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { appendExperiment } from "../src/lib/experiments.mjs";
import { buildFailureReport, mdSafe, runReport } from "../src/lib/report.mjs";
import { runSnapshot, saveFailedAttempt } from "../src/lib/snapshot.mjs";
import { baseFixture, fakeFetch, fixtureHandler, makeRun, tempRoot, writeBaseline, TOKEN_GITHUB, TOKEN_GIT } from "./helpers.mjs";

function nextStepLines(md) {
  const section = md.split("## 下一步增长实验（最多 3 个）")[1] || "";
  return section.split("\n").filter((l) => /^\d+\. /.test(l));
}

async function firstRun(root, cfg, nowIso, date) {
  return runSnapshot({ projectRoot: root, githubToken: cfg.tokens.github, gitToken: cfg.tokens.git, fetchImpl: fakeFetch(fixtureHandler(cfg)), now: new Date(nowIso), date, retryDelayMs: 1 });
}

function grownConfig() {
  const cfg = baseFixture();
  cfg.stargazers.alpha.push({ login: "dave", starred_at: "2026-12-21T09:30:00Z" });
  cfg.forks.alpha.push({ full_name: "erin/alpha", html_url: "https://github.com/erin/alpha", created_at: "2026-12-21T09:40:00Z", owner: { login: "erin" } });
  cfg.repos[0].stargazers_count = 4;
  cfg.repos[0].forks_count = 2;
  cfg.releases.alpha = [{ tag_name: "v1.1.0", name: "v1.1", draft: false, prerelease: false, html_url: "https://github.com/ownerA/alpha/releases/tag/v1.1.0", published_at: "2026-12-21T09:45:00Z" }];
  cfg.traffic.alpha.views.body.count = 80;
  return cfg;
}

// Simulates the real post-fix state: profile workflows have newer successes after historical
// failures, while beta/ci is still genuinely failing (latest run = failure).
function recoveredConfig({ pendingBeta = true } = {}) {
  const cfg = baseFixture();
  cfg.runs.profile = [
    makeRun("stats", "success", "2026-12-22T01:20:00Z", 6001),
    makeRun("skill-radar", "success", "2026-12-22T01:10:00Z", 6002),
    makeRun("stats", "failure", "2026-12-21T07:29:46Z", 50751660873),
    makeRun("skill-radar", "failure", "2026-12-21T01:18:34Z", 50706558469),
    makeRun("stats", "failure", "2026-12-20T06:45:00Z", 50592725290),
    makeRun("skill-radar", "failure", "2026-12-20T01:03:31Z", 50562699643),
    makeRun("stats", "failure", "2026-12-18T06:52:06Z", 50243377261),
  ];
  cfg.runs.beta = pendingBeta ? [
    makeRun("ci", "failure", "2026-12-22T01:30:00Z", 7001, "beta"),
    makeRun("ci", "failure", "2026-12-21T12:00:00Z", 7002, "beta"),
    makeRun("ci", "success", "2026-12-20T12:00:00Z", 7003, "beta"),
  ] : [];
  return cfg;
}

test("report on partial first snapshot is explicit about gaps, shows only real totals and at most 3 experiments", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    const cfg = baseFixture();
    const run = await firstRun(root, cfg, "2026-12-21T09:05:00+08:00", "2026-12-21");
    assert.equal(run.ok, true);
    const rep = runReport({ projectRoot: root, date: "2026-12-21" });
    assert.equal(rep.ok, true);
    const md = rep.markdown;
    assert.ok(md.startsWith("# GitHub 增长简报 · 2026-12-21"));
    assert.ok(md.includes("| Stars | 3 | —（首次运行） | —（当日首份） | +2 |"));
    assert.ok(md.includes("| Forks | 1 | —（首次运行） | —（当日首份） | 0 |"));
    assert.ok(md.includes("状态：部分可用（2 项 API 读取失败）"));
    assert.ok(md.includes("历史基线是 2026-12-20 的 1 / 1。"), "baseline sentence must follow the loaded baseline instead of hard-coded numbers");
    assert.ok(md.includes("首次快照，无更早快照可比"));
    assert.ok(md.includes("已知外部 stargazers 2 位：alpha/alice（2026-12-20）；alpha/bob（2026-12-21）"));
    assert.ok(md.includes("外部 forks 1 个：carol/alpha（2026-12-19）"));

    // Traffic: alpha is readable, beta views/clones unavailable; totals must be from readable repos with an explicit caveat.
    assert.ok(md.includes("Views 合计：75 次 / 41 unique"));
    assert.ok(md.includes("可读取 2/3 个仓库，1 个不可用"));
    assert.ok(md.includes("仓库 Top：alpha 75（41 unique）"));
    assert.ok(md.includes("Clones 合计：7 次 / 6 unique"));
    assert.ok(md.includes("来源 Top：github.com 20（12 unique）；Baidu 2（2 unique）"));
    assert.ok(md.includes("热门路径 Top：alpha · Overview 30（20 unique）"));
    assert.ok(!md.includes("beta 0"));

    // Actions failures with recent link and grouped data gaps with HTTP status.
    assert.ok(md.includes("## Actions 状态（按每个 workflow 的最新 run 判定）"));
    assert.ok(md.includes("**待修复（最新 run 仍失败）**"));
    assert.ok(md.includes("- 待修复：profile › stats — 最新 run 为 failure（2026-12-21 07:29 UTC）；近 7 天历史失败 1 次 [最新失败日志](https://github.com/ownerA/profile/actions/runs/50751660873)"));
    assert.ok(!md.includes("已恢复："));
    assert.ok(md.includes("## 数据缺口（2 项 API 读取失败，未按 0 计）"));
    assert.ok(md.includes("流量 views：1 项不可用 — HTTP 404"));
    assert.ok(md.includes("流量 clones：1 项不可用 — HTTP 403"));
    assert.ok(md.includes("ownerA/beta"));

    assert.ok(md.includes("## 7 天实验窗口归因（观察值，非因果）"));
    assert.ok(md.includes("暂无登记实验"));
    const steps = nextStepLines(md);
    assert.equal(steps.length, 3);
    assert.ok(steps[0].includes("修复 profile › stats"));
    assert.ok(steps[1].includes("README 首屏转化实验"));
    assert.ok(steps[2].includes("跟 fork 者对话"));
    assert.ok(md.includes("## 下一步增长实验（最多 3 个）"));
    for (const bad of ["undefined", "NaN", "null", TOKEN_GITHUB, TOKEN_GIT]) assert.ok(!md.includes(bad), `report must not contain ${bad}`);
    // Report is written atomically to outbox/<date>.md.
    assert.equal(fs.readFileSync(path.join(root, "outbox", "2026-12-21.md"), "utf8"), md);
    assert.deepEqual(fs.readdirSync(path.join(root, "outbox")), ["2026-12-21.md"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("growth report shows day delta, baseline delta, new stargazer/fork, release, traffic and 7-day experiment observation", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    const cfg1 = baseFixture();
    await firstRun(root, cfg1, "2026-12-21T09:05:00+08:00", "2026-12-21");
    appendExperiment(path.join(root, "experiments.jsonl"), {
      id: "exp-alpha-readme", date: "2026-12-21", repo: "alpha", metric: "stars",
      action: "发布 v1.1.0 并更新 README 首屏", hypothesis: "更清晰的首屏演示能提升 views 到 stars 的转化", window_days: 7,
    });
    const cfg2 = grownConfig();
    const run2 = await firstRun(root, cfg2, "2026-12-22T09:05:00+08:00", "2026-12-22");
    assert.equal(run2.ok, true);
    const rep = runReport({ projectRoot: root, date: "2026-12-22" });
    const md = rep.markdown;
    assert.ok(md.includes("| Stars | 4 | +1 | —（当日首份） | +3 |"));
    assert.ok(md.includes("| Forks | 2 | +1 | —（当日首份） | +1 |"));
    assert.ok(md.includes("新 stargazer 1 位：alpha/dave（2026-12-21）"));
    assert.ok(md.includes("新 fork 1 个：erin/alpha"));
    assert.ok(md.includes("新 Release：alpha v1.1.0（2026-12-21） [发布页](https://github.com/ownerA/alpha/releases/tag/v1.1.0)"));
    assert.ok(md.includes("Views 合计：80 次 / 41 unique"));
    assert.ok(md.includes("仓库 Top：alpha 80（41 unique）"));
    assert.ok(!md.includes("较前一快照无变化"));

    // Experiment is active (day 2 of 7) and observed through the report date:
    // stars in [12-21, 12-23) local = bob + dave; forks = erin; traffic buckets dated 12-21 only = 5 views / 3 clones.
    assert.ok(md.includes("`exp-alpha-readme` · 2026-12-21 · alpha · 观察中 第 2/7 天 · 窗口 2026-12-21 → 2026-12-27"));
    assert.ok(md.includes("动作：发布 v1.1.0 并更新 README 首屏"));
    assert.ok(md.includes("假设：更清晰的首屏演示能提升 views 到 stars 的转化"));
    assert.ok(md.includes("窗口内观察（至 2026-12-23 不含）：stars 2 · forks 1 · views 5 · clones 3"));
    assert.equal(nextStepLines(md).length, 3);
    for (const bad of ["undefined", "NaN", "null", TOKEN_GITHUB, TOKEN_GIT]) assert.ok(!md.includes(bad), `report must not contain ${bad}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workflow with a newer success is marked recovered and never enters next-step fixes; only latest=failure is pending", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    const run = await firstRun(root, recoveredConfig({ pendingBeta: true }), "2026-12-22T09:05:00+08:00", "2026-12-22");
    assert.equal(run.ok, true);
    const md = runReport({ projectRoot: root, date: "2026-12-22" }).markdown;
    assert.ok(md.includes("## Actions 状态（按每个 workflow 的最新 run 判定）"));
    assert.ok(md.includes("**待修复（最新 run 仍失败）**"));
    assert.ok(md.includes("- 待修复：beta › ci — 最新 run 为 failure（2026-12-22 01:30 UTC）；近 7 天历史失败 2 次"));
    assert.ok(md.includes("**已恢复（历史失败后已有更新的 success）**"));
    assert.ok(md.includes("- 已恢复：profile › stats — 已恢复（最近 success 2026-12-22 01:20 UTC；7 天历史失败 3 次） [最近 success](https://github.com/ownerA/profile/actions/runs/6001)"));
    assert.ok(md.includes("- 已恢复：profile › skill-radar — 已恢复（最近 success 2026-12-22 01:10 UTC；7 天历史失败 2 次） [最近 success](https://github.com/ownerA/profile/actions/runs/6002)"));
    assert.ok(!md.includes("待修复：profile"));
    assert.ok(!md.includes("待修复：profile › stats") && !md.includes("待修复：profile › skill-radar"));

    const steps = nextStepLines(md);
    assert.equal(steps.length, 3);
    assert.ok(steps[0].includes("修复 beta › ci"));
    assert.ok(steps[0].includes("最新 run 仍为 failure（2026-12-22 01:30 UTC；近 7 天历史失败 2 次）"));
    assert.ok(!steps[0].includes("profile"));
    assert.ok(steps[1].includes("README 首屏转化实验"));
    assert.ok(steps[2].includes("跟 fork 者对话"));
    assert.ok(steps.every((s) => !s.includes("profile ›")));
    assert.ok(!md.includes("持续待办"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("all recovered workflows leave only genuine growth experiments in next steps", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    await firstRun(root, recoveredConfig({ pendingBeta: false }), "2026-12-22T09:05:00+08:00", "2026-12-22");
    const md = runReport({ projectRoot: root, date: "2026-12-22" }).markdown;
    assert.ok(md.includes("待修复：无（没有最新 run 仍失败的 workflow，历史失败不再列入下一步修复）。"));
    assert.ok(md.includes("已恢复：profile › stats — 已恢复（最近 success 2026-12-22 01:20 UTC；7 天历史失败 3 次）"));
    assert.ok(md.includes("已恢复：profile › skill-radar — 已恢复（最近 success 2026-12-22 01:10 UTC；7 天历史失败 2 次）"));
    assert.ok(!md.includes("**待修复（最新 run 仍失败）**"));
    const steps = nextStepLines(md);
    assert.equal(steps.length, 2, "only the README experiment and fork outreach remain actionable");
    assert.ok(steps[0].includes("README 首屏转化实验"));
    assert.ok(steps[1].includes("跟 fork 者对话"));
    assert.ok(steps.every((s) => !s.includes("修复 ") && !s.includes("Actions") && !s.includes("workflow")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("recovery is reported as a change (not quiet); an identical recovered rerun is quiet and summarizes recovery without pending fixes", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    await firstRun(root, baseFixture(), "2026-12-22T09:05:00+08:00", "2026-12-22");
    const recovered = await firstRun(root, recoveredConfig({ pendingBeta: false }), "2026-12-22T09:35:00+08:00", "2026-12-22");
    assert.equal(recovered.snapshot.changes.quiet, false, "latest conclusions changed from failure to success, so this is not a quiet day");
    const md = runReport({ projectRoot: root, date: "2026-12-22" }).markdown;
    assert.ok(md.includes("已恢复：profile › stats"));
    assert.ok(md.includes("待修复：无"));
    const steps = nextStepLines(md);
    assert.equal(steps.length, 2);
    assert.ok(steps.every((s) => !s.includes("修复 ")));

    const again = await firstRun(root, recoveredConfig({ pendingBeta: false }), "2026-12-22T09:50:00+08:00", "2026-12-22");
    assert.equal(again.snapshot.changes.quiet, true);
    const quietMd = runReport({ projectRoot: root, date: "2026-12-22" }).markdown;
    assert.ok(quietMd.includes("较前一快照无变化"));
    assert.ok(quietMd.includes("已恢复 2 个（profile › stats（最近 success 2026-12-22 01:20 UTC）"));
    assert.ok(quietMd.includes("Actions：无待修复 workflow；已恢复 2 个（profile › stats（最近 success 2026-12-22 01:20 UTC）；profile › skill-radar（最近 success 2026-12-22 01:10 UTC）），不再列入下一步修复。"));
    assert.ok(!quietMd.includes("持续待办"));
    assert.ok(!quietMd.includes("## Actions 状态"));
    const quietSteps = nextStepLines(quietMd);
    assert.equal(quietSteps.length, 2);
    assert.ok(quietSteps.every((s) => !s.includes("修复 ")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("quiet no-change snapshot yields short report without repeating traffic tables, still with <=3 next experiments", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root);
    const cfg = baseFixture();
    await firstRun(root, cfg, "2026-12-21T09:05:00+08:00", "2026-12-21");
    // Add a completed experiment from long ago and a far-future one: neither should be shown.
    appendExperiment(path.join(root, "experiments.jsonl"), { id: "old", date: "2026-11-01", repo: "alpha", metric: "stars", action: "old", hypothesis: "old", window_days: 7 });
    appendExperiment(path.join(root, "experiments.jsonl"), { id: "future", date: "2027-01-20", repo: "alpha", metric: "stars", action: "future", hypothesis: "future", window_days: 7 });
    const second = await firstRun(root, cfg, "2026-12-21T10:05:00+08:00", "2026-12-21");
    assert.equal(second.snapshot.changes.quiet, true);
    const rep = runReport({ projectRoot: root, date: "2026-12-21" });
    const md = rep.markdown;
    assert.ok(md.includes("较前一快照无变化：stars / forks / 流量 / Actions 失败项均持平，不重复展开。"));
    assert.ok(md.includes("| Stars | 3 | 0 | 0 | +2 |"));
    assert.ok(md.includes("| Forks | 1 | 0 | 0 | 0 |"));
    assert.ok(md.includes("较历史基线 1 / 1"));
    assert.ok(!md.includes("## 流量 Top"));
    assert.ok(!md.includes("## 增长来源"));
    assert.ok(!md.includes("## Actions 失败"));
    assert.ok(md.includes("数据缺口：2 项 API 读取失败"));
    assert.ok(md.includes("近 7 天没有处于窗口内或刚结束的实验"));
    const steps = nextStepLines(md);
    assert.ok(steps.length >= 1 && steps.length <= 3);
    assert.ok(!md.includes("exp-old") && !md.includes("future"));
    const lineCount = md.split("\n").length;
    assert.ok(lineCount < 42, `quiet report should stay short, got ${lineCount} lines`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("failure reports never fabricate zero totals and missing-snapshot report is explicit", async () => {
  const root = tempRoot();
  try {
    const now = new Date("2026-12-21T09:05:00+08:00");
    saveFailedAttempt({ date: "2026-12-21", now, fatal: { scope: "auth.github_token", error: { kind: "unauthorized", http_status: 401, message: `Bad credentials ${TOKEN_GITHUB}` } } }, path.join(root, "data"));
    const rep = runReport({ projectRoot: root, date: "2026-12-21" });
    assert.equal(rep.ok, false);
    assert.equal(rep.wrote, true);
    assert.equal(rep.reason, "snapshot_failed");
    const md = rep.markdown;
    assert.ok(md.includes("## 数据不可用"));
    assert.ok(md.includes("今日尚无成功快照，因此不给出 Stars / Forks 数值（不使用 0 替代）。"));
    assert.ok(md.includes("HTTP 401"));
    assert.ok(md.includes("当日失败尝试：1 次"));
    assert.ok(md.includes("先恢复数据采集"));
    assert.ok(!md.includes(TOKEN_GITHUB));
    assert.ok(!/\| Stars \| 0 \|/.test(md));
    assert.equal(fs.existsSync(path.join(root, "outbox", "2026-12-21.md")), true);

    const none = runReport({ projectRoot: root, date: "2026-12-25" });
    assert.equal(none.ok, false);
    assert.equal(none.reason, "no_snapshot");
    assert.ok(none.markdown.includes("数据不可用"));
    const direct = buildFailureReport({ date: "2026-12-25", attempts: [] });
    assert.ok(direct.includes("今日尚无成功快照"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mdSafe neutralizes pipes, brackets, HTML and emphasis from API-controlled text", () => {
  const out = mdSafe("evil|pipe [link](http://x) <b>bold</b> `code` *star* under_score", 200);
  assert.ok(out.includes("\\|"));
  assert.ok(out.includes("\\[link\\]"));
  assert.ok(out.includes("&lt;b&gt;"));
  assert.ok(out.includes("\\*star\\*"));
  assert.ok(out.includes("under\\_score"));
  assert.ok(!out.includes("`code`"));
});
