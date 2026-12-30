// M2 mandatory isolated integration: REAL DSH lifecycle (production prw-lead preset + prw_delegate + role runtime,
// isolated DSH_HOME, local mock LLM) proving manual / default / free-auto routing actually reaches the child model
// request and matches the route observer; DETECTING_FULL blocks auto-role delegation; Lead is never rewritten.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(TEST_DIR, "../..");
const TASK_WORK = path.join(WORKSPACE, ".dsh", "tasks", "2026-12-29-prw-free-p2", "work", "regression");
process.env.PRW_QA_TASK_DIR = TASK_WORK;
const { bootProduction, roleOfView, TASK_DIR } = await import("./fixtures/prw-single-entry/lifecycle/harness/qa.mjs");

const MODELS = ["mock-1", "free-auto", "manual-model"];
const ALLOWED = MODELS.map(m => ({ provider: "spike-mock", model: m }));
function makeScript(targetRole) {
  return ({ body }) => {
    const msgs = body.messages ?? [];
    const sys = msgs.filter((m) => m.role === "system" || m.role === "developer").map((m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n");
    const toolResults = msgs.filter((m) => m.role === "tool").length;
    if (sys.includes("PRW ROLE: lead")) {
      if (toolResults === 0) return { toolCalls: [{ name: "prw_delegate", arguments: { role: targetRole, task: "QA-P2-TASK: reply QA-P2-OK only.", label: `qa-p2-${targetRole}` } }] };
      return { content: "QA-P2-LEAD-FINAL" };
    }
    if (sys.includes(`PRW ROLE: ${targetRole}`)) return { content: "QA-P2-OK" };
    return { content: "mock-title" };
  };
}
function analyze(r, targetRole, expectedModel) {
  const ev = r.evidence ?? {};
  const views = r.views ?? [];
  const lead = views.filter(v => roleOfView(v) === "lead");
  const child = views.filter(v => roleOfView(v) === targetRole);
  const timeline = ev.timeline ?? [];
  const childCreated = timeline.filter(e => e.type === "agent/created" && e.agent?.header?.origin === "subagent");
  const ft = ev.freeTest ?? {};
  const obs = ft.observer ?? { children: {} };
  const childObs = (obs.children?.[({ pm: "PM", review: "Review", wh: "WH" })[targetRole]] ?? []);
  const leadModels = [...new Set(lead.map((_, i) => r.mock.requests.find((x) => roleOfView(r.views[x.index]) === "lead")?.model).filter(Boolean))];
  const childModels = [...new Set(r.mock.requests.filter((x) => roleOfView(r.views[x.index]) === targetRole).map((x) => x.model))];
  return {
    exitZero: r.result.code === 0 && r.result.timedOut !== true, settled: ev.settled === true,
    leadModels, childModels, childRequests: r.mock.requests.filter((x) => roleOfView(r.views[x.index]) === targetRole).map((x) => x.model),
    childCreated: childCreated.length, childObs: childObs.map(c => ({ route: c.route, source: c.source, assigned: c.assigned })),
    observations: (ft.observations ?? []).map(o => ({ role: o.role, route: o.route, source: o.source, assigned: o.assigned })),
    freeState: ft.view?.state ?? null, freeLastError: ft.view?.lastError ?? null,
    leadToolTexts: lead.flatMap(v => (v.messages ?? []).filter(m => m.role === "tool").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))),
    expectedModel,
  };
}

test("M2 manual pin: PM manual pin reaches the real child request model and matches observer; Lead stays on default", async () => {
  const a = await bootProduction({
    group: "free-p2", name: "manual-pin",
    scenario: { mode: "run", task: "QA-P2 manual", cwd: path.join(TASK_DIR, "runs", "qa", "free-p2", "manual-pin"), timeoutMs: 100000,
      freeTest: { mode: "off", pins: { PM: { provider: "spike-mock", model: "manual-model" } }, allowed: ALLOWED, verified: [] } },
    script: makeScript("pm"), freeModels: MODELS, timeoutMs: 180000,
  });
  const x = analyze(a, "pm", "manual-model");
  fs.writeFileSync(path.join(a.base, "p2-assertions.json"), JSON.stringify({ ...x, at: new Date().toISOString() }, null, 2));
  await a.mock.close();
  assert.equal(a.result.code, 0, `stderr=${(a.meta?.stderrTail ?? "").slice(-600)}`);
  assert.equal(x.exitZero && x.settled, true, JSON.stringify(x));
  assert.equal(x.childCreated, 1, JSON.stringify(x));
  assert.deepEqual(x.childModels, ["manual-model"], "mock LLM actually received the manual model");
  assert.ok(x.leadModels.every(m => m === "mock-1"), "Lead kept native default");
  assert.ok(x.observations.some(o => o.role === "PM" && o.route?.model === "manual-model" && o.source === "pre-step"), JSON.stringify(x.observations));
  assert.ok(x.leadToolTexts.some(t => t.includes("status=started")), "delegate tool succeeded");
});

