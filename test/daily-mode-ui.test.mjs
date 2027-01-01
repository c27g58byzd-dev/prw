// V5/R3 client component/condition tests (Node + fake window/React/ctx; NOT a real GUI test).
// Proves: daily-mode header entry returns null; daily panel returns a neutral tree without PRW controls
// and with zero PRW API calls; prw-lead / other / unknown sessions keep the original button and body.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const TASK_DIR = process.env.PRW_TASK_DIR || path.resolve(REPO, "..", ".dsh", "tasks", "2026-12-27-daily-mode");
const WORK_EVIDENCE = path.join(TASK_DIR, "work", "evidence");

const fakeReact = {
  createElement(type, props, ...children) {
    const merged = { ...(props ?? {}) };
    if (children.length === 1) merged.children = children[0];
    else if (children.length > 1) merged.children = children;
    return { type, props: merged };
  },
  useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
  useEffect() {},
  useCallback(fn) { return fn; },
  useRef(initial) { return { current: initial }; },
};

const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import(new URL("../client.js?ui-test=" + Date.now(), import.meta.url).href);
delete globalThis.window;
assert.equal(loaded.length, 1);
assert.equal(loaded[0].id, "dsh-prw");
const plugin = loaded[0].factory((name) => {
  if (name === "react") return fakeReact;
  throw new Error(`unexpected client require: ${name}`);
});
const T = plugin.__test;
assert.ok(T && T.ProgressPanel && typeof T.makeHeaderButton === "function" && typeof T.sessionPresetOf === "function");

function textOfTree(node, out = []) {
  if (node === null || node === undefined || node === false) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const n of node) textOfTree(n, out); return out; }
  if (typeof node === "object") textOfTree(node.props?.children, out);
  return out;
}

const useSessionsFor = (sessionPreset, { missingSession = false } = {}) => (selector) => selector(missingSession
  ? { byId: {} }
  : { byId: { "s-1": { projectionValues: sessionPreset === undefined ? {} : { agentPreset: sessionPreset } } } });

const EVIDENCE = { at: new Date().toISOString(), kind: "component-condition-node-test (not real GUI)", cases: {} };

