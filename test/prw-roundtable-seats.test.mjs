// Roundtable seats module tests (pure Node; temp task dirs; no network, no real GUI).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_SEATS, DEFAULT_SEAT_IDS, ROUNDTABLE_HOST, SEAT_KINDS, SEATS_SCHEMA_VERSION, MAX_CUSTOM_SEATS,
  NAME_MAX, ANGLE_MAX, PROMPT_MAX, SEAT_KINDS as KINDS, validateSeatFields, derivePrompt, emptySeatsConfig,
  readSeatsConfig, writeSeatsConfigAtomic, applySeatAction, readRoundtableLog, seatsView,
  roundtableDir, seatsFilePath, roundtableLogPath, SEATS_CORRUPT_ERROR,
} from "../lib/prw-roundtable-seats.mjs";

const tmpTask = () => fs.mkdtempSync(path.join(os.tmpdir(), "prw-rt-seats-"));
const OLD_TERMS = /红蓝|蓝方|红方|蓝红|蓝\/红|红\/蓝|蓝、红/;
const expectCode = (fn, code, status) => {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, "expected an error with code " + code);
  assert.equal(err.code, code); assert.equal(err.expose, true);
  if (status) assert.equal(err.statusCode, status);
  return err;
};

test("defaults: exactly 6 frozen seats in order, Lead hosts but is not a seat, no old seat names", () => {
  assert.equal(DEFAULT_SEATS.length, 6);
  assert.deepEqual(DEFAULT_SEATS.map((s) => s.id), ["proposal", "safety", "user", "challenge", "split", "cost"]);
  assert.deepEqual(DEFAULT_SEATS.map((s) => s.name), ["Proposal seat", "Safety", "User perspective", "Challenge seat", "Task-split seat", "Cost"], "Host default seats are English canonical");
  assert.deepEqual([...DEFAULT_SEAT_IDS], DEFAULT_SEATS.map((s) => s.id));
  assert.equal(Object.isFrozen(DEFAULT_SEATS), true);
  for (const s of DEFAULT_SEATS) {
    assert.equal(Object.isFrozen(s), true);
    assert.ok(s.angle && s.desc && s.prompt, s.id + " has angle/desc/prompt");
    assert.ok(!OLD_TERMS.test(s.name + s.angle + s.desc + s.prompt), s.id + " carries no old seat name");
  }
  assert.equal(ROUNDTABLE_HOST.name, "Lead"); assert.equal(ROUNDTABLE_HOST.role, "Host");
  assert.ok(ROUNDTABLE_HOST.note.includes("does not draft for the Proposal seat") && ROUNDTABLE_HOST.note.includes("does not hunt for objections"));
  assert.ok(!DEFAULT_SEATS.some((s) => s.name === "主持人" || s.id === "host"));
  assert.equal(SEATS_SCHEMA_VERSION, 1);
  assert.deepEqual([...SEAT_KINDS], ["proposal", "objection", "response", "revision", "note", "cost_question", "cost_response", "minimal_evidence"]);
  assert.equal(MAX_CUSTOM_SEATS, 12); assert.equal(NAME_MAX, 30); assert.equal(ANGLE_MAX, 80); assert.equal(PROMPT_MAX, 600);
  // cost last with 压轴/最小可实现动作审查
  const cost = DEFAULT_SEATS.find((s) => s.id === "cost");
  assert.ok(cost, "cost seat exists");
  assert.equal(cost.id, "cost");
  assert.ok(cost.desc.includes("Final review") && cost.desc.includes("minimal achievable action"), "cost desc is English canonical (final review / minimal achievable action)");
  assert.ok(cost.prompt.includes("Last (after other seats speak)") && cost.prompt.includes("no further reduction"), "cost prompt is English canonical (last / no further reduction)");
});

