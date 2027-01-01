// Read-only unified auto-feedback triage tests (offline): injected fake fetch/token/now/readState,
// temp local state files, CLI exit codes, token scrub, read-only and docs assertions.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  GITHUB_REPO, GITHUB_API, AUTO_FEEDBACK_LABEL, LEGACY_STALE_VERSIONS, DEFAULT_SINCE_DAYS, MAX_PAGES,
  normalizeFingerprint, extractFingerprint, parseTitleTags, parseIssueBodyMetadata, parseGithubIssue,
  fetchGithubIssues, parseLocalStateText, readLocalState, buildUnified, buildReviewHints, buildRetryCandidates,
  buildTriageReport, renderTriageMarkdown, scrubTriageText, defaultLocalStateFile,
} from "../lib/prw-feedback-triage.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.join(HERE, "..");
const BIN = path.join(REPO_DIR, "bin", "prw-feedback-triage.mjs");
const NOW = "2027-01-01T09:00:00+08:00";       // = 2027-01-01T01:00:00Z
const NOW_MS = Date.parse(NOW);
const SINCE_ISO = "2026-12-25T01:00:00.000Z";  // NOW - 7 days
const DAY_MS = 86400000;

const FP_A = "aaaaaaaaaaaaaaaa";
const FP_B = "bbbbbbbbbbbbbbbb";
const FP_C = "cccccccccccccccc";
const FP_D = "dddddddddddddddd";
const FP_E = "eeeeeeeeeeeeeeee";
const FP_F = "ffffffffffffffff";
const FP_1 = "1111111111111111";
const FP_2 = "2222222222222222";
const FP_3 = "3333333333333333";
const FP_4 = "4444444444444444";
const FP_5 = "5555555555555555";
const FP_6 = "6666666666666666";
const fpOf = (n) => n.toString(16).padStart(16, "0");
const TOKEN = "ghp_FAKEtokenForTriageTests1234567890abcdef";
const RAW_TOKEN = "raw-secret-token-value-xyz9876543210";

function tmpDir(prefix = "prw-triage-test-") { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function sha256File(file) { return createHash("sha256").update(fs.readFileSync(file)).digest("hex"); }

function jsonResponse(status, body, headers = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return {
    status, ok: status >= 200 && status < 300,
    headers: { get: (k) => { const key = String(k).toLowerCase(); return key in lower ? lower[key] : null; } },
    json: async () => body,
  };
}

function fakeFetch(responses) {
  const calls = [];
  const queue = Array.isArray(responses) ? responses.slice() : [responses];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, hasBody: init.body !== undefined && init.body !== null });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (typeof next === "function") return next(String(url), init);
    if (next instanceof Error) throw next;
    if (!next) throw new Error("no fake response queued");
    return next;
  };
  fn.calls = calls;
  return fn;
}

function ghIssue(opts = {}) {
  const fp = opts.fp === undefined ? FP_A : opts.fp;
  const title = opts.title !== undefined ? opts.title : `[自动反馈][运行错误][异常错误] ${fp ?? ""}`.trim();
  let body = opts.body;
  if (body === undefined) {
    const envObj = {
      pluginVersion: opts.pluginVersion === undefined ? "0.3.0" : opts.pluginVersion,
      dshVersion: "unknown", node: "24.22", electron: "unknown", platform: "win32", arch: "x64", profileKind: "unknown",
      ...(opts.env || {}),
    };
    const metaObj = {
      errorClass: opts.errorClass === undefined ? "server" : opts.errorClass,
      httpStatus: opts.httpStatus === undefined ? 503 : opts.httpStatus,
      toolError: opts.toolError === undefined ? false : opts.toolError,
    };
    body = [
      "# 自动反馈", "", `- 类型：${opts.kind || "agent-error"} / 模块：${opts.module || "agent-error"}`,
      `- 指纹：\`${fp ?? ""}\``, "", "## 环境（白名单标量）", "", "````json", JSON.stringify(envObj), "````",
      "", "## 事件分类", "", "````json", JSON.stringify(metaObj), "````",
    ].join("\n");
  }
  const createdAt = opts.created_at === undefined ? "2026-12-28T06:31:49Z" : opts.created_at;
  return {
    number: opts.number === undefined ? 1 : opts.number,
    state: opts.state === undefined ? "open" : opts.state,
    title, body,
    labels: opts.labels === undefined ? [{ name: "auto-feedback" }] : opts.labels,
    comments: opts.comments === undefined ? 0 : opts.comments,
    created_at: createdAt,
    updated_at: opts.updated_at === undefined ? createdAt : opts.updated_at,
  };
}

function localRec(fp, over = {}) {
  return {
    fingerprint: fp, module: "agent-error", kind: "agent-error", status: "failed", attempts: 1,
    createdAt: Date.parse("2026-12-28T06:00:00Z"), updatedAt: Date.parse("2026-12-29T06:00:00Z"),
    draftFile: "C:/no/such/draft-DRAFT-SECRET.md",
    title: "TITLE-SECRET", submissionId: "SUB-SECRET",
    ...over,
  };
}
function stateWith(records, extra = {}) { return { schemaVersion: 1, enabled: true, records, attemptTimes: [], labelCache: null, updatedAt: 1, ...extra }; }
function writeStateFile(dir, state, name = "auto-feedback.json") { const file = path.join(dir, name); fs.writeFileSync(file, JSON.stringify(state), "utf8"); return file; }

function reportOpts(over = {}) {
  return {
    now: NOW, sinceDays: 7,
    tokenProvider: () => ({ token: TOKEN, source: "desktop-token" }),
    fetchImpl: fakeFetch([jsonResponse(200, [])]),
    ...over,
  };
}

function runCli(args, { dshHome, env = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "prw-triage-cli-home-"));
  const fullEnv = {
    ...process.env,
    DSH_HOME: dshHome || path.join(home, ".dsh"),
    USERPROFILE: home, HOME: home,
    PRW_FEEDBACK_TOKEN_FILE: path.join(home, "no-such-token.txt"),
    ...env,
  };
  return spawnSync(process.execPath, [BIN, ...args], { env: fullEnv, encoding: "utf8", timeout: 30000 });
}

// ---------------------------------------------------------------------------
// 1. Local state parsing / readState injection
// ---------------------------------------------------------------------------

