// P2-B production UI tests (fake React renderer in Node, NOT a real GUI):
// free PRW five states + failure, per-role routes/chips, Lead read-only, buttons/disabled state,
// honest wording / no demo data, and legacy status.freePrw never activating a plan.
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
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import(new URL("../client.js?p2b-ui-test=" + Date.now(), import.meta.url).href);
delete globalThis.window;
const plugin = loaded[0].factory((name) => { if (name === "react") return fakeReact; throw new Error(`unexpected client require: ${name}`); });
const T = plugin.__test;

function textOf(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const n of node) textOf(n, out); return out; }
  if (typeof node === "object") textOf(node.props?.children, out);
  return out;
}
const text = (node) => textOf(node).join("");
function find(node, pred, out = []) { if (!node || typeof node !== "object") return out; if (Array.isArray(node)) { node.forEach(n => find(n, pred, out)); return out; } if (pred(node)) out.push(node); find(node.props?.children, pred, out); return out; }

const KICKER = "免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）";
const FREE_ROUTE = { provider: "provA", model: "free-1" };
const PAID_ROUTE = { provider: "provA", model: "paid-1" };
const CAND_ROUTE = { provider: "provA", model: "free-2" };
const ALLOWED = [FREE_ROUTE, PAID_ROUTE, CAND_ROUTE];
const AT = 1798429500000;
const LEAD_NOTE = "Lead 实际路由只读（DSH 原生选择器管理）；PRW 不写/不自动切/不保证免费，请在 /model 或 composer 改";
const LEAD_NONE = "当前 Lead 路由暂不可读取；请在 /model 或 composer 查看（PRW 不写/不保证免费）";

function roleEntry(role, over = {}) {
  return { pin: null, state: "default", source: "default", effective: null, verified: false, degraded: false, observed: [], note: "", ...over };
}
function freeView(over = {}) {
  const roles = over.roles || { PM: roleEntry("PM"), Review: roleEntry("Review"), WH: roleEntry("WH") };
  return { ok: true, writable: true, rootKey: "s", enabled: false, state: "OFF", verifiedAt: null, label: "", kicker: KICKER, roles, lead: { readonly: true, route: null, note: "" }, lastError: null, verifyError: null, lastCheckAt: null, nextCheckAt: null, fastChecks: 0, lastFast: null, candidates: [], pendingVerify: null, manualVerifyFailures: {}, verifiedRoutes: [], invalidated: [], notes: {}, ...over };
}
function autoRole() { return roleEntry("PM", { source: "free", effective: { ...FREE_ROUTE }, verified: true }); }
function modelsFor(free, over = {}) {
  const allowed = over.allowed || ALLOWED;
  const roles = {};
  for (const role of ["PM", "Review", "WH"]) {
    const fr = (free && free.roles && free.roles[role]) || {};
    const pin = fr.pin || null;
    roles[role] = { pin, state: pin ? (allowed.some(x => x.provider === pin.provider && x.model === pin.model) ? "manual" : "unavailable") : "default", source: fr.source, effective: fr.effective ?? null, verified: fr.verified === true, degraded: fr.degraded === true, observed: fr.observed || [], freeNote: fr.note || null };
  }
  return { ok: over.ok !== false, writable: over.writable !== false, rootKey: "s", allowed, allowedStatus: over.allowedStatus || "ok", roles, lead: over.lead || { readonly: true, route: null, note: LEAD_NONE }, free, ...(over.error ? { error: over.error } : {}), ...(over.raw || {}) };
}
function settingsModel(models, extra = {}) {
  return {
    status: { title: "Demo", stage: "build", percent: 30, freePrw: extra.statusFree === true },
    prefs: { ...T.DEFAULT_PREFS }, consent: { status: "accepted", termsVersion: "v", termsHash: "h", terms: ["1. 测试条款"] },
    autoAdvance: { enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: { lastCheckAt: AT, lastCheckResult: "normal", nextCheckAt: AT + 300000, lastError: null, recent: [] } },
    autoFeedback: { enabled: false, stats: {}, records: [] },
    models, saving: extra.saving === true, retryMessage: "", freeError: extra.freeError || "",
    logs: [], logForm: { actor: "Lead", type: "decision", message: "", evidence: "" }, rulesText: "", rulesSaved: false,
    fbForm: { type: "bug", title: "", description: "", steps: "", expected: "", contact: "", submissionId: "", result: null }, fbResult: null,
    onChangePref() {}, onToggleFreePrw() {}, onRevalidateFreePrw() {}, onCancelFreePrw() {}, onAdoptCandidate() {}, onToggleAutoAdvance() {}, onToggleAutoFeedback() {}, onRetryFeedback() {}, onRetryRecord() {},
    onSubmitLog() {}, onLogForm() {}, onSaveRules() {}, onRulesText() {}, onFbForm() {}, onSubmitFeedback() {}, onChangeModel() {}, ...(extra.handlers || {}),
  };
}
function render(models, extra = {}) { return T.renderSettingsPage(settingsModel(models, extra)); }
const panelOf = (tree) => find(tree, n => n.props && n.props["data-prw-free-panel"] === "true")[0];
const bannerOf = (tree) => find(tree, n => n.props && n.props["data-prw-free-banner"] === "true")[0];
const sw = (tree) => find(tree, n => n.props && n.props["data-prw-free-switch"] === "true")[0];
const roleState = (tree, role) => find(tree, n => n.props && n.props["data-prw-free-role-state"] === role)[0];
const btn = (tree, attr) => find(tree, n => n.props && n.props[attr])[0];
const kickerOf = (tree) => find(tree, n => n.props && n.props["data-prw-free-kicker"] === "true")[0];

