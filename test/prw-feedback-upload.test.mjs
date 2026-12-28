import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFeedbackUploader, HOURLY_POST_LIMIT, REPOST_COOLDOWN_MS, DEDUPE_MS } from "../lib/prw-feedback-upload.mjs";
import { acceptConsent, declineConsent, defaultPrwHome } from "../lib/prw-consent.mjs";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";

const UUID = () => crypto.randomUUID();
const SECRET_MARK = "PRIVATE_MARK_7c21";
const TOKEN = "ghp_FAKE_TOKEN_NEVER_OUTPUT_0123456789";

function fakeGitHub(opts = {}) {
  const st = { labelExists: opts.labelExists ?? true, labelAddAllowed: opts.labelAddAllowed ?? true, addLabelOnCreate: opts.addLabelOnCreate ?? true, searchEmpty: opts.searchEmpty ?? false, issues: [], posts: 0, labelCreates: 0, labelAdds: 0, requests: [], failNext: null, hold: null };
  const res = (status, json) => ({ status, json: async () => json });
  const toIssue = (i) => ({ number: i.number, title: i.title, body: i.body, html_url: i.url, labels: i.labels.map(l => ({ name: l })) });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url); const method = init.method || "GET"; const body = init.body ? JSON.parse(init.body) : undefined;
    st.requests.push({ method, path: u.pathname + u.search, body });
    if (method === "GET" && u.pathname.endsWith("/labels/auto-feedback")) return res(st.labelExists ? 200 : 404, st.labelExists ? { name: "auto-feedback" } : { message: "Not Found" });
    if (method === "POST" && /\/repos\/[^/]+\/[^/]+\/labels$/.test(u.pathname)) { st.labelCreates++; if (!st.labelAddAllowed) return res(403, {}); st.labelExists = true; return res(201, { name: "auto-feedback" }); }
    if (method === "GET" && u.pathname.includes("/search/issues")) {
      const q = u.searchParams.get("q") || ""; assert.ok(!/label:/.test(q), "reconcile search must not filter by label");
      const fp = (q.match(/\"([0-9a-f]{16})\"/) || [])[1];
      return res(200, { items: st.searchEmpty ? [] : st.issues.filter(i => i.title.includes(fp)).map(toIssue) });
    }
    let m;
    if (method === "POST" && (m = /\/issues\/(\d+)\/labels$/.exec(u.pathname))) {
      st.labelAdds++; if (!st.labelAddAllowed) return res(403, { message: "Resource not accessible" });
      const issue = st.issues.find(i => i.number === Number(m[1])); if (!issue) return res(404, {});
      if (!issue.labels.includes("auto-feedback")) issue.labels.push("auto-feedback");
      return res(200, issue.labels.map(l => ({ name: l })));
    }
    if (method === "GET" && (m = /\/issues\/(\d+)$/.exec(u.pathname))) { const issue = st.issues.find(i => i.number === Number(m[1])); return issue ? res(200, toIssue(issue)) : res(404, {}); }
    if (method === "POST" && u.pathname.endsWith("/issues")) {
      st.posts++;
      if (st.failNext) { const f = st.failNext; st.failNext = null; if (f === "network") throw Object.assign(new Error("socket hang up " + SECRET_MARK), { name: "Error" }); if (f === "timeout") { await new Promise(r => setTimeout(r, 400)); throw Object.assign(new Error("aborted"), { name: "AbortError" }); } if (typeof f === "number") return res(f, { message: "fail " + f }); }
      const num = 100 + st.issues.length;
      const issue = { number: num, title: body.title, body: body.body, labels: (st.labelExists && st.addLabelOnCreate) ? ["auto-feedback"] : [], url: `https://github.com/scrwzk2bzc-a11y/prw/issues/${num}` };
      st.issues.push(issue);
      if (st.hold) { const p = st.hold; st.hold = null; await p; }
      if (st.holdReject) { const e = st.holdReject; st.holdReject = null; throw e; }
      return res(201, toIssue(issue));
    }
    return res(500, {});
  }
  return { st, fetchImpl };
}

