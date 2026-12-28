import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyAgentError, buildAutoFeedbackPayload, renderAutoFeedbackBody, buildEnvironment, safeLogRow,
  ERROR_CLASSES, AUTO_FEEDBACK_LABEL, GITHUB_REPO, isManualSubmissionId, projectAlias, loadOrCreateSalt,
} from "../lib/prw-auto-feedback.mjs";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";

const SALT = "a".repeat(64);
const UUID1 = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";
const PRIVATE = "UNIQUE_PRIVATE_MARKER_9f3a";
const ENV_RAW = { pluginVersion: "0.3.0", dshVersion: "0.3.0-rc.4", node: "24.22.1", electron: "37.1.0", platform: "win32", arch: "x64", profile: "desktop", userAgent: `UA ${PRIVATE}`, language: "zh-CN" };
const STATUS = { title: `Project ${PRIVATE}`, stage: "build", percent: 50, freePrw: false, blockers: ["x"], current: `step ${PRIVATE}`, next: `next ${PRIVATE}` };
const LOGS = [
  { ts: "2026-12-28T10:00:00+08:00", actor: "Lead", type: "issue", message: `log message ${PRIVATE}`, evidence: `evidence/${PRIVATE}.md`, data: { secret: PRIVATE } },
  { ts: "bad-ts", actor: "someone", type: "nope", message: "[PRIVATE]" },
];

test("classifyAgentError reads only status/code/name/type (+ timeout boolean) and never emits raw text", () => {
  const cases = [
    [{ message: "request timed out" }, "timeout", null],
    [{ status: 401, message: PRIVATE }, "auth", 401],
    [{ statusCode: 403 }, "auth", 403],
    [{ status: 429 }, "rate_limit", 429],
    [{ status: 400 }, "invalid_request", 400],
    [{ status: 422 }, "invalid_request", 422],
    [{ status: 503 }, "server", 503],
    [{ code: "ECONNRESET" }, "network", null],
    [{ name: "AbortError", message: "aborted" }, "aborted", null],
    [{ name: "Error", message: PRIVATE }, "unknown", null],
    [{ code: "tool_execution_error", message: PRIVATE }, "unknown", null],
    [null, "unknown", null],
  ];
  for (const [err, cls, status] of cases) {
    const m = classifyAgentError(err);
    assert.equal(m.errorClass, cls, JSON.stringify(err));
    assert.equal(m.httpStatus, status);
    assert.ok(ERROR_CLASSES.includes(m.errorClass));
    assert.ok(!JSON.stringify(m).includes(PRIVATE));
  }
  assert.equal(classifyAgentError({ name: "ToolBatchExecutionError", cause: { message: PRIVATE } }).toolError, true);
  // The real agent/error payload is ToolBatchExecutionError.cause (inner error), so classification cannot rely on the wrapper name.
  const inner = classifyAgentError({ name: "Error", message: PRIVATE });
  assert.equal(inner.errorClass, "unknown"); assert.equal(inner.toolError, false);
  for (const e of [{ message: PRIVATE }]) assert.ok(!JSON.stringify(classifyAgentError(e)).includes(PRIVATE));
  assert.deepEqual(ERROR_CLASSES.slice(-1), ["host_error"]);
});

