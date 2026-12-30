// V3/R1 unit controls: PRW auto-resume only for prw-lead roots/children; daily/standard/unknown get nothing.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const TASK_DIR = process.env.PRW_TASK_DIR || path.resolve(REPO, "..", ".dsh", "tasks", "2026-12-27-daily-mode");
const WORK_EVIDENCE = path.join(TASK_DIR, "work", "evidence");

// Keep any accidental identity-store access out of the real ~/.dsh during pure unit tests.
const isoHome = fs.mkdtempSync(path.join(os.tmpdir(), "daily-r1-unit-"));
process.env.DSH_HOME = isoHome;
process.env.PRW_ROLE_STORE = path.join(isoHome, "prw", "role-identities.json");
const { apply, installAutoResume } = await import("../index.js");
const { agentPresetId, isPrwAutoResumeAgent } = await import("../lib/prw-auto-resume.mjs");

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const EVIDENCE = { at: new Date().toISOString(), cases: [] };
function record(name, detail) { EVIDENCE.cases.push({ name, ...detail }); }

function makeCtx({ presetService = true } = {}) {
  const listeners = new Map();
  const effects = [];
  const service = { composedPreset: (agentCtx) => agentCtx?.composed ?? null };
  const ctx = {
    logger: { info() {}, warn() {} },
    agentPresets: presetService ? service : undefined,
    on(event, fn) { const list = listeners.get(event) ?? []; list.push(fn); listeners.set(event, list); return () => {}; },
    effect(fn) { effects.push(fn); return () => {}; },
    inject() { return () => {}; },
    get(name) { return name === "agentPresets" && presetService ? service : undefined; },
  };
  return { ctx, listeners, effects };
}

function makeAgent({ id = "session-agent", preset = undefined, composed = undefined, origin = "root", parentSession = null } = {}) {
  const calls = [];
  return {
    id,
    status: "idle",
    ctx: { composed },
    session: { header: { id, agentPreset: preset ?? null, origin, parentSession } },
    calls,
    async whenIdle() { return undefined; },
    followup(message) { calls.push(message); },
  };
}

function mount({ presetService = true } = {}) {
  const h = makeCtx({ presetService });
  installAutoResume(h.ctx);
  const onError = h.listeners.get("agent/error")?.[0];
  assert.equal(typeof onError, "function");
  return { ...h, onError };
}

test("R1 positive: prw-lead root timeout injects [PRW 自动拉起] with preserved followup id/role/source", async () => {
  const m = mount();
  const agent = makeAgent({ id: "session-root", preset: "prw-lead", composed: "prw-lead" });
  m.onError({ agent, error: new Error("request timed out") });
  await flush();
  assert.equal(agent.calls.length, 1);
  const msg = agent.calls[0];
  assert.equal(typeof msg.id, "string");
  assert.ok(msg.id.length >= 16, "followup carries the pre-existing randomUUID id fix");
  assert.equal(msg.role, "user");
  assert.equal(msg.source.kind, "prw-auto-resume");
  assert.match(msg.content[0].text, /^\[PRW 自动拉起\]/);
  assert.match(msg.content[0].text, /request timed out/);
  record("prw-root-timeout", { followups: agent.calls.length, idPresent: typeof msg.id, role: msg.role, source: msg.source.kind, promptPrefix: msg.content[0].text.slice(0, 20) });
});

test("R1 positive: prw-lead child (origin=subagent, header/composed prw-lead) triggers; daily/standard/unknown get no followup", async () => {
  const m = mount();
  const child = makeAgent({ id: "session-child", preset: "prw-lead", composed: "prw-lead", origin: "subagent", parentSession: "session-root" });
  m.onError({ agent: child, error: new Error("request timed out") });
  await flush();
  assert.equal(child.calls.length, 1);
  assert.match(child.calls[0].content[0].text, /^\[PRW 自动拉起\]/);

  const cases = [
    ["daily-mode root", { id: "session-daily", preset: "daily-mode", composed: "daily-mode" }],
    ["standard root", { id: "session-standard", preset: "standard", composed: "standard" }],
    ["other custom preset", { id: "session-other", preset: "custom-x", composed: "custom-x" }],
    ["unknown no preset/composition", { id: "session-unknown" }],
  ];
  const observed = {};
  for (const [name, opts] of cases) {
    const agent = makeAgent(opts);
    m.onError({ agent, error: new Error("request timed out") });
    await flush();
    observed[name] = agent.calls.length;
    assert.equal(agent.calls.length, 0, `${name} must not receive the PRW continuation prompt`);
    assert.equal(isPrwAutoResumeAgent(agent, m.ctx), false);
  }
  // agentPresetId prefers live composition over a stale/absent header and fails closed when unknown.
  assert.equal(agentPresetId(makeAgent({ preset: "prw-lead", composed: "daily-mode" }), m.ctx), "daily-mode");
  assert.equal(agentPresetId(makeAgent({ preset: "daily-mode", composed: "prw-lead" }), m.ctx), "prw-lead");
  record("children-and-negatives", { prwChildFollowups: child.calls.length, negatives: observed });
});

