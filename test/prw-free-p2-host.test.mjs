// P2 Host API integration (fake webServer/ctx, injected fake detector; no real network).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";
import { acceptConsent } from "../lib/prw-consent.mjs";
import { resetSharedModelSelection } from "../lib/prw-model-selection.mjs";

const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 8) { for (let i = 0; i < n; i++) await tick(); }
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

async function makeEnv({ detector, allowed = [{ provider: "prov", model: "free-1" }, { provider: "prov", model: "paid-1" }] } = {}) {
  resetSharedModelSelection();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-free-host-"));
  const ws = path.join(root, "ws"); const taskDir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, "status.json"), JSON.stringify({ title: "Demo", stage: "build", percent: 30, freePrw: true, watchSessionId: "sess-root" }), "utf8");
  const prwHome = path.join(root, "prw-home"); fs.mkdirSync(prwHome, { recursive: true });
  acceptConsent({ stateDir: prwHome, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true, now: new Date() });
  const routes = new Map(); const listeners = new Map(); const intervals = [];
  const rootAgent = { id: "sess-root", model: { current: () => ({ provider: "prov", model: "lead-paid" }) }, session: { header: { id: "sess-root", agentPreset: "prw-lead" } } };
  const childAgent = { id: "sess-child", parentSession: "sess-root", session: { header: { id: "sess-child", parentSession: "sess-root", agentPreset: "prw-lead" } } };
  const dailyAgent = { id: "sess-daily", session: { header: { id: "sess-daily", agentPreset: "daily-mode" } } };
  const agents = new Map([["sess-root", rootAgent], ["sess-child", childAgent], ["sess-daily", dailyAgent]]);
  const webServer = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path); } };
  const services = {
    webServer, sessions: { get: (id) => (["sess-root", "sess-child", "sess-daily"].includes(id) ? { id } : undefined) },
    workingDirectory: { get: (s) => (s && s.id !== "sess-daily" && s.id ? ws : null), defaultDirectory: null },
    agents: { get: (id) => agents.get(id) }, subagents: { rootOf: (a) => (a === childAgent ? rootAgent : a) },
    subagentModelSelection: { allowedRoutes: () => allowed.map(x => ({ ...x })) },
  };
  const hostCtx = { webServer, get(n) { return services[n]; }, effect() {} };
  const ctx = {
    logger: { info() {}, warn() {} }, on(e, f) { const l = listeners.get(e) ?? []; l.push(f); listeners.set(e, l); return () => {}; }, effect() {}, inject(_d, cb) { cb(hostCtx); return () => {}; }, get(n) { return services[n]; },
  };
  const { apply } = await import("../index.js");
  apply(ctx, {
    prwHome, now: () => 1700000000000, fetchImpl: async () => { throw new Error("host tests must not hit the real network"); },
    tokenProvider: () => ({ token: "unused", source: "test" }), setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; intervals.push(t); return t; }, clearIntervalFn: (t) => { if (t) t.cleared = true; },
    setTimeoutFn: () => ({ unref() {} }), clearTimeoutFn: () => {}, taskScanIntervalMs: 60000, requestTimeoutMs: 1000, snapshotDir: path.join(root, "snapshots"), fastWatchIntervalMs: 299000,
    freeDetector: detector ?? { async fullDetect() { return { verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} }; }, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, async verifyPinnedRoute(o) { return { ok: true, roles: [o.role], provider: o.provider, model: o.model }; } },
  });
  async function request(method, pathWithQuery, body) {
    const u = new URL(pathWithQuery, "http://127.0.0.1"); const handler = routes.get(u.pathname); assert.ok(handler, `route ${u.pathname}`);
    const req = { method, url: pathWithQuery, headers: {}, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); } };
    const res = { status: 0, body: null, writeHead(s) { this.status = s; }, end(s) { if (s) this.body = JSON.parse(s); } };
    await handler(req, res); return { status: res.status, body: res.body };
  }
  const statusFree = () => JSON.parse(fs.readFileSync(path.join(taskDir, "status.json"), "utf8")).freePrw;
  return { root, ws, taskDir, request, statusFree, intervals };
}

