import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  readSessionTurns,
  readSessionTurnsSync,
  isFreshSession,
  parseFreshness,
  isValidSessionId,
  resolveDshHome,
  defaultSessionsDir,
  readTurnsFromProjCache,
  adviceForFreshness,
  exitCodeForFreshness,
  isHumanUserMessage,
  FRESH_MAX_TURNS,
} from "../lib/prw-session-fresh.mjs";

const BIN = fileURLToPath(new URL("../bin/prw-session-fresh.mjs", import.meta.url));
const HAS_ZSTD =
  typeof zlib.zstdCompressSync === "function" &&
  typeof zlib.zstdDecompressSync === "function" &&
  typeof zlib.createZstdDecompress === "function";

const SID = "session-8c2bd265-73cf-48ce-b9e9-dd37822c18f4";
const WORKSPACE = "--C-test-workspace--";

function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-fresh-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function header() {
  return { type: "session", seq: 1, data: { id: SID } };
}

function userMsg(seq, textOrOpts = `user turn ${seq}`, opts = {}) {
  let text = textOrOpts;
  let o = opts;
  if (textOrOpts && typeof textOrOpts === "object") {
    o = textOrOpts;
    text = undefined;
  }
  const { sourceKind = "user", legacySourceKind, role = "user", content, source } = o;
  const data = { id: `m-${seq}`, role, content: content ?? [{ type: "text", text: text ?? `user turn ${seq}` }] };
  if (source !== undefined) data.source = source;
  else if (sourceKind !== null) data.source = { kind: sourceKind };
  if (legacySourceKind !== undefined) data.sourceKind = legacySourceKind;
  return { type: "user/message", seq, time: 1798700000000 + seq, data };
}

function jsonlText(events) {
  return events.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n";
}

function writePlainLog(home, events, { sid = SID, workspace = WORKSPACE, dirName = sid, fileName = "session.v4.jsonl" } = {}) {
  const dir = path.join(home, "sessions", workspace, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, fileName);
  fs.writeFileSync(file, jsonlText(events), "utf8");
  return file;
}

function writeZstdLog(home, events, { sid = SID, workspace = WORKSPACE, dirName = sid } = {}) {
  const dir = path.join(home, "sessions", workspace, dirName);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "session.v4.jsonl.zstd");
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(jsonlText(events), "utf8")));
  return file;
}

function writeCache(home, obj, fileName = `${SID}.json`) {
  const dir = path.join(home, "storages", "session_projcache", "sessions");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, fileName);
  fs.writeFileSync(file, typeof obj === "string" ? obj : JSON.stringify(obj), "utf8");
  return file;
}

function runCli(args, env = {}) {
  const base = { ...process.env };
  delete base.DSH_SESSION_ID;
  delete base.DSH_HOME;
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    env: { ...base, ...env },
  });
}

test("parseFreshness: ≤9 fresh, ≥10 not-fresh, invalid/unknown → unknown; advice/exit mapping", () => {
  assert.equal(FRESH_MAX_TURNS, 9);
  for (const n of [0, 1, 8, 9]) assert.equal(parseFreshness(n), "fresh", `turns ${n}`);
  for (const n of [10, 11, 100]) assert.equal(parseFreshness(n), "not-fresh", `turns ${n}`);
  for (const v of [null, undefined, NaN, Infinity, -1, "9", {}, [], true]) {
    assert.equal(parseFreshness(v), "unknown", `turns ${String(v)}`);
  }
  assert.equal(adviceForFreshness("fresh"), "do-not-suggest-new-session");
  assert.equal(adviceForFreshness("not-fresh"), "may-suggest-new-session");
  assert.equal(adviceForFreshness("unknown"), "do-not-loop-suggest-new-session");
  assert.equal(adviceForFreshness("bogus"), "do-not-loop-suggest-new-session");
  assert.equal(exitCodeForFreshness("fresh"), 0);
  assert.equal(exitCodeForFreshness("not-fresh"), 1);
  assert.equal(exitCodeForFreshness("unknown"), 3);
  assert.equal(exitCodeForFreshness("bogus"), 3);
});

test("isValidSessionId accepts real DSH ids and rejects traversal / separators / invalid forms", () => {
  assert.equal(isValidSessionId(SID), true);
  assert.equal(isValidSessionId("8c2bd265-73cf-48ce-b9e9-dd37822c18f4"), true);
  assert.equal(isValidSessionId("session_abc-123"), true);
  assert.equal(isValidSessionId("a".repeat(128)), true);
  assert.equal(isValidSessionId("a".repeat(129)), false);
  for (const bad of [
    "", "..", "../evil", "..\\evil", "a/b", "a\\b", "a.b", "session-..-x",
    "-leading", "_leading", "has space", "sess🙂", "a\n", null, undefined, 123, "x".repeat(200),
  ]) {
    assert.equal(isValidSessionId(bad), false, `rejects ${JSON.stringify(bad)}`);
  }
});

