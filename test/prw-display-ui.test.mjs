// PM-38 production UI tests: project-page executionView compatibility, paid-fallback UI,
// refresh bar (5s polling + foreground refresh), and default-collapsed settings explanations.
// Pure renderers are exercised with a fake React; the stateful paths use a minimal hook runtime + mocked fetch.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, "..", "client.js"), "utf8");

const fakeReact = {
  createElement(type, props, ...children) { const merged = { ...(props ?? {}) }; if (children.length === 1) merged.children = children[0]; else if (children.length > 1) merged.children = children; return { type, props: merged }; },
  useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
  useEffect() {}, useCallback(fn) { return fn; }, useRef(initial) { return { current: initial }; },
};

async function loadClient(reactImpl, tag) {
  const loaded = [];
  globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
  await import(new URL("../client.js?" + tag + "=" + Date.now() + Math.random(), import.meta.url).href);
  delete globalThis.window;
  return loaded[0].factory((name) => { if (name === "react") return reactImpl; throw new Error(`unexpected client require: ${name}`); }).__test;
}

const T = await loadClient(fakeReact, "display-ui-test");

// React only accepts strings/numbers/booleans/null/arrays/elements as children; a plain object child throws (#31 in prod).
// The fake React used to accept anything, which hid a real production crash. This validator closes that blind spot.
function assertReactChild(c, parent, where = "child") {
  if (c === null || c === undefined || typeof c === "boolean" || typeof c === "string" || typeof c === "number") return;
  if (Array.isArray(c)) { c.forEach((x, i) => assertReactChild(x, parent, where + "[" + i + "]")); return; }
  if (typeof c === "object" && typeof c.type !== "undefined" && c.props && typeof c.props === "object") return;
  const keys = c && typeof c === "object" ? Object.keys(c).join(",") : typeof c;
  throw new Error("Invalid React child (object with keys {" + keys + "}) under <" + String(parent) + "> (" + where + ")");
}
// Second load: the stateful component needs a hook runtime, so its React shim delegates to the active harness.
let RT = null;
const statefulReact = {
  createElement(type, props, ...children) { for (const c of children) assertReactChild(c, type); return fakeReact.createElement(type, props, ...children); },
  useState(init) { return RT.useState(init); },
  useEffect(fn, d) { RT.useEffect(fn, d); },
  useCallback(fn, d) { return RT.useCallback(fn, d); },
  useRef(init) { return RT.useRef(init); },
};
const T2 = await loadClient(statefulReact, "display-ui-stateful-test");