function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-upload-"));
  const ws = path.join(dir, "ws"); fs.mkdirSync(ws, { recursive: true });
  const nowRef = { t: opts.now ?? Date.now() };
  if (opts.consent !== false) acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  if (opts.enabled === false) fs.writeFileSync(path.join(dir, "auto-feedback.json"), JSON.stringify({ schemaVersion: 1, enabled: false, records: {}, attemptTimes: [] }));
  const gh = opts.gh ?? fakeGitHub(opts.ghOpts || {});
  const timers = [];
  const uploader = createFeedbackUploader({
    stateDir: dir, consentStateDir: dir, draftsDir: path.join(dir, "drafts"), fetchImpl: gh.fetchImpl,
    tokenProvider: opts.tokenProvider ?? (() => (opts.noToken ? null : { token: TOKEN, source: "desktop-token" })),
    now: () => nowRef.t, setTimeoutFn: (fn, ms) => { const t = { fn, ms, unref() {} }; timers.push(t); return t; }, clearTimeoutFn: (t) => { if (t) t.cleared = true; },
    requestTimeoutMs: 5000,
    environment: { pluginVersion: "0.3.0", dshVersion: "0.3.0-rc.4", node: "24.22.1", electron: null, platform: "win32", arch: "x64", profile: "desktop", userAgent: "UA " + SECRET_MARK },
  });
  return { dir, ws, nowRef, gh, timers, uploader };
}
const project = { status: { title: "Demo " + SECRET_MARK, stage: "build", percent: 33, freePrw: false, blockers: [], updated: "2026-12-28T10:00:00+08:00" }, logs: [{ ts: "2026-12-28T10:00:00+08:00", actor: "pm", type: "issue", message: SECRET_MARK, evidence: SECRET_MARK, data: { x: SECRET_MARK } }] };

test("auto upload: one POST with label auto-feedback, safe body, draft first, token never in draft/state/body; duplicate events do not repost", async () => {
  const { dir, ws, gh, uploader } = setup();
  const r = await uploader.submitAuto({ module: "auto-resume", kind: "timeout" }, { workspaceDir: ws, projectId: "demo", ...project });
  assert.equal(r.status, "uploaded"); assert.equal(gh.st.issues.length, 1); assert.equal(gh.st.posts, 1);
  const req = gh.st.requests.find(q => q.method === "POST" && q.path.endsWith("/issues"));
  assert.deepEqual(req.body.labels, ["auto-feedback"]);
  assert.ok(req.body.title.startsWith("[自动反馈]")); assert.ok(req.body.title.includes(r.fingerprint));
  for (const leak of [SECRET_MARK, TOKEN, "userAgent", "Demo ", "evidence/"]) assert.ok(!req.body.body.includes(leak), `body must not contain ${leak}`);
  const draft = fs.readFileSync(r.draftFile, "utf8");
  assert.ok(draft.includes("## 当前项目进度摘要") && draft.includes("## 最近项目日志") && draft.includes("## 环境"));
  const stateRaw = fs.readFileSync(path.join(dir, "auto-feedback.json"), "utf8");
  for (const leak of [SECRET_MARK, TOKEN]) { assert.ok(!draft.includes(leak)); assert.ok(!stateRaw.includes(leak)); }
  const st = uploader.status();
  assert.equal(st.enabled, true); assert.equal(st.tokenAvailable, true); assert.equal(st.stats.uploaded, 1);
  assert.ok(!JSON.stringify(st).includes(TOKEN));
  const again = await uploader.submitAuto({ module: "auto-resume", kind: "timeout" }, { workspaceDir: ws, projectId: "demo", ...project });
  assert.equal(again.duplicate, true); assert.equal(gh.st.posts, 1, "same fingerprint within 24h => no new POST");
});

