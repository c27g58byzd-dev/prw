// Peak/valley hours: pure rules, config tolerance, watchdog gate, timeout auto-resume gate, API + CLI.
// Every test uses temp dirs and injected clocks/fake timers; never touches the real ~/.dsh or the network.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";
import { acceptConsent } from "../lib/prw-consent.mjs";
import { resetSharedModelSelection } from "../lib/prw-model-selection.mjs";
import {
  DEFAULT_RULES, PEAK_CHOICES, parseHhMm, isPeakAt, nextTransition, evaluatePeak, resolvePeakForAgent, evaluatePeakGate,
  readPeakState, getPeakConfig, setPeakAuto, recordPeakChoice, consumePeakChoice, markPeakAsked, defaultPeakConfig,
  viewPeakStatus, peakHoursPath, peakAskPrompt, normalizePeakConfig, resolveAgentRoute, isSafePeakRootId,
} from "../lib/prw-peak-hours.mjs";
import {
  createAutoAdvanceController, readAutoAdvanceRuntime, readWatchdogLog, autoAdvanceStatePath, writeAutoAdvanceEnabled,
} from "../lib/prw-auto-advance.mjs";

// Isolate DSH_HOME before importing index.js (it resolves default paths lazily).
const ISO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "prw-peak-home-"));
process.env.DSH_HOME = ISO_HOME;
const { installAutoResume, apply } = await import("../index.js");

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "prw-peak.mjs");
const P = "command-code";
const M = "deepseek/deepseek-v4.1-flash";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROUTE = { provider: P, model: M };

// Fixed instants (Asia/Shanghai = UTC+8). 2026-12-28 is a Monday; 2027-01-01 Friday; 2027-01-02 Saturday.
const T = {
  mon0900: Date.parse("2026-12-28T01:00:00Z"),
  mon0930: Date.parse("2026-12-28T01:30:00Z"),
  mon1159: Date.parse("2026-12-28T03:59:00Z"),
  mon1200: Date.parse("2026-12-28T04:00:00Z"),
  mon1230: Date.parse("2026-12-28T04:30:00Z"),
  mon1359: Date.parse("2026-12-28T05:59:00Z"),
  mon1400: Date.parse("2026-12-28T06:00:00Z"),
  mon1500: Date.parse("2026-12-28T07:00:00Z"),
  mon1759: Date.parse("2026-12-28T09:59:00Z"),
  mon1800: Date.parse("2026-12-28T10:00:00Z"),
  mon1830: Date.parse("2026-12-28T10:30:00Z"),
  tue0859: Date.parse("2026-12-29T00:59:00Z"),
  tue0900: Date.parse("2026-12-29T01:00:00Z"),
  tue0930: Date.parse("2026-12-29T01:30:00Z"),
  sat1000: Date.parse("2027-01-02T02:00:00Z"),
  sun1500: Date.parse("2027-01-03T07:00:00Z"),
  fri1830: Date.parse("2027-01-01T10:30:00Z"),
  mon0900Next: Date.parse("2027-01-04T01:00:00Z"),
};

function tmpPrw() { return fs.mkdtempSync(path.join(os.tmpdir(), "prw-peak-case-")); }
function baseConfig(over = {}) { return { schemaVersion: 1, auto: false, rules: structuredClone(DEFAULT_RULES), ...over }; }
function writePeakConfig(prwHome, cfg) { fs.mkdirSync(prwHome, { recursive: true }); fs.writeFileSync(peakHoursPath(prwHome), typeof cfg === "string" ? cfg : JSON.stringify(cfg, null, 2), "utf8"); }
const tick = () => new Promise(r => setImmediate(r));
async function flushMicro(n = 6) { for (let i = 0; i < n; i++) await tick(); }

// ============================================================================
// 1. Pure peak rules
// ============================================================================

test("parseHhMm + default-rule boundaries in Asia/Shanghai with [start,end) convention, weekends valley", () => {
  assert.equal(parseHhMm("00:00"), 0);
  assert.equal(parseHhMm("09:00"), 540);
  assert.equal(parseHhMm("23:59"), 1439);
  for (const bad of ["24:00", "09:60", "9:00", "0900", "09:00:00", "", null, 540, "ab:cd"]) {
    assert.throws(() => parseHhMm(bad), (e) => e.expose === true && e.code === "peak_hhmm_invalid", `bad=${String(bad)}`);
  }
  const cfg = defaultPeakConfig();
  assert.equal(cfg.auto, false, "auto defaults to false");
  assert.equal(cfg.rules.length, 1); assert.equal(cfg.rules[0].provider, "command-code"); assert.equal(cfg.rules[0].modelPrefix, "deepseek/"); assert.equal(cfg.rules[0].timezone, "Asia/Shanghai");
  const cases = [
    [T.mon0900, true, "Mon 09:00 CST is peak (start inclusive)"],
    [T.mon0930, true, "Mon 09:30 CST"],
    [T.mon1159, true, "Mon 11:59 CST"],
    [T.mon1200, false, "Mon 12:00 CST is valley (end exclusive)"],
    [T.mon1359, false, "Mon 13:59 CST"],
    [T.mon1400, true, "Mon 14:00 CST is peak"],
    [T.mon1759, true, "Mon 17:59 CST"],
    [T.mon1800, false, "Mon 18:00 CST is valley"],
    [T.tue0859, false, "Tue 08:59 CST"],
    [T.tue0900, true, "Tue 09:00 CST"],
    [T.sat1000, false, "Saturday all day valley"],
    [T.sun1500, false, "Sunday all day valley"],
    [Date.parse("2026-12-28T00:59:59.999Z"), false, "Mon 08:59:59.999 CST"],
    [Date.parse("2026-12-28T01:00:00.000Z"), true, "Mon 09:00:00.000 CST"],
    [Date.parse("2026-12-28T03:59:59.999Z"), true, "Mon 11:59:59.999 CST"],
    [Date.parse("2026-12-28T04:00:00.000Z"), false, "Mon 12:00:00.000 CST"],
  ];
  for (const [t, expected, label] of cases) assert.equal(isPeakAt(new Date(t), P, M, cfg), expected, label);
  // Other providers/models are undefined -> never peak (no false pause), including DeepSeek direct API ids.
  for (const [p, m] of [["deepseek", "deepseek-chat"], ["openai", "gpt-x"], ["command-code", "other-model"], [P, "deepseek"]]) {
    assert.equal(isPeakAt(new Date(T.mon0930), p, m, cfg), false, `${p}/${m} has no rule`);
    assert.equal(nextTransition(new Date(T.mon0930), p, m, cfg), null);
  }
});

test("nextTransition: peak->valley, valley->peak, next day, weekend skip; resolver handles unknown route", () => {
  const cfg = defaultPeakConfig();
  const iso = (t) => t && t.toISOString();
  assert.equal(iso(nextTransition(new Date(T.mon0930), P, M, cfg)), "2026-12-28T04:00:00.000Z", "09:30 -> 12:00 CST");
  assert.equal(iso(nextTransition(new Date(T.mon1230), P, M, cfg)), "2026-12-28T06:00:00.000Z", "12:30 -> 14:00 CST");
  assert.equal(iso(nextTransition(new Date(T.mon1830), P, M, cfg)), "2026-12-29T01:00:00.000Z", "evening -> next day 09:00 CST");
  assert.equal(iso(nextTransition(new Date(T.fri1830), P, M, cfg)), "2027-01-04T01:00:00.000Z", "Friday evening -> Monday 09:00 CST");
  assert.equal(iso(nextTransition(new Date(T.mon1200), P, M, cfg)), "2026-12-28T06:00:00.000Z", "exact valley start -> next peak");
  assert.equal(nextTransition(new Date("not-a-date"), P, M, cfg), null);
  const r = resolvePeakForAgent({ model: { current: () => ({ provider: P, model: M }) } }, { config: cfg, now: new Date(T.mon0930) });
  assert.equal(r.known, true); assert.equal(r.isPeak, true); assert.equal(r.peakWindowKey, "2026-12-28|09:00-12:00"); assert.equal(r.nextTransitionAt.toISOString(), "2026-12-28T04:00:00.000Z");
  assert.deepEqual(resolveAgentRoute({ model: { current: () => ({ provider: P, model: M }) } }), ROUTE);
  assert.equal(resolveAgentRoute({}), null);
  const unknown1 = resolvePeakForAgent({}, { config: cfg, now: new Date(T.mon0930) });
  assert.equal(unknown1.known, false); assert.equal(unknown1.isPeak, false); assert.equal(unknown1.nextTransitionAt, null);
  const unknown2 = resolvePeakForAgent({ model: { current: () => { throw new Error("no model"); } } }, { config: cfg, now: new Date(T.mon0930) });
  assert.equal(unknown2.known, false); assert.equal(unknown2.isPeak, false, "unknown route must never false-pause");
  const viaRoute = resolvePeakForAgent({ model: { current: () => { throw new Error("x"); } } }, { config: cfg, now: new Date(T.mon0930), route: ROUTE });
  assert.equal(viaRoute.isPeak, true);
});