test("local state: object map and array, bad entries/workflow statuses, ms->ISO, whitelist, missing/invalid, readState injection", () => {
  const dir = tmpDir();
  const draft = path.join(dir, "draft-DRAFT-SECRET.md");
  fs.writeFileSync(draft, "DRAFT SECRET SHOULD NEVER BE READ", "utf8");
  const mapState = stateWith({
    [FP_A]: localRec(FP_A, { attempts: 2, status: "failed", lastError: "http_429" }),
    [FP_B]: {
      // key-only fingerprint; record has no fingerprint field
      module: "watchdog", kind: "watchdog-anomaly", status: "uploaded", attempts: 0, issueNumber: 3,
      issueUrl: "https://github.com/c27g58byzd-dev/prw/issues/3", updatedAt: 1767000000000, draftFile: draft,
      title: "TITLE-SECRET", submissionId: "SUB-SECRET",
    },
    [FP_C]: "not-an-object",
    [FP_D]: localRec(FP_D, { status: "unknown_outcome", issueUrl: "https://evil.example/x", module: "bogus", kind: "bogus" }),
  });
  const file = writeStateFile(dir, mapState);
  const local = readLocalState(file, { repo: GITHUB_REPO });
  assert.equal(local.ok, true);
  assert.equal(local.exists, true);
  assert.equal(local.missing, false);
  assert.equal(local.enabled, true);
  assert.equal(local.file, file);
  assert.equal(local.records.length, 3);
  assert.deepEqual(local.diagnostics, { badRecords: 1, unkeyed: 0 });
  assert.deepEqual(local.counts, { failed: 1, uploaded: 1, unknown_outcome: 1 });
  const a = local.records.find((r) => r.fingerprint === FP_A);
  assert.equal(a.attempts, 2);
  assert.equal(a.lastError, "http_429");
  assert.equal(a.updatedAt, new Date(Date.parse("2026-12-29T06:00:00Z")).toISOString());
  const b = local.records.find((r) => r.fingerprint === FP_B);
  assert.equal(b.fingerprint, FP_B, "object map key used as fingerprint");
  assert.equal(b.module, "watchdog");
  assert.equal(b.issueNumber, 3);
  assert.equal(b.issueUrl, "https://github.com/c27g58byzd-dev/prw/issues/3");
  assert.equal(b.updatedAt, new Date(1767000000000).toISOString());
  assert.equal(b.issueUrl.includes("evil"), false);
  const d = local.records.find((r) => r.fingerprint === FP_D);
  assert.equal(d.module, "unknown");
  assert.equal(d.kind, "unknown");
  assert.equal(d.issueUrl, null, "non-canonical issueUrl dropped");
  const dumped = JSON.stringify(local);
  for (const secret of ["DRAFT SECRET", "TITLE-SECRET", "SUB-SECRET", "draftFile", "submissionId"]) assert.equal(dumped.includes(secret), false, "never leaks " + secret);

  // array form + bad entries + unkeyed + multiple records for the same fingerprint (not double counted later)
  const arrFile = writeStateFile(dir, stateWith([
    localRec(FP_A, { status: "failed", attempts: 1 }),
    null,
    { fingerprint: "not-a-hex", status: "pending", attempts: 0 },
    localRec(FP_A, { status: "failed", attempts: 4 }),
  ]), "array.json");
  const arr = readLocalState(arrFile, { repo: GITHUB_REPO });
  assert.equal(arr.ok, true);
  assert.equal(arr.records.length, 3);
  assert.deepEqual(arr.diagnostics, { badRecords: 1, unkeyed: 1 });
  assert.equal(arr.records.filter((r) => r.fingerprint === FP_A).length, 2);
  assert.equal(arr.records.find((r) => r.fingerprint === null).status, "pending");

  // missing file is not an error
  const missing = readLocalState(path.join(dir, "nope.json"), { repo: GITHUB_REPO });
  assert.equal(missing.ok, true);
  assert.equal(missing.exists, false);
  assert.equal(missing.missing, true);
  assert.equal(missing.error, null);
  assert.deepEqual(missing.records, []);

  // invalid JSON / state / records
  const badJson = path.join(dir, "bad.json"); fs.writeFileSync(badJson, "{not json", "utf8");
  assert.equal(readLocalState(badJson, { repo: GITHUB_REPO }).ok, false);
  assert.equal(readLocalState(badJson, { repo: GITHUB_REPO }).error, "invalid_json");
  const badState = path.join(dir, "badstate.json"); fs.writeFileSync(badState, "[]", "utf8");
  assert.equal(readLocalState(badState, { repo: GITHUB_REPO }).error, "invalid_state");
  const badRecords = path.join(dir, "badrecords.json"); fs.writeFileSync(badRecords, JSON.stringify({ records: 5 }), "utf8");
  assert.equal(readLocalState(badRecords, { repo: GITHUB_REPO }).error, "invalid_records");
  const missingRecords = path.join(dir, "norecords.json"); fs.writeFileSync(missingRecords, JSON.stringify({ enabled: false }), "utf8");
  const nr = readLocalState(missingRecords, { repo: GITHUB_REPO });
  assert.equal(nr.ok, true); assert.deepEqual(nr.records, []); assert.equal(nr.enabled, false);

  // injected readState: no real file is touched
  const calls = [];
  const virtual = "X:/virtual/prw/auto-feedback.json";
  const injected = readLocalState(virtual, { repo: GITHUB_REPO, readState: (f) => { calls.push(f); return JSON.stringify(stateWith([localRec(FP_A, { status: "failed", attempts: 3 })])); } });
  assert.deepEqual(calls, [virtual]);
  assert.equal(injected.ok, true);
  assert.equal(injected.records.length, 1);
  assert.equal(injected.records[0].attempts, 3);
  assert.equal(fs.existsSync(virtual), false);

  // injected reader ENOENT behaves like missing
  const enoent = readLocalState("X:/virtual/missing.json", { readState: () => { const e = new Error("nope"); e.code = "ENOENT"; throw e; } });
  assert.equal(enoent.ok, true); assert.equal(enoent.missing, true);
  // injected other error -> read_error
  const readErr = readLocalState("X:/virtual/err.json", { readState: () => { const e = new Error("boom"); e.code = "EACCES"; throw e; } });
  assert.equal(readErr.ok, false); assert.equal(readErr.error, "read_error");
});

// ---------------------------------------------------------------------------
// 2. GitHub fetch: GET only, pagination, metadata whitelist
// ---------------------------------------------------------------------------

test("GitHub fetch: canonical GET URL, GET-only auth header in memory, Link pagination, PR/label skip, optional body metadata", async () => {
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith({}));
  const page1 = jsonResponse(200, [
    ghIssue({ number: 1, fp: FP_A, pluginVersion: "0.3.0", errorClass: "server", httpStatus: 503, comments: 2 }),
    { number: 2, pull_request: { url: "x" }, title: "a PR", labels: [{ name: "auto-feedback" }] },
    ghIssue({ number: 3, fp: FP_B, labels: [{ name: "other" }] }),
  ], { Link: `<${GITHUB_API}/repos/${GITHUB_REPO}/issues?page=2>; rel="next"` });
  const page2 = jsonResponse(200, [ghIssue({ number: 4, fp: FP_C, body: "````json\n{not valid json\n````" })]);
  const ff = fakeFetch([page1, page2]);
  const report = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: ff }));
  assert.equal(report.github.ok, true);
  assert.equal(report.github.pages, 2);
  assert.equal(report.github.fetched, 4);
  assert.equal(report.github.issues.length, 2);
  assert.deepEqual(report.github.diagnostics, { pullRequest: 1, missingLabel: 1, badIssue: 0, pagesTruncated: false });
  assert.equal(report.github.tokenSource, "desktop-token");
  assert.equal(ff.calls.length, 2);
  for (const c of ff.calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.hasBody, false);
    assert.equal(c.headers.accept, "application/vnd.github+json");
    assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(c.headers["user-agent"], "dsh-prw-feedback-triage");
    assert.equal(c.url.includes("api.github.com/repos/" + GITHUB_REPO + "/issues?"), true);
    assert.equal(c.url.includes("since="), false, "window is computed locally to keep open stock");
    assert.equal(c.url.includes("scrwzk2bzc"), false, "old repo never queried");
  }
  const firstUrl = ff.calls[0].url;
  assert.equal(firstUrl.includes("state=all"), true);
  assert.equal(firstUrl.includes("labels=" + AUTO_FEEDBACK_LABEL), true);
  assert.equal(firstUrl.includes("per_page=100"), true);
  assert.equal(firstUrl.includes("sort=updated"), true);
  assert.equal(firstUrl.includes("direction=desc"), true);
  assert.equal(ff.calls[0].url, `${GITHUB_API}/repos/${GITHUB_REPO}/issues?state=all&labels=auto-feedback&per_page=100&sort=updated&direction=desc`);
  assert.equal(ff.calls[1].url, `${GITHUB_API}/repos/${GITHUB_REPO}/issues?page=2`);
  const i1 = report.github.issues.find((i) => i.number === 1);
  assert.equal(i1.fingerprint, FP_A);
  assert.equal(i1.module, "agent-error");
  assert.equal(i1.kind, "agent-error");
  assert.equal(i1.pluginVersion, "0.3.0");
  assert.equal(i1.errorClass, "server");
  assert.equal(i1.httpStatus, 503);
  assert.equal(i1.toolError, false);
  assert.deepEqual(i1.environment, { node: "24.22", electron: "unknown", platform: "win32", arch: "x64", dshVersion: "unknown", profileKind: "unknown" });
  assert.equal(i1.comments, 2);
  assert.equal(i1.oldVersion, true);
  const i4 = report.github.issues.find((i) => i.number === 4);
  assert.equal(i4.pluginVersion, null, "bad JSON body block ignored, issue still parsed");
  assert.equal(i4.environment, null);
  assert.equal(i4.oldVersion, false);
  const dumped = JSON.stringify(report);
  assert.equal(dumped.includes(TOKEN), false, "token never appears in JSON");
  assert.equal(dumped.includes("# 自动反馈"), false, "issue body never copied");
  assert.equal(report.summary.unifiedFingerprints, 2);
});