const silentFree = () => freeView({ enabled: true, state: "FREE_SILENT", verifiedAt: AT + 1000, roles: { PM: autoRole(), Review: autoRole(), WH: autoRole() }, verifiedRoutes: [{ provider: FREE_ROUTE.provider, model: FREE_ROUTE.model, roles: ["PM", "Review", "WH"], source: "full", at: AT + 1000 }] });
const detectingFree = () => freeView({ enabled: true, state: "DETECTING_FULL", roles: { PM: roleEntry("PM"), Review: roleEntry("Review"), WH: roleEntry("WH") } });
const reviewingRole = () => roleEntry("Review", { pin: { ...PAID_ROUTE }, source: "manual", effective: { ...PAID_ROUTE }, verified: false, degraded: true });
const degradedFree = () => freeView({ enabled: true, state: "DEGRADED_FAST_WATCH", verifiedAt: AT + 1000, roles: { PM: autoRole(), Review: reviewingRole(), WH: autoRole() }, verifiedRoutes: [{ provider: FREE_ROUTE.provider, model: FREE_ROUTE.model, roles: ["PM", "WH"], source: "full", at: AT + 1000 }], candidates: [{ provider: CAND_ROUTE.provider, model: CAND_ROUTE.model, parametersB: 120, probeState: "ok", at: AT + 2000 }], lastFast: { at: AT + 3000, durationMs: 1200, anyUnknown: true, results: { openrouter: { status: "candidate", reason: null, freeCount: 2, eligible: 2 }, "opencode-go": { status: "unknown", reason: "probe_inconclusive", freeCount: 1, eligible: 1 } }, candidates: [], allowedStatus: "ok" }, fastChecks: 2, nextCheckAt: AT + 243000, verifyError: { code: "free_verify_failed", role: "Review", provider: "provA", model: "paid-1", reason: "http_429", at: AT + 2500 } });
const verifyingFree = () => freeView({ enabled: true, state: "VERIFYING_RECOVERY", roles: { PM: autoRole(), Review: roleEntry("Review", { pin: { ...CAND_ROUTE }, source: "manual", effective: { ...CAND_ROUTE }, verified: false, degraded: true }), WH: autoRole() }, pendingVerify: { kind: "manual", role: "Review", provider: CAND_ROUTE.provider, model: CAND_ROUTE.model, startedAt: AT + 4000 }, candidates: [{ provider: CAND_ROUTE.provider, model: CAND_ROUTE.model, parametersB: 120, probeState: "ok", at: AT + 2000 }] });
const failedFree = () => freeView({ enabled: false, state: "OFF", lastError: { code: "free_no_qualified_models", message: "本次完整检测没有合格免费模型", at: AT + 5000, roles: ["PM"], blocked: [{ provider: "provA", model: "free-1", role: "PM", reason: "http_429" }], allowedStatus: "ok" } });