test("M2 default: no pin/free off -> child inherits Lead's native default (no PRW override)", async () => {
  const a = await bootProduction({
    group: "free-p2", name: "default-inherit",
    scenario: { mode: "run", task: "QA-P2 default", cwd: path.join(TASK_DIR, "runs", "qa", "free-p2", "default-inherit"), timeoutMs: 100000,
      freeTest: { mode: "off", pins: {}, allowed: ALLOWED, verified: [] } },
    script: makeScript("pm"), freeModels: MODELS, timeoutMs: 180000,
  });
  const x = analyze(a, "pm", "mock-1");
  fs.writeFileSync(path.join(a.base, "p2-assertions.json"), JSON.stringify({ ...x, at: new Date().toISOString() }, null, 2));
  await a.mock.close();
  assert.equal(a.result.code, 0, `stderr=${(a.meta?.stderrTail ?? "").slice(-600)}`);
  assert.equal(x.exitZero && x.settled, true, JSON.stringify(x));
  assert.equal(x.childCreated, 1, JSON.stringify(x));
  assert.deepEqual(x.childModels, ["mock-1"], "child inherited the native default model");
  assert.ok(x.leadModels.every(m => m === "mock-1"));
  assert.ok(x.observations.some(o => o.role === "PM" && o.route?.model === "mock-1" && o.source === "pre-step"), JSON.stringify(x.observations));
  assert.ok(x.leadToolTexts.some(t => t.includes("status=started")));
});

test("M2 free auto: enabled free plan passes verified free route to the real child and mock LLM + observer agree; Lead not rewritten", async () => {
  const a = await bootProduction({
    group: "free-p2", name: "free-auto",
    scenario: { mode: "run", task: "QA-P2 free", cwd: path.join(TASK_DIR, "runs", "qa", "free-p2", "free-auto"), timeoutMs: 100000,
      freeTest: { mode: "free", pins: {}, allowed: ALLOWED, verified: [{ provider: "spike-mock", model: "free-auto", roles: ["PM", "Review", "WH"] }] } },
    script: makeScript("pm"), freeModels: MODELS, timeoutMs: 180000,
  });
  const x = analyze(a, "pm", "free-auto");
  fs.writeFileSync(path.join(a.base, "p2-assertions.json"), JSON.stringify({ ...x, at: new Date().toISOString() }, null, 2));
  await a.mock.close();
  assert.equal(a.result.code, 0, `stderr=${(a.meta?.stderrTail ?? "").slice(-600)}`);
  assert.equal(x.exitZero && x.settled, true, JSON.stringify(x));
  assert.equal(x.freeState, "FREE_SILENT", JSON.stringify(x.freeLastError));
  assert.equal(x.childCreated, 1, JSON.stringify(x));
  assert.deepEqual(x.childModels, ["free-auto"], "mock LLM actually received the verified free model");
  assert.ok(x.leadModels.every(m => m === "mock-1"), "Lead was never rewritten to the free route");
  assert.ok(x.observations.some(o => o.role === "PM" && o.route?.model === "free-auto" && o.source === "pre-step"), JSON.stringify(x.observations));
  assert.ok(x.leadToolTexts.some(t => t.includes("status=started")));
});

test("M2 DETECTING_FULL + saved paid fallback: auto-role delegation uses the fallback (may charge) without claiming free; Lead unchanged", async () => {
  const a = await bootProduction({
    group: "free-p2", name: "detecting-blocked",
    scenario: { mode: "run", task: "QA-P2 blocked", cwd: path.join(TASK_DIR, "runs", "qa", "free-p2", "detecting-blocked"), timeoutMs: 60000,
      freeTest: { mode: "blocked", blockFull: true, pins: {}, allowed: ALLOWED, verified: [], paidFallback: { provider: "spike-mock", model: "mock-1" } } },
    script: makeScript("pm"), freeModels: MODELS, timeoutMs: 150000,
  });
  const x = analyze(a, "pm", "mock-1");
  fs.writeFileSync(path.join(a.base, "p2-assertions.json"), JSON.stringify({ ...x, at: new Date().toISOString() }, null, 2));
  await a.mock.close();
  assert.equal(a.result.code, 0, `stderr=${(a.meta?.stderrTail ?? "").slice(-600)}`);
  assert.equal(x.exitZero && x.settled, true, JSON.stringify(x));
  assert.equal(x.freeState, "DETECTING_FULL");
  assert.equal(x.childCreated, 1, JSON.stringify(x));
  assert.deepEqual(x.childModels, ["mock-1"], "paid fallback (first snapshot = Lead current route) reached the real child request");
  assert.ok(x.leadModels.every(m => m === "mock-1"), "Lead was not rewritten");
  assert.ok(x.leadToolTexts.some(t => t.includes("status=started")), "delegate succeeded through the paid fallback while free detection is still pending");
  assert.ok(x.leadModels.every(m => m === "mock-1"));
});
