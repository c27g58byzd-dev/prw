# PRW 项目推进自动化插件（dsh-prw）

> **一句话先说清楚**：PRW（dsh-prw）是装在 DeepSeek Harness 里的插件，给 AI 项目加一道把关流程——先把方向聊清楚、再动手，有人审查、进度看得见、断了能接。它还带一个独立的「日常模式」，装软件、整理文件、写文档这类小事可以直接交给它。模型、API Key 和额度由你的 DSH 提供，插件不含；可能收费，不保证结果。

> **版本区分**：当前仓库/本机 **dsh-prw 0.5.1（已发布于 npm latest 与 beta，2026-12-31）**；上一版 **0.5.0**（2026-12-30 发布 beta；2026-12-31 latest 曾指向 0.5.0）；**0.3.0 是旧 latest 历史**；**旧 beta 0.4.0-preview.2**（已发布 0.4.0-preview.2 仍为旧行为，历史）；0.4.0-preview.3 从未发布 npm。安装不需要 `@beta`（`@latest` 与 `@beta` 均指向 0.5.1）。0.5.0 引入的 P2 免费 PRW、生产 client.js UI 等能力均包含在 0.5.1 中。

## 0.5.1 更新摘要（已发布 npm latest 与 beta，2026-12-31）

- 大白话简介/插件市场描述替换（去术语墙，用户可见一目了然）；中英文 locale 与 package description 已同步（候选 A）。
- 无代理/国内镜像安装与 latest/beta 说明（见下方「安装与开始」）；0.5.1 的 shasum 以 `npm view dsh-prw@0.5.1 dist.shasum` 或镜像页面为准。
- 含 em dash 等排版符号的英文 stage 中文可读化修复（`61143ab`）。
- 发布后文档更正（0.5.0 tarball 已定格，0.5.1 为最新）。
- 0.5.0 全部功能沿用（圆桌/成本席/免费 PRW/付费兜底/JSON 兼容/展示兼容/中文可读化/MITNC-1.1）。

## 0.5.0 功能摘要（历史版本，已在 0.5.1 包含）

0.5.0 汇总 0.4.0-preview.3 之后已提交的插件能力（只列已实现；逐项明细见 CHANGELOG.md「0.5.0」条目）：

- **圆桌规划（Lead 主持）**：默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本）+ 任务级自定义席（名称+角度+可选提示词，增删停下一轮生效，开轮快照）；各席只从本席视角发言；**成本席最小可实现动作审查**与硬门槛冻结（质疑席无新成立异议 + `costQuestionsClosed=true` + `minimalEvidenceComplete=true`）；侧边栏「圆桌」页签显示真实配置/记录/冻结记录；`GET/POST /api/prw-progress/roundtable-seats`（live PRW 根可写、子会话只读、原子写、损坏 fail-safe）。
- **JSON 宽容读取与展示兼容**：`lib/prw-json-compat.mjs` 容忍 UTF-8 BOM/CRLF/首尾空白（错误只报行列，不回显原文）；任务/圆桌/付费兜底/共享状态读取器同步兼容；旧 schema/坏字段不丢任务；`lib/prw-display-compat.mjs` 只读归一 status/`blocks`/旧 `execution-plan`，无 plan 不伪造进度；`GET /task` 附 `executionView/warnings/degraded`；双口径百分比（status 与 plan）并列警示、不偷改任务文件。
- **付费兜底（可能收费）**：设置区可配置单条付费兜底路由（`POST /api/prw-progress/models {action:"set-paid-fallback"}`，仅 live PRW 根 + 实时 allowedModels 校验）；首次真正需要时快照 Lead 当前路由，之后绝不自动改（已有文件含损坏不覆盖，仅显式设置可改）；免费 PRW 开启且手动 pin/已验证免费都不可用时用于新派发；失败停报、不链式换付费、不冒充免费；手动 pin 优先；免费复验通过后新派发回切免费；`GET /models` 返回 `paidFallback`；日志明确“付费兜底（可能收费）”；`GET`/子会话/关闭态不写盘。
- **侧边栏生产 UI 增量**：项目页兼容视图（按 kind 渲染、诊断折叠、⚠ 标记、双口径警示、100% 核对）；付费兜底设置卡；刷新条（1s ticker 每 5 tick 轮询 + 失败/过期/visibilitychange）；设置页长说明折叠；中文可读化（英文 stage/current/next 给中文提示 + 原文默认折叠 `<details>`，对象型 blockers 不丢，混合中文不误判）；React #31 空白修复（run-record 对象 detail 等动态 child 归一为字符串）。真实桌面 GUI 重载/目视由用户/Lead 确认。
- **模型目录动态扫描**：免费检测遍历 profile 中**所有已配置 provider**（不再只认固定 4 个）；已知 provider 保留默认端点/配置 baseURL 覆盖；通用 provider 仅显式零价价格字段（两侧严格 0）+ 明确工具证据，缺失/非法 fail-closed；每个已配置 provider 结果均列出；严格价格解析拒绝 bool/空数组/空白；NVIDIA 仍以 Free Endpoint 徽章为证据。本机 profile 的 `allowedModels` 已补入当前默认路由 `vercel-ai-gateway/deepseek/deepseek-v4.1-flash`（配置侧变更，需重载生效）。
- **许可证**：当前仓库/0.5.0 采用 **MIT + No Capture License (MITNC-1.1)**（源码可用，非 OSI 开源；`package.json` license 为 `SEE LICENSE IN LICENSE`）；已发布旧版本（0.4.0-preview.2 及更早）仍按当时随包的 MIT 许可。

**0.5.0 未实现边界（同样适用于 0.5.1；路线图/待办，不属本版本）**：上下文耗尽自动搬家（跨上下文自动迁移/续跑）**未实现**；日常模式自动推进**未实现**（daily-mode 不运行 PRW 看门狗/自动推进）；`progress-table` 钩子**未实现**（仓库无该钩子）；`execution-plan` 模块属 PM-24 的未跟踪占位文件，未提交、未纳入 0.5.0/0.5.1。

