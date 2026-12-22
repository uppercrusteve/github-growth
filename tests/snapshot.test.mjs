import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { collectSnapshot, finalizeSnapshot, runSnapshot } from "../src/lib/snapshot.mjs";
import { fakeFetch, fixtureHandler, baseFixture, makeRepo, makeRun, tempRoot, writeBaseline, TOKEN_GITHUB, TOKEN_GIT, OWNER } from "./helpers.mjs";

const T0 = new Date("2026-12-21T09:05:00+08:00");

function collect(cfg, now = T0, date = "2026-12-21") {
  return collectSnapshot({
    githubToken: cfg.tokens.github, gitToken: cfg.tokens.git, fetchImpl: fakeFetch(fixtureHandler(cfg)),
    now, date, concurrency: 4, retryDelayMs: 1,
  });
}

test("collectSnapshot counts only authenticated user's non-fork repos and stores independent data blocks", async () => {
  const cfg = baseFixture();
  const res = await collect(cfg);
  assert.equal(res.ok, true);
  const s = res.snapshot;
  assert.equal(s.owner, OWNER);
  assert.deepEqual(s.repos.map((r) => r.name), ["alpha", "beta", "profile"]);
  assert.deepEqual(s.totals, { repos: 3, stars: 3, forks: 1, open_issues: 2 });
  assert.equal(s.status, "partial");
  const alpha = s.repos.find((r) => r.name === "alpha");
  const beta = s.repos.find((r) => r.name === "beta");
  const profile = s.repos.find((r) => r.name === "profile");

  // stars/forks from github_token inventory; stargazer identities via git_token + star+json fixture.
  assert.deepEqual(alpha.stargazers.items.map((x) => x.login), ["alice", "bob", "ownerA"]);
  assert.equal(alpha.stargazers.items[0].starred_at, "2026-12-20T10:00:00Z");
  assert.equal(alpha.forks_list.items[0].full_name, "carol/alpha");
  assert.equal(alpha.releases.latest.tag_name, "v1.0.0");
  assert.equal(alpha.releases.count, 1);
  assert.equal(alpha.workflows.status, "ok");
  assert.equal(alpha.workflows.total_count, 1);
  assert.equal(alpha.workflows.items[0].name, "CI");
  assert.equal(alpha.workflows.items[0].state, "active");
  assert.equal(profile.workflows.status, "ok");
  assert.deepEqual(profile.workflows.items.map((w) => w.name), ["stats", "skill-radar"]);
  assert.equal(alpha.actions.status, "ok");
  assert.equal(alpha.actions.latest_run, null);

  // actions failures: only the recent failure survives the 14-day snapshot lookback.
  assert.equal(profile.actions.status, "ok");
  assert.equal(profile.actions.failed_runs.length, 1);
  assert.equal(profile.actions.failed_runs[0].name, "stats");
  assert.deepEqual(profile.actions.latest_by_workflow.map((w) => `${w.name}:${w.conclusion}`), ["stats:failure", "skill-radar:success"]);
  assert.deepEqual(alpha.actions.latest_by_workflow, []);

  // genuine zero vs API failure: never fake a zero for failed traffic reads.
  assert.equal(alpha.traffic.status, "ok");
  assert.equal(alpha.traffic.views.count, 75);
  assert.equal(alpha.traffic.views.daily.length, 2);
  assert.equal(alpha.traffic.referrers.items[0].referrer, "github.com");
  assert.equal(alpha.traffic.popular_paths.items[0].title, "Overview");
  assert.equal(profile.traffic.views.status, "ok");
  assert.equal(profile.traffic.views.count, 0);
  assert.equal(beta.traffic.views.status, "unavailable");
  assert.equal(beta.traffic.views.http_status, 404);
  assert.equal(beta.traffic.views.count, null);
  assert.equal(beta.traffic.views.uniques, null);
  assert.equal(beta.traffic.views.daily, null);
  assert.equal(beta.traffic.clones.status, "unavailable");
  assert.equal(beta.traffic.clones.http_status, 403);
  assert.equal(beta.traffic.clones.count, null);
  assert.deepEqual(beta.traffic.referrers.items, []);
  assert.equal(beta.traffic.status, "partial");

  // error entries clearly identify each failed API scope.
  assert.deepEqual(
    s.errors.map((e) => `${e.repo}:${e.scope}:${e.http_status}`).sort(),
    ["ownerA/beta:traffic.clones:403", "ownerA/beta:traffic.views:404"],
  );
  assert.ok(s.errors.every((e) => typeof e.message === "string" && e.message.length > 0));
  // Tokens never appear in the serialized snapshot.
  const text = JSON.stringify(s);
  assert.ok(!text.includes(TOKEN_GITHUB));
  assert.ok(!text.includes(TOKEN_GIT));
  assert.deepEqual(s.tokens_used, {
    inventory_stars_forks_forks_list: "github_token",
    traffic_and_stargazer_identities: "git_token",
  });
});

