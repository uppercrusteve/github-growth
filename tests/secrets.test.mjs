import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadSecrets, resolveSecretsSource } from "../src/lib/secrets.mjs";
import { tempRoot, writeJson, writeSecrets, TOKEN_GITHUB, TOKEN_GIT } from "./helpers.mjs";

test("loadSecrets reads the two tokens from a UTF-8 BOM file, trims values and ignores extra keys", () => {
  const root = tempRoot("secrets-load-");
  try {
    const file = writeSecrets(root);
    assert.deepEqual(loadSecrets(file), { githubToken: TOKEN_GITHUB, gitToken: TOKEN_GIT });
    const padded = writeSecrets(root, `  ${TOKEN_GITHUB}  `, `\t${TOKEN_GIT}\n`);
    assert.deepEqual(loadSecrets(padded), { githubToken: TOKEN_GITHUB, gitToken: TOKEN_GIT });
    const raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    assert.equal("smtp_password" in raw, true, "fixture includes an unrelated key that must be ignored");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("loadSecrets rejects missing files, invalid JSON and missing token fields without echoing values", () => {
  const root = tempRoot("secrets-bad-");
  try {
    assert.throws(() => loadSecrets(path.join(root, "absent.json")), /secrets file not found/);
    fs.writeFileSync(path.join(root, "broken.json"), "{not-json", "utf8");
    assert.throws(() => loadSecrets(path.join(root, "broken.json")), /not valid JSON/);
    fs.writeFileSync(path.join(root, "no-git.json"), JSON.stringify({ github_token: TOKEN_GITHUB }), "utf8");
    assert.throws(() => loadSecrets(path.join(root, "no-git.json")), /missing git_token/);
    fs.writeFileSync(path.join(root, "no-github.json"), JSON.stringify({ git_token: TOKEN_GIT }), "utf8");
    assert.throws(() => loadSecrets(path.join(root, "no-github.json")), /missing github_token/);
    fs.writeFileSync(path.join(root, "blank.json"), JSON.stringify({ github_token: "  ", git_token: TOKEN_GIT }), "utf8");
    assert.throws(() => loadSecrets(path.join(root, "blank.json")), /missing github_token/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("resolveSecretsSource precedence: explicit > GITHUB_GROWTH_SECRETS > local secrets.local.json > env tokens", () => {
  const root = tempRoot("secrets-root-");
  const other = tempRoot("secrets-other-");
  try {
    const envFile = writeSecrets(other, "tok_env_github_1234567890", "tok_env_git_1234567890");
    const env = { GITHUB_GROWTH_SECRETS: envFile, GITHUB_GROWTH_GITHUB_TOKEN: "tok_env_only_github_123", GITHUB_GROWTH_GIT_TOKEN: "tok_env_only_git_123" };
    // Explicit --secrets wins over everything, including the environment file and local file.
    const admin = writeSecrets(root, "tok_local_github_1234567890", "tok_local_git_1234567890");
    assert.deepEqual(resolveSecretsSource({ explicitPath: admin, root, env }), { kind: "path", path: path.resolve(admin) });
    assert.deepEqual(loadSecrets({ explicitPath: admin, root, env }), { githubToken: "tok_local_github_1234567890", gitToken: "tok_local_git_1234567890" });
    // GITHUB_GROWTH_SECRETS wins over the project-local file.
    assert.deepEqual(resolveSecretsSource({ root, env }), { kind: "path", path: path.resolve(envFile) });
    assert.deepEqual(loadSecrets(undefined, { root, env }), { githubToken: "tok_env_github_1234567890", gitToken: "tok_env_git_1234567890" });
    // The project-local file wins over environment token variables.
    assert.deepEqual(resolveSecretsSource({ root, env: { GITHUB_GROWTH_GITHUB_TOKEN: "tok_env_only_github_123", GITHUB_GROWTH_GIT_TOKEN: "tok_env_only_git_123" } }), { kind: "path", path: path.join(root, "secrets.local.json") });
    // Environment tokens are a ready-to-use fallback when no file is configured.
    const bare = tempRoot("secrets-bare-");
    try {
      assert.deepEqual(resolveSecretsSource({ root: bare, env: { GITHUB_GROWTH_GIT_TOKEN: "tok_env_only_git_123", GITHUB_GROWTH_GITHUB_TOKEN: "tok_env_only_github_123" } }), { kind: "env", githubToken: "tok_env_only_github_123", gitToken: "tok_env_only_git_123" });
      assert.deepEqual(loadSecrets(undefined, { root: bare, env: { GITHUB_GROWTH_GITHUB_TOKEN: " tok_env_only_github_123 ", GITHUB_GROWTH_GIT_TOKEN: "tok_env_only_git_123" } }), { githubToken: "tok_env_only_github_123", gitToken: "tok_env_only_git_123" });
      assert.throws(() => loadSecrets(undefined, { root: bare, env: { GITHUB_GROWTH_GITHUB_TOKEN: "only-one" } }), /must be set together/);
      assert.throws(() => resolveSecretsSource({ root: bare, env: {} }), /secrets file not found/);
    } finally {
      fs.rmSync(bare, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test("legacy sibling repo-steward path is opt-in, keeping the original deployment working", () => {
  const parent = tempRoot("secrets-legacy-");
  try {
    const project = path.join(parent, "github-growth");
    fs.mkdirSync(project, { recursive: true });
    writeJson(path.join(parent, "repo-steward", "secrets.local.json"), { github_token: "tok_legacy_github_123456", git_token: "tok_legacy_git_123456" });
    assert.throws(() => resolveSecretsSource({ root: project, env: {} }), /secrets file not found/);
    const legacyEnv = { GITHUB_GROWTH_LEGACY_SHARED_SECRETS: "1" };
    assert.deepEqual(resolveSecretsSource({ root: project, env: legacyEnv }), { kind: "path", path: path.join(parent, "repo-steward", "secrets.local.json") });
    assert.deepEqual(loadSecrets(undefined, { root: project, env: legacyEnv }), { githubToken: "tok_legacy_github_123456", gitToken: "tok_legacy_git_123456" });
    // A local secrets.local.json exists: it wins even when the legacy switch is enabled.
    writeSecrets(project, "tok_project_github_123456", "tok_project_git_123456");
    assert.deepEqual(loadSecrets(undefined, { root: project, env: legacyEnv }), { githubToken: "tok_project_github_123456", gitToken: "tok_project_git_123456" });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});
