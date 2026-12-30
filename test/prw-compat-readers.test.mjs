// PM-39 compatibility-reader tests: every changed shared reader must be lenient about a UTF-8 BOM,
// CRLF/CR/LF endings and surrounding whitespace, keep usable data, report unusable data with a sanitized
// diagnosis (never the raw text / credentials), and keep its security semantics (consent fail-closed,
// corrupt state not silently overwritten, free/paid classification unchanged).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateConsent, consentIsAccepted, consentView } from "../lib/prw-consent.mjs";
import { TERMS_VERSION, TERMS_HASH } from "../lib/prw-terms.mjs";
import { BoardStore } from "../lib/prw-board.mjs";
import { loadManifest, loadSummaries, resolveEvidence, MANIFEST_FILE, SUMMARIES_FILE } from "../lib/prw-evidence.mjs";
import { createRoleIdentityStore } from "../lib/prw-role-identity.mjs";
import { createFeedbackUploader } from "../lib/prw-feedback-upload.mjs";
import { loadOrCreateSalt } from "../lib/prw-auto-feedback.mjs";
import {
  parseProviderConfig, parseCredentialRefs, parseAllowedModels, loadProviderEnv, resolveCredential,
  fastCheck, fullDetect, verifyPinnedRoute, FREE_SMOKE_TOKEN,
} from "../lib/prw-free-detector.mjs";

const BOM = "\uFEFF";
const MARKER = "SECRET_MARKER_9f3ab7_DO_NOT_ECHO";
const CRLF = (s) => s.replace(/\n/g, "\r\n");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "prw-compat-readers-"));
const readBytes = (f) => fs.readFileSync(f);
const codeOf = (fn) => { try { fn(); return null; } catch (e) { return e.code ?? e.message; } };

// ---------------------------------------------------------------- consent (fail-closed)

test("consent: BOM/CRLF/whitespace + unknown fields still accept, and the record exposes no extra field", () => {
  const dir = tmp();
  fs.mkdirSync(dir, { recursive: true });
  const record = { version: TERMS_VERSION, hash: TERMS_HASH, acceptedAt: "2026-12-29T23:00:00+08:00", extra: "not-part-of-the-record" };
  fs.writeFileSync(path.join(dir, "consent.json"), `${BOM}\r\n${CRLF(JSON.stringify(record, null, 2))}\r\n  `, "utf8");
  const s = evaluateConsent({ stateDir: dir });
  assert.equal(s.status, "accepted");
  assert.equal(consentIsAccepted(dir), true);
  const view = consentView(dir);
  assert.equal(view.status, "accepted");
  assert.deepEqual(Object.keys(view.consent).sort(), ["acceptedAt", "hash", "version"]);
  assert.equal(view.consent.hash, TERMS_HASH);
});

test("consent: plain (no BOM) accepted record unchanged; version/hash mismatch is outdated, never accepted", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "consent.json"), JSON.stringify({ version: TERMS_VERSION, hash: TERMS_HASH, acceptedAt: "t" }), "utf8");
  assert.equal(evaluateConsent({ stateDir: dir }).status, "accepted");
  fs.writeFileSync(path.join(dir, "consent.json"), `${BOM}{"version":"${TERMS_VERSION}","hash":"deadbeef","acceptedAt":"t"}`, "utf8");
  assert.equal(evaluateConsent({ stateDir: dir }).status, "outdated");
  assert.equal(consentIsAccepted(dir), false);
});

