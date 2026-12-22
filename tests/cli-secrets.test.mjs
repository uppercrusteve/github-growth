import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { baseFixture, startStub, tempRoot, writeBaseline, writeSecrets, TOKEN_GITHUB, TOKEN_GIT } from "./helpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, "..");
const CLI = path.join(PROJECT, "src", "cli.mjs");
const DAILY = path.join(PROJECT, "scripts", "daily.mjs");

function runNode(script, args, envOverrides = {}) {
  const env = { ...process.env };
  for (const key of [
    "GITHUB_GROWTH_SECRETS", "GITHUB_GROWTH_GITHUB_TOKEN", "GITHUB_GROWTH_GIT_TOKEN",
    "GITHUB_GROWTH_LEGACY_SHARED_SECRETS", "GITHUB_GROWTH_ROOT", "GITHUB_GROWTH_API_BASE", "GITHUB_GROWTH_DATE",
  ]) delete env[key];
  Object.assign(env, envOverrides);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: PROJECT, env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function assertNoSecrets(root, tokens) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      if (entry.name === "secrets.local.json") continue;
      const text = fs.readFileSync(full, "utf8");
      for (const token of tokens) assert.ok(!text.includes(token), `${entry.name} must not persist a token`);
    }
  }
}

test("CLI snapshot and daily pick up ./secrets.local.json from --root / GITHUB_GROWTH_ROOT by default", async () => {
  const root = tempRoot("cli-local-secrets-");
  const stub = await startStub(baseFixture());
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    writeSecrets(root);
    const snap = await runNode(CLI, ["snapshot", "--root", root, "--api-base", stub.url, "--date", "2026-12-22"]);
    assert.equal(snap.code, 0, snap.stderr + snap.stdout);
    assert.ok(snap.stdout.includes("快照已保存"));
    assert.ok(fs.existsSync(path.join(root, "data", "2026-12-22.json")));
    const daily = await runNode(DAILY, [], { GITHUB_GROWTH_ROOT: root, GITHUB_GROWTH_API_BASE: stub.url, GITHUB_GROWTH_DATE: "2026-12-22" });
    assert.equal(daily.code, 0, daily.stderr + daily.stdout);
    assert.ok(daily.stdout.includes("status=partial"), daily.stdout);
    assert.ok(fs.existsSync(path.join(root, "logs", "last_run.json")));
    assertNoSecrets(root, [TOKEN_GITHUB, TOKEN_GIT]);
  } finally {
    await stub.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("GITHUB_GROWTH_SECRETS overrides a stale local file; paired env tokens work when no file exists", async () => {
  const root = tempRoot("cli-env-override-");
  const secretDir = tempRoot("cli-env-file-");
  const bare = tempRoot("cli-env-tokens-");
  const stub = await startStub(baseFixture());
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    writeSecrets(root, "tok_stale_github_0000000000", "tok_stale_git_0000000000");
    const envSecrets = writeSecrets(secretDir);
    const viaEnvFile = await runNode(CLI, ["snapshot", "--root", root, "--api-base", stub.url, "--date", "2026-12-22"], { GITHUB_GROWTH_SECRETS: envSecrets });
    assert.equal(viaEnvFile.code, 0, viaEnvFile.stderr + viaEnvFile.stdout);
    assert.ok(viaEnvFile.stdout.includes("快照已保存"));

    writeBaseline(bare, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    const viaEnvTokens = await runNode(CLI, ["snapshot", "--root", bare, "--api-base", stub.url, "--date", "2026-12-22"], {
      GITHUB_GROWTH_GITHUB_TOKEN: TOKEN_GITHUB, GITHUB_GROWTH_GIT_TOKEN: TOKEN_GIT,
    });
    assert.equal(viaEnvTokens.code, 0, viaEnvTokens.stderr + viaEnvTokens.stdout);
    assert.ok(fs.existsSync(path.join(bare, "data", "2026-12-22.json")));
    assert.ok(!viaEnvTokens.stdout.includes(TOKEN_GITHUB) && !viaEnvTokens.stdout.includes(TOKEN_GIT));
    assertNoSecrets(root, [TOKEN_GITHUB, TOKEN_GIT]);
    assertNoSecrets(bare, [TOKEN_GITHUB, TOKEN_GIT]);
  } finally {
    await stub.close();
    for (const dir of [root, secretDir, bare]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("missing secrets fails explicitly and daily exits 2 without inventing a snapshot", async () => {
  const root = tempRoot("cli-no-secrets-");
  const stub = await startStub(baseFixture());
  try {
    const snap = await runNode(CLI, ["snapshot", "--root", root, "--api-base", stub.url, "--date", "2026-12-22"]);
    assert.equal(snap.code, 1, snap.stderr + snap.stdout);
    assert.ok(snap.stderr.includes("secrets file not found"));
    assert.ok(snap.stderr.includes("secrets.example.json"));
    const daily = await runNode(DAILY, [], { GITHUB_GROWTH_ROOT: root, GITHUB_GROWTH_API_BASE: stub.url, GITHUB_GROWTH_DATE: "2026-12-22" });
    assert.equal(daily.code, 2, daily.stderr + daily.stdout);
    assert.ok(daily.stdout.includes("status=failed"), daily.stdout);
    const lastRun = JSON.parse(fs.readFileSync(path.join(root, "logs", "last_run.json"), "utf8"));
    assert.equal(lastRun.exit_code, 2);
    assert.equal(lastRun.totals, null);
    assert.ok(!fs.existsSync(path.join(root, "data", "2026-12-22.json")));
    const failReport = fs.readFileSync(path.join(root, "outbox", "2026-12-22.md"), "utf8");
    assert.ok(failReport.includes("数据不可用"));
  } finally {
    await stub.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