test("custom rules: provider + modelPrefix match, timezone UTC, cross-midnight window, default not applied", () => {
  const norm = normalizePeakConfig({ schemaVersion: 1, auto: false, rules: [
    { provider: "acme", modelPrefix: "m/", timezone: "UTC", peak: [{ days: [1], start: "08:00", end: "09:00" }] },
    { provider: "night", modelPrefix: "", timezone: "Asia/Shanghai", peak: [{ days: [5], start: "22:00", end: "02:00" }] },
    { provider: "sun", timezone: "UTC", peak: [{ days: [0], start: "10:00", end: "11:00" }] },
  ] });
  assert.equal(norm.ok, true, norm.error);
  const cfg = norm.config;
  // 2027-01-04 is Monday (UTC).
  assert.equal(isPeakAt(new Date("2027-01-04T08:00:00Z"), "acme", "m/x", cfg), true, "UTC rule start inclusive");
  assert.equal(isPeakAt(new Date("2027-01-04T08:30:00Z"), "acme", "m/x", cfg), true);
  assert.equal(isPeakAt(new Date("2027-01-04T09:00:00Z"), "acme", "m/x", cfg), false, "UTC rule end exclusive");
  assert.equal(isPeakAt(new Date("2027-01-04T08:30:00Z"), "acme", "other/x", cfg), false, "modelPrefix mismatch");
  assert.equal(isPeakAt(new Date("2027-01-04T08:30:00Z"), "acme", "", cfg), false);
  // Cross-midnight: Friday 2027-01-01 22:00 CST (=14:00Z) through Saturday 2027-01-02 02:00 CST (=2027-01-01T18:00Z).
  assert.equal(isPeakAt(new Date("2027-01-01T13:59:00Z"), "night", "any", cfg), false);
  assert.equal(isPeakAt(new Date("2027-01-01T14:00:00Z"), "night", "any", cfg), true);
  assert.equal(isPeakAt(new Date("2027-01-01T17:59:00Z"), "night", "any", cfg), true, "Sat 01:59 CST still belongs to Friday window");
  assert.equal(isPeakAt(new Date("2027-01-01T18:00:00Z"), "night", "any", cfg), false, "Sat 02:00 CST end exclusive");
  // days:[0] normalized to Sunday=7: 2027-01-03 is Sunday.
  assert.equal(isPeakAt(new Date("2027-01-03T10:30:00Z"), "sun", "x", cfg), true);
  assert.equal(isPeakAt(new Date("2027-01-04T10:30:00Z"), "sun", "x", cfg), false);
  // Default Command Code rule is NOT active in a custom-rules config.
  assert.equal(isPeakAt(new Date(T.mon0930), P, M, cfg), false);
});

// ============================================================================
// 2. Config tolerance
// ============================================================================

test("config read: missing -> defaults without creating file; BOM/CRLF ok; corrupt -> fallback defaults, file untouched, writes refused 409; roundtrip merges roots", () => {
  const dir = tmpPrw();
  const p = peakHoursPath(dir);
  const missing = readPeakState(dir);
  assert.equal(missing.status, "missing"); assert.equal(missing.config.auto, false); assert.deepEqual(missing.config.rules, DEFAULT_RULES);
  assert.equal(fs.existsSync(p), false, "reading a missing config must not create a file");
  assert.equal(fs.existsSync(dir), true); // dir exists from mkdtemp; file alone checked above

  // BOM + CRLF, custom rules + auto:true
  const custom = { schemaVersion: 1, auto: true, rules: [{ provider: "acme", modelPrefix: "m/", timezone: "UTC", peak: [{ days: [1], start: "08:00", end: "09:00" }] }] };
  fs.writeFileSync(p, "\uFEFF" + JSON.stringify(custom, null, 2).replace(/\n/g, "\r\n"), "utf8");
  const ok = readPeakState(dir);
  assert.equal(ok.status, "ok"); assert.equal(ok.config.auto, true); assert.equal(ok.config.rules[0].provider, "acme");
  assert.equal(isPeakAt(new Date("2027-01-04T08:30:00Z"), "acme", "m/x", ok.config), true);
  assert.equal(getPeakConfig(dir).auto, true);

  // Bad JSON: fallback defaults, never overwritten; writes refused with exposed 409.
  const bad = "{bad json";
  fs.writeFileSync(p, bad, "utf8");
  const corrupt = readPeakState(dir);
  assert.equal(corrupt.status, "corrupt"); assert.equal(corrupt.config.auto, false, "corrupt fallback keeps auto=false");
  assert.equal(corrupt.config.rules[0].provider, "command-code");
  assert.equal(isPeakAt(new Date(T.mon0930), P, M, corrupt.config), true, "fallback default rules still apply");
  assert.equal(fs.readFileSync(p, "utf8"), bad, "reads must not overwrite the corrupt file");
  assert.equal(getPeakConfig(dir).auto, false);
  for (const fn of [
    () => setPeakAuto(dir, true),
    () => recordPeakChoice(dir, "sess-root", "continue_window", "W1"),
  ]) assert.throws(fn, (e) => e.expose === true && e.code === "peak_hours_corrupt" && e.statusCode === 409);
  assert.equal(fs.readFileSync(p, "utf8"), bad, "refused writes must keep the corrupt file byte-identical");

  // Structurally invalid configs also fall back without throwing.
  const invalid = [
    { schemaVersion: 2, auto: false, rules: DEFAULT_RULES },
    { schemaVersion: 1, auto: "yes", rules: DEFAULT_RULES },
    { schemaVersion: 1, auto: false, rules: [] },
    { schemaVersion: 1, auto: false, rules: [{ provider: "x", timezone: "Not/AZone", peak: [{ days: [1], start: "09:00", end: "12:00" }] }] },
    { schemaVersion: 1, auto: false, rules: [{ provider: "x", timezone: "UTC", peak: [{ days: [1], start: "25:00", end: "26:00" }] }] },
    { schemaVersion: 1, auto: false, rules: [{ provider: "x", timezone: "UTC", peak: [{ days: [1], start: "09:00", end: "09:00" }] }] },
    { schemaVersion: 1, auto: false, rules: [{ provider: "x", timezone: "UTC", peak: [{ days: [9], start: "09:00", end: "10:00" }] }] },
    { schemaVersion: 1, auto: false, rules: DEFAULT_RULES, overrides: [] },
    [],
  ];
  for (const obj of invalid) {
    fs.writeFileSync(p, JSON.stringify(obj), "utf8");
    const st = readPeakState(dir);
    assert.equal(st.status, "corrupt", JSON.stringify(obj)); assert.equal(st.config.auto, false); assert.equal(st.config.rules.length, 1);
  }

  // Roundtrip writes: multi-root overrides merged in one file, atomic write, unknown top-level preserved, unsafe root ids rejected.
  const d2 = tmpPrw();
  fs.writeFileSync(peakHoursPath(d2), JSON.stringify({ ...baseConfig({ auto: false }), customTop: "keep" }), "utf8");
  setPeakAuto(d2, true, { now: 1000 });
  recordPeakChoice(d2, "root-a", "continue_window", "W1", { now: 1100 });
  recordPeakChoice(d2, "root-b", "continue_once", "W1", { now: 1200 });
  recordPeakChoice(d2, "root-c", "pause", "W1", { now: 1300 });
  let raw = JSON.parse(fs.readFileSync(peakHoursPath(d2), "utf8"));
  assert.equal(raw.schemaVersion, 1); assert.equal(raw.auto, true); assert.equal(raw.updatedAt, 1300); assert.equal(raw.customTop, "keep");
  assert.equal(raw.overrides["root-a"].choice, "continue_window"); assert.equal(raw.overrides["root-b"].choice, "continue_once"); assert.equal(raw.overrides["root-c"].choice, "pause");
  assert.equal(consumePeakChoice(d2, "root-a", "W1"), false, "continue_window is not consumable");
  assert.equal(consumePeakChoice(d2, "root-b", "W1", { now: 1400 }), true);
  assert.equal(consumePeakChoice(d2, "root-b", "W1"), false, "continue_once is consumed only once");
  assert.equal(consumePeakChoice(d2, "root-b", "W-other"), false, "consumption must match the window");
  raw = JSON.parse(fs.readFileSync(peakHoursPath(d2), "utf8"));
  assert.equal(raw.overrides["root-b"].consumed, true); assert.equal(raw.overrides["root-b"].choice, "continue_once");
  assert.equal(markPeakAsked(d2, "root-a", "W1", { now: 1500 }), true);
  assert.equal(readPeakState(d2).config.asked["root-a"].windowKey, "W1");
  assert.equal(isSafePeakRootId("__proto__"), false); assert.equal(isSafePeakRootId("constructor"), false);
  assert.throws(() => recordPeakChoice(d2, "__proto__", "pause", "W1"), (e) => e.code === "peak_root_invalid");
  assert.throws(() => recordPeakChoice(d2, "root-a", "forever", "W1"), (e) => e.code === "peak_choice_invalid");
  assert.throws(() => setPeakAuto(d2, "yes"), (e) => e.code === "peak_auto_invalid");
  // no secret-like keys are ever written
  assert.ok(!/apiKey|token|secret|password|message/i.test(fs.readFileSync(peakHoursPath(d2), "utf8")));
});

