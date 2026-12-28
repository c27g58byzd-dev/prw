// PRW intake / go gate: executable reinforcement injected (non-waking) into fresh PRW root sessions.
import { randomUUID } from "node:crypto";
import { isPrwAutoResumeAgent } from "./prw-auto-resume.mjs";

export const INTAKE_GATE_SOURCE = "prw-intake-gate";

export const INTAKE_GATE_PROMPT = [
  "[PRW 启动前 intake / go 确认门 — 每次收到新请求先遵守]",
  "1) 先与用户讨论澄清需求，并问/判断“这是全新项目，还是当前项目的修补/继续？”。仅提出需求不等于启动授权。",
  "2) 在用户明确说“好 / 可以开始了 / 开搞”或等价明确启动之前：不得开圆桌/红蓝、不得建 task 目录/PLAN/写业务产物、不得派子代理；只允许澄清性问答与必要只读检查。",
  "3) 若是全新项目：建议用户新开会话（新开一个 PRW 会话）；用户再次确认要开时，新建 PRW 会话并带上原请求、回答与必要上下文；新会话仍先讨论对齐，不绕过 go 门槛。",
  "4) 若不是全新项目：视为当前项目修补/继续，不新开、默认不重走圆桌，除非目标/范围/验收改变。",
  "5) 条件式授权（如“xxx 做好后直接开始”）：记录条件与完成证据；条件满足且有证据后可直接启动，不再追问。",
  "6) 获得 go 后：在任务 decision-log 记录 intake（是否全新项目、用户 go 原话、范围、条件与证据）再进入红蓝/PRW。未见到 go 记录时，PM/Review/WH 不得开工并回报 Lead。",
  "7) 日常模式（daily-mode）不走 PRW、不受此门约束；当前项目若已有用户明确授权，继续执行，不重问。",
].join("\n");

/** PRW root session: preset gate is applied by the caller; root has no subagent origin/parent. */
export function isPrwRootAgent(agent) {
  const header = agent?.session?.header;
  if (!header || typeof header !== "object") return false;
  return typeof header.id === "string" && header.id.length > 0 && !header.origin && !header.parentSession;
}

/**
 * Watch agent/created and inject the gate reminder (non-waking model-facing context) into fresh PRW root sessions.
 * Only source === "startup" (fresh creation) is injected; resume/clear/compact are not re-injected.
 */
export function installIntakeGate(ctx, { isAllowed = () => true } = {}) {
  let off = null;
  try {
    off = ctx.on("agent/created", (payload) => {
      try {
        const { agent, source } = payload ?? {};
        if (source !== "startup") return;
        if (!agent || typeof agent.inject !== "function") return;
        if (!isPrwRootAgent(agent)) return;
        if (!isPrwAutoResumeAgent(agent, ctx)) return;
        if (!isAllowed()) return;
        agent.inject({
          id: randomUUID(),
          role: "user",
          source: { kind: INTAKE_GATE_SOURCE },
          content: [{ type: "text", text: INTAKE_GATE_PROMPT }],
        });
      } catch { /* injection must never break agent creation */ }
    });
  } catch { off = null; }
  return {
    dispose() { try { if (typeof off === "function") off(); } catch { /* ignore */ } },
  };
}
