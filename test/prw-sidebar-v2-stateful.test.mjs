// Stateful component tests for client.js PrwProgressBody: a tiny hook runtime + mocked fetch
// actually mounts the component and drives consent accept/decline/retry, tab switching, evidence
// expansion and the local-open confirmation gate (cancel => zero openResource; confirm => one call).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(HERE, "..", "client.js"), "utf8");

let RT = null;
const React = {
  createElement(type, props, ...children) { const m = { ...(props ?? {}) }; if (children.length === 1) m.children = children[0]; else if (children.length > 1) m.children = children; return { type, props: m }; },
  useState(init) { return RT.useState(init); },
  useEffect(fn, deps) { RT.useEffect(fn, deps); },
  useCallback(fn, deps) { return RT.useCallback(fn, deps); },
  useRef(init) { return RT.useRef(init); },
};

function harness() {
  const cells = []; const deps = []; const cleanups = []; let cursor = 0; let pending = []; let dirty = false; let comp = null; let props = null; let last = null;
  const rt = {
    useState(init) { const i = cursor++; if (!(i in cells)) cells[i] = typeof init === "function" ? init() : init; return [cells[i], (v) => { cells[i] = typeof v === "function" ? v(cells[i]) : v; dirty = true; }]; },
    useRef(init) { const i = cursor++; if (!(i in cells)) cells[i] = { current: init }; return cells[i]; },
    useCallback(fn, d) { const i = cursor++; const prev = cells[i]; if (prev && Array.isArray(d) && prev.d && prev.d.length === d.length && d.every((x, j) => Object.is(x, prev.d[j]))) return prev.fn; cells[i] = { fn, d }; return fn; },
    useEffect(fn, d) { const i = cursor++; const prev = deps[i]; const changed = !prev || !Array.isArray(d) || d.length !== prev.length || d.some((x, j) => !Object.is(x, prev[j])); if (changed) pending.push({ i, fn, d }); },
    render() { cursor = 0; last = comp(props); return last; },
    mount(C, p) { comp = C; props = p; dirty = false; return rt.render(); },
    async settle(rounds = 12) { for (let k = 0; k < rounds; k++) { const eff = pending; pending = []; for (const e of eff) { deps[e.i] = e.d; if (typeof cleanups[e.i] === 'function') { try { cleanups[e.i](); } catch { /* ignore */ } } const ret = e.fn(); if (typeof ret === 'function') cleanups[e.i] = ret; } await new Promise(r => setTimeout(r, 6)); if (dirty) { dirty = false; rt.render(); } } return last; },
    unmount() { for (const c of cleanups) { try { if (typeof c === 'function') c(); } catch { /* ignore */ } } cleanups.length = 0; },
  };
  return rt;
}

const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import(new URL("../client.js?stateful-test=" + Date.now(), import.meta.url).href);
delete globalThis.window;
const plugin = loaded[0].factory((name) => { if (name === "react") return React; throw new Error("unexpected require " + name); });
const T = plugin.__test;

function find(node, pred, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) { for (const n of node) find(n, pred, out); return out; }
  if (pred(node)) out.push(node);
  find(node.props?.children, pred, out); return out;
}
const textOf = (node, out = []) => { if (node === null || node === undefined || typeof node === "boolean") return out; if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; } if (Array.isArray(node)) { node.forEach(n => textOf(n, out)); return out; } textOf(node.props?.children, out); return out; };
const text = (n) => textOf(n).join("|");
const byText = (tree, type, t) => find(tree, n => n.type === type && text(n).includes(t))[0];
const marker = (tree) => { const n = find(tree, x => x.props && x.props["data-prw-consent"])[0]; return n ? n.props["data-prw-consent"] : undefined; };