**文档同步状态**：`docs/ARCHITECTURE.md`、`docs/ARCHITECTURE.html`、`docs/ONE-PAGE.md`、`docs/ONE-PAGE.html`、`docs/SIDEBAR-V2.md` 的 0.5.0 当前口径（接口/兼容策略/契约 v2.5）为后续文档同步项，本次未改，仍保留 0.4.0-preview.3 历史描述（preview.3 从未发布，内容已并入 0.5.0）；skills/角色 prompt/cordis/全局规则同样未在本轮同步。

> **历史说明**：下文标注 0.4.0-preview.3 的段落（圆桌席位、P2 更正/口径、侧边栏）是该未发布预览快照当时的历史记录，已被本文件顶部的 0.5.0 口径取代；历史版本记录保留不改写。


> 流程名：**PRW**（Project Review Workflow）；执行层审查角色叫 **Review**。npm 包名 `dsh-prw` 与仓库 slug `dsh-prw` 是已发布/已提交市场的稳定技术标识，继续保留以避免安装链接、Issue 和市场收录断掉；面向用户的流程、角色、文档、按钮和 CLI 均用 PRW 命名。
>
> 另提供与 PRW **并列、独立、用户自选**的「日常模式」`daily-mode`：用于安装/卸载/升级、配置、整理/删除文件、日常干活、总结/归纳、写文件、日常文书等单点事务；不启用 PRW 流程。见下文「日常模式（daily-mode）」。

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

## QQ 用户群（799310080）

QQ 群号：**799310080**（自愿加入；手机 QQ 扫码或搜索群号即可加入）

<img src="docs/assets/qq-group-799310080.png" alt="QQ 用户群 799310080 二维码" width="220" />

群里请勿发送 Token、密码、密钥等敏感信息。

## 它做什么

给 DeepSeek Harness 一套固定、可自驱的交付流程：

1. **圆桌规划（不走 PRW）**：Lead 主持（兼任，不占席、不替代方案席起草、不负责挑错）；默认 6 固定席=**方案席**（只就方向和可行性起草方案，各席只从本席视角充分发言、不替其他席位权衡）、**安全 / 用户视角 / 质疑席 / 任务划分席**（各按本席职责充分提要求与改进；质疑席独立提出有证据的新异议；任务划分席任务树/并行脉动串行），**成本**（压轴，做最小可实现动作审查：其他席位充分发言后逐项审查/提问，要求证据证明提议不可再精简）；还可配置自定义席位（名称+角度+可选提示词，自定义席排在成本席之前，增删下一轮生效）。循环到**质疑席提不出新的成立异议 + 成本席最小可实现动作问题全部闭环 + 所有保留提议有不可再精简证据**，冻结 `PLAN-FROZEN.md`。圆桌不执行；工程实现/安全方案/交付/执行由之后的 PRW 阶段负责。
2. **PRW 执行**：Lead 把冻结方案转 `task.md` → PM 拆步骤、写方案与代码 → Review 审方案和代码 → WH 通过后执行并反馈 → Lead 最终验收。规划已由圆桌放行，PRW 不再重审方案；执行中事实/方案不可行才带新证据回圆桌更新冻结稿。
3. **Review 守界审查**：以 `PLAN-FROZEN.md` 为唯一方向，先审实施计划是否越界/偷换路线/放宽验收，再审代码/产物是否按过审计划落地；输出 `PASS / FAIL / BLOCKED` + 证据 + 沿用原五维评分（方向30/可行30/工程15/风险成本10/交付15；L2≥85、L3≥90，方向或可行<75退回）；不重审方向与可行性。
4. **自驱 + 防卡**：授权范围内不问用户；默认 **300 秒**看门狗（只查空转/停转/漂移，异常直报 Lead，正常静默）；无人值守写 `RUNBOOK.md` 并自动续跑；阻塞先自查同工作区（包括其他会话留下的成功证据）；只有外部登录/2FA、付费/额度、凭据交接、对外发布、越权/不可逆、改目标等硬停才找用户。
5. **搬家文档**：跨会话、上下文快满、交接/换机时必须有 `HANDOFF.md`（目标/边界/验收、完成与未完成、下一步唯一动作、现场路径、坑、子代理/schedule 状态、**凭据与登录方式**）。凭据只写账号、登录方法、存放位置、有效性、2FA 本人动作和换机重登；**绝不写密码、token、cookie、私钥或恢复码的实际值**。

> **P2 更正（2026-12-29，覆盖本文旧免费描述）**：仓库 0.4.0-preview.3 已实现免费 PRW P2 后端/API/检测/路由观测/规则文本与**生产 client.js UI（已同步用户确认的 demo rev.13，未发布 npm；已发布 0.4.0-preview.2 仍为旧行为）**：开启时一次完整检测；FREE_SILENT 零扫描零定时；仅 DEGRADED 每 300s 快检（candidate/negative/unknown，不授 verified、不替换手动 pin）；默认/关闭零扫描；手动优先、Lead 不计触发/不保证免费；自动角色无有效已验证路由时阻止新派发、不付费兜底；FREE_SILENT 下 provider 静默转收费是固有限制。详见 PREVIEW.md、skills/multiagent-pipeline §7/§14。

> **P2 口径**：自动推进看门狗不扫描/不监测免费模型列表（仅插件自有绑定任务 300 秒巡检 + 超时内部拉起）；免费降级快检是免费 PRW 自己的独立策略定时器（仅 DEGRADED、每 300s、与自动推进开关无关），默认/关闭零扫描。
> **圆桌新增：任务划分席（Task-Split）**：提出**任务树**和每层执行形态（并行/脉动/串行）；**优先并行、尽量多进程**，串行/脉动必须写原因。大任务可并行，每个大任务内部还可继续并行/脉动/串行；叶节点规模不得超过当前免费模型已验证最大规模（有证据/账本，无证据先最小块试）。写范围冲突的并行块不允许。输出 `TASK-SPLIT.md`。

## 三层架构

> 完整可编辑架构（2026-12-27）：[文字/Mermaid 版](docs/ARCHITECTURE.md) · [可编辑图形版](docs/ARCHITECTURE.html)（浏览器打开，点「✏️ 开启编辑」可改文字并导出修改版）。
> 想快速看懂：[PRW 一张图（可编辑思维导图）](docs/ONE-PAGE.html) · [简明文字版](docs/ONE-PAGE.md)。