test("consent: corrupt / empty / malformed records fail closed, never echo content and never write files", () => {
  for (const [name, raw, expected] of [
    ["corrupt", `${BOM}{"version":"${TERMS_VERSION}","hash":"${MARKER}`, "invalid"],
    ["empty", `\r\n${BOM}   `, "invalid"],
    ["malformed-no-acceptedAt", `${BOM}\r\n${CRLF(JSON.stringify({ version: TERMS_VERSION, hash: TERMS_HASH }))}`, "invalid"],
    ["array", `${BOM}[]`, "invalid"],
  ]) {
    const dir = tmp();
    const file = path.join(dir, "consent.json");
    fs.writeFileSync(file, raw, "utf8");
    const before = readBytes(file);
    const s = evaluateConsent({ stateDir: dir });
    assert.equal(s.status, expected, `${name}: ${JSON.stringify(s)}`);
    assert.equal(consentIsAccepted(dir), false, name);
    assert.ok(!JSON.stringify(s).includes(MARKER), `${name}: result echoes raw content`);
    assert.ok(!JSON.stringify(consentView(dir)).includes(MARKER), `${name}: view echoes raw content`);
    assert.deepEqual([...readBytes(file)], [...before], `${name}: file was rewritten`);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["consent.json"], `${name}: unexpected files created`);
  }
});

test("consent: missing -> required, BOM decline marker -> declined, corrupt decline -> required, unreadable -> error", () => {
  const required = tmp();
  assert.equal(evaluateConsent({ stateDir: required }).status, "required");

  const declined = tmp();
  fs.writeFileSync(path.join(declined, "consent-declined.json"), `${BOM}\r\n${CRLF(JSON.stringify({ version: TERMS_VERSION, hash: TERMS_HASH, declinedAt: "t" }))}`, "utf8");
  assert.equal(evaluateConsent({ stateDir: declined }).status, "declined");
  assert.equal(consentIsAccepted(declined), false);

  const corruptDecline = tmp();
  fs.writeFileSync(path.join(corruptDecline, "consent-declined.json"), `${BOM}{"version":"${TERMS_VERSION}",${MARKER}`, "utf8");
  assert.equal(evaluateConsent({ stateDir: corruptDecline }).status, "required");

  const unreadable = tmp();
  fs.mkdirSync(path.join(unreadable, "consent.json"));
  const s = evaluateConsent({ stateDir: unreadable });
  assert.equal(s.status, "error");
  assert.equal(s.reason, "consent_read_failed");
  assert.equal(consentIsAccepted(unreadable), false);
});

// ---------------------------------------------------------------- board

test("board: BOM + CRLF + unknown fields keep usable messages and report corrupt/non-object lines by physical line", () => {
  const ws = tmp();
  const dir = path.join(ws, ".dsh", "prw-board");
  fs.mkdirSync(dir, { recursive: true });
  const messages = [
    JSON.stringify({ type: "message", id: "m1", ts: "t1", kind: "idea", text: "第一条", status: "new" }),
    JSON.stringify({ type: "message", id: "m2", ts: "t2", kind: "bug", text: "第二条", status: "new", unknownField: { a: 1 } }),
    `{"type":"message","id":"m3","text":"${MARKER}`,
    "",
    "123",
  ].join("\r\n");
  fs.writeFileSync(path.join(dir, "messages.jsonl"), `${BOM}${messages}\r\n`, "utf8");
  fs.writeFileSync(path.join(dir, "filtered.jsonl"), `${BOM}\r\n{"ts":"t","code":"ad","reason":"疑似广告"}\r\nnot json\r\n`, "utf8");

  const r = new BoardStore(ws).read();
  assert.deepEqual(r.messages.map(m => m.id), ["m2", "m1"], "newest first, usable records kept");
  assert.equal(Object.prototype.hasOwnProperty.call(r.messages[0], "unknownField"), false, "unknown fields are not projected");
  assert.equal(r.filtered.length, 1);
  assert.equal(r.degraded, true);
  const msgWarnings = r.warnings.filter(w => w.file === "messages");
  assert.deepEqual(msgWarnings.map(w => w.line), [3, 5], "physical line numbers of the unusable lines");
  assert.ok(msgWarnings[0].reason.length > 0 && !msgWarnings[0].reason.includes(MARKER), "sanitized reason, no raw echo");
  const fltWarnings = r.warnings.filter(w => w.file === "filtered");
  assert.deepEqual(fltWarnings.map(w => w.line), [3]);
  assert.ok(!JSON.stringify(r).includes(MARKER), "read() must not echo raw content");
});