test("validateSeatFields: required fields, lengths, control chars, prompt optional (newline allowed), unknown fields ignored", () => {
  assert.equal(validateSeatFields({ name: " 法务 ", angle: " 合规 ", prompt: "a\r\nb" }).ok, true);
  assert.deepEqual(validateSeatFields({ name: " 法务 ", angle: " 合规 ", prompt: "a\r\nb", enabled: false, id: "custom-00000000", extra: "x" }).value, { name: "法务", angle: "合规", prompt: "a\nb" });
  for (const bad of [{}, { name: " ", angle: "x" }, { name: "x", angle: " " }, { name: "x" }, { angle: "y" }, { name: 5, angle: "y" }, { name: "x", angle: null }]) {
    const r = validateSeatFields(bad); assert.equal(r.ok, false); assert.ok(r.errors.length >= 1);
  }
  assert.equal(validateSeatFields({ name: "x".repeat(30), angle: "y".repeat(80), prompt: "z".repeat(600) }).ok, true);
  assert.equal(validateSeatFields({ name: "x".repeat(31), angle: "y" }).ok, false);
  assert.equal(validateSeatFields({ name: "x", angle: "y".repeat(81) }).ok, false);
  assert.equal(validateSeatFields({ name: "x", angle: "y", prompt: "z".repeat(601) }).ok, false);
  assert.equal(validateSeatFields({ name: "法\u0000务", angle: "y" }).ok, false);
  assert.equal(validateSeatFields({ name: "法\n务", angle: "y" }).ok, false);
  assert.equal(validateSeatFields({ name: "法务", angle: "合\u001f规" }).ok, false);
  assert.equal(validateSeatFields({ name: "法务", angle: "合规", prompt: "a\u0000b" }).ok, false);
  assert.equal(validateSeatFields({ name: "法务", angle: "合规", prompt: "a\nb\tc" }).ok, false, "tab is rejected in prompt (only newline allowed)");
  assert.equal(validateSeatFields({ name: "法务", angle: "合规", prompt: "a\nb" }).ok, true);
  assert.equal(validateSeatFields(null).ok, false);
  assert.equal(derivePrompt("法务", "合规"), "From this seat's perspective (法务: 合规), raise evidence-backed opinions; do not trade off other seats; do not replace any default seat's duties; submit non-reducible evidence as required by the Cost seat.");
});