- **顶层 Lead**：确定目标、顶层规划、全过程防漂移/监控、最终验收。
- **执行层**：PM（任务拆解、防漂移、做方案 & 代码）；Review（方案 & 代码审查）；WH（Review 通过后执行并反馈）。
- **监控层（300 秒看门狗）**：检查是否空转、停转、漂移；有异常直接向 Lead 汇报，无异常静默。
- **两条临时线，用完就弃**：圆桌线由 Lead 主持，产出 PLAN-FROZEN.md 后圆桌各席视角立即解散；PRW 线只用冻结案启动，交付/放弃后解散；两线不共用角色/上下文。

## 圆桌席位（0.4.0-preview.3，未发布 npm）

- **默认 6 固定席**：方案席（方案提供者）、安全、用户视角、质疑席、任务划分席、**成本**（压轴，做最小可实现动作审查）——全部固定参与，**不可移除/停用/改名/移动**（UI 复选框锁定、无移除按钮；写 API 对默认席的 toggle/remove 一律 400 `roundtable_seat_fixed`）。**主持人由 Lead 兼任并显示**（不是默认席位、不占席、不替代方案席起草、不负责挑错）。
- **自定义席位**：名称* + 角度/关注点* + 可选提示词（名称≤30 / 角度≤80 / 提示词≤600 字，屏蔽控制字符，重名/保留名拒绝，最多 12 席）；先共用当前模型，只改角度/提示词；可新增/停用（启用）/移除；增删在**下一轮生效**、不打断当前圆桌。API 只支持 `add` / `toggle` / `remove`（无改名/改角度端点）。自定义提示词从属于规则、默认 6 席职责与安全底线，不得替代默认席或授予执行/派发权限。
- **圆桌页（侧边栏第 2 个页签）**：5 个页签=项目进度 / 圆桌 / 证据池 / 设置 / 留言板；daily-mode 仍隐藏 PRW 入口/面板（不渲染圆桌）。圆桌页显示主持人行、真实席位卡片（名称/角度/职责/状态/提示词摘要）、新增表单与校验、下一轮参与摘要、本轮参与快照、各席真实记录与冻结记录；无记录时显示「尚无圆桌记录（待命）」，不显示任何演示假数据。子会话只读（控件禁用）。
- **持久化（按任务）**：`<task>/roundtable/seats.json`（自定义席配置，schemaVersion 1 + revision + updatedAt + custom[]；默认 6 席不存文件；原子写：同目录临时文件 + rename；损坏 → fail-safe 回默认 6 席并告警、写动作 409 `roundtable_seats_corrupt` 不覆盖损坏文件）；`<task>/roundtable/ROUNDTABLE.json`（Lead 写：`current{round,status,seats,records[]}` + `frozenRounds[]`；`current.seats` 与 `frozenRounds[].participants` 是**开轮快照**=默认 6 席 id + 当时已启用自定义席 id，整轮固定；`records[].seatId` 必须属于当轮快照；缺默认席→如实告警不补造；损坏→如实提示不可读、不显示进度；不做写 ROUNDTABLE 的 API）。格式见 `skills/prw-decision/SKILL.md` 与 `docs/SIDEBAR-V2.md` v2.4。
- **Host API**：`GET /api/prw-progress/roundtable-seats?sessionId=&id=`（live PRW 根或子会话可读，子会话 `writable:false`；daily/非 PRW/未知 403 `roundtable_seats_scope_unavailable`；未知任务 404 `roundtable_seats_task_unavailable`）；`POST /api/prw-progress/roundtable-seats {sessionId,id,action:"add"|"toggle"|"remove",...}`（仅 live PRW 根可写：`resolveLiveRoot` 且 `!isChild && rootId===sessionId`；只读白名单字段，额外 scope 字段忽略；同意门未过 403 `consent_required`）。错误码：`roundtable_seat_invalid`(400)、`roundtable_seat_action_invalid`(400)、`roundtable_seat_fixed`(400)、`roundtable_seat_name_taken`(409)、`roundtable_seats_limit`(409)、`roundtable_seat_not_found`(404)、`roundtable_seats_corrupt`(409)。`route()` 的错误序列化做加法修复：`err.code` 存在时 JSON 附加 `code`（既有 `/models`、`/free-prw` 的 coded 4xx 现在也带 code；未挂 code 的错误响应不变）。
- **圆桌流程与多子代理**：Lead 做圆桌时读任务席位配置并写 `ROUNDTABLE.json`（规则已同步到 `skills/multiagent-pipeline`、`skills/prw-decision`、Lead 角色 prompt、`cordis.patch.yml` persona、README 与全局 AGENTS/skills）；各席是 Lead 组织的席位视角并如实记录，不新增派发工具/后门；若用现有受控能力取独立子代理意见须在记录如实标注。执行角色 PM/Review/WH 不进圆桌默认席位；圆桌不执行。**含自定义席的真实 Lead 圆桌执行（真实模型会话）未端到端验证**；已做的是规则文本/prompt/cordis 断言 + Node 假 React/stateful 测试（demo 本身有 headless Edge CDP 23/23（demo rev.4）；生产 UI 未做 headless CDP，也未在真实桌面 DSH GUI 重载验证，需重载插件后由用户/Lead 确认）。
- **测试**：`test/prw-roundtable-seats.test.mjs`（unit：6 席固定/校验/增删停/原子写/损坏 fail-safe/快照语义/ROUNDTABLE 读取）、`prw-roundtable-seats-host.test.mjs`（Host API/作用域/同意门/额外字段忽略/快照不被配置改写/route code 加法修复）、`prw-roundtable-ui.test.mjs`（假 React 渲染：固定席锁定、主持 Lead、自定义增删停、真实记录/无假数据/损坏/只读/无旧称呼）、`prw-roundtable-stateful.test.mjs`（hooks + mock fetch：GET/POST 真实 body、客户端校验、服务端 409 不乐观、轮询不冲表单、损坏/只读）、`prw-roundtable-docs.test.mjs`（版本/现行文档/规则/全局/旧术语扫描/ demo 哈希）；旧 `prw-sidebar-v2-{ui,stateful}`、`prw-g1-instructions`、`daily-mode-static` 断言同步 5 页签/新文案。