test("board: a clean BOM/CRLF file is not degraded; corrupt lines do not block appends and keep prior state", () => {
  const ws = tmp();
  const dir = path.join(ws, ".dsh", "prw-board");
  fs.mkdirSync(dir, { recursive: true });
  const clean = [
    JSON.stringify({ type: "message", id: "c1", ts: "t1", kind: "idea", text: "干净第一条", status: "new" }),
    JSON.stringify({ type: "message", id: "c2", ts: "t2", kind: "idea", text: "干净第二条", status: "new" }),
  ].join("\r\n");
  fs.writeFileSync(path.join(dir, "messages.jsonl"), `${BOM}${clean}\r\n`, "utf8");
  const store = new BoardStore(ws, { now: () => "2026-12-29T23:00:00+08:00" });
  const cleanRead = store.read();
  assert.deepEqual(cleanRead.warnings, []);
  assert.equal(cleanRead.degraded, false);
  assert.deepEqual(cleanRead.messages.map(m => m.id), ["c2", "c1"]);

  fs.appendFileSync(path.join(dir, "messages.jsonl"), `{"type":"message","id":"c3","text":"${MARKER}\r\n`, "utf8");
  const posted = store.post({ kind: "idea", text: "BOM 之后的新留言" });
  assert.equal(posted.ok, true);
  const status = store.setStatus("c1", "done");
  assert.equal(status.messages.find(m => m.id === "c1").status, "done");
  const after = store.read();
  assert.equal(after.messages.length, 3, "two original messages + the appended post survive a corrupt line");
  assert.deepEqual(after.warnings.filter(w => w.file === "messages").map(w => w.line), [3]);
  assert.ok(!JSON.stringify(after).includes(MARKER));
});

test("board: an unreadable messages file degrades read() and rejects post/setStatus without writing anything", () => {
  const ws = tmp();
  const dir = path.join(ws, ".dsh", "prw-board");
  fs.mkdirSync(path.join(dir, "messages.jsonl"), { recursive: true });
  fs.writeFileSync(path.join(dir, "filtered.jsonl"), `${BOM}{"ts":"t","code":"ad","reason":"r"}\r\n`, "utf8");
  const store = new BoardStore(ws);
  const r = store.read();
  assert.deepEqual(r.messages, []);
  assert.equal(r.degraded, true);
  const w = r.warnings.find(x => x.file === "messages");
  assert.ok(w && w.line === null && /unreadable/.test(w.reason), JSON.stringify(r.warnings));
  assert.equal(Object.prototype.hasOwnProperty.call(r, "_messagesUnreadable"), false, "internal flag must not leak into the API payload");

  const before = fs.readdirSync(dir).sort().map(n => `${n}:${fs.statSync(path.join(dir, n)).size}`);
  for (const call of [() => store.post({ kind: "idea", text: "不会写入" }), () => store.setStatus("m1", "done")]) {
    let err = null;
    try { call(); } catch (e) { err = e; }
    assert.ok(err, "write must be rejected");
    assert.equal(err.expose, true, "must ride the exposed route (4xx), not a 500");
    assert.match(err.message, /暂不可读/);
  }
  const after = fs.readdirSync(dir).sort().map(n => `${n}:${fs.statSync(path.join(dir, n)).size}`);
  assert.deepEqual(after, before, "rejected writes must not touch either log file");
  assert.deepEqual(fs.readdirSync(dir).filter(n => n !== "messages.jsonl" && n !== "filtered.jsonl"), []);
});

// ---------------------------------------------------------------- evidence

