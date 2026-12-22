import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { appendExperiment, observeExperiment, readExperiments, selectExperiments, validateExperiment } from "../src/lib/experiments.mjs";
import { tempRoot } from "./helpers.mjs";

function observationSnapshot({ starsStatus = "ok", viewsStatus = "ok" } = {}) {
  return {
    date: "2026-12-26",
    repos: [
      {
        name: "alpha", full_name: "ownerA/alpha",
        stargazers: starsStatus === "ok" ? { status: "ok", items: [
          { login: "old", starred_at: "2026-12-20T10:00:00Z" },      // Asia/Shanghai 12-20 18:00 -> before window
          { login: "alice", starred_at: "2026-12-22T01:00:00Z" },    // 12-22 09:00 -> day 1
          { login: "bob", starred_at: "2026-12-21T23:30:00Z" },      // 12-22 07:30 -> day 1 (UTC date is 12-21!)
          { login: "carol", starred_at: "2026-12-24T00:00:00Z" },    // 12-24 08:00 -> inside
          { login: "edge", starred_at: "2026-12-28T16:30:00Z" },     // 12-29 00:30 -> outside [12-22, 12-29)
        ] } : { status: "error", http_status: 500, error_kind: "server_error", message: "boom", items: null },
        forks_list: { status: "ok", items: [
          { full_name: "old/alpha", created_at: "2026-08-01T00:00:00Z", owner: "old" },
          { full_name: "new/alpha", created_at: "2026-12-25T00:00:00Z", owner: "new" },
        ] },
        traffic: {
          views: viewsStatus === "ok" ? { status: "ok", count: 200, uniques: 99, window_days: 14, daily: [
            { date: "2026-12-21", count: 100, uniques: 50 }, // before window
            { date: "2026-12-22", count: 10, uniques: 5 },
            { date: "2026-12-24", count: 5, uniques: 4 },
            { date: "2026-12-28", count: 7, uniques: 3 },
            { date: "2026-12-29", count: 9, uniques: 1 }, // outside completed 7-day window
          ] } : { status: "error", http_status: 500, error_kind: "server_error", message: "boom", count: null, uniques: null, daily: null },
          clones: { status: "ok", count: 50, uniques: 40, window_days: 14, daily: [
            { date: "2026-12-21", count: 50, uniques: 40 },
            { date: "2026-12-22", count: 2, uniques: 2 },
            { date: "2026-12-25", count: 3, uniques: 1 },
          ] },
        },
      },
      {
        name: "beta", full_name: "ownerA/beta",
        // Beta stays readable so aggregate experiments can show a partial (not fake-zero) value.
        stargazers: { status: "ok", items: [{ login: "betafan", starred_at: "2026-12-23T00:00:00Z" }] },
        forks_list: { status: "ok", items: [] },
        traffic: {
          views: { status: "ok", count: 4, uniques: 4, window_days: 14, daily: [{ date: "2026-12-23", count: 4, uniques: 4 }] },
          clones: { status: "ok", count: 0, uniques: 0, window_days: 14, daily: [] },
        },
      },
    ],
  };
}

const BASE_EXP = {
  id: "exp-1", date: "2026-12-22", repo: "alpha", metric: "stars", window_days: 7,
  action: "README 首屏实验", hypothesis: "转化提升",
};