test("manual identity/dedupe across submissions and the auto switch semantics", async () => {
  const { ws, gh, uploader, dir } = setup();
  const sub1 = UUID(), sub2 = UUID();
  const mk = (sid, title) => ({ submissionId: sid, projectId: "demo", workspaceDir: ws, status: project.status, logs: project.logs, manual: { type: "bug", title, description: "desc " + title, steps: "", expected: "", contact: "" } });
  const a = await uploader.submitManual(mk(sub1, "first bug"));
  assert.equal(a.status, "uploaded");
  const dup = await uploader.submitManual(mk(sub1, "first bug edited"));
  assert.equal(dup.duplicate, true); assert.equal(gh.st.posts, 1, "same submissionId retry/reclick => no new POST");
  const b = await uploader.submitManual(mk(sub2, "second unrelated bug"));
  assert.equal(b.status, "uploaded"); assert.equal(gh.st.posts, 2, "two different manual submissions within 24h each upload");
  // switch OFF: auto events only write a sanitized draft (no network); explicit manual click still uploads.
  uploader.setEnabled(false);
  const postsBefore = gh.st.posts;
  const auto = await uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server", httpStatus: 503 }, { workspaceDir: ws, projectId: "demo", ...project });
  assert.equal(auto.skipped, "disabled"); assert.equal(auto.status, "drafted"); assert.equal(gh.st.posts, postsBefore);
  assert.ok(fs.existsSync(auto.draftFile));
  const c = await uploader.submitManual(mk(UUID(), "manual while auto switch is off"));
  assert.equal(c.status, "uploaded"); assert.equal(gh.st.posts, postsBefore + 1, "explicit manual submission is not gated by the auto-upload switch");
  // decline consent => manual also blocked and no new draft/network
  declineConsent({ stateDir: dir });
  const before = gh.st.posts;
  const blocked = await uploader.submitManual(mk(UUID(), "after decline"));
  assert.equal(blocked.skipped, "consent_required"); assert.equal(gh.st.posts, before);
});

test("consent gate: no consent => submitAuto/submitManual return consent_required with zero drafts/requests; missing token => failed missing_token with draft kept", async () => {
  const { ws, gh, uploader } = setup({ consent: false });
  const r = await uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: ws });
  assert.equal(r.skipped, "consent_required"); assert.equal(gh.st.posts, 0);
  const m = await uploader.submitManual({ submissionId: UUID(), projectId: "demo", workspaceDir: ws, status: project.status, logs: [], manual: { type: "bug", title: "t", description: "d" } });
  assert.equal(m.skipped, "consent_required"); assert.equal(gh.st.posts, 0);
  const s2 = setup({ noToken: true });
  const r2 = await s2.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: s2.ws });
  assert.equal(r2.status, "failed"); assert.equal(r2.error, "missing_token");
  assert.ok(fs.existsSync(r2.draftFile)); assert.equal(s2.gh.st.posts, 0);
  // no token read/network at all when consent is missing
  const s3 = setup({ consent: false, noToken: true });
  const r3 = await s3.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: s3.ws });
  assert.equal(r3.skipped, "consent_required"); assert.equal(s3.gh.st.posts, 0);
});

