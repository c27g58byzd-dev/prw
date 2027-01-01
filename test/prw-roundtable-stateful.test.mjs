// Stateful roundtable UI tests for client.js PrwProgressBody: tiny hook runtime + mocked fetch.
// Drives real tab switch / GET seats / add (client validation + POST + refresh) / duplicate error /
// toggle / remove / polling-vs-form race / corrupt & read-only views / real roundtable records.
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
    async settle(rounds = 12) { for (let k = 0; k < rounds; k++) { const eff = pending; pending = []; for (const e of eff) { deps[e.i] = e.d; if (typeof cleanups[e.i] === "function") { try { cleanups[e.i](); } catch { /* ignore */ } } const ret = e.fn(); if (typeof ret === "function") cleanups[e.i] = ret; } await new Promise(r => setTimeout(r, 6)); if (dirty) { dirty = false; rt.render(); } } return last; },
    unmount() { for (const c of cleanups) { try { if (typeof c === "function") c(); } catch { /* ignore */ } } cleanups.length = 0; },
  };
  return rt;
}

const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import(new URL("../client.js?rt-stateful-test=" + Date.now(), import.meta.url).href);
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
const byAttr = (tree, attr, val) => find(tree, n => n.props && (val === undefined ? n.props[attr] !== undefined : n.props[attr] === val))[0];

const CONSENT = { termsVersion: "2026-12-28.2", termsHash: "a".repeat(64), terms: ["1. 测试条款：开发辅助工具，不保证结果。", "2. 禁止违法用途。"] };
const TASK_DETAIL = { ok: true, id: "demo", reviewRules: "", status: { title: "测试项目", stage: "build", percent: 50, freePrw: false }, log: [], execution: null };
const DEF = [
  ["proposal", "方案席", "方案起草 / 回应质疑 / 修订"], ["safety", "安全", "安全边界 / 合规风险"], ["user", "用户视角", "用户体验 / 使用场景"],
  ["challenge", "质疑席", "独立质疑"], ["split", "任务划分席", "任务拆分"], ["cost", "成本", "成本 / 资源与时效 / 最小可实现动作审查（压轴）"],
];
const HOST = { name: "Lead", role: "主持人", note: "负责控流程、记录异议与回应、确认无新异议后收口冻结（不替代方案席起草，不负责挑错）" };