test("GitHub fetch: bounded to max 5 pages, full pages advance via page=N, truncated flag", async () => {
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith({}));
  const pages = Array.from({ length: 7 }, (_, i) => jsonResponse(200, [
    ghIssue({ number: i * 2 + 1, fp: fpOf(i * 2 + 1) }), ghIssue({ number: i * 2 + 2, fp: fpOf(i * 2 + 2) }),
  ]));
  const ff = fakeFetch(pages);
  const report = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: ff, perPage: 2 }));
  assert.equal(ff.calls.length, 5);
  assert.equal(report.github.pages, 5);
  assert.equal(report.github.issues.length, 10);
  assert.equal(report.github.diagnostics.pagesTruncated, true);
  assert.equal(report.github.ok, true);
  assert.equal(ff.calls[1].url.includes("page=2"), true);
  assert.equal(ff.calls[4].url.includes("page=5"), true);
});

// ---------------------------------------------------------------------------
// 3. GitHub degradation
// ---------------------------------------------------------------------------

test("GitHub degradation: missing token, 401, 403, 429, network, timeout, bad response, partial pagination all still produce local section", async () => {
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith({ [FP_D]: localRec(FP_D, { attempts: 2 }) }));
  const mk = (tokenProvider, fetchImpl) => buildTriageReport(reportOpts({ localStateFile: file, tokenProvider, fetchImpl }));
  const tok = () => ({ token: TOKEN, source: "desktop-token" });

  const noTokenFetch = fakeFetch([jsonResponse(200, [])]);
  const noToken = await mk(() => null, noTokenFetch);
  assert.equal(noToken.github.ok, false);
  assert.equal(noToken.github.errorCode, "missing_token");
  assert.equal(noTokenFetch.calls.length, 0, "no token -> no fetch");
  assert.equal(noToken.local.ok, true);
  assert.equal(noToken.local.records.length, 1);
  assert.equal(noToken.summary.localOnlyFailed, 1);
  assert.equal(noToken.decisions.some((d) => d.type === "github_unavailable"), true);
  assert.equal(renderTriageMarkdown(noToken).includes("GitHub 段不可用"), true);
  assert.equal(renderTriageMarkdown(noToken).includes(FP_D), true);
  assert.equal(renderTriageMarkdown(noToken).includes("local_only_failed"), true);

  for (const [name, status, code] of [["401", 401, "http_401"], ["403", 403, "http_403"], ["429", 429, "http_429"], ["500", 500, "http_500"]]) {
    const ff = fakeFetch([jsonResponse(status, { message: `sensitive body ${TOKEN}` })]);
    const r = await mk(tok, ff);
    assert.equal(ff.calls.length, 1, name + " must not retry");
    assert.equal(r.github.ok, false, name);
    assert.equal(r.github.errorCode, code, name);
    assert.equal(r.github.issues.length, 0, name);
    assert.equal(r.local.ok, true, name);
    assert.equal(r.local.records.length, 1, name);
    assert.equal(JSON.stringify(r).includes(TOKEN), false, name + " token scrub");
    assert.equal(JSON.stringify(r).includes("sensitive body"), false, name + " response body not copied");
    assert.equal(r.decisions.some((d) => d.type === "github_unavailable"), true, name);
  }

  const net = await mk(tok, fakeFetch([new Error(`connect ECONNREFUSED with ${TOKEN}`)]));
  assert.equal(net.github.ok, false); assert.equal(net.github.errorCode, "network_error");
  assert.equal(JSON.stringify(net).includes(TOKEN), false);
  assert.equal(net.local.records.length, 1);

  const abortErr = new Error("aborted"); abortErr.name = "AbortError";
  const timeout = await mk(tok, fakeFetch([abortErr]));
  assert.equal(timeout.github.errorCode, "timeout");
  assert.equal(timeout.local.records.length, 1);

  const bad = await mk(tok, fakeFetch([jsonResponse(200, { message: "not an array" })]));
  assert.equal(bad.github.ok, false); assert.equal(bad.github.errorCode, "bad_response");
  const badJson = await mk(tok, fakeFetch([{ status: 200, headers: { get: () => null }, json: async () => { throw new Error("bad json"); } }]));
  assert.equal(badJson.github.errorCode, "bad_response");

  // partial pagination: page1 ok + next link, page2 429 -> keep collected issues, mark partial, no retry
  const partialFetch = fakeFetch([
    jsonResponse(200, [ghIssue({ number: 1, fp: FP_A })], { link: `<${GITHUB_API}/repos/${GITHUB_REPO}/issues?page=2>; rel="next"` }),
    jsonResponse(429, { message: "rate limited" }),
  ]);
  const partial = await mk(tok, partialFetch);
  assert.equal(partialFetch.calls.length, 2);
  assert.equal(partial.github.ok, false);
  assert.equal(partial.github.errorCode, "http_429");
  assert.equal(partial.github.partial, true);
  assert.equal(partial.github.issues.length, 1);
  assert.equal(partial.local.records.length, 1);
  assert.equal(partial.summary.githubOpen, 1);
});

// ---------------------------------------------------------------------------
// 4. Window filtering boundaries
// ---------------------------------------------------------------------------

test("window: --now injection; created>=since is new; updated>=since (not new) is updated; new issues do not double count updated", async () => {
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith({}));
  const issues = [
    ghIssue({ number: 1, fp: FP_1, created_at: "2026-12-25T01:00:00Z", updated_at: "2026-12-25T01:00:00Z" }),
    ghIssue({ number: 2, fp: FP_2, created_at: "2026-12-25T00:59:59Z", updated_at: "2026-12-31T00:00:00Z" }),
    ghIssue({ number: 3, fp: FP_3, created_at: "2026-12-30T00:00:00Z", updated_at: "2026-12-31T00:00:00Z" }),
    ghIssue({ number: 4, fp: FP_4, created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-21T00:00:00Z" }),
  ];
  const r = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: fakeFetch([jsonResponse(200, issues)]) }));
  const by = (n) => r.github.issues.find((i) => i.number === n);
  assert.equal(r.window.now, "2027-01-01T09:00:00.000+08:00");
  assert.equal(r.window.since, "2026-12-25T09:00:00.000+08:00");
  assert.equal(r.window.sinceDays, 7);
  assert.equal(r.generatedAt, "2027-01-01T09:00:00.000+08:00");
  assert.deepEqual([by(1).isNew, by(1).isUpdated], [true, false], "created exactly at since is new");
  assert.deepEqual([by(2).isNew, by(2).isUpdated], [false, true], "old issue updated in window");
  assert.deepEqual([by(3).isNew, by(3).isUpdated], [true, false], "new issue updated in window counts only as new");
  assert.deepEqual([by(4).isNew, by(4).isUpdated], [false, false]);
  assert.equal(r.summary.windowNew, 2);
  assert.equal(r.summary.windowUpdated, 1);
  const md = renderTriageMarkdown(r);
  assert.ok(md.includes("窗口新增 2 / 更新 1"));
  assert.ok(md.includes("new") && md.includes("updated"));
  // sinceDays injection
  const r1 = await buildTriageReport(reportOpts({ localStateFile: file, sinceDays: 1, fetchImpl: fakeFetch([jsonResponse(200, issues)]) }));
  assert.equal(r1.window.since, "2026-12-31T09:00:00.000+08:00");
});

