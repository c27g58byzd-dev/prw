import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateFeedbackInput, buildFeedbackReport, buildGitHubIssueUrl, truncateForIssue, GITHUB_ISSUES_URL } from "../lib/prw-feedback.mjs";
import { saveFeedback } from "../lib/prw-progress-api.mjs";

const valid = { type: "bug", title: "PRW sidebar broken", description: "It shows an error", steps: "Open sidebar", expected: "Progress shows", contact: "local user" };

test("feedback validation, GitHub destination and truncation", () => {
  assert.deepEqual(validateFeedbackInput(valid), []);
  assert.ok(validateFeedbackInput({ ...valid, type: "nope" }).some(x => /type/.test(x)));
  assert.ok(validateFeedbackInput({ ...valid, title: "" }).some(x => /title/.test(x)));
  assert.ok(validateFeedbackInput({ ...valid, description: "" }).some(x => /description/.test(x)));
  assert.equal(GITHUB_ISSUES_URL, "https://github.com/scrwzk2bzc-a11y/prw/issues");
  const url = buildGitHubIssueUrl("[PRW 反馈] test", "x".repeat(6000));
  assert.ok(url.startsWith("https://github.com/scrwzk2bzc-a11y/prw/issues/new?"));
  assert.ok(url.length < 20000);
  assert.match(decodeURIComponent(url), /完整反馈包/);
  assert.equal(truncateForIssue("short"), "short");
});

test("feedback report always carries the fixed three items, redacts secrets, and never auto-submits", () => {
  const rep = buildFeedbackReport({ ...valid, description: "token: secret-value", includeEnv: true, includeLogs: true, includeStatus: true }, {
    pluginVersion: "0.2.1",
    environment: { node: "24", clientUserAgent: "test-agent", token: "github_pat_SECRET" },
    projectStatus: { title: "Demo", percent: 50, freePrw: false },
    logs: [{ ts: "t", actor: "Lead", type: "issue", message: "password=hunter2" }],
  });
  assert.equal(rep.title, "[PRW 反馈] PRW sidebar broken");
  assert.match(rep.markdown, /## 环境/);
  assert.match(rep.markdown, /## 当前项目进度摘要/);
  assert.match(rep.markdown, /## 最近项目日志/);
  assert.ok(!rep.markdown.includes("secret-value"));
  assert.ok(!rep.markdown.includes("github_pat_SECRET"));
  assert.ok(!rep.markdown.includes("hunter2"));
  assert.match(rep.markdown, /生成\/保存不代表已提交/);
  assert.match(rep.markdown, /固定附带，不可关闭/);
  // include*=false is IGNORED (backend invariant): all three sections still present with real context.
  const minimized = buildFeedbackReport({ ...valid, includeEnv: false, includeLogs: false, includeStatus: false }, {
    pluginVersion: "0.2.1", environment: { node: "24" }, projectStatus: { title: "Demo" }, logs: [{ message: "x" }],
  });
  assert.ok(minimized.markdown.includes("## 环境（固定附带，不可关闭）"));
  assert.ok(minimized.markdown.includes("## 当前项目进度摘要（固定附带，不可关闭）"));
  assert.ok(minimized.markdown.includes("## 最近项目日志（固定附带，不可关闭；最多 20 条）"));
  assert.match(minimized.markdown, /"title": "Demo"/);
  // No context at all: sections are still emitted with explicit placeholders (never silently dropped).
  const bare = buildFeedbackReport({ ...valid, includeEnv: false, includeLogs: false, includeStatus: false }, {});
  assert.ok(bare.markdown.includes("## 环境（固定附带，不可关闭）"));
  assert.ok(bare.markdown.includes("## 当前项目进度摘要（固定附带，不可关闭）"));
  assert.ok(bare.markdown.includes("## 最近项目日志（固定附带，不可关闭；最多 20 条）"));
  assert.match(bare.markdown, /未绑定项目：项目进度摘要不可用/);
  assert.match(bare.markdown, /未绑定项目：无匹配日志，0 条/);
  assert.match(bare.markdown, /"bound":false/);
});

test("saveFeedback writes a sanitized local .dsh/feedback bundle (no prefill URL)", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "prw-feedback-"));
  const tdir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, "status.json"), JSON.stringify({ title: "Demo", stage: "prw", percent: 42, blocks: [{ id: "A", state: "running", percent: 42 }], blockers: [] }), "utf8");
  fs.writeFileSync(path.join(tdir, "PROJECT-LOG.jsonl"), JSON.stringify({ ts: "2026-12-27T11:00:00+08:00", actor: "Lead", type: "issue", message: "token: secret-log-value" }) + "\n", "utf8");
  const res = saveFeedback(ws, { ...valid, projectId: "demo", consent: true, submissionId: "11111111-1111-4111-8111-111111111111", includeEnv: false, includeLogs: false, includeStatus: false, sessionId: "s", client: { userAgent: "ua-test", language: "zh-CN" } }, { pluginVersion: "0.2.1", environment: { dshVersion: "0.3.0-rc.4", node: "24" } });
  assert.equal(res.ok, true);
  assert.match(res.file, /^\.dsh\/feedback\/feedback-\d{14}(?:-\d+)?\.md$/);
  assert.ok(fs.existsSync(path.join(ws, res.file)));
  assert.equal(fs.readFileSync(res.absolutePath, "utf8"), res.markdown);
  assert.match(res.markdown, /## 当前项目进度摘要/);
  assert.match(res.markdown, /"stageOk": true/);
  assert.match(res.markdown, /"percent": 42/);
  assert.ok(!res.markdown.includes("secret-log-value"));
  assert.ok(!res.markdown.includes("token: secret-log-value"), "raw log free text is never uploaded (safe projection only)");
  assert.equal("issueUrl" in res, false, "no legacy GitHub prefill URL is returned (DTO-only outbound path)");
  assert.ok(!res.markdown.includes("Demo"), "no raw project title in the legacy local bundle");
});

test("saveFeedback requires an explicit project binding + consent; include* flags cannot opt out", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "prw-feedback-req-"));
  const tdir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(tdir, { recursive: true });
  fs.writeFileSync(path.join(tdir, "status.json"), JSON.stringify({ title: "Demo", stage: "active", percent: 1 }), "utf8");
  assert.throws(() => saveFeedback(ws, { ...valid, consent: true }, {}), /请先选择项目/);
  assert.throws(() => saveFeedback(ws, { ...valid, projectId: "demo" }, {}), /consent/);
  const ok = saveFeedback(ws, { ...valid, projectId: "demo", consent: true, includeEnv: false, includeLogs: false, includeStatus: false }, { environment: { node: "24" } });
  assert.ok(ok.markdown.includes("## 环境（固定附带，不可关闭）"));
  assert.ok(ok.markdown.includes("## 当前项目进度摘要（固定附带，不可关闭）"));
  assert.ok(ok.markdown.includes("## 最近项目日志（固定附带，不可关闭；最多 20 条）"));
  assert.ok(!ok.markdown.includes("includeEnv"));
});