const CONSENT = { termsVersion: "2026-12-28.2", termsHash: "a".repeat(64), terms: ["1. 测试条款：开发辅助工具，不保证结果。", "2. 禁止违法用途。"] };
const TASK_DETAIL = {
  ok: true, id: "demo", reviewRules: "",
  status: { title: "测试项目", stage: "build", percent: 50, freePrw: false, plan: { version: "v1", approvedAt: "2026-12-28", goal: "目标", deliverables: ["D1"], doneCriteria: ["C1"], inScope: ["I1"], outOfScope: ["O1"], acceptance: ["A1"], evidence: { kind: "file", scope: "task", path: "PLAN.md", label: "方案原文" } } },
  log: [], execution: { schemaVersion: 1, items: [{ id: "p1", type: "phase", title: "阶段 1", children: [{ id: "t1", type: "task", title: "任务 A", percent: 50, status: "running", step: "正在做" }] }] },
};
const EVIDENCE = {
  ok: true, manifest: { status: "ok", errors: [] }, summaries: { status: "ok", count: 1, errors: [] },
  items: [{ key: "file:task:PLAN.md", kind: "file", title: "方案原文", summary: "这是摘要。", label: "PLAN.md", path: "PLAN.md", workspacePath: ".dsh/tasks/demo/PLAN.md", state: "present", openable: true, risk: "active", fullWarning: true, summaryRefs: [{ summaryId: "s1" }], evidenceIds: ["ev-plan"] }],
};

function mockApi({ consent = "required", acceptFails = false, consentDown = false } = {}) {
  const st = { consent, acceptFails, consentDown, calls: [], openCalls: [], records: [] };
  const resp = (status, json) => ({ status, ok: status >= 200 && status < 300, json: async () => json });
  const consentBody = () => ({ ok: true, status: st.consent, ...CONSENT, consent: st.consent === "accepted" ? { ...CONSENT, acceptedAt: "2026-12-28T10:00:00+08:00" } : null });
  st.fetch = async (url, init = {}) => {
    const u = new URL(url, "http://127.0.0.1"); const method = init.method || "GET"; const body = init.body ? JSON.parse(init.body) : undefined;
    st.calls.push({ method, path: u.pathname, body });
    if (u.pathname === "/api/prw-progress/consent") {
      if (method === "GET") { if (st.consentDown) throw new TypeError("network down"); return resp(200, consentBody()); }
      if (body.action === "accept") { if (st.acceptFails) return resp(400, { ok: false, error: "写入失败" }); st.consent = "accepted"; return resp(200, consentBody()); }
      if (body.action === "decline") { st.consent = "declined"; return resp(200, consentBody()); }
    }
    if (st.consent !== "accepted") return resp(403, { ok: false, code: "consent_required", error: "consent required" });
    switch (u.pathname) {
      case "/api/prw-progress/tasks": return resp(200, { ok: true, tasks: [{ id: "demo", title: "测试项目", percent: 50 }] });
      case "/api/prw-progress/task": return resp(200, TASK_DETAIL);
      case "/api/prw-progress/evidence": return resp(200, EVIDENCE);
      case "/api/prw-progress/board": return resp(200, { ok: true, messages: [], filtered: [] });
      case "/api/prw-progress/auto-advance": return resp(200, { ok: true, enabled: true, managed: true, ledger: { retiredCount: 0 } });
      case "/api/prw-progress/auto-feedback": return resp(200, { ok: true, enabled: true, tokenAvailable: true, tokenSource: "desktop-token", stats: { uploaded: 0 }, records: st.records, label: "auto-feedback", repo: "scrwzk2bzc-a11y/prw" });
      case "/api/prw-progress/auto-feedback/retry": return resp(200, { ok: true, result: { status: "uploaded", issueUrl: "https://github.com/scrwzk2bzc-a11y/prw/issues/77" } });
      default: return resp(404, { ok: false, error: "not found" });
    }
  };
  st.businessCalls = () => st.calls.filter(c => c.path !== "/api/prw-progress/consent");
  return st;
}

