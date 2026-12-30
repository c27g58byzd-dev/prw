// Host route gate + new API integration tests (fake webServer/ctx, no real DSH/GitHub/network).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";
import { acceptConsent } from "../lib/prw-consent.mjs";

const UUID1 = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";
const TOKEN = "ghp_HOST_TEST_TOKEN_0123456789_NEVER_PRINT";

function makeGitHub() {
  const g = { issues: [], posts: 0, postsBodies: [], fetchImpl: null };
  g.fetchImpl = async (url, init = {}) => {
    const u = new URL(url); const method = init.method || "GET"; const body = init.body ? JSON.parse(init.body) : undefined;
    const res = (status, json) => ({ status, json: async () => json });
    if (method === "GET" && u.pathname.endsWith("/labels/auto-feedback")) return res(200, { name: "auto-feedback" });
    if (method === "POST" && u.pathname.endsWith("/issues")) {
      g.posts++; g.postsBodies.push(body); const n = 500 + g.issues.length;
      const issue = { number: n, title: body.title, body: body.body, html_url: `https://github.com/c27g58byzd-dev/prw/issues/${n}`, labels: [{ name: "auto-feedback" }] };
      g.issues.push(issue); return res(201, issue);
    }
    return res(404, {});
  };
  return g;
}

function makeHost({ sessions, gh, tokenSpy }) {
  const routes = new Map(); const listeners = new Map(); const effects = []; const intervals = [];
  const webServer = { register(def) { routes.set(def.path, def.handler); return () => { routes.delete(def.path); }; } };
  const services = {
    webServer,
    sessions: { get: (id) => (sessions.has(id) ? { id } : undefined) },
    workingDirectory: { get: (session) => (session && sessions.has(session.id) ? sessions.get(session.id).ws : null), defaultDirectory: null },
    schedule: {
      async view() { return { id: "x", code: "schedule_not_found" }; }, async edit() { return { id: "x", code: "schedule_not_found" }; },
      list() { throw new Error("no list"); }, catalog() { throw new Error("no catalog"); },
    },
  };
  const hostCtx = { webServer, get(n) { return services[n]; }, effect(fn) { effects.push(fn); } };
  const ctx = {
    logger: { info() {}, warn() {} },
    on(e, f) { const l = listeners.get(e) ?? []; l.push(f); listeners.set(e, l); return () => {}; },
    effect(f) { effects.push(f); return () => {}; },
    inject(_deps, cb) { cb(hostCtx); return () => {}; },
    get(n) { return services[n]; },
  };
  return { ctx, routes, listeners, effects, intervals, services };
}

