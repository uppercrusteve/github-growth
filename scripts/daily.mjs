#!/usr/bin/env node
// Scheduled entry (GithubGrowth-Daily, 09:05 Asia/Shanghai): snapshot -> report -> logs.
// Uses only Node built-ins; secrets stay in memory and are never logged.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDaily } from "../src/lib/pipeline.mjs";

const root = process.env.GITHUB_GROWTH_ROOT ? path.resolve(process.env.GITHUB_GROWTH_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const secretsPath = process.env.GITHUB_GROWTH_SECRETS || path.resolve(root, "..", "repo-steward", "secrets.local.json");
const { result, exitCode } = await runDaily({
  projectRoot: root,
  secretsPath,
  apiBase: process.env.GITHUB_GROWTH_API_BASE || undefined,
  date: process.env.GITHUB_GROWTH_DATE || undefined,
});
const parts = [`status=${result.status}`, `exit=${exitCode}`, `date=${result.date}`];
if (result.totals) parts.push(`repos=${result.totals.repos}`, `stars=${result.totals.stars}`, `forks=${result.totals.forks}`);
if (result.errors_count) parts.push(`api_errors=${result.errors_count}`);
if (result.report_path) parts.push(`report=${result.report_path}`);
if (result.error) parts.push(`error=${result.error}`);
console.log(parts.join(" | "));
process.exitCode = exitCode;