test("environment is a scalar whitelist: no userAgent/language, profile -> profileKind, versions normalized", () => {
  const env = buildEnvironment(ENV_RAW);
  assert.deepEqual(Object.keys(env).sort(), ["arch", "dshVersion", "electron", "node", "platform", "pluginVersion", "profileKind"].sort());
  assert.equal(env.node, "24.22"); assert.equal(env.electron, "37.1"); assert.equal(env.profileKind, "desktop");
  assert.ok(!JSON.stringify(env).includes(PRIVATE)); assert.ok(!("userAgent" in env)); assert.ok(!("profile" in env));
  assert.equal(buildEnvironment({ platform: "weird", arch: PRIVATE, node: PRIVATE, profile: PRIVATE }).profileKind, "unknown");
  const row = safeLogRow(LOGS[0]);
  assert.deepEqual(row, { ts: "2026-12-28T10:00:00", actor: "lead", type: "issue", message: "[自由文本未上传]", evidence: "[未上传]", data: "[未上传]" });
  // strict ts: arbitrary suffix after the seconds must never be forwarded; only the canonical 19-char prefix is kept
  assert.equal(safeLogRow({ ts: "2026-12-28T10:00:00LEAK_ME" }).ts, "unknown");
  assert.equal(safeLogRow({ ts: "2026-12-28T10:00:00.123+08:00" }).ts, "2026-12-28T10:00:00");
  assert.equal(safeLogRow({ ts: "2026-12-28T10:00:00PRIVATE_SUFFIX_9f3a" }).ts, "unknown");
  assert.ok(!JSON.stringify(row).includes(PRIVATE));
  assert.equal(safeLogRow(LOGS[1]).ts, "unknown"); assert.equal(safeLogRow(LOGS[1]).actor, "other"); assert.equal(safeLogRow(LOGS[1]).type, "other");
});

test("auto DTO: exact top-level/meta/project keys, private markers never emitted, fingerprint stable and message-independent", () => {
  const event = { module: "agent-error", kind: "agent-error", error: { status: 503, message: PRIVATE, stack: `stack ${PRIVATE}` } };
  const ctx = { environment: ENV_RAW, salt: SALT, projectId: "proj-secret-123", status: STATUS, logs: LOGS };
  const dto = buildAutoFeedbackPayload(event, ctx);
  assert.deepEqual(Object.keys(dto).sort(), ["environment", "fingerprint", "kind", "logs", "meta", "module", "project", "schema", "title"].sort());
  assert.deepEqual(Object.keys(dto.meta).sort(), ["errorClass", "httpStatus", "toolError"]);
  assert.deepEqual(dto.meta, { errorClass: "server", httpStatus: 503, toolError: false });
  assert.match(dto.fingerprint, /^[0-9a-f]{16}$/);
  assert.ok(dto.title.includes(dto.fingerprint)); assert.ok(dto.title.includes("自动反馈"));
  assert.deepEqual(Object.keys(dto.project).sort(), ["blockerCount", "done", "freePrw", "percent", "projectAlias", "stageOk", "updatedDate"].sort());
  assert.equal(dto.project.stageOk, true); assert.equal(dto.project.blockerCount, 1); assert.equal(dto.project.projectAlias, projectAlias(SALT, "proj-secret-123"));
  assert.equal(dto.logs.length, 2);
  const all = JSON.stringify(dto) + "\n" + renderAutoFeedbackBody(dto);
  for (const secret of [PRIVATE, "proj-secret-123", "Project ", "step ", "next ", "userAgent", "zh-CN", "UA "]) assert.ok(!all.includes(secret), `must not leak ${secret}`);
  assert.ok(all.includes(AUTO_FEEDBACK_LABEL)); assert.ok(renderAutoFeedbackBody(dto).startsWith("# 自动反馈"));
  assert.ok(all.includes("## 当前项目进度摘要") && all.includes("## 最近项目日志") && all.includes("## 环境"));
  // message/stack content does not influence the fingerprint; different class/project does.
  const other1 = buildAutoFeedbackPayload({ module: "agent-error", kind: "agent-error", error: { status: 503, message: "totally different text" } }, ctx);
  assert.equal(other1.fingerprint, dto.fingerprint);
  assert.notEqual(buildAutoFeedbackPayload({ module: "agent-error", kind: "agent-error", error: { status: 500 } }, ctx).fingerprint, dto.fingerprint);
  assert.notEqual(buildAutoFeedbackPayload(event, { ...ctx, projectId: "other-proj" }).fingerprint, dto.fingerprint);
  // unknown/meta-injection keys never survive.
  const dirty = buildAutoFeedbackPayload({ ...event, meta: { secret: PRIVATE }, extra: PRIVATE, logs: [{ message: PRIVATE }] }, { ...ctx, environment: { ...ENV_RAW, [PRIVATE]: PRIVATE } });
  assert.ok(!JSON.stringify(dirty).includes(PRIVATE));
  // unbound project: fixed placeholder in the rendered body, logs/project null.
  const unbound = buildAutoFeedbackPayload({ module: "host-route", kind: "host-error", hostErrorName: "TypeError" }, { environment: ENV_RAW });
  assert.equal(unbound.project, null); assert.equal(unbound.logs, null); assert.equal(unbound.meta.errorClass, "host_error");
  const body = renderAutoFeedbackBody(unbound);
  assert.ok(body.includes("未绑定项目：项目进度摘要不可用")); assert.ok(body.includes("无匹配日志，0 条")); assert.ok(body.includes('"bound": false'));
  assert.ok(!body.includes("TypeError"), "internal error names never leave the machine");
  // logs are capped at 20
  const many = Array.from({ length: 30 }, (_, i) => ({ ts: "2026-12-28T10:00:00+08:00", actor: "pm", type: "task", message: `m${i}` }));
  assert.equal(buildAutoFeedbackPayload(event, { ...ctx, logs: many }).logs.length, 20);
});