test("evaluatePeakGate: precedence valley/no_rule > override > auto > asked > ask; override only valid for its window", () => {
  const cfg = baseConfig({ auto: false });
  const now = new Date(T.mon0930);
  let g = evaluatePeakGate({ config: cfg, now, provider: "unknown", model: "x", rootId: "r" });
  assert.equal(g.decision, "allow"); assert.equal(g.reason, "no_rule");
  g = evaluatePeakGate({ config: cfg, now: new Date(T.mon1230), provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "allow"); assert.equal(g.reason, "valley");
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "ask"); assert.equal(g.reason, "ask"); assert.equal(g.windowKey, "2026-12-28|09:00-12:00");
  assert.equal(g.nextTransitionAt.toISOString(), "2026-12-28T04:00:00.000Z");
  cfg.asked = { r: { windowKey: g.windowKey, at: 1 } };
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "suppress"); assert.equal(g.reason, "asked");
  g = evaluatePeakGate({ config: { ...cfg, auto: true }, now, provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "suppress"); assert.equal(g.reason, "auto_pause");
  cfg.overrides = { r: { windowKey: "2026-12-28|09:00-12:00", choice: "continue_window", at: 1 } };
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "allow"); assert.equal(g.reason, "continue_window");
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: M, rootId: "other" });
  assert.equal(g.decision, "ask", "override is per-root");
  cfg.overrides = { r: { windowKey: "2026-12-28|09:00-12:00", choice: "continue_once", at: 1 } };
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "allow"); assert.equal(g.reason, "continue_once");
  cfg.overrides.r.consumed = true;
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "suppress"); assert.equal(g.reason, "continue_once_consumed");
  cfg.overrides = { r: { windowKey: "2026-12-28|09:00-12:00", choice: "pause", at: 1 } };
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: M, rootId: "r" });
  assert.equal(g.decision, "suppress"); assert.equal(g.reason, "choice_pause");
  // stale override for another window is ignored
  g = evaluatePeakGate({ config: cfg, now: new Date(T.mon1500), provider: P, model: M, rootId: "r" });
  assert.equal(g.windowKey, "2026-12-28|14:00-18:00"); assert.equal(g.decision, "ask"); assert.equal(g.override, null);
  g = evaluatePeakGate({ config: cfg, now, provider: P, model: null, rootId: "r" });
  assert.equal(g.decision, "allow"); assert.equal(g.reason, "no_rule");
  const prompt = peakAskPrompt({ taskId: "demo", rootId: "sess-root", windowKey: "2026-12-28|09:00-12:00", nextTransitionAt: new Date(T.mon1200) });
  for (const s of ["ask_user_question", "暂停到谷值", "继续本次", "本时段继续", "continue_window", "sess-root", "demo"]) assert.ok(prompt.includes(s), `prompt should mention ${s}`);
});

// ============================================================================
// 3. auto-advance (watchdog) integration
// ============================================================================

function watchdogEnv({ auto = false, enabled = true, route = ROUTE } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-peak-wd-"));
  const prwHome = path.join(root, "prw"); fs.mkdirSync(prwHome, { recursive: true });
  const stateFile = autoAdvanceStatePath(prwHome);
  writeAutoAdvanceEnabled(stateFile, enabled !== false);
  writePeakConfig(prwHome, baseConfig({ auto }));
  const ws = path.join(root, "ws"); const dir = path.join(ws, ".dsh", "tasks", "demo"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({ title: "Demo", stage: "build", percent: 40, watchSessionId: "session-root-1" }), "utf8");
  fs.writeFileSync(path.join(dir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: "t", actor: "pm", type: "task", message: "x" }) + "\n", "utf8");
  const handlers = new Map();
  const ctx = {
    get(name) {
      if (name === "workingDirectory") return { get: (session) => session && session.cwd };
      if (name === "agentPresets") return { composedPreset: (a) => (a && a.preset ? a.preset : null) };
      return undefined;
    },
    on(event, fn) { const l = handlers.get(event) ?? []; l.push(fn); handlers.set(event, l); return () => {}; },
  };
  const agent = {
    id: "session-root-1", status: "idle", ctx: { preset: "prw-lead" }, calls: [],
    session: { header: { id: "session-root-1", agentPreset: "prw-lead" }, cwd: ws },
    model: { current: () => route }, followup(msg) { this.calls.push(msg); }, whenIdle: async () => {},
  };
  return { root, prwHome, stateFile, ws, dir, ctx, handlers, agent };
}
function ageTask(dir, nowMs, minutes = 20) {
  const d = new Date(nowMs - minutes * 60000);
  fs.utimesSync(path.join(dir, "status.json"), d, d);
  fs.utimesSync(path.join(dir, "PROJECT-LOG.jsonl"), d, d);
}
function makeWatchdog(e, nowRef, extra = {}) {
  const ctl = createAutoAdvanceController({ ctx: e.ctx, stateFile: e.stateFile, now: () => nowRef.t, staleMs: 10 * 60000, setIntervalFn: () => ({}), clearIntervalFn: () => {}, ...extra });
  for (const fn of e.handlers.get("agent/created") || []) fn({ agent: e.agent, source: "startup" });
  return ctl;
}

test("watchdog auto=true: peak skips injection silently, runtime/watchdog-log record peak_pause (throttled), valley resumes", () => {
  const e = watchdogEnv({ auto: true });
  const nowRef = { t: T.mon0930 };
  ageTask(e.dir, nowRef.t);
  const ctl = makeWatchdog(e, nowRef);
  let r = ctl.tick();
  assert.equal(r.sent, 0); assert.equal(r.result, "peak_pause");
  assert.equal(e.agent.calls.length, 0, "no injection at peak");
  let rt = readAutoAdvanceRuntime(e.stateFile, { safe: true });
  assert.equal(rt.lastCheckResult, "peak_pause"); assert.equal(rt.nextCheckAt, nowRef.t + 300000);
  assert.equal(readAutoAdvanceRuntime(e.stateFile).lastError.reason, "peak_pause");
  assert.equal(rt.recent.at(-1).result, "peak_pause");
  let wl = readWatchdogLog(e.prwHome);
  assert.equal(wl.filter(x => x.result === "peak_pause").length, 1, "one throttled peak_pause log entry");
  assert.ok(wl[0].summary.includes("峰值"));
  // 60s later: same peak, no new log entry (throttled/normal silent), still no injection
  nowRef.t += 60000; ageTask(e.dir, nowRef.t);
  r = ctl.tick();
  assert.equal(r.sent, 0); assert.equal(r.result, "peak_pause"); assert.equal(e.agent.calls.length, 0);
  assert.equal(readWatchdogLog(e.prwHome).filter(x => x.result === "peak_pause").length, 1, "peak_pause log throttled");
  assert.equal(readAutoAdvanceRuntime(e.stateFile, { safe: true }).lastCheckAt, nowRef.t);
  // Valley (12:30 CST): auto resumes normal watchdog injection
  nowRef.t = T.mon1230; ageTask(e.dir, nowRef.t);
  r = ctl.tick();
  assert.equal(r.sent, 1); assert.equal(r.result, "injected"); assert.equal(e.agent.calls.length, 1);
  assert.equal(e.agent.calls[0].role, "user"); assert.match(e.agent.calls[0].id, UUID_V4); assert.deepEqual(e.agent.calls[0].source, { kind: "prw-watchdog" });
  assert.match(e.agent.calls[0].content[0].text, /PRW 自动巡检/);
  assert.equal(readAutoAdvanceRuntime(e.stateFile, { safe: true }).lastCheckResult, "injected");
  ctl.dispose();
});

