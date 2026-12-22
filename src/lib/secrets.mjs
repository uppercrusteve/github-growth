import fs from "node:fs";
import { readJsonFile } from "./util.mjs";

/**
 * Load the two read-only GitHub tokens from the shared repo-steward secrets file.
 * The returned object must never be serialized or printed; callers only forward
 * the individual token to the HTTP Authorization header.
 */
export function loadSecrets(secretsPath) {
  if (!secretsPath || !fs.existsSync(secretsPath)) {
    throw new Error(`secrets file not found: ${secretsPath || "(empty path)"}`);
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