function mockApi() {
  const st = {
    calls: [], writable: true, corrupt: false, roundtable: { status: "missing", current: null, frozenRounds: [], warnings: [], missingDefaultSeats: [] },
    custom: [], revision: 0, reject: null, failSeats: false, seq: 0,
  };
  const view = () => {
    if (st.failSeats) return { ok: false, error: "backend down" };
    const seats = [
      ...DEF.map(([id, name, angle]) => ({ id, name, angle, desc: name + "的职责说明", prompt: name + "的提示词说明", kind: "default", fixed: true, enabled: true, removable: false, toggleable: false })),
      ...(st.corrupt ? [] : st.custom.map((c) => ({ ...c, desc: "自定义席位 · 角度：" + c.angle, effectivePrompt: c.prompt || ("只从本席（" + c.name + "：" + c.angle + "）视角充分提出有证据的意见，不替其他席位权衡；不替代任何默认席位职责；按成本席要求提交不可再精简证据。"), kind: "custom", fixed: false, removable: true, toggleable: true }))),
    ];
    const customEnabled = seats.filter((s) => s.kind === "custom" && s.enabled === true).length;
    return {
      ok: true, schemaVersion: 1, id: "demo", rootKey: "root", writable: st.writable, host: HOST, seats,
      counts: { default: 6, customTotal: seats.length - 6, customEnabled, active: 6 + customEnabled },
      activeSeatIds: [...DEF.map((x) => x[0]), ...seats.filter((s) => s.kind === "custom" && s.enabled === true).map((s) => s.id)],
      revision: st.revision, updatedAt: "T", status: st.corrupt ? "corrupt" : (st.revision === 0 ? "missing" : "ok"),
      error: st.corrupt ? "席位配置损坏，仅使用默认 6 席（自定义席位不可用，写入已阻止）" : null,
      limits: { maxCustom: 12, nameMax: 30, angleMax: 80, promptMax: 600 }, roundtable: st.roundtable,
    };
  };
  const resp = (status, json) => ({ status, ok: status >= 200 && status < 300, json: async () => json });
  st.fetch = async (url, init = {}) => {
    const u = new URL(url, "http://127.0.0.1"); const method = init.method || "GET"; const body = init.body ? JSON.parse(init.body) : undefined;
    st.calls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
    if (u.pathname === "/api/prw-progress/consent") {
      return resp(200, { ok: true, status: "accepted", ...CONSENT, consent: { ...CONSENT, acceptedAt: "2026-12-28T10:00:00+08:00" } });
    }
    switch (u.pathname) {
      case "/api/prw-progress/tasks": return resp(200, { ok: true, tasks: [{ id: "demo", title: "测试项目", percent: 50 }] });
      case "/api/prw-progress/task": return resp(200, TASK_DETAIL);
      case "/api/prw-progress/evidence": return resp(200, { ok: true, manifest: { status: "ok", errors: [] }, summaries: { status: "ok", count: 0, errors: [] }, items: [] });
      case "/api/prw-progress/board": return resp(200, { ok: true, messages: [], filtered: [] });
      case "/api/prw-progress/peak": return resp(200, { ok: true, auto: false, writable: true, isPeak: false, provider: null, model: null, nextTransitionAt: null });
      case "/api/prw-progress/auto-advance": return resp(200, { ok: true, enabled: false, managed: false, ledger: { retiredCount: 0 } });
      case "/api/prw-progress/auto-feedback": return resp(200, { ok: true, enabled: false, stats: {}, records: [] });
      case "/api/prw-progress/models": return resp(200, { ok: true, rootKey: "root", writable: st.writable, allowed: [], allowedStatus: "ok", roles: { PM: { pin: null, state: "default" }, Review: { pin: null, state: "default" }, WH: { pin: null, state: "default" } }, lead: { readonly: true, route: null, note: "" }, free: { state: "OFF", enabled: false, kicker: "免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）", roles: { PM: { pin: null, state: "default" }, Review: { pin: null, state: "default" }, WH: { pin: null, state: "default" } }, lead: { readonly: true, route: null, note: "" } } });
      case "/api/prw-progress/roundtable-seats": {
        if (method === "GET") return resp(200, view());
        if (!st.writable) return resp(403, { ok: false, code: "roundtable_seats_scope_unavailable", error: "only root" });
        if (st.corrupt) return resp(409, { ok: false, code: "roundtable_seats_corrupt", error: "corrupt" });
        if (st.reject) { const r = st.reject; st.reject = null; return resp(r.status, { ok: false, code: r.code, error: r.error || r.code }); }
        if (body.action === "add") {
          if (!body.name || !body.angle) return resp(400, { ok: false, code: "roundtable_seat_invalid", error: "invalid" });
          if (st.custom.some((c) => c.name.toLowerCase() === String(body.name).trim().toLowerCase())) return resp(409, { ok: false, code: "roundtable_seat_name_taken", error: "taken" });
          st.seq += 1; const id = "custom-" + String(st.seq).padStart(8, "0");
          st.custom.push({ id, name: String(body.name).trim(), angle: String(body.angle).trim(), prompt: String(body.prompt || "").trim() || ("只从本席（" + body.name.trim() + "：" + body.angle.trim() + "）视角充分提出有证据的意见，不替其他席位权衡；不替代任何默认席位职责；按成本席要求提交不可再精简证据。"), enabled: true });
          st.revision += 1; return resp(200, view());
        }
        if (body.action === "toggle") { const c = st.custom.find((x) => x.id === body.seatId); if (!c) return resp(404, { ok: false, code: "roundtable_seat_not_found", error: "nf" }); c.enabled = body.enabled === true; st.revision += 1; return resp(200, view()); }
        if (body.action === "remove") { const i = st.custom.findIndex((x) => x.id === body.seatId); if (i < 0) return resp(404, { ok: false, code: "roundtable_seat_not_found", error: "nf" }); st.custom.splice(i, 1); st.revision += 1; return resp(200, view()); }
        return resp(400, { ok: false, code: "roundtable_seat_action_invalid", error: "bad action" });
      }
      default: return resp(404, { ok: false, error: "not found" });
    }
  };
  st.seatCalls = () => st.calls.filter((c) => c.path === "/api/prw-progress/roundtable-seats");
  st.seatPosts = () => st.seatCalls().filter((c) => c.method === "POST");
  st.seatGets = () => st.seatCalls().filter((c) => c.method === "GET");
  return st;
}