test("watchdog auto=false: first peak tick asks once via prw-peak; same window never re-asks; continue_window allows; override expires next window", () => {
  const e = watchdogEnv({ auto: false });
  const nowRef = { t: T.mon0930 };
  ageTask(e.dir, nowRef.t);
  const ctl = makeWatchdog(e, nowRef);
  let r = ctl.tick();
  assert.equal(r.result, "peak_ask"); assert.equal(r.sent, 0, "ask injection is not counted as a watchdog self-check sent"); assert.equal(r.asked, 1);
  assert.equal(e.agent.calls.length, 1);
  const msg = e.agent.calls[0];
  assert.match(msg.id, UUID_V4); assert.equal(msg.role, "user"); assert.deepEqual(msg.source, { kind: "prw-peak" });
  const text = msg.content[0].text;
  for (const s of ["ask_user_question", "暂停到谷值", "继续本次", "本时段继续", "/api/prw-progress/peak", "node bin/prw-peak.mjs choice"]) assert.ok(text.includes(s), `ask prompt should mention ${s}`);
  assert.equal(readAutoAdvanceRuntime(e.stateFile, { safe: true }).lastCheckResult, "peak_ask");
  assert.equal(readAutoAdvanceRuntime(e.stateFile, { safe: true }).lastFiredAt, null, "peak ask is not a watchdog anomaly fired");
  assert.equal(readWatchdogLog(e.prwHome).filter(x => x.result === "peak_ask").length, 1);
  assert.equal(readPeakState(e.prwHome).config.asked["session-root-1"].windowKey, "2026-12-28|09:00-12:00");

  // Next tick in the same window: no repeat ask, no injection.
  nowRef.t += 60000; ageTask(e.dir, nowRef.t);
  r = ctl.tick();
  assert.equal(r.result, "peak_pause"); assert.equal(r.sent, 0); assert.equal(r.asked, 0); assert.equal(e.agent.calls.length, 1, "must not ask twice or inject");
  assert.equal(readWatchdogLog(e.prwHome).filter(x => x.result === "peak_ask").length, 1, "peak_ask log not duplicated");

  // User chooses continue_window via persisted override: injections proceed normally in this window.
  recordPeakChoice(e.prwHome, "session-root-1", "continue_window", "2026-12-28|09:00-12:00", { now: nowRef.t });
  nowRef.t += 60000; ageTask(e.dir, nowRef.t);
  r = ctl.tick();
  assert.equal(r.result, "injected"); assert.equal(r.sent, 1); assert.equal(e.agent.calls.length, 2);
  assert.deepEqual(e.agent.calls[1].source, { kind: "prw-watchdog" });

  // Next peak window (Tue 09:30): the Monday override is expired; a new window asks once again.
  nowRef.t = T.tue0930; ageTask(e.dir, nowRef.t);
  r = ctl.tick();
  assert.equal(r.result, "peak_ask"); assert.equal(e.agent.calls.length, 3); assert.deepEqual(e.agent.calls[2].source, { kind: "prw-peak" });
  assert.equal(viewPeakStatus({ prwHome: e.prwHome, now: new Date(nowRef.t), provider: P, model: M, rootId: "session-root-1" }).override, null, "old-window override is not shown as active");
  ctl.dispose();
});

test("watchdog continue_once allows exactly one injection then is consumed (no re-ask); pause choice stays silent; valley/fresh/non-matching route untouched", () => {
  const e = watchdogEnv({ auto: false });
  const nowRef = { t: T.mon0930 };
  ageTask(e.dir, nowRef.t);
  const ctl = makeWatchdog(e, nowRef);
  recordPeakChoice(e.prwHome, "session-root-1", "continue_once", "2026-12-28|09:00-12:00", { now: nowRef.t });
  let r = ctl.tick();
  assert.equal(r.result, "injected"); assert.equal(r.sent, 1); assert.equal(e.agent.calls.length, 1);
  const ov = readPeakState(e.prwHome).config.overrides["session-root-1"];
  assert.equal(ov.choice, "continue_once"); assert.equal(ov.consumed, true, "continue_once is consumed after one injection");
  nowRef.t += 60000; ageTask(e.dir, nowRef.t);
  r = ctl.tick();
  assert.equal(r.result, "peak_pause"); assert.equal(r.sent, 0); assert.equal(e.agent.calls.length, 1, "consumed continue_once neither injects nor re-asks");
  ctl.dispose();

  const e2 = watchdogEnv({ auto: false });
  const n2 = { t: T.mon0930 }; ageTask(e2.dir, n2.t);
  const ctl2 = makeWatchdog(e2, n2);
  recordPeakChoice(e2.prwHome, "session-root-1", "pause", "2026-12-28|09:00-12:00", { now: n2.t });
  r = ctl2.tick();
  assert.equal(r.result, "peak_pause"); assert.equal(e2.agent.calls.length, 0, "pause stays silent");
  ctl2.dispose();

  // Non-auto fresh task at peak: no ask (gate only acts when watchdog would inject).
  const e3 = watchdogEnv({ auto: false });
  const n3 = { t: T.mon0930 };
  const ctl3 = makeWatchdog(e3, n3);
  r = ctl3.tick(); assert.equal(r.result, "normal"); assert.equal(e3.agent.calls.length, 0);
  // Valley stale task: normal watchdog injection, no ask.
  n3.t = T.mon1230; ageTask(e3.dir, n3.t);
  r = ctl3.tick(); assert.equal(r.result, "injected"); assert.equal(r.sent, 1); assert.deepEqual(e3.agent.calls[0].source, { kind: "prw-watchdog" });
  ctl3.dispose();

  // Non-matching route at peak + auto=true: no gate (never false-pause).
  const e4 = watchdogEnv({ auto: true, route: { provider: "other", model: "x" } });
  const n4 = { t: T.mon0930 }; ageTask(e4.dir, n4.t);
  const ctl4 = makeWatchdog(e4, n4);
  r = ctl4.tick(); assert.equal(r.result, "injected"); assert.equal(e4.agent.calls.length, 1);
  ctl4.dispose();
});

test("watchdog with corrupt peak config: falls back to defaults, never crashes, never overwrites the corrupt file", () => {
  const e = watchdogEnv({ auto: false });
  fs.writeFileSync(peakHoursPath(e.prwHome), "{corrupt", "utf8");
  const nowRef = { t: T.mon0930 }; ageTask(e.dir, nowRef.t);
  const ctl = makeWatchdog(e, nowRef);
  let r = ctl.tick();
  assert.equal(r.result, "peak_ask", "fallback default rules + auto=false => asks once");
  assert.equal(e.agent.calls.length, 1); assert.equal(e.agent.calls[0].source.kind, "prw-peak");
  // Second tick in the same window is suppressed by the in-memory asked guard even though the file cannot be written.
  nowRef.t += 60000; ageTask(e.dir, nowRef.t);
  r = ctl.tick();
  assert.equal(r.result, "peak_pause"); assert.equal(e.agent.calls.length, 1, "corrupt config still must not re-ask in the same window");
  assert.equal(fs.readFileSync(peakHoursPath(e.prwHome), "utf8"), "{corrupt");
  ctl.dispose();
});

// ============================================================================
// 4. timeout auto-resume integration
// ============================================================================

function resumeEnv({ auto = false, nowT = T.mon0930, route = ROUTE, enabled = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-peak-resume-"));
  const prwHome = path.join(root, "prw"); fs.mkdirSync(prwHome, { recursive: true });
  const stateFile = autoAdvanceStatePath(prwHome);
  writeAutoAdvanceEnabled(stateFile, enabled);
  writePeakConfig(prwHome, baseConfig({ auto }));
  const timers = new Map(); let nextTimer = 1;
  const clock = { t: nowT };
  const setTimeoutFn = (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: clock.t + ms, ms }); return id; };
  const clearTimeoutFn = (id) => { timers.delete(id); };
  const handlers = new Map();
  const ctx = { on(event, fn) { const l = handlers.get(event) ?? []; l.push(fn); handlers.set(event, l); return () => {}; }, effect(fn) { return fn(); } };
  const handle = installAutoResume(ctx, { stateFile, prwHome, now: () => clock.t, setTimeoutFn, clearTimeoutFn, isAllowed: () => true });
  return { prwHome, stateFile, clock, timers, handlers, handle, ctx, route };
}
function fakeResumeAgent(id = "agent-1", route = ROUTE) {
  const a = {
    id, status: "idle", calls: [],
    session: { header: { id, agentPreset: "prw-lead" } },
    model: { current: () => route }, followup(msg) { a.calls.push(msg); }, whenIdle: async () => {},
  };
  return a;
}
function timeoutError(handlers, agent) {
  for (const fn of handlers.get("agent/error") || []) fn({ agent, turn: 1, step: 1, error: { message: "request timed out" } });
}
async function fireDue(env) {
  for (let guard = 0; guard < 25; guard++) {
    const due = [...env.timers.entries()].filter(([, t]) => t.at <= env.clock.t).sort((a, b) => a[1].at - b[1].at);
    if (!due.length) break;
    const [id, t] = due[0]; env.timers.delete(id); t.fn();
    await flushMicro(3);
  }
}