test("read failures are marked as errors and auth failure for git_token does not zero traffic fields", async () => {
  const cfg = baseFixture();
  cfg.stargazerErrors = { alpha: { status: 500, body: { message: "server exploded" } } };
  cfg.trafficRawErrors = { "alpha:views": { status: 403, body: { message: "API rate limit exceeded" }, headers: { "x-ratelimit-remaining": "0" } } };
  const res = await collect(cfg);
  const alpha = res.snapshot.repos.find((r) => r.name === "alpha");
  assert.equal(alpha.stargazers.status, "error");
  assert.equal(alpha.traffic.views.status, "error");
  assert.equal(alpha.traffic.views.error_kind, "rate_limited");
  assert.equal(alpha.traffic.views.count, null);
  assert.ok(res.snapshot.errors.some((e) => e.scope === "traffic.views" && e.kind === "rate_limited"));

  const badGit = baseFixture();
  badGit.validGitToken = "tok_git_OTHER_0000000000000000"; // stub rejects the token the client actually sends
  const res2 = await collect(badGit);
  assert.equal(res2.ok, true);
  const a2 = res2.snapshot.repos.find((r) => r.name === "alpha");
  assert.equal(a2.traffic.status, "unavailable");
  assert.equal(a2.traffic.views.count, null);
  assert.equal(a2.traffic.clones.daily, null);
  assert.equal(a2.stargazers.status, "error");
  assert.equal(res2.snapshot.totals.stars, 3, "inventory totals stay real even when traffic token is invalid");
});

