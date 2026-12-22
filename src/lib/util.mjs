import fs from "node:fs";
import path from "node:path";

export const TZ = "Asia/Shanghai";
export const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Calendar date in Asia/Shanghai (YYYY-MM-DD) for an instant. */
export function localDate(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) throw new Error("invalid date");
  const shifted = new Date(d.getTime() + TZ_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

/** ISO-8601 timestamp in Asia/Shanghai with an explicit +08:00 offset. */
export function localIso(input = new Date()) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) throw new Error("invalid date");
  const shifted = new Date(d.getTime() + TZ_OFFSET_MS);
  return `${shifted.toISOString().slice(0, 19)}+08:00`;
}

export function isValidDate(value) {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDays(dateStr, n) {
  if (!isValidDate(dateStr)) throw new Error(`invalid date: ${dateStr}`);
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole calendar days from a to b (b - a). */
export function diffDays(a, b) {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Math.round(ms / 86400000);
}

/** Remove secrets and credential-looking fragments from text that may be logged. */
export function redact(text, secrets = []) {
  let out = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 6) {
      out = out.split(secret).join("***");
    }
  }
  out = out.replace(/(authorization\s*[:=]\s*(?:bearer|token|basic)\s+)[^\s"',;]+/gi, "$1***");
  out = out.replace(/\b(?:github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]{20,})\b/g, "***");
  return out;
}

export function clip(text, max = 120) {
  const s = String(text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Read UTF-8 text, tolerating a UTF-8 BOM (secrets and baseline files are BOM-marked). */
export function readTextFile(file) {
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}

export function readJsonFile(file) {
  return JSON.parse(readTextFile(file));
}

/** Atomic write: temp file in the same directory, then rename over the target. */
export function atomicWriteText(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`);
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* best effort */ }
    throw err;
  }
}

export function atomicWriteJson(file, value) {
  atomicWriteText(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run an async worker over items with a fixed concurrency limit, preserving order. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => run());
  await Promise.all(workers);
  return results;
}

export function sumBy(items, fn) {
  let total = 0;
  for (const item of items) {
    const v = fn(item);
    if (Number.isFinite(v)) total += v;
  }
  return total;
}