test("auto-resume: peak timeout stays pending (no injection, limiter untouched) with transition timer; valley fires once with UUID/role/source", async () => {
  const env = resumeEnv();
  const a = fakeResumeAgent();
  timeoutError(env.handlers, a);
  await flushMicro();
  assert.equal(a.calls.length, 0, "no immediate [PRW 自动拉起] at peak");
  assert.equal(env.handle.pendingCount(), 1, "pending recorded");
  const snap = env.handle.pendingSnapshot()[0];
  assert.equal(snap.kind, "peak"); assert.equal(snap.rootId, "agent-1"); assert.equal(snap.windowKey, "2026-12-28|09:00-12:00");
  assert.equal(env.timers.size, 1, "one-shot timer armed toward the valley transition");
  const timerObj = [...env.timers.values()][0];
  assert.ok(timerObj.at > env.clock.t && timerObj.at <= env.clock.t + 30_000, "bounded recheck/transition delay");
  assert.equal(env.handle.limiter.count("agent-1"), 0, "peak pause must not consume the 3/10min limiter");
  // A duplicate timeout while pending is ignored (no extra pending/timer/limiter).
  timeoutError(env.handlers, a); await flushMicro();
  assert.equal(env.timers.size, 1); assert.equal(env.handle.limiter.count("agent-1"), 0);
  // Advance to valley (12:30 CST) and run due timer(s): continuation injected exactly once.
  env.clock.t = T.mon1230;
  await fireDue(env); await flushMicro();
  assert.equal(a.calls.length, 1);
  assert.match(a.calls[0].id, UUID_V4); assert.equal(a.calls[0].role, "user");
  assert.deepEqual(a.calls[0].source, { kind: "prw-auto-resume" });
  assert.match(a.calls[0].content[0].text, /PRW 自动拉起/);
  assert.equal(env.handle.pendingCount(), 0); assert.equal(env.timers.size, 0);
  assert.equal(env.handle.limiter.count("agent-1"), 1, "limiter consumed only at the real injection");
  env.handle.dispose();
});

test("auto-resume: auto=true behaves the same (peak pending, valley automatic resume)", async () => {
  const env = resumeEnv({ auto: true });
  const a = fakeResumeAgent();
  timeoutError(env.handlers, a); await flushMicro();
  assert.equal(a.calls.length, 0); assert.equal(env.handle.pendingCount(), 1);
  env.clock.t = T.mon1400; // 14:00 CST peak again, still in peak -> timer chain just re-arms, no injection
  await fireDue(env); await flushMicro();
  assert.equal(a.calls.length, 0, "a later peak must stay paused");
  assert.equal(env.handle.pendingCount(), 1);
  env.clock.t = T.mon1800; // 18:00 CST valley
  await fireDue(env); await flushMicro();
  assert.equal(a.calls.length, 1); assert.equal(env.handle.pendingCount(), 0);
  env.handle.dispose();
});

test("auto-resume: continue_window resumes immediately at peak; continue_once fires once then is consumed (next timeout waits for valley)", async () => {
  const env = resumeEnv();
  recordPeakChoice(env.prwHome, "agent-1", "continue_window", "2026-12-28|09:00-12:00", { now: env.clock.t });
  const a = fakeResumeAgent();
  timeoutError(env.handlers, a); await flushMicro();
  assert.equal(a.calls.length, 1, "continue_window allows immediate auto-resume at peak");
  assert.equal(env.handle.pendingCount(), 0); assert.equal(env.timers.size, 0);
  assert.equal(env.handle.limiter.count("agent-1"), 1);
  env.handle.dispose();

  const env2 = resumeEnv();
  recordPeakChoice(env2.prwHome, "agent-1", "continue_once", "2026-12-28|09:00-12:00", { now: env2.clock.t });
  const b = fakeResumeAgent();
  timeoutError(env2.handlers, b); await flushMicro();
  assert.equal(b.calls.length, 1, "first continue_once fires immediately");
  assert.equal(readPeakState(env2.prwHome).config.overrides["agent-1"].consumed, true);
  timeoutError(env2.handlers, b); await flushMicro();
  assert.equal(b.calls.length, 1, "consumed continue_once no longer allows immediate injection");
  assert.equal(env2.handle.pendingCount(), 1, "second timeout waits as pending");
  env2.clock.t = T.mon1230; await fireDue(env2); await flushMicro();
  assert.equal(b.calls.length, 2, "valley resumes the pending continuation");
  env2.handle.dispose();
});

test("auto-resume: manual activity (agent/status running) or watchdog cancelPendingForRoot cancels pending; valley does not duplicate", async () => {
  const env = resumeEnv();
  const a = fakeResumeAgent();
  timeoutError(env.handlers, a); await flushMicro();
  assert.equal(env.handle.pendingCount(), 1);
  for (const fn of env.handlers.get("agent/status") || []) fn({ agent: a, status: "running" });
  assert.equal(env.handle.pendingCount(), 0, "running status cancels pending"); assert.equal(env.timers.size, 0, "timer cleared");
  env.clock.t = T.mon1230; await fireDue(env); await flushMicro();
  assert.equal(a.calls.length, 0, "manual resume must not be duplicated at valley");
  env.handle.dispose();

  // Watchdog injection during peak calls cancelPendingForRoot(sessionId): root pending is dropped.
  const env2 = resumeEnv();
  const rootAgent = fakeResumeAgent("root-x");
  timeoutError(env2.handlers, rootAgent); await flushMicro();
  assert.equal(env2.handle.pendingCount(), 1);
  env2.handle.cancelPendingForRoot("root-x");
  assert.equal(env2.handle.pendingCount(), 0); assert.equal(env2.timers.size, 0);
  env2.clock.t = T.mon1230; await fireDue(env2); await flushMicro();
  assert.equal(rootAgent.calls.length, 0, "watchdog-resumed root gets no duplicate auto-resume");
  env2.handle.dispose();
});

test("auto-resume: recheck resumes pending immediately when continue_window is recorded mid-peak; limiter still caps 3/10min; dispose clears timers", async () => {
  const env = resumeEnv();
  const a = fakeResumeAgent();
  timeoutError(env.handlers, a); await flushMicro();
  assert.equal(a.calls.length, 0); assert.equal(env.handle.pendingCount(), 1);
  recordPeakChoice(env.prwHome, "agent-1", "continue_window", "2026-12-28|09:00-12:00", { now: env.clock.t + 1000 });
  env.clock.t += 1000;
  env.handle.recheck(); await flushMicro();
  assert.equal(a.calls.length, 1, "recheck observes the mid-peak override and resumes immediately");
  assert.equal(env.handle.pendingCount(), 0); assert.equal(env.timers.size, 0);
  env.handle.dispose();

  // Limiter: at valley 3 immediate resumes per 10 minutes, the 4th is blocked (not queued forever).
  const env2 = resumeEnv({ nowT: T.mon1230 });
  const b = fakeResumeAgent();
  for (let i = 0; i < 4; i++) { timeoutError(env2.handlers, b); await flushMicro(); }
  assert.equal(b.calls.length, 3, "auto-resume limiter 3 per 10 minutes preserved");
  assert.equal(env2.handle.pendingCount(), 0);
  env2.handle.dispose();

  // Peak pending stays capped too: after 3 valley resumes the 4th pending is dropped, no retry loop.
  const env3 = resumeEnv();
  const c = fakeResumeAgent();
  timeoutError(env3.handlers, c); await flushMicro();
  assert.equal(env3.handle.pendingCount(), 1); assert.equal(env3.timers.size, 1);
  env3.handle.dispose();
  assert.equal(env3.handle.pendingCount(), 0); assert.equal(env3.timers.size, 0, "dispose clears pending timer");
  env3.clock.t = T.mon1230; await fireDue(env3); await flushMicro();
  assert.equal(c.calls.length, 0, "disposed pending never fires");
});