let ORIG_SI = null; let ORIG_CI = null; const CAPTURED_TIMERS = [];
async function mount(st) {
  globalThis.fetch = st.fetch;
  if (!ORIG_SI) { ORIG_SI = globalThis.setInterval; ORIG_CI = globalThis.clearInterval; }
  globalThis.setInterval = (fn, ms) => { const t = ORIG_SI(fn, ms); CAPTURED_TIMERS.push(t); return t; };
  globalThis.clearInterval = (t) => { try { if (t) t._cleared = true; } catch { /* ignore */ } return ORIG_CI(t); };
  RT = harness();
  const tree = RT.mount(T.PrwProgressBody, { sessionId: "sess-1", actions: { openResource() {} } });
  const settled = await RT.settle();
  return { rt: RT, tree, settled };
}
function cleanupTimers(m) { if (ORIG_SI) globalThis.setInterval = ORIG_SI; for (const t of CAPTURED_TIMERS) { try { clearInterval(t); } catch { /* ignore */ } } CAPTURED_TIMERS.length = 0; if (ORIG_SI) { globalThis.setInterval = ORIG_SI; globalThis.clearInterval = ORIG_CI; ORIG_SI = null; ORIG_CI = null; } }
async function openRoundtable(m) {
  const tabBtn = find(m.settled, n => n.type === "button" && n.props["data-prw-tab"] === "roundtable")[0];
  assert.ok(tabBtn, "roundtable tab button present");
  tabBtn.props.onClick();
  const tree = await m.rt.settle(20);
  return tree;
}
const refresh = async (m, tree) => { byText(tree, "button", "刷新").props.onClick(); return await m.rt.settle(20); };

test("stateful roundtable: after consent 4 tabs (incl 圆桌, no board); opening the tab renders real GET seats view; no writes on render; defaults locked", async () => {
  const origFetch = globalThis.fetch; let m = null;
  try {
    const st = mockApi();
    m = await mount(st);
    const tabs = find(m.settled, n => n.props && n.props.role === "tab").map(t => text(t));
    assert.deepEqual(tabs, ["项目进度", "圆桌", "证据池", "设置"]);
    let tree = await openRoundtable(m);
    assert.equal(find(tree, n => n.props && n.props["data-prw-page"] === "roundtable").length, 1);
    const gets = st.seatGets();
    assert.ok(gets.length >= 1, "GET /roundtable-seats called by refreshAll");
    assert.equal(gets.at(-1).query.sessionId, "sess-1"); assert.equal(gets.at(-1).query.id, "demo");
    assert.equal(st.seatPosts().length, 0, "rendering never writes");
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 6);
    for (const [id] of DEF) {
      const cb = byAttr(tree, "data-rt-check", id);
      assert.equal(cb.props.disabled, true); assert.equal(cb.props.checked, true);
      assert.equal(find(tree, n => n.props && n.props["data-rt-remove"] === id).length, 0);
    }
    assert.ok(text(byAttr(tree, "data-rt-summary")).includes("已选择 6 席参与下一轮圆桌"));
    assert.ok(text(byAttr(tree, "data-rt-host")).includes("主持人：Lead"));
  } finally { try { m && m.rt.unmount(); } catch { /* ignore */ } cleanupTimers(m); globalThis.fetch = origFetch; RT = null; }
});