async function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-host-v2-"));
  const ws = path.join(root, "ws"); const taskDir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, "status.json"), JSON.stringify({ title: "Demo", stage: "build", percent: 30, freePrw: false, watchSessionId: "sess-ok" }), "utf8");
  fs.writeFileSync(path.join(taskDir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: "2026-12-28T10:00:00+08:00", actor: "pm", type: "task", message: "progress " + "PRIVATE_LOG_MARK", evidence: "PRIVATE_EVIDENCE_MARK" }) + "\n", "utf8");
  fs.writeFileSync(path.join(taskDir, "PLAN.md"), "# plan\nPRIVATE_FILE_CONTENT_MARK\n", "utf8");
  fs.writeFileSync(path.join(taskDir, "execution-plan.json"), JSON.stringify({ schemaVersion: 1, items: [{ id: "p1", type: "phase", title: "阶段 1", children: [{ id: "t1", type: "task", title: "任务 1", percent: 30, status: "running", step: "doing" }] }] }), "utf8");
  fs.writeFileSync(path.join(taskDir, "EVIDENCE-MANIFEST.json"), JSON.stringify({ schemaVersion: 1, items: [{ id: "ev-plan", kind: "file", scope: "task", path: "PLAN.md", label: "方案", summary: "方案摘要" }] }), "utf8");
  const prwHome = path.join(root, "prw-home");
  fs.mkdirSync(prwHome, { recursive: true });
  const sessions = new Map([["sess-ok", { ws }], ["sess-null", { ws: null }], ["sess-child", { ws }], ["sess-daily", { ws }]]);
  const gh = makeGitHub();
  let tokenCalls = 0;
  const nowT = { t: Date.now() };
  const h = makeHost({ sessions, gh, tokenSpy: () => { tokenCalls++; } });
  h.timers = [];
  const prwRootAgent = { id: "sess-ok", session: { header: { id: "sess-ok", agentPreset: "prw-lead" } } };
  const prwChildAgent = { id: "sess-child", parentSession: "sess-ok", session: { header: { id: "sess-child", parentSession: "sess-ok", agentPreset: "prw-lead" } } };
  const dailyAgent = { id: "sess-daily", session: { header: { id: "sess-daily", agentPreset: "daily-mode" } } };
  h.services.agents = { get: (id) => ({ "sess-ok": prwRootAgent, "sess-child": prwChildAgent, "sess-daily": dailyAgent })[id] };
  h.services.subagents = { rootOf: (a) => a === prwChildAgent ? prwRootAgent : a };
  h.services.subagentModelSelection = { allowedRoutes: () => [{ provider: "provA", model: "fast-1" }] };
  const { apply } = await import("../index.js");
  apply(h.ctx, {
    prwHome, fetchImpl: gh.fetchImpl, tokenProvider: () => { tokenCalls++; return { token: TOKEN, source: "desktop-token" }; }, now: () => nowT.t,
    setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; h.intervals.push(t); return t; },
    clearIntervalFn: (t) => { if (t) t.cleared = true; }, setTimeoutFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; h.timers.push(t); return t; }, clearTimeoutFn: (t) => { if (t) t.cleared = true; }, onUploaderCreated: (u) => { h.uploader = u; },
    taskScanIntervalMs: 60000, requestTimeoutMs: 5000,
  });
  async function request(method, pathWithQuery, body) {
    const u = new URL(pathWithQuery, "http://127.0.0.1"); const handler = h.routes.get(u.pathname);
    assert.ok(handler, `route registered: ${u.pathname}`);
    const req = { method, url: pathWithQuery, headers: {}, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); } };
    const res = { status: 0, body: null, writeHead(s) { this.status = s; }, end(s) { if (s) this.body = JSON.parse(s); } };
    await handler(req, res); return { status: res.status, body: res.body };
  }
  return { root, ws, taskDir, prwHome, gh, h, request, nowT, tokenCalls: () => tokenCalls };
}

const businessCalls = [
  ["GET", "/api/prw-progress/tasks?sessionId=sess-ok"],
  ["GET", "/api/prw-progress/task?id=demo&sessionId=sess-ok"],
  ["POST", "/api/prw-progress/log", { sessionId: "sess-ok", id: "demo", message: "x", type: "task" }],
  ["POST", "/api/prw-progress/free-prw", { sessionId: "sess-ok", id: "demo", enabled: true }],
  ["POST", "/api/prw-progress/review-rules", { sessionId: "sess-ok", id: "demo", rules: "x" }],
  ["POST", "/api/prw-progress/feedback", { sessionId: "sess-ok", projectId: "demo", type: "bug", title: "t", description: "d", consent: true, submissionId: UUID1 }],
  ["GET", "/api/prw-progress/evidence?sessionId=sess-ok&id=demo"],
  ["GET", "/api/prw-progress/board?sessionId=sess-ok"],
  ["POST", "/api/prw-progress/board", { sessionId: "sess-ok", action: "post", kind: "idea", text: "hello board" }],
  ["GET", "/api/prw-progress/auto-advance?sessionId=sess-ok"],
  ["POST", "/api/prw-progress/auto-advance", { sessionId: "sess-ok", enabled: false }],
  ["POST", "/api/prw-progress/auto-advance/handover", { sessionId: "sess-ok", id: "sched-x" }],
  ["GET", "/api/prw-progress/auto-feedback?sessionId=sess-ok"],
  ["POST", "/api/prw-progress/auto-feedback", { sessionId: "sess-ok", enabled: false }],
  ["POST", "/api/prw-progress/auto-feedback/retry", { sessionId: "sess-ok" }],
];

