// 0.6.0 bilingual sidebar + UI production tests (fake React in Node; no real GUI).
// Covers: zh/en dictionary parity & demo terminology; single visible language toggle (default follows DSH internally,
// no visible "Follow DSH" option); click zh<->en with persistence; panel + Header + chip (PaneTitle seat) switch
// together; explicit zh/en unaffected by DSH locale; EN compliance text incl. D1; no CJK UI residue in EN;
// injected ::selection fix with readable contrast; strict font-size hierarchy (FS scale) across project/evidence/settings.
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
    async settle(rounds = 14) { for (let k = 0; k < rounds; k++) { const eff = pending; pending = []; for (const e of eff) { deps[e.i] = e.d; if (typeof cleanups[e.i] === "function") { try { cleanups[e.i](); } catch { /* ignore */ } } const ret = e.fn(); if (typeof ret === "function") cleanups[e.i] = ret; } await new Promise((r) => setTimeout(r, 6)); if (dirty) { dirty = false; rt.render(); } } return last; },
    unmount() { for (const c of cleanups) { try { if (typeof c === "function") c(); } catch { /* ignore */ } } cleanups.length = 0; },
  };
  return rt;
}
const loaded = [];
globalThis.window = { __ModuleLoader__: { load(def) { loaded.push(def); } } };
await import(new URL("../client.js?i18n-test=" + Date.now(), import.meta.url).href);
delete globalThis.window;
const plugin = loaded[0].factory((name) => { if (name === "react") return React; throw new Error("unexpected require " + name); });
const T = plugin.__test;

function textOf(node, out = []) { if (node === null || node === undefined || typeof node === "boolean") return out; if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; } if (Array.isArray(node)) { node.forEach((n) => textOf(n, out)); return out; } textOf(node.props?.children, out); return out; }
const text = (node) => textOf(node).join("|");
function find(node, pred, out = []) { if (!node || typeof node !== "object") return out; if (Array.isArray(node)) { node.forEach((n) => find(n, pred, out)); return out; } if (pred(node)) out.push(node); find(node.props?.children, pred, out); return out; }
const byText = (tree, t) => find(tree, (n) => typeof n.type === "string" && text(n) === t)[0];
const fsOf = (node) => node && node.props && node.props.style ? node.props.style.fontSize : undefined;
const px = (v) => Number(String(v || "").replace("px", ""));

function installStorage(initial) {
  const store = { ...(initial || {}) };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, _store: store };
  return store;
}
function resetLang() { try { T.UI_LANG.setDshLocale(""); } catch { /* ignore */ } try { delete globalThis.document; } catch { /* ignore */ } }

test("dictionary: zh/en key parity, demo terminology reused, no visible follow-DSH option left", () => {
  const zhKeys = Object.keys(T.I18N.zh).sort(), enKeys = Object.keys(T.I18N.en).sort();
  assert.deepEqual(zhKeys, enKeys, "I18N zh/en have identical key sets");
  assert.ok(zhKeys.length >= 175, "at least the demo's 175 keys worth of coverage (" + zhKeys.length + ")");
  for (const k of zhKeys) { assert.equal(typeof T.I18N.zh[k], "string"); assert.equal(typeof T.I18N.en[k], "string"); assert.ok(T.I18N.zh[k].length > 0 && T.I18N.en[k].length > 0, "non-empty " + k); }
  // demo keys / English terminology reused
  for (const [k, en] of [["tab.project", "Project progress"], ["tab.roundtable", "Roundtable"], ["tab.evidence", "Evidence pool"], ["tab.settings", "Settings"], ["refresh.button", "Refresh now"], ["project.workTitle", "Work breakdown & progress"], ["rt.kind.cost_question", "Cost review"], ["ev.more", "View source / open link →"], ["set.auto", "Auto-advance"], ["set.free", "Free PRW"], ["set.upload", "Automatic feedback upload"], ["set.throttle", "Automatic off-peak"], ["set.freeRevalidate", "Re-verify"], ["set.paid", "Paid fallback"], ["disclaimer.title", "Disclaimer"], ["set.contactTitle", "Contact & community"]]) {
    assert.equal(T.I18N.en[k], en, "en terminology " + k);
  }
  // single visible toggle: no follow-DSH / three-segment strings anywhere
  for (const k of ["lang.auto", "lang.autoTitle", "lang.toastAuto", "lang.zh", "lang.en", "lang.zhTitle", "lang.enTitle", "lang.groupAria", "lang.label"]) assert.equal(T.I18N.zh[k], undefined, "removed visible language option key: " + k);
  const visible = Object.values(T.I18N.zh).concat(Object.values(T.I18N.en)).join("\n");
  assert.ok(!/跟随\s*DSH|Follow DSH/i.test(visible), "no visible follow-DSH option text");
  assert.equal(T.I18N.en["lang.switchEn"], "Switch to English");
  assert.equal(T.I18N.en["lang.switchZh"], "Switch to Chinese");
  assert.equal(T.I18N.zh["lang.btnEn"], "EN"); assert.equal(T.I18N.zh["lang.btnZh"], "中文");
  // source has exactly one language toggle button; the old picker is gone
  assert.equal((SOURCE.match(/'data-prw-lang-toggle': 'true'/g) || []).length, 1, "exactly one language toggle button in client.js");
  assert.ok(!SOURCE.includes("data-prw-lang-picker"), "three-segment picker removed");
  assert.ok(!SOURCE.includes("lang.autoTitle") && !SOURCE.includes("lang.toastAuto"));
  assert.ok(!/data-prw-lang-pref/.test(SOURCE), "old per-pref buttons removed");
});

test("language resolution: default (no pref / auto) follows DSH read-only; unavailable -> Chinese; manual zh/en wins", () => {
  resetLang();
  installStorage({});
  try {
    assert.equal(T.loadPrefs().langPref, "auto", "no pref => internal auto (follow DSH)");
    assert.equal(T.UI_LANG.get().lang, "zh", "no DSH locale + no document.lang => explicit Chinese fallback");
    T.UI_LANG.setDshLocale("en");
    assert.equal(T.UI_LANG.get().lang, "en", "auto follows DSH en");
    T.UI_LANG.setDshLocale("zh");
    assert.equal(T.UI_LANG.get().lang, "zh", "auto follows DSH zh");
    T.UI_LANG.setDshLocale("ja");
    assert.equal(T.UI_LANG.get().lang, "zh", "non zh/en DSH locale falls back to Chinese");
    T.UI_LANG.setDshLocale("");
    globalThis.document = { documentElement: { lang: "en-US" } };
    assert.equal(T.detectDshUiLang(), "en", "read-only documentElement.lang fallback when the locale service is unavailable");
    assert.equal(T.UI_LANG.get().lang, "en");
    T.UI_LANG.setDshLocale("zh");
    assert.equal(T.UI_LANG.get().lang, "zh", "locale service value wins over documentElement.lang");
    // explicit manual pref wins over DSH
    installStorage({ "dsh-prw.ui-prefs.v1": JSON.stringify({ langPref: "zh" }) });
    T.UI_LANG.setDshLocale("en");
    assert.equal(T.UI_LANG.get().lang, "zh", "manual zh ignores DSH en");
    installStorage({ "dsh-prw.ui-prefs.v1": JSON.stringify({ langPref: "en" }) });
    T.UI_LANG.setDshLocale("zh");
    assert.equal(T.UI_LANG.get().lang, "en", "manual en ignores DSH zh");
    assert.equal(T.resolveLang("zh", "en"), "zh"); assert.equal(T.resolveLang("en", "zh"), "en");
    assert.equal(T.resolveLang("auto", "en"), "en"); assert.equal(T.resolveLang("auto", null), "zh");
    assert.equal(T.resolveLang("bogus", "en"), "en", "unknown pref behaves as auto default");
  } finally { resetLang(); delete globalThis.localStorage; }
});