test("validateExperiment and JSONL persistence reject bad records and keep good lines", () => {
  const root = tempRoot();
  try {
    const file = path.join(root, "experiments.jsonl");
    assert.throws(() => validateExperiment({ ...BASE_EXP, metric: "bogus" }), /metric/);
    assert.throws(() => validateExperiment({ ...BASE_EXP, window_days: 0 }), /window_days/);
    assert.throws(() => validateExperiment({ ...BASE_EXP, date: "2026-13-40" }), /date/);
    assert.throws(() => validateExperiment({ ...BASE_EXP, hypothesis: "  " }), /hypothesis/);
    const rec = appendExperiment(file, { date: "2026-12-22", repo: "alpha", action: "README 首屏实验", hypothesis: "转化提升" });
    assert.match(rec.id, /^exp-20261222-[0-9a-f]{6}$/);
    assert.equal(rec.window_days, 7);
    assert.equal(rec.metric, "stars");
    fs.appendFileSync(file, "not json\n", "utf8");
    fs.appendFileSync(file, JSON.stringify({ ...BASE_EXP, id: "bad-metric", metric: "bogus" }) + "\n", "utf8");
    fs.appendFileSync(file, JSON.stringify({ ...BASE_EXP, id: "exp-2", created_at: "2026-12-23T01:00:00Z" }) + "\n", "utf8");
    const read = readExperiments(file);
    assert.equal(read.items.length, 2);
    assert.equal(read.invalid.length, 2);
    assert.equal(read.invalid[0].line, 2);
    assert.equal(read.items[1].id, "exp-2");
    assert.equal(readExperiments(path.join(root, "missing.jsonl")).items.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("observeExperiment attributes events by Asia/Shanghai day and traffic by UTC buckets within the 7-day window", () => {
  const snap = observationSnapshot();
  const mid = observeExperiment({ ...BASE_EXP, id: "mid" }, snap, "2026-12-26"); // day 5 of 7, observed through 12-27 exclusive
  assert.equal(mid.phase, "active");
  assert.equal(mid.elapsed_days, 5);
  assert.equal(mid.observation_end_exclusive, "2026-12-27");
  assert.equal(mid.metrics.stars.value, 3, "alice + bob (local 12-22) + carol; edge is local 12-29");
  assert.equal(mid.metrics.forks.value, 1);
  assert.equal(mid.metrics.views.value, 15, "buckets 12-22 + 12-24; 12-21 before window and 12-28 after observation end");
  assert.equal(mid.metrics.clones.value, 5, "buckets 12-22 + 12-25; 12-21 before window");
  assert.equal(mid.metrics.stars.status, "ok");
  assert.equal(mid.metrics.views.status, "ok");

  const done = observeExperiment({ ...BASE_EXP, id: "done" }, snap, "2026-12-29");
  assert.equal(done.phase, "completed");
  assert.equal(done.elapsed_days, 7);
  assert.equal(done.observation_end_exclusive, "2026-12-29");
  assert.equal(done.metrics.stars.value, 3, "edge at local 12-29 00:30 is outside the window");
  assert.equal(done.metrics.views.value, 22, "12-22 + 12-24 + 12-28");
  assert.equal(done.metrics.clones.value, 5);

  const upcoming = observeExperiment({ ...BASE_EXP, date: "2026-12-28", id: "future" }, snap, "2026-12-26");
  assert.equal(upcoming.phase, "upcoming");
  assert.equal(upcoming.metrics.stars, null);
});

test("observeExperiment returns null/unavailable instead of fake zeros and marks partial aggregates", () => {
  const snap = observationSnapshot({ starsStatus: "error", viewsStatus: "error" });
  const single = observeExperiment({ ...BASE_EXP, id: "unavailable" }, snap, "2026-12-26");
  assert.equal(single.metrics.stars.status, "unavailable");
  assert.equal(single.metrics.stars.value, null);
  assert.equal(single.metrics.views.status, "unavailable");
  assert.equal(single.metrics.views.value, null);
  assert.equal(single.metrics.forks.value, 1, "forks remain readable");
  assert.equal(single.metrics.clones.value, 5, "clones remain readable");

  const agg = observeExperiment({ ...BASE_EXP, id: "aggregate", repo: "all" }, snap, "2026-12-26");
  assert.equal(agg.metrics.stars.status, "partial");
  assert.equal(agg.metrics.stars.status, "partial");
  assert.equal(agg.metrics.stars.value, 1, "partial value from readable beta only; alpha stars are unavailable");
  assert.equal(agg.metrics.views.status, "partial");
  assert.equal(agg.metrics.views.value, 4, "partial value from readable beta only; alpha views are unavailable");
  assert.match(agg.metrics.views.note, /1 个仓库流量不可用/);

  const missing = observeExperiment({ ...BASE_EXP, id: "missing", repo: "no-such-repo" }, snap, "2026-12-26");
  assert.equal(missing.metrics.stars.value, null);
  assert.equal(missing.metrics.stars.status, "unavailable");
  assert.equal(missing.metrics.stars.note, "仓库不在快照中");
});

test("selectExperiments keeps active and recently ended/starting experiments within 7 days only", () => {
  const items = [
    { ...BASE_EXP, id: "active", date: "2026-12-22" },
    { ...BASE_EXP, id: "ended-close", date: "2026-12-15" }, // ended 12-21, 5 days ago on 12-26
    { ...BASE_EXP, id: "ended-long-ago", date: "2026-12-01" },
    { ...BASE_EXP, id: "starts-soon", date: "2027-01-01" },
    { ...BASE_EXP, id: "starts-later", date: "2027-01-20" },
  ];
  const ids = selectExperiments(items, "2026-12-26").map((x) => x.id);
  assert.deepEqual(ids.sort(), ["active", "ended-close", "starts-soon"].sort());
});