test("applySeatAction: add/toggle/remove only; ids, derived prompt, revision; update/unknown rejected; defaults immutable", () => {
  const c0 = emptySeatsConfig();
  const c1 = applySeatAction(c0, { action: "add", name: " 法务 ", angle: " 合规 ", prompt: "", extra: "ignored" }, { now: "T1" });
  assert.equal(c1.revision, 1); assert.equal(c1.updatedAt, "T1");
  assert.equal(c1.custom.length, 1);
  const rec = c1.custom[0];
  assert.match(rec.id, /^custom-[0-9a-f]{8}$/);
  assert.equal(rec.name, "法务"); assert.equal(rec.angle, "合规"); assert.equal(rec.enabled, true);
  assert.equal(rec.prompt, derivePrompt("法务", "合规"));
  assert.ok(rec.prompt.includes("do not trade off other seats") && rec.prompt.includes("non-reducible evidence as required by the Cost seat"), "custom default prompt carries own-perspective + minimal-evidence duty (English canonical)");
  assert.equal(rec.createdAt, "T1"); assert.equal(rec.updatedAt, "T1");
  assert.deepEqual(Object.keys(c1).sort(), ["custom", "revision", "schemaVersion", "updatedAt"]);
  // prompt provided is kept verbatim (trimmed)
  const c2 = applySeatAction(c1, { action: "add", name: "运维", angle: "可运维性", prompt: " 关注部署与回滚 " }, { now: "T2" });
  assert.equal(c2.custom[1].prompt, "关注部署与回滚"); assert.equal(c2.revision, 2);
  assert.notEqual(c2.custom[0].id, c2.custom[1].id);
  // toggle
  const off = applySeatAction(c2, { action: "toggle", seatId: c2.custom[0].id, enabled: false }, { now: "T3" });
  assert.equal(off.custom[0].enabled, false); assert.equal(off.revision, 3);
  assert.equal(applySeatAction(off, { action: "toggle", seatId: off.custom[0].id, enabled: true }).custom[0].enabled, true);
  expectCode(() => applySeatAction(c2, { action: "toggle", seatId: c2.custom[0].id, enabled: "yes" }), "roundtable_seat_invalid", 400);
  // remove
  const rm = applySeatAction(c2, { action: "remove", seatId: c2.custom[1].id }, { now: "T4" });
  assert.deepEqual(rm.custom.map((c) => c.name), ["法务"]); assert.equal(rm.revision, 3);
  // default seats: never removable/toggleable/updatable
  for (const id of DEFAULT_SEAT_IDS) {
    expectCode(() => applySeatAction(c2, { action: "toggle", seatId: id, enabled: false }), "roundtable_seat_fixed", 400);
    expectCode(() => applySeatAction(c2, { action: "remove", seatId: id }), "roundtable_seat_fixed", 400);
    expectCode(() => applySeatAction(c2, { action: "update", seatId: id, name: "改名" }), "roundtable_seat_action_invalid", 400);
    expectCode(() => applySeatAction(c2, { action: "add", name: DEFAULT_SEATS.find((s) => s.id === id).name, angle: "x" }), "roundtable_seat_name_taken", 409);
  }
  expectCode(() => applySeatAction(c2, { action: "update", seatId: c2.custom[0].id, name: "x" }), "roundtable_seat_action_invalid", 400);
  expectCode(() => applySeatAction(c2, { action: "rename", seatId: c2.custom[0].id }), "roundtable_seat_action_invalid", 400);
  expectCode(() => applySeatAction(c2, {}), "roundtable_seat_action_invalid", 400);
  expectCode(() => applySeatAction(c2, { action: "toggle", seatId: "custom-deadbeef", enabled: true }), "roundtable_seat_not_found", 404);
  expectCode(() => applySeatAction(c2, { action: "remove", seatId: "custom-deadbeef" }), "roundtable_seat_not_found", 404);
  expectCode(() => applySeatAction(c2, { action: "remove" }), "roundtable_seat_invalid", 400, "empty seatId is rejected");
  expectCode(() => applySeatAction(c2, { action: "toggle", seatId: "", enabled: true }), "roundtable_seat_invalid", 400);
  // duplicate names: existing custom (case-insensitive), even when disabled; reserved host names
  const c3 = applySeatAction(off, { action: "add", name: "OPS", angle: "a" });
  expectCode(() => applySeatAction(c3, { action: "add", name: "ops", angle: "b" }), "roundtable_seat_name_taken", 409);
  expectCode(() => applySeatAction(c3, { action: "add", name: "法务", angle: "b" }), "roundtable_seat_name_taken", 409);
  expectCode(() => applySeatAction(c3, { action: "add", name: "主持人", angle: "b" }), "roundtable_seat_name_taken", 409);
  expectCode(() => applySeatAction(c3, { action: "add", name: " lead ", angle: "b" }), "roundtable_seat_name_taken", 409);
  expectCode(() => applySeatAction(c3, { action: "add", name: "", angle: "b" }), "roundtable_seat_invalid", 400);
  // limit: 12 custom seats max
  let c = emptySeatsConfig();
  for (let i = 0; i < MAX_CUSTOM_SEATS; i++) c = applySeatAction(c, { action: "add", name: "席" + i, angle: "角度" + i });
  assert.equal(c.custom.length, 12);
  expectCode(() => applySeatAction(c, { action: "add", name: "第13席", angle: "x" }), "roundtable_seats_limit", 409);
  // removing one frees a slot
  const cAfter = applySeatAction(c, { action: "remove", seatId: c.custom[0].id });
  assert.equal(applySeatAction(cAfter, { action: "add", name: "第13席", angle: "x" }).custom.length, 12);
});