test("resolveDshHome: DSH_HOME is already the .dsh dir (no .dsh/.dsh); fallback USERPROFILE/.dsh", () => {
  assert.equal(
    resolveDshHome({ DSH_HOME: "/home/agent/dsh-live/home", USERPROFILE: "C:\\Users\\Administrator" }),
    "/home/agent/dsh-live/home",
  );
  assert.equal(resolveDshHome({ USERPROFILE: "C:\\Users\\Administrator" }), path.join("C:\\Users\\Administrator", ".dsh"));
  assert.equal(resolveDshHome({ DSH_HOME: "/tmp/x/.dsh" }), "/tmp/x/.dsh");
  assert.equal(resolveDshHome({ DSH_HOME: "  /tmp/x/.dsh  " }), "/tmp/x/.dsh");
  assert.equal(resolveDshHome({ DSH_HOME: "", USERPROFILE: "/home/u" }), path.join("/home/u", ".dsh"));
});

test("JSONL: counts only real human user/message turns; excludes PRW/system/agent/legacy-field injections", async (t) => {
  const home = tmpHome(t);
  const events = [
    header(),
    userMsg(2, "t1"),
    userMsg(3, "t2"),
    // PRW automatic injections (real field: data.source.kind)
    userMsg(4, "resume prompt", { sourceKind: "prw-auto-resume" }),
    userMsg(5, "watchdog prompt", { sourceKind: "prw-watchdog" }),
    userMsg(6, "[PRW 启动前 intake / go 确认门]", { sourceKind: "prw-intake-gate" }),
    // DSH system/agent context injections
    userMsg(7, "<system-reminder> injected instructions", { sourceKind: "agent-instructions" }),
    userMsg(8, "<system-reminder> runtime", { sourceKind: "runtime-context" }),
    userMsg(9, "<system-reminder> skills", { sourceKind: "skill-catalog" }),
    userMsg(10, "<system-reminder> time", { sourceKind: "time-context" }),
    userMsg(11, "Agent lead sent a message: do stuff", { sourceKind: "agent-message" }),
    userMsg(12, "scheduled prompt", { sourceKind: "schedule" }),
    userMsg(13, "goal prompt", { sourceKind: "goal" }),
    userMsg(14, "approval", { sourceKind: "user-approval" }),
    userMsg(15, "settled notice", { sourceKind: "subagent-settled" }),
    // legacy data.sourceKind only
    userMsg(16, "legacy auto", { sourceKind: null, legacySourceKind: "prw-watchdog" }),
    // system-reminder content is excluded even if marked user
    userMsg(17, "<system-reminder> fake", { sourceKind: "user" }),
    // wrong role
    userMsg(18, "assistant-looking", { sourceKind: "user", role: "assistant" }),
    // other event types
    { type: "assistant/message", seq: 19, data: { role: "assistant", content: [{ type: "text", text: "hi" }] } },
    { type: "tool/result", seq: 20, data: { content: "tool output" } },
    // real human image-only turn
    userMsg(21, { sourceKind: "user", content: [{ type: "image", url: "file://x" }] }),
    // legacy human with no source information (fallback heuristic)
    userMsg(22, "legacy plain user", { sourceKind: null }),
    // real human text turn
    userMsg(23, "t3"),
    // no source + system-reminder only → not human
    userMsg(24, "<system-reminder> only", { sourceKind: null }),
  ];
  writePlainLog(home, events);

  const res = await readSessionTurns({ sessionId: SID, dshHome: home });
  assert.equal(res.source, "session-log");
  assert.equal(res.format, "jsonl");
  assert.equal(res.turns, 5, "seq 2,3,21,22,23 are the real human turns");
  assert.equal(res.userMessageEvents, 21, "seq 2..18 plus 21..24 are user/message events");
  assert.equal(res.totalEvents, 24);
  assert.equal(parseFreshness(res.turns), "fresh");

  const syncRes = readSessionTurnsSync({ sessionId: SID, dshHome: home });
  assert.equal(syncRes.turns, 5);
  assert.equal(syncRes.source, "session-log");

  const fresh = await isFreshSession({ sessionId: SID, dshHome: home });
  assert.equal(fresh.freshness, "fresh");

  // direct helper spot checks
  assert.equal(isHumanUserMessage(userMsg(1, "hi")), true);
  assert.equal(isHumanUserMessage(userMsg(1, "hi", { sourceKind: "prw-auto-resume" })), false);
  assert.equal(isHumanUserMessage(userMsg(1, { sourceKind: "user", content: [{ type: "image", url: "x" }] })), true);
  assert.equal(isHumanUserMessage({ type: "user/message", data: { role: "user", content: "hi" } }), true);
  assert.equal(isHumanUserMessage({ type: "user/message", data: { role: "user", content: "<system-reminder>x" } }), false);
  assert.equal(isHumanUserMessage(null), false);
});

