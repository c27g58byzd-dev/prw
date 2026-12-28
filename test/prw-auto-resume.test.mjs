import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isTimeoutFailure, createResumeLimiter, autoResumePrompt } from "../lib/prw-auto-resume.mjs";
import { autoAdvanceStatePath, writeAutoAdvanceEnabled } from "../lib/prw-auto-advance.mjs";

// Isolate the merged auto-advance state file (never touch the real ~/.dsh).
const ISO = fs.mkdtempSync(path.join(os.tmpdir(), "prw-auto-resume-"));
process.env.DSH_HOME = ISO;
const STATE_FILE = autoAdvanceStatePath(path.join(ISO, "prw"));

const { installAutoResume } = await import("../index.js");

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test("timeout classification catches request timeout errors only", () => {
  assert.equal(isTimeoutFailure("request timed out"), true);
  assert.equal(isTimeoutFailure({ message: "request timed out" }), true);
  assert.equal(isTimeoutFailure({ code: "ETIMEDOUT" }), true);
  assert.equal(isTimeoutFailure({ error: { message: "响应超时" } }), true);
  assert.equal(isTimeoutFailure({ message: "invalid api key" }), false);
  assert.equal(isTimeoutFailure({ status: 429, message: "rate limited" }), false);
  assert.equal(isTimeoutFailure(null), false);
});

test("resume limiter allows 3 per agent per 10 minutes then blocks; resets after window", () => {
  let t = 0;
  const lim = createResumeLimiter({ now: () => t });
  assert.equal(lim.allow("a"), true);
  assert.equal(lim.allow("a"), true);
  assert.equal(lim.allow("a"), true);
  assert.equal(lim.allow("a"), false);
  assert.equal(lim.allow("b"), true);
  t = 10 * 60 * 1000 + 1;
  assert.equal(lim.allow("a"), true);
  lim.reset("a");
  assert.equal(lim.count("a"), 0);
});

test("agent/error timeout triggers immediate followup with id/role/event shape, capped and ignores non-timeout", async () => {
  const handlers = {};
  const ctx = { on(name, fn) { handlers[name] = fn; }, effect(fn) { return fn(); } };
  installAutoResume(ctx, { stateFile: STATE_FILE });
  const calls = [];
  // R1: PRW auto-resume only serves prw-lead Agents (root or PRW child); this legacy fixture represents one.
  const agent = { id: "a", session: { header: { agentPreset: "prw-lead" } }, whenIdle: async () => {}, followup(msg) { calls.push(msg); } };
  handlers["agent/error"]({ agent, turn: 1, step: 1, error: { message: "request timed out" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 1);
  // Ops-incident regression: every plugin followup MUST carry a UUID id, role "user" and the event shape.
  assert.match(calls[0].id, UUID_V4, "followup must carry a UUID v4 id");
  assert.equal(calls[0].role, "user");
  assert.deepEqual(calls[0].source, { kind: "prw-auto-resume" });
  assert.ok(Array.isArray(calls[0].content) && calls[0].content[0].type === "text");
  assert.match(calls[0].content[0].text, /PRW 自动拉起/);
  handlers["agent/error"]({ agent, turn: 2, step: 1, error: { code: "ETIMEDOUT" } });
  await new Promise(r => setTimeout(r, 0));
  handlers["agent/error"]({ agent, turn: 3, step: 1, error: { message: "timeout" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 3);
  assert.notEqual(calls[0].id, calls[1].id, "each followup has a fresh id");
  handlers["agent/error"]({ agent, turn: 4, step: 1, error: { message: "timeout" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 3);
  handlers["agent/error"]({ agent, turn: 5, step: 1, error: { message: "invalid api key" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 3);
});

test("auto-advance OFF blocks new injections and drops a queued (not-yet-injected) continuation", async () => {
  writeAutoAdvanceEnabled(STATE_FILE, false);
  const handlers = {};
  const ctx = { on(name, fn) { handlers[name] = fn; }, effect(fn) { return fn(); } };
  installAutoResume(ctx, { stateFile: STATE_FILE });
  const calls = [];
  const agent = { id: "a2", session: { header: { agentPreset: "prw-lead" } }, whenIdle: async () => {}, followup(msg) { calls.push(msg); } };
  handlers["agent/error"]({ agent, turn: 1, step: 1, error: { message: "request timed out" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 0, "off => no injection at all");
  // Turn the switch ON, queue one followup behind a slow idle, then turn it OFF before injection.
  writeAutoAdvanceEnabled(STATE_FILE, true);
  let release;
  const slow = { id: "a3", session: { header: { agentPreset: "prw-lead" } }, whenIdle: () => new Promise(r => { release = r; }), followup(msg) { calls.push(msg); } };
  handlers["agent/error"]({ agent: slow, turn: 1, step: 1, error: { message: "request timed out" } });
  writeAutoAdvanceEnabled(STATE_FILE, false);
  release();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 0, "queued item must NOT be injected once the merged switch is off");
  writeAutoAdvanceEnabled(STATE_FILE, true);
});

test("consent gate OFF blocks auto-resume injection even when the switch is on", async () => {
  const handlers = {};
  const ctx = { on(name, fn) { handlers[name] = fn; }, effect(fn) { return fn(); } };
  installAutoResume(ctx, { stateFile: STATE_FILE, isAllowed: () => false });
  const calls = [];
  const agent = { id: "a4", session: { header: { agentPreset: "prw-lead" } }, whenIdle: async () => {}, followup(msg) { calls.push(msg); } };
  handlers["agent/error"]({ agent, turn: 1, step: 1, error: { message: "request timed out" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(calls.length, 0);
  assert.ok(autoResumePrompt("x").includes("PRW 自动拉起"));
});