test("seats config persistence: missing => defaults; atomic write round-trips; no temp files; corrupt file fails safe to defaults", () => {
  const dir = tmpTask();
  const miss = readSeatsConfig(dir);
  assert.equal(miss.status, "missing"); assert.equal(miss.config.custom.length, 0); assert.equal(miss.error, null);
  const c1 = applySeatAction(miss.config, { action: "add", name: "法务", angle: "合规" }, { now: "T1" });
  writeSeatsConfigAtomic(dir, c1);
  const files = fs.readdirSync(roundtableDir(dir));
  assert.deepEqual(files, ["seats.json"], "only seats.json remains (temp file renamed away)");
  const read1 = readSeatsConfig(dir);
  assert.equal(read1.status, "ok"); assert.deepEqual(read1.config, c1);
  assert.equal(JSON.parse(fs.readFileSync(seatsFilePath(dir), "utf8")).custom[0].name, "法务");
  // corrupt variants all fail safe (status corrupt, defaults only, never throws, error is a fixed Chinese message w/o raw content)
  const corrupt = [
    "{not json", "[]", "null", JSON.stringify({ schemaVersion: 2, revision: 1, custom: [] }),
    JSON.stringify({ schemaVersion: 1, revision: 0, custom: [] }), JSON.stringify({ schemaVersion: 1, revision: 1 }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: {} }), JSON.stringify({ schemaVersion: 1, revision: 1, custom: [null] }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: [{ id: "custom-1", name: "a", angle: "b", prompt: "", enabled: true }] }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: [{ id: "custom-11111111", name: "Safety", angle: "b", prompt: "", enabled: true }] }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: [{ id: "custom-11111111", name: "a", angle: "b", prompt: "", enabled: "yes" }] }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: [{ id: "custom-11111111", name: "a", angle: "b", prompt: "", enabled: true }, { id: "custom-11111111", name: "c", angle: "d", prompt: "", enabled: true }] }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: [{ id: "custom-11111111", name: "a\u0000", angle: "b", prompt: "", enabled: true }] }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: [{ id: "custom-11111111", name: "a", angle: "b", prompt: "", enabled: true, createdAt: "x".repeat(41) }] }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: Array.from({ length: MAX_CUSTOM_SEATS + 1 }, (_, i) => ({ id: "custom-" + String(i + 1).padStart(8, "0"), name: "s" + i, angle: "a", prompt: "", enabled: true })) }),
    JSON.stringify({ schemaVersion: 1, revision: 1, custom: [{ id: "custom-11111111", name: "a", angle: "b", prompt: "", enabled: true }, { id: "custom-22222222", name: "A", angle: "c", prompt: "", enabled: true }] }),
  ];
  for (const raw of corrupt) {
    fs.writeFileSync(seatsFilePath(dir), raw, "utf8");
    const r = readSeatsConfig(dir);
    assert.equal(r.status, "corrupt", raw.slice(0, 60));
    assert.equal(r.config.custom.length, 0);
    assert.equal(r.error, SEATS_CORRUPT_ERROR);
    assert.ok(!r.error.includes("not json"), "error carries no raw file content");
    const v = seatsView({ taskDir: dir, id: "demo", rootKey: "root", writable: true });
    assert.equal(v.status, "corrupt"); assert.equal(v.seats.length, 6); assert.ok(v.seats.every((s) => s.kind === "default" && s.fixed === true));
    assert.equal(v.seats.some((s) => s.kind === "custom"), false);
  }
  // writable false is reflected
  fs.writeFileSync(seatsFilePath(dir), JSON.stringify(c1), "utf8");
  assert.equal(seatsView({ taskDir: dir, id: "demo", rootKey: "root", writable: false }).writable, false);
});

const seatsLog = (records, over = {}) => ({
  schemaVersion: 1,
  current: { round: 2, status: "open", seats: [...DEFAULT_SEAT_IDS, "custom-11111111"], records, ...(over.current || {}) },
  frozenRounds: over.frozenRounds || [{ round: 1, frozenAt: "2026-12-29T12:00:00+08:00", planFile: "PLAN-FROZEN.md", participants: [...DEFAULT_SEAT_IDS], noNewObjections: true, costQuestionsClosed: true, minimalEvidenceComplete: true }],
  ...(over.top || {}),
});
const writeLog = (dir, obj) => { fs.mkdirSync(roundtableDir(dir), { recursive: true }); fs.writeFileSync(roundtableLogPath(dir), typeof obj === "string" ? obj : JSON.stringify(obj), "utf8"); };

