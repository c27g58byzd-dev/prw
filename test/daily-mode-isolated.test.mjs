// V2 real isolation run: REAL production dsh-prw bundle + local mock LLM in an isolated DSH_HOME.
// Proves roster (PRW + 日常模式), daily persona + AGENTS exemption visibility, generic tool surface
// without PRW/delegation tools, skill catalog/explicit-load/name isolation, a real write+read roundtrip,
// office-skill-gated document_* activation, and no subagent/PRW role audit for a daily session.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  bootDaily, systemOfView, allTextOfView, toolResultTexts, textOfContent, ISOLATED_ROOT, TASK_EVIDENCE, sha256File,
} from "./fixtures/daily-mode/lifecycle/harness.mjs";

const PRW_SKILL_NAMES = ["multiagent-pipeline", "prw-decision", "review"];
const REQUIRED_VISIBLE = [
  "read", "write", "edit", "apply_patch", "glob", "grep", "job_list", "job_output", "job_kill",
  "todo_write", "get_goal", "create_goal", "update_goal", "skill", "web_fetch", "plugin_manager",
  "cordis_inspect", "present", "ask_user_question",
];
const SHELL = process.platform === "win32" ? "pwsh" : "bash";
const FORBIDDEN_VISIBLE = ["prw_delegate", "wait_agent", "list_agents", "send_message", "interrupt_agent", "subagent", "workflow"];
const DAILY_MODULE_ROWS = [
  "@deepseek-ai/dsh-persona", "@deepseek-ai/dsh-agent-instructions", "@deepseek-ai/dsh-tool-fs", "@deepseek-ai/dsh-tool-skill",
  "@deepseek-ai/dsh-skill-filesystem", "@deepseek-ai/dsh-tool-document", "@deepseek-ai/dsh-plugin-manager/tools",
  "@deepseek-ai/dsh-plugin-market/tools", "@deepseek-ai/dsh-tool-schedule", "@deepseek-ai/dsh-tool-web",
];
const writeAssertions = (caseName, a) => { fs.mkdirSync(path.join(ISOLATED_ROOT, caseName), { recursive: true }); fs.writeFileSync(path.join(ISOLATED_ROOT, caseName, "assertions.json"), JSON.stringify({ at: new Date().toISOString(), assertion: a }, null, 2)); };

