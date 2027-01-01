// Roundtable seats Host API integration (fake webServer/ctx, temp workspace, no network).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";
import { acceptConsent } from "../lib/prw-consent.mjs";
import { resetSharedModelSelection } from "../lib/prw-model-selection.mjs";
import { DEFAULT_SEAT_IDS } from "../lib/prw-roundtable-seats.mjs";

async function makeEnv({ consent = true, allowed = [{ provider: "prov", model: "free-1" }, { provider: "prov", model: "paid-1" }] } = {}) {
  resetSharedModelSelection();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-rt-host-"));
  const ws = path.join(root, "ws"); const taskDir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(taskDir, { recursive: true });
  const statusRaw = JSON.stringify({ title: "CONFIDENTIAL-PROJECT-TITLE", stage: "build", percent: 30, watchSessionId: "sess-root" });
  fs.writeFileSync(path.join(taskDir, "status.json"), statusRaw, "utf8");
  const prwHome = path.join(root, "prw-home"); fs.mkdirSync(prwHome, { recursive: true });
  if (consent) acceptConsent({ stateDir: prwHome, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true, now: new Date() });
  const routes = new Map(); const listeners = new Map(); const intervals = [];
  const rootAgent = { id: "sess-root", model: { current: () => ({ provider: "prov", model: "lead-paid" }) }, session: { header: { id: "sess-root", agentPreset: "prw-lead" } } };
  const childAgent = { id: "sess-child", parentSession: "sess-root", session: { header: { id: "sess-child", parentSession: "sess-root", agentPreset: "prw-lead" } } };
  const dailyAgent = { id: "sess-daily", session: { header: { id: "sess-daily", agentPreset: "daily-mode" } } };
  const otherAgent = { id: "sess-other", session: { header: { id: "sess-other", agentPreset: "some-other-preset" } } };
  const agents = new Map([["sess-root", rootAgent], ["sess-child", childAgent], ["sess-daily", dailyAgent], ["sess-other", otherAgent]]);
  const webServer = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path); } };
  const services = {
    webServer, sessions: { get: (id) => (agents.has(id) ? { id } : undefined) },
    workingDirectory: { get: (s) => (s && s.id && s.id !== "sess-daily" && s.id !== "sess-other" ? ws : null), defaultDirectory: null },
    agents: { get: (id) => agents.get(id) }, subagents: { rootOf: (a) => (a === childAgent ? rootAgent : a) },
    subagentModelSelection: { allowedRoutes: () => allowed.map((x) => ({ ...x })) },
  };
  const hostCtx = { webServer, get(n) { return services[n]; }, effect() {} };
  const ctx = {
    logger: { info() {}, warn() {} }, on(e, f) { const l = listeners.get(e) ?? []; l.push(f); listeners.set(e, l); return () => {}; }, effect() {}, inject(_d, cb) { cb(hostCtx); return () => {}; }, get(n) { return services[n]; },
  };
  const { apply } = await import("../index.js");
  apply(ctx, {
    prwHome, now: () => 1700000000000, fetchImpl: async () => { throw new Error("host tests must not hit the real network"); },
    tokenProvider: () => ({ token: "unused", source: "test" }), setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {} }; intervals.push(t); return t; }, clearIntervalFn: () => {},
    setTimeoutFn: () => ({ unref() {} }), clearTimeoutFn: () => {}, taskScanIntervalMs: 60000, requestTimeoutMs: 1000, snapshotDir: path.join(root, "snapshots"), fastWatchIntervalMs: 299000,
    freeDetector: {
      async fullDetect() { return { verified: [{ provider: "prov", model: "free-1", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: {} }; },
      async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; },
      async verifyPinnedRoute(o) { return { ok: true, roles: [o.role], provider: o.provider, model: o.model }; },
    },
  });
  async function request(method, pathWithQuery, body) {
    const u = new URL(pathWithQuery, "http://127.0.0.1"); const handler = routes.get(u.pathname); assert.ok(handler, `route ${u.pathname}`);
    const req = { method, url: pathWithQuery, headers: {}, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); } };
    const res = { status: 0, body: null, writeHead(s) { this.status = s; }, end(s) { if (s) this.body = JSON.parse(s); } };
    await handler(req, res); return { status: res.status, body: res.body };
  }
  const seatsFile = path.join(taskDir, "roundtable", "seats.json");
  const seats = (sessionId = "sess-root", id = "demo") => request("GET", "/api/prw-progress/roundtable-seats?sessionId=" + encodeURIComponent(sessionId) + "&id=" + encodeURIComponent(id));
  const act = (body) => request("POST", "/api/prw-progress/roundtable-seats", { sessionId: "sess-root", id: "demo", ...body });
  return { root, ws, taskDir, statusRaw, seatsFile, request, seats, act, intervals };
}