test("evidence: BOM/CRLF/unknown fields in the manifest keep valid items; corrupt manifest is invalid with a sanitized diagnosis", () => {
  const dir = tmp();
  const manifest = {
    schemaVersion: 1, revision: 2, unknownTop: true,
    items: [
      { id: "ev-ok", kind: "file", scope: "task", path: "PLAN.md", label: "Plan", unknownItem: 7 },
      { id: "bad-item", kind: "weird" },
    ],
  };
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), `${BOM}\r\n${CRLF(JSON.stringify(manifest, null, 2))}\r\n  `, "utf8");
  const m = loadManifest(dir);
  assert.equal(m.status, "ok");
  assert.deepEqual(m.items.map(i => i.id), ["ev-ok"]);
  assert.equal(m.items[0].unknownItem, 7, "unknown item fields stay preserved");
  assert.deepEqual(m.errors, [{ id: "bad-item", reason: "unsupported kind" }]);

  const dir2 = tmp();
  const file = path.join(dir2, MANIFEST_FILE);
  fs.writeFileSync(file, `${BOM}{"schemaVersion":1,"items":["${MARKER}`, "utf8");
  const before = readBytes(file);
  const bad = loadManifest(dir2);
  assert.equal(bad.status, "invalid");
  assert.deepEqual(bad.items, []);
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0], /manifest is not valid JSON/);
  assert.ok(!bad.errors[0].includes(MARKER), "diagnosis must not echo the raw text");
  assert.ok(!JSON.stringify(bad).includes(MARKER));
  assert.deepEqual([...readBytes(file)], [...before]);
});

test("evidence: BOM/CRLF summaries keep good lines and report each bad line with its physical line number", () => {
  const dir = tmp();
  const lines = [
    JSON.stringify({ id: "s1", ts: "t1", text: "第一条", refs: [{ kind: "file", scope: "task", path: "PLAN.md" }] }),
    `{"id":"s2","text":"${MARKER}`,
    "123",
    JSON.stringify({ ts: "t4", text: "missing id" }),
    JSON.stringify({ id: "s5", ts: "t5", text: "第二条", refs: [] }),
  ].join("\r\n");
  const file = path.join(dir, SUMMARIES_FILE);
  fs.writeFileSync(file, `${BOM}${lines}\r\n`, "utf8");
  const s = loadSummaries(dir);
  assert.equal(s.status, "ok");
  assert.deepEqual(s.lines.map(l => l.id), ["s1", "s5"]);
  assert.deepEqual(s.errors.map(e => e.line), [2, 3, 4], "physical 1-based line numbers");
  assert.ok(s.errors.every(e => e.reason.length > 0 && !e.reason.includes(MARKER)), "sanitized reasons only");
  assert.ok(!JSON.stringify(s).includes(MARKER));

  const dirAllBad = tmp();
  fs.writeFileSync(path.join(dirAllBad, SUMMARIES_FILE), `${BOM}${MARKER}\r\n${MARKER}`, "utf8");
  const allBad = loadSummaries(dirAllBad);
  assert.equal(allBad.status, "invalid");
  assert.deepEqual(allBad.lines, []);
  assert.equal(allBad.errors.length, 2);
  assert.ok(!JSON.stringify(allBad).includes(MARKER));
});

test("evidence: resolveEvidence reads BOM manifest+summaries, keeps valid refs and discloses bad summary lines", () => {
  const ws = tmp();
  const taskId = "demo";
  const dir = path.join(ws, ".dsh", "tasks", taskId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), `${BOM}\r\n${CRLF(JSON.stringify({ schemaVersion: 1, items: [{ id: "ev-ok", kind: "file", scope: "task", path: "PLAN.md", label: "Plan", summary: "已登记" }] }))}\r\n`, "utf8");
  fs.writeFileSync(path.join(dir, SUMMARIES_FILE), `${BOM}${JSON.stringify({ id: "s1", ts: "t1", text: "摘要", refs: [{ kind: "file", scope: "task", path: "PLAN.md", evidenceId: "ev-ok" }] })}\r\n${MARKER}\r\n`, "utf8");
  const view = resolveEvidence({ workspaceDir: ws, taskId });
  assert.equal(view.ok, true);
  assert.equal(view.manifest.status, "ok");
  assert.equal(view.summaries.status, "ok");
  assert.equal(view.summaries.count, 1);
  assert.deepEqual(view.summaries.errors.map(e => e.line), [2]);
  const item = view.items.find(i => i.key === "file:task:PLAN.md");
  assert.ok(item, "valid summary ref is still visible");
  assert.equal(item.summary, "已登记");
  assert.ok(!JSON.stringify(view).includes(MARKER), "response never echoes raw summary text");
});