test("OFF: single real switch is unchecked and enableable (when writable), zero-scan banner, revalidate hidden, no cancel button, kicker and honest notes present", () => {
  const tree = render(modelsFor(freeView()));
  const s = sw(tree); assert.equal(s.props.checked, false); assert.equal(s.props.disabled, false); assert.equal(s.props["aria-label"], "免费 PRW 开关");
  assert.equal(typeof s.props.onChange, "function");
  assert.ok(text(bannerOf(tree)).includes("未启用（默认/手动）· 零扫描"));
  assert.equal(btn(tree, "data-prw-free-revalidate"), undefined, "OFF does not render revalidate (no scanning/verification)");
  assert.equal(btn(tree, "data-prw-free-cancel"), undefined, "the cancel/close button is removed");
  assert.equal(find(tree, n => n.props && n.props["data-prw-free-switch"] === "true").length, 1, "exactly one free PRW switch (single entry)");
  assert.equal(text(kickerOf(tree)), KICKER);
  const all = text(tree);
  for (const k of ["FREE_SILENT 期间 provider 可能静默转收费", "快检不是计费监控，不承诺长期免费", "不保证 Lead 免费", "不替换手动 pin", "不静默回落默认付费", "自动推进看门狗不扫免费", "OFF 下不扫描、不验证、不设定时"]) assert.ok(all.includes(k), "honest notes include: " + k);
  assert.ok(all.includes("默认未验证 · 可能收费"), "OFF default roles are honestly labelled not verified / may cost");
});

test("DETECTING_FULL: switch checked, no free claim, auto roles show detection-blocked chips, revalidate disabled, no cancel button", () => {
  const tree = render(modelsFor(detectingFree()));
  assert.equal(sw(tree).props.checked, true);
  const b = text(bannerOf(tree)); assert.ok(b.includes("完整检测中…（尚未验证，不宣称免费）")); assert.ok(!b.includes("免费优先已生效"));
  for (const role of ["PM", "Review", "WH"]) { const t = text(roleState(tree, role)); assert.ok(t.includes("（检测中，未分配）") && t.includes("降级"), `role ${role} short state: ${t}`); }
  assert.ok(text(tree).includes("检测中·未验证（新派发暂被阻止）"), "full detection-blocked chip stays available in the folded model notes");
  assert.equal(btn(tree, "data-prw-free-revalidate").props.disabled, true, "revalidate is single-flight; disabled while detecting");
  assert.equal(btn(tree, "data-prw-free-cancel"), undefined, "no cancel button (removed single-entry cleanup)");
  assert.ok(!text(tree).includes("已验证免费（本次运行"));
});