test("stateful add flow: client validation blocks empty/duplicate (0 POST), valid add posts exact body and refreshes; server duplicate error is shown without optimistic add and re-GETs", async () => {
  const origFetch = globalThis.fetch; let m = null;
  try {
    const st = mockApi();
    m = await mount(st);
    let tree = await openRoundtable(m);
    // open form
    byAttr(tree, "data-rt-add").props.onClick();
    tree = await m.rt.settle(20);
    assert.equal(byAttr(tree, "data-rt-form").props["data-rt-form"], "open");
    // empty submit: client-side validation only
    byAttr(tree, "data-rt-add-submit").props.onClick();
    tree = await m.rt.settle(20);
    assert.ok(text(byAttr(tree, "data-rt-form-msg")).includes("请填写席位名称和角度/关注点"));
    assert.equal(st.seatPosts().length, 0);
    // fill + submit
    byAttr(tree, "data-rt-name").props.onChange({ target: { value: " 法务 " } });
    tree = await m.rt.settle(20);
    byAttr(tree, "data-rt-angle").props.onChange({ target: { value: " 合规边界 " } });
    tree = await m.rt.settle(20);
    byAttr(tree, "data-rt-add-submit").props.onClick();
    tree = await m.rt.settle(24);
    let posts = st.seatPosts();
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].body, { id: "demo", sessionId: "sess-1", action: "add", name: "法务", angle: "合规边界", prompt: "" });
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"] === "custom-00000001").length, 1, "new custom seat rendered from the POST response view");
    assert.ok(text(byAttr(tree, "data-rt-notice")).includes("已添加席位：法务（下一轮生效）"));
    assert.equal(byAttr(tree, "data-rt-form").props["data-rt-form"], "closed", "form closes and resets after success");
    assert.equal(byAttr(tree, "data-rt-name").props.value, "");
    assert.ok(text(byAttr(tree, "data-rt-summary")).includes("已选择 7 席参与下一轮圆桌") && text(byAttr(tree, "data-rt-summary")).includes("自定义 1 席"));
    // duplicate client-side check: no POST
    byAttr(tree, "data-rt-add").props.onClick(); tree = await m.rt.settle(20);
    byAttr(tree, "data-rt-name").props.onChange({ target: { value: "法务" } }); tree = await m.rt.settle(20);
    byAttr(tree, "data-rt-angle").props.onChange({ target: { value: "别的角度" } }); tree = await m.rt.settle(20);
    byAttr(tree, "data-rt-add-submit").props.onClick(); tree = await m.rt.settle(20);
    assert.ok(text(byAttr(tree, "data-rt-form-msg")).includes("已有同名席位，请换一个名称。"));
    assert.equal(st.seatPosts().length, 1, "client-side duplicate is blocked before any POST");
    // server-side duplicate: fresh name passes client check, POST returns 409; no optimistic card, error message shown, GET refreshed
    byAttr(tree, "data-rt-name").props.onChange({ target: { value: "运维" } }); tree = await m.rt.settle(20);
    st.reject = { status: 409, code: "roundtable_seat_name_taken", error: "duplicate on server" };
    const getsBefore = st.seatGets().length;
    byAttr(tree, "data-rt-add-submit").props.onClick();
    tree = await m.rt.settle(24);
    posts = st.seatPosts();
    assert.equal(posts.length, 2);
    assert.deepEqual(posts[1].body, { id: "demo", sessionId: "sess-1", action: "add", name: "运维", angle: "别的角度", prompt: "" });
    assert.ok(text(byAttr(tree, "data-rt-form-msg")).includes("已有同名席位，请换一个名称。"));
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 7, "no optimistic seat added on server error");
    assert.ok(st.seatGets().length > getsBefore, "GET refreshed after failed POST");
    assert.equal(byAttr(tree, "data-rt-form").props["data-rt-form"], "open", "form stays open with the error");
    // accept: next POST succeeds
    byAttr(tree, "data-rt-add-submit").props.onClick();
    tree = await m.rt.settle(24);
    assert.equal(st.seatPosts().length, 3);
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 8);
    assert.equal(byAttr(tree, "data-rt-form").props["data-rt-form"], "closed");
  } finally { try { m && m.rt.unmount(); } catch { /* ignore */ } cleanupTimers(m); globalThis.fetch = origFetch; RT = null; }
});

