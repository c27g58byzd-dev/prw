// V3/R1 real isolated timeout controls (production bundle + mock LLM, isolated DSH_HOME, provider retries disabled).
// Positive: a prw-lead root that hits a real provider timeout gets [PRW 自动拉起] and resumes.
// Negative: a daily-mode root hitting the same real timeout gets no PRW prompt, no follow-up request.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { bootDaily, systemOfView, allTextOfView, ISOLATED_ROOT } from "./fixtures/daily-mode/lifecycle/harness.mjs";

const NO_RETRY = { mode: "normal", maxRetries: 0 };
const writeAssertions = (caseName, a) => { fs.mkdirSync(path.join(ISOLATED_ROOT, caseName), { recursive: true }); fs.writeFileSync(path.join(ISOLATED_ROOT, caseName, "assertions.json"), JSON.stringify({ at: new Date().toISOString(), assertion: a }, null, 2)); };
const TIMEOUT_ERROR = { httpError: { status: 500, message: "request timed out" } };

function timeoutScript(expectPrwResume) {
  return ({ body }) => {
    const msgs = body.messages ?? [];
    const sys = msgs.filter((m) => m.role === "system" || m.role === "developer").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
    const all = msgs.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
    const isPrw = expectPrwResume && sys.includes("PRW ROLE: lead");
    if (all.includes("[PRW 自动拉起]")) return { content: isPrw ? "PRW-RESUMED-OK" : "UNEXPECTED-PRW-RESUME" };
    return TIMEOUT_ERROR;
  };
}

test("V3/R1 timeout positive: prw-lead root gets a real agent/error timeout, then [PRW 自动拉起] and resumes", async () => {
  const caseName = "timeout-prw";
  const r = await bootDaily({ caseName, scenario: { mode: "run", preset: "prw-lead", task: "TIMEOUT-PRW: reply only after the PRW auto-resume prompt.", timeoutMs: 120000 }, script: timeoutScript(true), retryPolicy: NO_RETRY, timeoutMs: 190000 });
  const ev = r.evidence ?? {};
  const prwViews = r.views.filter((v) => systemOfView(v).includes("PRW ROLE: lead"));
  const timeline = ev.timeline ?? [];
  const errors = timeline.filter((e) => e.type === "agent/error");
  const inbox = timeline.filter((e) => e.type === "agent/inbox/inserted");
  const resumeMsgs = inbox.filter((e) => e.message?.sourceKind === "prw-auto-resume" || /\[PRW 自动拉起\]/.test(e.message?.text ?? ""));
  const v1 = prwViews[1];
  // The driver records the durable transcript tail; a mock request view only holds history sent TO the model.
  const assistantTexts = (ev.rootTail ?? []).filter((e) => e.type === "assistant/message").map((e) => String(e.data?.text ?? "")).filter((t) => t && t !== "[tool-call]");
  const finalText = assistantTexts.at(-1) ?? "";
  const a = {
    exitZero: r.result.code === 0 && r.result.timedOut !== true,
    settled: ev.settled === true,
    agentErrors: errors.map((e) => ({ preset: e.preset ?? null, origin: e.origin ?? null, code: e.code ?? null, message: (e.message ?? "").slice(0, 200) })),
    realTimeoutErrorSeen: errors.length >= 1 && errors.some((e) => e.preset === "prw-lead" && /timeout|timed out|请求超时/i.test(e.message ?? "")),
    rawViewsCount: r.views.length,
    prwViewsCount: prwViews.length,
    firstRequestWasPrwRole: prwViews[0] ? systemOfView(prwViews[0]).includes("PRW ROLE: lead") : false,
    secondRequestHasPrwRole: v1 ? systemOfView(v1).includes("PRW ROLE: lead") : false,
    secondRequestHasAutoResumePrompt: v1 ? allTextOfView(v1).includes("[PRW 自动拉起]") : false,
    autoResumeInboxInserted: resumeMsgs.map((e) => ({ sourceKind: e.message?.sourceKind ?? null, textPrefix: (e.message?.text ?? "").slice(0, 40) })),
    finalText,
    roleAuditLead: (ev.roleState ?? []).some((x) => x.ok && x.role === "lead"),
  };
  a.ok = a.exitZero && a.settled && a.realTimeoutErrorSeen && a.prwViewsCount >= 2 && a.firstRequestWasPrwRole && a.secondRequestHasPrwRole
    && a.secondRequestHasAutoResumePrompt && a.autoResumeInboxInserted.some((m) => m.sourceKind === "prw-auto-resume") && a.finalText.includes("PRW-RESUMED-OK");
  writeAssertions(caseName, a);
  await r.mock.close();
  assert.equal(r.result.code, 0, `stderr=${(r.meta.stderrTail ?? "").slice(-1000)}`);
  assert.equal(a.ok, true, JSON.stringify({ ...a, roleAuditLead: undefined }));
});