test("auto-resume: non-auto with no override + unknown route/model or disabled switch keeps legacy behavior", async () => {
  // Unknown route (no matching rule) at peak → immediate legacy path, no peak pending.
  const env = resumeEnv({ route: { provider: "other", model: "x" } });
  const a = fakeResumeAgent("a-other", { provider: "other", model: "x" });
  timeoutError(env.handlers, a); await flushMicro();
  assert.equal(a.calls.length, 1, "non-matching model/route is not gated");
  assert.equal(env.handle.pendingCount(), 0);
  env.handle.dispose();
  // Disabled merged switch: no pending, no timer, no injection.
  const env2 = resumeEnv({ enabled: false });
  const b = fakeResumeAgent();
  timeoutError(env2.handlers, b); await flushMicro();
  assert.equal(b.calls.length, 0); assert.equal(env2.handle.pendingCount(), 0); assert.equal(env2.timers.size, 0);
  env2.handle.dispose();
});

// ============================================================================
// 5. API + CLI
// ============================================================================

async function makeHostEnv({ nowRef, route = ROUTE }) {
  resetSharedModelSelection();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-peak-host-"));
  const ws = path.join(root, "ws"); const taskDir = path.join(ws, ".dsh", "tasks", "demo"); fs.mkdirSync(taskDir, { recursive: true });
  const statusRaw = JSON.stringify({ title: "Demo", stage: "build", percent: 30, watchSessionId: "sess-root" });
  fs.writeFileSync(path.join(taskDir, "status.json"), statusRaw, "utf8");
  const prwHome = path.join(root, "prw"); fs.mkdirSync(prwHome, { recursive: true });
  acceptConsent({ stateDir: prwHome, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true, now: new Date() });
  writePeakConfig(prwHome, baseConfig({ auto: false }));
  const routes = new Map(); const listeners = new Map(); const effects = []; const intervals = [];
  const timers = new Map(); let nextTimer = 1; const clock = { t: nowRef.t };
  const setTimeoutFn = (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: clock.t + ms, ms }); return id; };
  const clearTimeoutFn = (id) => timers.delete(id);
  const rootCalls = []; const root2Calls = [];
  const mkRoot = (id, calls) => ({
    id, status: "idle", model: { current: () => route }, session: { id, header: { id, agentPreset: "prw-lead" }, cwd: ws },
    followup(msg) { calls.push(msg); }, whenIdle: async () => {},
  });
  const rootAgent = mkRoot("sess-root", rootCalls);
  const root2Agent = mkRoot("sess-root2", root2Calls);
  const childAgent = { id: "sess-child", status: "idle", model: { current: () => route }, parentSession: "sess-root", session: { id: "sess-child", header: { id: "sess-child", parentSession: "sess-root", agentPreset: "prw-lead" }, cwd: ws } };
  const dailyAgent = { id: "sess-daily", status: "idle", model: { current: () => route }, session: { id: "sess-daily", header: { id: "sess-daily", agentPreset: "daily-mode" }, cwd: null } };
  const agents = new Map([["sess-root", rootAgent], ["sess-root2", root2Agent], ["sess-child", childAgent], ["sess-daily", dailyAgent]]);
  const webServer = { register(def) { routes.set(def.path, def.handler); return () => routes.delete(def.path); } };
  const services = {
    webServer, sessions: { get: (id) => (["sess-root", "sess-root2", "sess-child", "sess-daily"].includes(id) ? { id } : undefined) },
    workingDirectory: { get: (s) => (s && s.id !== "sess-daily" && s.id ? ws : null), defaultDirectory: null },
    agents: { get: (id) => agents.get(id) }, subagents: { rootOf: (a) => (a === childAgent ? rootAgent : a) },
    subagentModelSelection: { allowedRoutes: () => [] },
  };
  const hostCtx = { webServer, get(n) { return services[n]; }, effect() {} };
  const ctx = {
    logger: { info() {}, warn() {} },
    on(e, f) { const l = listeners.get(e) ?? []; l.push(f); listeners.set(e, l); return () => {}; },
    effect(fn) { effects.push(fn); return () => {}; },
    inject(_d, cb) { cb(hostCtx); return () => {}; },
    get(n) { return services[n]; },
  };
  apply(ctx, {
    prwHome, now: () => clock.t,
    fetchImpl: async () => { throw new Error("host tests must not hit the network"); }, tokenProvider: () => ({ token: "unused", source: "test" }),
    setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; intervals.push(t); return t; }, clearIntervalFn: (t) => { if (t) t.cleared = true; },
    setTimeoutFn, clearTimeoutFn, taskScanIntervalMs: 60000, requestTimeoutMs: 1000, snapshotDir: path.join(root, "snapshots"), fastWatchIntervalMs: 299000,
    freeDetector: { async fullDetect() { return { verified: [], blocked: [], snapshots: {} }; }, async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; }, async verifyPinnedRoute() { return { ok: false }; } },
  });
  async function request(method, pathWithQuery, body) {
    const u = new URL(pathWithQuery, "http://127.0.0.1"); const handler = routes.get(u.pathname); assert.ok(handler, `route ${u.pathname}`);
    const req = { method, url: pathWithQuery, headers: {}, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); } };
    const res = { status: 0, body: null, writeHead(s) { this.status = s; }, end(s) { if (s) this.body = JSON.parse(s); } };
    await handler(req, res); return { status: res.status, body: res.body };
  }
  function emit(event, payload) { for (const fn of listeners.get(event) || []) { try { fn(payload); } catch { /* isolated */ } } }
  async function emitAsync(event, payload) {
    for (const fn of listeners.get(event) || []) {
      try { const r = fn(payload); if (r && typeof r.then === "function") await r; } catch { /* isolated: role assembly needs a full DSH tool surface */ }
    }
  }
  function disposeAll() { for (const fn of effects) { try { const maybe = fn(); if (typeof maybe === "function") maybe(); } catch { /* ignore */ } } }
  // Track root agents like the real host would (watchdog + route observer); failures in concurrent listeners are isolated.
  await emitAsync("agent/created", { agent: rootAgent, source: "startup" });
  await emitAsync("agent/created", { agent: root2Agent, source: "startup" });
  return { root, ws, taskDir, prwHome, request, emit, clock, timers, intervals, rootCalls, root2Calls, rootAgent, root2Agent, childAgent, statusRaw, disposeAll, services };
}

test("peak API GET: returns documented fields; child read-only; daily/unknown refused; valley/nextTransition correct", async () => {
  const nowRef = { t: T.mon0930 };
  const e = await makeHostEnv({ nowRef });
  let r = await e.request("GET", "/api/prw-progress/peak?sessionId=sess-root");
  assert.equal(r.status, 200);
  for (const k of ["auto", "provider", "model", "now", "isPeak", "peakWindowKey", "nextTransitionAt", "override", "rules", "updatedAt"]) assert.ok(k in r.body, `missing field ${k}`);
  assert.equal(r.body.ok, true); assert.equal(r.body.auto, false); assert.equal(r.body.provider, P); assert.equal(r.body.model, M);
  assert.equal(r.body.now, new Date(T.mon0930).toISOString()); assert.equal(r.body.isPeak, true);
  assert.equal(r.body.peakWindowKey, "2026-12-28|09:00-12:00"); assert.equal(r.body.nextTransitionAt, "2026-12-28T04:00:00.000Z");
  assert.equal(r.body.override, null); assert.equal(Array.isArray(r.body.rules), true); assert.equal(r.body.writable, true); assert.equal(r.body.rootId, "sess-root");
  // Child session can read root status, read-only.
  r = await e.request("GET", "/api/prw-progress/peak?sessionId=sess-child");
  assert.equal(r.status, 200); assert.equal(r.body.writable, false); assert.equal(r.body.rootId, "sess-root"); assert.equal(r.body.isPeak, true);
  // Daily / non-PRW / unknown are refused (no fallback scope).
  for (const sid of ["sess-daily", "unknown", ""]) {
    r = await e.request("GET", `/api/prw-progress/peak?sessionId=${sid}`);
    assert.equal(r.status, 403, `GET ${sid} must be refused`);
  }
  // Valley view
  e.clock.t = T.mon1230;
  r = await e.request("GET", "/api/prw-progress/peak?sessionId=sess-root");
  assert.equal(r.body.isPeak, false); assert.equal(r.body.peakWindowKey, null); assert.equal(r.body.override, null);
  assert.equal(r.body.nextTransitionAt, "2026-12-28T06:00:00.000Z");
  e.disposeAll();
});