test("consent gate: unconsented => ALL old+new business routes 403 consent_required, zero token reads, zero timers, zero drafts; consent routes exempt; bad accept rejected", async () => {
  const e = await makeEnv();
  const c = await e.request("GET", "/api/prw-progress/consent");
  assert.equal(c.status, 200); assert.equal(c.body.status, "required"); assert.equal(c.body.termsVersion, TERMS_VERSION); assert.equal(c.body.termsHash, TERMS_HASH); assert.equal(c.body.terms.length, 5); assert.equal(c.body.consent, null);
  for (const [method, p, body] of businessCalls) {
    const r = await e.request(method, p, body);
    assert.equal(r.status, 403, `${method} ${p} must be gated`);
    assert.equal(r.body.code, "consent_required");
  }
  assert.equal(e.tokenCalls(), 0, "no token read before consent");
  assert.equal(e.h.intervals.length, 0, "no background timers before consent");
  assert.equal(e.gh.posts, 0);
  assert.equal(fs.existsSync(path.join(e.ws, ".dsh", "feedback")), false, "no draft written before consent");
  assert.equal(JSON.parse(fs.readFileSync(path.join(e.taskDir, "status.json"), "utf8")).freePrw, false, "unconsented writes are refused");
  // invalid accepts are rejected and stay unconsented
  let r = await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: "bad", checkbox: true });
  assert.equal(r.status, 400);
  r = await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: false });
  assert.equal(r.status, 400);
  assert.equal((await e.request("GET", "/api/prw-progress/consent")).body.status, "required");
  assert.equal((await e.request("GET", "/api/prw-progress/evidence?sessionId=sess-ok&id=demo")).status, 403);
});

test("after accept: routes work; evidence page strict session binding; workspace param ignored; no file contents in response", async () => {
  const e = await makeEnv();
  let r = await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  assert.equal(r.status, 200); assert.equal(r.body.status, "accepted"); assert.ok(r.body.consent.acceptedAt);
  assert.equal(e.tokenCalls(), 0, "accept alone does not read the token");
  // auto-advance interval + task watcher interval armed after consent (auto-upload default ON)
  assert.ok(e.h.intervals.some(i => i.ms === 300000), "watchdog interval started after consent");
  assert.ok(e.h.intervals.some(i => i.ms === 60000), "task failure watcher started after consent");
  r = await e.request("GET", "/api/prw-progress/tasks?sessionId=sess-ok");
  assert.equal(r.status, 200); assert.ok(r.body.tasks.some(t => t.id === "demo"));
  r = await e.request("GET", "/api/prw-progress/task?id=demo&sessionId=sess-ok");
  assert.equal(r.status, 200); assert.equal(r.body.execution.schemaVersion, 1); assert.equal(r.body.status.watchSessionId, "sess-ok");
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-ok", id: "demo", enabled: true });
  // P2: enable starts a full detection (DETECTING_FULL); a failed detection returns to OFF and never writes status.freePrw=true.
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.state, "DETECTING_FULL");
  let fv = null;
  for (let i = 0; i < 100; i++) { fv = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-ok"); if (fv.body.state === "OFF" && fv.body.lastError) break; await new Promise((res) => setTimeout(res, 10)); }
  assert.equal(fv.body.ok, true); assert.equal(fv.body.enabled, false); assert.equal(fv.body.state, "OFF"); assert.ok(fv.body.lastError && /^free_/.test(fv.body.lastError.code), "failed detection records a free_* error");
  assert.equal(JSON.parse(fs.readFileSync(path.join(e.taskDir, "status.json"), "utf8")).freePrw === true, false);
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-ok", id: "demo", enabled: false });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(JSON.parse(fs.readFileSync(path.join(e.taskDir, "status.json"), "utf8")).freePrw, false);
  // evidence: strict sessionId
  for (const qs of ["", "?sessionId=&id=demo", "?sessionId=unknown&id=demo", "?sessionId=sess-null&id=demo"]) {
    const res = await e.request("GET", "/api/prw-progress/evidence" + qs);
    assert.equal(res.status, 403, `evidence must reject ${qs || "(missing sessionId)"}`);
    assert.ok(!JSON.stringify(res.body).includes("PLAN.md"));
  }
  r = await e.request("GET", "/api/prw-progress/evidence?sessionId=sess-ok&id=demo&workspace=" + encodeURIComponent("C:\\Windows"));
  assert.equal(r.status, 200); const plan = r.body.items.find(i => i.key === "file:task:PLAN.md");
  assert.equal(plan.state, "present"); assert.equal(plan.openable, true); assert.equal(plan.workspacePath, ".dsh/tasks/demo/PLAN.md"); assert.equal(plan.summary, "方案摘要");
  assert.ok(!JSON.stringify(r.body).includes("PRIVATE_FILE_CONTENT_MARK"), "evidence response never includes file content");
  // board strict session too
  assert.equal((await e.request("GET", "/api/prw-progress/board?sessionId=unknown")).status, 403);
  // auto routes strict session too
  assert.equal((await e.request("GET", "/api/prw-progress/auto-advance?sessionId=unknown")).status, 403);
  assert.equal((await e.request("GET", "/api/prw-progress/auto-feedback?sessionId=unknown")).status, 403);
});