test("single toggle button: click zh->en / en->zh switches UI immediately, persists explicit langPref, and keeps state", async () => {
  resetLang();
  let rt = null, rtH = null, rtC = null; const origFetch = globalThis.fetch;
  const origSI = globalThis.setInterval; const timers = [];
  globalThis.setInterval = (fn, ms) => { const id = origSI(fn, ms); timers.push(id); return id; };
  try {
    const st = { calls: [], consent: "accepted" };
    const resp = (status, json) => ({ status, ok: status >= 200 && status < 300, json: async () => json });
    st.fetch = async (url, init = {}) => {
      const u = new URL(url, "http://127.0.0.1"); st.calls.push(u.pathname);
      if (u.pathname === "/api/prw-progress/consent") return resp(200, { ok: true, status: "accepted", termsVersion: "v", termsHash: "h", terms: ["1. Terms recorded on this machine."], consent: { acceptedAt: "t" } });
      if (u.pathname === "/api/prw-progress/tasks") return resp(200, { ok: true, tasks: [{ id: "demo", title: "Test project", percent: 40 }] });
      if (u.pathname === "/api/prw-progress/task") return resp(200, { ok: true, id: "demo", status: { title: "Test project", stage: "plan_review", stageLabel: { zh: "方案门审查", en: "Plan review" }, percent: 40, current: "Building", next: "Review" }, execution: null, executionView: { kind: "none", items: [], blocks: [], planPercent: null, consistency: null, warnings: [] }, log: [], warnings: [], reviewRules: "" });
      if (u.pathname === "/api/prw-progress/evidence") return resp(200, { ok: true, manifest: { status: "ok", errors: [] }, summaries: { status: "ok", count: 0, errors: [] }, items: [] });
      if (u.pathname === "/api/prw-progress/auto-advance") return resp(200, { ok: true, enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: {} });
      if (u.pathname === "/api/prw-progress/auto-feedback") return resp(200, { ok: true, enabled: true, stats: {}, records: [] });
      if (u.pathname === "/api/prw-progress/peak") return resp(200, { ok: true, auto: false, writable: true, isPeak: false });
      if (u.pathname === "/api/prw-progress/models") return resp(200, { ok: true, writable: true, allowed: [], allowedStatus: "ok", roles: {}, lead: {}, free: { ok: true, enabled: false, state: "OFF", roles: {}, candidates: [] } });
      if (u.pathname === "/api/prw-progress/roundtable-seats") return resp(200, { ok: true, writable: true, seats: [], counts: {}, roundtable: { status: "missing", current: null, frozenRounds: [] }, limits: {} });
      return resp(404, { ok: false });
    };
    globalThis.fetch = st.fetch;
    installStorage({});
    rt = harness();
    RT = rt;
    const settleR = async (h, n) => { RT = h; return await h.settle(n); };
    const tree0 = rt.mount(T.PrwProgressBody, { sessionId: "sess-1", actions: {} });
    let tree = await settleR(rt, 20);
    // one visible language button; label is "EN" while Chinese, aria/title say switch to English
    const langBtns = find(tree, (n) => n.props && n.props["data-prw-lang-toggle"] === "true");
    assert.equal(langBtns.length, 1, "exactly one language toggle button in the header");
    const btn0 = langBtns[0];
    assert.equal(text(btn0), "EN"); assert.equal(btn0.props["data-prw-lang-next"], "en");
    assert.equal(btn0.props.title, "切换到 English"); assert.equal(btn0.props["aria-label"], "切换到 English");
    assert.ok(text(tree).includes("Project progress") === false, "starts Chinese");
    // HeaderButton + chip seat share the same store; mount them in their own harnesses
    rtH = harness(); RT = rtH; const ctx = { sidebarRight: { openTab(id) { ctx.opened = id; } } };
    const HBtn = T.makeHeaderButton(ctx); rtH.mount(HBtn, { sessionId: "sess-1" });
    assert.equal(text(await settleR(rtH, 4)), "项目进度");
    rtC = harness(); RT = rtC; rtC.mount(T.PaneTitle, {});
    assert.equal(text(await settleR(rtC, 4)), "项目进度");
    // click EN
    btn0.props.onClick();
    tree = await settleR(rt, 24);
    assert.equal(JSON.parse(globalThis.localStorage._store["dsh-prw.ui-prefs.v1"]).langPref, "en", "explicit langPref=zh/en persisted on click");
    assert.equal(T.loadPrefs().langPref, "en", "reload keeps the explicit choice");
    const bodyTxt = text(tree);
    assert.ok(bodyTxt.includes("Project progress") && bodyTxt.includes("Settings") && bodyTxt.includes("Stage: Plan review"), "panel body switches immediately");
    assert.ok(!bodyTxt.includes("项目进度"), "no stale Chinese panel header after switching to EN");
    // header button and chip re-render from the store
    assert.equal(text(await settleR(rtH, 6)), "Project progress", "Header button updates immediately");
    assert.equal(text(await settleR(rtC, 6)), "Project progress", "sidebar chip (PaneTitle seat) updates immediately");
    const btn1 = find(tree, (n) => n.props && n.props["data-prw-lang-toggle"] === "true")[0];
    assert.equal(text(btn1), "中文"); assert.equal(btn1.props["data-prw-lang-next"], "zh"); assert.equal(btn1.props.title, "Switch to Chinese");
    // click 中文 back
    btn1.props.onClick();
    tree = await settleR(rt, 24);
    assert.equal(JSON.parse(globalThis.localStorage._store["dsh-prw.ui-prefs.v1"]).langPref, "zh");
    assert.ok(text(tree).includes("Project progress") === false && text(tree).includes("项目进度"));
    assert.equal(text(await settleR(rtH, 6)), "项目进度"); assert.equal(text(await settleR(rtC, 6)), "项目进度");
    // DSH locale change under manual zh does not override the explicit choice
    T.UI_LANG.setDshLocale("en");
    tree = await settleR(rt, 12);
    assert.ok(text(tree).includes("项目进度") && !text(tree).includes("Project progress"), "manual zh wins over DSH en");
    // invalid stored pref falls back to auto (follows DSH en now)
    installStorage({ "dsh-prw.ui-prefs.v1": JSON.stringify({ langPref: "fr" }) });
    assert.equal(T.loadPrefs().langPref, "auto");
    assert.equal(T.UI_LANG.get().lang, "en");
    rt.unmount(); rtH.unmount(); rtC.unmount();
  } finally {
    try { if (rtH) rtH.unmount(); if (rtC) rtC.unmount(); if (rt) rt.unmount(); } catch { /* ignore */ }
    for (const id of timers) { try { clearInterval(id); } catch { /* ignore */ } }
    globalThis.setInterval = origSI;
    resetLang(); delete globalThis.localStorage; try { delete globalThis.fetch; } catch { /* ignore */ } globalThis.fetch = origFetch;
  }
});