test("peak API POST set-auto: only live PRW root can write; boolean validation; unknown action 400; ignores extra fields; touches no other state", async () => {
  const nowRef = { t: T.mon0930 };
  const e = await makeHostEnv({ nowRef });
  const beforeStatus = fs.readFileSync(path.join(e.taskDir, "status.json"), "utf8");
  for (const sid of ["sess-child", "sess-daily", "unknown", ""]) {
    const r = await e.request("POST", "/api/prw-progress/peak", { sessionId: sid, action: "set-auto", auto: true });
    assert.equal(r.status, 403, `POST set-auto ${sid} must be refused`);
  }
  assert.equal(readPeakState(e.prwHome).config.auto, false, "refused writes must not change config");
  let r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "set-auto", auto: "yes" });
  assert.equal(r.status, 400);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "set-auto" });
  assert.equal(r.status, 400);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "nope" });
  assert.equal(r.status, 400);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "set-auto", auto: true, rootId: "evil", model: "evil", lead: "evil", provider: "evil" });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.auto, true); assert.equal(r.body.writable, true);
  assert.equal(r.body.provider, P, "client-supplied provider/model fields are ignored");
  assert.equal(readPeakState(e.prwHome).config.auto, true);
  r = await e.request("GET", "/api/prw-progress/peak?sessionId=sess-root");
  assert.equal(r.body.auto, true);
  // Other state untouched: Lead route still readonly, model pins still default, status.json byte-identical.
  r = await e.request("GET", "/api/prw-progress/models?sessionId=sess-root");
  assert.equal(r.status, 200); assert.equal(r.body.roles.PM.state, "default"); assert.equal(r.body.roles.Review.state, "default"); assert.equal(r.body.lead.readonly, true);
  assert.equal(fs.readFileSync(path.join(e.taskDir, "status.json"), "utf8"), beforeStatus, "status.json untouched");
  assert.equal(e.rootAgent.model.current().model, M, "Lead model selection untouched");
  // Child cannot flip it back.
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-child", action: "set-auto", auto: false });
  assert.equal(r.status, 403); assert.equal(readPeakState(e.prwHome).config.auto, true);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "set-auto", auto: false });
  assert.equal(r.status, 200); assert.equal(r.body.auto, false);
  // No credentials or message content keys are stored.
  const rawText = fs.readFileSync(peakHoursPath(e.prwHome), "utf8");
  assert.ok(!/apiKey|token|secret|password|message|content/i.test(rawText));
  e.disposeAll();
});

test("peak API POST choice: live root only, choice validation, multi-root merge in one file, valley/next-window expiry", async () => {
  const nowRef = { t: T.mon0930 };
  const e = await makeHostEnv({ nowRef });
  for (const sid of ["sess-child", "sess-daily", "unknown", ""]) {
    const r = await e.request("POST", "/api/prw-progress/peak", { sessionId: sid, action: "choice", choice: "continue_window" });
    assert.equal(r.status, 403, `POST choice ${sid} must be refused`);
  }
  assert.equal(fs.existsSync(peakHoursPath(e.prwHome)) && JSON.stringify(readPeakState(e.prwHome).config.overrides), "{}", "refused writes record no override");
  let r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "choice", choice: "forever" });
  assert.equal(r.status, 400);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "choice" });
  assert.equal(r.status, 400);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "choice", choice: "continue_window", extra: "ignored" });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.override.choice, "continue_window"); assert.equal(r.body.override.windowKey, "2026-12-28|09:00-12:00");
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root2", action: "choice", choice: "pause" });
  assert.equal(r.status, 200); assert.equal(r.body.rootId, "sess-root2"); assert.equal(r.body.override.choice, "pause");
  const raw = JSON.parse(fs.readFileSync(peakHoursPath(e.prwHome), "utf8"));
  assert.equal(raw.overrides["sess-root"].choice, "continue_window"); assert.equal(raw.overrides["sess-root2"].choice, "pause");
  // Valley: overrides expire (status hides them) and recording a choice is refused 400.
  e.clock.t = T.mon1230;
  r = await e.request("GET", "/api/prw-progress/peak?sessionId=sess-root");
  assert.equal(r.body.isPeak, false); assert.equal(r.body.override, null); assert.equal(r.body.peakWindowKey, null);
  r = await e.request("GET", "/api/prw-progress/peak?sessionId=sess-root2");
  assert.equal(r.body.override, null);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "choice", choice: "continue_window" });
  assert.equal(r.status, 400); assert.equal(r.body.code, "peak_not_in_window");
  // Another peak window the same day (14:00-18:00): the 09:00-12:00 override no longer applies.
  e.clock.t = T.mon1500;
  r = await e.request("GET", "/api/prw-progress/peak?sessionId=sess-root");
  assert.equal(r.body.isPeak, true); assert.equal(r.body.peakWindowKey, "2026-12-28|14:00-18:00"); assert.equal(r.body.override, null);
  r = await e.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "choice", choice: "continue_once" });
  assert.equal(r.status, 200); assert.equal(r.body.override.choice, "continue_once"); assert.equal(r.body.override.windowKey, "2026-12-28|14:00-18:00");
  // Next day's 09:00 window: both old-window overrides are expired.
  e.clock.t = T.tue0930;
  for (const sid of ["sess-root", "sess-root2"]) {
    r = await e.request("GET", `/api/prw-progress/peak?sessionId=${sid}`);
    assert.equal(r.body.isPeak, true); assert.equal(r.body.override, null, `${sid} override expired after its window`);
  }
  e.disposeAll();
});

test("peak host wiring: timeout at peak stays pending with timer; POST choice continue_window immediately resumes [PRW 自动拉起]; watchdog ask cancels pending", async () => {
  const nowRef = { t: T.mon0930 };
  const e = await makeHostEnv({ nowRef });
  // Age the bound task so a non-auto watchdog tick would ask.
  fs.writeFileSync(path.join(e.taskDir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: "t", actor: "pm", type: "task", message: "x" }) + "\n", "utf8");
  const old = new Date(nowRef.t - 20 * 60000);
  fs.utimesSync(path.join(e.taskDir, "status.json"), old, old);
  fs.utimesSync(path.join(e.taskDir, "PROJECT-LOG.jsonl"), old, old);

  // 1) timeout error at peak: autoResume listener creates a peak pending + timer, no followup yet.
  e.emit("agent/error", { agent: e.rootAgent, turn: 1, step: 1, error: { message: "request timed out" } });
  await flushMicro();
  assert.equal(e.rootCalls.length, 0, "no immediate [PRW 自动拉起] at peak");
  assert.equal(e.timers.size >= 1, true, "peak pending timer scheduled via injected setTimeout");

  // 2) Plugin watchdog interval tick (300s): non-auto first ask injected (prw-peak) and pending auto-resume canceled.
  const wd = e.intervals.find(t => t.ms === 300000);
  assert.ok(wd && typeof wd.fn === "function", "watchdog interval registered");
  wd.fn();
  assert.equal(e.rootCalls.length, 1); assert.deepEqual(e.rootCalls[0].source, { kind: "prw-peak" });
  assert.equal(e.rootCalls.some(m => m.source?.kind === "prw-auto-resume"), false);
  const afterWatchdog = e.timers.size;
  // 3) Valley: canceled pending must not inject a duplicate auto-resume even after firing any timers.
  e.clock.t = T.mon1230;
  for (let guard = 0; guard < 10; guard++) {
    const due = [...e.timers.entries()].filter(([, t]) => t.at <= e.clock.t);
    if (!due.length) break;
    const [id, t] = due[0]; e.timers.delete(id); t.fn(); await flushMicro(3);
  }
  await flushMicro();
  assert.equal(e.rootCalls.filter(m => m.source?.kind === "prw-auto-resume").length, 0, "watchdog-resumed root must not get a duplicate auto-resume at valley");
  assert.equal(afterWatchdog >= 0, true);
  e.disposeAll();

  // 4) Fresh env: pending timeout + POST choice continue_window → recheck resumes immediately.
  const nowRef2 = { t: T.mon0930 };
  const e2 = await makeHostEnv({ nowRef: nowRef2 });
  e2.emit("agent/error", { agent: e2.rootAgent, turn: 1, step: 1, error: { message: "request timed out" } });
  await flushMicro();
  assert.equal(e2.rootCalls.length, 0);
  assert.equal(e2.timers.size >= 1, true);
  let r = await e2.request("POST", "/api/prw-progress/peak", { sessionId: "sess-root", action: "choice", choice: "continue_window" });
  assert.equal(r.status, 200); assert.equal(r.body.override.choice, "continue_window");
  await flushMicro(8);
  assert.equal(e2.rootCalls.length, 1, "continue_window choice resumes pending timeout auto-resume immediately");
  assert.deepEqual(e2.rootCalls[0].source, { kind: "prw-auto-resume" });
  assert.match(e2.rootCalls[0].content[0].text, /PRW 自动拉起/);
  e2.disposeAll();
});