test("FREE_SILENT: banner shows silent zero-scan with verified time; auto roles show real effective route + verified chip; buttons call real handlers", () => {
  let calls = [];
  const handlers = { onRevalidateFreePrw: () => calls.push("revalidate"), onToggleFreePrw: (v) => calls.push("toggle:" + v) };
  const tree = render(modelsFor(silentFree()), { handlers });
  assert.equal(sw(tree).props.checked, true);
  const b = text(bannerOf(tree)); assert.ok(b.includes("免费优先已生效 · 静默：零扫描/无定时") && b.includes("验证时间"), b);
  for (const role of ["PM", "Review", "WH"]) { const t = text(roleState(tree, role)); assert.ok(t.includes("provA / free-1") && t.includes("已验证"), `role ${role} short state: ${t}`); assert.ok(!t.includes("检测中")); }
  assert.ok(text(tree).includes("免费自动分配·已验证免费（本次运行；仅新派发）"), "full verified-free chip stays in the folded model notes");
  const rv = btn(tree, "data-prw-free-revalidate"); assert.equal(rv.props.disabled, false, "FREE_SILENT may ask for explicit revalidate (Host decides if there is a target)");
  assert.equal(btn(tree, "data-prw-free-cancel"), undefined, "cancel button removed");
  rv.props.onClick(); sw(tree).props.onChange({ target: { checked: false } });
  assert.deepEqual(calls, ["revalidate", "toggle:false"]);
  assert.ok(text(tree).includes("静默中：零扫描、无定时；Lead 仍可能收费，不触发检测。provider 若中途静默转收费，本状态不会知道。"));
  assert.equal(find(tree, n => n.props && n.props["data-prw-free-candidate"]).length, 0, "no fabricated candidates");
});

test("DEGRADED_FAST_WATCH: manual non-qualified pin coexists with auto-verified roles; fast-check results/candidates real; only the manual unverified role gets an adopt button calling the real handler with real route", () => {
  const calls = [];
  const handlers = { onAdoptCandidate: (role, route) => calls.push([role, route]) };
  const tree = render(modelsFor(degradedFree()), { handlers });
  const b = text(bannerOf(tree)); assert.ok(b.includes("降级 · 每 300s 快检（仅已验证角色免费）") && b.includes("下次快检"), b);
  const pm = text(roleState(tree, "PM")), rv = text(roleState(tree, "Review")), wh = text(roleState(tree, "WH"));
  assert.ok(pm.includes("provA / free-1") && pm.includes("已验证"), pm);
  assert.ok(wh.includes("已验证"), wh);
  assert.ok(rv.includes("provA / paid-1") && rv.includes("降级"), rv);
  assert.ok(text(tree).includes("免费自动分配·已验证免费（本次运行；仅新派发）") && text(tree).includes("手动固定·非已验证免费（按手动 pin 派发；触发降级）"), "full role chips stay in the folded model notes");
  const fast = text(find(tree, n => n.props && n.props["data-prw-free-fast-watch"] === "true")[0]);
  for (const k of ["快检（仅降级态）", "openrouter=candidate", "opencode-go=unknown", "存在 unknown（不当作无免费）", "累计快检 2 次", "不授予 verified、不替换手动 pin"]) assert.ok(fast.includes(k), "fast line: " + k);
  assert.ok(text(find(tree, n => n.props && n.props["data-prw-free-candidate"] === "provA|free-2")[0]).includes("probe ok · 120B；仅提示，不授予 verified"));
  const adopt = find(tree, n => n.props && n.props["data-prw-free-adopt"]);
  assert.equal(adopt.length, 1, "adopt button only for a manually pinned, unverified role (not for auto roles)");
  assert.equal(adopt[0].props["data-prw-free-adopt"], "Review|provA|free-2");
  assert.ok(text(adopt[0]).includes("把 Review 手动 pin 改选为候选（触发定向完整复验）"));
  assert.equal(adopt[0].props.disabled, false);
  adopt[0].props.onClick(); assert.deepEqual(calls, [["Review", { provider: "provA", model: "free-2" }]]);
  assert.equal(btn(tree, "data-prw-free-revalidate").props.disabled, false);
  assert.equal(btn(tree, "data-prw-free-cancel"), undefined);
  assert.ok(text(panelOf(tree)).includes("复验失败（未授予 verified；保持当前 pin/降级，不付费兜底）"));
  const failedChip = render(modelsFor(freeView({ ...degradedFree(), manualVerifyFailures: { Review: "http_429" } })));
  assert.ok(text(roleState(failedChip, "Review")).includes("降级"), "short state shows degraded");
  assert.ok(text(failedChip).includes("验证失败：http_429"), "manual verification failure reason stays available in the folded notes (honest)");
});