// ---------------------------------------------------------------------------
// 5. Fingerprint extraction + merge/categories
// ---------------------------------------------------------------------------

test("fingerprint extraction and unified merge/categories: open+local failed, closed, local_only_*, duplicates, unkeyed", async () => {
  assert.equal(normalizeFingerprint("AAAAAAAAAAAAAAAA"), FP_A);
  assert.equal(normalizeFingerprint("zzz"), null);
  assert.equal(extractFingerprint("[自动反馈][运行错误][异常错误] " + FP_A, ""), FP_A);
  assert.equal(extractFingerprint("no fingerprint here", "正文\n- 指纹：`" + FP_B + "`\n"), FP_B);
  assert.equal(extractFingerprint("no fingerprint", "nothing"), null);
  assert.deepEqual(parseTitleTags("[自动反馈][自动巡检][进度停滞] " + FP_C, ""), { module: "watchdog", kind: "watchdog-anomaly" });
  assert.deepEqual(parseTitleTags("plain", "- 类型：timeout / 模块：auto-resume"), { module: "auto-resume", kind: "timeout" });
  const meta = parseIssueBodyMetadata("````json\n" + JSON.stringify({ pluginVersion: "0.4.0-preview.1", node: "24.22", platform: "win32", arch: "x64", errorClass: "timeout", httpStatus: null, toolError: true }) + "\n````", {});
  assert.equal(meta.pluginVersion, "0.4.0-preview.1");
  assert.equal(meta.errorClass, "timeout");
  assert.equal(meta.httpStatus, null);
  assert.equal(meta.toolError, true);
  assert.equal(meta.environment.node, "24.22");
  // unsafe values are refused
  const badMeta = parseIssueBodyMetadata("````json\n" + JSON.stringify({ pluginVersion: "bad version!", platform: "mars", arch: "mips", errorClass: "nope", httpStatus: 999 }) + "\n````", {});
  assert.equal(badMeta.pluginVersion, null); assert.equal(badMeta.environment, null);
  assert.equal(badMeta.errorClass, null); assert.equal(badMeta.httpStatus, null);

  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith([
    localRec(FP_A, { status: "failed", attempts: 2 }),
    localRec(FP_D, { status: "failed", attempts: 1 }),
    localRec(FP_D, { status: "failed", attempts: 3 }),
    localRec(FP_E, { status: "pending", attempts: 0 }),
    localRec(FP_F, { status: "unknown_outcome", attempts: 1 }),
    localRec(FP_1, { status: "uploaded", attempts: 1, issueNumber: 9, issueUrl: "https://github.com/c27g58byzd-dev/prw/issues/9" }),
    { fingerprint: "zzz-not-hex", module: "agent-error", kind: "agent-error", status: "pending", attempts: 0 },
  ]));
  const issues = [
    ghIssue({ number: 1, fp: FP_A, state: "open" }),
    ghIssue({ number: 2, fp: FP_A, state: "open" }),
    ghIssue({ number: 3, fp: FP_B, state: "closed" }),
    ghIssue({ number: 4, fp: null, title: "[自动反馈][运行错误][异常错误] 无指纹", body: "RAW-BODY-SECRET" }),
    ghIssue({ number: 5, fp: null, title: "[自动反馈][用户反馈][手动反馈]", body: "用户写的 SECRET-TITLE-TEXT 和描述" }),
    ghIssue({ number: 6, fp: FP_C, title: "[自动反馈][运行错误][异常错误] 无标题指纹", body: "- 类型：agent-error / 模块：agent-error\n- 指纹：`" + FP_C + "`" }),
  ];
  const r = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: fakeFetch([jsonResponse(200, issues)]) }));
  const row = (fp) => r.unified.find((u) => u.fingerprint === fp);
  assert.equal(row(FP_A).category, "github_open");
  assert.equal(row(FP_A).duplicate, true);
  assert.equal(row(FP_A).duplicate && row(FP_A).githubNumbers.join(","), "1,2");
  assert.equal(row(FP_A).local.length, 1);
  assert.equal(row(FP_B).category, "github_closed");
  assert.equal(row(FP_D).category, "local_only_failed");
  assert.equal(row(FP_D).attempts, 3, "max attempts across same-fingerprint local records");
  assert.equal(row(FP_D).local.length, 2);
  assert.equal(row(FP_E).category, "local_only_pending");
  assert.equal(row(FP_F).category, "local_only_unknown");
  assert.equal(row(FP_1).category, "local_only_uploaded");
  assert.equal(row(FP_1).issueNumber, 9);
  assert.equal(row(FP_C).category, "github_open");
  assert.equal(r.unified.filter((u) => u.unkeyed && u.github.length > 0).length, 2);
  assert.equal(r.unified.filter((u) => u.unkeyed && u.local.length > 0).length, 1);
  assert.equal(r.summary.unifiedFingerprints, 7, "unique 16hex fingerprints: A,B,C,D,E,F,1");
  assert.equal(r.summary.totalRows, 10);
  assert.equal(r.summary.unkeyedGithub, 2);
  assert.equal(r.summary.unkeyedLocal, 1);
  assert.equal(r.summary.duplicateFingerprints, 1);
  assert.equal(r.summary.localOnlyFailed, 1);
  assert.equal(r.summary.localOnlyPending, 2);
  assert.equal(r.summary.localOnlyUnknown, 1);
  assert.equal(r.summary.localOnlyUploaded, 1);
  assert.equal(r.summary.localRecords, 7);
  assert.equal(r.summary.localFailed, r.retryCandidates.length);
  assert.equal(r.retryCandidates.length, 3, "FP_A failed + 2x FP_D failed; pending/uploaded/unkeyed-pending are not retry candidates");
  assert.equal(r.summary.byKind["agent-error"] !== undefined, true);
  assert.equal(r.summary.localStatus.failed, 3);
  const dumped = JSON.stringify(r) + renderTriageMarkdown(r);
  for (const secret of ["RAW-BODY-SECRET", "SECRET-TITLE-TEXT", "DRAFT-SECRET", "TITLE-SECRET", "SUB-SECRET", TOKEN]) assert.equal(dumped.includes(secret), false, "leak check: " + secret);

  // github unavailable: local uploaded with issue number -> local_uploaded_unverified; local failed stays local_only_failed
  const unverified = await buildTriageReport(reportOpts({ localStateFile: file, tokenProvider: () => null, fetchImpl: fakeFetch([]) }));
  assert.equal(unverified.unified.find((u) => u.fingerprint === FP_1).category, "local_uploaded_unverified");
  assert.equal(unverified.summary.localUploadedUnverified, 1);
  assert.equal(unverified.unified.find((u) => u.fingerprint === FP_D).category, "local_only_failed");
  assert.equal(unverified.decisions.some((d) => d.type === "local_uploaded_unverified"), true);
  assert.ok(renderTriageMarkdown(unverified).includes("local_uploaded_unverified"));
});