let ORIG_SI = null; let ORIG_CI = null; const CAPTURED_TIMERS = [];
async function mount(st) {
  globalThis.fetch = st.fetch;
  if (!ORIG_SI) { ORIG_SI = globalThis.setInterval; ORIG_CI = globalThis.clearInterval; }
  globalThis.setInterval = (fn, ms) => { const t = ORIG_SI(fn, ms); CAPTURED_TIMERS.push(t); return t; };
  globalThis.clearInterval = (t) => { try { if (t) t._cleared = true; } catch { /* ignore */ } return ORIG_CI(t); };
  RT = harness();
  const tree = RT.mount(T.PrwProgressBody, { sessionId: "sess-1", actions: { openResource: (...args) => { st.openCalls.push(args); } } });
  const settled = await RT.settle();
  return { rt: RT, tree, settled, timers: CAPTURED_TIMERS };
}
function cleanupTimers(...ms) { const saved = globalThis.setInterval; if (ORIG_SI) globalThis.setInterval = ORIG_SI; for (const t of CAPTURED_TIMERS) { try { clearInterval(t); } catch { /* ignore */ } } globalThis.setInterval = saved; CAPTURED_TIMERS.length = 0; if (ORIG_SI) { globalThis.setInterval = ORIG_SI; globalThis.clearInterval = ORIG_CI; ORIG_SI = null; ORIG_CI = null; } }

test("stateful consent flow: first screen only loading→gate with ZERO business requests; accept disabled until checked; accept unlocks 4 tabs and starts polling; decline blocks; network failure shows retry", async () => {
  const origFetch = globalThis.fetch;
  let mAll = null, m2 = null, m3 = null;
  try {
    // ---- required path ----
    const st = mockApi({ consent: "required" });
    const m = await mount(st); mAll = m; const { rt, settled } = m;
    assert.equal(marker(settled), "gate");
    assert.equal(st.businessCalls().length, 0, "no business API before consent");
    assert.equal(st.calls.filter(c => c.path === "/api/prw-progress/consent").length, 1);
    assert.equal(find(settled, n => n.props && n.props.role === "tablist").length, 0, "no tabs while the gate is showing");
    let accept = byText(settled, "button", "同意并继续");
    assert.equal(accept.props.disabled, true, "accept disabled before checking the box");
    // checking the box enables accept
    const checkbox = find(settled, n => n.type === "input" && n.props.type === "checkbox")[0];
    assert.equal(checkbox.props.checked, false);
    checkbox.props.onChange({ target: { checked: true } });
    await rt.settle();
    accept = byText(rt.render(), "button", "同意并继续");
    assert.equal(accept.props.disabled, false, "accept enabled after checking");
    assert.equal(st.businessCalls().length, 0, "still no business request before clicking accept");
    accept.props.onClick();
    const afterAccept = await rt.settle();
    assert.equal(afterAccept.props["data-prw-consent"], "accepted");
    const tabs = find(afterAccept, n => n.props && n.props.role === "tab").map(t => text(t));
    assert.deepEqual(tabs, ["项目进度", "证据池", "设置", "留言板"]);
    assert.ok(st.calls.some(c => c.method === "POST" && c.path === "/api/prw-progress/consent" && c.body.checkbox === true && c.body.version === CONSENT.termsVersion && c.body.hash === CONSENT.termsHash));
    assert.ok(st.businessCalls().some(c => c.path === "/api/prw-progress/tasks"), "business load starts after accept");
    // ---- decline path ----
    const st2 = mockApi({ consent: "required" });
    m2 = await mount(st2);
    byText(m2.settled, "button", "不同意，停止使用").props.onClick();
    const blocked = await m2.rt.settle();
    assert.equal(marker(blocked), "blocked");
    assert.ok(text(blocked).includes("插件功能已停用"));
    assert.equal(st2.businessCalls().length, 0, "decline => zero business requests");
    // reopen => dialog again
    byText(blocked, "button", "重新查看并同意").props.onClick();
    const reopened = await m2.rt.settle();
    assert.equal(marker(reopened), "gate");
    // ---- network failure of GET consent -> unavailable + retry ----
    const st3 = mockApi({ consentDown: true });
    m3 = await mount(st3);
    assert.equal(marker(m3.settled), "unavailable", "consent read failure must not hang at loading");
    assert.ok(text(m3.settled).includes("同意状态不可用")); assert.ok(text(m3.settled).includes("重试读取"));
    assert.equal(st3.businessCalls().length, 0);
    st3.consentDown = false;
    byText(m3.settled, "button", "重试读取").props.onClick();
    const retried = await m3.rt.settle();
    assert.equal(marker(retried), "gate", "retry re-reads consent and shows the gate");
  } finally {
    for (const mm of [mAll, m2, m3]) { try { mm && mm.rt.unmount(); } catch { /* ignore */ } }
    assert.ok(CAPTURED_TIMERS.length > 0 && CAPTURED_TIMERS.every(t => t._cleared === true), "unmount ran the polling effect cleanup and cleared every interval");
    cleanupTimers(mAll, m2, m3); globalThis.fetch = origFetch; RT = null;
  }
});