test("VERIFYING_RECOVERY: shows pending target and recovery-not-active banner; revalidate disabled while single-flight, no cancel button", () => {
  const tree = render(modelsFor(verifyingFree()));
  const b = text(bannerOf(tree)); assert.ok(b.includes("恢复验证中（定向完整复验，不复用旧 smoke；尚未生效）") && b.includes("目标：Review"), b);
  const rv = text(roleState(tree, "Review")); assert.ok(rv.includes("provA / free-2") && rv.includes("降级"), rv);
  assert.ok(text(roleState(tree, "PM")).includes("已验证"));
  assert.ok(text(tree).includes("手动固定·非已验证免费（按手动 pin 派发；触发降级）"), "full role chip in folded notes");
  assert.equal(btn(tree, "data-prw-free-revalidate").props.disabled, true);
  assert.equal(btn(tree, "data-prw-free-cancel"), undefined);
  assert.ok(!text(tree).includes("免费优先已生效"));
});

test("enable failure: stays OFF/unchecked, shows lastError code/cause/blocked/role list, still never claims active or verified", () => {
  const tree = render(modelsFor(failedFree()), { statusFree: true });
  const s = sw(tree); assert.equal(s.props.checked, false); assert.equal(s.props.disabled, false, "writable, so the user can retry enabling");
  const b = text(bannerOf(tree)); assert.ok(b.includes("未生效 / 开启失败（保持 OFF，不宣称免费）"), b);
  const err = text(find(tree, n => n.props && n.props["data-prw-free-last-error"] === "true")[0]);
  for (const k of ["开启失败：本次完整检测没有合格免费模型", "free_no_qualified_models", "未覆盖角色：PM", "provA/free-1 http_429"]) assert.ok(err.includes(k), "lastError: " + k);
  assert.ok(text(find(tree, n => n.props && n.props["data-prw-free-switch-state"] === "true")[0]).includes("开启失败"));
  assert.ok(text(tree).includes("旧 status.freePrw 标记·未生效（不产生活动计划，以当前免费状态为准）"), "legacy flag is explicitly non-active");
  assert.ok(!text(tree).includes("免费优先已生效"));
  for (const role of ["PM", "Review", "WH"]) assert.ok(text(roleState(tree, role)).includes("默认"));
  assert.ok(text(tree).includes("默认未验证 · 可能收费"), "full default/unverified chip stays in the folded notes");
});

test("old status.freePrw never drives the switch: enabled derives only from md.free.enabled; status.freePrw=false + enabled FREE_SILENT still active", () => {
  const off = render(modelsFor(freeView()), { statusFree: true });
  assert.equal(sw(off).props.checked, false);
  assert.ok(text(off).includes("旧 status.freePrw 标记·未生效"));
  assert.ok(!text(off).includes("免费优先已生效"));
  const on = render(modelsFor(silentFree()), { statusFree: false });
  assert.equal(sw(on).props.checked, true);
  assert.ok(text(bannerOf(on)).includes("免费优先已生效"));
  assert.ok(!text(on).includes("旧 status.freePrw 标记·未生效"));
});