test("free-prw API: stale status flag gives no plan; enable -> DETECTING_FULL clears stale flag -> success FREE_SILENT writes true; child/daily/unknown refused; extra scope fields ignored", async () => {
  const d = deferred();
  const e = await makeEnv({ detector: { fullDetect: () => d.promise, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, async verifyPinnedRoute() { return { ok: false }; } } });
  let r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.status, 200); assert.equal(r.body.state, "OFF"); assert.equal(r.body.enabled, false); assert.equal(r.body.verifiedRoutes.length, 0);
  assert.equal(r.body.roles.PM.verified, false);
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-child", id: "demo", enabled: true }); assert.equal(r.status, 403);
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-daily", id: "demo", enabled: true }); assert.equal(r.status, 403);
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "unknown", id: "demo", enabled: true }); assert.equal(r.status, 403);
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", enabled: true, rootId: "evil", projectId: "evil", watchSessionId: "evil" });
  assert.equal(r.status, 200); assert.equal(r.body.state, "DETECTING_FULL"); assert.equal(e.statusFree(), false, "stale true flag cleared while unverified");
  assert.equal(r.body.rootKey, "sess-root");
  d.resolve({ verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} });
  await flush();
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.body.state, "FREE_SILENT"); assert.equal(r.body.enabled, true); assert.equal(r.body.roles.PM.verified, true); assert.equal(e.statusFree(), true);
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-child");
  assert.equal(r.status, 200); assert.equal(r.body.rootKey, "sess-root"); assert.equal(r.body.writable, false);
  // GET /models embeds free view + lead actual route (observer read-only), old fields stay compatible
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-root");
  assert.equal(r.status, 200); assert.equal(r.body.free.state, "FREE_SILENT"); assert.equal(r.body.roles.PM.verified, true); assert.equal(r.body.roles.PM.state, "default");
  assert.equal(r.body.lead.readonly, true); assert.equal(r.body.lead.route?.model, "lead-paid");
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", enabled: false });
  assert.equal(r.body.state, "OFF"); assert.equal(e.statusFree(), false);
});

test("free-prw API: cancel during full detection aborts and late completion cannot flip back to FREE_SILENT or write status true", async () => {
  const d = deferred();
  const e = await makeEnv({ detector: { fullDetect: () => d.promise, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, async verifyPinnedRoute() { return { ok: false }; } } });
  let r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", enabled: true });
  assert.equal(r.body.state, "DETECTING_FULL");
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", action: "cancel" });
  assert.equal(r.status, 200); assert.equal(r.body.state, "OFF"); assert.equal(e.statusFree(), false);
  d.resolve({ verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} });
  await flush();
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.body.state, "OFF"); assert.equal(r.body.enabled, false); assert.equal(r.body.verifiedRoutes.length, 0); assert.equal(e.statusFree(), false);
});

test("free-prw API: model pin change triggers state transition; explicit revalidate endpoint runs targeted full verification (single-flight) and returns to FREE_SILENT", async () => {
  const d = deferred();
  let verifyMode = "deferred";
  const e = await makeEnv({ detector: { async fullDetect() { return { verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} }; }, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, verifyPinnedRoute(o) { return verifyMode === "deferred" ? d.promise : Promise.resolve({ ok: true, roles: [o.role], provider: o.provider, model: o.model }); } } });
  await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", enabled: true }); await flush();
  let r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", role: "Review", route: { provider: "prov", model: "paid-1" } });
  assert.equal(r.status, 200); assert.equal(r.body.roles.Review.state, "manual"); assert.equal(r.body.free.state, "DEGRADED_FAST_WATCH");
  assert.equal(e.intervals.some(t => t.ms === 299000 && !t.cleared), true, "300s fast-watch armed");
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", action: "revalidate", role: "Review" });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.state, "VERIFYING_RECOVERY");
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-root", id: "demo", action: "revalidate", role: "Review" });
  assert.equal(r.body.ok, false); assert.equal(r.body.code, "free_verify_in_progress");
  verifyMode = "ok";
  d.resolve({ ok: true, roles: ["Review"], provider: "prov", model: "paid-1" });
  await flush();
  r = await e.request("GET", "/api/prw-progress/free-prw?sessionId=sess-root");
  assert.equal(r.body.state, "FREE_SILENT"); assert.equal(r.body.roles.Review.verified, true);
  assert.equal(r.body.roles.Review.pin.model, "paid-1");
  assert.equal(e.intervals.filter(t => t.ms === 299000 && !t.cleared).length, 0, "timer stopped after recovery");
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-daily", id: "demo", action: "disable" }); assert.equal(r.status, 403);
});