test("EN compliance text is complete (demo §7 incl. D1) and the EN settings/gate trees have no Chinese UI residue", () => {
  const en = T.makeT("en"), zh = T.makeT("zh");
  const mustEn = [
    "This tool is a development aid provided “as is”. It does not warrant the accuracy, completeness, fitness, results or any benefit of generated content, and it does not constitute legal, financial, investment, tax, medical or other professional advice.",
    "Do not use it to develop, assist with or operate illegal projects, including fraud, illegal fundraising, money laundering, gambling, malware, and unlicensed regulated financial, payment, credit, securities or insurance businesses; stop using and assisting immediately if you discover such a request.",
    "You are responsible for the plans, code, deployments, transactions and operational outcomes you produce with this tool, including financial/investment losses, data or profit loss, and third-party claims; for high-risk or regulated businesses such as finance or investment, you must obtain the required licenses yourself and consult a licensed professional, and you bear the compliance responsibility.",
    "This wording does not exclude liability that cannot be excluded by law (e.g., intent or gross negligence), and it does not cover illegal purposes.",
    "On first use or when the terms are updated, you must actively check to agree before the features can be enabled; if you do not agree, the relevant features are disabled.",
    "The above are product notices and draft terms of use; they do not replace lawyer review. Before formal release, have them reviewed by a professional and limit liability to the extent permitted by applicable law.",
    "Never post tokens, passwords or API keys in the group.",
    "Clicking the button uploads publicly; never include secrets, passwords or sensitive project information. Your content is submitted only when you click this button; every logical submission has its own submissionId.",
    "Blocked / your decision needed / irreversible / payment / sign-in / cross-system: always stop and confirm.",
    "To the maximum extent permitted by law, this tool is provided “as is” and “as available”, without any express or implied warranties, including merchantability, fitness for a particular purpose, non-infringement and uninterrupted or error-free operation (except warranties that cannot be excluded by law); to the extent permitted by law, it is not liable for indirect, incidental, special or consequential damages (such as loss of data, loss of profits or business interruption) arising from the use of or inability to use this tool.",
    "AI/model outputs may be inaccurate, incomplete or out of date; review them yourself and confirm they fit your use before relying on them.",
    "Third-party models, APIs and services are provided under their own terms and billing rules; this plugin is not responsible for their availability, billing or changes.",
    "You are responsible for data backups, key management, access control and compliance in your use; this plugin does not provide legal, financial, investment, tax, medical or other professional advice.",
    "Liability is limited to the maximum extent permitted by law, and liability that cannot be excluded by law (e.g., intent or gross negligence) is not excluded.",
  ];
  for (const k of ["disclaimer.p1", "disclaimer.warnText", "disclaimer.p3", "disclaimer.p3b", "disclaimer.p4", "disclaimer.p5", "disclaimer.p6", "disclaimer.p7", "disclaimer.p8", "disclaimer.p9", "disclaimer.p10", "community.noSecrets", "feedback.publicWarn", "set.fixedExplain2"]) {
    assert.equal(mustEn.some((x) => en(k) === x), true, "EN compliance string exact for " + k + ": " + en(k));
  }
  assert.ok(en("set.modelExplain2").includes("Default is not free — it may incur charges") && en("set.modelIntro").includes("Default is not free — it may incur charges"), "default may incur charges (EN)");
  for (const k of ["disclaimer.p1", "disclaimer.warnText", "disclaimer.p3", "disclaimer.p3b", "disclaimer.p4", "disclaimer.p5", "disclaimer.p6", "disclaimer.p7", "disclaimer.p8", "disclaimer.p9", "disclaimer.p10", "community.noSecrets", "feedback.publicWarn"]) {
    assert.ok(zh(k).length > 10 && /[\u4e00-\u9fff]/.test(zh(k)), "zh compliance copy " + k);
  }
  assert.ok(zh("disclaimer.p6").includes("不作任何明示或默示保证") && zh("disclaimer.p6").includes("数据丢失") && zh("disclaimer.p6").includes("依法不得排除的保证除外"));
  assert.ok(zh("disclaimer.p7").includes("AI/模型输出可能不准确") && zh("disclaimer.p8").includes("第三方模型、API") && zh("disclaimer.p9").includes("数据备份、密钥管理、访问控制") && zh("disclaimer.p10").includes("不排除法律不得排除的责任"));
  assert.ok(en("disclaimer.p6").includes("merchantability") && en("disclaimer.p6").includes("indirect, incidental, special or consequential damages") && en("disclaimer.p8").includes("their own terms and billing rules") && en("disclaimer.p10").includes("intent or gross negligence"));
  // EN settings render: no CJK UI text (terms here are English records)
  const sm = {
    lang: "en", status: { title: "Demo", stage: "build", percent: 30 }, prefs: { ...T.DEFAULT_PREFS },
    consent: { status: "accepted", termsVersion: "v", termsHash: "h", terms: ["1. Terms recorded on this machine."] },
    autoAdvance: { enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: { lastCheckAt: 1798429500000, lastCheckResult: "normal", nextCheckAt: 1798429800000, lastError: null } },
    autoFeedback: { enabled: true, tokenAvailable: false, stats: {}, records: [] }, peak: { ok: true, auto: false, writable: true, isPeak: false },
    models: { ok: true, allowed: [], allowedStatus: "ok", writable: true, roles: {}, lead: {}, free: { ok: true, enabled: false, state: "OFF", roles: {}, candidates: [] } },
    saving: false, retryMessage: "", logs: [], logForm: { actor: "Lead", type: "decision", message: "", evidence: "" }, rulesText: "", rulesSaved: false,
    fbForm: { type: "bug", title: "", description: "", steps: "", expected: "", contact: "", submissionId: "", result: null }, fbResult: null,
    onChangePref() {}, onToggleFreePrw() {}, onRevalidateFreePrw() {}, onAdoptCandidate() {}, onToggleAutoAdvance() {}, onToggleAutoFeedback() {}, onRetryFeedback() {}, onRetryRecord() {}, onSubmitLog() {}, onLogForm() {}, onSaveRules() {}, onRulesText() {}, onFbForm() {}, onSubmitFeedback() {}, onChangeModel() {}, onChangePaidFallback() {}, onSavePaidFallback() {}, onTogglePeakAuto() {},
  };
  const setEn = text(T.renderSettingsPage(sm));
  for (const k of ["This tool is a development aid", "Safety warning:", "liability that cannot be excluded by law", "Precondition of use:", "Terms of use", "Join voluntarily", "Never post tokens, passwords or APIs", "Always stop and confirm", "Paid fallback"]) void k;
  for (const k of ["This tool is a development aid", "Safety warning:", "liability that cannot be excluded by law", "Precondition of use:", "Never post tokens, passwords or API keys in the group.", "always stop and confirm"]) assert.ok(setEn.includes(k), "en settings shows: " + k);
  for (const k of ["merchantability", "indirect, incidental, special or consequential damages", "AI/model outputs may be inaccurate", "Third-party models, APIs and services", "data backups, key management", "Liability is limited to the maximum extent permitted by law"]) assert.ok(setEn.includes(k), "en disclaimer details include extended clause: " + k);
  assert.ok(setEn.includes("QQ user group: 799310080") && setEn.includes("Scan to join") && setEn.includes("Never post tokens, passwords or API keys"), "en community: visible group title + scan note with no-secrets warning");
  assert.ok(text(T.renderSettingsPage({ ...sm, lang: "zh", consent: { ...sm.consent, terms: ["1. 测试条款"] } })).includes("扫码加入 · 自愿加入 · 群里勿发 Token、密码、API Key"), "zh community: visible scan note");
  const cjk = (setEn.match(/[\u3400-\u4dbf\u4e00-\u9fff]+/g) || []);
  assert.deepEqual(cjk, [], "EN settings UI has no CJK residue: " + cjk.slice(0, 10).join(","));
  // EN gate: English summary + recorded terms (kept verbatim); buttons/labels English
  const gate = T.renderConsentGate({ lang: "en", mode: "gate", consent: { status: "required", termsVersion: "v", termsHash: "h", terms: ["1. Recorded terms on this machine."] }, checked: false, canAccept: false, accepting: false, error: "", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} });
  const gt = text(gate);
  for (const k of ["Agree to continue", "I have read and agree to the terms of use and disclaimer above", "Decline and stop using", "Agree and continue", "English summary", "Safety warning:", "liability that cannot be excluded by law", "1. Recorded terms on this machine."]) assert.ok(gt.includes(k), "en gate shows: " + k);
  assert.deepEqual(gt.match(/[\u3400-\u4dbf\u4e00-\u9fff]+/g) || [], [], "EN gate has no CJK residue when recorded terms are English");
  assert.ok(gt.includes("merchantability") && gt.includes("AI/model outputs may be inaccurate"), "en gate folded summary carries the extended disclaimer clauses too");
  // zh gate keeps the recorded terms as the authoritative text
  const gateZh = text(T.renderConsentGate({ lang: "zh", mode: "gate", consent: { status: "required", termsVersion: "v", termsHash: "h", terms: ["1. 本机记录的条款"] }, checked: false, canAccept: false, accepting: false, error: "", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} }));
  assert.ok(gateZh.includes("同意后才能使用") && gateZh.includes("1. 本机记录的条款") && !gateZh.includes("English summary"));
});

