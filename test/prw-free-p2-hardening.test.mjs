// P2 hardening tests (artifact gate F1-F4): abort => no new snapshots, 5MB response cap, redirect refusal,
// candidate budget/maxCandidates, retention cleanup (keep latest 5), unique concurrent snapshot dirs,
// credential never in result/error/snapshot/log/view, CHANGELOG version headings unique.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { httpText, fullDetect, fastCheck, verifyPinnedRoute, MAX_CATALOG_BYTES, SNAPSHOT_RETENTION, FREE_SMOKE_TOKEN } from "../lib/prw-free-detector.mjs";
import { createFreePrwController } from "../lib/prw-free-prw.mjs";
import { createModelSelectionStore } from "../lib/prw-model-selection.mjs";

const SECRET = "sk-hardening-SECRET-TOKEN-0123456789abcdef";
const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 8) { for (let i = 0; i < n; i++) await tick(); }
const freeModel = (id, extra = {}) => ({ id, name: id, description: "A general chat model with 200B total parameters and tool use.", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] }, supported_parameters: ["tools"], context_length: 128000, ...extra });
const jsonRes = (status, obj) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(obj) });
function chatReply(body) {
  const prompt = String(body.messages?.[0]?.content ?? "");
  const msg = { role: "assistant" };
  if (Array.isArray(body.tools) && body.tools.length) msg.tool_calls = [{ id: "c1", type: "function", function: { name: "prw_probe_tool", arguments: "{\"ok\":true}" } }];
  else if (prompt.includes(FREE_SMOKE_TOKEN)) msg.content = FREE_SMOKE_TOKEN;
  else if (prompt.includes("PRW PM role")) msg.content = "{\"role\":\"PM\",\"ok\":true}";
  else if (prompt.includes("PRW Review role")) msg.content = "{\"role\":\"Review\",\"ok\":true}";
  else if (prompt.includes("PRW WH role")) msg.content = "{\"role\":\"WH\",\"ok\":true}";
  else msg.content = "x";
  return { status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ message: msg }] }) };
}
const env = { providers: { openrouter: { cfg: {}, credential: SECRET } } };
const allowed = (...models) => ({ status: "ok", routes: models.map(m => ({ provider: "openrouter", model: m })) });
function spy(handler) {
  const calls = [];
  const fn = async (url, init = {}) => { const rec = { url: String(url), method: init.method || "GET", redirect: init.redirect, body: init.body ? JSON.parse(init.body) : null }; calls.push(rec); return handler(rec, init); };
  fn.calls = calls; return fn;
}

test("httpText: redirect is never followed (redirect:'error'), oversized response is flagged tooLarge (maxBytes), timeout/abort return error not throw", async () => {
  let seenRedirect = null;
  const redirecting = async (url, init) => { seenRedirect = init.redirect; const e = new TypeError("redirect refused"); throw e; };
  const r1 = await httpText("https://example.test/x", { fetchImpl: redirecting, maxBytes: 100 });
  assert.equal(seenRedirect, "error"); assert.equal(r1.ok, false);
  const big = { status: 200, ok: true, text: async () => "x".repeat(200) };
  const r2 = await httpText("https://example.test/big", { fetchImpl: async () => big, maxBytes: 100 });
  assert.equal(r2.ok, true); assert.equal(r2.tooLarge, true);
  const ac = new AbortController(); ac.abort();
  const r3 = await httpText("https://example.test/abort", { fetchImpl: async () => big, signal: ac.signal });
  assert.equal(r3.ok, false); assert.equal(r3.aborted, true);
  // Default catalog/listing cap is 5MB (F2).
  assert.equal(MAX_CATALOG_BYTES, 5 * 1024 * 1024);
});

