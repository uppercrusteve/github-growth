import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadSecrets } from "../src/lib/secrets.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, "..");
const DEMO = path.join(PROJECT, "scripts", "demo.mjs");
const EXAMPLE_REPORT = path.join(PROJECT, "docs", "EXAMPLE_REPORT.md");

function normalized(text) {
  return text.replace(/\r\n/g, "\n");
}

test("docs/EXAMPLE_REPORT.md is exactly the current offline pipeline output and is clearly labeled as example data", () => {
  const check = spawnSync(process.execPath, [DEMO, "--check", EXAMPLE_REPORT], { cwd: PROJECT, encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr + check.stdout);
  const doc = normalized(fs.readFileSync(EXAMPLE_REPORT, "utf8"));
  assert.ok(doc.startsWith("> **示例数据**："), "the first line must mark the report as synthetic example data");
  assert.ok(doc.includes("不代表任何真实账号的数据"));
  assert.ok(doc.includes("# GitHub 增长简报 · 2026-12-22"));
  assert.ok(doc.includes("历史基线是 2026-12-20 的 2 / 1。"));
  assert.ok(doc.includes("新 stargazer 1 位：alpha/dave"));
  assert.ok(doc.includes("新 fork 1 个：erin/alpha"));
  assert.ok(doc.includes("`exp-20261221-readme` · 2026-12-21 · alpha · 观察中 第 2/7 天"));
  assert.ok(doc.includes("窗口内观察（至 2026-12-23 不含）：stars 2 · forks 1 · views 5 · clones 3"));
  assert.ok(doc.includes("## 数据缺口（2 项 API 读取失败，未按 0 计）"));
  for (const bad of ["undefined", "NaN", "tok_github_FIXTURE", "tok_git_FIXTURE"]) {
    assert.ok(!doc.includes(bad), `example report must not contain ${bad}`);
  }
  const printed = spawnSync(process.execPath, [DEMO], { cwd: PROJECT, encoding: "utf8" });
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(normalized(printed.stdout), doc, "npm run demo must print the same document as docs/EXAMPLE_REPORT.md");
});

test("secrets.example.json has only placeholder tokens and keeps the two-key schema", () => {
  const file = path.join(PROJECT, "secrets.example.json");
  const example = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(example).sort(), ["git_token", "github_token"]);
  for (const value of Object.values(example)) {
    assert.equal(typeof value, "string");
    assert.match(value, /^REPLACE_WITH_/);
    assert.ok(value.length < 64);
  }
  assert.deepEqual(loadSecrets(file), { githubToken: example.github_token, gitToken: example.git_token });
});

test("repository keeps local secrets untracked and has a CI workflow with read-only permissions", () => {
  const ignore = normalized(fs.readFileSync(path.join(PROJECT, ".gitignore"), "utf8")).split("\n").map((l) => l.trim());
  assert.ok(ignore.includes("secrets.local.json"), ".gitignore must exclude secrets.local.json");
  assert.ok(!ignore.includes("secrets.example.json"), "the example config must stay tracked");
  const ci = normalized(fs.readFileSync(path.join(PROJECT, ".github", "workflows", "ci.yml"), "utf8"));
  assert.match(ci, /permissions:\s*\n\s+contents:\s*read/);
  assert.match(ci, /node-version:\s*\[[^\]]*20[^\]]*22[^\]]*24[^\]]*\]/);
  assert.match(ci, /run:\s*npm test/);
});