// ---------------------------------------------------------------- role identity

test("role identity: BOM/CRLF/unknown fields load and reserve keeps prior records", () => {
  const dir = tmp();
  const file = path.join(dir, "role-identities.json");
  fs.writeFileSync(file, `${BOM}\r\n${CRLF(JSON.stringify({ version: 1, unknownTop: true, records: { "session-a": { role: "pm", parentSessionId: "session-root", unknownRec: 2 } } }, null, 2))}\r\n`, "utf8");
  const store = createRoleIdentityStore({ file, validRoles: ["pm", "review", "wh"], now: () => "2026-12-29T23:00:00+08:00", uuid: () => "11111111-1111-4111-8111-111111111111" });
  const found = store.lookup("session-a");
  assert.equal(found.found, true);
  assert.equal(found.role, "pm");
  const reserved = store.reserve({ role: "pm", parentSessionId: "session-root" });
  assert.equal(reserved.childId, "session-11111111-1111-4111-8111-111111111111");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(onDisk.version, 1);
  assert.deepEqual(Object.keys(onDisk.records).sort(), ["session-11111111-1111-4111-8111-111111111111", "session-a"]);
  assert.equal(store.lookup(reserved.childId).role, "pm");
});

test("role identity: corrupt/unsupported stores still fail closed, never overwrite, and never echo raw text", () => {
  for (const raw of [`${BOM}{"version":1,"records":{"session-b":"${MARKER}`, `${BOM}${CRLF(JSON.stringify({ version: 2, records: {} }))}`, `${BOM}${CRLF(JSON.stringify({ version: 1, records: [] }))}`]) {
    const dir = tmp();
    const file = path.join(dir, "role-identities.json");
    fs.writeFileSync(file, raw, "utf8");
    const before = readBytes(file);
    const store = createRoleIdentityStore({ file, validRoles: ["pm", "review", "wh"] });
    assert.equal(codeOf(() => store.lookup("session-b")), "PRW_ROLE_IDENTITY_CORRUPT");
    assert.equal(codeOf(() => store.reserve({ role: "pm", parentSessionId: "session-root" })), "PRW_ROLE_IDENTITY_CORRUPT");
    let err = null; try { store.lookup("session-b"); } catch (e) { err = e; }
    assert.ok(!String(err.message).includes(MARKER), "message must not echo raw text");
    assert.equal(err.cause, undefined, "no raw SyntaxError attached as cause");
    assert.deepEqual([...readBytes(file)], [...before], "a corrupt store is never rewritten");
    assert.deepEqual(fs.readdirSync(dir), ["role-identities.json"]);
  }
});

// ---------------------------------------------------------------- feedback upload state

test("feedback upload: BOM/CRLF state loads without corruption and listRecords keeps its whitelist projection", () => {
  const dir = tmp();
  const stateFile = path.join(dir, "auto-feedback.json");
  const state = {
    schemaVersion: 1, enabled: false, unknownTop: "x", attemptTimes: [],
    records: { fp1: { fingerprint: "fp1", module: "manual", kind: "manual", status: "failed", attempts: 1, lastError: "missing_token", updatedAt: 1, unknownRec: "y" } },
  };
  fs.writeFileSync(stateFile, `${BOM}\r\n${CRLF(JSON.stringify(state, null, 2))}\r\n`, "utf8");
  const up = createFeedbackUploader({ stateDir: dir, stateFile, tokenProvider: () => null, isConsented: () => false, now: () => 1 });
  const st = up.status();
  assert.equal(st.corrupt, false, "a BOM-prefixed state is valid, not corrupt");
  assert.equal(st.enabled, false);
  assert.equal(st.stats.failed, 1);
  assert.equal(up.getEnabled(), false);
  const recs = up.listRecords();
  assert.equal(recs.length, 1);
  assert.equal(recs[0].fingerprint, "fp1");
  assert.equal(Object.prototype.hasOwnProperty.call(recs[0], "unknownRec"), false);
  assert.ok(!JSON.stringify({ status: st, records: recs, raw: up._state() }).includes("unknownTop"));
  up.dispose();
});