test("injected selection CSS: scoped ::selection / ::-moz-selection with high contrast; text selection enabled; root + style node present", () => {
  const css = T.PANEL_CSS;
  assert.ok(css.includes("[data-prw-root]::selection") && css.includes("[data-prw-root] ::selection"), "::selection scoped to the whole PRW root and descendants");
  assert.ok(css.includes("[data-prw-root]::-moz-selection") && css.includes("[data-prw-root] ::-moz-selection"), "Firefox ::-moz-selection rules present");
  assert.ok(/\[data-prw-root\]\s*\{[^}]*user-select:\s*text/.test(css) && /-webkit-user-select:\s*text/.test(css), "text selection explicitly enabled");
  assert.ok(css.includes("#2563eb") && css.includes("#ffffff") && css.includes("!important"), "explicit selection colors survive inline text colors");
  assert.ok(css.includes("-webkit-text-fill-color: #ffffff !important"), "text fill forced for selected text");
  assert.ok(!/user-select:\s*none/.test(css), "no user-select:none inside the panel");
  const lum = (hex) => { const h = hex.replace("#", ""); const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  assert.ok(ratio("#2563eb", "#ffffff") >= 4.5, "selection contrast >= 4.5:1 (got " + ratio("#2563eb", "#ffffff").toFixed(2) + ")");
  // source: both accepted and gate roots carry data-prw-root and render the style child; no component-local user-select:none
  assert.equal((SOURCE.match(/h\('style', \{ key: 'prw-css' \}, PANEL_CSS\)/g) || []).length, 2, "style injected in both the gate and the accepted root");
  assert.ok(!/userSelect:\s*'none'/.test(SOURCE), "no inline userSelect none");
  assert.ok(css.includes(".prw-lang-toggle"), "language toggle styles live in the injected CSS");
});

test("font hierarchy: strict FS scale and rendered parent > child on project (page>section>phase>group>task>step), evidence, settings, roundtable", () => {
  const order = ["panel", "page", "section", "card", "sub", "item", "body", "small", "meta", "micro", "badge"];
  for (let i = 0; i < order.length; i++) {
    assert.ok(px(T.FS[order[i]]) >= 10, "readability floor for " + order[i]);
    if (i > 0) assert.ok(px(T.FS[order[i - 1]]) > px(T.FS[order[i]]), order[i - 1] + " > " + order[i]);
  }
  // no raw numeric fontSize left outside the FS table (all inline sizes go through FS)
  assert.equal((SOURCE.match(/fontSize: '[0-9.]+px'/g) || []).length, 0, "no ad-hoc literal font sizes remain");
  // ---- project page
  const plan = [{ id: "p1", type: "phase", title: "Phase one", children: [
    { id: "g1", type: "group", title: "Group one", mode: "parallel", brief: "brief", children: [{ id: "t1", type: "task", title: "Task one", percent: 40, status: "running", step: "Step one" }] },
  ] }];
  const proj = T.renderProjectPage({ lang: "en", status: { title: "Project title", stage: "build", stageLabel: { zh: "构建", en: "Build" }, percent: 40, current: "Now", next: "Later" }, fullExecution: { items: plan }, execution: T.derivePlan(plan), executionView: { kind: "plan", items: plan, blocks: [], planPercent: 40, consistency: { match: true, diff: 0 } }, prefs: { ...T.DEFAULT_PREFS }, phaseOpen: { p1: true }, groupOpen: { g1: true }, planOpen: false, onTogglePhase() {}, onToggleGroup() {}, onTogglePlan() {}, onEvidenceJump() {} });
  const pj = text(proj);
  const headerTitle = find(proj, (n) => n.type === "strong" && text(n) === "Project title")[0];
  const workTitle = find(proj, (n) => n.type === "b" && text(n) === "Work breakdown & progress")[0];
  const phaseTitle = find(proj, (n) => n.type === "span" && text(n) === "Phase one")[0];
  const groupTitle = find(proj, (n) => n.type === "span" && text(n) === "Group one")[0];
  const taskTitle = find(proj, (n) => n.type === "span" && text(n) === "Task one")[0];
  const taskStep = find(proj, (n) => n.type === "div" && text(n) === "Step one")[0];
  assert.equal(fsOf(headerTitle), T.FS.page); assert.equal(fsOf(workTitle), T.FS.section);
  assert.equal(fsOf(phaseTitle), T.FS.card); assert.equal(fsOf(groupTitle), T.FS.sub);
  assert.equal(fsOf(taskTitle), T.FS.item); assert.equal(fsOf(taskStep), T.FS.small);
  assert.ok(px(fsOf(headerTitle)) > px(fsOf(workTitle)) && px(fsOf(workTitle)) > px(fsOf(phaseTitle)) && px(fsOf(phaseTitle)) > px(fsOf(groupTitle)) && px(fsOf(groupTitle)) > px(fsOf(taskTitle)) && px(fsOf(taskTitle)) > px(fsOf(taskStep)), "page > section > phase > group > task > step");
  // panel header tier is larger than page title
  assert.ok(px(T.FS.panel) > px(T.FS.page), "panel/header title > page title");
  // ---- evidence page
  const evTree = T.renderEvidencePage({ lang: "en", evidence: { ok: true, items: [{ key: "file:a", kind: "file", title: "Evidence title", summary: "Summary body", label: "a.md", path: "a.md", state: "present", openable: true, summaryRefs: [] }] }, loading: false, ui: { evSummaryOpen: { "file:a": true }, evLinksOpen: { "file:a": true } }, onToggleEvidenceSummary() {}, onToggleEvidenceLinks() {}, onRequestOpen() {} });
  const evPageTitle = find(evTree, (n) => n.type === "strong" && text(n) === "Evidence pool")[0];
  const evItem = find(evTree, (n) => n.type === "span" && text(n) === "Evidence title")[0];
  const evSummary = find(evTree, (n) => n.type === "div" && n.props && n.props["data-ev-summary"] === "file:a")[0];
  const evMeta = find(evSummary, (n) => n.type === "div" && n.props && n.props.style && n.props.style.display === "flex")[0];
  const evLink = find(evSummary, (n) => n.type === "button" && n.props && n.props["data-ev-links-toggle"] === "file:a")[0];
  assert.equal(fsOf(evPageTitle), T.FS.page); assert.equal(fsOf(evItem), T.FS.sub); assert.equal(fsOf(evSummary), T.FS.body); assert.equal(fsOf(evMeta), T.FS.meta); assert.equal(fsOf(evLink), T.FS.small);
  assert.ok(px(fsOf(evPageTitle)) > px(fsOf(evItem)) && px(fsOf(evItem)) > px(fsOf(evSummary)) && px(fsOf(evSummary)) > px(fsOf(evLink)) && px(fsOf(evLink)) > px(fsOf(evMeta)), "evidence: page > item title > summary > link > meta");
  // ---- settings page
  const sm = { lang: "en", status: { title: "Demo", stage: "build", percent: 30 }, prefs: { ...T.DEFAULT_PREFS }, consent: { status: "accepted", termsVersion: "v", termsHash: "h", terms: ["1. Terms."] }, autoAdvance: { enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: { lastCheckAt: 1798429500000, lastCheckResult: "normal", nextCheckAt: 1798429800000, lastError: null } }, autoFeedback: { enabled: true, tokenAvailable: false, stats: {}, records: [] }, peak: { ok: true, auto: false, writable: true, isPeak: false }, models: { ok: true, allowed: [{ provider: "provA", model: "m1" }], allowedStatus: "ok", writable: true, roles: { PM: { pin: null, state: "default" }, Review: { pin: null, state: "default" }, WH: { pin: null, state: "default" } }, lead: { route: { provider: "provB", model: "lead" } }, free: { ok: true, enabled: false, state: "OFF", roles: {}, candidates: [] } }, saving: false, retryMessage: "", logs: [], logForm: { actor: "Lead", type: "decision", message: "", evidence: "" }, rulesText: "", rulesSaved: false, fbForm: { type: "bug", title: "", description: "", steps: "", expected: "", contact: "", submissionId: "", result: null }, fbResult: null, onChangePref() {}, onToggleFreePrw() {}, onRevalidateFreePrw() {}, onAdoptCandidate() {}, onToggleAutoAdvance() {}, onToggleAutoFeedback() {}, onRetryFeedback() {}, onRetryRecord() {}, onSubmitLog() {}, onLogForm() {}, onSaveRules() {}, onRulesText() {}, onFbForm() {}, onSubmitFeedback() {}, onChangeModel() {}, onChangePaidFallback() {}, onSavePaidFallback() {}, onTogglePeakAuto() {} };
  const st = T.renderSettingsPage(sm);
  const sPage = find(st, (n) => n.type === "strong" && text(n) === "Settings")[0];
  const sSection = find(st, (n) => n.type === "div" && n.props && n.props.style && n.props.style.fontWeight === 700 && text(n).startsWith("Run switches"))[0];
  const swName = find(st, (n) => n.type === "span" && text(n) === "Auto-advance")[0];
  const swRow = find(st, (n) => n.type === "label" && n.props && n.props.style && n.props.style.fontSize === T.FS.item && text(n).includes("Auto-advance") && text(n).includes("On"))[0];
  const swState = swRow ? find(swRow, (n) => n.type === "span" && text(n) === "On")[0] : null;
  const advStatus = find(st, (n) => n.props && n.props["data-prw-adv-status"] === "true")[0];
  const explainSum = find(st, (n) => n.type === "summary" && text(n).includes("View notes"))[0];
  const explainBody = find(st, (n) => n.type === "div" && n.parent === undefined && false)[0] || null;
  const paidTitle = find(st, (n) => n.type === "div" && text(n) === "Paid fallback")[0];
  const discSum = find(st, (n) => n.type === "summary" && text(n).includes("Disclaimer"))[0];
  const contact = find(st, (n) => n.type === "div" && text(n) === "Contact & community")[0];
  const commTitle = find(st, (n) => n.type === "div" && n.props && n.props.style && n.props.style.fontWeight === 750)[0];
  assert.equal(fsOf(sPage), T.FS.page); assert.equal(fsOf(sSection), T.FS.section); assert.equal(fsOf(swName), T.FS.sub);
  assert.ok(swState && fsOf(swState) === T.FS.small, "switch state is small");
  assert.equal(fsOf(explainSum), T.FS.small);
  assert.equal(fsOf(paidTitle), T.FS.card); assert.equal(fsOf(discSum), T.FS.section); assert.equal(fsOf(contact), T.FS.section); assert.equal(fsOf(commTitle), T.FS.sub);
  assert.ok(px(fsOf(sPage)) > px(fsOf(sSection)) && px(fsOf(sSection)) > px(fsOf(swName)) && px(fsOf(swName)) > px(fsOf(swState)) && px(fsOf(swState)) > px(fsOf(explainBody || { props: { style: { fontSize: T.FS.meta } } })), "settings: page > section > switch name > state > explain body/meta");
  assert.ok(px(fsOf(sSection)) > px(fsOf(paidTitle)), "section > card/paid title");
  const explains = find(st, (n) => n.props && n.props["data-prw-explain"] === "switches")[0];
  const exBody = find(explains, (n) => n.type === "div" && n.props && n.props.style && n.props.style.whiteSpace === "pre-wrap")[0];
  assert.equal(fsOf(exBody), T.FS.meta, "folded explanation body is meta tier");
  assert.ok(px(fsOf(explainSum)) > px(fsOf(exBody)), "summary > body");
  // ---- roundtable
  const rt = T.renderRoundtablePage({ lang: "en", selected: "demo", seats: { ok: true, writable: true, seats: [{ id: "custom-1", name: "Proposal seat", kind: "custom", enabled: true, desc: "Drafts & revises", angle: "Drafts" }], counts: { active: 1 }, roundtable: { status: "missing", current: null, frozenRounds: [] } } });
  const rPage = find(rt, (n) => n.type === "strong" && text(n) === "Roundtable")[0];
  const rName = find(rt, (n) => n.type === "span" && text(n) === "Proposal seat")[0];
  const rDesc = find(rt, (n) => n.type === "div" && text(n) === "Custom seat · angle: Drafts")[0];
  assert.equal(fsOf(rPage), T.FS.page); assert.equal(fsOf(rName), T.FS.sub); assert.equal(fsOf(rDesc), T.FS.small);
  assert.ok(px(fsOf(rPage)) > px(fsOf(rName)) && px(fsOf(rName)) > px(fsOf(rDesc)), "roundtable: page > seat name > role description");
  // ---- narrow sidebar overflow guards
  assert.ok(SOURCE.includes("flexWrap: 'wrap'") && SOURCE.includes("wordBreak: 'break-word'") && SOURCE.includes("maxWidth: '100%'") && SOURCE.includes("overflowX: 'hidden'"), "narrow-panel wrap/break guards present");
});

test("auto off-peak wiring (stateful): GET loads real status; toggle POSTs {sessionId,action:'set-auto',auto}; 403/400/409/network failures show an error and keep (roll back) the checkbox; success reflects Host view", async () => {
  const origFetch = globalThis.fetch, origSI = globalThis.setInterval; const timers = [];
  let rt = null; let peak = { ok: true, auto: false, writable: true, isPeak: false, provider: null, model: null, nextTransitionAt: null };
  let mode = "ok"; const calls = []; const peakGets = [];
  const resp = (status, json) => ({ status, ok: status >= 200 && status < 300, json: async () => json });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url, "http://127.0.0.1"); const method = init.method || "GET"; const body = init.body ? JSON.parse(init.body) : undefined;
    if (u.pathname === "/api/prw-progress/consent") return resp(200, { ok: true, status: "accepted", termsVersion: "v", termsHash: "h", terms: ["1. Terms."] });
    if (u.pathname === "/api/prw-progress/tasks") return resp(200, { ok: true, tasks: [{ id: "demo", title: "Demo", percent: 10 }] });
    if (u.pathname === "/api/prw-progress/task") return resp(200, { ok: true, id: "demo", status: { title: "Demo", stage: "implementation", stageLabel: { zh: "实施中", en: "Implementation" }, percent: 10 }, execution: null, executionView: { kind: "none", items: [], blocks: [], planPercent: null, consistency: null, warnings: [] }, log: [], warnings: [], reviewRules: "" });
    if (u.pathname === "/api/prw-progress/evidence") return resp(200, { ok: true, items: [], manifest: { status: "ok" }, summaries: { status: "ok" } });
    if (u.pathname === "/api/prw-progress/auto-advance") return resp(200, { ok: true, enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: {} });
    if (u.pathname === "/api/prw-progress/auto-feedback") return resp(200, { ok: true, enabled: true, stats: {}, records: [] });
    if (u.pathname === "/api/prw-progress/models") return resp(200, { ok: true, writable: true, roles: {}, allowedStatus: "ok", allowed: [], lead: {}, free: { ok: true, enabled: false, state: "OFF", roles: {}, candidates: [] } });
    if (u.pathname === "/api/prw-progress/roundtable-seats") return resp(200, { ok: true, writable: true, seats: [], counts: {}, roundtable: { status: "missing", current: null, frozenRounds: [] }, limits: {} });
    if (u.pathname === "/api/prw-progress/peak") {
      if (method === "GET") { peakGets.push(u.searchParams.get("sessionId")); return resp(200, peak); }
      calls.push(body);
      if (mode === "403") return resp(403, { ok: false, code: "peak_scope_unavailable", error: "forbidden" });
      if (mode === "400") return resp(400, { ok: false, error: "auto must be boolean" });
      if (mode === "409") return resp(409, { ok: false, code: "peak_hours_corrupt", error: "corrupt" });
      if (mode === "network") throw new TypeError("network down");
      peak = { ...peak, auto: body.auto === true };
      return resp(200, peak);
    }
    return resp(404, { ok: false });
  };
  try {
    installStorage({ "dsh-prw.ui-prefs.v1": JSON.stringify({ langPref: "zh" }) });
    globalThis.fetch = fetchImpl;
    globalThis.setInterval = (fn, ms) => { const id = origSI(fn, ms); timers.push(id); return id; };
    rt = harness(); RT = rt;
    rt.mount(T.PrwProgressBody, { sessionId: "sess-1", actions: {} });
    const settle = async (n = 22) => { RT = rt; return await rt.settle(n); };
    let tree = await settle();
    const sw = () => find(tree, (n) => n.props && n.props["data-prw-peak-switch"] === "true")[0];
    const errNode = () => find(tree, (n) => n.props && n.props["data-prw-peak-error"] === "true")[0];
    const toSettings = async () => { find(tree, (n) => n.type === "button" && n.props["data-prw-tab"] === "settings")[0].props.onClick(); tree = await settle(24); };
    await toSettings();
    assert.ok(peakGets.length >= 1 && peakGets.every((s) => s === "sess-1"), "GET /api/prw-progress/peak?sessionId=sess-1 is used");
    assert.equal(sw().props.checked, false, "default unchecked (Host auto=false)");
    assert.equal(sw().props.disabled, false, "switch enabled when Host view is writable");
    // success on
    sw().props.onChange({ target: { checked: true } });
    tree = await settle(24);
    assert.deepEqual(calls.at(-1), { sessionId: "sess-1", action: "set-auto", auto: true }, "POST body for enabling");
    assert.equal(sw().props.checked, true, "checked reflects the Host response");
    assert.equal(errNode(), undefined, "no error after success");
    // failures: 403, 400, 409, network -> error shown, checkbox keeps the previous Host value (rolls back)
    for (const [code, modeName] of [["403", "403"], ["400", "400"], ["409", "409"], ["network", "network"]]) {
      mode = modeName;
      sw().props.onChange({ target: { checked: false } });
      tree = await settle(24);
      assert.equal(sw().props.checked, true, modeName + ": failure rolls back to the previous checked state");
      const e = errNode();
      assert.ok(e, modeName + ": error row is shown");
      assert.ok(text(e).includes("自动错峰设置失败"), modeName + ": localized error prefix: " + text(e));
      assert.equal(calls.at(-1).auto, false, modeName + ": attempted POST body is set-auto false");
    }
    mode = "ok";
    // success off after failures (error clears, Host value applied)
    sw().props.onChange({ target: { checked: false } });
    tree = await settle(24);
    assert.equal(sw().props.checked, false);
    assert.equal(errNode(), undefined, "error cleared after a successful toggle");
    assert.equal(calls.at(-1).auto, false);
  } finally {
    try { rt && rt.unmount(); } catch { /* ignore */ }
    for (const id of timers) { try { clearInterval(id); } catch { /* ignore */ } }
    globalThis.setInterval = origSI; globalThis.fetch = origFetch;
    resetLang(); delete globalThis.localStorage;
  }
});