test("manual DTO: unique random submissionId identity (not text hash), 24h same-project different manual are distinct, same submissionId collapses", () => {
  const manual = { type: "bug", title: `Title ${PRIVATE}`, description: `Desc ${PRIVATE}`, steps: "s", expected: "e", contact: "c" };
  const a = buildAutoFeedbackPayload({ module: "manual", kind: "manual", submissionId: UUID1 }, { environment: ENV_RAW, salt: SALT, projectId: "demo", status: STATUS, logs: LOGS, manual, submissionId: UUID1 });
  const b = buildAutoFeedbackPayload({ module: "manual", kind: "manual", submissionId: UUID2 }, { environment: ENV_RAW, salt: SALT, projectId: "demo", status: STATUS, logs: LOGS, manual: { ...manual, title: "Another", description: "Other" }, submissionId: UUID2 });
  const a2 = buildAutoFeedbackPayload({ module: "manual", kind: "manual", submissionId: UUID1 }, { environment: ENV_RAW, salt: SALT, projectId: "demo", status: STATUS, logs: LOGS, manual: { ...manual, description: "edited before send" }, submissionId: UUID1 });
  assert.notEqual(a.fingerprint, b.fingerprint, "two different manual submissions never share a fingerprint");
  assert.equal(a.fingerprint, a2.fingerprint, "same submissionId stays the same identity");
  assert.deepEqual(Object.keys(a).sort(), ["environment", "fingerprint", "kind", "logs", "manual", "meta", "module", "project", "schema", "title"].sort());
  assert.ok(a.title.includes(a.fingerprint) && !a.title.includes("Title"));
  assert.equal(a.manual.description, `Desc ${PRIVATE}`, "user-supplied manual content is intentionally included only in manual DTO");
  assert.throws(() => buildAutoFeedbackPayload({ module: "manual", kind: "manual" }, { environment: ENV_RAW, salt: SALT, projectId: "demo" }), /submissionId/);
  assert.equal(isManualSubmissionId("not-a-uuid"), false); assert.equal(isManualSubmissionId(UUID1), true);
  // invalid event shape is rejected (exposed error)
  assert.throws(() => buildAutoFeedbackPayload({ module: "nope", kind: "timeout" }, {}), /invalid auto-feedback event/);
});

test("salt helper creates a persistent 64-hex local salt (never sent) and reuses it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-salt-"));
  const f = path.join(dir, "feedback-salt");
  const s1 = loadOrCreateSalt(f); const s2 = loadOrCreateSalt(f);
  assert.match(s1, /^[0-9a-f]{64}$/); assert.equal(s1, s2);
});