test("GET seats: live PRW root reads defaults (6 fixed, host Lead, limits, missing config/roundtable) without leaking task content", async () => {
  const e = await makeEnv();
  const r = await e.seats();
  assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  assert.equal(r.body.id, "demo"); assert.equal(r.body.rootKey, "sess-root"); assert.equal(r.body.writable, true);
  assert.equal(r.body.host.name, "Lead"); assert.equal(r.body.host.role, "Host");
  assert.equal(r.body.schemaVersion, 1); assert.equal(r.body.status, "missing"); assert.equal(r.body.error, null);
  assert.deepEqual(r.body.seats.map((s) => s.name), ["Proposal seat", "Safety", "User perspective", "Challenge seat", "Task-split seat", "Cost"], "Host API returns English canonical default seats");
  for (const s of r.body.seats) {
    assert.equal(s.kind, "default"); assert.equal(s.fixed, true); assert.equal(s.enabled, true); assert.equal(s.removable, false); assert.equal(s.toggleable, false);
    assert.ok(s.angle && s.desc && s.prompt);
  }
  assert.deepEqual(r.body.counts, { default: 6, customTotal: 0, customEnabled: 0, active: 6 });
  assert.deepEqual(r.body.activeSeatIds, [...DEFAULT_SEAT_IDS]);
  assert.deepEqual(r.body.limits, { maxCustom: 12, nameMax: 30, angleMax: 80, promptMax: 600 });
  assert.equal(r.body.roundtable.status, "missing"); assert.equal(r.body.roundtable.current, null); assert.deepEqual(r.body.roundtable.frozenRounds, []);
  assert.ok(!JSON.stringify(r.body).includes("CONFIDENTIAL-PROJECT-TITLE"), "task status body is not echoed");
  assert.ok(!/token|password|secret/i.test(JSON.stringify(r.body)), "no credential-like fields in the seats view");
  assert.equal(fs.existsSync(e.seatsFile), false, "GET creates no file");
});