test("readRoundtableLog: missing/ok/corrupt, kind normalization, trimming, snapshot membership, missing-default warnings (never fabricated)", () => {
  const dir = tmpTask();
  const miss = readRoundtableLog(dir);
  assert.equal(miss.status, "missing"); assert.equal(miss.current, null); assert.deepEqual(miss.frozenRounds, []);
  const good = seatsLog([
    { seatId: "proposal", kind: "proposal", summary: "方案 v1", evidence: "PLAN.md", at: "T1" },
    { seatId: "custom-11111111", kind: "weird-kind", summary: "自定义意见", extra: "ignored" },
    { seatId: "challenge", summary: "x".repeat(600), evidence: "e".repeat(400), at: "t".repeat(60) },
  ]);
  writeLog(dir, good);
  const ok = readRoundtableLog(dir);
  assert.equal(ok.status, "ok"); assert.equal(ok.current.round, 2); assert.equal(ok.current.status, "open");
  assert.deepEqual(ok.current.seats, [...DEFAULT_SEAT_IDS, "custom-11111111"]);
  assert.equal(ok.current.records.length, 3); assert.equal(ok.current.records[1].kind, "note");
  assert.equal(ok.current.records[2].summary.length, 500); assert.equal(ok.current.records[2].evidence.length, 300); assert.equal(ok.current.records[2].at.length, 40);
  assert.equal(ok.current.records[0].kind, "proposal"); assert.deepEqual(ok.warnings, []); assert.deepEqual(ok.missingDefaultSeats, []);
  assert.equal(ok.frozenRounds[0].planFile, "PLAN-FROZEN.md"); assert.equal(ok.frozenRounds[0].noNewObjections, true);
  assert.equal(ok.frozenRounds[0].costQuestionsClosed, true, "reader keeps costQuestionsClosed");
  assert.equal(ok.frozenRounds[0].minimalEvidenceComplete, true, "reader keeps minimalEvidenceComplete");
  const viewOk = seatsView({ taskDir: dir, id: "demo", rootKey: "root" });
  assert.equal(viewOk.roundtable.frozenRounds[0].costQuestionsClosed, true, "seatsView exposes costQuestionsClosed");
  assert.equal(viewOk.roundtable.frozenRounds[0].minimalEvidenceComplete, true, "seatsView exposes minimalEvidenceComplete");
  // valid snapshot missing some default ids => ok + warnings (no fabrication)
  writeLog(dir, seatsLog([], { current: { seats: ["proposal", "safety", "cost", "user", "split", "custom-11111111"] }, frozenRounds: [{ round: 1, participants: ["proposal", "safety", "cost", "user", "split", "custom-22222222"] }] }));
  const warn = readRoundtableLog(dir);
  assert.equal(warn.status, "ok"); assert.deepEqual(warn.missingDefaultSeats, ["challenge"]);
  assert.ok(warn.warnings.includes("missing_default_seats:2:challenge")); assert.equal(warn.current.seats.includes("challenge"), false, "not fabricated");
  assert.equal(warn.frozenRounds[0].costQuestionsClosed, false, "missing flag normalizes to false");
  assert.equal(warn.frozenRounds[0].minimalEvidenceComplete, false, "missing flag normalizes to false");
  // record seat outside snapshot => corrupt
  const badCases = [
    "{oops", "[]", JSON.stringify({ schemaVersion: 2, current: null }),
    JSON.stringify(seatsLog([], { current: { round: 0 } })), JSON.stringify(seatsLog([], { current: { status: "done" } })),
    JSON.stringify(seatsLog([], { current: { seats: ["proposal", "safety", "cost", "user", "challenge"] } })), // length < 6
    JSON.stringify(seatsLog([], { current: { seats: [...DEFAULT_SEAT_IDS, "custom-11111111", "x".repeat(65)] } })),
    JSON.stringify(seatsLog([], { current: { seats: [...DEFAULT_SEAT_IDS, "proposal"] } })), // duplicate
    JSON.stringify(seatsLog([], { current: { seats: [...DEFAULT_SEAT_IDS, 5] } })),
    JSON.stringify(seatsLog([{ seatId: "safety", kind: "note", summary: "not in snapshot" }], { current: { seats: [...DEFAULT_SEAT_IDS.filter((x) => x !== "safety"), "custom-11111111", "custom-22222222"] } })),
    JSON.stringify(seatsLog([{ seatId: "proposal", kind: "note", summary: "" }])),
    JSON.stringify(seatsLog([{ seatId: "proposal", kind: "note" }])),
    JSON.stringify(seatsLog([null])), JSON.stringify(seatsLog("nope")),
    JSON.stringify(seatsLog([], { frozenRounds: "nope" })),
    JSON.stringify(seatsLog([], { frozenRounds: [{ round: 1, participants: ["proposal"] }] })),
    JSON.stringify(seatsLog([], { frozenRounds: [{ round: 1, participants: [...DEFAULT_SEAT_IDS, "proposal"] }] })),
    JSON.stringify(seatsLog([], { frozenRounds: [{ round: 0, participants: [...DEFAULT_SEAT_IDS] }] })),
    JSON.stringify(seatsLog([], { frozenRounds: [{ round: 1, participants: [...DEFAULT_SEAT_IDS], planFile: 7 }] })),
    JSON.stringify({ schemaVersion: 1, current: null, frozenRounds: [] , huge: "x".repeat(512 * 1024 + 10) }),
  ];
  for (const raw of badCases) {
    writeLog(dir, raw);
    const r = readRoundtableLog(dir);
    assert.equal(r.status, "corrupt", "case: " + String(raw).slice(0, 80));
    assert.equal(r.current, null); assert.deepEqual(r.frozenRounds, []);
  }
  // large valid log: records trimmed to last 200, frozen rounds to last 20; view returns last 60 / last 5
  const manyRecords = Array.from({ length: 230 }, (_, i) => ({ seatId: "proposal", kind: "note", summary: "r" + i }));
  const manyFrozen = Array.from({ length: 25 }, (_, i) => ({ round: i + 1, participants: [...DEFAULT_SEAT_IDS] }));
  writeLog(dir, seatsLog(manyRecords, { frozenRounds: manyFrozen }));
  const big = readRoundtableLog(dir);
  assert.equal(big.status, "ok"); assert.equal(big.current.records.length, 200); assert.equal(big.current.records[0].summary, "r30"); assert.equal(big.current.records[199].summary, "r229");
  assert.equal(big.frozenRounds.length, 20); assert.equal(big.frozenRounds[0].round, 6); assert.equal(big.frozenRounds[19].round, 25);
  const v = seatsView({ taskDir: dir, id: "demo", rootKey: "root", writable: true });
  assert.equal(v.roundtable.current.records.length, 60); assert.equal(v.roundtable.current.records[0].summary, "r170");
  assert.equal(v.roundtable.frozenRounds.length, 5); assert.equal(v.roundtable.frozenRounds[0].round, 21);
  // unknown top-level/extra fields are ignored
  writeLog(dir, { ...seatsLog([{ seatId: "proposal", kind: "note", summary: "ok" }]), extra: 1, version: "x" });
  assert.equal(readRoundtableLog(dir).status, "ok");
});