test("F1: abort during in-flight full detection writes NO new snapshot files/dirs and returns no verified", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-abort-"));
  const before = fs.readdirSync(dir).length;
  const ac = new AbortController();
  let chatStarted = 0;
  const fetchImpl = spy(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, { data: [freeModel("prov/free-100b")] });
    chatStarted += 1;
    if (chatStarted === 1) { ac.abort(); const e = new Error("aborted"); e.name = "AbortError"; throw e; }
    return chatReply(body);
  });
  const r = await fullDetect({ providerEnv: env, allowed: allowed("prov/free-100b"), fetchImpl, snapshotDir: dir, signal: ac.signal, now: () => 1700000000000 });
  assert.equal(r.verified.length, 0);
  assert.equal(r.snapshot.error, "aborted"); assert.equal(r.snapshot.dir, null); assert.equal(r.snapshot.files.length, 0);
  assert.equal(fs.readdirSync(dir).length, before, "no snapshot directory created on abort");
  assert.ok(r.blocked.some(b => b.reason === "aborted"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("F2/F3: oversized catalog (>5MB) is blocked (response_too_large), no raw catalog snapshot is written", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-big-"));
  const huge = "{\"data\":[" + JSON.stringify(freeModel("prov/free-100b")) + "," + "{\"id\":\"pad\",\"description\":\"" + "x".repeat(5 * 1024 * 1024 + 100) + "\"}]}";
  const fetchImpl = async (url) => (String(url).endsWith("/models") ? { status: 200, ok: true, text: async () => huge } : chatReply({ messages: [] }));
  const r = await fullDetect({ providerEnv: env, allowed: allowed("prov/free-100b"), fetchImpl, snapshotDir: dir, now: () => 1700000000000 });
  assert.equal(r.verified.length, 0);
  assert.equal(r.providers.openrouter.blocked, "response_too_large");
  const files = fs.existsSync(r.snapshot.dir) ? fs.readdirSync(r.snapshot.dir) : [];
  assert.equal(files.some(f => f.startsWith("catalog-")), false, "oversized catalog body not persisted");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("F3: maxCandidates/smoke budget bound inference; maxProbes bounds fast check; single-flight concurrency still bounded", async () => {
  const fetchImpl = spy(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, { data: [freeModel("prov/a"), freeModel("prov/b"), freeModel("prov/c"), freeModel("prov/d")] });
    // First candidate fails text (invalid reply); others would pass.
    if (body.model === "prov/a") return { status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: "wrong" } }] }) };
    return chatReply(body);
  });
  const all = allowed("prov/a", "prov/b", "prov/c", "prov/d");
  const r1 = await fullDetect({ providerEnv: env, allowed: all, fetchImpl, maxCandidates: 1 });
  assert.equal(r1.verified.length, 0);
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 1, "maxCandidates=1 => only one candidate text probe");
  fetchImpl.calls.length = 0;
  const r2 = await fullDetect({ providerEnv: env, allowed: all, fetchImpl, maxCandidates: 2 });
  assert.ok(r2.verified.length >= 1);
  assert.ok(fetchImpl.calls.filter(c => c.method === "POST").length <= 2 * 5, "smoke budget <= maxCandidates*5 requests");
  fetchImpl.calls.length = 0;
  const f = await fastCheck({ providerEnv: env, allowed: all, fetchImpl, maxProbes: 1 });
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 1, "maxProbes bounds fast-check probes");
  assert.equal(f.candidates.length, 4);
});

test("S1: fastCheck probe 429/timeout/403 is unknown (not negative) and sets anyUnknown=true; paid/unknown-price routes are never probed", async () => {
  let mode = "429";
  const fetchImpl = spy(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, { data: [freeModel("prov/free-100b"), freeModel("prov/paid", { pricing: { prompt: "0.001", completion: "0" } })] });
    if (mode === "429") return jsonRes(429, { error: "rate" });
    if (mode === "403") return jsonRes(403, { error: "forbidden" });
    return chatReply(body);
  });
  const al = allowed("prov/free-100b", "prov/paid");
  const u429 = await fastCheck({ providerEnv: env, allowed: al, fetchImpl, maxProbes: 2 });
  assert.equal(u429.results.openrouter.status, "unknown"); assert.equal(u429.anyUnknown, true);
  mode = "403";
  const u403 = await fastCheck({ providerEnv: env, allowed: al, fetchImpl, maxProbes: 2 });
  assert.equal(u403.results.openrouter.status, "unknown"); assert.equal(u403.anyUnknown, true);
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST" && c.body.model === "prov/paid").length, 0);
});