test("POST add/toggle/remove: whitelisted fields, atomic persistence, real view refresh; extra scope fields ignored; status.json untouched", async () => {
  const e = await makeEnv();
  // add with extra scope/unknown fields: only documented fields are read
  let r = await e.act({ action: "add", name: " 法务 ", angle: " 合规边界 ", prompt: "", rootId: "evil", projectId: "evil", watchSessionId: "evil", workspace: "C:/evil", scope: "admin", id2: "x" });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  assert.equal(r.body.status, "ok"); assert.equal(r.body.revision, 1);
  assert.equal(r.body.seats.length, 7); assert.equal(r.body.counts.customTotal, 1); assert.equal(r.body.counts.active, 7);
  const custom = r.body.seats.find((s) => s.kind === "custom");
  assert.match(custom.id, /^custom-[0-9a-f]{8}$/); assert.equal(custom.name, "法务"); assert.equal(custom.angle, "合规边界");
  assert.equal(custom.fixed, false); assert.equal(custom.toggleable, true); assert.equal(custom.removable, true); assert.equal(custom.enabled, true);
  assert.ok(custom.prompt.startsWith("From this seat's perspective (法务: 合规边界)"));
  assert.ok(custom.prompt.includes("do not trade off other seats") && custom.prompt.includes("non-reducible evidence as required by the Cost seat"));
  assert.equal(custom.desc, "Custom seat · angle: 合规边界");
  assert.equal(r.body.rootKey, "sess-root");
  const disk = JSON.parse(fs.readFileSync(e.seatsFile, "utf8"));
  assert.equal(disk.schemaVersion, 1); assert.equal(disk.revision, 1); assert.equal(disk.custom.length, 1); assert.equal(disk.custom[0].name, "法务");
  assert.ok(!("host" in disk) && !("custom0" in disk), "defaults/host are never persisted");
  assert.deepEqual(fs.readdirSync(path.join(e.taskDir, "roundtable")), ["seats.json"], "no temp files left behind");
  assert.equal(fs.readFileSync(path.join(e.taskDir, "status.json"), "utf8"), e.statusRaw, "status.json untouched");
  // GET reflects persisted state
  r = await e.seats();
  assert.equal(r.body.status, "ok"); assert.equal(r.body.revision, 1); assert.equal(r.body.seats.length, 7); assert.equal(r.body.seats[5].name, "法务");
  // second custom with explicit prompt
  r = await e.act({ action: "add", name: "运维", angle: "可运维性", prompt: "关注部署与回滚" });
  assert.equal(r.status, 200); assert.equal(r.body.counts.customTotal, 2); assert.equal(r.body.counts.active, 8);
  const ops = r.body.seats.find((s) => s.name === "运维"); assert.equal(ops.prompt, "关注部署与回滚");
  // toggle off (disabled custom stays in list, not active next round)
  r = await e.act({ action: "toggle", seatId: ops.id, enabled: false });
  assert.equal(r.status, 200); assert.equal(r.body.counts.customEnabled, 1); assert.equal(r.body.counts.active, 7);
  assert.equal(r.body.seats.find((s) => s.id === ops.id).enabled, false);
  assert.deepEqual(r.body.activeSeatIds, ["proposal", "safety", "user", "challenge", "split", custom.id, "cost"]);
  // toggle on again
  r = await e.act({ action: "toggle", seatId: ops.id, enabled: true });
  assert.equal(r.body.counts.active, 8);
  // remove first custom
  r = await e.act({ action: "remove", seatId: custom.id });
  assert.equal(r.status, 200); assert.deepEqual(r.body.seats.filter((s) => s.kind === "custom").map((s) => s.name), ["运维"]);
  assert.equal(r.body.counts.customTotal, 1);
  const disk2 = JSON.parse(fs.readFileSync(e.seatsFile, "utf8")); assert.equal(disk2.custom.length, 1); assert.equal(disk2.revision, 5);
});