test("R1 controls: non-timeout PRW errors ignored; header fallback without agentPresets service; 3/10min limiter; daily does not consume limiter", async () => {
  const m = mount();
  const prw = makeAgent({ id: "session-prw-auth", preset: "prw-lead", composed: "prw-lead" });
  m.onError({ agent: prw, error: new Error("401 unauthorized") });
  await flush();
  assert.equal(prw.calls.length, 0);

  // No agentPresets service: fall back to the durable header (old PRW auto-resume keeps working).
  const fallback = mount({ presetService: false });
  const legacy = makeAgent({ id: "session-legacy-prw", preset: "prw-lead", composed: "prw-lead" });
  fallback.onError({ agent: legacy, error: { message: "请求超时" } });
  await flush();
  assert.equal(legacy.calls.length, 1);
  const legacyDaily = makeAgent({ id: "session-legacy-daily", preset: "daily-mode", composed: "prw-lead" });
  fallback.onError({ agent: legacyDaily, error: { message: "请求超时" } });
  await flush();
  assert.equal(legacyDaily.calls.length, 0, "without the composition service only a recorded prw-lead header qualifies");

  // Limiter: 3 per agent per 10 minutes is preserved for prw-lead.
  const limited = mount();
  const root = makeAgent({ id: "session-limited", preset: "prw-lead", composed: "prw-lead" });
  for (let i = 0; i < 5; i += 1) { limited.onError({ agent: root, error: new Error("request timed out") }); await flush(); }
  assert.equal(root.calls.length, 3);

  // Daily timeouts with the same agent id never touch the PRW limiter/pending state.
  const mixed = mount();
  const daily = makeAgent({ id: "session-shared-id", preset: "daily-mode", composed: "daily-mode" });
  for (let i = 0; i < 5; i += 1) { mixed.onError({ agent: daily, error: new Error("request timed out") }); await flush(); }
  assert.equal(daily.calls.length, 0);
  const prwSameId = makeAgent({ id: "session-shared-id", preset: "prw-lead", composed: "prw-lead" });
  mixed.onError({ agent: prwSameId, error: new Error("request timed out") });
  await flush();
  assert.equal(prwSameId.calls.length, 1);

  // Missing agent payload is harmless.
  assert.doesNotThrow(() => limited.onError({ error: new Error("request timed out") }));
  record("controls", { nonTimeoutPrw: prw.calls.length, headerFallbackPrw: legacy.calls.length, headerFallbackDaily: legacyDaily.calls.length, limiterCallsForFivePrwTimeouts: root.calls.length, dailyCalls: daily.calls.length, prwAfterDailySameId: prwSameId.calls.length });
});

test("R1 wiring: apply() mounts one auto-resume listener + role runtime; a daily agent/created is untouched and role audit is a readable array", async () => {
  const h = makeCtx();
  apply(h.ctx, { roleDebug: true });
  // v2: agent/error = timeout auto-resume + feedback error observer; agent/disposed = auto-resume + auto-advance
  // controller; agent/created = role runtime + auto-advance controller + intake gate + workspace observer.
  assert.equal(h.listeners.get("agent/error")?.length, 2);
  assert.equal(h.listeners.get("agent/disposed")?.length, 3);
  assert.equal(h.listeners.get("agent/created")?.length, 5);
  const daily = makeAgent({ id: "session-apply-daily", preset: "daily-mode", composed: "daily-mode" });
  daily.ctx.tools = { getAll() { throw new Error("daily role runtime must not inspect tools"); }, restrict() { throw new Error("daily role runtime must not restrict tools"); } };
  await assert.doesNotReject(async () => { for (const fn of h.listeners.get("agent/created")) await fn({ agent: daily, source: "startup" }); });
  const snapshot = globalThis.__prwRoleRuntimeDebug?.snapshot?.();
  assert.ok(Array.isArray(snapshot), "roleDebug audit must be a readable array, not null");
  assert.equal(snapshot.some((entry) => entry.agentId === daily.id), false, "no daily role audit record");
  assert.equal(isPrwAutoResumeAgent(daily, h.ctx), false);
  record("apply-wiring", { errorListeners: h.listeners.get("agent/error")?.length, disposedListeners: h.listeners.get("agent/disposed")?.length, createdListeners: h.listeners.get("agent/created")?.length, roleAuditIsArray: Array.isArray(snapshot), roleAuditEntries: snapshot.length, dailyAudited: snapshot.some((e) => e.agentId === daily.id) });
  delete globalThis.__prwRoleRuntimeDebug;
  fs.mkdirSync(WORK_EVIDENCE, { recursive: true });
  fs.writeFileSync(path.join(WORK_EVIDENCE, "r1-unit.json"), JSON.stringify(EVIDENCE, null, 2));
});