test("Lead row: real observed route + one native-selector sentence; no 'read-only' wording, no Lead select; PM/Review/WH selects remain", () => {
  const tree = render(modelsFor(silentFree(), { lead: { readonly: true, route: { provider: "provB", model: "lead-paid" }, at: AT, source: "model.current", note: LEAD_NOTE } }));
  const card = find(tree, n => n.props && n.props["data-prw-model-card"] === "true")[0];
  const ct = text(card);
  assert.ok(ct.includes("provB / lead-paid"), "real Lead route shown");
  assert.ok(ct.includes("在 DSH 原生选择器（/model 或 composer）里改。"), "one native-selector sentence shown");
  assert.ok(!ct.includes("只读"), "no read-only wording in the Lead row");
  assert.equal(find(card, n => n.type === "select" && /Lead/.test(String(n.props["aria-label"] || ""))).length, 0, "no Lead select");
  assert.deepEqual(find(card, n => n.type === "select" && n.props["data-prw-model-role"]).map(x => x.props["data-prw-model-role"]), ["PM", "Review", "WH"], "role selects keep their order; the paid fallback select is not one of them");
  assert.equal(find(card, n => n.type === "select" && n.props["data-prw-paid-fallback-select"] === "true").length, 1, "paid fallback select renders inside the model card");
  assert.ok(!ct.includes("预览版"));
});

test("missing / errored / unknown free view: honest unavailable state, switch + actions disabled, never claims active, no fake data; writable=false disables controls", () => {
  const variants = [
    ["no models", undefined],
    ["models error", { ok: false, error: "boom", allowed: [], roles: {} }],
    ["legacy unavailable free", modelsFor({ state: "unavailable" })],
    ["unknown state", modelsFor(freeView({ enabled: true, state: "SOMETHING_NEW" }))],
  ];
  for (const [name, models] of variants) {
    const tree = render(models);
    const s = sw(tree);
    assert.equal(s.props.checked, false, name + ": not checked");
    assert.equal(s.props.disabled, true, name + ": free switch disabled when state is unavailable/unknown");
    assert.ok(text(bannerOf(tree)).includes("免费状态不可用/未知（以插件宿主返回为准）"), name + ": honest banner");
    assert.equal(btn(tree, "data-prw-free-revalidate"), undefined, name + ": no revalidate when unavailable");
    assert.equal(btn(tree, "data-prw-free-cancel"), undefined, name + ": no cancel button");
    const all = text(tree);
    assert.ok(!all.includes("免费优先已生效"), name + ": no active claim");
    assert.ok(!all.includes("免费自动分配·已验证免费"), name + ": no fake verified role");
    assert.equal(find(tree, n => n.props && (n.props["data-prw-free-candidate"] || n.props["data-prw-free-adopt"])).length, 0, name + ": no fake candidates");
    for (const k of ["provider-a", "model-fast", "model-free-2", "provider-b", "model-pro"]) assert.ok(!all.includes(k), name + ": no demo model names");
  }
  const ro = render(modelsFor(degradedFree(), { writable: false }));
  assert.equal(sw(ro).props.disabled, true, "read-only session (child) cannot toggle free PRW");
  assert.equal(btn(ro, "data-prw-free-cancel"), undefined);
  assert.equal(btn(ro, "data-prw-free-revalidate").props.disabled, true);
  assert.equal(find(ro, n => n.props && n.props["data-prw-free-adopt"])[0].props.disabled, true, "adopt disabled when not writable");
  assert.equal(find(ro, n => n.type === "select" && n.props["data-prw-model-role"]).every(x => x.props.disabled === true), true);
  const busy = render(modelsFor(silentFree()), { saving: true });
  assert.equal(sw(busy).props.disabled, true); assert.equal(btn(busy, "data-prw-free-cancel"), undefined); assert.equal(btn(busy, "data-prw-free-revalidate").props.disabled, true);
});