test("label precheck fail-closed: label GET/POST failures => no issue created; 422 => validation failure without label creation; 201 without label => add-label then uploaded/label_unverified; repair never creates a new issue", async () => {
  // label precheck fails (403 on create): no issue POST
  {
    const gh = fakeGitHub({ labelExists: false, labelAddAllowed: false });
    const { ws, uploader } = setup({ gh });
    const r = await uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: ws, projectId: "demo", ...project });
    assert.equal(r.status, "failed"); assert.equal(gh.st.posts, 0); assert.ok(fs.existsSync(r.draftFile));
  }
  // 422 validation failure does not trigger label creation or auto retry
  {
    const gh = fakeGitHub({ labelExists: true }); gh.st.failNext = 422;
    const { ws, uploader } = setup({ gh });
    const r = await uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: ws, projectId: "demo", ...project });
    assert.equal(r.status, "failed"); assert.equal(r.error, "http_422"); assert.equal(gh.st.labelCreates, 0); assert.equal(gh.st.posts, 1);
    await uploader.retryDue(); assert.equal(gh.st.posts, 1, "failed never auto-retried by timers");
  }
  // 201 without label, add-label denied => label_unverified (not uploaded, issueUrl kept); later retry only adds the label
  {
    const gh = fakeGitHub({ labelExists: true, addLabelOnCreate: false, labelAddAllowed: false });
    const { ws, uploader } = setup({ gh });
    const r = await uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: ws, projectId: "demo", ...project });
    assert.equal(r.status, "failed"); assert.equal(r.error, "label_permission"); assert.equal(gh.st.posts, 1); assert.equal(gh.st.issues.length, 1);
    assert.ok(r.issueUrl.endsWith("/100"));
    assert.equal(gh.st.labelAdds, 1, "one add-label attempt, issue kept");
    const st = uploader.status(); assert.equal(st.stats.failed, 1); assert.equal(st.stats.uploaded, 0);
    gh.st.labelAddAllowed = true;
    const fixed = await uploader.retry(r.fingerprint);
    assert.equal(fixed.status, "uploaded"); assert.equal(gh.st.posts, 1, "label repair never creates a new issue"); assert.equal(gh.st.issues[0].labels.includes("auto-feedback"), true);
  }
});

test("unknown_outcome: server created the issue but the response was lost => never auto-reposted; reconcile (no label filter) adopts it; empty search during index delay does NOT post; 24h + explicit confirmRepost allows exactly one new POST", async () => {
  const gh = fakeGitHub({ labelExists: true, addLabelOnCreate: false, labelAddAllowed: false });
  gh.st.failNext = "network";
  const { ws, uploader, nowRef } = setup({ gh });
  const ev = { module: "agent-error", kind: "agent-error", errorClass: "server", httpStatus: 503 };
  const r = await uploader.submitAuto(ev, { workspaceDir: ws, projectId: "demo", ...project });
  // failNext throws BEFORE creating the issue in this fake; create an issue that exists server-side (simulating lost response) manually:
  // -> re-run with a server that creates then times out:
  assert.equal(r.status, "unknown_outcome");
  const gh2 = fakeGitHub({ labelExists: true, addLabelOnCreate: false, labelAddAllowed: false });
  let first = true;
  const origFetch = gh2.fetchImpl;
  const wrapped = async (url, init = {}) => {
    if (first && init.method === "POST" && new URL(url).pathname.endsWith("/issues") && !new URL(url).pathname.includes("/labels")) {
      first = false;
      // server creates the issue (without label) then the response is lost
      gh2.st.issues.push({ number: 200, title: JSON.parse(init.body).title, body: JSON.parse(init.body).body, labels: [], url: "https://github.com/scrwzk2bzc-a11y/prw/issues/200" }); gh2.st.posts++;
      throw Object.assign(new Error("socket hang up"), { name: "Error" });
    }
    return origFetch(url, init);
  };
  gh2.fetchImpl = wrapped;
  const s = setup({ gh: gh2 });
  const r2 = await s.uploader.submitAuto(ev, { workspaceDir: s.ws, projectId: "demo", ...project });
  assert.equal(r2.status, "unknown_outcome"); assert.equal(gh2.st.posts, 1); assert.equal(gh2.st.issues.length, 1);
  // auto events & timers never repost
  const autoAgain = await s.uploader.submitAuto(ev, { workspaceDir: s.ws, projectId: "demo", ...project });
  assert.equal(autoAgain.skipped, "unknown_outcome");
  await s.uploader.retryDue(); assert.equal(gh2.st.posts, 1);
  // reconcile finds the label-less issue by title fingerprint only => adopts + tries add-label (denied) => label_unverified, no new POST
  const rec1 = await s.uploader.retry(r2.fingerprint);
  assert.equal(rec1.status, "label_unverified"); assert.equal(gh2.st.posts, 1); assert.equal(rec1.issueUrl, "https://github.com/scrwzk2bzc-a11y/prw/issues/200");
  // grant label permission, retry => uploaded without new POST
  gh2.st.labelAddAllowed = true;
  const rec2 = await s.uploader.retry(r2.fingerprint);
  assert.equal(rec2.status, "uploaded"); assert.equal(gh2.st.posts, 1);
  // index delay: search is empty -> no POST until cooldown + confirmRepost
  const gh3 = fakeGitHub({ labelExists: true }); gh3.st.failNext = "network";
  const s3 = setup({ gh: gh3 });
  const r3 = await s3.uploader.submitAuto(ev, { workspaceDir: s3.ws, projectId: "demo", ...project });
  assert.equal(r3.status, "unknown_outcome"); assert.equal(gh3.st.posts, 1); gh3.st.posts = 0; gh3.st.searchEmpty = true;
  const rec3 = s3.uploader._state().records[r3.fingerprint];
  let rr = await s3.uploader.retry(r3.fingerprint);
  assert.equal(rr.status, "unknown_outcome"); assert.equal(rr.reconcile, "pending"); assert.equal(gh3.st.posts, 0);
  s3.nowRef.t += REPOST_COOLDOWN_MS + 1000;
  rr = await s3.uploader.retry(r3.fingerprint);
  assert.equal(rr.needsConfirm, true); assert.equal(gh3.st.posts, 0, "after 24h without confirmRepost still no POST");
  rr = await s3.uploader.retry(r3.fingerprint, { confirmRepost: true });
  assert.equal(rr.status, "uploaded"); assert.equal(gh3.st.posts, 1, "exactly one POST after cooldown + explicit confirm");
  assert.ok(rec3);
});