test("POST validation: duplicate/empty/too long/control chars/fixed/not-found/update/limit codes; default 6 can never be toggled or removed", async () => {
  const e = await makeEnv();
  let r = await e.act({ action: "add", name: "法务", angle: "合规" });
  const legal = r.body.seats.find((s) => s.name === "法务").id;
  // duplicate names (existing custom, disabled custom, default name, reserved host name)
  for (const name of ["法务", "Safety", "主持人", "Lead", " lead "]) {
    r = await e.act({ action: "add", name, angle: "x" });
    assert.equal(r.status, 409, name); assert.equal(r.body.ok, false); assert.equal(r.body.code, "roundtable_seat_name_taken");
    assert.ok(typeof r.body.error === "string" && r.body.error.length > 0);
  }
  r = await e.act({ action: "toggle", seatId: legal, enabled: false });
  r = await e.act({ action: "add", name: "法务", angle: "x" });
  assert.equal(r.status, 409, "disabled custom name is still taken");
  // invalid fields
  for (const bad of [{ action: "add", name: "", angle: "x" }, { action: "add", name: "  ", angle: "x" }, { action: "add", name: "x", angle: "" }, { action: "add", name: "x".repeat(31), angle: "x" }, { action: "add", name: "x", angle: "y".repeat(81) }, { action: "add", name: "x", angle: "y", prompt: "z".repeat(601) }, { action: "add", name: "x\u0000", angle: "y" }, { action: "add", name: "x", angle: "y", prompt: "a\u0000b" }]) {
    r = await e.act(bad); assert.equal(r.status, 400); assert.equal(r.body.code, "roundtable_seat_invalid");
  }
  // default seats fixed: toggle / remove / update all rejected without touching the file
  const rawBefore = fs.readFileSync(e.seatsFile, "utf8");
  for (const id of DEFAULT_SEAT_IDS) {
    r = await e.act({ action: "toggle", seatId: id, enabled: false });
    assert.equal(r.status, 400); assert.equal(r.body.code, "roundtable_seat_fixed");
    r = await e.act({ action: "remove", seatId: id });
    assert.equal(r.status, 400); assert.equal(r.body.code, "roundtable_seat_fixed");
  }
  assert.equal(fs.readFileSync(e.seatsFile, "utf8"), rawBefore, "rejected default-seat actions leave file untouched");
  // update is out of scope => action invalid; unknown action too
  r = await e.act({ action: "update", seatId: legal, name: "改名" });
  assert.equal(r.status, 400); assert.equal(r.body.code, "roundtable_seat_action_invalid");
  r = await e.act({ action: "rename", seatId: legal });
  assert.equal(r.status, 400); assert.equal(r.body.code, "roundtable_seat_action_invalid");
  r = await e.act({ action: "remove", seatId: "custom-deadbeef" });
  assert.equal(r.status, 404); assert.equal(r.body.code, "roundtable_seat_not_found");
  r = await e.act({ action: "toggle", seatId: "custom-deadbeef", enabled: true });
  assert.equal(r.status, 404); assert.equal(r.body.code, "roundtable_seat_not_found");
  r = await e.act({ action: "toggle", seatId: legal, enabled: "yes" });
  assert.equal(r.status, 400); assert.equal(r.body.code, "roundtable_seat_invalid");
  // limit: 12 custom seats max
  for (let i = 0; i < 11; i++) { r = await e.act({ action: "add", name: "席" + i, angle: "角度" + i }); assert.equal(r.status, 200, "add " + i); }
  assert.equal(r.body.counts.customTotal, 12);
  r = await e.act({ action: "add", name: "第13席", angle: "x" });
  assert.equal(r.status, 409); assert.equal(r.body.code, "roundtable_seats_limit");
});

test("scope matrix: child read-only GET (writable:false), child/daily/non-PRW/unknown POST or GET refused 403; nonexistent task 404; consent gate blocks reads/writes", async () => {
  const e = await makeEnv();
  let r = await e.act({ action: "add", name: "法务", angle: "合规" });
  assert.equal(r.status, 200);
  const before = fs.readFileSync(e.seatsFile, "utf8");
  // child GET: allowed, read-only, shares the root key
  r = await e.seats("sess-child");
  assert.equal(r.status, 200); assert.equal(r.body.writable, false); assert.equal(r.body.rootKey, "sess-root"); assert.equal(r.body.seats.length, 7);
  // child POST: 403, never writes
  r = await e.request("POST", "/api/prw-progress/roundtable-seats", { sessionId: "sess-child", id: "demo", action: "add", name: "越权", angle: "x" });
  assert.equal(r.status, 403); assert.equal(r.body.code, "roundtable_seats_scope_unavailable"); assert.equal(fs.readFileSync(e.seatsFile, "utf8"), before);
  // daily / non-PRW root / unknown / empty session: GET and POST refused
  for (const sid of ["sess-daily", "sess-other", "unknown-session", ""]) {
    r = await e.seats(sid); assert.equal(r.status, 403, "GET " + sid); assert.equal(r.body.code, "roundtable_seats_scope_unavailable");
    r = await e.request("POST", "/api/prw-progress/roundtable-seats", { sessionId: sid, id: "demo", action: "add", name: "越权" + sid, angle: "x" });
    assert.equal(r.status, 403, "POST " + sid); assert.equal(r.body.code, "roundtable_seats_scope_unavailable");
  }
  assert.equal(fs.readFileSync(e.seatsFile, "utf8"), before, "refused sessions never write");
  // extra query scope fields on GET are ignored (still reads the real session workspace/task)
  r = await e.request("GET", "/api/prw-progress/roundtable-seats?sessionId=sess-root&id=demo&rootId=evil&projectId=other&watchSessionId=evil&workspace=C:%2Fevil");
  assert.equal(r.status, 200); assert.equal(r.body.id, "demo"); assert.equal(r.body.rootKey, "sess-root"); assert.equal(r.body.seats.length, 7);
  // unknown task / invalid task id => 404
  r = await e.seats("sess-root", "nope"); assert.equal(r.status, 404); assert.equal(r.body.code, "roundtable_seats_task_unavailable");
  r = await e.seats("sess-root", "../escape"); assert.equal(r.status, 404); assert.equal(r.body.code, "roundtable_seats_task_unavailable");
  r = await e.request("POST", "/api/prw-progress/roundtable-seats", { sessionId: "sess-root", id: "nope", action: "add", name: "x", angle: "y" });
  assert.equal(r.status, 404); assert.equal(r.body.code, "roundtable_seats_task_unavailable");
  // consent gate: without accepted consent the seats API is refused and nothing is written/read
  const e2 = await makeEnv({ consent: false });
  r = await e2.seats();
  assert.equal(r.status, 403); assert.equal(r.body.code, "consent_required");
  r = await e2.act({ action: "add", name: "法务", angle: "合规" });
  assert.equal(r.status, 403); assert.equal(r.body.code, "consent_required");
  assert.equal(fs.existsSync(e2.seatsFile), false, "no file written before consent");
});