test("buildUnified/buildRetryCandidates direct: keyed rows sorted, retry candidates split hasIssue, otherLocalPending separate", () => {
  const local = [
    localRec(FP_1, { status: "failed", attempts: 1, issueNumber: 4, issueUrl: "https://github.com/c27g58byzd-dev/prw/issues/4" }),
    localRec(FP_2, { status: "failed", attempts: 2 }),
    localRec(FP_3, { status: "rate_limited", attempts: 1, lastError: "http_429" }),
    localRec(FP_4, { status: "label_unverified", attempts: 1, issueNumber: 7 }),
    localRec(FP_5, { status: "pending", attempts: 0 }),
    localRec(FP_6, { status: "unknown_outcome", attempts: 1 }),
    localRec(FP_A, { status: "uploaded", attempts: 1, issueNumber: 1 }),
  ];
  const retry = buildRetryCandidates(local);
  assert.equal(retry.length, 4);
  assert.equal(retry.filter((c) => c.hasIssue).length, 2);
  assert.equal(retry.filter((c) => !c.hasIssue).length, 2);
  assert.ok(retry.find((c) => c.fingerprint === FP_1).suggestedAction.includes("标签核对/修复候选"));
  assert.ok(retry.find((c) => c.fingerprint === FP_2).suggestedAction.includes("补传候选"));
  assert.equal(retry.some((c) => [FP_5, FP_6, FP_A].includes(c.fingerprint)), false);
  const { rows } = buildUnified([], local, { githubOk: true });
  assert.equal(rows.find((r) => r.fingerprint === FP_5).category, "local_only_pending");
  assert.equal(rows.find((r) => r.fingerprint === FP_6).category, "local_only_unknown");
  assert.equal(rows.find((r) => r.fingerprint === FP_4).category, "local_only_uploaded");
  assert.equal(rows.find((r) => r.fingerprint === FP_1).category, "local_only_uploaded");
});

// ---------------------------------------------------------------------------
// 6. oldVersion + review hints
// ---------------------------------------------------------------------------

test("oldVersion + review hints: stale_old_version only for 0.3.0/0.4.0-preview.1 with no new report in window; other old versions get neutral hint", async () => {
  assert.deepEqual([...LEGACY_STALE_VERSIONS], ["0.3.0", "0.4.0-preview.1"]);
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith({}));
  const oldDate = "2026-12-20T00:00:00Z";
  const issues = [
    ghIssue({ number: 1, fp: FP_1, pluginVersion: "0.3.0", errorClass: "unknown", created_at: oldDate }),
    ghIssue({ number: 2, fp: FP_2, pluginVersion: "0.4.0-preview.1", errorClass: "unknown", created_at: "2026-12-30T00:00:00Z" }),
    ghIssue({ number: 3, fp: FP_3, pluginVersion: "0.5.1", errorClass: "unknown", created_at: oldDate }),
    ghIssue({ number: 4, fp: FP_4, pluginVersion: "0.6.0", errorClass: "unknown", created_at: oldDate }),
    ghIssue({ number: 5, fp: FP_5, pluginVersion: null, errorClass: "unknown", created_at: oldDate }),
    ghIssue({ number: 6, fp: FP_6, pluginVersion: "0.3.0", errorClass: "timeout", kind: "timeout", module: "auto-resume", created_at: oldDate }),
    ghIssue({ number: 7, fp: FP_A, pluginVersion: "0.3.0", state: "closed", created_at: oldDate }),
    ghIssue({ number: 8, fp: FP_B, pluginVersion: "0.3.0", errorClass: "unknown", created_at: oldDate }),
    ghIssue({ number: 9, fp: FP_B, pluginVersion: "0.3.0", errorClass: "unknown", created_at: oldDate }),
  ];
  const r = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: fakeFetch([jsonResponse(200, issues)]) }));
  const hint = (n) => r.reviewHints.find((h) => h.number === n);
  assert.equal(r.reviewHints.length, 8, "closed issue excluded from hints");
  assert.equal(r.github.issues.find((i) => i.number === 1).oldVersion, true);
  assert.ok(hint(1).hints.some((h) => h.startsWith("stale_old_version 候选")));
  assert.equal(r.github.issues.find((i) => i.number === 2).oldVersion, true, "0.4.0-preview.1 is still oldVersion");
  assert.equal(hint(2).hints.some((h) => h.startsWith("stale_old_version")), false, "new report in window -> no stale hint");
  assert.ok(hint(2).hints.some((h) => h.startsWith("old_version")));
  assert.equal(r.github.issues.find((i) => i.number === 3).oldVersion, true);
  assert.equal(hint(3).hints.some((h) => h.startsWith("stale_old_version")), false, "0.5.1 is not in the frozen stale list");
  assert.ok(hint(3).hints.some((h) => h.startsWith("old_version")));
  assert.equal(r.github.issues.find((i) => i.number === 4).oldVersion, false);
  assert.ok(hint(4).hints.some((h) => h.startsWith("fixed_candidate 候选")));
  assert.equal(r.github.issues.find((i) => i.number === 5).oldVersion, false);
  assert.ok(hint(5).hints.some((h) => h.startsWith("needs_repro 候选")));
  assert.ok(hint(6).hints.some((h) => h.startsWith("stale_old_version 候选")));
  assert.ok(hint(6).hints.some((h) => h.startsWith("transient_upstream 候选")));
  assert.ok(hint(8).hints.some((h) => h.startsWith("duplicate 候选")));
  assert.ok(hint(9).hints.some((h) => h.startsWith("duplicate 候选")));
  assert.equal(r.summary.duplicateFingerprints, 1);
  assert.equal(r.summary.oldVersionOpen, 6);
  for (const h of r.reviewHints) assert.ok(h.suggestedAction.includes("须用户明确批准"));
  const md = renderTriageMarkdown(r);
  assert.ok(md.includes("stale_old_version 候选"));
  assert.ok(md.includes("复核顺序（按影响）：运行中断 > 进度停滞 > 无上下文未知 > 未绑定超时"));
  assert.ok(md.includes("fixed_candidate"));
  assert.ok(md.includes("由人工/周报执行者"));
});

// ---------------------------------------------------------------------------
// 7. retryCandidates with issue numbers + decisions
// ---------------------------------------------------------------------------