test("restart recovery: uploading -> unknown_outcome(interrupted_unknown), never auto-reposted; rate limit window blocks extra POSTs; 429 retried with backoff but failed is never auto-retried", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-restart-"));
  acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  const draft = path.join(dir, "draft.md"); fs.writeFileSync(draft, "# draft", "utf8");
  const stateFile = path.join(dir, "auto-feedback.json");
  fs.writeFileSync(stateFile, JSON.stringify({ schemaVersion: 1, enabled: true, attemptTimes: [], records: { "abcdef0123456789": { fingerprint: "abcdef0123456789", module: "agent-error", kind: "agent-error", manual: false, title: "[自动反馈][运行错误][异常错误] abcdef0123456789", status: "uploading", attempts: 1, rateRetries: 0, labelAttempts: 0, createdAt: 1, updatedAt: 1, attemptTimes: [], draftFile: draft } } }));
  const gh = fakeGitHub();
  const up = createFeedbackUploader({ stateDir: dir, consentStateDir: dir, draftsDir: path.join(dir, "drafts"), fetchImpl: gh.fetchImpl, tokenProvider: () => ({ token: TOKEN, source: "desktop-token" }), now: () => Date.now(), setTimeoutFn: () => ({ unref() {} }), clearTimeoutFn: () => {}, environment: { pluginVersion: "0.3.0" } });
  await up.resume();
  const rec = up._state().records["abcdef0123456789"];
  assert.equal(rec.status, "unknown_outcome"); assert.equal(rec.lastError, "interrupted_unknown"); assert.ok(rec.repostNotBefore > Date.now());
  assert.equal((await up.retryDue()).processed, 0); assert.equal(gh.st.posts, 0, "restart never auto-resends an unknown outcome");
  assert.equal((await up.retry("abcdef0123456789")).status, "unknown_outcome"); assert.equal(gh.st.posts, 0, "immediate retry only reconciles, does not repost");
  // hourly rate limit: 6 POST attempts allowed, 7th is rate_limited without network
  const s = setup({ now: Date.now() });
  let last;
  for (let i = 0; i < HOURLY_POST_LIMIT + 2; i++) last = await s.uploader.submitManual({ submissionId: UUID(), projectId: "demo", workspaceDir: s.ws, status: project.status, logs: [], manual: { type: "bug", title: `t${i}`, description: "d" } });
  assert.equal(s.gh.st.posts, HOURLY_POST_LIMIT, "7th+ POST blocked by hourly limit");
  assert.equal(last.status, "rate_limited");
  // 429: retried by retryDue after backoff, bounded
  const gh4 = fakeGitHub(); gh4.st.failNext = 429;
  const s4 = setup({ gh: gh4 });
  const r4 = await s4.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: s4.ws, projectId: "demo", ...project });
  assert.equal(r4.status, "rate_limited"); assert.equal(gh4.st.posts, 1);
  s4.nowRef.t += 61 * 60000;
  await s4.uploader.retryDue();
  assert.equal(gh4.st.posts, 2); assert.equal(gh4.st.issues.length, 1);
  const s5 = setup({ gh: (() => { const g = fakeGitHub(); g.st.failNext = 401; return g; })() });
  const r5 = await s5.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: s5.ws, projectId: "demo", ...project });
  assert.equal(r5.status, "failed"); assert.equal(r5.error, "http_401");
  s5.nowRef.t += 48 * 3600 * 1000; await s5.uploader.retryDue(); assert.equal(s5.gh.st.posts, 1, "definite failures never auto-retry");
});