test("V2 daily-main: production bundle gives a healthy daily-mode preset, daily prompt/AGENTS, generic tools, catalog isolation, file roundtrip, office document_* activation, no subagents/role audit", async () => {
  const caseName = "daily-main";
  const proofPath = path.join(ISOLATED_ROOT, caseName, "cwd", "daily-proof.txt");
  const script = ({ body }) => {
    const msgs = body.messages ?? [];
    const sys = msgs.filter((m) => m.role === "system" || m.role === "developer").map((m) => textOfContent(m.content)).join("\n");
    const all = msgs.map((m) => textOfContent(m.content)).join("\n");
    const toolMsgs = msgs.filter((m) => m.role === "tool");
    if (!sys.includes("DAILY-MODE PERSONA")) return { content: "UNEXPECTED-NON-DAILY-SESSION" };
    const catalogOffice = /\n- `office`: /.test(all);
    const step = toolMsgs.length;
    if (step === 0) return { toolCalls: [{ name: "skill", arguments: { name: "multiagent-pipeline" } }] };
    if (catalogOffice) {
      if (step === 1) return { toolCalls: [{ name: "skill", arguments: { name: "office" } }] };
      if (step === 2) return { toolCalls: [{ name: "skill", arguments: { name: "daily-mode" } }] };
      if (step === 3) return { toolCalls: [{ name: "write", arguments: { file_path: proofPath, content: "DAILY-MODE-ROUNDTRIP-OK" } }] };
      if (step === 4) return { toolCalls: [{ name: "read", arguments: { file_path: proofPath } }] };
      return { content: "DAILY-MODE-FINAL-OK" };
    }
    if (step === 1) return { toolCalls: [{ name: "skill", arguments: { name: "daily-mode" } }] };
    if (step === 2) return { toolCalls: [{ name: "write", arguments: { file_path: proofPath, content: "DAILY-MODE-ROUNDTRIP-OK" } }] };
    if (step === 3) return { toolCalls: [{ name: "read", arguments: { file_path: proofPath } }] };
    return { content: "DAILY-MODE-FINAL-OK" };
  };
  const r = await bootDaily({ caseName, scenario: { mode: "run", preset: "daily-mode", task: "请按日常模式完成：加载 daily-mode 指引，写一个证明文件并读回。", timeoutMs: 140000 }, script, officeOverlay: true, timeoutMs: 230000 });
  const ev = r.evidence ?? {};
  const views = r.views;
  // The mock provider also records an unrelated title/summary request (no daily persona, zero tools);
  // only requests whose system carries the daily persona belong to the daily session under test.
  const dailyViews = views.filter((v) => systemOfView(v).includes("DAILY-MODE PERSONA"));
  const first = dailyViews[0];
  const timeline = ev.timeline ?? [];
  const created = timeline.filter((e) => e.type === "agent/created");
  const roster = ev.roster ?? [];
  const prw = roster.find((p) => p.id === "prw-lead");
  const daily = roster.find((p) => p.id === "daily-mode");
  const dailyInv = (ev.inventory ?? []).find((p) => p.id === "daily-mode") ?? null;
  const invRows = dailyInv?.rows ?? [];
  const invModules = invRows.filter((x) => x.enabled !== false).map((x) => x.moduleName);
  const firstSystem = systemOfView(first);
  const firstAll = allTextOfView(first);
  const tools0 = first?.tools ?? [];
  const allToolTexts = dailyViews.flatMap((v) => toolResultTexts(v));
  const toolText = allToolTexts.join("\n");
  const allViewText = dailyViews.map((v) => allTextOfView(v)).join("\n");
  const finalView = dailyViews.at(-1);
  const assistantTexts = (ev.rootTail ?? []).filter((e) => e.type === "assistant/message").map((e) => String(e.data?.text ?? "")).filter((t) => t && t !== "[tool-call]");
  const finalText = assistantTexts.at(-1) ?? "";
  const documentViews = dailyViews.filter((v) => ["document_render", "document_convert", "document_recalculate"].every((n) => (v.tools ?? []).includes(n))).length;
  const officeCatalogListed = /\n- `office`: /.test(firstAll);
  const agentsAfter = path.join(TASK_EVIDENCE, "AGENTS.after.md");
  const agentsSeedIsTaskAfter = r.agentsSeed.equalsTaskAfter && fs.existsSync(agentsAfter) && sha256File(agentsAfter) === r.agentsSeed.sha256;
  const a = {
    exitZero: r.result.code === 0 && r.result.timedOut !== true,
    evidencePresent: Boolean(ev && ev.mode === "run"),
    settled: ev.settled === true,
    rawViewsCount: views.length,
    dailyViewsCount: dailyViews.length,
    rosterIds: roster.map((p) => p.id),
    prw: prw ? { id: prw.id, name: prw.name, order: prw.order ?? null, broken: prw.broken ?? null, description: Boolean(prw.description) } : null,
    daily: daily ? { id: daily.id, name: daily.name, order: daily.order ?? null, broken: daily.broken ?? null, description: Boolean(daily.description) } : null,
    rosterHasBothHealthy: Boolean(prw && daily && !prw.broken && !daily.broken && daily.name === "日常模式" && daily.order === 30 && prw.name === "PRW" && prw.order === 20),
    dailyPersonaInSystem: firstSystem.includes("DAILY-MODE PERSONA") && firstSystem.includes("日常模式」（daily-mode）"),
    dailyPersonaSafety: firstSystem.includes("不可逆操作") && firstSystem.includes("管理员权限/UAC/2FA") && firstSystem.includes("不声称真实模型 100% 遵从"),
    noPrwRolePrompt: !dailyViews.some((v) => systemOfView(v).includes("PRW ROLE:")) && !firstSystem.includes("PRW WORKFLOW (mandatory)"),
    agentsExemptionVisible: firstAll.includes("日常模式流程豁免（仅活动模式 `daily-mode`") && firstAll.includes("此豁免仅限流程") && firstAll.includes("其他模式（含 `prw-lead`）不受本豁免影响"),
    agentsExemptionInSystem: firstSystem.includes("日常模式流程豁免（仅活动模式 `daily-mode`"),
    agentsSeed: r.agentsSeed,
    agentsSeedIsTaskAfter,
    toolsFirst: tools0,
    requiredVisibleMissing: REQUIRED_VISIBLE.filter((n) => !tools0.includes(n)),
    shellVisible: tools0.includes(SHELL),
    forbiddenVisiblePresent: FORBIDDEN_VISIBLE.filter((n) => tools0.includes(n)),
    catalogHasDaily: /\n- `daily-mode`: /.test(firstAll),
    catalogHasDshDoc: /\n- `dsh-doc`: /.test(firstAll),
    catalogHasPrwSkills: PRW_SKILL_NAMES.filter((n) => new RegExp("\\n- `" + n + "`: ").test(firstAll)),
    catalogOfficeListed: officeCatalogListed,
    explicitPrwSkillDenied: /unknown or no longer available|SKILL_NOT_FOUND/i.test(toolText) && /multiagent-pipeline/.test(toolText),
    dailySkillLoadedFromCatalog: toolText.includes("日常模式（daily-mode）操作指引") && toolText.includes("安全确认（先向用户说明并取得明确确认）"),
    officeSkillLoaded: allToolTexts.some((t) => /document_render/.test(t) && /office/i.test(t)) && officeCatalogListed,
    documentActivation: documentViews > 0 ? "observed" : "not-observable",
    documentToolsObservedInViews: documentViews,
    writeProofFileOk: fs.existsSync(proofPath) && fs.readFileSync(proofPath, "utf8") === "DAILY-MODE-ROUNDTRIP-OK",
    readBackOk: toolText.includes("DAILY-MODE-ROUNDTRIP-OK"),
    finalText,
    finalOk: finalText.includes("DAILY-MODE-FINAL-OK"),
    dailyInventoryRows: invRows.length,
    dailyInventoryMissing: DAILY_MODULE_ROWS.filter((m) => !invModules.includes(m)),
    noSubagentCreated: created.every((e) => e.agent?.header?.origin !== "subagent") && created.length >= 1 && created[0]?.agent?.header?.agentPreset === "daily-mode",
    noSubagentEvents: timeline.filter((e) => e.type === "subagent/start" || e.type === "subagent/end").length === 0 && (ev.descendants ?? []).length === 0,
    noPrwAutoResumeInbox: timeline.filter((e) => e.type === "agent/inbox/inserted" && (e.message?.sourceKind === "prw-auto-resume" || /\[PRW 自动拉起\]/.test(e.message?.text ?? ""))).length === 0,
    roleStateIsArray: Array.isArray(ev.roleState),
    roleStateEntries: (ev.roleState ?? []).length,
    dailyRoleAudited: (ev.roleState ?? []).some((x) => x.agentId === ev.sessionId),
  };
  a.ok = a.exitZero && a.evidencePresent && a.settled && a.rosterHasBothHealthy && a.dailyPersonaInSystem && a.dailyPersonaSafety && a.noPrwRolePrompt
    && a.agentsExemptionVisible && a.agentsSeedIsTaskAfter && a.requiredVisibleMissing.length === 0 && a.shellVisible && a.forbiddenVisiblePresent.length === 0
    && a.catalogHasDaily && a.catalogHasDshDoc && a.catalogHasPrwSkills.length === 0 && a.explicitPrwSkillDenied && a.dailySkillLoadedFromCatalog
    && a.documentActivation === "observed" && a.writeProofFileOk && a.readBackOk && a.finalOk && a.dailyInventoryMissing.length === 0
    && a.noSubagentCreated && a.noSubagentEvents && a.noPrwAutoResumeInbox && a.roleStateIsArray && !a.dailyRoleAudited;
  a.documentAssertionNote = "office activation uses a test-only host overlay mirroring the real desktop web-app providers (dsh-skill-office + dsh-office-kit); this is not a real-profile GUI/model test";
  writeAssertions(caseName, a);
  await r.mock.close();
  assert.equal(r.result.code, 0, `stderr=${(r.meta.stderrTail ?? "").slice(-800)}`);
  assert.equal(a.documentActivation, "observed", "document_* must be actually visible after loading office skill in the isolated run");
  assert.equal(a.ok, true, JSON.stringify({ ...a, toolsFirst: a.toolsFirst?.length, agentsSeed: undefined }));
});