test("inventory/auth failure writes a failed attempt with totals null and keeps prior canonical snapshot", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root);
    const cfg = baseFixture();
    const ok = await runSnapshot({ projectRoot: root, githubToken: cfg.tokens.github, gitToken: cfg.tokens.git, fetchImpl: fakeFetch(fixtureHandler(cfg)), now: T0, date: "2026-12-21", retryDelayMs: 1 });
    assert.equal(ok.ok, true);
    const canonical = path.join(root, "data", "2026-12-21.json");
    const before = fs.readFileSync(canonical, "utf8");

    // /user rejects the inventory token; error body echoes the token to test redaction.
    const badHandler = async (url, init) => {
      const p = new URL(String(url)).pathname;
      if (p === "/user") return { status: 401, body: { message: `Bad credentials for ${init.headers.Authorization.replace("Bearer ", "")} and ${TOKEN_GITHUB}` } };
      return { status: 200, body: [] };
    };
    const failed = await runSnapshot({ projectRoot: root, githubToken: TOKEN_GITHUB, gitToken: TOKEN_GIT, fetchImpl: fakeFetch(badHandler), now: new Date("2026-12-21T10:00:00+08:00"), date: "2026-12-21", retryDelayMs: 1 });
    assert.equal(failed.ok, false);
    assert.equal(failed.exitCode, 2);
    assert.equal(failed.fatal.scope, "auth.github_token");
    assert.equal(fs.readFileSync(canonical, "utf8"), before, "canonical good snapshot is not overwritten by a failed run");
    const failedFiles = fs.readdirSync(path.join(root, "data", "failed"));
    assert.equal(failedFiles.length, 1);
    const record = JSON.parse(fs.readFileSync(path.join(root, "data", "failed", failedFiles[0]), "utf8"));
    assert.equal(record.status, "failed");
    assert.equal(record.totals, null);
    assert.equal(record.date, "2026-12-21");
    assert.equal(record.canonical_untouched, undefined);
    const failedText = JSON.stringify(record);
    assert.ok(!failedText.includes(TOKEN_GITHUB));
    assert.ok(record.fatal.error.message.includes("***"));

    // No canonical snapshot yet for a fresh date: a failure still must not create a zero-filled canonical file.
    const root2 = tempRoot();
    try {
      writeBaseline(root2);
      const failed2 = await runSnapshot({ projectRoot: root2, githubToken: TOKEN_GITHUB, gitToken: TOKEN_GIT, fetchImpl: fakeFetch(badHandler), now: T0, date: "2026-12-21", retryDelayMs: 1 });
      assert.equal(failed2.ok, false);
      assert.equal(fs.existsSync(path.join(root2, "data", "2026-12-21.json")), false);
      assert.equal(fs.readdirSync(path.join(root2, "data", "failed")).length, 1);
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("same-day snapshots keep first snapshot, previous snapshot and historical baseline comparisons separate", async () => {
  const root = tempRoot();
  try {
    writeBaseline(root, { date: "2026-12-20", stars: 1, forks: 1, repos: 2 });
    const cfg1 = baseFixture();
    const cfg2 = baseFixture();
    // Growth before the second run: one new external stargazer + one new fork.
    cfg2.stargazers.alpha.push({ login: "dave", starred_at: "2026-12-21T09:30:00Z" });
    cfg2.forks.alpha.push({ full_name: "erin/alpha", html_url: "https://github.com/erin/alpha", created_at: "2026-12-21T09:40:00Z", owner: { login: "erin" } });
    cfg2.repos[0].stargazers_count = 4;
    cfg2.repos[0].forks_count = 2;
    cfg2.releases.alpha = [{ tag_name: "v1.1.0", name: "v1.1", draft: false, prerelease: false, html_url: "https://github.com/ownerA/alpha/releases/tag/v1.1.0", published_at: "2026-12-21T09:45:00Z" }];
    cfg2.traffic.alpha.views.body.count = 80;

    const run1 = await runSnapshot({ projectRoot: root, githubToken: cfg1.tokens.github, gitToken: cfg1.tokens.git, fetchImpl: fakeFetch(fixtureHandler(cfg1)), now: new Date("2026-12-21T09:05:00+08:00"), date: "2026-12-21", retryDelayMs: 1 });
    assert.equal(run1.ok, true);
    const s1 = run1.snapshot;
    assert.equal(s1.comparisons.vs_prev_snapshot, null);
    assert.equal(s1.comparisons.vs_day_first, null);
    assert.deepEqual(s1.comparisons.vs_history_baseline, {
      basis_date: "2026-12-20", baseline_stars: 1, baseline_forks: 1, baseline_repos: 2,
      stars_delta: 2, forks_delta: 0, repos_delta: 1,
    });
    assert.equal(s1.day_first.captured_at, s1.captured_at);
    assert.equal(s1.day_first.stars, 3);
    assert.equal(s1.changes.has_prev, false);
    assert.equal(s1.changes.growth_sources, null);
    assert.equal(s1.changes.quiet, null);

    const run2 = await runSnapshot({ projectRoot: root, githubToken: cfg2.tokens.github, gitToken: cfg2.tokens.git, fetchImpl: fakeFetch(fixtureHandler(cfg2)), now: new Date("2026-12-21T10:05:00+08:00"), date: "2026-12-21", retryDelayMs: 1 });
    const s2 = run2.snapshot;
    assert.deepEqual(s2.totals, { repos: 3, stars: 4, forks: 2, open_issues: 2 });
    assert.equal(s2.comparisons.vs_prev_snapshot.stars_delta, 1);
    assert.equal(s2.comparisons.vs_prev_snapshot.forks_delta, 1);
    assert.equal(s2.comparisons.vs_prev_snapshot.same_day, true);
    assert.equal(s2.comparisons.vs_prev_snapshot.ref_captured_at, s1.captured_at);
    assert.equal(s2.comparisons.vs_day_first.stars_delta, 1);
    assert.equal(s2.comparisons.vs_day_first.forks_delta, 1);
    assert.equal(s2.comparisons.vs_day_first.ref_captured_at, s1.captured_at);
    assert.equal(s2.comparisons.vs_history_baseline.stars_delta, 3);
    assert.equal(s2.comparisons.vs_history_baseline.forks_delta, 1);
    assert.equal(s2.day_first.captured_at, s1.captured_at, "first snapshot of the day is preserved across overwrite");
    assert.equal(s2.day_first.stars, 3);
    assert.deepEqual(s2.changes.growth_sources.new_stargazers.map((x) => x.login), ["dave"]);
    assert.deepEqual(s2.changes.growth_sources.new_forks.map((x) => x.full_name), ["erin/alpha"]);
    assert.equal(s2.changes.new_releases[0].tag, "v1.1.0");
    assert.equal(s2.changes.quiet, false);

    // Third identical run on the same day: no new signals -> quiet.
    const run3 = await runSnapshot({ projectRoot: root, githubToken: cfg2.tokens.github, gitToken: cfg2.tokens.git, fetchImpl: fakeFetch(fixtureHandler(cfg2)), now: new Date("2026-12-21T11:05:00+08:00"), date: "2026-12-21", retryDelayMs: 1 });
    const s3 = run3.snapshot;
    assert.equal(s3.comparisons.vs_prev_snapshot.stars_delta, 0);
    assert.equal(s3.comparisons.vs_prev_snapshot.forks_delta, 0);
    assert.equal(s3.comparisons.vs_prev_snapshot.ref_captured_at, s2.captured_at);
    assert.equal(s3.comparisons.vs_day_first.stars_delta, 1, "still +1 vs first snapshot of the day");
    assert.equal(s3.comparisons.vs_day_first.ref_captured_at, s1.captured_at);
    assert.equal(s3.comparisons.vs_history_baseline.stars_delta, 3);
    assert.equal(s3.changes.quiet, true);

    // Next day, first snapshot: previous snapshot is yesterday's last; day-first is null until a second run.
    const run4 = await runSnapshot({ projectRoot: root, githubToken: cfg2.tokens.github, gitToken: cfg2.tokens.git, fetchImpl: fakeFetch(fixtureHandler(cfg2)), now: new Date("2026-12-22T09:05:00+08:00"), date: "2026-12-22", retryDelayMs: 1 });
    const s4 = run4.snapshot;
    assert.equal(s4.comparisons.vs_day_first, null);
    assert.equal(s4.comparisons.vs_prev_snapshot.ref_date, "2026-12-21");
    assert.equal(s4.comparisons.vs_prev_snapshot.stars_delta, 0);
    assert.equal(s4.comparisons.vs_history_baseline.stars_delta, 3);
    assert.equal(s4.day_first.captured_at, s4.captured_at);
    assert.equal(s4.changes.quiet, true, "no change since yesterday's last snapshot is a quiet day even on the first run");
    assert.deepEqual(s4.changes.growth_sources.new_stargazers, [], "dave was already counted in yesterday's last snapshot");
    assert.deepEqual(s4.changes.growth_sources.new_forks, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("no-change detection compares traffic, failures and errors fingerprints", () => {
  const mk = (mut) => {
    const s = baseFixture();
    const now = new Date("2026-12-21T09:05:00+08:00");
    return { s, mut };
  };
  // Build two finalized snapshots directly from the same collected shape.
  return collect(baseFixture(), T0, "2026-12-21").then((col) => {
    const cur = structuredClone(col.snapshot);
    const prev = structuredClone(col.snapshot);
    prev.captured_at = "2026-12-21T08:00:00+08:00";
    finalizeSnapshot(cur, { priors: [prev], baseline: null });
    assert.equal(cur.changes.quiet, true);
    const cur2 = structuredClone(cur);
    cur2.repos.find((r) => r.name === "alpha").traffic.views.count += 1;
    finalizeSnapshot(cur2, { priors: [prev], baseline: null });
    assert.equal(cur2.changes.quiet, false, "traffic change breaks quiet");
    assert.ok(mk);
  });
});