test("stateful toggle/remove: exact request bodies, refreshed view reflects disabled/removed; default checkbox attempts never POST", async () => {
  const origFetch = globalThis.fetch; let m = null;
  try {
    const st = mockApi();
    st.custom = [{ id: "custom-aaaaaaaa", name: "法务", angle: "合规边界", prompt: "合规意见", enabled: true }];
    st.revision = 1;
    m = await mount(st);
    let tree = await openRoundtable(m);
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 7);
    // default checkbox: disabled and calling its onChange is a no-op
    const fixedCb = byAttr(tree, "data-rt-check", "proposal");
    assert.equal(fixedCb.props.disabled, true);
    fixedCb.props.onChange({ target: { checked: false } }); tree = await m.rt.settle(20);
    assert.equal(st.seatPosts().length, 0, "fixed default seat never posts");
    // custom toggle off
    const cb = byAttr(tree, "data-rt-check", "custom-aaaaaaaa");
    assert.equal(cb.props.disabled, false); assert.equal(cb.props.checked, true);
    cb.props.onChange({ target: { checked: false } });
    tree = await m.rt.settle(24);
    assert.equal(st.seatPosts().length, 1);
    assert.deepEqual(st.seatPosts()[0].body, { id: "demo", sessionId: "sess-1", action: "toggle", seatId: "custom-aaaaaaaa", enabled: false });
    assert.ok(text(byAttr(tree, "data-rt-status", "custom-aaaaaaaa")).includes("已停用 · 不参与下一轮"));
    assert.ok(text(byAttr(tree, "data-rt-summary")).includes("已选择 6 席参与下一轮圆桌"));
    assert.ok(text(byAttr(tree, "data-rt-notice")).includes("已停用 法务（下一轮生效）"));
    assert.equal(byAttr(tree, "data-rt-check", "custom-aaaaaaaa").props.checked, false);
    // toggle back on
    byAttr(tree, "data-rt-check", "custom-aaaaaaaa").props.onChange({ target: { checked: true } });
    tree = await m.rt.settle(24);
    assert.deepEqual(st.seatPosts()[1].body, { id: "demo", sessionId: "sess-1", action: "toggle", seatId: "custom-aaaaaaaa", enabled: true });
    assert.ok(text(byAttr(tree, "data-rt-summary")).includes("已选择 7 席参与下一轮圆桌"));
    // remove
    const rm = byAttr(tree, "data-rt-remove", "custom-aaaaaaaa");
    assert.equal(rm.props.disabled, false);
    rm.props.onClick();
    tree = await m.rt.settle(24);
    assert.deepEqual(st.seatPosts()[2].body, { id: "demo", sessionId: "sess-1", action: "remove", seatId: "custom-aaaaaaaa" });
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"] === "custom-aaaaaaaa").length, 0);
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 6);
    assert.ok(text(byAttr(tree, "data-rt-notice")).includes("已移除自定义席位：法务（下一轮生效）"));
    assert.ok(text(byAttr(tree, "data-rt-summary")).includes("已选择 6 席参与下一轮圆桌"));
  } finally { try { m && m.rt.unmount(); } catch { /* ignore */ } cleanupTimers(m); globalThis.fetch = origFetch; RT = null; }
});

test("stateful polling vs form (S5): refresh while the add form is open keeps the typed input and does not clobber the view; after closing, refresh picks up external changes", async () => {
  const origFetch = globalThis.fetch; let m = null;
  try {
    const st = mockApi();
    m = await mount(st);
    let tree = await openRoundtable(m);
    byAttr(tree, "data-rt-add").props.onClick(); tree = await m.rt.settle(20);
    byAttr(tree, "data-rt-name").props.onChange({ target: { value: "法务草稿" } }); tree = await m.rt.settle(20);
    // another writer (Lead root) adds a seat while this form is open
    st.custom = [{ id: "custom-bbbbbbbb", name: "后台席", angle: "外部写入", prompt: "p", enabled: true }]; st.revision = 1;
    const getsBefore = st.seatGets().length;
    tree = await refresh(m, tree);
    assert.ok(st.seatGets().length > getsBefore, "GET still issued");
    assert.equal(byAttr(tree, "data-rt-name").props.value, "法务草稿", "polling must not clobber the form input");
    assert.equal(byAttr(tree, "data-rt-form").props["data-rt-form"], "open");
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 6, "seats view not overwritten while form is open");
    // cancel the form, then refresh -> external change becomes visible
    byAttr(tree, "data-rt-add-cancel").props.onClick(); tree = await m.rt.settle(20);
    assert.equal(byAttr(tree, "data-rt-form").props["data-rt-form"], "closed");
    tree = await refresh(m, tree);
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 7);
    assert.ok(text(tree).includes("后台席"));
    assert.equal(byAttr(tree, "data-rt-name").props.value, "", "cancelled form cleared");
  } finally { try { m && m.rt.unmount(); } catch { /* ignore */ } cleanupTimers(m); globalThis.fetch = origFetch; RT = null; }
});

