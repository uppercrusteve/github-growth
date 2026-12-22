import fs from "node:fs";
import path from "node:path";
import { readJsonFile } from "./util.mjs";

const DEFAULT_FILE_NAME = "secrets.local.json";

/**
 * Resolve where tokens come from without ever guessing a shared directory
 * outside the project. Precedence:
 *   1. explicit --secrets FILE
 *   2. GITHUB_GROWTH_SECRETS
 *   3. ./secrets.local.json in the project root
 *   4. GITHUB_GROWTH_GITHUB_TOKEN + GITHUB_GROWTH_GIT_TOKEN environment tokens
 * The optional legacy ../repo-steward/secrets.local.json path is accepted only
 * when GITHUB_GROWTH_LEGACY_SHARED_SECRETS=1, so the original single-user
 * deployment keeps working without making that sibling path the default for
 * everyone else.
 */
export function resolveSecretsSource({ explicitPath, root, env = process.env } = {}) {
  const candidate = typeof explicitPath === "string" && explicitPath.trim() ? explicitPath.trim() : "";
  if (candidate) return { kind: "path", path: path.resolve(candidate) };
  const fromEnv = typeof env.GITHUB_GROWTH_SECRETS === "string" ? env.GITHUB_GROWTH_SECRETS.trim() : "";
  if (fromEnv) return { kind: "path", path: path.resolve(fromEnv) };
  const rootPath = root ? path.resolve(root) : process.cwd();
  const local = path.join(rootPath, DEFAULT_FILE_NAME);
  if (fs.existsSync(local)) return { kind: "path", path: local };
  const legacyEnabled = env.GITHUB_GROWTH_LEGACY_SHARED_SECRETS === "1";
  if (legacyEnabled && root) {
    const legacy = path.resolve(rootPath, "..", "repo-steward", DEFAULT_FILE_NAME);
    if (fs.existsSync(legacy)) return { kind: "path", path: legacy };
  }
  const githubToken = typeof env.GITHUB_GROWTH_GITHUB_TOKEN === "string" ? env.GITHUB_GROWTH_GITHUB_TOKEN.trim() : "";
  const gitToken = typeof env.GITHUB_GROWTH_GIT_TOKEN === "string" ? env.GITHUB_GROWTH_GIT_TOKEN.trim() : "";
  if (githubToken || gitToken) {
    if (!githubToken || !gitToken) {
      throw new Error("GITHUB_GROWTH_GITHUB_TOKEN and GITHUB_GROWTH_GIT_TOKEN must be set together (or use a secrets file)");
    }
    return { kind: "env", githubToken, gitToken };
  }
  throw new Error(
    `secrets file not found: ${local}\n`
    + "Create it from secrets.example.json, set --secrets FILE, set GITHUB_GROWTH_SECRETS, or provide both\n"
    + "GITHUB_GROWTH_GITHUB_TOKEN and GITHUB_GROWTH_GIT_TOKEN. Tokens are never written to snapshots or logs.",
  );
}

/**
 * Load the two read-only GitHub tokens from a local secrets file or environment.
 * The returned object must never be serialized or printed; callers only forward
 * the individual token to the HTTP Authorization header.
 */
export function loadSecrets(secretsSource, { root, env = process.env } = {}) {
  const source = typeof secretsSource === "string"
    ? { explicitPath: secretsSource }
    : secretsSource || {};
  const effectiveRoot = root ?? source.root;
  const resolved = source.kind === "path" && source.path
    ? { kind: "path", path: path.resolve(source.path) }
    : source.kind === "env" && source.githubToken && source.gitToken
      ? { kind: "env", githubToken: source.githubToken, gitToken: source.gitToken }
      : resolveSecretsSource({ explicitPath: source.explicitPath, root: effectiveRoot, env });
  if (resolved.kind === "env") return { githubToken: resolved.githubToken, gitToken: resolved.gitToken };
  const secretsPath = resolved.path;
  if (!fs.existsSync(secretsPath)) {
    throw new Error(`secrets file not found: ${secretsPath}`);
  }
  let raw;
  try {
    raw = readJsonFile(secretsPath);
  } catch {
    throw new Error("secrets file is not valid JSON");
  }
  const githubToken = typeof raw.github_token === "string" ? raw.github_token.trim() : "";
  const gitToken = typeof raw.git_token === "string" ? raw.git_token.trim() : "";
  if (!githubToken) throw new Error("secrets file is missing github_token");
  if (!gitToken) throw new Error("secrets file is missing git_token");
  return { githubToken, gitToken };
}
