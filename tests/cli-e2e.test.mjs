import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { localDate } from "../src/lib/util.mjs";
import { baseFixture, startStub, tempRoot, writeBaseline, writeSecrets, TOKEN_GITHUB, TOKEN_GIT } from "./helpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, "..");
const CLI = path.join(PROJECT, "src", "cli.mjs");
const DAILY = path.join(PROJECT, "scripts", "daily.mjs");

function runNode(script, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: PROJECT, env: { ...process.env, ...env }, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function assertNoSecrets(dir, tokens) {
  for (const file of walkFiles(dir)) {
    if (path.basename(file) === "secrets.local.json") continue; // the input secret store itself
    const text = fs.readFileSync(file, "utf8");
    for (const token of tokens) assert.ok(!text.includes(token), `${path.basename(file)} must not contain a token`);
  }
  const leftovers = walkFiles(dir).filter((f) => f.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "no temporary files left after atomic writes");
}

test("CLI end-to-end over a loopback GitHub stub: snapshot, report, experiment, status; tokens never persisted", async () => {
  const root = tempRoot();
  const stub = await startStub(baseFixture());
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    const secrets = writeSecrets(root);
    const common = ["--root", root, "--secrets", secrets, "--api-base", stub.url];

    const snap = await runNode(CLI, ["snapshot", "--date", "2026-12-22", ...common]);
    assert.equal(snap.code, 0, snap.stderr);
    assert.ok(snap.stdout.includes("快照已保存"));
    assert.ok(snap.stdout.includes("仓库 3 · Stars 3 · Forks 1 · API 缺口 2"));
    assert.ok(!snap.stdout.includes(TOKEN_GITHUB) && !snap.stdout.includes(TOKEN_GIT));
    const s = JSON.parse(fs.readFileSync(path.join(root, "data", "2026-12-22.json"), "utf8"));
    assert.equal(s.status, "partial");
    assert.deepEqual(s.totals, { repos: 3, stars: 3, forks: 1, open_issues: 2 });
    assert.equal(s.repos.find((r) => r.name === "beta").traffic.views.count, null);
    assert.equal(s.comparisons.vs_history_baseline.stars_delta, 2);

    const rep = await runNode(CLI, ["report", "--date", "2026-12-22", ...common]);
    assert.equal(rep.code, 0, rep.stderr);
    assert.ok(rep.stdout.includes("报告已生成"));
    const mdPath = path.join(root, "outbox", "2026-12-22.md");
    assert.ok(fs.readFileSync(mdPath, "utf8").includes("首次快照，无更早快照可比"));

    const exp = await runNode(CLI, ["experiment", "add", "--root", root, "--date", "2026-12-22", "--repo", "alpha", "--action", "更新 README 首屏", "--hypothesis", "提升 views 到 stars 的转化", "--metric", "stars", "--window", "7", "--notes", "首屏实验"]);
    assert.equal(exp.code, 0, exp.stderr);
    assert.match(exp.stdout, /已登记实验：exp-20261222-[0-9a-f]{6}/);
    const expId = JSON.parse(fs.readFileSync(path.join(root, "experiments.jsonl"), "utf8").trim()).id;
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "experiments.jsonl"), "utf8").trim()).notes, "首屏实验");
    const rep2 = await runNode(CLI, ["report", "--date", "2026-12-22", ...common]);
    assert.equal(rep2.code, 0, rep2.stderr);
    const md2 = fs.readFileSync(mdPath, "utf8");
    assert.ok(md2.includes(`\`${expId}\` · 2026-12-22 · alpha · 观察中 第 1/7 天`));
    assert.ok(md2.includes("窗口内观察（至 2026-12-23 不含）：stars 0 · forks 0 · views 0 · clones 0"));

    const status = await runNode(CLI, ["status", "--date", "2026-12-22", "--root", root, "--json"]);
    assert.equal(status.code, 0, status.stderr);
    const st = JSON.parse(status.stdout);
    assert.equal(st.snapshot.status, "partial");
    assert.equal(st.snapshot.totals.stars, 3);
    assert.equal(st.report.exists, true);
    assert.equal(st.experiments.total, 1);
    assert.equal(st.experiments.active, 1);
    assert.equal(st.last_run, null);
    const human = await runNode(CLI, ["status", "--date", "2026-12-22", "--root", root]);
    assert.ok(human.stdout.includes("总计：Stars 3 · Forks 1 · 自有非 fork 仓库 3"));
    assertNoSecrets(root, [TOKEN_GITHUB, TOKEN_GIT]);
  } finally {
    await stub.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scheduled daily entry writes report + last_run logs and exits 2 with explicit failure notice on auth failure", async () => {
  const root = tempRoot();
  writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
  const secrets = writeSecrets(root);
  const goodStub = await startStub(baseFixture());
  try {
    const today = localDate(new Date());
    const env = { GITHUB_GROWTH_ROOT: root, GITHUB_GROWTH_SECRETS: secrets, GITHUB_GROWTH_API_BASE: goodStub.url, GITHUB_GROWTH_DATE: "2026-12-22" };
    const ok = await runNode(DAILY, [], env);
    assert.equal(ok.code, 0, ok.stderr + ok.stdout);
    assert.ok(ok.stdout.includes("status=partial"), ok.stdout);
    assert.ok(ok.stdout.includes("repos=3 | stars=3 | forks=1 | api_errors=2"), ok.stdout);
    assert.ok(!ok.stdout.includes(TOKEN_GITHUB) && !ok.stdout.includes(TOKEN_GIT));
    const lastRun = JSON.parse(fs.readFileSync(path.join(root, "logs", "last_run.json"), "utf8"));
    assert.equal(lastRun.exit_code, 0);
    assert.equal(lastRun.status, "partial");
    assert.deepEqual(lastRun.totals, { repos: 3, stars: 3, forks: 1 });
    assert.equal(lastRun.errors_count, 2);
    assert.equal(lastRun.date, "2026-12-22");
    assert.ok(fs.existsSync(path.join(root, "outbox", "2026-12-22.md")));
    assert.ok(fs.existsSync(path.join(root, "logs", "daily-2026-12-22.log")));
    assert.ok(today.length === 10);

    // Second run on the same day with identical data is a quiet no-change report.
    const okAgain = await runNode(DAILY, [], env);
    assert.equal(okAgain.code, 0, okAgain.stderr + okAgain.stdout);
    assert.ok(fs.readFileSync(path.join(root, "outbox", "2026-12-22.md"), "utf8").includes("较前一快照无变化"));
  } finally {
    await goodStub.close();
  }

  const cfgBad = baseFixture();
  cfgBad.tokens.github = "tok_github_EXPECTED_DIFFERENT_0000";
  const badStub = await startStub(cfgBad);
  try {
    const env = { GITHUB_GROWTH_ROOT: root, GITHUB_GROWTH_SECRETS: secrets, GITHUB_GROWTH_API_BASE: badStub.url, GITHUB_GROWTH_DATE: "2026-12-23" };
    const bad = await runNode(DAILY, [], env);
    assert.equal(bad.code, 2, bad.stderr + bad.stdout);
    assert.ok(bad.stdout.includes("status=failed"), bad.stdout);
    assert.ok(!bad.stdout.includes(TOKEN_GITHUB) && !bad.stdout.includes(TOKEN_GIT));
    const lastRun = JSON.parse(fs.readFileSync(path.join(root, "logs", "last_run.json"), "utf8"));
    assert.equal(lastRun.exit_code, 2);
    assert.equal(lastRun.status, "failed");
    assert.equal(lastRun.totals, null, "failed daily does not invent totals");
    assert.ok(!fs.existsSync(path.join(root, "data", "2026-12-23.json")), "no zero-filled canonical snapshot on failure");
    const failedFiles = fs.readdirSync(path.join(root, "data", "failed"));
    assert.equal(failedFiles.length, 1);
    const failed = JSON.parse(fs.readFileSync(path.join(root, "data", "failed", failedFiles[0]), "utf8"));
    assert.equal(failed.totals, null);
    assert.equal(failed.fatal.scope, "auth.github_token");
    const failReport = fs.readFileSync(path.join(root, "outbox", "2026-12-23.md"), "utf8");
    assert.ok(failReport.includes("## 数据不可用"));
    assert.ok(failReport.includes("不使用 0 替代"));
    assert.ok(fs.existsSync(path.join(root, "data", "2026-12-22.json")), "earlier good snapshot is preserved");

    const repMissing = await runNode(CLI, ["report", "--date", "2026-12-24", "--root", root]);
    assert.equal(repMissing.code, 3);
    assert.ok(fs.readFileSync(path.join(root, "outbox", "2026-12-24.md"), "utf8").includes("数据不可用"));
    assertNoSecrets(root, [TOKEN_GITHUB, TOKEN_GIT]);
  } finally {
    await badStub.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