test("disable while a POST is in flight: the 201 result is still recorded (uploaded / label_unverified); no further requests while disabled", async () => {
  // with label
  const gh = fakeGitHub();
  const s = setup({ gh });
  let release; const gate = new Promise(r => { release = r; });
  gh.st.hold = gate;
  const p = s.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: s.ws, projectId: "demo", ...project });
  await new Promise(r => setTimeout(r, 10));
  s.uploader.setEnabled(false);
  release(); await new Promise(r => setTimeout(r, 5)); const r = await p;
  assert.equal(r.status, "uploaded"); assert.equal(gh.st.posts, 1);
  assert.equal(s.uploader._state().records[r.fingerprint].status, "uploaded", "in-flight 201 is not lost when the switch turns off");
  const after = await s.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "auth", httpStatus: 401 }, { workspaceDir: s.ws, projectId: "demo", ...project });
  assert.equal(after.skipped, "disabled"); assert.equal(gh.st.posts, 1);
  // without label while disabled => label_unverified + URL, no add-label request while disabled
  const gh2 = fakeGitHub({ labelExists: true, addLabelOnCreate: false, labelAddAllowed: true });
  const s2 = setup({ gh: gh2 });
  let release2; const gate2 = new Promise(r => { release2 = r; }); gh2.st.hold = gate2;
  const p2 = s2.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: s2.ws, projectId: "demo", ...project });
  await new Promise(r => setTimeout(r, 10));
  s2.uploader.setEnabled(false); release2(); await new Promise(r => setTimeout(r, 5)); const r2 = await p2;
  assert.equal(r2.status, "label_unverified"); assert.ok(r2.issueUrl.endsWith("/100")); assert.equal(gh2.st.labelAdds, 0, "no add-label while disabled");
});