test("local failed records with issue numbers are still retry/label candidates and trigger the pending decision; unknown_outcome/pending are separate", async () => {
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith([
    localRec(FP_1, { status: "failed", attempts: 2, issueNumber: 4, issueUrl: "https://github.com/c27g58byzd-dev/prw/issues/4", lastError: "label_unavailable", updatedAt: Date.parse("2026-12-29T10:00:00Z") }),
    localRec(FP_2, { status: "failed", attempts: 1, lastError: "http_429", updatedAt: Date.parse("2026-12-29T11:00:00Z") }),
    localRec(FP_3, { status: "label_unverified", attempts: 1, issueNumber: 7, updatedAt: Date.parse("2026-12-29T09:00:00Z") }),
    localRec(FP_5, { status: "pending", attempts: 0 }),
    localRec(FP_6, { status: "unknown_outcome", attempts: 1 }),
  ]));
  const issues = [ghIssue({ number: 4, fp: FP_1, state: "open", pluginVersion: "0.3.0" })];
  const r = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: fakeFetch([jsonResponse(200, issues)]) }));
  assert.equal(r.unified.find((u) => u.fingerprint === FP_1).category, "github_open");
  assert.equal(r.retryCandidates.length, 3, "all failed/rate_limited/label_unverified records, with or without issue number");
  const c1 = r.retryCandidates.find((c) => c.fingerprint === FP_1);
  assert.equal(c1.hasIssue, true);
  assert.equal(c1.issueNumber, 4);
  assert.ok(c1.suggestedAction.includes("标签核对/修复候选"));
  const c2 = r.retryCandidates.find((c) => c.fingerprint === FP_2);
  assert.equal(c2.hasIssue, false);
  assert.ok(c2.suggestedAction.includes("补传候选"));
  assert.equal(r.retryCandidates.some((c) => [FP_5, FP_6].includes(c.fingerprint)), false);
  assert.equal(r.otherLocalPending.length, 2);
  assert.equal(r.summary.localFailed, 3);
  assert.equal(r.summary.retryCandidateCount, 3);
  assert.equal(r.summary.otherLocalPendingCount, 2);
  assert.equal(r.summary.localOnlyFailed, 1, "only FP_2 has no issue and no GitHub match");
  const decision = r.decisions.find((d) => d.type === "local_failed_retry");
  assert.ok(decision, "decision triggered even though some failed records carry issue numbers");
  assert.ok(decision.text.includes("带 Issue 号的标签核对/修复候选 2 条"));
  assert.ok(decision.text.includes("无 Issue 号的补传候选 1 条"));
  assert.ok(decision.text.includes("不自动重试"));
  const md = renderTriageMarkdown(r);
  assert.ok(md.includes("## 八、本地失败与重试候选（仅列出，不自动重试）"));
  assert.ok(md.includes(FP_1) && md.includes(FP_3) && md.includes(FP_2));
  assert.ok(md.includes("标签核对/修复候选（带 Issue 号）"));
  assert.ok(md.includes("补传候选（无 Issue 号）"));
  assert.ok(md.includes("其他非失败类本地记录（不在重试候选内）：2 条"));
  assert.ok(md.includes("需用户明确批准后另行处理"));

  // even when ONLY a failed record WITH an issue number exists, the decision still appears
  const dir2 = tmpDir();
  const file2 = writeStateFile(dir2, stateWith([
    localRec(FP_1, { status: "failed", attempts: 1, issueNumber: 4, issueUrl: "https://github.com/c27g58byzd-dev/prw/issues/4" }),
  ]));
  const r2 = await buildTriageReport(reportOpts({ localStateFile: file2, fetchImpl: fakeFetch([jsonResponse(200, [])]) }));
  assert.equal(r2.summary.localOnlyFailed, 0);
  assert.equal(r2.summary.localFailed, 1);
  assert.equal(r2.decisions.some((d) => d.type === "local_failed_retry"), true);
  assert.ok(r2.summary.pendingDecisions >= 1);
});

// ---------------------------------------------------------------------------
// 8. Token scrub
// ---------------------------------------------------------------------------

test("token scrub: fake tokens never appear in markdown/json/errors/diagnostics; credential shapes and URL userinfo redacted", async () => {
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith([
    localRec(FP_D, { status: "failed", lastError: "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789" }),
  ]));
  const patternToken = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const ff = fakeFetch([new Error(`boom token=${RAW_TOKEN} Bearer ${patternToken} password=hunter2 https://user:pass@example.com/x`)]);
  const r = await buildTriageReport(reportOpts({
    localStateFile: file, fetchImpl: ff,
    tokenProvider: () => ({ token: RAW_TOKEN, source: RAW_TOKEN }),
  }));
  assert.equal(r.github.ok, false);
  assert.equal(r.github.tokenSource, "unknown", "malicious token source is not echoed");
  assert.ok(r.github.error.includes("[REDACTED]"));
  const all = JSON.stringify(r) + "\n" + renderTriageMarkdown(r);
  for (const secret of [RAW_TOKEN, patternToken, "hunter2", "user:pass@example.com"]) assert.equal(all.includes(secret), false, "secret leaked: " + secret);
  assert.equal(scrubTriageText(`x ${RAW_TOKEN} y`, RAW_TOKEN), "x [REDACTED] y");
  assert.equal(scrubTriageText(`Authorization: Bearer ${patternToken}`, null).includes(patternToken), false);
  assert.equal(scrubTriageText("https://bob:pw@example.com/a", null), "https://[REDACTED]@example.com/a");
});

// ---------------------------------------------------------------------------
// 9. Read-only assertions
// ---------------------------------------------------------------------------

test("read-only: local state bytes unchanged, fake fetch only GET with no body, draft never read, reports contain metadata only", async () => {
  const dir = tmpDir();
  const draft = path.join(dir, "draft.md");
  fs.writeFileSync(draft, "DRAFT SECRET CONTENT", "utf8");
  const file = writeStateFile(dir, stateWith({ [FP_A]: localRec(FP_A, { draftFile: draft, status: "failed", attempts: 2 }) }));
  const before = sha256File(file);
  const beforeDraft = sha256File(draft);
  const ff = fakeFetch([jsonResponse(200, [ghIssue({ number: 1, fp: FP_A }), ghIssue({ number: 2, fp: FP_B, state: "closed" })])]);
  const r = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: ff }));
  assert.equal(sha256File(file), before, "state file bytes unchanged");
  assert.equal(sha256File(draft), beforeDraft, "draft file untouched");
  assert.equal(ff.calls.length, 1);
  assert.deepEqual(ff.calls.map((c) => c.method), ["GET"]);
  assert.equal(ff.calls.some((c) => ["POST", "PATCH", "PUT", "DELETE"].includes(c.method)), false);
  assert.equal(ff.calls.some((c) => c.hasBody), false);
  const dumped = JSON.stringify(r) + renderTriageMarkdown(r);
  assert.equal(dumped.includes("DRAFT SECRET CONTENT"), false);
  assert.equal(r.local.records.some((rec) => "draftFile" in rec), false);
  assert.equal(fs.readdirSync(dir).sort().join(","), "auto-feedback.json,draft.md", "no extra files created by the library");
});

// ---------------------------------------------------------------------------
// 10. Report shape + markdown ten sections
// ---------------------------------------------------------------------------