test("feedback upload: corrupt state stays corrupt+disabled and setEnabled never overwrites the file", () => {
  const dir = tmp();
  const stateFile = path.join(dir, "auto-feedback.json");
  fs.writeFileSync(stateFile, `${BOM}{"schemaVersion":1,"records":{"${MARKER}`, "utf8");
  const before = readBytes(stateFile);
  const up = createFeedbackUploader({ stateDir: dir, stateFile, tokenProvider: () => null, isConsented: () => false, now: () => 1 });
  const st = up.status();
  assert.equal(st.corrupt, true);
  assert.equal(st.enabled, false);
  assert.deepEqual(up.listRecords(), []);
  up.setEnabled(true);
  assert.deepEqual([...readBytes(stateFile)], [...before], "a corrupt state file is never overwritten");
  assert.ok(!JSON.stringify({ st, recs: up.listRecords(), raw: up._state() }).includes(MARKER));
  up.dispose();
});

test("auto-feedback salt: a BOM/CRLF hex salt file is reused as-is (regression guard, no code change needed)", () => {
  const dir = tmp();
  const saltFile = path.join(dir, "feedback-salt");
  const salt = "ab".repeat(32);
  fs.writeFileSync(saltFile, `${BOM}${salt}\r\n`, "utf8");
  const before = readBytes(saltFile);
  assert.equal(loadOrCreateSalt(saltFile), salt);
  assert.deepEqual([...readBytes(saltFile)], [...before]);
});

// ---------------------------------------------------------------- free detector config / catalog / responses

test("free detector: YAML parsers tolerate BOM/CRLF/whitespace and match the plain-LF results", () => {
  const providerYaml = [
    "- id: llm-pi-ai", "  name: x", "  config:", "    providers:", "      openrouter:",
    "        apiKeyEnv: OPENROUTER_API_KEY", "        baseURL: 'https://example.test/v1'",
    "        models:", "          - id: model-a", "          - id: model-b",
    "- id: agent-default-model", "  name: y",
  ].join("\n");
  const refsYaml = ["version: 1", "records:", "  - kind: grant", "refs:", "  OPENROUTER_API_KEY: \"fake-value\"", "  OTHER: 'x'"].join("\n");
  const allowedYaml = ["x:", "  allowedModels:", "    - provider: spike-mock", "      model: mock-1", "    - provider: openrouter", "      model: prov/free-100b", "other: 1"].join("\n");

  const variants = [
    ["BOM+CRLF+trailing whitespace", `${BOM}${CRLF(providerYaml)}\r\n  `],
    ["plain LF", providerYaml],
  ];
  for (const [label, yml] of variants) {
    const p = parseProviderConfig(yml);
    assert.equal(p.ok, true, label);
    assert.deepEqual(p.providers.openrouter.models, ["model-a", "model-b"], label);
    assert.equal(p.providers.openrouter.apiKeyEnv, "OPENROUTER_API_KEY", label);
    assert.equal(p.providers.openrouter.baseURL, "https://example.test/v1", label);
  }
  assert.equal(parseProviderConfig(`${BOM}${CRLF(providerYaml)}\r\n`).ok, parseProviderConfig(providerYaml).ok);
  assert.deepEqual(parseCredentialRefs(`${BOM}${CRLF(refsYaml)}\r\n`), parseCredentialRefs(refsYaml));
  assert.deepEqual(parseCredentialRefs(`${BOM}${CRLF(refsYaml)}\r\n`), { OPENROUTER_API_KEY: "fake-value", OTHER: "x" });
  assert.deepEqual(parseAllowedModels(`${BOM}${CRLF(allowedYaml)}\r\n`), parseAllowedModels(allowedYaml));
  assert.deepEqual(parseAllowedModels(`${BOM}${CRLF(allowedYaml)}\r\n`), [{ provider: "spike-mock", model: "mock-1" }, { provider: "openrouter", model: "prov/free-100b" }]);
  assert.equal(parseProviderConfig(`${BOM}\r\n`).ok, false);
});