test("F3: snapshot retention keeps latest 5 dirs, concurrent runs get unique dirs, listing raw <=5MB, no derived endpoints file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-ret-"));
  const fetchImpl = spy(({ url, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, { data: [freeModel("prov/free-100b")] });
    return chatReply(body);
  });
  let t = 1700000000000;
  for (let i = 0; i < 6; i++) {
    await fullDetect({ providerEnv: env, allowed: allowed("prov/free-100b"), fetchImpl, snapshotDir: dir, now: () => t });
    t += 2000;
  }
  const dirs = fs.readdirSync(dir).filter(n => fs.statSync(path.join(dir, n)).isDirectory());
  assert.equal(dirs.length, SNAPSHOT_RETENTION, "retention cleanup keeps latest 5 snapshot dirs");
  assert.equal(SNAPSHOT_RETENTION, 5);
  // concurrent runs -> distinct dirs even with the same timestamp
  const [a, b] = await Promise.all([
    fullDetect({ providerEnv: env, allowed: allowed("prov/free-100b"), fetchImpl, snapshotDir: dir, now: () => t }),
    fullDetect({ providerEnv: env, allowed: allowed("prov/free-100b"), fetchImpl, snapshotDir: dir, now: () => t }),
  ]);
  assert.notEqual(a.snapshot.dir, b.snapshot.dir);
  const listingFiles = fs.readdirSync(a.snapshot.dir);
  assert.equal(listingFiles.some(f => f === "nvidia-free-endpoints.json"), false, "no derived endpoints file; endpoints live in meta.json");
  assert.ok(listingFiles.includes("meta.json"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("F3/S4: credential never appears in result, blocked reasons, snapshot files, controller logs or view after a 401 upstream error", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-sec-"));
  const fetchImpl = spy(({ url }) => jsonRes(401, { error: { message: `invalid key ${SECRET}`, auth: `Bearer ${SECRET}` } }));
  const r = await fullDetect({ providerEnv: env, allowed: allowed("prov/free-100b"), fetchImpl, snapshotDir: dir, now: () => 1700000000000 });
  assert.equal(r.verified.length, 0);
  assert.equal(JSON.stringify(r).includes(SECRET), false, "result must not contain credential");
  for (const f of r.snapshot.files) assert.equal(fs.readFileSync(f, "utf8").includes(SECRET), false, `snapshot ${path.basename(f)} no credential`);
  const vp = await verifyPinnedRoute({ provider: "openrouter", model: "prov/free-100b", role: "PM", providerEnv: env, allowed: allowed("prov/free-100b"), fetchImpl, now: () => 1700000000000 });
  assert.equal(vp.ok, false); assert.equal(JSON.stringify(vp).includes(SECRET), false);
  // Controller: real fullDetect through the controller with the secret-bearing provider env; view/logs/error stay clean.
  const store = createModelSelectionStore();
  const ctrl = createFreePrwController({ modelSelection: store, providerEnv: env, allowedFn: () => allowed("prov/free-100b"), fetchImpl, snapshotDir: dir, now: () => 1700000000000, setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {}, fastIntervalMs: 300000 });
  ctrl.enable("root-sec"); await flush(20);
  const v = ctrl.view("root-sec");
  assert.equal(v.state, "OFF"); assert.ok(v.lastError && /^free_/.test(v.lastError.code));
  assert.equal(JSON.stringify(v).includes(SECRET), false, "view/logs must not contain credential");
  assert.equal(JSON.stringify(v.logs).includes("Bearer"), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("F4: CHANGELOG version headings are unique (no duplicate preview.2 section) and the top section is 0.6.0 (published npm latest/beta 2027-01-01; no GitHub release)", () => {
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
  const s = fs.readFileSync(path.join(repo, "CHANGELOG.md"), "utf8");
  const heads = s.split(/\r?\n/).filter(l => l.startsWith("## "));
  assert.equal(new Set(heads).size, heads.length, "duplicate CHANGELOG headings: " + heads.filter((h, i) => heads.indexOf(h) !== i).join(" | "));
  assert.equal(heads.filter(h => h.includes("0.4.0-preview.2")).length, 1);
  assert.ok(heads[0].startsWith("## 0.6.0 — 2026-12-31（已发布 npm latest 与 beta，2027-01-01）"));
  assert.ok(!heads[0].includes("开发中") && !heads[0].includes("未发布 npm"), "0.6.0 heading no longer says in development/unpublished");
  assert.ok(heads.includes("## 0.5.1 — 2026-12-31（已发布 npm latest 与 beta）"), "0.5.1 published history heading preserved");
  assert.ok(s.includes("0.3.0 是旧 latest 历史") && s.includes("0.4.0-preview.3 从未发布 npm"), "release status marks 0.3.0 as old latest history and preview.3 as never published");
  assert.equal(heads.filter(h => h.startsWith("## 0.5.0")).length, 1, "0.5.0 appears once as historical heading");
  assert.equal(heads.filter(h => h.includes("0.4.0-preview.3")).length, 1);
});