test("report shape and markdown: ten sections, unified fingerprint table, local_only_failed, pending decisions, read-only boundary; short report when quiet", async () => {
  const dir = tmpDir();
  const file = writeStateFile(dir, stateWith([
    localRec(FP_D, { status: "failed", attempts: 2, lastError: "http_429" }),
    localRec(FP_E, { status: "pending", attempts: 0 }),
  ]));
  const issues = [ghIssue({ number: 1, fp: FP_A, pluginVersion: "0.3.0", module: "watchdog", kind: "watchdog-anomaly" })];
  const r = await buildTriageReport(reportOpts({ localStateFile: file, fetchImpl: fakeFetch([jsonResponse(200, issues)]) }));
  for (const key of ["schemaVersion", "generatedAt", "window", "repo", "currentVersion", "github", "local", "unified", "summary", "decisions", "reviewHints", "retryCandidates", "otherLocalPending", "boundaries"]) assert.ok(key in r, "report key " + key);
  for (const key of ["ok", "error", "errorCode", "issues", "pages", "tokenSource", "diagnostics"]) assert.ok(key in r.github, "github key " + key);
  for (const key of ["ok", "file", "records", "diagnostics", "counts"]) assert.ok(key in r.local, "local key " + key);
  for (const key of ["unifiedFingerprints", "githubOpen", "githubClosed", "windowNew", "windowUpdated", "localFailed", "localOnlyFailed", "duplicateFingerprints", "byKind", "byModule", "byVersion", "byEnvironment", "localStatus", "pendingDecisions"]) assert.ok(key in r.summary, "summary key " + key);
  assert.equal(r.schemaVersion, 1);
  assert.equal(r.repo.canonical, GITHUB_REPO);
  assert.equal(r.repo.canonical, "c27g58byzd-dev/prw");
  assert.equal(r.repo.queried, "c27g58byzd-dev/prw");
  assert.deepEqual(r.repo.deprecated, ["scrwzk2bzc-a11y/prw"]);
  assert.equal(r.repo.isCanonical, true);
  assert.equal(r.currentVersion, "0.6.0");
  assert.equal(r.summary.localOnlyFailed, 1);
  assert.ok(r.summary.pendingDecisions >= 2, "local failure + open issue review");
  assert.ok(r.decisions.some((d) => d.type === "local_failed_retry"));
  assert.ok(r.decisions.some((d) => d.type === "old_issues_review"));

  const md = renderTriageMarkdown(r);
  for (const heading of ["## 一、结论摘要", "## 二、仓库口径", "## 三、GitHub 段", "## 四、本地段", "## 五、统一指纹表", "## 六、维度汇总", "## 七、旧 issue 复核与处置建议", "## 八、本地失败与重试候选", "## 九、待用户决定", "## 十、只读 / 鉴权 / 边界"]) assert.ok(md.includes(heading), "markdown heading " + heading);
  for (const needle of ["统一指纹表", "local_only_failed", "待用户决定", "只读", "不自动重试", "不打印 token", "c27g58byzd-dev/prw", "scrwzk2bzc-a11y/prw", "历史弃用", "仅列出", "需用户明确批准"]) assert.ok(md.includes(needle), "markdown contains " + needle);
  assert.ok(md.startsWith("# 自动反馈统一周报（GitHub + 本地）"));
  assert.ok(md.includes("本次查询：`c27g58byzd-dev/prw`"));

  // quiet report: GitHub ok, windowNew 0, localFailed 0 -> one short sentence
  const dir2 = tmpDir();
  const file2 = writeStateFile(dir2, stateWith({}));
  const quiet = await buildTriageReport(reportOpts({ localStateFile: file2, fetchImpl: fakeFetch([jsonResponse(200, [ghIssue({ number: 1, fp: FP_A, created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-20T00:00:00Z", state: "closed" })])]) }));
  const qmd = renderTriageMarkdown(quiet);
  assert.ok(qmd.includes("本周无新增反馈、无本地失败记录。"));
  // GitHub unavailable must not claim "no new feedback" as fact
  const dir3 = tmpDir();
  const file3 = writeStateFile(dir3, stateWith({}));
  const noGh = await buildTriageReport(reportOpts({ localStateFile: file3, tokenProvider: () => null, fetchImpl: fakeFetch([]) }));
  const ngmd = renderTriageMarkdown(noGh);
  assert.equal(ngmd.includes("本周无新增反馈、无本地失败记录。"), false);
  assert.ok(ngmd.includes("本周新增无法确认"));

  // --no-github: tokenProvider/fetch must not be touched
  let tokenCalls = 0, fetchCalls = 0;
  const skipped = await buildTriageReport(reportOpts({ localStateFile: file2, noGithub: true, tokenProvider: () => { tokenCalls++; return { token: TOKEN, source: "desktop-token" }; }, fetchImpl: () => { fetchCalls++; throw new Error("must not fetch"); } }));
  assert.equal(tokenCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(skipped.github.ok, false);
  assert.equal(skipped.github.skipped, true);
  assert.equal(skipped.github.errorCode, "skipped_by_flag");
  assert.equal(skipped.github.tokenSource, null);
  assert.equal(renderTriageMarkdown(skipped).includes("已跳过（--no-github）"), true);
  assert.equal(skipped.decisions.some((d) => d.type === "github_unavailable"), false, "explicit skip is not a failure decision");
});

// ---------------------------------------------------------------------------
// 11. CLI
// ---------------------------------------------------------------------------

test("CLI: --help exit 0; invalid args exit 2 (json error shape); --no-github/--json/--out/default DSH_HOME; write failure exit 1; read-only", () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  for (const needle of ["用法", "prw-feedback-triage", "--repo", "--local-state", "--since-days", "--now", "--out", "--json", "--no-github", "--help", "退出码", "只读", "c27g58byzd-dev/prw", "scrwzk2bzc-a11y/prw"]) assert.ok(help.stdout.includes(needle), "help contains " + needle);

  const badRepo = runCli(["--repo", "not-a-repo", "--no-github"]);
  assert.equal(badRepo.status, 2);
  assert.ok(badRepo.stderr.includes("--repo"));
  const badRepoJson = runCli(["--repo", "not-a-repo", "--json"]);
  assert.equal(badRepoJson.status, 2);
  assert.equal(JSON.parse(badRepoJson.stderr).code, 2);
  assert.equal(JSON.parse(badRepoJson.stderr).ok, false);
  for (const args of [["--since-days", "abc"], ["--since-days", "0"], ["--now", "not-a-date"], ["--bogus"], ["--out"], ["--local-state"], ["--repo"]]) {
    const r = runCli(args);
    assert.equal(r.status, 2, "args " + args.join(" ") + " -> exit 2");
    assert.equal(r.stdout, "");
  }

  // defaults: canonical repo + $DSH_HOME/prw/auto-feedback.json, --no-github, --json
  const dshHome = tmpDir();
  fs.mkdirSync(path.join(dshHome, "prw"), { recursive: true });
  const stateFile = writeStateFile(path.join(dshHome, "prw"), stateWith([
    localRec(FP_D, { status: "failed", attempts: 2, lastError: "http_429" }),
    localRec(FP_E, { status: "pending", attempts: 0 }),
  ]), "auto-feedback.json");
  void stateFile;
  const before = sha256File(stateFile);
  const r = runCli(["--no-github", "--json", "--now", NOW, "--since-days", "7"], { dshHome });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.generatedAt, "2027-01-01T09:00:00.000+08:00");
  assert.equal(report.window.sinceDays, 7);
  assert.equal(report.window.since, "2026-12-25T09:00:00.000+08:00");
  assert.equal(report.repo.canonical, "c27g58byzd-dev/prw");
  assert.equal(report.repo.queried, "c27g58byzd-dev/prw");
  assert.equal(report.github.ok, false);
  assert.equal(report.github.skipped, true);
  assert.equal(report.local.ok, true);
  assert.equal(report.local.file, stateFile);
  assert.equal(report.local.records.length, 2);
  assert.equal(report.unified.length, 2);
  assert.equal(report.summary.localOnlyFailed, 1);
  assert.equal(Array.isArray(report.unified), true);
  assert.equal(report.github.issues.length, 0);
  assert.equal(report.summary.windowNew, 0);
  assert.equal(sha256File(stateFile), before, "CLI does not modify local state");
  assert.deepEqual(fs.readdirSync(path.join(dshHome, "prw")), ["auto-feedback.json"], "CLI without --out writes no files");

  // markdown default output + --out writes only the report file
  const outDir = tmpDir();
  const outFile = path.join(outDir, "REPORT.md");
  const mdRun = runCli(["--no-github", "--now", NOW, "--out", outFile], { dshHome });
  assert.equal(mdRun.status, 0, mdRun.stderr);
  assert.equal(fs.existsSync(outFile), true);
  assert.equal(fs.readFileSync(outFile, "utf8"), mdRun.stdout);
  assert.deepEqual(fs.readdirSync(outDir), ["REPORT.md"], "--out writes only the report file");
  for (const needle of ["统一指纹表", "local_only_failed", "待用户决定", "只读", "## 十、只读 / 鉴权 / 边界", "本周无新增反馈、无本地失败记录。"]) {
    if (needle === "本周无新增反馈、无本地失败记录。") continue; // markdown mode has no --no-github? it does, but local has a failure so no short report
    assert.ok(mdRun.stdout.includes(needle), "CLI markdown contains " + needle);
  }
  assert.equal(mdRun.stdout.includes("本周无新增反馈、无本地失败记录。"), false, "local failure present -> not a quiet short report");
  assert.equal(sha256File(stateFile), before, "CLI --out does not modify local state");
  assert.deepEqual(fs.readdirSync(path.join(dshHome, "prw")), ["auto-feedback.json"]);

  // json + --out
  const outJson = path.join(outDir, "report.json");
  const jsonOutRun = runCli(["--no-github", "--json", "--now", NOW, "--out", outJson], { dshHome });
  assert.equal(jsonOutRun.status, 0, jsonOutRun.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(outJson, "utf8")), JSON.parse(jsonOutRun.stdout));
  assert.equal(jsonOutRun.stdout, runCli(["--no-github", "--json", "--now", NOW], { dshHome }).stdout);

  // explicit --local-state + missing file => local missing, exit 0
  const missingState = path.join(tmpDir(), "missing.json");
  const missingRun = runCli(["--no-github", "--json", "--local-state", missingState, "--now", NOW], { dshHome });
  assert.equal(missingRun.status, 0, missingRun.stderr);
  const mr = JSON.parse(missingRun.stdout);
  assert.equal(mr.local.ok, true);
  assert.equal(mr.local.missing, true);
  assert.equal(mr.local.records.length, 0);
  assert.ok(mr.decisions.some((d) => d.type === "local_state_missing"));

  // write failure -> exit 1, no directory created, stderr message
  const failDir = path.join(tmpDir(), "no-such-dir");
  const failRun = runCli(["--no-github", "--now", NOW, "--out", path.join(failDir, "report.md")], { dshHome });
  assert.equal(failRun.status, 1);
  assert.equal(fs.existsSync(failDir), false);
  assert.ok(failRun.stderr.includes("报告写出失败"));
  assert.equal(failRun.stdout, "");

  // --repo explicit override (other non-canonical repo is annotated, never the old repo by default)
  const other = runCli(["--no-github", "--json", "--repo", "example/other", "--now", NOW], { dshHome });
  assert.equal(other.status, 0, other.stderr);
  const orep = JSON.parse(other.stdout);
  assert.equal(orep.repo.queried, "example/other");
  assert.equal(orep.repo.canonical, "c27g58byzd-dev/prw");
  assert.equal(orep.repo.isCanonical, false);
  assert.equal(JSON.parse(runCli(["--no-github", "--json", "--now", NOW], { dshHome }).stdout).repo.queried, "c27g58byzd-dev/prw");
});

// ---------------------------------------------------------------------------
// 12. Docs static assertions
// ---------------------------------------------------------------------------

test("docs: AUTO-FEEDBACK-LOOP.md + README/PREVIEW/CHANGELOG 0.6.0 entries cover canonical repo, old-repo deprecation, read-only/approval, local inclusion, CLI, cadence, published status", () => {
  const read = (rel) => fs.readFileSync(path.join(REPO_DIR, rel), "utf8");
  const docs = read("docs/AUTO-FEEDBACK-LOOP.md");
  for (const needle of [
    "c27g58byzd-dev/prw", "scrwzk2bzc-a11y/prw", "历史弃用", "不查询", "不回退", "不写入",
    "只读", "不自动评论", "不评论", "关闭", "打标签", "用户明确批准", "用户批准",
    "本地", "auto-feedback.json", "draftFile", "fingerprint", "统一指纹表",
    "node bin/prw-feedback-triage.mjs", "--since-days", "--no-github", "--json", "--out", "退出码",
    "每周五 09:00", "默认关闭", "自动关闭", "未做项", "不自动重试",
    "stale_old_version", "0.3.0", "0.4.0-preview.1", "fixed_candidate", "transient_upstream", "needs_repro", "duplicate",
    "运行中断 > 进度停滞 > 无上下文未知 > 未绑定超时", "--local-state", "PRW_FEEDBACK_TOKEN_FILE", "local_only_failed",
  ]) assert.ok(docs.includes(needle), "AUTO-FEEDBACK-LOOP.md contains " + needle);
  const docsStart = docs.indexOf("## 3. CLI 用法");
  const docsEnd = docs.indexOf("## 4. 报告模板");
  assert.ok(docsStart > 0 && docsEnd > docsStart);
  assert.ok(docs.slice(docsStart, docsEnd).includes("node bin/prw-feedback-triage.mjs"));

  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.version, "0.6.0");
  const readme = read("README.md"), preview = read("PREVIEW.md"), changelog = read("CHANGELOG.md");
  const readme06 = readme.slice(readme.indexOf("## 0.6.0 更新摘要"), readme.indexOf("## 0.5.1 历史摘要"));
  assert.ok(readme06.includes("docs/AUTO-FEEDBACK-LOOP.md"));
  assert.ok(readme06.includes("prw-feedback-triage"));
  assert.ok(readme06.includes("自动反馈统一流程"));
  assert.ok(readme06.includes("c27g58byzd-dev/prw"));
  assert.ok(readme06.includes("scrwzk2bzc-a11y/prw"));
  assert.ok(readme.includes("node bin/prw-feedback-triage.mjs"));
  assert.ok(readme.includes("docs/AUTO-FEEDBACK-LOOP.md"));
  const preview06 = preview.slice(0, preview.indexOf("## 升级 / 回退"));
  assert.ok(preview06.includes("docs/AUTO-FEEDBACK-LOOP.md"));
  assert.ok(preview06.includes("prw-feedback-triage"));
  assert.ok(preview06.includes("自动反馈统一流程"));
  const cl06 = changelog.slice(changelog.indexOf("## 0.6.0"), changelog.indexOf("## 0.5.1"));
  assert.ok(cl06.includes("docs/AUTO-FEEDBACK-LOOP.md"));
  assert.ok(cl06.includes("prw-feedback-triage"));
  assert.ok(cl06.includes("自动反馈 Issue 统一流程机制"));
  assert.ok(cl06.includes("c27g58byzd-dev/prw"));
  for (const [name, text] of [["README", readme], ["PREVIEW", preview], ["CHANGELOG", changelog]]) {
    assert.ok(text.includes("已发布 npm latest 与 beta") && text.includes("未发布 GitHub release"), name + " states 0.6.0 is published on npm latest/beta with no GitHub release");
    assert.ok(!text.includes("0.6.0 开发中") && !text.includes("0.6.0 尚未发布") && !text.includes("尚未发布 npm"), name + " no longer says 0.6.0 is in development/unpublished");
  }
  // library read-only imports: the two reused modules are untouched by this task (only imports, no writes)
  const lib = read("lib/prw-feedback-triage.mjs");
  assert.ok(lib.includes('from "./prw-auto-feedback.mjs"'));
  assert.ok(lib.includes('from "./prw-feedback-upload.mjs"'));
  assert.ok(lib.includes("defaultTokenProvider"));
  assert.ok(lib.includes("GITHUB_REPO"));
  assert.ok(lib.includes("AUTO_FEEDBACK_LABEL"));
});