test("corrupt seats.json: GET falls back to defaults with status corrupt; POST 409 corrupt and never overwrites the unknown content", async () => {
  const e = await makeEnv();
  fs.mkdirSync(path.join(e.taskDir, "roundtable"), { recursive: true });
  const raw = "{broken-json";
  fs.writeFileSync(e.seatsFile, raw, "utf8");
  let r = await e.seats();
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.status, "corrupt");
  assert.ok(r.body.error && r.body.error.includes("corrupted"));
  assert.equal(r.body.seats.length, 6); assert.equal(r.body.seats.some((s) => s.kind === "custom"), false);
  assert.equal(r.body.counts.active, 6);
  for (const body of [{ action: "add", name: "法务", angle: "合规" }, { action: "remove", seatId: "custom-00000000" }, { action: "toggle", seatId: "custom-00000000", enabled: false }]) {
    r = await e.act(body); assert.equal(r.status, 409); assert.equal(r.body.code, "roundtable_seats_corrupt");
  }
  assert.equal(fs.readFileSync(e.seatsFile, "utf8"), raw, "corrupt file is not overwritten");
});

test("snapshots: an open round (ROUNDTABLE.json) is not changed by seat config writes; corrupt roundtable log is reported honestly", async () => {
  const e = await makeEnv();
  let r = await e.act({ action: "add", name: "法务", angle: "合规" });
  const legalId = r.body.seats.find((s) => s.name === "法务").id;
  fs.writeFileSync(path.join(e.taskDir, "roundtable", "ROUNDTABLE.json"), JSON.stringify({
    schemaVersion: 1,
    current: { round: 2, status: "open", seats: ["proposal", "safety", "user", "challenge", "split", legalId, "cost"], records: [{ seatId: legalId, kind: "note", summary: "法务意见", at: "T1" }] },
    frozenRounds: [{ round: 1, frozenAt: "T0", planFile: "PLAN-FROZEN.md", participants: [...DEFAULT_SEAT_IDS], noNewObjections: true }],
  }), "utf8");
  r = await e.seats();
  assert.equal(r.body.roundtable.status, "ok"); assert.equal(r.body.roundtable.current.round, 2);
  assert.deepEqual(r.body.roundtable.current.seats, ["proposal", "safety", "user", "challenge", "split", legalId, "cost"]);
  assert.equal(r.body.roundtable.current.records[0].summary, "法务意见");
  assert.equal(r.body.roundtable.frozenRounds[0].planFile, "PLAN-FROZEN.md");
  assert.deepEqual(r.body.roundtable.missingDefaultSeats, []);
  // config change after round open: GET view shows new next-round set, untouched current snapshot
  r = await e.act({ action: "toggle", seatId: legalId, enabled: false });
  assert.deepEqual(r.body.activeSeatIds, [...DEFAULT_SEAT_IDS], "next round reflects the disabled custom seat");
  assert.deepEqual(r.body.roundtable.current.seats, ["proposal", "safety", "user", "challenge", "split", legalId, "cost"], "open round snapshot unchanged");
  assert.equal(r.body.roundtable.current.records[0].summary, "法务意见");
  r = await e.act({ action: "add", name: "运维", angle: "可运维性" });
  const opsId = r.body.seats.find((s) => s.name === "运维").id;
  assert.deepEqual(r.body.activeSeatIds, ["proposal", "safety", "user", "challenge", "split", opsId, "cost"]);
  assert.deepEqual(r.body.roundtable.current.seats, ["proposal", "safety", "user", "challenge", "split", legalId, "cost"]);
  // snapshot missing a default => warning, no fabrication
  fs.writeFileSync(path.join(e.taskDir, "roundtable", "ROUNDTABLE.json"), JSON.stringify({
    schemaVersion: 1, current: { round: 3, status: "open", seats: ["proposal", "safety", "cost", "user", "split", legalId], records: [] }, frozenRounds: [],
  }), "utf8");
  r = await e.seats();
  assert.equal(r.body.roundtable.status, "ok"); assert.deepEqual(r.body.roundtable.missingDefaultSeats, ["challenge"]);
  assert.ok(r.body.roundtable.warnings.includes("missing_default_seats:3:challenge"));
  assert.equal(r.body.roundtable.current.seats.includes("challenge"), false, "missing default is not fabricated into the snapshot");
  // corrupt roundtable log => status corrupt, current null (seats config still readable)
  fs.writeFileSync(path.join(e.taskDir, "roundtable", "ROUNDTABLE.json"), "{bad", "utf8");
  r = await e.seats();
  assert.equal(r.status, 200); assert.equal(r.body.roundtable.status, "corrupt"); assert.equal(r.body.roundtable.current, null); assert.deepEqual(r.body.roundtable.frozenRounds, []);
  assert.equal(r.body.status, "ok");
});