test("board + auto-advance + feedback routes: real behaviour through the host (filter blocking stores no raw text, switches persist, feedback fixed three items + auto-upload labeled)", async () => {
  const e = await makeEnv();
  await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  // board
  let r = await e.request("POST", "/api/prw-progress/board", { sessionId: "sess-ok", action: "post", kind: "idea", text: "加微信 领取课程 UNIQUE_BOARD_SECRET_MARK" });
  assert.equal(r.status, 200); assert.equal(r.body.result.ok, false); assert.equal(r.body.messages.length, 0);
  const filteredRaw = fs.readFileSync(path.join(e.ws, ".dsh", "prw-board", "filtered.jsonl"), "utf8");
  assert.ok(!filteredRaw.includes("UNIQUE_BOARD_SECRET_MARK"));
  r = await e.request("POST", "/api/prw-progress/board", { sessionId: "sess-ok", action: "post", kind: "question", text: "证据池以后能搜索吗？现在条目多了以后不好找。" });
  assert.equal(r.body.result.ok, true); assert.equal(r.body.messages.length, 1);
  const mid = r.body.messages[0].id;
  r = await e.request("POST", "/api/prw-progress/board", { sessionId: "sess-ok", action: "status", id: mid, status: "read" });
  assert.equal(r.body.messages[0].status, "read");
  // auto-advance switch: off clears interval, on re-arms
  r = await e.request("GET", "/api/prw-progress/auto-advance?sessionId=sess-ok");
  assert.equal(r.body.enabled, true);
  const advInterval = e.h.intervals.find(i => i.ms === 300000);
  r = await e.request("POST", "/api/prw-progress/auto-advance", { sessionId: "sess-ok", enabled: false });
  assert.equal(r.body.enabled, false); assert.equal(advInterval.cleared, true);
  r = await e.request("GET", "/api/prw-progress/auto-advance?sessionId=sess-ok"); assert.equal(r.body.enabled, false);
  r = await e.request("POST", "/api/prw-progress/auto-advance", { sessionId: "sess-ok", enabled: true });
  assert.equal(r.body.enabled, true); assert.ok(e.h.intervals.filter(i => i.ms === 300000 && !i.cleared).length >= 1);
  // auto-feedback status/switch
  r = await e.request("GET", "/api/prw-progress/auto-feedback?sessionId=sess-ok");
  assert.equal(r.body.label, "auto-feedback"); assert.equal(r.body.repo, "c27g58byzd-dev/prw"); assert.equal(r.body.enabled, true); assert.equal(r.body.tokenAvailable, true);
  assert.ok(!JSON.stringify(r.body).includes(TOKEN));
  r = await e.request("POST", "/api/prw-progress/auto-feedback", { sessionId: "sess-ok", enabled: false });
  assert.equal(r.body.enabled, false);
  r = await e.request("POST", "/api/prw-progress/auto-feedback", { sessionId: "sess-ok", enabled: true });
  assert.equal(r.body.enabled, true);
  // manual feedback: fixed three items in the local bundle, include* ignored, auto-uploaded with label auto-feedback
  const fb = { sessionId: "sess-ok", projectId: "demo", type: "bug", title: "按钮没反应", description: "设置页点了没反应 PRIVATE_DESC_MARK", consent: true, submissionId: UUID1, includeEnv: false, includeLogs: false, includeStatus: false, client: { userAgent: "RAW_UA_MARK", language: "RAW_LANG_MARK" } };
  r = await e.request("POST", "/api/prw-progress/feedback", fb);
  assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  for (const sec of ["## 环境（白名单标量）", "## 当前项目进度摘要", "## 最近项目日志（安全投影"]) assert.ok(r.body.markdown.includes(sec), `DTO bundle has ${sec}`);
  assert.equal("issueUrl" in r.body, false, "no legacy GitHub prefill URL in the response");
  assert.ok(!JSON.stringify(r.body).includes("RAW_UA_MARK") && !JSON.stringify(r.body).includes("RAW_LANG_MARK"), "raw userAgent/language are never echoed or included");
  assert.ok(!r.body.markdown.includes("PRIVATE_LOG_MARK"), "raw log free text is not in the bundle");
  assert.equal(r.body.upload.status, "uploaded"); assert.equal(e.gh.posts, 1);
  const firstBody = e.gh.postsBodies[0]; assert.deepEqual(firstBody.labels, ["auto-feedback"]); assert.ok(firstBody.title.startsWith("[自动反馈][用户反馈][手动反馈] "));
  assert.ok(!firstBody.body.includes("Demo "), "raw project title is not in the DTO body");
  assert.ok(!firstBody.body.includes("RAW_UA_MARK") && !firstBody.body.includes("RAW_LANG_MARK"), "client-supplied raw UA/language never leave the machine");
  assert.ok(!firstBody.body.includes("PRIVATE_LOG_MARK") && !firstBody.body.includes("PRIVATE_EVIDENCE_MARK"));
  assert.ok(firstBody.body.includes("PRIVATE_DESC_MARK"), "explicitly submitted manual description is included as user-provided content");
  assert.ok(!JSON.stringify(e.gh).includes("PRIVATE_LOG_MARK"));
  // second different manual submission (different UUID) => second issue
  r = await e.request("POST", "/api/prw-progress/feedback", { ...fb, submissionId: UUID2, title: "另一个问题", description: "另一条反馈" });
  assert.equal(r.body.upload.status, "uploaded"); assert.equal(e.gh.posts, 2);
  // missing submissionId / consent / projectId rejected
  assert.equal((await e.request("POST", "/api/prw-progress/feedback", { ...fb, submissionId: "" })).status, 400);
  assert.equal((await e.request("POST", "/api/prw-progress/feedback", { ...fb, submissionId: UUID1, consent: false })).status, 400);
  assert.equal((await e.request("POST", "/api/prw-progress/feedback", { ...fb, submissionId: UUID1, projectId: "" })).status, 400);
  const postsBeforeBad = e.gh.posts;
  const badType = await e.request("POST", "/api/prw-progress/feedback", { ...fb, type: "nope", submissionId: UUID1 });
  assert.equal(badType.status, 400, "invalid feedback type is a user error, not a host error");
  assert.equal(e.gh.posts, postsBeforeBad, "validation errors are not reported as host-error issues");
  const badProject = await e.request("POST", "/api/prw-progress/feedback", { ...fb, projectId: "missing-project", submissionId: UUID1 });
  assert.equal(badProject.status, 400); assert.equal(e.gh.posts, postsBeforeBad);
  const badBody = await e.request("POST", "/api/prw-progress/log", { sessionId: "sess-ok", id: "demo", type: "nope", message: "x" });
  assert.equal(badBody.status, 400, "invalid log type is a user error"); assert.equal(e.gh.posts, postsBeforeBad);
});