test("free detector: loadProviderEnv reads BOM/CRLF yml+credentials from an isolated home without leaking them", () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, "profiles", "desktop"), { recursive: true });
  const cfg = ["- id: llm-pi-ai", "  config:", "    providers:", "      openrouter:", "        apiKeyEnv: OPENROUTER_API_KEY", "        models:", "          - id: prov/free-100b"].join("\n");
  fs.writeFileSync(path.join(home, "profiles", "desktop", "cordis.patch.yml"), `${BOM}${CRLF(cfg)}\r\n`, "utf8");
  fs.writeFileSync(path.join(home, ".credentials.yaml"), `${BOM}${CRLF("version: 1\nrefs:\n  OPENROUTER_API_KEY: 'fake-credential-value'\n")}`, "utf8");
  const loaded = loadProviderEnv({ dshHome: home, profile: "desktop" });
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  assert.deepEqual(loaded.providers.openrouter.models, ["prov/free-100b"]);
  assert.equal(resolveCredential("OPENROUTER_API_KEY", { env: {}, refs: loaded.refs }), "fake-credential-value");
  assert.equal(resolveCredential("MISSING", { env: {}, refs: loaded.refs }), "");

  const missing = loadProviderEnv({ dshHome: tmp(), profile: "desktop" });
  assert.equal(missing.ok, false);
  assert.ok(!JSON.stringify(missing).includes("fake-credential-value"));
});

function freeModel(id, extra = {}) {
  return { id, name: id, description: "A general chat model with 200B total parameters and tool use.", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] }, supported_parameters: ["tools"], context_length: 128000, ...extra };
}
const allowedFor = (...routes) => ({ status: "ok", routes });
const envOf = (providers, credential = "fake-credential-value") => ({ providers: Object.fromEntries(Object.entries(providers).map(([p, cfg]) => [p, { cfg, credential }])) });

function bomChatReply(body) {
  const msgs = body.messages ?? [];
  const prompt = String(msgs[0]?.content ?? "");
  const msg = { role: "assistant" };
  if (Array.isArray(body.tools) && body.tools.length) {
    msg.content = null;
    msg.tool_calls = [{ id: "call_1", type: "function", function: { name: "prw_probe_tool", arguments: `${BOM}{"ok":true}` } }];
  } else if (prompt.includes(FREE_SMOKE_TOKEN)) msg.content = FREE_SMOKE_TOKEN;
  else if (prompt.includes("PRW PM role")) msg.content = `${BOM}{"role":"PM","ok":true}`;
  else if (prompt.includes("PRW Review role")) msg.content = `${BOM}{"role":"Review","ok":true}`;
  else if (prompt.includes("PRW WH role")) msg.content = `${BOM}{"role":"WH","ok":true}`;
  else msg.content = "unknown";
  return `${BOM}\r\n${JSON.stringify({ choices: [{ message: msg, finish_reason: "stop" }] })}`;
}

function bomFetch({ catalogBody }) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url), method = init.method || "GET";
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : null });
    if (u.includes("/models")) return { status: 200, ok: true, text: async () => catalogBody };
    return { status: 200, ok: true, text: async () => bomChatReply(JSON.parse(init.body)) };
  };
  fn.calls = calls;
  return fn;
}