test("stateful evidence flow: title→summary→links; local open only opens the confirm gate; CANCEL => zero openResource; CONFIRM => one call with current session address", async () => {
  const origFetch = globalThis.fetch;
  let m = null;
  try {
    const st = mockApi({ consent: "accepted" });
    m = await mount(st);
    const { rt, settled } = m;
    assert.equal(settled.props["data-prw-consent"], "accepted");
    // open the evidence tab
    const tabBtn = find(settled, n => n.type === "button" && n.props["data-prw-tab"] === "evidence")[0];
    assert.ok(tabBtn, "evidence tab button present");
    tabBtn.props.onClick();
    let tree = await rt.settle();
    assert.equal(st.openCalls.length, 0);
    assert.ok(find(tree, n => n.props && n.props["data-prw-tabpanel"] === "evidence").length === 1, "evidence tab panel is rendered after clicking the tab");
    assert.equal(find(tree, n => n.props && n.props["data-prw-confirm"]).length, 0, "no confirm gate before any open request");
    // title -> summary
    find(tree, n => n.type === "button" && n.props["data-ev-title"] === "file:task:PLAN.md")[0].props.onClick();
    tree = await rt.settle();
    assert.ok(find(tree, n => n.props && n.props["data-ev-summary"] === "file:task:PLAN.md").length === 1, "summary layer opened by title click");
    assert.ok(!text(tree).includes("PLAN.md —— 打开原文"), "link layer not yet shown");
    // summary -> links
    find(tree, n => n.type === "button" && n.props["data-ev-links-toggle"] === "file:task:PLAN.md")[0].props.onClick();
    tree = await rt.settle();
    const openBtn = find(tree, n => n.type === "button" && n.props["data-ev-open"] === "file:task:PLAN.md")[0];
    assert.ok(openBtn, "link layer shows the local open button");
    assert.equal(st.openCalls.length, 0, "rendering the link never calls openResource");
    // request open -> confirm gate only
    openBtn.props.onClick();
    tree = await rt.settle();
    const gate = find(tree, n => n.props && n.props["data-prw-confirm"] === "local")[0];
    assert.ok(gate, "confirmation gate shown before any openResource call");
    assert.ok(text(gate).includes("dsh.sidebar-right.v1.<sessionId>"));
    assert.equal(st.openCalls.length, 0, "NO openResource before confirmation");
    // cancel -> zero calls, gate closes
    byText(gate, "button", "取消").props.onClick();
    tree = await rt.settle();
    assert.equal(find(tree, n => n.props && n.props["data-prw-confirm"]).length, 0, "cancel closes the gate");
    assert.equal(st.openCalls.length, 0, "cancel => zero openResource calls");
    // request again -> confirm -> exactly one call with the current session + workspace-relative address
    find(tree, n => n.type === "button" && n.props["data-ev-open"] === "file:task:PLAN.md")[0].props.onClick();
    tree = await rt.settle();
    const gate2 = find(tree, n => n.props && n.props["data-prw-confirm"] === "local")[0];
    byText(gate2, "button", "继续由 DSH 打开").props.onClick();
    tree = await rt.settle();
    assert.equal(st.openCalls.length, 1, "confirm => exactly one openResource call");
    assert.equal(st.openCalls[0][0], "dsh-resource://file/session/sess-1/.dsh/tasks/demo/PLAN.md");
    assert.deepEqual(st.openCalls[0][1], {});
    assert.equal(find(tree, n => n.props && n.props["data-prw-confirm"]).length, 0, "gate closes after confirm");
  } finally { try { m && m.rt.unmount(); } catch { /* ignore */ } cleanupTimers(m); globalThis.fetch = origFetch; RT = null; }
});