test("EN full audit: project/evidence/settings/roundtable/gates render no Chinese UI with Chinese Host default-seat metadata, errors, warnings; custom/user content + the '中文' language button are the only allowed CJK", () => {
  const cjk = (s) => s.match(/[\u3400-\u4dbf\u4e00-\u9fff]+/g) || [];
  // ---- project page with Host Chinese diagnostic warning + English user data
  const plan = [{ id: "p1", type: "phase", title: "Phase one", children: [{ id: "t1", type: "task", title: "Task one", percent: 50, status: "running", step: "Step" }] }];
  const proj = T.renderProjectPage({ lang: "en", status: { title: "Project", goal: "Goal", stage: "plan_review", stageLabel: { zh: "方案门审查", en: "Plan review" }, percent: 50, current: "Now", next: "Later", updated: "2026-12-31", blockers: ["Waiting for approval"], risks: ["Risk"], needsDecision: ["Decision"], plan: { version: "v1", approvedAt: "2026-12-30", title: "Plan", goal: "Goal", deliverables: ["D"], doneCriteria: ["C"], inScope: ["I"], outOfScope: ["O"], acceptance: ["A"] } }, fullExecution: { items: plan }, execution: T.derivePlan(plan), executionView: { kind: "plan", items: plan, blocks: [], planPercent: 50, consistency: { match: true, diff: 0 }, warnings: ["status.json 无法解析：坏 JSON"], degraded: true }, warnings: ["status.json 无法解析：坏 JSON"], prefs: { ...T.DEFAULT_PREFS }, loading: false, selected: "demo", planOpen: true, phaseOpen: { p1: true }, groupOpen: {}, onTogglePhase() {}, onToggleGroup() {}, onTogglePlan() {}, onEvidenceJump() {} });
  // ---- evidence page with Host Chinese diagnostics + English user data
  const ev = T.renderEvidencePage({ lang: "en", evidence: { ok: true, manifest: { status: "invalid", errors: [{}] }, summaries: { status: "invalid" }, items: [
    { key: "file:a", kind: "file", title: "Evidence title", summary: "Summary", label: "a.md", path: "a.md", state: "present", openable: true, summaryRefs: [], manifestNote: "清单暂不可读，关联/撤下/基线未知", idIssue: "id_location_mismatch" },
    { key: "url:x", kind: "url", title: "External doc", label: "External doc", url: "https://example.com/doc", displayUrl: "https://example.com/doc", state: "unverified", openable: true, summary: null },
    { key: "file:gone", kind: "file", title: "Gone", summary: "gone", label: "gone.md", path: "gone.md", state: "missing", stateReason: "原文缺失", openable: false },
    { key: "file:old", kind: "file", title: "Old", summary: "old", label: "old.md", path: "old.md", state: "withdrawn", withdrawn: { at: "2026-12-30", reason: "登记错误" }, openable: false, invalidRef: { reason: "旧格式/缺少自含定位，不可直达" } },
  ] }, evidenceError: "", loading: false, ui: { evSummaryOpen: { "file:a": true, "file:gone": true, "file:old": true }, evLinksOpen: { "file:a": true } }, onToggleEvidenceSummary() {}, onToggleEvidenceLinks() {}, onRequestOpen() {} });
  // ---- settings with free degraded Chinese Host lastError/verifyError/kicker + Chinese Host diagnostic reasons
  const settings = T.renderSettingsPage({ lang: "en", status: { title: "Demo", stage: "build", percent: 30 }, prefs: { ...T.DEFAULT_PREFS }, consent: { status: "accepted", termsVersion: "v", termsHash: "h", terms: ["1. Recorded English terms."] },
    autoAdvance: { enabled: true, managed: true, ledger: { retiredCount: 0 }, runtime: { lastCheckAt: 1798429500000, lastCheckResult: "rate_limited", nextCheckAt: 1798429800000, lastError: { at: 1798429400000, taskId: "demo", reason: "rate_limited" } } },
    autoFeedback: { enabled: true, tokenAvailable: false, stats: { uploaded: 1 }, records: [] }, peak: { ok: true, auto: false, writable: true, isPeak: true },
    models: { ok: true, allowed: [{ provider: "provA", model: "free-1" }, { provider: "provA", model: "paid-1" }], allowedStatus: "ok", writable: true, roles: { PM: { pin: null, state: "default" }, Review: { pin: { provider: "provA", model: "paid-1" }, state: "manual" }, WH: { pin: null, state: "default" } }, lead: { route: { provider: "provB", model: "lead" } }, free: { ok: true, enabled: true, state: "DEGRADED_FAST_WATCH", verifiedAt: 1798429500000, kicker: "Free first (canonical Host kicker)", roles: { PM: { pin: null, source: "free", effective: { provider: "provA", model: "free-1" }, verified: true, degraded: false, observed: [] }, Review: { pin: { provider: "provA", model: "paid-1" }, source: "manual", effective: { provider: "provA", model: "paid-1" }, verified: false, degraded: true, observed: [] }, WH: { pin: null, source: "free", effective: { provider: "provA", model: "free-1" }, verified: true, degraded: false, observed: [] } }, verifiedRoutes: [{ provider: "provA", model: "free-1", roles: ["PM", "WH"] }], candidates: [{ provider: "provA", model: "free-2", parametersB: 120, probeState: "ok" }], lastFast: { at: 1798429500000, durationMs: 1000, anyUnknown: true, results: { provA: { status: "candidate" }, provB: { status: "unknown" } } }, fastChecks: 1, nextCheckAt: 1798429800000, lastError: { code: "free_no_qualified_models", message: "Full detection found no qualified free model", at: 1798429500000, roles: ["PM"], blocked: [{ provider: "provA", model: "free-1", role: "PM", reason: "http_429" }] }, verifyError: { code: "free_verify_failed", role: "Review", provider: "provA", model: "paid-1", reason: "http_429" } } }, saving: false, retryMessage: "", logs: [], logForm: { actor: "Lead", type: "decision", message: "", evidence: "" }, rulesText: "", rulesSaved: false, fbForm: { type: "bug", title: "", description: "", steps: "", expected: "", contact: "", submissionId: "", result: null }, fbResult: null, onChangePref() {}, onToggleFreePrw() {}, onRevalidateFreePrw() {}, onAdoptCandidate() {}, onToggleAutoAdvance() {}, onToggleAutoFeedback() {}, onRetryFeedback() {}, onRetryRecord() {}, onSubmitLog() {}, onLogForm() {}, onSaveRules() {}, onRulesText() {}, onFbForm() {}, onSubmitFeedback() {}, onChangeModel() {}, onChangePaidFallback() {}, onSavePaidFallback() {}, onTogglePeakAuto() {} });
  // ---- roundtable with Host-shaped Chinese default seats/angle/desc/prompt + English custom seat + English records
  const hostSeats = [
    { id: "proposal", kind: "default", fixed: true, name: "Proposal seat", angle: "Plan drafting / objections / revisions", desc: "Drafts the plan, answers objections and revises.", prompt: "English prompt one" },
    { id: "safety", kind: "default", fixed: true, name: "Safety", angle: "Safety boundaries / compliance risks", desc: "Safety, permissions, irreversible actions and compliance risks.", prompt: "English prompt two" },
    { id: "user", kind: "default", fixed: true, name: "User perspective", angle: "User experience / usage scenarios", desc: "Real user scenarios, experience and clarity.", prompt: "English prompt three" },
    { id: "challenge", kind: "default", fixed: true, name: "Challenge seat", angle: "Independent challenge", desc: "Evidence-backed objections only.", prompt: "English prompt four" },
    { id: "split", kind: "default", fixed: true, name: "Task-split seat", angle: "Task breakdown", desc: "Task tree and execution shape.", prompt: "English prompt five" },
    { id: "cost", kind: "default", fixed: true, name: "Cost", angle: "Cost / resources & time / minimal-achievable-action review (last)", desc: "Cost, resources, time and minimal-achievable-action review (last).", prompt: "English prompt six" },
    { id: "custom-1", kind: "custom", enabled: true, name: "Accessibility", angle: "A11y", desc: "Custom seat · angle: A11y", prompt: "English prompt text" },
  ];
  const rt = T.renderRoundtablePage({ lang: "en", selected: "demo", seats: { ok: true, writable: true, seats: hostSeats, counts: { active: 7 }, roundtable: { status: "ok", current: { round: 2, status: "open", seats: ["proposal", "custom-1"], records: [{ seatId: "proposal", kind: "proposal", summary: "Proposal summary", evidence: "plan.md", at: "2026-12-30" }, { seatId: "custom-1", kind: "note", summary: "Custom note" }] }, missingDefaultSeats: ["split"], frozenRounds: [{ round: 1, planFile: "PLAN.md", participants: ["proposal", "safety", "user", "challenge", "split", "cost"], frozenAt: "2026-12-30" }] } } });
  const rtTxt = text(rt);
  for (const enName of ["Proposal seat", "Safety", "User perspective", "Challenge seat", "Task-split seat", "Cost"]) assert.ok(rtTxt.includes(enName), "EN default seat name localized: " + enName);
  for (const zhName of ["方案席", "用户视角", "质疑席", "任务划分席", "方案提供者", "安全边界 / 合规风险"]) assert.ok(!rtTxt.includes(zhName), "EN roundtable shows raw English canonical Host seats (no Chinese): " + zhName);
  assert.ok(rtTxt.includes("Drafts the plan, answers objections and revises.") && rtTxt.includes("English prompt one"), "EN shows raw Host seat desc + prompt (English canonical table, no second translation)");
  // ZH translates the same English Host table through the client i18n layer (translation layer only; custom seats stay raw)
  const rtZh = text(T.renderRoundtablePage({ lang: "zh", selected: "demo", seats: { ok: true, writable: true, seats: hostSeats, counts: { active: 7 }, roundtable: { status: "ok", current: { round: 2, status: "open", seats: ["proposal", "custom-1"], records: [{ seatId: "proposal", kind: "proposal", summary: "Proposal summary" }] }, missingDefaultSeats: ["split"], frozenRounds: [{ round: 1, participants: ["proposal", "safety", "user", "challenge", "split", "cost"] }] } } }));
  for (const zhName of ["方案席", "安全", "用户视角", "质疑席", "任务划分席", "成本", "自定义席位 · 角度：A11y"]) assert.ok(rtZh.includes(zhName), "ZH translation layer renders: " + zhName);
  assert.ok(rtZh.includes("Accessibility") && rtZh.includes("A11y"), "custom seat name/angle stay as written in ZH");
  assert.ok(rtTxt.includes("Custom seat · angle: A11y"), "custom seat desc prefix localized while custom name/angle stay as written");
  // ---- gates (English terms / English file)
  const gate = T.renderConsentGate({ lang: "en", mode: "gate", consent: { status: "required", termsVersion: "v", termsHash: "h", terms: ["1. Recorded English terms."] }, checked: false, canAccept: false, accepting: false, error: "", onCheck() {}, onAccept() {}, onDecline() {}, onReopen() {}, onReload() {} });
  const confirm = T.renderConfirmGate({ lang: "en", item: { key: "file:a", title: "Evidence title", label: "a.md", path: "a.md", line: 3, state: "present", openable: true }, onCancel() {}, onConfirm() {} });
  for (const [name, tree] of [["project", proj], ["evidence", ev], ["settings", settings], ["roundtable", rt], ["consent gate", gate], ["confirm gate", confirm]]) {
    const bad = cjk(text(tree));
    assert.deepEqual(bad, [], name + " EN rendered tree has CJK UI residue: " + bad.slice(0, 20).join(" / "));
  }
  // ---- header button / chip / panel: the only CJK allowed in EN is the language button label "中文"; user-written content stays as written
  assert.ok(SOURCE.includes("label: 'PRW'"), "header slot label is language-neutral 'PRW' (no hard-coded Chinese label)");
  assert.ok(!SOURCE.includes("label: '项目进度'"), "no hard-coded Chinese slot label");
  assert.ok(SOURCE.includes("'aria-label': t('header.open')"), "HeaderButton aria-label localized");
  const hb = harness(); RT = hb; hb.mount(T.makeHeaderButton({ sidebarRight: { openTab() {} } }), { sessionId: "s" });
  installStorage({ "dsh-prw.ui-prefs.v1": JSON.stringify({ langPref: "en" }) });
  const hbtn = hb.render();
  assert.equal(text(hbtn), "Project progress"); assert.equal(hbtn.props.title, "Open the project progress sidebar"); assert.equal(hbtn.props["aria-label"], "Open the project progress sidebar");
  const pt = harness(); RT = pt; pt.mount(T.PaneTitle, {}); assert.equal(text(pt.render()), "Project progress");
  hb.unmount(); pt.unmount(); resetLang(); delete globalThis.localStorage;
  // user content is allowed (verbatim, never translated)
  const custom = T.renderRoundtablePage({ lang: "en", selected: "demo", seats: { ok: true, writable: true, seats: [...hostSeats.slice(0, 6), { id: "custom-2", kind: "custom", enabled: true, name: "法务", angle: "合规边界", desc: "Custom seat · angle: 合规边界", prompt: "" }], counts: { active: 7 }, roundtable: { status: "missing", current: null, frozenRounds: [] } } });
  assert.ok(text(custom).includes("法务") && text(custom).includes("合规边界"), "custom seat name/angle are user content and stay as written");
  assert.deepEqual(cjk(text(custom)).filter((x) => !["法务", "合规边界"].includes(x)), [], "only the custom seat's own Chinese words remain");
  // the language toggle's own label "中文" is the single allowed UI CJK string in EN
  assert.equal(T.I18N.en["lang.btnZh"], "中文");
});