test("R3 registered slots stay intact and header button hides only for daily-mode; PRW/unknown keep it", () => {
  const opened = [];
  const tabs = [];
  const slots = [];
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("unexpected fetch in UI condition test"); };
  try {
    const ctx = {
      effect(fn) { fn(); return () => {}; },
      sidebarRight: { openTab(id) { opened.push(id); } },
      sidebarRightTabs: { register(def) { tabs.push(def); return () => {}; } },
      slots: {
        inject(name, cb) { cb(); return () => {}; },
        register(spec, comp) { slots.push({ spec, comp }); return () => {}; },
      },
    };
    plugin.apply(ctx);
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].id, "prw:progress");
    assert.equal(tabs[0].kind, "prw-progress");
    assert.equal(tabs[0].title(), "项目进度");
    const panel = slots.find((s) => s.spec.name === "sidebar.right.pane.tab");
    const header = slots.find((s) => s.spec.name === "conversation.session.header.actions");
    assert.equal(panel.spec.key, "prw:progress");
    assert.equal(panel.comp, T.ProgressPanel);
    assert.equal(header.spec.id, "prw-progress-open");
    assert.equal(header.spec.order, 50);
    assert.equal(header.spec.label, "PRW", "header slot label is language-neutral; button text/title/aria come from the localized component");

    // daily-mode -> null (no usable entry).
    const dailyBtn = header.comp({ sessionId: "s-1", useSessions: useSessionsFor("daily-mode") });
    assert.equal(dailyBtn, null);
    // prw-lead -> original button, still opens the tab.
    const prwBtn = header.comp({ sessionId: "s-1", useSessions: useSessionsFor("prw-lead") });
    assert.ok(prwBtn && prwBtn.type === "button");
    assert.equal(textOfTree(prwBtn).join(""), "项目进度");
    assert.equal(prwBtn.props.title, "打开项目进度侧边栏");
    prwBtn.props.onClick();
    assert.deepEqual(opened, ["prw-progress"]);
    // unknown projection / missing session / other preset -> original button (PRW unchanged).
    const unknownNoPreset = header.comp({ sessionId: "s-1", useSessions: useSessionsFor(undefined) });
    const unknownMissing = header.comp({ sessionId: "s-1", useSessions: useSessionsFor(undefined, { missingSession: true }) });
    const standard = header.comp({ sessionId: "s-1", useSessions: useSessionsFor("standard") });
    for (const b of [unknownNoPreset, unknownMissing, standard]) {
      assert.ok(b && b.type === "button");
      assert.equal(textOfTree(b).join(""), "项目进度");
    }
    EVIDENCE.cases.header = { daily: dailyBtn === null ? "null" : "element", prwShows: true, prwOpensTab: opened.slice(), unknownNoPresetShows: true, unknownMissingSessionShows: true, standardShows: true };
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("R3 panel: daily-mode renders only the neutral single-line hint, no PRW body/controls, zero fetch; PRW/unknown keep PrwProgressBody", () => {
  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error("unexpected fetch in UI condition test"); };
  try {
    // daily-mode: neutral element, fetched before any PRW body hook/API.
    const daily = T.ProgressPanel({ sessionId: "s-1", useSessions: useSessionsFor("daily-mode") });
    const dailyText = textOfTree(daily).join("");
    assert.equal(daily.props["data-prw-daily-neutral"], "true");
    assert.equal(dailyText, "PRW 进度仅用于 PRW 模式。");
    for (const forbidden of ["PRW 项目进度", "免费 PRW", "Review 规则", "记一条项目日志", "生成反馈包", "刷新"]) {
      assert.ok(!JSON.stringify(daily).includes(forbidden), `daily neutral tree must not contain ${forbidden}`);
    }
    assert.equal(fetchCalls, 0, "daily-mode panel must not call the PRW API");

    // prw-lead: returns the body component; first render asks for consent (loading gate) before any business API call.
    const prwEl = T.ProgressPanel({ sessionId: "s-1", useSessions: useSessionsFor("prw-lead") });
    assert.equal(typeof prwEl.type, "function");
    assert.equal(prwEl.type.name, "PrwProgressBody");
    const prwTree = prwEl.type(prwEl.props);
    const prwText = textOfTree(prwTree).join("|");
    assert.ok(prwText.includes("正在读取使用条款"), "first render is the consent loading gate, not the project body");
    assert.equal(fetchCalls, 0, "hooks are not executed in this synchronous render");
    // v2 renderers still carry the old capability labels (settings page keeps feedback/rules/PRW switch features).
    const settingsText = textOfTree(T.renderSettingsPage({
      status: { title: "Demo", stage: "build", percent: 10, freePrw: false }, prefs: T.DEFAULT_PREFS, autoAdvance: null, autoFeedback: null, consent: { status: "accepted", terms: ["条款"], termsVersion: "v", termsHash: "h", consent: { acceptedAt: "t" } },
      saving: false, retryMessage: "", logs: [], logForm: { actor: "Lead", type: "decision", message: "", evidence: "" }, rulesText: "", rulesSaved: false, selected: "demo",
      fbForm: { type: "bug", title: "", description: "", steps: "", expected: "", contact: "", submissionId: "x", result: null }, fbResult: null,
      onChangePref() {}, onToggleFreePrw() {}, onToggleAutoAdvance() {}, onToggleAutoFeedback() {}, onRetryFeedback() {}, onSubmitLog() {}, onLogForm() {}, onSaveRules() {}, onRulesText() {}, onFbForm() {}, onSubmitFeedback() {},
    })).join("|");
    for (const needle of ["免费 PRW", "自动推进", "自动上传反馈", "自定义 Review 规则（本项目）", "反馈 / 遇到问题", "固定规则 · 不是开关"]) assert.ok(settingsText.includes(needle), `settings renderer keeps ${needle}`);

    // other/unknown sessions: same original body (only the explicit daily-mode is neutralised).
    for (const label of ["standard", undefined]) {
      const el = T.ProgressPanel({ sessionId: "s-1", useSessions: useSessionsFor(label) });
      assert.equal(el.type.name, "PrwProgressBody", `preset=${label}`);
    }
    const missing = T.ProgressPanel({ sessionId: "s-1", useSessions: useSessionsFor(undefined, { missingSession: true }) });
    assert.equal(missing.type.name, "PrwProgressBody");

    // Pure helper predicate stays exact.
    assert.equal(T.isDailyModeSessionPreset("daily-mode"), true);
    assert.equal(T.isDailyModeSessionPreset("prw-lead"), false);
    assert.equal(T.isDailyModeSessionPreset(undefined), false);
    assert.equal(T.sessionPresetOf({ byId: { "s-1": { projectionValues: { agentPreset: "daily-mode" } } } }, "s-1"), "daily-mode");
    assert.equal(T.sessionPresetOf({}, "s-1"), undefined);
    assert.equal(fetchCalls, 0);
    EVIDENCE.cases.panel = { dailyText, dailyFetchCalls: fetchCalls, prwBodyName: prwEl.type.name, prwHeaderPresent: true, unknownKeepsBody: true, otherPresetKeepsBody: true };
    fs.mkdirSync(WORK_EVIDENCE, { recursive: true });
    fs.writeFileSync(path.join(WORK_EVIDENCE, "v5-ui.json"), JSON.stringify(EVIDENCE, null, 2));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