## 包含

- **4 个技能（随包交付）**
  - `multiagent-pipeline` — PRW 主流程：圆桌入口、角色、自驱、看门狗、RUNBOOK/RESUME、搬家文档、L0 安全边界、硬停（仅 PRW）。
  - `prw-decision` — 圆桌方法：Lead 主持；默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本，成本压轴做最小可实现动作审查）+ 自定义席；各席只从本席视角充分发言、不替其他席位权衡；质疑席提有证据的新异议；成本席在其他席位发言后逐项审查/提问，要求证据证明提议不可再精简；无新成立异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据→冻结 `PLAN-FROZEN.md`；不套 PRW（仅 PRW）。
  - `review` — Review 的方案 & 代码审查：实施计划门 + 代码/产物门（仅 PRW）。
  - `daily-mode` — 日常模式操作指引：查证→最短可行步骤→实际验证→简明报告 + 安全确认（只服务日常模式；daily 的 `tool-skill.excludedSkills` 排除上面三个 PRW 流程技能）。
- **2 个并列、独立的用户可选 Agent 预设**
  - `prw-lead`（显示名 **PRW**；保留 id 兼容旧 `prw-lead` 根会话）。顶层 Lead、PM、Review、WH 与未来角色都是 PRW **内部角色**（`lib/prw-roles/*.mjs` + `lib/prw-role-table.mjs` + `lib/prw-role-runtime.mjs` 在 `agent/created` 装配职责段与继承工具掩码），**不再注册为 DSH Agent preset**、不出现在名册/模式列表。内部派发只用 PRW 自有工具 `prw_delegate({role, task, label?})`：`lead → pm`、`pm → review | wh`；`review/wh` 为叶子不可再派；旧 `subagent`/`agent_preset` 枚举已删除（旧四 preset 现状已移除，见 `docs/MIGRATION-SINGLE-ENTRY.md`）。
  - `daily-mode`（显示名 **日常模式**，order 30）：**不是 PRW**。单一直接执行者；不挂 PRW 角色工具/派发/子代理控制，不装配 PRW 角色；工具面为通用文件/终端/搜索/jobs/普通 schedule/goal/web/cordis/skills/plugin manager/market/document/todo/ask-user/present 等（按最小可行配置）。PRW 的 `prw-lead` 唯一入口语义不变。

## 安装与开始

要求：DSH `^0.4.0-rc.1`，Node.js ≥20。

```sh
dsh plugin --profile web add dsh-prw
```

标准安装直接解析 `latest` → 0.5.0，**无需 `@beta`**（`dsh-prw@latest` / `dsh-prw@beta` 现在也都是 0.5.0）。DSH 桌面版在 **「插件」页** 按包名 `dsh-prw` 安装/更新：已安装旧版时执行「更新」（或刷新后重启 DSH；以 DSH 版本界面为准）。安装后**重启 DSH**（或由官方 `plugin_manager` 重载），新建会话在模式选择器里选 **PRW**（`prw-lead`）或 **日常模式**（`daily-mode`）：
- 选 **PRW**：把任务告诉它 → 它先走圆桌规划 → 质疑席无新异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据 → 冻结 PLAN-FROZEN → 再进 PRW 执行（不再有 PM/Review/WH 模式可选）。
- 选 **日常模式**：直接说单点事务目标 → 它查官方手册/帮助/本地文档 → 用最短可行步骤操作 → 实际验证 → 简明报告。见下节。

### 无代理 / 中国大陆网络安装

安装卡点通常是 npm 源的可达性：插件包本身**无 dependencies、无 install 脚本、运行时不下载 GitHub 文件**，只要能连上 npm 源（npmjs 或国内镜像）即可。没有代理的机器可任选一种方式：

1. **临时使用国内镜像（只对当前终端生效）**，再执行标准安装：
   ```powershell
   $env:NPM_CONFIG_REGISTRY = 'https://registry.npmmirror.com'
   dsh plugin --profile web add dsh-prw
   ```
   ```sh
   # Bash / sh
   NPM_CONFIG_REGISTRY=https://registry.npmmirror.com dsh plugin --profile web add dsh-prw
   ```