test("route() additive error serialization: coded 4xx responses now include code in JSON (seats + existing models/free-prw); uncoded errors stay unchanged", async () => {
  const e = await makeEnv();
  // existing /models coded errors
  let r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", role: "Lead", route: "default" });
  assert.equal(r.status, 400); assert.equal(r.body.code, "model_role_invalid"); assert.ok(r.body.error);
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", role: "Review", route: { provider: "prov", model: "not-allowed" } });
  assert.equal(r.status, 400); assert.equal(r.body.code, "model_not_allowed");
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", role: "Review", route: { provider: "prov", model: "" } });
  assert.equal(r.status, 400); assert.equal(r.body.code, "model_route_invalid");
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-child", role: "Review", route: "default" });
  assert.equal(r.status, 403); assert.equal(r.body.code, "model_scope_unavailable");
  r = await e.request("POST", "/api/prw-progress/free-prw", { sessionId: "sess-child", id: "demo", enabled: false });
  assert.equal(r.status, 403); assert.equal(r.body.code, "free_prw_scope_unavailable");
  // uncoded older error: response shape stays {ok:false,error} with no code key
  r = await e.request("POST", "/api/prw-progress/log", { sessionId: "sess-root", id: "bad/id", message: "x" });
  assert.equal(r.status, 400); assert.equal(r.body.ok, false); assert.equal("code" in r.body, false); assert.equal(r.body.error, "invalid task id");
  // valid models POST still works
  r = await e.request("POST", "/api/prw-progress/models", { sessionId: "sess-root", role: "Review", route: { provider: "prov", model: "paid-1" } });
  assert.equal(r.status, 200); assert.equal(r.body.roles.Review.state, "manual");
});