test("thresholds: 9 human turns → fresh (0), 10 → not-fresh (1), 0 real turns → fresh and ignores stale projcache", async (t) => {
  for (const [count, expected] of [[9, "fresh"], [10, "not-fresh"]]) {
    const home = tmpHome(t);
    const events = [header(), ...Array.from({ length: count }, (_, i) => userMsg(i + 2, `turn ${i + 1}`))];
    writePlainLog(home, events);
    const res = await readSessionTurns({ sessionId: SID, dshHome: home });
    assert.equal(res.source, "session-log");
    assert.equal(res.turns, count);
    assert.equal(parseFreshness(res.turns), expected);
  }

  const home0 = tmpHome(t);
  writePlainLog(home0, [
    header(),
    userMsg(2, "resume", { sourceKind: "prw-auto-resume" }),
    userMsg(3, "<system-reminder> ctx", { sourceKind: "agent-instructions" }),
    userMsg(4, "watchdog", { sourceKind: "prw-watchdog" }),
  ]);
  // Stale/wide projcache says 12, but a readable log with 0 human turns must win → 0 → fresh.
  writeCache(home0, { record: { rows: { sessionStats: { val: { turns: 12 } } } } });
  const res0 = await isFreshSession({ sessionId: SID, dshHome: home0 });
  assert.equal(res0.turns, 0);
  assert.equal(res0.source, "session-log");
  assert.equal(res0.freshness, "fresh");
});

test("reads real-layout .jsonl.zstd via node:zlib zstd (async stream + sync)", { skip: !HAS_ZSTD && "node:zlib zstd API unavailable" }, async (t) => {
  const home = tmpHome(t);
  const events = [
    header(),
    ...Array.from({ length: 9 }, (_, i) => userMsg(i + 2, `human ${i + 1}`)),
    userMsg(20, "resume", { sourceKind: "prw-auto-resume" }),
    userMsg(21, "watchdog", { sourceKind: "prw-watchdog" }),
    userMsg(22, "intake", { sourceKind: "prw-intake-gate" }),
    userMsg(23, "<system-reminder> ctx", { sourceKind: "time-context" }),
  ];
  const file = writeZstdLog(home, events);
  assert.ok(file.endsWith("session.v4.jsonl.zstd"));
  assert.ok(fs.statSync(file).size > 0);

  const res = await readSessionTurns({ sessionId: SID, dshHome: home });
  assert.equal(res.source, "session-log");
  assert.equal(res.format, "zstd");
  assert.equal(res.turns, 9);
  assert.equal(parseFreshness(res.turns), "fresh");

  const syncRes = readSessionTurnsSync({ sessionId: SID, dshHome: home });
  assert.equal(syncRes.source, "session-log");
  assert.equal(syncRes.format, "zstd");
  assert.equal(syncRes.turns, 9);
});