test("V3/R1 timeout negative: daily-mode root gets the same real timeout but no [PRW 自动拉起], no follow-up request, no daily role audit", async () => {
  const caseName = "timeout-daily";
  const r = await bootDaily({ caseName, scenario: { mode: "run", preset: "daily-mode", task: "TIMEOUT-DAILY: a daily timeout must stay an ordinary failure.", timeoutMs: 80000 }, script: timeoutScript(false), retryPolicy: NO_RETRY, timeoutMs: 170000 });
  const ev = r.evidence ?? {};
  const dailyViews = r.views.filter((v) => systemOfView(v).includes("DAILY-MODE PERSONA"));
  const timeline = ev.timeline ?? [];
  const errors = timeline.filter((e) => e.type === "agent/error");
  const allViewsText = dailyViews.map((v) => allTextOfView(v)).join("\n");
  const resumeInbox = timeline.filter((e) => e.type === "agent/inbox/inserted" && (e.message?.sourceKind === "prw-auto-resume" || /\[PRW 自动拉起\]/.test(e.message?.text ?? "")));
  const a = {
    exitZero: r.result.code === 0 && r.result.timedOut !== true,
    settled: ev.settled === true,
    agentErrors: errors.map((e) => ({ preset: e.preset ?? null, origin: e.origin ?? null, code: e.code ?? null, message: (e.message ?? "").slice(0, 200) })),
    realTimeoutErrorSeen: errors.length >= 1 && errors.some((e) => e.preset === "daily-mode" && /timeout|timed out|请求超时/i.test(e.message ?? "")),
    rawViewsCount: r.views.length,
    dailyViewsCount: dailyViews.length,
    firstRequestWasDaily: dailyViews[0] ? systemOfView(dailyViews[0]).includes("DAILY-MODE PERSONA") && !systemOfView(dailyViews[0]).includes("PRW ROLE:") : false,
    anyPrwAutoResumeText: allViewsText.includes("[PRW 自动拉起]"),
    anyUnexpectedResumeAnswer: allViewsText.includes("UNEXPECTED-PRW-RESUME"),
    prwAutoResumeInboxCount: resumeInbox.length,
    roleStateIsArray: Array.isArray(ev.roleState),
    roleStateDailyEntries: (ev.roleState ?? []).filter((x) => x.agentId === ev.sessionId).length,
    subagentStartCount: timeline.filter((e) => e.type === "subagent/start").length,
  };
  a.ok = a.exitZero && a.settled && a.realTimeoutErrorSeen && a.dailyViewsCount === 1 && a.firstRequestWasDaily
    && !a.anyPrwAutoResumeText && !a.anyUnexpectedResumeAnswer && a.prwAutoResumeInboxCount === 0 && a.roleStateIsArray && a.roleStateDailyEntries === 0 && a.subagentStartCount === 0;
  writeAssertions(caseName, a);
  await r.mock.close();
  assert.equal(r.result.code, 0, `stderr=${(r.meta.stderrTail ?? "").slice(-1000)}`);
  assert.equal(a.ok, true, JSON.stringify(a));
});