function textOf(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const n of node) textOf(n, out); return out; }
  if (typeof node === "object") textOf(node.props?.children, out);
  return out;
}
const text = (node) => textOf(node).join("|");
function find(node, pred, out = []) { if (!node || typeof node !== "object") return out; if (Array.isArray(node)) { node.forEach(n => find(n, pred, out)); return out; } if (pred(node)) out.push(node); find(node.props?.children, pred, out); return out; }
const byAttr = (tree, attr, value) => find(tree, n => n.props && (value === undefined ? n.props[attr] !== undefined : n.props[attr] === value));
function plainObjectChildren(node, path = "root", out = []) {
  if (node === null || node === undefined || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return out;
  if (Array.isArray(node)) { node.forEach((n, i) => plainObjectChildren(n, path + "[" + i + "]", out)); return out; }
  if (typeof node === "object" && typeof node.type !== "undefined" && node.props && typeof node.props === "object") { plainObjectChildren(node.props.children, path + ">" + String(node.type), out); return out; }
  out.push({ path, keys: node && typeof node === "object" ? Object.keys(node).join(",") : typeof node, value: node });
  return out;
}

// ---------- project page: executionView compatibility ----------

const PLAN_ITEMS = [
  { id: "phase-1", type: "phase", title: "阶段 1 · 方案", status: "done", percent: 100, children: [{ id: "t1", type: "task", title: "对齐目标", status: "done", percent: 100, percentKnown: true, step: "完成" }] },
  { id: "phase-2", type: "phase", title: "阶段 2 · 实现", status: "running", percent: 50, children: [{ id: "t2", type: "task", title: "写代码", status: "running", percent: 50, percentKnown: true, step: "进行中" }] },
  { id: "phase-3", type: "phase", title: "阶段 3 · 验收", status: "pending", percent: 0, children: [] },
];
function projectModel(over = {}) {
  const view = {
    schemaVersion: 1, kind: "plan", source: "execution-plan.json", fixedThreePhases: true, legacy: false,
    items: PLAN_ITEMS, blocks: [], planPercent: 50, statusPercent: 70,
    consistency: { statusPercent: 70, planPercent: 50, diff: 20, match: false, direction: "status_higher", statusHigher: true },
    phases: [], warnings: [], degraded: false, ...over.view,
  };
  return {
    status: { title: "演示项目", stage: "build", percent: 70, ...over.status },
    executionView: over.executionView === undefined ? view : over.executionView,
    execution: over.execution === undefined ? T.derivePlan(PLAN_ITEMS) : over.execution,
    fullExecution: null, loading: false, selected: "demo",
    prefs: { ...T.DEFAULT_PREFS }, phaseOpen: over.phaseOpen || {}, groupOpen: {}, planOpen: false,
    warnings: over.warnings || [], degraded: over.degraded === true,
    onTogglePhase() {}, onToggleGroup() {}, onTogglePlan() {}, onEvidenceJump() {}, ...over.extra,
  };
}

test("project page: plan view renders phase tree from executionView.items, keeps status.percent as the total, and shows the dual-value mismatch warning", () => {
  const tree = T.renderProjectPage(projectModel());
  const t = text(tree);
  assert.ok(t.includes("70%"), "total progress comes from status.percent");
  assert.ok(t.includes("阶段 1 · 方案") && t.includes("阶段 2 · 实现"), "phases come from executionView.items");
  const warn = byAttr(tree, "data-prw-consistency-warning", "true")[0];
  assert.ok(warn, "mismatch warning node exists");
  const wt = text(warn);
  assert.ok(wt.includes("计划明细 50% · 可能未同步（相差 20 个百分点）"), wt);
  assert.ok(wt.includes("总进度以任务上报 70% 为准"), "states that status wins and nothing is auto-rewritten");
  assert.equal(byAttr(tree, "data-phase-toggle").length, 3, "phase toggles rendered");
});

test("project page: legacy-plan shows the legacy badge and '—' for unknown percent; missing plan shows an honest status overview (never fake phases)", () => {
  const legacy = {
    schemaVersion: 1, kind: "legacy-plan", source: "execution-plan.json", fixedThreePhases: false, legacy: true,
    items: [{ id: "p1", type: "phase", title: "旧阶段", status: "running", children: [{ id: "old-t", type: "task", title: "旧任务", status: "running", percent: 0, percentKnown: false, step: "" }] }],
    blocks: [], planPercent: 0, statusPercent: 40, consistency: { statusPercent: 40, planPercent: 0, diff: 40, match: false },
    warnings: [], degraded: false,
  };
  const lt = text(T.renderProjectPage(projectModel({ executionView: legacy })));
  assert.ok(lt.includes("旧版兼容计划"), "legacy badge");
  assert.ok(lt.includes("旧版计划只读兼容展示；缺失字段显示“—”，请以任务状态为准。"), "legacy note");
  assert.ok(lt.includes("—"), "unknown percent is shown as —");
  assert.ok(!lt.includes("旧任务|0%"), "unknown percent is not faked as 0%");
  const none = { schemaVersion: 1, kind: "none", source: null, fixedThreePhases: false, legacy: false, items: [], blocks: [], planPercent: null, statusPercent: 40, consistency: null, warnings: [], degraded: false };
  const nt = text(T.renderProjectPage(projectModel({ executionView: none })));
  assert.ok(nt.includes("任务状态概览"), nt);
  assert.ok(nt.includes("总进度（任务上报）：70%"), "status overview shown");
  assert.equal(byAttr(T.renderProjectPage(projectModel({ executionView: none })), "data-phase-toggle").length, 0, "no fabricated phases");
  const bad = { schemaVersion: 1, kind: "plan", items: [], blocks: [], planPercent: null, statusPercent: 10, consistency: null, warnings: [], degraded: false };
  assert.doesNotThrow(() => T.renderProjectPage(projectModel({ executionView: bad })), "plan kind with no items still renders");
});

test("project page: status 100% with plan detail behind never claims 项目已完成; blocks view is flat and tolerant of strings/objects", () => {
  const behind = projectModel({
    status: { title: "演示项目", stage: "build", percent: 100 },
    view: { planPercent: 57, statusPercent: 100, consistency: { statusPercent: 100, planPercent: 57, diff: 43, match: false } },
  });
  const bt = text(T.renderProjectPage(behind));
  assert.ok(bt.includes("提醒："), "reminders line present");
  assert.ok(bt.includes("请核对是否已同步（不视为已完成）"), bt);
  assert.ok(!bt.includes("项目已完成"), "never claims the project is done while the plan detail is behind");
  const blocks = {
    schemaVersion: 1, kind: "blocks", source: "status.blocks", fixedThreePhases: false, legacy: true,
    items: [], planPercent: null, statusPercent: 42, consistency: null, warnings: [], degraded: false,
    blocks: [{ id: "A", title: "任务块甲", state: "running", percent: 42, owner: "Lead", note: "等待评审" }, "真实安装/启用未放行"],
  };
  const tree = T.renderProjectPage(projectModel({ executionView: blocks, status: { title: "旧项目", stage: "build", percent: 42 } }));
  const t = text(tree);
  for (const k of ["任务块甲", "running", "42%", "负责人 Lead", "等待评审", "真实安装/启用未放行", "旧项目未提供 execution-plan.json：仅显示任务块（无步骤明细）。"]) assert.ok(t.includes(k), "blocks view shows " + k);
});

test("project page: needsDecision/blockers/risks render from strings or arrays; data-compat warnings are collapsed plain text and bad fields never throw", () => {
  const tree = T.renderProjectPage(projectModel({
    status: { title: "演示项目", stage: "build", percent: 30, needsDecision: "要不要继续", blockers: ["等审批", "等凭据"], risks: "风险甲" },
    warnings: ["字段 A 缺失，已按默认展示", "字段 A 缺失，已按默认展示", "字段 B 是字符串，已按单条展示"],
    degraded: true,
  }));
  const t = text(tree);
  for (const k of ["需要你决定：要不要继续", "阻塞：等审批", "阻塞：等凭据", "留意：风险甲"]) assert.ok(t.includes(k), "normalized field shows " + k);
  const w = byAttr(tree, "data-prw-warnings", "true")[0];
  assert.ok(w && w.props.open !== true, "warnings banner is collapsed by default");
  assert.ok(text(w).includes("数据兼容提示 3 条"), text(w));
  assert.ok(text(w).includes("部分数据已降级展示"));
  assert.ok(text(w).includes("字段 B 是字符串，已按单条展示"));
  const arrays = T.renderProjectPage(projectModel({ status: { title: "x", stage: "s", percent: 10, needsDecision: [{ text: "决定甲" }], blockers: "单个阻塞", risks: [{ text: "风险乙", evidence: { kind: "file", scope: "task", path: "PLAN.md" } }] } }));
  const at = text(arrays);
  for (const k of ["需要你决定：决定甲", "阻塞：单个阻塞", "留意：风险乙"]) assert.ok(at.includes(k), "array/object fields show " + k);
  assert.doesNotThrow(() => T.renderProjectPage(projectModel({ executionView: { kind: "plan", items: [null, "x", { id: "p", children: [null] }], blocks: "oops", planPercent: "NaN", consistency: 7, warnings: "not-an-array" }, warnings: [null, { a: 1 }] })), "malformed view/warnings do not throw");
});

test("project page: list rows mark warningCount/degraded with a lightweight warning sign", () => {
  const tree = T.renderProjectPage(projectModel());
  assert.ok(tree, "renderer stays pure; the list marker is built by the component (covered by the stateful test)");
  assert.ok(SOURCE.includes("数据兼容提示 ") && SOURCE.includes("' ⚠'"), "client builds the lightweight list marker");
});

// ---------- settings: paid fallback + folded explanations ----------

const ALLOWED = [{ provider: "provA", model: "free-1" }, { provider: "provA", model: "paid-1" }];
function freeView(over = {}) {
  const role = (o = {}) => ({ pin: null, state: "default", source: "default", effective: null, verified: false, degraded: false, observed: [], note: "", ...o });
  return {
    ok: true, writable: true, enabled: false, state: "OFF", verifiedAt: null, label: "", kicker: T.FREE_KICKER_FALLBACK,
    roles: over.roles || { PM: role(), Review: role(), WH: role() }, lead: { readonly: true, route: null, note: "" },
    lastError: null, verifyError: null, lastCheckAt: null, nextCheckAt: null, fastChecks: 0, lastFast: null,
    candidates: [], pendingVerify: null, manualVerifyFailures: {}, verifiedRoutes: [], invalidated: [], notes: {}, ...over,
  };
}
function modelsView(over = {}) {
  const roles = over.roles || { PM: { pin: null, state: "default" }, Review: { pin: null, state: "default" }, WH: { pin: null, state: "default" } };
  return { ok: true, writable: true, rootKey: "s", allowed: ALLOWED, allowedStatus: "ok", roles, lead: { readonly: true, route: null, note: "当前 Lead 路由暂不可读取；请在 /model 或 composer 查看（PRW 不写/不保证免费）" }, free: freeView(), ...over };
}
function settingsModel(md, extra = {}) {
  return {
    status: { title: "Demo", stage: "build", percent: 30 }, prefs: { ...T.DEFAULT_PREFS },
    consent: { status: "accepted", termsVersion: "v", termsHash: "h", terms: ["1. 测试条款"] },
    autoAdvance: { enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: { lastCheckAt: 1, lastCheckResult: "normal", nextCheckAt: 2, lastError: null } },
    autoFeedback: { enabled: false, stats: {}, records: [] },
    models: md, saving: extra.saving === true, retryMessage: "", freeError: "",
    logs: [], logForm: { actor: "Lead", type: "decision", message: "", evidence: "" }, rulesText: "", rulesSaved: false,
    fbForm: { type: "bug", title: "", description: "", steps: "", expected: "", contact: "", submissionId: "x", result: null }, fbResult: null,
    paidDraft: extra.paidDraft, paidError: extra.paidError, paidNotice: extra.paidNotice,
    onChangePref() {}, onToggleFreePrw() {}, onRevalidateFreePrw() {}, onCancelFreePrw() {}, onAdoptCandidate() {},
    onToggleAutoAdvance() {}, onToggleAutoFeedback() {}, onRetryFeedback() {}, onRetryRecord() {},
    onSubmitLog() {}, onLogForm() {}, onSaveRules() {}, onRulesText() {}, onFbForm() {}, onSubmitFeedback() {}, onChangeModel() {},
    onChangePaidFallback() {}, onSavePaidFallback() {}, ...(extra.handlers || {}),
  };
}
const renderSettings = (md, extra) => T.renderSettingsPage(settingsModel(md, extra));

test("paid fallback panel: real Host states (missing/ready/corrupt/error), route+source wording, short rule, and disabled save when the model view is unknown", () => {
  const missing = renderSettings(modelsView({ paidFallback: { configured: false, available: false, allowed: false, active: false, state: "missing", route: null, source: null, label: "付费兜底未配置（尚未首次快照）", lastFailure: null, error: null, reason: null } }));
  const missingPanel = byAttr(missing, "data-prw-paid-fallback", "true")[0];
  assert.ok(missingPanel, "paid panel renders inside the model card");
  assert.ok(text(byAttr(missingPanel, "data-prw-paid-state", "true")[0]).includes("未配置（尚未首次快照）"));
  assert.ok(text(byAttr(missingPanel, "data-prw-paid-route", "true")[0]).includes("当前兜底模型：—"));
  assert.ok(text(byAttr(missingPanel, "data-prw-paid-source", "true")[0]).includes("来源：—"));
  assert.ok(text(missingPanel).includes("仅用于 PRW 新派发的 PM / Review / WH；Lead 不自动切；失败停报、不自动链式换其它付费模型。"));
  assert.ok(text(missingPanel).includes("可能收费"));
  const saveBtn = byAttr(missingPanel, "data-prw-paid-fallback-save", "true")[0];
  assert.equal(saveBtn.props.disabled, true, "no selection => save disabled");
  assert.equal(byAttr(missingPanel, "data-prw-paid-fallback-select", "true")[0].props.disabled, false, "select stays usable while models are known");

  const active = renderSettings(modelsView({
    roles: { PM: { pin: null, state: "default", source: "paid_fallback", effective: { provider: "provA", model: "paid-1" }, verified: false, paidFallback: true }, Review: { pin: null, state: "default" }, WH: { pin: null, state: "default" } },
    free: freeView({ enabled: true, state: "DEGRADED_FAST_WATCH", verifiedAt: 1, roles: { PM: { pin: null, state: "default", source: "paid_fallback", effective: { provider: "provA", model: "paid-1" }, verified: false, paidFallback: true }, Review: { pin: null, state: "default", source: "default" }, WH: { pin: null, state: "default", source: "default" } }, paidFallback: { configured: true, available: true, allowed: true, active: true, state: "ready", route: { provider: "provA", model: "paid-1" }, source: "initial_lead_route", initializedAt: "2026-12-29T10:00:00+08:00", updatedAt: null, label: "付费兜底（可能收费）·降级", error: null, lastFailure: null, reason: null } }),
    paidFallback: { configured: true, available: true, allowed: true, active: true, state: "ready", route: { provider: "provA", model: "paid-1" }, source: "initial_lead_route", initializedAt: "2026-12-29T10:00:00+08:00", updatedAt: null, label: "付费兜底（可能收费）·降级", error: null, lastFailure: null, reason: null },
  }));
  const at = text(active);
  assert.ok(at.includes("新派发将使用付费兜底（可能收费）"), at);
  assert.ok(at.includes("首次初始化快照（之后不会自动改）"), "source wording for the first snapshot");
  assert.ok(at.includes("provA / paid-1"));
  assert.ok(!text(byAttr(active, "data-prw-free-role-state", "PM")[0]).includes("新派发暂被阻止"), "paid role no longer says new dispatches are blocked");
  const banner = text(byAttr(active, "data-prw-free-banner", "true")[0]);
  assert.ok(banner.includes("新派发将使用付费兜底（可能收费）"), banner);

  const corrupt = renderSettings(modelsView({ paidFallback: { configured: true, available: false, allowed: false, active: false, state: "corrupt", route: null, source: null, label: "付费兜底状态损坏（不可用，不会自动改写；可由用户重新设置修复）", error: "paid_fallback_state_corrupt", reason: { code: "corrupt" }, lastFailure: null } }));
  const ct = text(byAttr(corrupt, "data-prw-paid-fallback", "true")[0]);
  assert.ok(ct.includes("付费兜底状态损坏"), ct);
  assert.ok(ct.includes("不会自动改写"), ct);

  const unknown = renderSettings({ ok: false, error: "boom", allowed: [], roles: {} });
  const ut = text(byAttr(unknown, "data-prw-paid-fallback", "true")[0]);
  assert.ok(ut.includes("状态不可用/未知（以插件宿主返回为准）"), ut);
  assert.ok(ut.includes("boom"), "real error shown");
  assert.equal(byAttr(unknown, "data-prw-paid-fallback-save", "true")[0].props.disabled, true, "save disabled when the models view failed");
  assert.equal(byAttr(unknown, "data-prw-paid-fallback-select", "true")[0].props.disabled, true, "select disabled when the models view failed");
});

test("paid fallback select: options come from allowedModels, the saved-but-not-listed route is flagged, and save enables only for a listed pick", () => {
  const notListed = renderSettings(modelsView({ allowed: [{ provider: "provA", model: "free-1" }], paidFallback: { configured: true, available: false, allowed: false, active: false, state: "ready", route: { provider: "provA", model: "paid-1" }, source: "user", label: "付费兜底已配置·不在实时 allowedModels（不可用）", error: null, reason: null, lastFailure: null } }));
  const panel = byAttr(notListed, "data-prw-paid-fallback", "true")[0];
  const sel = byAttr(panel, "data-prw-paid-fallback-select", "true")[0];
  const opts = find(sel, n => n.type === "option");
  assert.ok(opts.some(o => o.props.value === JSON.stringify({ provider: "provA", model: "free-1" })), "allowed model is an option");
  assert.ok(opts.some(o => String(text(o)).includes("不在实时白名单·不可用")), "saved route is shown but flagged unavailable");
  assert.ok(text(panel).includes("已保存的兜底模型不在实时允许模型列表（allowedModels）中，不可用；请重选并保存。"));
  assert.equal(byAttr(panel, "data-prw-paid-fallback-save", "true")[0].props.disabled, true, "the unlisted saved route cannot be re-saved as-is");
  const draftPick = renderSettings(modelsView({ paidFallback: { configured: false, available: false, allowed: false, active: false, state: "missing", route: null, source: null, label: "", error: null, reason: null, lastFailure: null } }), { paidDraft: JSON.stringify({ provider: "provA", model: "paid-1" }) });
  assert.equal(byAttr(draftPick, "data-prw-paid-fallback-save", "true")[0].props.disabled, false, "a listed pick enables save");
  assert.equal(byAttr(draftPick, "data-prw-paid-fallback-select", "true")[0].props.value, JSON.stringify({ provider: "provA", model: "paid-1" }));
  const failing = renderSettings(modelsView({ paidFallback: { configured: true, available: true, allowed: true, active: false, state: "ready", route: { provider: "provA", model: "paid-1" }, source: "user", label: "", error: null, reason: null, lastFailure: { role: "PM", model: "paid-1", errorClass: "timeout", message: "timed out", at: 1 } } }));
  const ft = text(byAttr(failing, "data-prw-paid-warn", "true")[0]);
  assert.ok(ft.includes("已停报，不自动尝试其它付费模型"), ft);
});

test("free/paid copy: verify failure and disabled-dispatch wording switch only when the paid fallback is actually usable", () => {
  const noPaid = renderSettings(modelsView({ free: freeView({ enabled: true, state: "DEGRADED_FAST_WATCH", verifyError: { code: "free_verify_failed", role: "Review", provider: "provA", model: "free-1", reason: "http_429", at: 1 } }) }));
  assert.ok(text(byAttr(noPaid, "data-prw-free-verify-error", "true")[0]).includes("保持当前 pin/降级，不付费兜底"));
  const paid = renderSettings(modelsView({
    paidFallback: { configured: true, available: true, allowed: true, active: false, state: "ready", route: { provider: "provA", model: "paid-1" }, source: "user", label: "", error: null, reason: null, lastFailure: null },
    free: freeView({ enabled: true, state: "DEGRADED_FAST_WATCH", verifyError: { code: "free_verify_failed", role: "Review", provider: "provA", model: "free-1", reason: "http_429", at: 1 } }),
  }));
  const vt = text(byAttr(paid, "data-prw-free-verify-error", "true")[0]);
  assert.ok(vt.includes("无手动 pin 的自动角色新派发将使用付费兜底（可能收费）"), vt);
  assert.ok(!vt.includes("不付费兜底"), "old 'no paid fallback' wording is replaced when the fallback is available");
});

test("settings folding: each region keeps controls/state/short warnings while long explanations live in default-collapsed 查看说明 details inside their own container", () => {
  const tree = renderSettings(modelsView());
  const t = text(tree);
  const explains = byAttr(tree, "data-prw-explain");
  const keys = explains.map(x => x.props["data-prw-explain"]).sort();
  for (const k of ["feedback", "fixed-rules", "free-notes", "model", "paid", "switches"]) assert.ok(keys.includes(k), "explanation region present: " + k);
  for (const e of explains) { assert.notEqual(e.props.open, true, "explanation collapsed by default: " + e.props["data-prw-explain"]); assert.ok(text(find(e, n => n.type === "summary")[0]).includes("查看说明 ▸")); }
  const fixed = byAttr(tree, "data-prw-fixed-rules", "true")[0];
  assert.ok(text(fixed).includes("固定规则 · 不是开关"), "fixed-rules title kept verbatim");
  const fixedExplain = byAttr(fixed, "data-prw-explain", "fixed-rules")[0];
  assert.ok(fixedExplain, "fixed-rules explanation lives inside the fixed-rules div");
  assert.ok(text(fixedExplain).includes("刷新固定每 5 秒"), "long fixed rules inside the folded explanation");
  const mc = byAttr(tree, "data-prw-model-card", "true")[0];
  assert.ok(text(mc).includes("下一次新派发生效") && text(mc).includes("默认 ≠ 免费，可能收费"), "model card keeps the exact short warnings");
  assert.ok(byAttr(mc, "data-prw-explain", "model")[0], "model explanation inside the model card");
  const freePanel = byAttr(tree, "data-prw-free-panel", "true")[0];
  assert.ok(byAttr(freePanel, "data-prw-explain", "free-notes")[0], "free notes explanation inside the free panel");
  assert.ok(text(byAttr(freePanel, "data-prw-explain", "free-notes")[0]).includes("不静默回落默认付费"), "hong honest notes still in the tree");
  const fb = byAttr(tree, "data-prw-feedback-form", "true")[0];
  assert.ok(text(fb).includes("固定附带（不可关闭）") && text(fb).includes("证据条目不会进入反馈"), "feedback short warning kept verbatim");
  assert.ok(byAttr(fb, "data-prw-explain", "feedback")[0], "feedback explanation inside the form");
  assert.ok(t.includes("免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）"), "free kicker still visible");
  assert.equal(find(tree, n => n.type === "input" && n.props.role === "switch").length, 4, "exactly four real switches (auto-advance, automatic feedback upload, free PRW, automatic off-peak)");
  assert.ok(text(byAttr(tree, "data-prw-display-prefs", "true")[0]) !== "", "display prefs block present");
  assert.ok(t.includes("免责声明"), "disclaimer present");
});

// ---------- stateful: refresh bar + paid save + production executionView path ----------

function harness() {
  const cells = []; const deps = []; const cleanups = []; let cursor = 0; let pending = []; let dirty = false; let comp = null; let props = null; let last = null;
  const rt = {
    useState(init) { const i = cursor++; if (!(i in cells)) cells[i] = typeof init === "function" ? init() : init; return [cells[i], (v) => { cells[i] = typeof v === "function" ? v(cells[i]) : v; dirty = true; }]; },
    useRef(init) { const i = cursor++; if (!(i in cells)) cells[i] = { current: init }; return cells[i]; },
    useCallback(fn, d) { const i = cursor++; const prev = cells[i]; if (prev && Array.isArray(d) && prev.d && prev.d.length === d.length && d.every((x, j) => Object.is(x, prev.d[j]))) return prev.fn; cells[i] = { fn, d }; return fn; },
    useEffect(fn, d) { const i = cursor++; const prev = deps[i]; const changed = !prev || !Array.isArray(d) || d.length !== prev.length || d.some((x, j) => !Object.is(x, prev[j])); if (changed) pending.push({ i, fn, d }); },
    render() { cursor = 0; last = comp(props); return last; },
    mount(C, p) { comp = C; props = p; dirty = false; return rt.render(); },
    async settle(rounds = 20) { for (let k = 0; k < rounds; k++) { const eff = pending; pending = []; for (const e of eff) { deps[e.i] = e.d; if (typeof cleanups[e.i] === "function") { try { cleanups[e.i](); } catch { /* ignore */ } } const ret = e.fn(); if (typeof ret === "function") cleanups[e.i] = ret; } await new Promise((r) => setTimeout(r, 6)); if (dirty) { dirty = false; rt.render(); } } return last; },
    unmount() { for (const c of cleanups) { try { if (typeof c === "function") c(); } catch { /* ignore */ } } cleanups.length = 0; },
  };
  return rt;
}

const CONSENT = { termsVersion: "2026-12-29.1", termsHash: "a".repeat(64), terms: ["1. 测试条款"] };
const VIEW_ITEMS = [
  { id: "phase-1", type: "phase", title: "阶段 1", status: "done", percent: 100, children: [{ id: "v1", type: "task", title: "已完成任务", status: "done", percent: 100, percentKnown: true, step: "" }] },
  { id: "phase-2", type: "phase", title: "阶段 2", status: "pending", percent: 0, children: [{ id: "v2", type: "task", title: "视图中任务", status: "pending", percent: 0, percentKnown: true, step: "" }] },
];
function taskDetail(over = {}) {
  return {
    ok: true, id: "demo", reviewRules: "",
    status: { title: "测试项目", stage: "build", percent: 70, ...over.status },
    execution: { schemaVersion: 1, items: [{ id: "legacy-1", type: "phase", title: "旧执行树", children: [] }] },
    executionView: over.executionView === undefined ? { schemaVersion: 1, kind: "plan", source: "execution-plan.json", fixedThreePhases: true, legacy: false, items: VIEW_ITEMS, blocks: [], planPercent: 50, statusPercent: 70, consistency: { statusPercent: 70, planPercent: 50, diff: 20, match: false, direction: "status_higher" }, phases: [], warnings: [], degraded: false } : over.executionView,
    warnings: over.warnings || [], degraded: over.degraded === true, log: [], watchdogLog: [],
  };
}
function mockApi(over = {}) {
  const st = {
    consent: over.consent || "accepted", calls: [], tasks: over.tasks || [{ id: "demo", title: "测试项目", percent: 50, warningCount: 2, degraded: false }],
    detail: over.detail || taskDetail(), allowed: over.allowed || ALLOWED, paid: over.paid || null, failPaths: new Set(over.failPaths || []), modelsPostFail: over.modelsPostFail === true,
  };
  const resp = (status, json) => ({ status, ok: status >= 200 && status < 300, json: async () => json });
  const consentBody = () => ({ ok: true, status: st.consent, ...CONSENT, consent: st.consent === "accepted" ? { acceptedAt: "2026-12-29T10:00:00+08:00" } : null });
  const modelsBody = () => ({ ok: true, writable: true, rootKey: "root", allowed: st.allowed, allowedStatus: "ok", roles: { PM: { pin: null, state: "default" }, Review: { pin: null, state: "default" }, WH: { pin: null, state: "default" } }, lead: { readonly: true, route: null, note: "" }, free: { ok: true, enabled: false, state: "OFF", label: "", kicker: T.FREE_KICKER_FALLBACK, roles: { PM: { pin: null, source: "default", effective: null, verified: false, degraded: false, observed: [], note: "" }, Review: { pin: null, source: "default", effective: null, verified: false, degraded: false, observed: [], note: "" }, WH: { pin: null, source: "default", effective: null, verified: false, degraded: false, observed: [], note: "" } }, candidates: [], lastError: null, verifyError: null }, paidFallback: st.paid });
  st.fetch = async (url, init = {}) => {
    const u = new URL(url, "http://127.0.0.1"); const method = init.method || "GET"; const body = init.body ? JSON.parse(init.body) : undefined;
    st.calls.push({ method, path: u.pathname, body });
    if (u.pathname !== "/api/prw-progress/consent" && st.consent !== "accepted") return resp(403, { ok: false, code: "consent_required", error: "consent required" });
    if (st.failPaths.has(u.pathname)) throw new TypeError("network down");
    if (u.pathname === "/api/prw-progress/consent") return resp(200, consentBody());
    switch (u.pathname) {
      case "/api/prw-progress/tasks": return resp(200, { ok: true, tasks: st.tasks });
      case "/api/prw-progress/task": return resp(200, st.detail);
      case "/api/prw-progress/evidence": return resp(200, { ok: true, manifest: { status: "ok", errors: [] }, summaries: { status: "ok", count: 0, errors: [] }, items: [] });
      case "/api/prw-progress/board": return resp(200, { ok: true, messages: [], filtered: [] });
      case "/api/prw-progress/peak": return resp(200, { ok: true, auto: false, writable: true, isPeak: false, provider: null, model: null, nextTransitionAt: null });
      case "/api/prw-progress/auto-advance": return resp(200, { ok: true, enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: {} });
      case "/api/prw-progress/auto-feedback": return resp(200, { ok: true, enabled: false, stats: {}, records: [] });
      case "/api/prw-progress/roundtable-seats": return resp(200, { ok: true, writable: true, seats: [], counts: {}, roundtable: { status: "missing", current: null, frozenRounds: [] }, limits: {} });
      case "/api/prw-progress/models": {
        if (method === "GET") return resp(200, modelsBody());
        if (body && body.action === "set-paid-fallback") {
          if (st.modelsPostFail) return resp(400, { ok: false, code: "model_not_allowed", error: "model route is not in the live allowedModels list" });
          st.paid = { configured: true, available: true, allowed: true, active: false, state: "ready", route: body.route, source: "user", label: "付费兜底已配置·待命（可能收费）", error: null, reason: null, lastFailure: null };
          return resp(200, modelsBody());
        }
        return resp(400, { ok: false, error: "unsupported action" });
      }
      case "/api/prw-progress/free-prw": return resp(200, { ok: true, enabled: false, state: "OFF" });
      default: return resp(404, { ok: false, error: "not found" });
    }
  };
  st.business = () => st.calls.filter(c => c.path !== "/api/prw-progress/consent");
  st.modelGets = () => st.calls.filter(c => c.path === "/api/prw-progress/models" && c.method === "GET");
  return st;
}

let ORIG_SI = null; let ORIG_CI = null; const TIMERS = [];
async function mount(st, rt) {
  globalThis.fetch = st.fetch;
  if (!ORIG_SI) { ORIG_SI = globalThis.setInterval; ORIG_CI = globalThis.clearInterval; }
  globalThis.setInterval = (fn, ms) => { const t = ORIG_SI(fn, ms); TIMERS.push(t); return t; };
  globalThis.clearInterval = (t) => { try { if (t) t._cleared = true; } catch { /* ignore */ } return ORIG_CI(t); };
  RT = rt;
  const tree = rt.mount(T2.PrwProgressBody, { sessionId: "sess-1", actions: { openResource() {} } });
  const settled = await rt.settle(25);
  return { tree, settled };
}
function cleanup(st, rt, origFetch) { try { rt.unmount(); } catch { /* ignore */ } if (ORIG_SI) { globalThis.setInterval = ORIG_SI; globalThis.clearInterval = ORIG_CI; } for (const t of TIMERS) { try { clearInterval(t); } catch { /* ignore */ } } TIMERS.length = 0; globalThis.fetch = origFetch; delete globalThis.document; RT = null; }
const toSettings = async (rt, tree) => { find(tree, n => n.type === "button" && n.props["data-prw-tab"] === "settings")[0].props.onClick(); return rt.settle(25); };

test("stateful refresh bar: shows last success time + countdown, manual refresh reloads, failures keep the last success time and mark 可能已过期, foreground return refreshes", async () => {
  const origFetch = globalThis.fetch; const rt = harness();
  let st = null;
  try {
    st = mockApi({ consent: "accepted" });
    const handlers = {};
    globalThis.document = { visibilityState: "visible", addEventListener: (t, fn) => { handlers[t] = fn; }, removeEventListener: () => {} };
    const { settled } = await mount(st, rt);
    let tree = settled;
    const lastNode = () => byAttr(tree, "data-prw-refresh-last", "true")[0];
    assert.ok(lastNode(), "refresh bar present");
    const lt = text(lastNode());
    assert.ok(/上次刷新 \d{2}:\d{2}:\d{2} · 下次 \d+s/.test(lt), lt);
    assert.equal(byAttr(tree, "data-prw-refresh-error", "true").length, 0, "no failure banner on success");
    assert.equal(byAttr(tree, "data-prw-refresh-stale", "true").length, 0, "not stale right after a success");
    const before = st.calls.filter(c => c.path === "/api/prw-progress/tasks").length;
    byAttr(tree, "data-prw-refresh-now", "true")[0].props.onClick();
    tree = await rt.settle(25);
    assert.ok(st.calls.filter(c => c.path === "/api/prw-progress/tasks").length > before, "manual refresh reloads the task list");
    // foreground return refreshes immediately
    assert.equal(typeof handlers.visibilitychange, "function", "visibilitychange listener registered");
    const visBefore = st.calls.filter(c => c.path === "/api/prw-progress/tasks").length;
    handlers.visibilitychange();
    tree = await rt.settle(25);
    assert.ok(st.calls.filter(c => c.path === "/api/prw-progress/tasks").length > visBefore, "foreground refresh triggers a reload");
    // failure: keep last success time, warn honestly, then mark stale after repeated failures
    const lastText = text(lastNode());
    st.failPaths.add("/api/prw-progress/models");
    byAttr(tree, "data-prw-refresh-now", "true")[0].props.onClick();
    tree = await rt.settle(25);
    const err = byAttr(tree, "data-prw-refresh-error", "true")[0];
    assert.ok(err && text(err).includes("刷新失败 · 数据可能已过期，点击“立即刷新”重试"), err ? text(err) : "no error node");
    assert.equal(text(lastNode()).split(" · 下次")[0], lastText.split(" · 下次")[0], "last successful time is preserved on failure");
    byAttr(tree, "data-prw-refresh-now", "true")[0].props.onClick();
    tree = await rt.settle(25);
    assert.ok(byAttr(tree, "data-prw-refresh-stale", "true")[0], "repeated failures mark the data as possibly stale");
  } finally { cleanup(st, rt, origFetch); }
});

test("stateful paid fallback save: validates against the live models view, posts the exact Host body, then uses the Host response (no optimistic update)", async () => {
  const origFetch = globalThis.fetch; const rt = harness();
  let st = null;
  try {
    st = mockApi({ consent: "accepted" });
    const { settled } = await mount(st, rt);
    let tree = await toSettings(rt, settled);
    const panel = () => byAttr(tree, "data-prw-paid-fallback", "true")[0];
    assert.ok(panel(), "paid panel rendered in settings");
    const sel = byAttr(panel(), "data-prw-paid-fallback-select", "true")[0];
    assert.equal(sel.props.disabled, false);
    sel.props.onChange({ target: { value: JSON.stringify({ provider: "provA", model: "paid-1" }) } });
    tree = await rt.settle(10);
    const save = byAttr(panel(), "data-prw-paid-fallback-save", "true")[0];
    assert.equal(save.props.disabled, false, "listed pick enables save");
    const getsBefore = st.modelGets().length;
    save.props.onClick();
    tree = await rt.settle(25);
    assert.ok(st.modelGets().length > getsBefore, "re-reads the live models view before saving");
    const post = st.calls.filter(c => c.path === "/api/prw-progress/models" && c.method === "POST").at(-1);
    assert.deepEqual(post.body, { sessionId: "sess-1", action: "set-paid-fallback", route: { provider: "provA", model: "paid-1" } });
    assert.ok(text(byAttr(panel(), "data-prw-paid-notice", "true")[0]).includes("已保存付费兜底"), "success notice comes from the Host response");
    assert.ok(text(byAttr(panel(), "data-prw-paid-route", "true")[0]).includes("provA / paid-1"));
    assert.ok(text(byAttr(panel(), "data-prw-paid-source", "true")[0]).includes("用户手动设置（之后不再自动改）"));
  } finally { cleanup(st, rt, origFetch); }
  const rt2 = harness();
  let st2 = null;
  try {
    st2 = mockApi({ consent: "accepted" });
    const { settled } = await mount(st2, rt2);
    let tree = await toSettings(rt2, settled);
    const sel = byAttr(tree, "data-prw-paid-fallback-select", "true")[0];
    sel.props.onChange({ target: { value: JSON.stringify({ provider: "provA", model: "paid-1" }) } });
    tree = await rt2.settle(10);
    st2.allowed = [{ provider: "provA", model: "free-1" }];
    byAttr(tree, "data-prw-paid-fallback-save", "true")[0].props.onClick();
    tree = await rt2.settle(25);
    assert.equal(st2.calls.filter(c => c.path === "/api/prw-progress/models" && c.method === "POST").length, 0, "no POST when the pick is not in the live whitelist");
    assert.ok(text(byAttr(tree, "data-prw-paid-error", "true")[0]).includes("不在实时允许模型列表（allowedModels）"), "real error shown");
    st2.modelsPostFail = true;
    st2.allowed = ALLOWED;
    byAttr(tree, "data-prw-paid-fallback-save", "true")[0].props.onClick();
    tree = await rt2.settle(25);
    assert.ok(text(byAttr(tree, "data-prw-paid-error", "true")[0]).includes("保存失败"), "Host rejection surfaces the real error");
    assert.equal(byAttr(tree, "data-prw-paid-notice", "true").length, 0, "no optimistic success notice");
  } finally { cleanup(st2, rt2, origFetch); }
});

test("stateful project page consumes executionView (not the legacy execution field) and marks list rows with warningCount", async () => {
  const origFetch = globalThis.fetch; const rt = harness();
  let st = null;
  try {
    st = mockApi({ consent: "accepted", detail: taskDetail({ warnings: ["字段 X 缺失，已按默认展示"], degraded: true }) });
    const { settled } = await mount(st, rt);
    const tree = settled;
    assert.ok(byAttr(tree, "data-prw-refresh-bar", "true")[0], "refresh bar rendered on the project tab");
    assert.ok(text(tree).includes("视图中任务"), "renders the Host executionView tree");
    assert.ok(!text(tree).includes("旧执行树"), "legacy execution field does not override the view");
    const warn = byAttr(tree, "data-prw-consistency-warning", "true")[0];
    assert.ok(warn && text(warn).includes("计划明细 50% · 可能未同步（相差 20 个百分点）"), warn ? text(warn) : "no warning node");
    const banner = byAttr(tree, "data-prw-warnings", "true")[0];
    assert.ok(banner && banner.props.open !== true, "plain warnings banner present and collapsed");
    const opt = find(tree, n => n.type === "option" && String(n.props?.title || "").includes("数据兼容提示"))[0];
    assert.ok(opt, "task option carries the warning count in its title");
    assert.ok(String(text(opt)).includes("⚠"), "task option shows the lightweight warning sign");
  } finally { cleanup(st, rt, origFetch); }
});

// ---------- PM-38b regression: React child safety (real production crash: React #31 blank settings page) ----------

const BAD_OBJ = { stage: "S", current: "C", next: "N", updated: "U", warnings: ["w"], degraded: true };
function realShapedSettingsModel() {
  const md = modelsView({ lead: { readonly: true, route: null, note: { ...BAD_OBJ } } });
  const base = settingsModel(md, { paidError: "pe", paidNotice: "pn", paidDraft: JSON.stringify({ provider: "provA", model: "paid-1" }) });
  base.logs = [
    { ts: "2026-12-29T17:59:31.944+08:00", actor: "pm", type: "issue", message: "阶段运行记录", data: { kind: "run-record", runType: "阶段", result: "pass", summary: "s", detail: { ...BAD_OBJ }, files: ["f.md"] } },
    { ts: "2026-12-29T17:58:00.000+08:00", actor: "wh", type: "issue", message: "health", data: { kind: "run-record", detail: { stage: "v10", version: 10, gui: true } } },
  ];
  base.watchdogLog = [{ at: 1, result: "normal", taskId: "t", summary: { stage: "sw" }, detail: { ...BAD_OBJ } }];
  base.consent = { ...base.consent, terms: [{ ...BAD_OBJ }, "2. 正常条款"] };
  base.autoFeedback = { enabled: true, tokenAvailable: true, tokenSource: "s", stats: { uploaded: 1, failed: 1, lastIssueUrl: { ...BAD_OBJ }, nextRetryAt: "not-a-date", lastErrorCode: "c" }, records: [{ fingerprint: { ...BAD_OBJ }, status: "failed", lastError: "e", draftFile: "d.md", issueUrl: { ...BAD_OBJ } }] };
  base.freeError = { ...BAD_OBJ };
  base.retryMessage = { ...BAD_OBJ };
  base.fbResult = { file: { ...BAD_OBJ }, markdown: "m", upload: { status: "uploaded", issueUrl: { ...BAD_OBJ }, markdown: { ...BAD_OBJ } } };
  return base;
}

test("PM-38b regression: settings with real-shaped structured run-record/watchdog/model/log data has ZERO plain-object React children (React #31 class) and shows the objects as text", () => {
  let tree = null;
  assert.doesNotThrow(() => { tree = T.renderSettingsPage(realShapedSettingsModel()); });
  const leaks = plainObjectChildren(tree);
  assert.deepEqual(leaks.map(x => x.keys), [], "plain objects must never be React children: " + JSON.stringify(leaks.slice(0, 3).map(x => ({ p: x.path, k: x.keys }))));
  const t = text(tree);
  assert.ok(t.includes('"stage":"S"') && t.includes('"degraded":true'), "object run-record detail is rendered as readable text, not as an object child");
  assert.ok(t.includes("查看说明 ▸"), "normal settings content still renders after the offending records");
  assert.equal(byAttr(tree, "data-prw-paid-fallback", "true").length, 1, "paid fallback panel still renders");
  assert.ok(t.includes("下次重试：not-a-date") || t.includes("下次重试：—"), "unparseable nextRetryAt does not throw");
  assert.equal(T.safeText({ a: 1 }), '{"a":1}', "safeText stringifies objects for text children");
  const recs = T.deriveRunRecords([{ ts: "2026-12-29T17:59:31.944+08:00", actor: "pm", type: "issue", message: "m", data: { kind: "run-record", detail: { ...BAD_OBJ }, summary: { stage: "x" }, result: { ok: true } } }], null, [{ at: 1, result: "normal", summary: "s", detail: { ...BAD_OBJ } }]);
  assert.equal(recs.length, 2);
  for (const r of recs) for (const k of ["type", "result", "summary", "detail"]) assert.equal(typeof r[k], "string", "run-record field " + k + " is always text");
  assert.ok(recs.some(r => r.detail.includes('"stage":"S"')), "object detail is JSON text in the record model");
});

test("PM-38b stateful strict-React regression: switching to 设置 with object run-record/watchdog details does not throw and renders the settings page", async () => {
  const origFetch = globalThis.fetch; const rt = harness();
  let st = null;
  try {
    const detail = taskDetail({});
    detail.log = [
      { ts: "2026-12-29T17:59:31.944+08:00", actor: "pm", type: "issue", message: "阶段运行记录", data: { kind: "run-record", runType: "阶段", result: "pass", summary: "s", detail: { ...BAD_OBJ }, files: ["f.md"] } },
      { ts: "2026-12-29T17:58:00.000+08:00", actor: "wh", type: "issue", message: "health", data: { kind: "run-record", detail: { stage: "v10", version: 10, gui: true } } },
    ];
    detail.watchdogLog = [{ at: 1, result: "normal", taskId: "demo", summary: "s", detail: { ...BAD_OBJ } }];
    st = mockApi({ consent: "accepted", detail });
    const { settled } = await mount(st, rt);
    const tab = find(settled, n => n.type === "button" && n.props["data-prw-tab"] === "settings")[0];
    assert.ok(tab, "settings tab button present");
    tab.props.onClick();
    const tree = await rt.settle(25); // strict createElement throws here if any plain object reaches a child position
    assert.equal(byAttr(tree, "data-prw-page", "settings").length, 1, "settings page rendered (not blank) after the tab switch");
    const t = text(tree);
    assert.ok(t.includes("付费兜底（可能收费）"), "paid fallback section visible");
    assert.ok(t.includes('"stage":"S"'), "structured record detail is shown as text in 运行记录");
  } finally { cleanup(st, rt, origFetch); }
});