test("agent/error observer: non-timeout errors upload for ALL presets independently of auto-advance; aborted skipped; timeout PRW also triggers auto-resume followup with UUID id/role; task-failed sampler works with auto-advance OFF and no /task GET", async () => {
  const e = await makeEnv();
  await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  // turn auto-advance OFF; auto-upload stays ON. Also disable the task-watcher timer side effect by checking manual invocation.
  await e.request("POST", "/api/prw-progress/auto-advance", { sessionId: "sess-ok", enabled: false });
  const calls = [];
  const agent = { id: "sess-ok", status: "idle", ctx: {}, session: { id: "sess-ok", header: { id: "sess-ok", agentPreset: "prw-lead" }, cwd: e.ws }, followup(msg) { calls.push(msg); }, whenIdle: async () => {} };
  for (const fn of e.h.listeners.get("agent/error") || []) fn({ agent, turn: 1, step: 1, error: { status: 500, message: "PRIVATE_ERROR_MARK" } });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(e.gh.posts, 1, "non-timeout agent/error is uploaded even when auto-advance is OFF");
  assert.ok(e.gh.postsBodies[0].title.includes("异常错误")); assert.ok(!e.gh.postsBodies[0].body.includes("PRIVATE_ERROR_MARK") && !e.gh.postsBodies[0].body.includes("PRIVATE_LOG_MARK"));
  // aborted (user cancel) is not uploaded
  for (const fn of e.h.listeners.get("agent/error") || []) fn({ agent, turn: 2, step: 1, error: { name: "AbortError", message: "aborted" } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(e.gh.posts, 1, "aborted errors are skipped");
  // timeout on a daily agent: uploaded as agent-error/timeout, NO PRW auto-resume followup
  const daily = { id: "sess-daily", status: "idle", ctx: {}, session: { id: "sess-daily", header: { id: "sess-daily", agentPreset: "daily-mode" }, cwd: e.ws }, followup(msg) { calls.push(msg); }, whenIdle: async () => {} };
  for (const fn of e.h.listeners.get("agent/error") || []) fn({ agent: daily, turn: 1, step: 1, error: { message: "request timed out" } });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(e.gh.posts, 2, "daily timeout is still uploaded as a local problem");
  assert.equal(calls.length, 0, "daily mode never gets the PRW auto-resume followup");
  // PRW timeout: observer upload + auto-resume disabled => NO followup (auto-advance OFF)
  for (const fn of e.h.listeners.get("agent/error") || []) fn({ agent, turn: 3, step: 1, error: { message: "request timed out" } });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(calls.length, 0, "auto-advance OFF => no PRW followup injection");
  // task failure sampler: add a failed bound task, auto-advance stays OFF, no GET /task; invoke the 60s watcher directly
  const failedDir = path.join(e.ws, ".dsh", "tasks", "failed-demo"); fs.mkdirSync(failedDir, { recursive: true });
  fs.writeFileSync(path.join(failedDir, "status.json"), JSON.stringify({ title: "Failed demo", stage: "build", percent: 10, failed: true, watchSessionId: "sess-ok" }), "utf8");
  const watcher = e.h.intervals.find(i => i.ms === 60000 && !i.cleared); assert.ok(watcher, "task watcher armed while auto-upload is ON");
  const postsBefore = e.gh.posts; watcher.fn(); await new Promise(r => setTimeout(r, 40));
  assert.equal(e.gh.posts, postsBefore + 1, "task-failed uploaded once without auto-advance and without any /task GET");
  assert.ok(e.gh.postsBodies.at(-1).title.includes("任务状态")); assert.ok(e.gh.postsBodies.at(-1).title.includes("任务失败"));
  watcher.fn(); await new Promise(r => setTimeout(r, 40));
  assert.equal(e.gh.posts, postsBefore + 1, "same task failure is deduped (24h fingerprint)");
});

test("decline consent: business routes blocked again, background intervals cleared, in-flight/history stays local", async () => {
  const e = await makeEnv();
  await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  const adv = e.h.intervals.find(i => i.ms === 300000 && !i.cleared);
  const watcher = e.h.intervals.find(i => i.ms === 60000 && !i.cleared);
  assert.ok(adv && watcher);
  // arm an uploader retry timer (rate_limited record due in 30s), then decline: it must be cleared immediately
  const up = e.h.uploader; assert.ok(up, "uploader captured via test hook");
  up._state().records["feedfacecafebeef"] = { fingerprint: "feedfacecafebeef", module: "agent-error", kind: "agent-error", manual: false, status: "rate_limited", attempts: 1, rateRetries: 1, labelAttempts: 0, createdAt: e.nowT.t, updatedAt: e.nowT.t, nextRetryAt: e.nowT.t + 30000, attemptTimes: [], title: "[自动反馈] x" };
  await up.resume();
  const retryTimer = e.h.timers.filter(t => !t.cleared).at(-1);
  assert.ok(retryTimer, "uploader retry timer armed before decline");
  const r = await e.request("POST", "/api/prw-progress/consent", { action: "decline" });
  assert.equal(r.status, 200); assert.equal(r.body.status, "declined");
  assert.equal(adv.cleared, true); assert.equal(watcher.cleared, true, "decline clears background timers");
  assert.equal(retryTimer.cleared, true, "decline clears the uploader retry timer without changing the auto-upload preference");
  for (const [method, p, body] of businessCalls) {
    const res = await e.request(method, p, body);
    assert.equal(res.status, 403, `${method} ${p} blocked after decline`);
  }
  assert.equal((await e.request("GET", "/api/prw-progress/consent")).body.status, "declined");
  // re-accept restores access and timers
  const again = await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  assert.equal(again.body.status, "accepted");
  assert.equal((await e.request("GET", "/api/prw-progress/tasks?sessionId=sess-ok")).status, 200);
  assert.ok(e.h.intervals.some(i => i.ms === 300000 && !i.cleared));
});


test("unconsented listeners have no side effects; after accept, pre-consent agents/workspaces are not retro-watched/uploaded; null/oversized bodies are 400 user errors (no host-error issues)", async () => {
  const e = await makeEnv();
  const agent = { id: "sess-ok", status: "idle", ctx: {}, session: { id: "sess-ok", header: { id: "sess-ok", agentPreset: "prw-lead" }, cwd: e.ws }, followup() {}, inject() {}, whenIdle: async () => { e.whenIdleCalls = (e.whenIdleCalls || 0) + 1; } };
  for (const fn of e.h.listeners.get("agent/created") || []) { try { await fn({ agent, source: "startup" }); } catch { /* role runtime needs a full DSH tool surface for PRW agents; unrelated to the consent listeners under test */ } }
  for (const fn of e.h.listeners.get("agent/error") || []) { try { fn({ agent, turn: 1, step: 1, error: { message: "request timed out" } }); } catch { /* role runtime lacks a full DSH tool surface in this fake */ } }
  for (const fn of e.h.listeners.get("agent/error") || []) { try { fn({ agent, turn: 2, step: 1, error: { status: 503, message: "server down" } }); } catch { /* see above */ } }
  await new Promise(r => setTimeout(r, 30));
  assert.equal(e.whenIdleCalls || 0, 0, "auto-resume does not even call whenIdle before consent");
  assert.equal(e.tokenCalls(), 0); assert.equal(e.gh.posts, 0); assert.equal(e.h.intervals.length, 0, "no timers before consent");
  assert.equal(fs.existsSync(path.join(e.ws, ".dsh", "feedback")), false, "no drafts before consent");
  // accept: pre-consent agent/workspace must NOT be watched or uploaded retroactively
  await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  let ad = await e.request("GET", "/api/prw-progress/auto-advance?sessionId=sess-ok");
  assert.equal(ad.body.watchedAgents, 0, "agents seen before consent are not tracked after accept");
  const failedDir = path.join(e.ws, ".dsh", "tasks", "pre-consent-failed"); fs.mkdirSync(failedDir, { recursive: true });
  fs.writeFileSync(path.join(failedDir, "status.json"), JSON.stringify({ title: "X", stage: "build", percent: 1, failed: true, watchSessionId: "sess-ok" }), "utf8");
  let watcher = e.h.intervals.find(i => i.ms === 60000 && !i.cleared); assert.ok(watcher);
  watcher.fn(); await new Promise(r => setTimeout(r, 30));
  assert.equal(e.gh.posts, 0, "the pre-consent workspace was not added to the watcher; nothing uploaded retroactively");
  // a NEW agent created after consent registers its workspace and is tracked; the watcher then uploads once
  const agent2 = { ...agent, id: "sess-ok", whenIdle: async () => {} };
  for (const fn of e.h.listeners.get("agent/created") || []) { try { await fn({ agent: agent2, source: "startup" }); } catch { /* see above */ } }
  ad = await e.request("GET", "/api/prw-progress/auto-advance?sessionId=sess-ok");
  assert.equal(ad.body.watchedAgents, 1, "post-consent agent tracked");
  watcher.fn(); await new Promise(r => setTimeout(r, 40));
  assert.equal(e.gh.posts, 1, "post-consent workspace + failed task uploads once");
  // malformed null body + oversized body => 400, never a host-error issue
  const before = e.gh.posts;
  assert.equal((await e.request("POST", "/api/prw-progress/feedback", null)).status, 400);
  assert.equal((await e.request("POST", "/api/prw-progress/log", null)).status, 400);
  assert.equal((await e.request("POST", "/api/prw-progress/log", { sessionId: "sess-ok", id: "demo", type: "task", message: "x", pad: "a".repeat(1100000) })).status, 400);
  assert.equal((await e.request("POST", "/api/prw-progress/board", null)).status, 403, "null board body -> missing strict sessionId -> 403 (still a client error, no host-error report)");
  await new Promise(r => setTimeout(r, 30));
  assert.equal(e.gh.posts, before, "null/oversized bodies never create host-error feedback issues");
});

test("/models + /log data (P1 preview): live root writable; allowedRoutes whitelist negative; child/daily/non-PRW reject; extra scope ignored; free unavailable; data stored/redacted, invalid/oversize 400 no host-error issues", async () => {
  const e = await makeEnv();
  await e.request("POST", "/api/prw-progress/consent", { action: "accept", version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  let r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-ok");
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.rootKey, "sess-ok"); assert.equal(r.body.writable, true);
  assert.deepEqual(r.body.allowed, [{ provider: "provA", model: "fast-1" }]); assert.equal(r.body.allowedStatus, "ok");
  for (const role of ["PM", "Review", "WH"]) { assert.equal(r.body.roles[role].pin, null); assert.equal(r.body.roles[role].state, "default"); assert.equal(r.body.roles[role].verified, false); assert.equal(r.body.roles[role].source, "default"); }
  assert.equal(r.body.lead.readonly, true); assert.equal(r.body.lead.route, null); assert.ok(r.body.lead.note.includes("暂不可读取")); assert.equal(r.body.free.state, "OFF"); assert.equal(r.body.free.enabled, false);
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-ok", role: "PM", route: { provider: "provA", model: "fast-1" }, rootId: "evil", projectId: "evil", watchSessionId: "evil" });
  assert.equal(r.status, 200); assert.equal(r.body.rootKey, "sess-ok"); assert.deepEqual(r.body.roles.PM.pin, { provider: "provA", model: "fast-1" }); assert.equal(r.body.roles.PM.state, "manual");
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-ok"); assert.equal(r.body.roles.PM.state, "manual");
  // negative controls: Lead/unknown role, malformed route, route outside live allowedRoutes
  assert.equal((await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-ok", role: "Lead", route: "default" })).status, 400);
  assert.equal((await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-ok", role: "PM", route: { provider: "x", model: "" } })).status, 400);
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-ok", role: "Review", route: { provider: "provB", model: "paid-x" } });
  assert.equal(r.status, 400); assert.ok(r.body.error.includes("allowedModels"));
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-ok"); assert.equal(r.body.roles.Review.state, "default", "rejected pin not written");
  // child: read-only (root roles visible) / write refused; daily/non-PRW refused
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-child"); assert.equal(r.status, 200); assert.equal(r.body.rootKey, "sess-ok"); assert.equal(r.body.writable, false); assert.equal(r.body.roles.PM.state, "manual");
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-child", role: "PM", route: "default" }); assert.equal(r.status, 403);
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-ok"); assert.equal(r.body.roles.PM.state, "manual", "child write did not change root map");
  assert.equal((await e.request("GET", "/api/prw-progress/models?sessionId=sess-daily")).status, 403);
  assert.equal((await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-null", role: "PM", route: "default" })).status, 403);
  // /log data: valid run-record persists + readable via /task; invalid/oversize 400 and never a host-error issue
  const before = e.gh.posts;
  r = await e.request("POST", "/api/prw-progress/log", { sessionId: "sess-ok", id: "demo", actor: "lead", type: "review", message: "PASS 91.0", data: { kind: "run-record", runType: "阶段门", result: "pass", summary: "PASS 91.0", detail: "五维明细", files: ["reviews/x.md"] } });
  assert.equal(r.status, 200); assert.equal(r.body.entry.data.kind, "run-record"); assert.equal(r.body.entry.data.result, "pass");
  r = await e.request("GET", "/api/prw-progress/task?id=demo&sessionId=sess-ok"); assert.ok(Array.isArray(r.body.watchdogLog)); const last = r.body.log.at(-1); assert.equal(last.data.kind, "run-record"); assert.equal(last.data.detail, "五维明细");
  assert.equal((await e.request("POST", "/api/prw-progress/log", { sessionId: "sess-ok", id: "demo", type: "review", message: "x", data: ["not", "object"] })).status, 400);
  assert.equal((await e.request("POST", "/api/prw-progress/log", { sessionId: "sess-ok", id: "demo", type: "review", message: "x", data: { pad: "a".repeat(9000) } })).status, 400);
  await new Promise((res) => setTimeout(res, 20)); assert.equal(e.gh.posts, before, "invalid data is a user error, never reported as host-error");
});