test("next-round effect: editing seats.json never changes the current round snapshot/records; only next-round active seats change", () => {
  const dir = tmpTask();
  let cfg = emptySeatsConfig();
  cfg = applySeatAction(cfg, { action: "add", name: "法务", angle: "合规" }, { now: "T1" });
  const legalId = cfg.custom[0].id;
  writeSeatsConfigAtomic(dir, cfg);
  const seatsWithCustomBeforeCost = ["proposal", "safety", "user", "challenge", "split", legalId, "cost"];
  writeLog(dir, seatsLog([{ seatId: legalId, kind: "note", summary: "法务意见" }, { seatId: "proposal", kind: "proposal", summary: "方案" }], { current: { seats: seatsWithCustomBeforeCost } }));
  const before = seatsView({ taskDir: dir, id: "demo", rootKey: "root", writable: true });
  assert.deepEqual(before.activeSeatIds, seatsWithCustomBeforeCost);
  assert.deepEqual(before.roundtable.current.seats, seatsWithCustomBeforeCost);
  const recordsBefore = JSON.stringify(before.roundtable.current.records);
  // disable the custom seat, add another: next-round list changes; current round snapshot/records stay untouched
  cfg = applySeatAction(cfg, { action: "toggle", seatId: legalId, enabled: false }, { now: "T2" });
  cfg = applySeatAction(cfg, { action: "add", name: "运维", angle: "可运维性" }, { now: "T3" });
  writeSeatsConfigAtomic(dir, cfg);
  const after = seatsView({ taskDir: dir, id: "demo", rootKey: "root", writable: true });
  assert.deepEqual(after.activeSeatIds, ["proposal", "safety", "user", "challenge", "split", cfg.custom[1].id, "cost"], "next round uses the new enabled set (custom before cost)");
  assert.deepEqual(after.roundtable.current.seats, before.roundtable.current.seats, "current round snapshot unchanged");
  assert.equal(JSON.stringify(after.roundtable.current.records), recordsBefore, "current round records unchanged");
  assert.equal(after.roundtable.current.status, "open");
  // removing the custom seat also leaves the open round snapshot intact (old id remains visible as an id)
  cfg = applySeatAction(cfg, { action: "remove", seatId: legalId }, { now: "T4" });
  writeSeatsConfigAtomic(dir, cfg);
  const removed = seatsView({ taskDir: dir, id: "demo", rootKey: "root", writable: true });
  assert.deepEqual(removed.roundtable.current.seats, seatsWithCustomBeforeCost);
  assert.equal(removed.seats.some((s) => s.id === legalId), false);
});