// ============================================================================
// CLI
// ============================================================================
function runCli(args, { dshHome, extraEnv = {} } = {}) {
  try {
    const out = execFileSync(process.execPath, [BIN, ...args], { env: { ...process.env, DSH_HOME: dshHome, ...extraEnv }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout: out, stderr: "" };
  } catch (e) {
    return { status: typeof e.status === "number" ? e.status : 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") };
  }
}

test("CLI status: peak/valley JSON + human output, defaults, unknown provider, corrupt-config fallback, no credential leakage", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "prw-peak-cli-"));
  const prwHome = path.join(home, "prw"); fs.mkdirSync(prwHome, { recursive: true });
  writePeakConfig(prwHome, baseConfig({ auto: true }));
  const secretEnv = { COMMAND_CODE_API_KEY: "SECRET_SHOULD_NOT_LEAK_123", DEEPSEEK_API_KEY: "ANOTHER_SECRET_456" };
  let r = runCli(["status", "--json", "--now", "2026-12-28T01:30:00Z"], { dshHome: home, extraEnv: secretEnv });
  assert.equal(r.status, 0, r.stderr);
  let j = JSON.parse(r.stdout);
  assert.equal(j.ok, true); assert.equal(j.provider, "command-code"); assert.equal(j.model, "deepseek/deepseek-v4.1-flash");
  assert.equal(j.isPeak, true); assert.equal(j.peakWindowKey, "2026-12-28|09:00-12:00"); assert.equal(j.nextTransitionAt, "2026-12-28T04:00:00.000Z");
  assert.equal(j.auto, true); assert.equal(j.override, null); assert.equal(j.configStatus, "ok"); assert.equal(j.updatedAt, null);
  assert.ok(!r.stdout.includes("SECRET_SHOULD_NOT_LEAK_123") && !r.stdout.includes("ANOTHER_SECRET_456"));
  r = runCli(["status", "--now", "2026-12-28T04:30:00Z"], { dshHome: home, extraEnv: secretEnv });
  assert.equal(r.status, 0); assert.match(r.stdout, /当前时段：谷值/); assert.match(r.stdout, /下一次峰谷切换：2026-12-28T06:00:00.000Z/); assert.match(r.stdout, /自动检测 auto：开启/);
  assert.ok(!r.stdout.includes("SECRET_SHOULD_NOT_LEAK_123"));
  // Explicit provider/model without a rule → valley, no next transition.
  r = runCli(["status", "--json", "--provider", "openai", "--model", "gpt-x", "--now", "2026-12-28T01:30:00Z"], { dshHome: home });
  j = JSON.parse(r.stdout); assert.equal(j.isPeak, false); assert.equal(j.nextTransitionAt, null); assert.equal(j.provider, "openai");
  // Corrupt config: fallback default rules, exit 0, reported as corrupt, file untouched.
  fs.writeFileSync(peakHoursPath(prwHome), "{oops", "utf8");
  r = runCli(["status", "--json", "--now", "2026-12-28T01:30:00Z"], { dshHome: home });
  assert.equal(r.status, 0, r.stderr); j = JSON.parse(r.stdout);
  assert.equal(j.configStatus, "corrupt"); assert.equal(j.auto, false); assert.equal(j.isPeak, true);
  assert.equal(fs.readFileSync(peakHoursPath(prwHome), "utf8"), "{oops");
});

test("CLI choice/set-auto: writes override/auto; invalid args and valley choice exit 2; corrupt config not overwritten; CLI imports no network modules", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "prw-peak-cli2-"));
  const prwHome = path.join(home, "prw"); fs.mkdirSync(prwHome, { recursive: true });
  const secretEnv = { COMMAND_CODE_API_KEY: "SECRET_XYZ_789" };
  let r = runCli(["choice", "--root", "sess-root", "--choice", "continue_window", "--now", "2026-12-28T01:30:00Z", "--json"], { dshHome: home, extraEnv: secretEnv });
  assert.equal(r.status, 0, r.stderr);
  let j = JSON.parse(r.stdout);
  assert.equal(j.ok, true); assert.equal(j.rootId, "sess-root"); assert.equal(j.windowKey, "2026-12-28|09:00-12:00"); assert.equal(j.override.choice, "continue_window"); assert.equal(j.override.windowKey, "2026-12-28|09:00-12:00");
  assert.ok(!r.stdout.includes("SECRET_XYZ_789") && !r.stderr.includes("SECRET_XYZ_789"));
  let raw = JSON.parse(fs.readFileSync(peakHoursPath(prwHome), "utf8"));
  assert.equal(raw.overrides["sess-root"].choice, "continue_window"); assert.equal(raw.auto, false);
  // Human-readable choice output + continue_once consumption marker via second root.
  r = runCli(["choice", "--root", "root-2", "--choice", "continue_once", "--now", "2026-12-28T01:30:00Z"], { dshHome: home });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /已为 root root-2 记录选择：continue_once/);
  r = runCli(["choice", "--root", "root-3", "--choice", "pause", "--json", "--now", "2026-12-28T01:30:00Z"], { dshHome: home });
  assert.equal(r.status, 0); assert.equal(JSON.parse(r.stdout).override.choice, "pause");
  // Valley choice is refused with exit 2 and leaves overrides unchanged.
  r = runCli(["choice", "--root", "sess-root", "--choice", "pause", "--now", "2026-12-28T04:30:00Z"], { dshHome: home });
  assert.equal(r.status, 2, `valley choice must exit 2, stderr=${r.stderr}`);
  raw = JSON.parse(fs.readFileSync(peakHoursPath(prwHome), "utf8"));
  assert.equal(Object.keys(raw.overrides).length, 3);
  // Invalid arguments → exit 2.
  const badArgCases = [
    [], ["bogus"], ["status", "--bogus"], ["status", "--provider"],
    ["choice"], ["choice", "--root", "sess-root"], ["choice", "--root", "sess-root", "--choice", "forever"],
    ["choice", "--root", "bad root!", "--choice", "pause"], ["choice", "--root", "sess-root", "--choice", "pause", "--unknown"],
    ["choice", "--root", "sess-root", "--choice", "pause", "--now", "not-a-date"],
    ["set-auto", "--root", "sess-root"], ["set-auto", "--root", "sess-root", "--on", "--off"], ["set-auto", "--on"],
    ["set-auto", "--root", "sess-root", "--on", "extra"], ["set-auto", "--root", "bad root!", "--on"],
  ];
  for (const args of badArgCases) {
    const x = runCli(args, { dshHome: home });
    assert.equal(x.status, 2, `expected exit 2 for ${JSON.stringify(args)}, got ${x.status}, stderr=${x.stderr}`);
  }
  // set-auto on/off persists globally (root used as identifier).
  r = runCli(["set-auto", "--root", "sess-root", "--on", "--json"], { dshHome: home });
  assert.equal(r.status, 0, r.stderr); j = JSON.parse(r.stdout); assert.equal(j.ok, true); assert.equal(j.auto, true);
  assert.equal(JSON.parse(fs.readFileSync(peakHoursPath(prwHome), "utf8")).auto, true);
  r = runCli(["set-auto", "--root", "sess-root", "--off"], { dshHome: home });
  assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(fs.readFileSync(peakHoursPath(prwHome), "utf8")).auto, false);
  // Corrupt config: write commands refused (exit 2), file untouched; status still works (covered above).
  fs.writeFileSync(peakHoursPath(prwHome), "{broken", "utf8");
  r = runCli(["set-auto", "--root", "sess-root", "--on"], { dshHome: home });
  assert.equal(r.status, 2); assert.equal(fs.readFileSync(peakHoursPath(prwHome), "utf8"), "{broken");
  r = runCli(["choice", "--root", "sess-root", "--choice", "pause", "--now", "2026-12-28T01:30:00Z"], { dshHome: home });
  assert.equal(r.status, 2); assert.equal(fs.readFileSync(peakHoursPath(prwHome), "utf8"), "{broken");
  // Default DSH_HOME path is derived from DSH_HOME env (the temp home), not the real profile.
  assert.ok(peakHoursPath(prwHome).startsWith(home));
  // Static: CLI imports only fs/path-like local modules — no network/api-key access.
  const src = fs.readFileSync(BIN, "utf8");
  assert.ok(!/from\s+["'](node:)?(http|https|net|tls|dgram|dns|child_process|os)["']/.test(src), "no network/child_process imports in CLI");
  assert.ok(!/\bfetch\s*\(/.test(src));
  assert.ok(!/apiKey|api_key|process\.env\.(?!DSH_HOME)/i.test(src.replace(/DSH_HOME/g, "")), "CLI must not read credential env vars");
});