test("forbidden wording / demo-only data never appear in any rendered state; local freeError (mapped action error) is shown as status", () => {
  const states = { OFF: freeView(), DETECTING_FULL: detectingFree(), FREE_SILENT: silentFree(), DEGRADED_FAST_WATCH: degradedFree(), VERIFYING_RECOVERY: verifyingFree(), FAILED: failedFree() };
  const forbidden = /全员免费|永久免费|所有角色都免费|绝不转收费|演示场景|模拟复验|模拟一次|预览版|待用户确认|provider-a|model-fast|model-free-2|provider-b|model-pro/;
  for (const [name, free] of Object.entries(states)) {
    const all = text(render(modelsFor(free)));
    assert.ok(!forbidden.test(all), `${name} renders forbidden wording/demo data: ` + (all.match(forbidden) || []).join(","));
    assert.ok(all.includes(KICKER), name + ": kicker shown");
    assert.ok(all.includes("FREE_SILENT 期间 provider 可能静默转收费"), name + ": silent blind spot disclosed");
    assert.ok(!all.includes("data-free2-scene"), name + ": no demo scene controls");
  }
  const err = render(modelsFor(silentFree()), { freeError: T.makeT("zh")(T.FREE_ACTION_ERRORS.free_no_revalidate_target) });
  assert.ok(text(find(err, n => n.props && n.props["data-prw-free-error"] === "true")[0]).includes("没有需要重新验证的目标（当前选择已验证或无可复验目标）"));
  assert.equal(T.makeT("zh")(T.FREE_ACTION_ERRORS.free_prw_not_enabled), "免费 PRW 未启用");
  assert.ok(T.makeT("zh")(T.FREE_ACTION_ERRORS.free_verify_in_progress).includes("进行中"));
  assert.ok(T.makeT("zh")(T.FREE_ACTION_ERRORS.model_not_allowed).includes("allowedModels"));
  // English mapped errors (localized at render time)
  assert.equal(T.makeT("en")(T.FREE_ACTION_ERRORS.free_prw_not_enabled), "Free PRW is not enabled");
  assert.ok(T.makeT("en")(T.FREE_ACTION_ERRORS.model_not_allowed).includes("allowedModels"));
});

test("other settings areas unchanged: four switches, 7 prefs folded, fixed rules, feedback form folded, backstage folded, disclaimer and repo footer still render", () => {
  const tree = render(modelsFor(silentFree()));
  const switches = find(tree, n => n.type === "input" && n.props.role === "switch");
  assert.equal(switches.length, 4, "auto-advance, automatic feedback upload, free PRW, automatic off-peak");
  const prefs = find(tree, n => n.type === "details" && n.props["data-prw-display-prefs"] === "true")[0]; assert.ok(prefs); assert.notEqual(prefs.props.open, true);
  assert.equal(find(tree, n => n.type === "input" && n.props["data-pref"]).length, 5);
  assert.equal(find(tree, n => n.type === "select" && n.props["data-pref"]).length, 2);
  assert.ok(find(tree, n => n.props && n.props["data-prw-fixed-rules"] === "true")[0]);
  assert.ok(find(tree, n => n.type === "details" && n.props["data-prw-feedback-form"] === "true")[0]);
  assert.ok(find(tree, n => n.type === "details" && n.props["data-prw-backstage"] === "true")[0]);
  assert.ok(text(tree).includes("免责声明") && text(tree).includes("dsh-prw ↗"));
  assert.equal(find(tree, n => n.type === "a" && n.props.href === "https://github.com/c27g58byzd-dev/prw").length, 1);
});

test("static source: production client.js carries no demo-only scene bar / mock buttons / fake model names, and adds no timers to the free UI", () => {
  for (const k of ["data-free2-scene", "freeSceneBar", "freeTick", "freeVerifyOk", "freeVerifyFail", "模拟复验", "模拟一次", "provider-a", "model-fast", "model-free-2", "model-pro"]) assert.ok(!SOURCE.includes(k), "client.js must not contain demo-only token: " + k);
  assert.equal((SOURCE.match(/setInterval\(/g) || []).length, 1, "only the existing 5s polling interval");
  assert.equal((SOURCE.match(/setTimeout\(/g) || []).length, 1, "only the existing openRunLog focus timer");
  for (const k of ["/api/prw-progress/free-prw", "/api/prw-progress/models"]) assert.ok(SOURCE.includes(k), "real endpoints used: " + k);
  assert.ok(!/status\.freePrw\s*===?\s*true[^\n]*checked/.test(SOURCE), "switch checked never derives from status.freePrw");
});