test("rate limit check-and-reserve is synchronous: 5 recent attempts + 2 concurrent different fingerprints => exactly 1 POST (6/h cap)", async () => {
  const s = setup();
  s.uploader._state().attemptTimes.push(...Array.from({ length: 5 }, (_, i) => s.nowRef.t - 1000 - i));
  const ev1 = { module: "agent-error", kind: "agent-error", errorClass: "server", httpStatus: 500 };
  const ev2 = { module: "agent-error", kind: "agent-error", errorClass: "auth", httpStatus: 401 };
  const [r1, r2] = await Promise.all([
    s.uploader.submitAuto(ev1, { workspaceDir: s.ws, projectId: "demo", ...project }),
    s.uploader.submitAuto(ev2, { workspaceDir: s.ws, projectId: "demo", ...project }),
  ]);
  assert.equal(s.gh.st.posts, 1, "only one of the two concurrent attempts may consume the last hourly slot");
  assert.deepEqual([r1.status, r2.status].sort(), ["rate_limited", "uploaded"]);
  assert.equal(s.gh.st.issues.length, 1);
  assert.equal(s.uploader._state().attemptTimes.length, 6, "5 historical + 1 reserved; the blocked one did not add a POST attempt");
});

test("token cache: missing token is not sticky; after adding a token + TTL/manual retry the next attempt picks it up (no restart needed)", async () => {
  let token = null;
  const gh = fakeGitHub();
  const s = setup({ gh, tokenProvider: () => (token ? { token, source: "desktop-token" } : null) });
  const ev = { module: "agent-error", kind: "agent-error", errorClass: "server" };
  const r1 = await s.uploader.submitAuto(ev, { workspaceDir: s.ws, projectId: "demo", ...project });
  assert.equal(r1.status, "failed"); assert.equal(r1.error, "missing_token"); assert.equal(gh.st.posts, 0);
  assert.equal(s.uploader.status().tokenAvailable, false);
  token = TOKEN;
  s.nowRef.t += 61_000; // token cache TTL elapsed
  assert.equal(s.uploader.status().tokenAvailable, true, "status re-reads the token after TTL");
  const r2 = await s.uploader.retry(r1.fingerprint);
  assert.equal(r2.status, "uploaded"); assert.equal(gh.st.posts, 1);
});

test("label repair with missing token becomes a definite failure (no 1s retry spin); once the token returns only the existing issue gets its label (no new issue)", async () => {
  let token = TOKEN;
  const gh = fakeGitHub({ labelExists: true, addLabelOnCreate: false, labelAddAllowed: false });
  const s = setup({ gh, tokenProvider: () => (token ? { token, source: "desktop-token" } : null) });
  const r = await s.uploader.submitAuto({ module: "agent-error", kind: "agent-error", errorClass: "server" }, { workspaceDir: s.ws, projectId: "demo", ...project });
  assert.equal(r.status, "failed"); assert.equal(r.error, "label_permission"); assert.equal(gh.st.posts, 1);
  gh.st.labelAddAllowed = true; token = null; s.nowRef.t += 1000;
  const rr = await s.uploader.retry(r.fingerprint);
  assert.equal(rr.error, "missing_token");
  const rec = s.uploader._state().records[r.fingerprint];
  assert.equal(rec.status, "failed"); assert.equal(rec.nextRetryAt, undefined, "missing token must not keep a retry timer");
  s.nowRef.t += 24 * 3600 * 1000;
  const due = await s.uploader.retryDue();
  assert.equal(due.processed, 0, "no automatic spin on missing_token");
  assert.equal(gh.st.posts, 1);
  token = TOKEN;
  const ok = await s.uploader.retry(r.fingerprint);
  assert.equal(ok.status, "uploaded"); assert.equal(gh.st.posts, 1, "repair never creates another issue");
  assert.equal(gh.st.issues[0].labels.includes("auto-feedback"), true);
});