test("stateful honest states: corrupt view disables writes; read-only view disables controls; real roundtable records/snapshot render and stay untouched by seat writes", async () => {
  const origFetch = globalThis.fetch; let m = null;
  try {
    const st = mockApi();
    st.custom = [{ id: "custom-cccccccc", name: "法务", angle: "合规边界", prompt: "p", enabled: true }]; st.revision = 1;
    st.roundtable = { status: "ok", current: { round: 2, status: "open", seats: ["proposal", "safety", "cost", "user", "challenge", "split", "custom-cccccccc"], records: [{ seatId: "proposal", kind: "proposal", summary: "真实方案记录", evidence: "PLAN.md", at: "T1" }] }, frozenRounds: [], warnings: [], missingDefaultSeats: [] };
    m = await mount(st);
    let tree = await openRoundtable(m);
    const roundText = text(byAttr(tree, "data-rt-round"));
    assert.ok(roundText.includes("本轮圆桌") && roundText.includes("第 2 轮") && roundText.includes("进行中"), roundText);
    assert.ok(roundText.includes("本轮参与 7 席（开场快照）"));
    assert.ok(roundText.includes("方案：") && roundText.includes("真实方案记录") && roundText.includes("证据：PLAN.md"), roundText);
    // readonly view
    st.writable = false;
    tree = await refresh(m, tree);
    assert.ok(text(byAttr(tree, "data-rt-readonly")).includes("当前会话为只读（子会话）"));
    assert.equal(byAttr(tree, "data-rt-add").props.disabled, true);
    assert.equal(byAttr(tree, "data-rt-check", "custom-cccccccc").props.disabled, true);
    assert.equal(byAttr(tree, "data-rt-remove", "custom-cccccccc").props.disabled, true);
    assert.equal(st.seatPosts().length, 0, "read-only view never posts");
    // corrupt config after a write (simulated external corruption): disabled + honest warning, summary without 已选择
    st.writable = true; st.corrupt = true;
    tree = await refresh(m, tree);
    assert.ok(text(byAttr(tree, "data-rt-warning")).includes("席位配置损坏"));
    assert.ok(!text(byAttr(tree, "data-rt-summary")).includes("已选择"));
    assert.equal(byAttr(tree, "data-rt-add").props.disabled, true);
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 6, "corrupt view only renders the 6 default seats");
    // corrupt log
    st.corrupt = false; st.roundtable = { status: "corrupt", current: null, frozenRounds: [], warnings: [], missingDefaultSeats: [] };
    tree = await refresh(m, tree);
    assert.ok(text(byAttr(tree, "data-rt-log-corrupt")).includes("圆桌记录暂不可读（文件损坏）"));
    assert.equal(find(tree, n => n.props && n.props["data-rt-log-row"]).length, 0);
    // backend error on GET => honest unavailable state (no fake seats)
    st.failSeats = true;
    tree = await refresh(m, tree);
    assert.ok(text(byAttr(tree, "data-rt-error")).includes("席位配置暂不可用：backend down"));
    assert.equal(find(tree, n => n.props && n.props["data-rt-card"]).length, 0);
  } finally { try { m && m.rt.unmount(); } catch { /* ignore */ } cleanupTimers(m); globalThis.fetch = origFetch; RT = null; }
});

test("static source: roundtable code is real API driven, no global timers/localStorage additions, no old seat names", () => {
  for (const k of ["/api/prw-progress/roundtable-seats", "getSeats", "seatAction"]) assert.ok(SOURCE.includes(k));
  assert.ok(!/红蓝|蓝方|红方|蓝红/.test(SOURCE));
  assert.equal((SOURCE.match(/setInterval\(/g) || []).length, 1);
  assert.equal((SOURCE.match(/setTimeout\(/g) || []).length, 1);
  assert.equal((SOURCE.match(/localStorage\./g) || []).length, 2);
  assert.ok(!SOURCE.includes("dangerouslySetInnerHTML"));
});