test("stateful settings: per-record reconcile/confirm-repost/retry buttons send the exact request body; uploaded records stay visible with their Issue link", async () => {
  const origFetch = globalThis.fetch; let m = null;
  try {
    const st = mockApi({ consent: "accepted" });
    st.records = [
      { fingerprint: "1111111111111111", module: "agent-error", kind: "agent-error", manual: false, status: "unknown_outcome", lastError: "network_error", repostNotBefore: 1, nextRetryAt: 1, issueUrl: "https://github.com/scrwzk2bzc-a11y/prw/issues/41", draftFile: "C:\\tmp\\d1.md", attempts: 1, rateRetries: 0, labelAttempts: 0, updatedAt: 3 },
      { fingerprint: "2222222222222222", module: "agent-error", kind: "agent-error", manual: false, status: "failed", lastError: "http_401", repostNotBefore: null, nextRetryAt: null, issueUrl: null, draftFile: "C:\\tmp\\d2.md", attempts: 1, rateRetries: 0, labelAttempts: 0, updatedAt: 2 },
      { fingerprint: "3333333333333333", module: "manual", kind: "manual", manual: true, status: "uploaded", lastError: null, repostNotBefore: null, nextRetryAt: null, issueUrl: "https://github.com/scrwzk2bzc-a11y/prw/issues/43", draftFile: null, attempts: 1, rateRetries: 0, labelAttempts: 0, updatedAt: 1 },
    ];
    m = await mount(st);
    const { rt, settled } = m;
    find(settled, n => n.type === "button" && n.props["data-prw-tab"] === "settings")[0].props.onClick();
    let tree = await rt.settle(20);
    assert.equal(find(tree, n => n.props && n.props["data-prw-upload-records"] === "true").length, 1, "per-record list rendered");
    assert.ok(text(tree).includes("3333333333333333"), "uploaded record stays visible per-record");
    assert.ok(find(tree, n => n.type === "a" && n.props.href === "https://github.com/scrwzk2bzc-a11y/prw/issues/43").length >= 1, "uploaded record shows its Issue link");
    assert.ok(find(tree, n => n.type === "a" && n.props.href === "https://github.com/scrwzk2bzc-a11y/prw/issues/41").length >= 1, "unknown_outcome record shows its adopted Issue link");
    const confirmBtn = find(tree, n => n.type === "button" && n.props["data-confirm-repost"] === "1111111111111111")[0];
    assert.ok(confirmBtn, "confirm-repost button rendered for unknown_outcome after cooldown");
    confirmBtn.props.onClick();
    tree = await rt.settle(20);
    let retryCall = st.calls.filter(c => c.path === "/api/prw-progress/auto-feedback/retry").at(-1);
    assert.deepEqual(retryCall.body, { sessionId: "sess-1", fingerprint: "1111111111111111", confirmRepost: true }, "confirm-repost click sends fingerprint + confirmRepost:true");
    const retryBtn = find(tree, n => n.type === "button" && n.props["data-retry-record"] === "2222222222222222")[0];
    assert.ok(retryBtn, "failed record retry button present");
    retryBtn.props.onClick();
    await rt.settle(20);
    retryCall = st.calls.filter(c => c.path === "/api/prw-progress/auto-feedback/retry").at(-1);
    assert.deepEqual(retryCall.body, { sessionId: "sess-1", fingerprint: "2222222222222222", confirmRepost: false }, "plain retry click sends fingerprint + confirmRepost:false");
    assert.equal(st.openCalls.length, 0);
  } finally { try { m && m.rt.unmount(); } catch { /* ignore */ } cleanupTimers(m); globalThis.fetch = origFetch; RT = null; }
});

test("static source check: evidence expansion is in-memory (no localStorage), prefs only localStorage, no HTML injection", () => {
  assert.ok(!/sessionStorage/.test(SOURCE));
  assert.equal((SOURCE.match(/localStorage\./g) || []).length, 2);
  assert.ok(!SOURCE.includes("dangerouslySetInnerHTML"));
  assert.ok(!/evidence[^\n]*localStorage|localStorage[^\n]*evidence/i.test(SOURCE));
});