2. **写入该机 `~/.npmrc`**：加一行 `registry=https://registry.npmmirror.com`，然后执行 `dsh plugin --profile web add dsh-prw`。
3. **直链下载 tgz**：直接从国内镜像下载 [`https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.5.1.tgz`](https://registry.npmmirror.com/dsh-prw/-/dsh-prw-0.5.1.tgz)（离线时可先拷到目标机器）。
4. **DSH 桌面「插件」页**：按包名 `dsh-prw` 安装/更新（执行「更新」或刷新后重启 DSH；以 DSH 版本界面为准）。

镜像状态（2026-12-31 核实）：`https://registry.npmmirror.com/dsh-prw` 已同步，dist-tags `latest = 0.5.1`、`beta = 0.5.1`；0.5.1 tarball shasum 以 `npm view dsh-prw@0.5.1 dist.shasum` 或镜像页面为准（不在此写具体 shasum）。

安全提示：不要关闭 SSL 校验、不要改 hosts、不要安装来源不明的“加速工具”；只从 npmjs 或上述镜像获取包。安装或更新后**重启 DSH**，新建会话在模式选择器里选 **PRW** 或 **日常模式**（见上）。

> **版本（2026-12-31 更新）**：**dsh-prw 0.5.1 已发布于 npm latest 与 beta**（2026-12-31）`@latest` 直接得到 0.5.1，无需 `@beta`。**0.5.0（以及更早）是历史版本**；**0.3.0 是旧 latest 历史**；**旧 beta 0.4.0-preview.2** 仍是历史旧行为（记录见 CHANGELOG）；0.4.0-preview.3 从未发布（未发布历史快照，已并入 0.5.0）；旧 dsh-pjw@0.2.0 已 deprecated（Legacy-migrate-to-dsh-prw）。本次发布后文档状态更正只进 GitHub，不再 npm 发布（0.5.1 tarball 已定格；README/描述以 GitHub 最新为准）。

## 日常模式（daily-mode）

与 PRW 并列、独立的用户可选模式（preset id `daily-mode`，显示名「日常模式」，order 30）。用户**明确选择**该模式的新会话才运行；不按消息内容自动切换，不把 PRW 会话改造成日常，也不在日常里降级回 PRW。

- **适用**：安装/卸载/升级、配置、整理/删除文件、日常干活、总结/归纳、写文件、日常文书等单点事务。
- **它怎么做**：单一直接执行者——先查官方手册/帮助/本地文档/源码或配置（需要 DSH 事实时用 `dsh-doc`；日常操作指引是 `daily-mode` skill）→ 用最短可行步骤完成 → 实际验证（退出码、读回、测试、实际输出）→ 简明报告做了什么、验证结果与未尽事项。
- **不做什么**：不启用圆桌、`PLAN-FROZEN.md`、PRW/PM/Review/WH、Review 门、任务看门狗或 PRW 进度日志；不创建 `task.md`/`STATUS`/PRW 任务产物；不调用 `prw_delegate`；不挂 `prw-role-toolkit`、`prw_delegate`、`tool-subagent-control` 或任何 PRW 角色机制；不挂通用 subagent/workflow 派发工具。保留 DSH 普通 `schedule`/`goal` 工具，但不会把它们变成 PRW 看门狗（日常模式不设/不运行 300 秒巡检）。
- **PRW 技能隔离（R2）**：日常 preset 的 `tool-skill.excludedSkills` 按名排除 `multiagent-pipeline`、`prw-decision`、`review`（含用户目录/全局同名副本）；真实模型可见 catalog、`skill` 显式加载与 `/name` 用户手势均不注入三件套；保留 `dsh-doc` 等通用官方助手并新增 `daily-mode` 指引。PRW 的 catalog 不新增 `daily-mode`（PRW 的 `excludedSkills` 追加该名，保持改前可见集合一致）。
- **Host 自动拉起隔离（R1）**：`[PRW 自动拉起]` 超时续跑只服务 `prw-lead`（含其子代理）；`daily-mode` 与其他模式的超时不会收到该提示，PRW 既有自动拉起保持。
- **进度 UI 隔离（R3）**：日常会话的标题栏不渲染「PRW 进度」按钮；若从右栏手动打开该标签页，只显示中性提示「PRW 进度仅用于 PRW 模式。」，不显示任务日志/Review 规则/免费 PRW 等控件，也不请求 PRW 进度 API。PRW 会话（及未知/无投影会话）保持原按钮/侧栏。
- **安全确认（最低边界）**：不可逆操作、删除数据、覆盖有内容的文件、批量修改、管理员权限/UAC/2FA、付费/额度、对外发送/发布前，先向用户说明并取得明确确认；2FA/登录/验证码由用户本人完成，不索取/不代填/不绕过；不绕过权限、不泄露凭据。这是 persona/操作指引的**行为边界**，配合 DSH 原生审批/沙箱；**不是本插件强制的安全沙箱，也不声称真实模型 100% 遵从**。安全/权限/隐私/用户确认规则不因日常模式豁免。
- **全局 AGENTS 豁免**：`~/.dsh/AGENTS.md` 仅对活动模式为 `daily-mode` 的会话豁免本文件/skills 中的强制 PRW/先圆桌/PLAN-FROZEN/PM/Review/WH/看门狗/Review 门等流程条款；仅豁免流程，不豁免安全/权限/隐私/用户确认；其他模式（含 `prw-lead`）不受影响。`强制 PRW` 条首句有指向该豁免段的例外指针。
- **未实测边界**：隔离 `DSH_HOME` + 本地 mock LLM 的真实 DSH 运行证明 roster/prompt/tools/skill 目录/最小文件往返/超时正负/UI 条件分支；**真实 profile 上的真实模型对话、真实 GUI 视觉与真实模型对安全确认的遵从率没有保证**（能否实测以任务 `WH-REPORT.md`/`verify` 为准；未做即列未验证）。真实 profile 生效需由官方 `plugin_manager` 重载（或重启 DSH）。

## 边界

- 2 个并列用户 preset（唯一 PRW `prw-lead` + 独立日常 `daily-mode`）+ PRW 内部角色运行时 + 3 个 PRW 技能 + 1 个日常指引；Host 半体提供侧边栏进度/日志/反馈路由与仅 `prw-lead` 的超时自动拉起（无独立 UI 面板、无额外后台进程）；Client 半体注册侧边栏视图并仅对日常会话隐藏/中性化 PRW 进度；不含模型/API Key/额度；无运行时依赖、无安装脚本、无遥测、无网络请求。
- 提示词级治理，不是 OS 级安全沙箱；实际权限来自 DSH preset/工具配置。官方手册优先、隐私/凭据不泄露、未授权不付费/不可逆。
- 隔离 DSH 0.3.0-rc.4（独立 `DSH_HOME`）+ 本地 mock LLM 已实测生产 bundle：新会话角色装配、旧 `prw-lead` 根冷恢复、PM 子代理两进程冷恢复、嵌套等待 fast/timeout 续等、授权拒绝、5 注入点 fail-closed、`daily-mode` roster/prompt/tools/skill 隔离/最小文件往返/超时正负（`test/prw-single-entry-*.test.mjs`、`test/daily-mode-*.test.mjs`，证据在任务目录 `work/**`）。**未在真实 profile/Web UI 上做真实模型端到端验证**；真实模型对等待硬规则与安全确认的遵从率、真实 timeout 事件对 PRW 子代理的端到端自动拉起、office skill 激活后 `document_*` 在真实桌面的调用也未在真实模型上端到端实测（隔离 overlay 的 document 激活证据见 `PM-COMPLETION-REPORT.md`/`verify`）。
- 插件只包含以上 4 个技能（3 个 PRW + 1 个 daily-mode 指引），不携带旧版审查评分、旧版打回规则或历史复盘文档；daily 模式排除三个 PRW 流程技能。



## 上实机前校验（项目 001）

插件现在包含可离线执行的 preflight 校验器，可在上实机前检查 Review 五维评分与任务划分：

```sh
node --test test/*.test.mjs
node bin/prw-preflight.mjs review templates/review-L2.example.json
node bin/prw-preflight.mjs task-split templates/task-split.example.json
```

详见 `docs/PROJECT-001-PREFLIGHT.md`。未过这些确定性检查，不进实机。

## 实时侧边栏视图

重启/重新加载插件后，新建或打开一个会话，点击会话标题栏的 **「PRW 进度」** 按钮，右侧栏会出现进度标签页（每 5 秒自动刷新）：

- 项目下拉框（扫描当前工作区 `.dsh/tasks/*/status.json`）；
> **P2 口径（0.4.0-preview.3 已实现后端+生产 UI，未发布 npm；已发布 0.4.0-preview.2 仍为旧行为）**：免费 PRW 开关 `status.freePrw:true` 表示本次运行启用了免费策略（可能是 FREE_SILENT 或 DEGRADED 混合态），不等于全员免费/永久免费；旧 `status.freePrw:true` 无活动 plan 仅显示“旧 status.freePrw 标记·未生效（不产生活动计划，以当前免费状态为准）”；默认可能收费；仅 PM/Review/WH 新派发子代理适用，Lead 不写/不保证免费。生产 UI 显示开关五态+开启失败、逐角色实际/有效路由与来源、重新验证/取消/改选候选（真实 API）、Lead 只读实际路由；已发布 0.4.0-preview.2 的 UI 仍是禁用旧文案（历史）。
- **自定义 Review 规则**：右侧栏提供输入窗口，保存到任务目录 `REVIEW-RULES.md`；规则只能加严，不可覆盖/放宽 `PLAN-FROZEN.md`、验收判据、官方手册和安全红线。
- 当前阶段、百分比进度条、当前步骤/下一步、阻塞项；
- 任务块状态表；
- 最近项目日志，可筛选查看；
- “记一条项目日志”表单（角色、类型、内容、证据）。

Host 侧提供 `/api/prw-progress/tasks`、`/api/prw-progress/task?id=...`、`/api/prw-progress/log`、`/api/prw-progress/free-prw`；Client 侧注册 `sidebar.right.pane.tab` 与 `conversation.session.header.actions`。状态保存到任务目录的 `status.json`，日志写入前经过敏感值脱敏。

## 用户反馈（本机生成 → GitHub Issues）

在「PRW 进度」侧边栏底部展开 **「反馈 / 遇到问题」**：

- 类型：Bug / 功能建议 / 使用问题 / 其他；填写标题、描述、复现步骤、预期结果、可选联系方式。
- 默认勾选附带：环境信息（插件/DSH 版本、Node、平台、User-Agent）、当前项目进度摘要、最近 20 条项目日志；都可取消勾选。
- **不附带**完整对话记录、其它任务或凭据原值；生成的 Markdown 会先脱敏。可展开预览。
- 点「生成反馈包」只保存到本机 `<workspace>/.dsh/feedback/feedback-YYYYMMDD-HHMMSS.md`，并显示「复制完整反馈内容」与「打开 GitHub 新建 Issue」。
- **不会自动上传或提交**；只有用户点击 GitHub 页面上的提交按钮才会公开。

公开反馈入口：[GitHub Issues](https://github.com/c27g58byzd-dev/prw/issues)（已配置 Bug / 功能建议模板）。敏感或安全反馈不要发公开 Issue：只保存本地包并走私密渠道。Host API：`POST /api/prw-progress/feedback`。

## 项目进度与日志

每个任务目录可放 `status.json`（title / stage / percent / current / next / blocks / blockers / updated）和 append-only 的 `PROJECT-LOG.jsonl`（ts + actor + type + message + evidence/data；token/password 等敏感值自动脱敏）。CLI：

```sh
node bin/prw-progress.mjs show <task-dir>
node bin/prw-progress.mjs log <task-dir> --actor Lead --type stage --message "stage done" --evidence "RESULT.md"
node bin/prw-progress.mjs analyze <task-dir>
node bin/prw-progress.mjs render <task-dir>   # 生成可读的 PROGRESS.html
```

## 免费模型识别与 ≥100B 门槛

`lib/prw-free-models.mjs` / `bin/prw-free-models.mjs` 只根据**当前目录快照**判断，不联网：

- 覆盖已配置的 OpenRouter、Vercel AI Gateway、OpenCode Go、**NVIDIA Free Endpoint**（不能只扫一个 provider 就宣称没有免费模型）；
- **免费**：OpenRouter / Vercel / OpenCode Go = 输入价和输出价都严格为 0；NVIDIA `/v1/models` 无价格字段，以 `https://build.nvidia.com/models` 明确标出的 **`Free Endpoint`** 为准（当前 28 个；普通可下载≠免费端点）；名字带 `free` 不算证据，价格缺失且无 provider 免费声明不算免费；
- 只取可用的通用文字聊天候选；音乐/embedding/decision/只输出 tool-call 的专用模型、路由别名不选；
- **≥100B 按总参数**（MoE 总参数；激活参数不能冒充总参数）；参数证据取目录描述、canonical id 或 Hugging Face safetensors total；无证据（`null`）不选；
- 静态通过只是候选，派发前必须对候选实测；`429`、`404`、`400`（隐私开关拒绝）等都记 `blocked`，不能自动选。

```sh
node bin/prw-free-models.mjs <snapshot-dir> [--bench <probe.json>] [--ledger <ledger.json>]
# snapshot-dir 内含 catalog-openrouter.json / catalog-vercel-ai-gateway.json / catalog-opencode-go.json / catalog-nvidia.json
# 以及可选的 parameter-evidence.json、nvidia-free-endpoints.json（Free Endpoint 列表）；输出 free-models-report.json
# 若目录有 model-capability-bench.json 或传 --bench，还会输出 model-capability-ledger.json
```

**评分已固化进检测脚本**：`lib/prw-model-capability.mjs` 复用 `lib/prw-review.mjs` 的五维权重与 `evaluateReview`，不再另抄一套权重。四题探针的锚定：

- 方向 = 50 + 25×正确推理题数（2 题）；
- 可行性 = 50 + 25×通过 JSON 格式与工具调用题数（2 题）；
- 工程 = 100 − 耗时惩罚（成功任务中位 >5s−10、>30s−10、>90s−15）− 每次失败/超时 25（下限 0）；
- 风险成本 = 默认 70（隐私/保留条款未全核实）；有明确 contributor 训练条款的 Vercel Beam = 60；可由 `riskCostOverrides` 覆盖；
- 交付 = 完全按要求格式完成的任务数 ×25（4 题）；
- 总分 = Σ(分×权重%)，同时给出 L2≥85 / L3≥90、方向/可行性≥75 的参考判定。成功任务少于 3 个的模型写 `BLOCKED` 不评分；静态 ≥100B 但没进探针的候选也列入 `blocked`。

这是初评/能力账本，不是 PRW Review 的 PASS 结论；使用前仍需真实角色试用复评。

2026-12-26 自测（这些快照）：静态 ≥100B 候选 12 个（原 6 + NVIDIA 6）；真实 smoke 返回 `PRW_FREE_OK` 的有 5 个：
OpenRouter `prime-intellect/intellect-4:free`（284.33B）、OpenRouter `nvidia/nemotron-3.5-super-vl:free`（124.45B）、
Vercel AI Gateway `reflection/beam-contributor`（501.27B）、
NVIDIA `nvidia/nemotron-3.5-super-vl-120b-a12b`（124.45B）、NVIDIA `z-ai/glm-5.3-flash`（321.32B，约 70 秒）。
OpenRouter 两个与 Vercel Beam、NVIDIA `z-ai/glm-5.3-flash` 已在当前 profile 的 subagent allowedModels；NVIDIA super-vl 原已在列表。
同时从 allowedModels 移除了未知大小的 Iceman、已非免费/失效的 SubQ `-free`、以及 30B 的 Lightning free（保留该模型自身配置，仅不允许子代理自动选）。
`z-ai/glm-5.3:free` 静态 753.33B 但两次 429，`openrouter` `nvidia/nemotron-3-ultra-550b-a55b:free` 404，
`opencode-go/beam-contributor` 400（训练数据隐私开关未开），均不能自动选。
NVIDIA 其余：`minimaxai/minimax-m3.1-flash`（220.49B）和 `moonshotai/kimi-k3.1-pro`（2.78T）180 秒超时；
`nvidia/nemotron-3-ultra-550b-a55b`（560.52B）404；`stepfun-ai/step-5-preview`（604.34B）和 `thinkingmachines/inkling-2-small`（594.05B）150 秒超时，均暂 blocked。

## 本轮失败自动拉起

本轮运行失败（包括 `request timed out`、中断退出）不是硬停：Lead/监控线应在当前会话**立即重试并从已记录的中断点恢复**，不等用户点「继续」，也不等下一次 300 秒看门狗巡检。先短冷却同参数重试一次；仍失败则按已授权换模型或重开角色；每次写 `issue` / `decision` 项目日志。看门狗是保底，不是恢复的触发前置条件。只有外部硬停或多次重试仍不可恢复才 `BLOCKED`。

Host 插件已落代码：监听 `agent/error`，判定 timeout 类错误后等待当前 activity 到 `agent.whenIdle()`，立即 `agent.followup()` 注入 `[PRW 自动拉起]` 续跑消息（source `prw-auto-resume`）；每个 agent 10 分钟内最多自动拉起 3 次，防止坏 provider 无限循环。**仅活动 preset 为 `prw-lead` 的 Agent（根或其子代理）触发**；`daily-mode` 与其他模式超时被忽略、不注入该提示、不消耗 PRW 限流计数（R1）。单元测试覆盖超时判定、限流、preset 过滤正负对照；真实隔离超时正负对照的证据见任务 `work/evidence/isolated/timeout-*/assertions.json`（能否实测以报告为准）。

## 许可证

**MIT + No Capture License (MITNC-1.1)**，见 [LICENSE](LICENSE)（版权署名 `James and PRW contributors`）。

说明：MITNC-1.1 主体沿用 MIT 的使用、修改、分发与商用许可，但排除对公共知识设置不对称研究限制/ VIP 门槛的受控集团（详见 LICENSE Section 2）；它是**源码可用（source-available）许可，不是 OSI 批准的开源许可证**。已发布的历史版本（npm `dsh-prw@0.4.0-preview.2` 及更早）仍按当时随包附带的 MIT 许可分发；从本仓库当前版本起的新版本采用 MITNC-1.1。本许可不是法律建议，正式商用/分发前建议咨询专业人士。

---

## 2026-12-27 单入口与内部角色运行时（当前现状）

- 用户只看到一个 PRW 模式：唯一 PRW 全局 DSH preset `prw-lead`（显示名 **PRW**）；另有并列独立、非 PRW 的 `daily-mode`（日常模式）。`prw-pm`/`prw-review`/`prw-wh` 不再是 DSH preset，也不在名册/模式列表。
- PM / Review / WH 是 PRW 内部角色（`lib/prw-roles/*.mjs` → `lib/prw-role-table.mjs`）。Host 侧 `prw_delegate({role, task, label?})` 按角色树授权（`lead→pm`；`pm→review|wh`；review/wh 为叶子不可再派；未知/越级/自派/冒用创建 child 前拒绝），先耐久登记 `childId→role`（`$DSH_HOME/prw/role-identities.json`，默认值；可用 `PRW_ROLE_STORE` 覆盖）并用预保留 `childId` 调 DSH `ctx.subagents.startActivation({provider:'spawn', delivery:'parent'})`，**不传 agentPreset**；子代理仍是 DSH 托管本地可续子代理（child Agent+Session、catalog、容量、消息、冷恢复）。
- 运行期 `agent/created`（新建与冷恢复共用、串行、首步前）按 Agent 自己的持久角色记录装配：`agent.ctx.systemPrompt.section` 叠加 `prw-role` 段 + `agent.ctx.tools.restrict({allow})` 收窄继承工具；装配失败抛错使创建/恢复失败（fail-closed），不会以完整工具集起跑。未知/缺失身份的子代理 fail-closed。
- 单 preset 继承面=旧四角色工具**真并集**（补旧 Lead 缺的 `tool-document`，保留 `tool-subagent-control`：`wait_agent/list_agents/send_message` 可用，`interrupt_agent` 仅在宿主开启 `interrupt` 时提供（当前配置 `interrupt:false`，**当前不提供**，运行时审计 `droppedUnknown` 含它）；旧 `subagent`/`agent_preset` 由 `prw_delegate` 取代）。**N1 机制证据**：`tool-document` 是 per-Agent provider，`document_*` 在 office skill 激活/历史声明后才出现；运行时用 DSH `tools.restrict({allow})` 的继承面校验预置入 allow（`providerGated`，生产实测 PM：`web_search` + `document_convert/recalculate/render`；`web_fetch` 在首轮可见面），不会因首轮不可见而判缺；必需工具确缺则 fail-closed。**未端到端实测**：没有实际加载 office skill 后再请求确认 `document_*` 出现在 PM/Review/WH 的 schema 或被调用；当前证据是 DSH `restrict` 接受其继承注册与 DSH 源码机制，不称“激活后已实测可用”。
- 工具掩码只保证被掩继承工具 schema/条目不可见、直接调用派发前被拒；scope 自身注册/inclusion、独立提示文本/skill 目录、PTC `run_code` 不在承诺内（PRW 单 preset 默认 native 根）；是角色约束，不是安全沙箱。
- **等待/通知**：中间角色（Lead 对 PM、PM 对 Review/WH）在所需结果到齐前必须保持至少一个在途 `wait_agent`；一次返回（超时/无关输入）≠完成，未到齐须续等，不得派完即结束轮次。`parent` 完成通知只在结算时直接父在线、fiber ACTIVE、同树且未进入 closing 时有 DSH 投递路径；离线/已释放/非同树/closing 不保证、无升级/重试/补发。U9 实测=真实 DSH 0.3.0-rc.4 运行时+隔离脚本化 mock 模型（正向 fast/timeout 续等、负向不等待丢失对照）；它不是任意模型遵从率证明，也不构成通知必达，本版本未实现 (b) 持久中继。
- **升级/兼容**：任何日志记录过 `prw-pm`/`prw-review`/`prw-wh` 的会话（含历史手动选的根会话）不可再冷恢复；旧 `prw-lead` 根可恢复；旧日志只读保留。详见 `docs/MIGRATION-SINGLE-ENTRY.md`。
- 测试：原 40 测试保持通过；新增 `test/prw-role-schema.test.mjs`、`test/prw-roles.test.mjs`、`test/prw-role-identity.test.mjs`、`test/prw-delegate-policy.test.mjs`、`test/prw-role-assembly.test.mjs`、`test/prw-role-runtime.test.mjs`、`test/prw-delegate-tool.test.mjs`、`test/prw-host-wiring.test.mjs` 与 `test/prw-single-entry-{lifecycle,enforcement,negative,compat,nested-wait}.test.mjs`（后五组在隔离 `DSH_HOME` 启动桌面自带 dsh CLI + 本地 mock LLM 实测生产 bundle；原始证据见任务目录 `work/regression/**`，旧任务证据不再被写入）。另新增 `test/daily-mode-{static,r1,ui,isolated,timeout}.test.mjs` 与 `test/fixtures/daily-mode/lifecycle/harness.mjs`（静态/单元/UI 条件/隔离运行/超时正负；证据见任务 `work/evidence/**`）。未在真实 profile/Web UI 上以真实模型切换验证（真实重载只由 WH 在产物门 PASS 后用官方 `plugin_manager set_bundle`，结果见任务 `WH-REPORT.md`/`verify/**`）；侧边栏 6 条路由/自动拉起保留既有测试。


## 包名与仓库变更（2026-12-28）

- 当前 npm 包 / DSH 插件 ID：`dsh-prw`；GitHub 仓库：`c27g58byzd-dev/prw`（用户 c27 账号下的 new public repo；旧 `dsh-pjw` 仓库名/地址仅作历史，不再作为安装或反馈目标）。
- 旧 npm 已发布包 `dsh-pjw`（0.2.0，2026-12-26）只作为历史说明保留；**新安装、升级来源、反馈上传目标都不再使用 dsh-pjw**。本地工作目录暂可仍名为 `dsh-pjw`（不参与包身份）。
- 插件数据目录 `$DSH_HOME/prw/`、preset id（`prw-lead` / `daily-mode`）、显示名 PRW 不变；显示偏好 localStorage 键改为 `dsh-prw.ui-prefs.v1`（旧偏好回默认）。
- 条款版本升至 `2026-12-28.2`（seed 改为 dsh-prw-terms），hash 变化使旧 consent 记录变为 outdated：**重启加载新插件后需要重新阅读并同意**（本机 `$DSH_HOME/prw/consent.json` 路径不变但版本/hash 已更新）。

## 免责声明与使用条款（草案）

> 与 `lib/prw-terms.mjs` 同源；条款版本 2026-12-28.2，SHA-256 `442b10e33f4148e7f5d2a22b7ec0da7cc238ea8e118b5187a8e4256b1755a3a2`。首次使用/版本变化须在侧边栏通过同意门（主动勾选 + 点击同意）；不同意则插件功能停用；记录为本机 `$DSH_HOME/prw/consent.json`（version/hash/acceptedAt）。

- 1. 开发辅助工具：本插件/项目为开发辅助工具，按“现状（as is）”提供，不保证生成内容的准确性、完整性、适用性、结果或任何收益，也不构成法律、金融、投资、税务、医疗等专业建议。
- 2. 禁止违法用途：不得使用本工具开发、协助或运营违法项目，包括但不限于诈骗、非法集资、洗钱、赌博、恶意软件，以及未取得许可的金融、支付、信贷、证券、保险等受监管业务；发现相关需求应立即停止使用与协助。
- 3. 用户自行负责：用户对使用本工具形成的方案、代码、部署、交易和运营结果自行负责，包括金融/投资亏损、数据或利润损失、第三方索赔等。措辞不排除法律不得排除的责任（如故意、重大过失等），也不为违法用途兜底。
- 4. 持牌专业审查：金融、投资等高风险或受监管业务，须自行取得相应许可并咨询持牌专业人士，由用户自行承担合规责任。
- 5. 非法律意见：以上为产品提示与使用条款草案，不替代律师审阅；正式发布前须由专业人士专业审阅，并按适用法律允许的责任范围为限。

以上为产品提示与使用条款草案，不是法律意见；正式发布前建议专业审阅。