test("429 retry cap (5) is sticky: after the automated retries are exhausted the same fingerprint is not sent again by new events, timers or manual retry", async () => {
  const gh = fakeGitHub();
  const origFetch = gh.fetchImpl;
  let calls = 0;
  gh.fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (init.method === "POST" && u.pathname.endsWith("/issues")) { calls++; return { status: 429, json: async () => ({ retry_after: 1 }) }; }
    return origFetch(url, init);
  };
  const s = setup({ gh });
  const ev = { module: "agent-error", kind: "agent-error", errorClass: "server" };
  const r = await s.uploader.submitAuto(ev, { workspaceDir: s.ws, projectId: "demo", ...project });
  assert.equal(r.status, "rate_limited");
  for (let i = 0; i < 6; i++) { s.nowRef.t += 2 * 60 * 1000; await s.uploader.retryDue(); }
  assert.equal(calls, 5, "1 initial POST + 4 automatic retries = rateRetries 5");
  s.nowRef.t += 2 * 3600 * 1000;
  const again = await s.uploader.submitAuto(ev, { workspaceDir: s.ws, projectId: "demo", ...project });
  assert.equal(calls, 5, "new same-fingerprint event must not bypass the cap");
  assert.equal(again.skipped, "retry_limit");
  const manual = await s.uploader.retry(r.fingerprint);
  assert.equal(calls, 5);
  assert.equal(manual.skipped, "retry_limit");
  const rec = s.uploader._state().records[r.fingerprint];
  assert.equal(rec.status, "rate_limited"); assert.equal(rec.nextRetryAt, undefined);
  assert.equal(rec.lastError, "http_429");
});

test("setEnabled(true) resumes leftover pending records from a previous run; uploaded result is persisted", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-pending-"));
  acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  const draft = path.join(dir, "draft.md"); fs.writeFileSync(draft, "# draft pending", "utf8");
  fs.writeFileSync(path.join(dir, "auto-feedback.json"), JSON.stringify({ schemaVersion: 1, enabled: false, attemptTimes: [], records: { "1234567890abcdef": { fingerprint: "1234567890abcdef", module: "agent-error", kind: "agent-error", manual: false, title: "[自动反馈][运行错误][异常错误] 1234567890abcdef", status: "pending", attempts: 0, rateRetries: 0, labelAttempts: 0, createdAt: 1, updatedAt: 1, attemptTimes: [], draftFile: draft } } }));
  const gh = fakeGitHub();
  const up = createFeedbackUploader({ stateDir: dir, consentStateDir: dir, draftsDir: path.join(dir, "drafts"), fetchImpl: gh.fetchImpl, tokenProvider: () => ({ token: TOKEN, source: "desktop-token" }), now: () => Date.now(), setTimeoutFn: () => ({ unref() {} }), clearTimeoutFn: () => {}, environment: { pluginVersion: "0.3.0" } });
  assert.equal(up.getEnabled(), false);
  up.setEnabled(true);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(gh.st.posts, 1, "pending record resumed after enabling the switch");
  assert.equal(up._state().records["1234567890abcdef"].status, "uploaded");
});

test("pauseTimers clears the retry timer without changing enabled; decline-style pause stops scheduled retries", async () => {
  const gh = fakeGitHub();
  const s = setup({ gh });
  let cleared = 0;
  const up = createFeedbackUploader({ stateDir: s.dir, consentStateDir: s.dir, draftsDir: path.join(s.dir, "d2"), fetchImpl: gh.fetchImpl, tokenProvider: () => ({ token: TOKEN, source: "desktop-token" }), now: () => s.nowRef.t, setTimeoutFn: (fn, ms) => ({ fn, ms, unref() {}, clear() { cleared++; } }), clearTimeoutFn: (t) => t.clear(), environment: { pluginVersion: "0.3.0" } });
  up._state().records["feedfacecafebeef"] = { fingerprint: "feedfacecafebeef", module: "agent-error", kind: "agent-error", manual: false, status: "rate_limited", attempts: 1, rateRetries: 1, labelAttempts: 0, createdAt: s.nowRef.t, updatedAt: s.nowRef.t, nextRetryAt: s.nowRef.t + 30000, attemptTimes: [], title: "x" };
  await up.resume();
  assert.equal(cleared, 0, "timer armed");
  up.pauseTimers();
  assert.equal(cleared, 1, "pauseTimers clears the scheduled retry timer");
  assert.equal(up.getEnabled(), true, "pauseTimers does not flip the enabled preference");
});
