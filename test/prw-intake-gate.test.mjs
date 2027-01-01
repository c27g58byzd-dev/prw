import test from "node:test";
import assert from "node:assert/strict";
import { installIntakeGate, INTAKE_GATE_PROMPT, INTAKE_GATE_SOURCE, isPrwRootAgent } from "../lib/prw-intake-gate.mjs";

function ctxOf(presetOf) {
  const handlers = new Map();
  const ctx = {
    get(name) { if (name === "agentPresets") return { composedPreset: (c) => c ? (presetOf.get(c) ?? null) : null }; return undefined; },
    on(event, fn) { const l = handlers.get(event) ?? []; l.push(fn); handlers.set(event, l); return () => {}; },
  };
  return { ctx, handlers };
}
function agentOf({ id, preset, composed, origin, parentSession, inject, whenIdle } = {}) {
  const a = {
    id, agentCtx: { key: id },
    session: { header: { id, agentPreset: preset, ...(origin ? { origin } : {}), ...(parentSession ? { parentSession } : {}) } },
    injected: [], followed: [],
    inject(msg) { a.injected.push(msg); if (inject) inject(msg); },
    followup(msg) { a.followed.push(msg); },
    status: "idle", whenIdle: whenIdle ?? (async () => {}),
  };
  return a;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test("intake gate prompt carries every rule (clarify first, go threshold, new project session, conditional go, daily exclusion)", () => {
  for (const needle of ["全新项目", "好 / 可以开始了 / 开搞", "不得开圆桌", "不得派子代理", "新开会话", "条件式授权", "daily-mode", "decision-log"]) {
    assert.ok(INTAKE_GATE_PROMPT.includes(needle), `prompt includes ${needle}`);
  }
  assert.equal(INTAKE_GATE_SOURCE, "prw-intake-gate");
});

test("fresh PRW root session gets a non-waking inject with id/role/source; never a followup", () => {
  const presetOf = new Map();
  const { ctx, handlers } = ctxOf(presetOf);
  const gate = installIntakeGate(ctx);
  const a = agentOf({ id: "session-root", preset: "prw-lead", composed: "prw-lead", inject: () => {} });
  presetOf.set(a.ctx, "prw-lead");
  assert.equal(isPrwRootAgent(a), true);
  handlers.get("agent/created")[0]({ agent: a, source: "startup" });
  assert.equal(a.injected.length, 1);
  const msg = a.injected[0];
  assert.match(msg.id, UUID_V4);
  assert.equal(msg.role, "user");
  assert.deepEqual(msg.source, { kind: INTAKE_GATE_SOURCE });
  assert.ok(Array.isArray(msg.content) && msg.content[0].type === "text" && msg.content[0].text.includes("全新项目"));
  assert.equal(a.followed.length, 0, "gate uses non-waking inject, not followup");
  gate.dispose();
});

test("intake gate prompt: executable freshness check; ≤9/unknown never suggest new session; ≥10 only then old rule; rules 1–7 + go gate preserved", () => {
  const p = INTAKE_GATE_PROMPT;
  for (const needle of [
    "prw-session-fresh.mjs",
    "DSH_SESSION_ID",
    "node bin/prw-session-fresh.mjs",
    "node dsh-pjw/bin/prw-session-fresh.mjs",
    "≤9", "≥10", "fresh", "not-fresh", "unknown",
    "退出码 0", "退出码 1", "退出码 3",
    "不得建议新开一页", "不循环建议新开", "才按旧规则",
    "全新项目", "好 / 可以开始了 / 开搞", "不得开圆桌", "不得建 task 目录/PLAN/写业务产物", "不得派子代理",
    "条件式授权", "daily-mode", "decision-log",
  ]) {
    assert.ok(p.includes(needle), `prompt includes ${needle}`);
  }
  for (let i = 1; i <= 7; i += 1) assert.ok(p.includes(`${i}) `), `original rule ${i} preserved`);
  assert.ok(p.includes("8) "), "freshness check is rule 8");
  assert.match(p, /≤9[^\n]*不得建议新开一页/);
  assert.match(p, /≥10[^\n]*才按旧规则/);
  assert.match(p, /unknown[^\n]*不循环建议新开/);
  assert.match(p, /未见到 go 记录时，PM\/Review\/WH 不得开工并回报 Lead/);
});

test("resume/clear/compact are NOT re-injected; daily/standard/PRW children/consent-off are not injected; throwing inject is harmless", () => {
  const presetOf = new Map();
  const { ctx, handlers } = ctxOf(presetOf);
  let allowed = true;
  const gate = installIntakeGate(ctx, { isAllowed: () => allowed });
  const root = agentOf({ id: "root", preset: "prw-lead", composed: "prw-lead" }); presetOf.set(root.ctx, "prw-lead");
  for (const source of ["resume", "clear", "compact"]) { handlers.get("agent/created")[0]({ agent: root, source }); }
  assert.equal(root.injected.length, 0);
  handlers.get("agent/created")[0]({ agent: root, source: "startup" });
  assert.equal(root.injected.length, 1);
  allowed = false;
  handlers.get("agent/created")[0]({ agent: root, source: "startup" });
  assert.equal(root.injected.length, 1, "consent gate blocks injection");
  allowed = true;
  const daily = agentOf({ id: "d", preset: "daily-mode", composed: "daily-mode" }); presetOf.set(daily.ctx, "daily-mode");
  const std = agentOf({ id: "s", preset: "standard", composed: "standard" }); presetOf.set(std.ctx, "standard");
  const child = agentOf({ id: "c", preset: "prw-lead", composed: "prw-lead", origin: { kind: "subagent" } }); presetOf.set(child.ctx, "prw-lead");
  const orphan = { id: "o", session: { header: {} }, inject() { throw new Error("no"); } }; presetOf.set(orphan.ctx, "prw-lead");
  for (const a of [daily, std, child]) handlers.get("agent/created")[0]({ agent: a, source: "startup" });
  assert.equal(daily.injected.length + std.injected.length + child.injected.length, 0);
  assert.equal(isPrwRootAgent(orphan), false);
  assert.doesNotThrow(() => { const bad = agentOf({ id: "bad", preset: "prw-lead", composed: "prw-lead", inject() { throw new Error("boom"); } }); presetOf.set(bad.ctx, "prw-lead"); handlers.get("agent/created")[0]({ agent: bad, source: "startup" }); });
  gate.dispose();
});