test("free detector: BOM/CRLF catalogs and BOM chat/tool/role replies still verify the free route (no false negatives)", async () => {
  const catalog = `${BOM}\r\n${CRLF(JSON.stringify({ data: [freeModel("prov/free-100b"), freeModel("prov/paid", { pricing: { prompt: "0.0001", completion: "0" } }), freeModel("prov/unknown-price", { pricing: {} })] }))}\r\n`;
  const allowed = allowedFor({ provider: "openrouter", model: "prov/free-100b" });

  const fast = await fastCheck({ providerEnv: envOf({ openrouter: {} }), allowed, fetchImpl: bomFetch({ catalogBody: catalog }), now: () => 1 });
  assert.equal(fast.results.openrouter.status, "candidate", JSON.stringify(fast.results));
  assert.equal(fast.candidates.length, 1, "paid/unknown-price models are never candidates");
  assert.equal(fast.candidates[0].probe.state, "ok");
  assert.ok(!JSON.stringify(fast).includes("fake-credential-value"));

  const snapshotDir = tmp();
  const full = await fullDetect({ providerEnv: envOf({ openrouter: {} }), allowed, fetchImpl: bomFetch({ catalogBody: catalog }), snapshotDir, now: () => 1700000000000 });
  assert.equal(full.verified.length, 1, JSON.stringify(full.blocked));
  assert.equal(full.verified[0].model, "prov/free-100b");
  assert.deepEqual(full.verified[0].roles, ["PM", "Review", "WH"]);
  assert.ok(!JSON.stringify(full).includes("fake-credential-value"), "result never carries the credential");
  const snapFiles = full.snapshot.files.filter(f => !f.endsWith("meta.json"));
  assert.ok(snapFiles.length >= 1);
  for (const f of snapFiles) assert.ok(!fs.readFileSync(f, "utf8").includes("fake-credential-value"), `snapshot ${path.basename(f)} must not carry the credential`);

  const pinned = await verifyPinnedRoute({ provider: "openrouter", model: "prov/free-100b", role: "PM", providerEnv: envOf({ openrouter: {} }), allowed, fetchImpl: bomFetch({ catalogBody: catalog }), now: () => 1 });
  assert.equal(pinned.ok, true, JSON.stringify(pinned));
  assert.equal(pinned.role, "PM");
  assert.ok(!JSON.stringify(pinned).includes("fake-credential-value"));
});

test("free detector: a BOM-prefixed broken catalog keeps the original error codes and never echoes catalog content", async () => {
  const broken = `${BOM}\r\n{"data":[ "${MARKER}`;
  const allowed = allowedFor({ provider: "openrouter", model: "prov/free-100b" });
  const fast = await fastCheck({ providerEnv: envOf({ openrouter: {} }), allowed, fetchImpl: bomFetch({ catalogBody: broken }), now: () => 1 });
  assert.equal(fast.results.openrouter.status, "unknown");
  assert.equal(fast.results.openrouter.reason, "invalid_catalog_json");
  assert.ok(!JSON.stringify(fast).includes(MARKER));

  const full = await fullDetect({ providerEnv: envOf({ openrouter: {} }), allowed, fetchImpl: bomFetch({ catalogBody: broken }), now: () => 1 });
  assert.equal(full.verified.length, 0);
  assert.ok(full.blocked.some(b => b.reason === "invalid_catalog_json"), JSON.stringify(full.blocked));
  assert.ok(!JSON.stringify(full).includes(MARKER));

  const pinned = await verifyPinnedRoute({ provider: "openrouter", model: "prov/free-100b", role: "PM", providerEnv: envOf({ openrouter: {} }), allowed, fetchImpl: bomFetch({ catalogBody: broken }), now: () => 1 });
  assert.equal(pinned.ok, false);
  assert.equal(pinned.reason, "invalid_catalog_json");
  assert.ok(!JSON.stringify(pinned).includes(MARKER));
});