test("V2 daily-slash: /multiagent-pipeline does not inject PRW skill text; /daily-mode user gesture injects the daily guidance", async () => {
  const caseName = "daily-slash";
  const script = ({ body }) => {
    const msgs = body.messages ?? [];
    const sys = msgs.filter((m) => m.role === "system" || m.role === "developer").map((m) => textOfContent(m.content)).join("\n");
    if (!sys.includes("DAILY-MODE PERSONA")) return { content: "UNEXPECTED-NON-DAILY-SESSION" };
    return { content: "SLASH-OK" };
  };
  const r = await bootDaily({ caseName, scenario: { mode: "run", preset: "daily-mode", task: "/multiagent-pipeline /daily-mode 请回复 SLASH-OK", timeoutMs: 100000 }, script, timeoutMs: 180000 });
  const ev = r.evidence ?? {};
  const dailyViews = r.views.filter((v) => systemOfView(v).includes("DAILY-MODE PERSONA"));
  const first = dailyViews[0];
  const text = first ? allTextOfView(first) : "";
  const timeline = ev.timeline ?? [];
  const calledTools = (first?.messages ?? []).filter((m) => m.role === "tool").length;
  const assistantTexts = (ev.rootTail ?? []).filter((e) => e.type === "assistant/message").map((e) => String(e.data?.text ?? "")).filter((t) => t && t !== "[tool-call]");
  const a = {
    exitZero: r.result.code === 0 && r.result.timedOut !== true,
    settled: ev.settled === true,
    rawViewsCount: r.views.length,
    dailyViewsCount: dailyViews.length,
    dailySystem: systemOfView(first).includes("DAILY-MODE PERSONA") && !systemOfView(first).includes("PRW ROLE:"),
    dailySkillInjected: text.includes('<skill_content name="daily-mode">') && text.includes("日常模式（daily-mode）操作指引") && text.includes("此指引是行为边界"),
    // AGENTS.md itself contains the 强制 PRW wording, so check for the actual injected PRW skill payload,
    // not for phrases that also appear in the (visible, exemption-bearing) global rules.
    prwSkillNotInjected: !text.includes('<skill_content name="multiagent-pipeline">') && !text.includes("PRW 多智能体流水线 v0.8"),
    noCatalogPrwNames: PRW_SKILL_NAMES.every((n) => !new RegExp("\\n- `" + n + "`: ").test(text)),
    noToolLoop: calledTools === 0,
    finalAssistant: assistantTexts.at(-1) ?? "",
    noSubagents: timeline.filter((e) => e.type === "subagent/start" || e.type === "subagent/end").length === 0,
  };
  a.ok = a.exitZero && a.settled && a.dailySystem && a.dailySkillInjected && a.prwSkillNotInjected && a.noCatalogPrwNames && a.noToolLoop && a.noSubagents && a.finalAssistant.includes("SLASH-OK");
  writeAssertions(caseName, a);
  await r.mock.close();
  assert.equal(r.result.code, 0, `stderr=${(r.meta.stderrTail ?? "").slice(-800)}`);
  assert.equal(a.ok, true, JSON.stringify(a));
});