test("finds logs in bare-UUID session dir and legacy flat *.v4.jsonl layout", async (t) => {
  const homeBare = tmpHome(t);
  writeZstdLog(homeBare, [header(), userMsg(2), userMsg(3)], { dirName: SID.replace(/^session-/, "") });
  const resBare = await readSessionTurns({ sessionId: SID, dshHome: homeBare });
  assert.equal(resBare.source, "session-log");
  assert.equal(resBare.turns, 2);
  assert.equal(resBare.format, "zstd");

  const homeFlat = tmpHome(t);
  const dir = path.join(homeFlat, "sessions", WORKSPACE);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${SID}.v4.jsonl`), jsonlText([header(), userMsg(2)]), "utf8");
  const resFlat = await readSessionTurns({ sessionId: SID, dshHome: homeFlat });
  assert.equal(resFlat.source, "session-log");
  assert.equal(resFlat.turns, 1);

  // explicit sessionsDir pointing directly at a session directory (basename = sessionId)
  const directHome = tmpHome(t);
  const directSdir = path.join(directHome, "sessions", WORKSPACE, SID);
  fs.mkdirSync(directSdir, { recursive: true });
  fs.writeFileSync(path.join(directSdir, "session.v4.jsonl"), jsonlText([header(), userMsg(2), userMsg(3), userMsg(4)]), "utf8");
  const resDirect = await readSessionTurns({ sessionId: SID, dshHome: directHome, sessionsDir: directSdir });
  assert.equal(resDirect.source, "session-log");
  assert.equal(resDirect.turns, 3);
});

test("projcache fallback when log missing/corrupt; corrupt/missing everything → unknown without throwing", async (t) => {
  // log missing → sessionStats
  const home1 = tmpHome(t);
  writeCache(home1, { record: { rows: { sessionStats: { val: { turns: 12 } } } } });
  const res1 = await readSessionTurns({ sessionId: SID, dshHome: home1 });
  assert.equal(res1.turns, 12);
  assert.equal(res1.source, "sessionStats");
  assert.equal(res1.fallback, "projcache-after-missing-log");
  assert.equal(parseFreshness(res1.turns), "not-fresh");

  // missing log → turnBoundary fallback
  const home2 = tmpHome(t);
  writeCache(home2, { record: { rows: { turnBoundary: { val: { lastTurn: 3 } } } } });
  const res2 = await readSessionTurns({ sessionId: SID, dshHome: home2 });
  assert.equal(res2.turns, 3);
  assert.equal(res2.source, "turnBoundary");
  assert.equal(parseFreshness(res2.turns), "fresh");

  // corrupt projcache JSON + no log → unknown
  const home3 = tmpHome(t);
  writeCache(home3, "this is not json{{{");
  const res3 = await isFreshSession({ sessionId: SID, dshHome: home3 });
  assert.equal(res3.turns, null);
  assert.equal(res3.source, "no-data");
  assert.equal(res3.freshness, "unknown");
  assert.equal(adviceForFreshness(res3.freshness), "do-not-loop-suggest-new-session");

  // corrupt zstd log (not zstd bytes) + no cache → unknown, no throw
  const home4 = tmpHome(t);
  const zdir = path.join(home4, "sessions", WORKSPACE, SID);
  fs.mkdirSync(zdir, { recursive: true });
  fs.writeFileSync(path.join(zdir, "session.v4.jsonl.zstd"), Buffer.from("definitely not zstd data"));
  const res4 = await isFreshSession({ sessionId: SID, dshHome: home4 });
  assert.equal(res4.turns, null);
  assert.equal(res4.source, "log-unreadable");
  assert.equal(res4.freshness, "unknown");

  // corrupt JSONL log (only malformed lines) + no cache → unknown
  const home5 = tmpHome(t);
  const pdir = path.join(home5, "sessions", WORKSPACE, SID);
  fs.mkdirSync(pdir, { recursive: true });
  fs.writeFileSync(path.join(pdir, "session.v4.jsonl"), "{not json\n{also bad\n", "utf8");
  const res5 = await isFreshSession({ sessionId: SID, dshHome: home5 });
  assert.equal(res5.turns, null);
  assert.equal(res5.source, "log-unreadable");
  assert.equal(res5.freshness, "unknown");

  // empty file + no cache → unknown
  const home6 = tmpHome(t);
  const edir = path.join(home6, "sessions", WORKSPACE, SID);
  fs.mkdirSync(edir, { recursive: true });
  fs.writeFileSync(path.join(edir, "session.v4.jsonl"), "", "utf8");
  const res6 = await isFreshSession({ sessionId: SID, dshHome: home6 });
  assert.equal(res6.turns, null);
  assert.equal(res6.freshness, "unknown");

  // invalid sessionId: library refuses without touching disk; empty dirs are never read
  const resInvalid = await isFreshSession({ sessionId: "../escape", dshHome: home6 });
  assert.equal(resInvalid.turns, null);
  assert.equal(resInvalid.freshness, "unknown");
  assert.equal(resInvalid.source, "invalid-session-id");

  // malformed trailing line after valid events is tolerated (partial write)
  const home7 = tmpHome(t);
  writePlainLog(home7, [header(), userMsg(2), userMsg(3), "{truncated partial line"]);
  const res7 = await readSessionTurns({ sessionId: SID, dshHome: home7 });
  assert.equal(res7.source, "session-log");
  assert.equal(res7.turns, 2);
  assert.equal(res7.malformedLines, 1);

  // direct projcache reader states
  assert.equal(readTurnsFromProjCache(path.join(home1, "nope.json")).source, "missing");
  assert.equal(readTurnsFromProjCache(writeCache(tmpHome(t), "{}")).source, "no-turns-field");
  assert.equal(defaultSessionsDir("/x/.dsh"), path.join("/x/.dsh", "sessions"));
});

test("CLI --json output and exit codes 0/1/2/3/4; DSH_SESSION_ID fallback; no message content leak", { skip: !HAS_ZSTD && "node:zlib zstd API unavailable" }, async (t) => {
  const SECRET = "SECRET-MESSAGE-CONTENT-9f3a";
  const homeFresh = tmpHome(t);
  writeZstdLog(homeFresh, [
    header(),
    ...Array.from({ length: 9 }, (_, i) => userMsg(i + 2, i === 0 ? `${SECRET} hello` : `hello ${i}`)),
  ]);

  let r = runCli([SID, "--json"], { DSH_HOME: homeFresh });
  assert.equal(r.status, 0, r.stderr);
  let j = JSON.parse(r.stdout);
  assert.equal(j.sessionId, SID);
  assert.equal(j.freshness, "fresh");
  assert.equal(j.turns, 9);
  assert.equal(j.source, "session-log");
  assert.equal(j.format, "zstd");
  assert.equal(j.advice, "do-not-suggest-new-session");
  assert.equal(j.exitCode, 0);
  assert.ok(!r.stdout.includes(SECRET), "stdout must not leak message content");
  assert.ok(!r.stderr.includes(SECRET), "stderr must not leak message content");

  // 10 human turns → exit 1 not-fresh
  const homeFull = tmpHome(t);
  writeZstdLog(homeFull, [header(), ...Array.from({ length: 10 }, (_, i) => userMsg(i + 2, `turn ${i}`))]);
  r = runCli([SID, "--json"], { DSH_HOME: homeFull });
  assert.equal(r.status, 1, r.stderr);
  j = JSON.parse(r.stdout);
  assert.equal(j.freshness, "not-fresh");
  assert.equal(j.turns, 10);
  assert.equal(j.advice, "may-suggest-new-session");
  assert.equal(j.exitCode, 1);

  // unknown → exit 3
  const homeEmpty = tmpHome(t);
  r = runCli([SID, "--json"], { DSH_HOME: homeEmpty });
  assert.equal(r.status, 3, r.stderr);
  j = JSON.parse(r.stdout);
  assert.equal(j.freshness, "unknown");
  assert.equal(j.turns, null);
  assert.equal(j.source, "no-data");
  assert.equal(j.advice, "do-not-loop-suggest-new-session");
  assert.equal(j.exitCode, 3);

  // invalid sessionId / traversal → exit 4
  r = runCli(["..\\evil", "--json"], { DSH_HOME: homeEmpty });
  assert.equal(r.status, 4, r.stderr);
  j = JSON.parse(r.stdout);
  assert.equal(j.freshness, "unknown");
  assert.equal(j.source, "invalid-session-id");
  assert.equal(j.advice, "do-not-loop-suggest-new-session");
  assert.equal(j.exitCode, 4);
  r = runCli(["../evil", "--json"], { DSH_HOME: homeEmpty });
  assert.equal(r.status, 4, r.stderr);

  // usage errors → exit 2
  r = runCli([], { DSH_HOME: homeEmpty, DSH_SESSION_ID: "" });
  assert.equal(r.status, 2, r.stderr);
  r = runCli(["--json"], { DSH_HOME: homeEmpty, DSH_SESSION_ID: "" });
  assert.equal(r.status, 2, r.stderr);
  r = runCli(["--bogus"], { DSH_HOME: homeEmpty });
  assert.equal(r.status, 2, r.stderr);
  r = runCli(["--help"], { DSH_HOME: homeEmpty });
  assert.equal(r.status, 2, r.stderr);

  // sessionId omitted → read DSH_SESSION_ID env
  r = runCli(["--json"], { DSH_HOME: homeFull, DSH_SESSION_ID: SID });
  assert.equal(r.status, 1, r.stderr);
  j = JSON.parse(r.stdout);
  assert.equal(j.sessionId, SID);
  assert.equal(j.turns, 10);

  // plain (non-json) output still shows freshness/advice, no message content
  r = runCli([SID], { DSH_HOME: homeFresh });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fresh/);
  assert.match(r.stdout, /do-not-suggest-new-session/);
  assert.ok(!r.stdout.includes(SECRET));
});
