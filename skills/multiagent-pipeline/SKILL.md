---
name: multiagent-pipeline
description: "PRW v0.8 自驱精简流程：固定先圆桌规划（不走 PRW，Lead 主持，默认 6 固定席 + 自定义席，质疑席无新成立异议 + 成本席最小可实现动作问题全部闭环 + 所有保留提议有不可再精简证据才冻结 PLAN-FROZEN），之后才走 PRW 执行（Lead/PM/WH/Review）；默认 5 分钟看门狗、无人值守续跑、搬家文档和硬停规则。"
---

# PRW 多智能体流水线 v0.8（自驱精简）

取舍：**安全 → 时效 → 效费比**。真实、不越权、不泄密、不伪造。默认自己推进，不因常规问题停下等用户。

## 两条临时线，用完就弃（2026-12-26 用户定）

- **圆桌线（规划）**：由 Lead 主持；默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本，成本压轴做最小可实现动作审查）+ 已启用的自定义席参与；只审方向和可行性，产出 `PLAN-FROZEN.md` 后**立即解散**。各席视角、对话和临时上下文不进入 PRW 执行。
- **PRW 线（执行）**：只以冻结的 `PLAN-FROZEN.md` 为输入启动；交付或放弃后**立即解散**临时角色。PRW 的角色与实例不复用到下一个任务，也不反过来重开圆桌。
- 两线**不是同一条流程/同一会话链**；唯一接口是 `PLAN-FROZEN.md`（续跑/交接时加 `HANDOFF.md`）。不跨线保留角色、不共用一个子代理上下文。

## PRW 线的三层架构（2026-12-26 用户定）

- **顶层：Lead（主会话，对用户负责）**：确定目标、顶层规划、全过程防漂移、全过程监控；主持圆桌、最终验收、异常裁定、向用户回报。
- **执行层：PM / Review / WH**
  - **PM**：任务拆解、防漂移、做方案 & 代码；按 Review 反馈修改；维护任务计划/RUNBOOK/decision-log。
  - **Review**：方案 & 代码审查——实施计划门与代码/产物门；只按 `PLAN-FROZEN.md`、验收判据、官方手册、证据判 `PASS / FAIL / BLOCKED`；不重审方向和可行性。
  - **WH**：在 Review 通过后执行（运行、落盘/交付、验证），反馈只报 Lead；不给自己判 PASS、不绕过审查、不派代理。
- **监控层：看门狗（300 秒 / 5 分钟）**：只检查是否**空转、停转、漂移**；发现“是”**直接向 Lead 汇报**；无异常就**静默**，不打扰、不刷屏。看文件 mtime、子代理状态、日志/消息、范围/目标偏移；不写业务代码、不改方案。
- 三层职责不互相替代：Lead 顶层决定，PM/Review/WH 在各自职责内执行，监控层只向 Lead 报异常。监控层同样过证据门槛和最小可行性原则。

## 0. 固定入口：先圆桌规划，后 PRW（用户定死）

1. **圆桌（方案形成/冻结）阶段——不走 PRW**：Lead 主持（兼任，不占席、不替代方案席起草、不负责挑错）；**默认 6 固定席**=方案席（方案提供者）、安全、用户视角、质疑席、任务划分席、成本（成本压轴，做最小可实现动作审查）；另有任务级自定义席位（`<task>/roundtable/seats.json`；可新增/停用/移除，增删下一轮生效，自定义席排在成本席之前；默认 6 席不可移除/停用/改名/移动）。方案席起草方向与可行性方案（实际问题/目标边界/主要路线；关键前提与证据/资源约束/备选路线）并逐条回应修订；安全/用户视角提建设性要求与改进；质疑席只提**有证据的新异议**（方向不成立、问题不对、前提/证据不足、资源约束不可行等）；任务划分席给出任务树与并行/脉动/串行形态；**成本席在其他席位充分发言后，逐项审查/提问各方提议，要求提案席拿出证据证明无可再精简空间，成本席问题全部闭环且所有保留提议有不可再精简证据才冻结 `PLAN-FROZEN.md`**。工程实现、安全方案、交付格式、验收执行、排期等**不进入圆桌**，由 PRW 阶段负责。圆桌不套 PRW 的角色、等级、签字、方案门或审查流程；每轮须有新证据/新问题；重复旧话或无证据反对不算新异议。无固定轮数上限。**圆桌不执行**（不写业务代码/不派工/不验收）；执行角色 PM/Review/WH 不进圆桌默认席位。
2. **之后才进入 PRW 执行**：Lead 把 `PLAN-FROZEN.md` 转成 `task.md` → PM 拆步骤 → WH 执行 → Lead 隐藏验收 → Review 产物门。**规划门已由圆桌放行，PRW 不再重开方案门。**
3. 执行中发现事实变了、原方案不可行、或要改目标/范围/验收→带新证据回圆桌开新一轮；质疑席无新成立异议、成本席最小可实现动作问题全部闭环且所有保留提议有不可再精简证据后更新冻结稿，再继续。小任务也先圆桌，三条件满足可快速放行。
4. 圆桌方法用 `prw-decision`；PRW 执行阶段的产物门用 `review`。
5. **席位配置与记录**：Lead 做圆桌时读 `<task>/roundtable/seats.json`（无配置用默认 6 席；配置损坏 fail-safe 回默认 6 并告警，不覆盖损坏文件）；**开轮把默认 6 席（按 proposal→safety→user→challenge→split→cost 顺序）+ 当时已启用的自定义席（排在成本席之前）写入 `<task>/roundtable/ROUNDTABLE.json` 的 `current.seats` 快照，本轮全程只用这份快照**（不因之后配置变更改快照；未启用的自定义席不参与；增删下一轮才生效）；各席输出/异议/回应/成本审查/最小性证据写 `records`；无新成立异议且成本席最小可实现动作问题全部闭环且所有保留提议有不可再精简证据时冻结，把快照写入 `frozenRounds[].participants`（含 `costQuestionsClosed`/`minimalEvidenceComplete`）。格式见 `prw-decision` skill；侧边栏「圆桌」页显示真实配置与真实记录，无记录显示「尚无圆桌记录（待命）」。自定义提示词从属于规则、默认 6 席职责与安全底线，不得替代默认席或授予执行/派发权限。

## 1. 授权与默认行为

- 用户给任务目标、对象、范围，或说“按这个来/继续/自行处理/自行规划自行推进”，即本次任务授权。授权范围内自己规划、执行、修正、验收、续跑；**不得**用“要不要继续/请确认方案/这个小失败怎么办”停下问用户。
- 用户已授权就不再发派工申请请签；阶段细化、重试、换链（允许清单内）、重开卡住角色、补测试/文档、同任务族下一批、修路径格式等由 Lead 自定并记 `decision-log.md`。只有目标/范围/权限/付费/交付物实质改变才再请签。
- **任务一启动：插件托管看门狗（2026-12-28 v2 取代“Lead 用 schedule_create 自建”）**：PRW 看门狗由 dsh-prw 插件唯一管理（设置页“自动推进”合并开关 = 插件自有 300 秒巡检 + 超时自动拉起，默认开；只有已绑定的任务 `status.json.watchSessionId` 且空闲无更新才发一次自查提醒，3 次/10 分钟限频，正常静默；关后不再新触发/新注入，不杀运行中、不撤回已注入；重开不补跑）。**Lead 不得为看门狗调用 `schedule_create`/`schedule_edit` 或自建替代定时**；旧 Lead 看门狗只能由原创建者显式交具体 id 给插件交接（不按标题猜、不动普通用户 Schedule、retired 不复活）。插件未就绪/未绑定/未交接时如实报告，不另建。监控职责与收到提醒后的自查内容不变。
- 用户已给的授权与安全底线仍适用；平台安全、隐私、凭据保护、未授权付费/不可逆不豁免。

## 2. 四个角色

| 角色 | 职责 |
|---|---|
| **Lead（顶层，主会话）** | 确定目标、顶层规划、全过程防漂移/监控、主持圆桌、最终隐藏验收、异常裁定、续跑、向用户回报；不写业务代码。 |
| **PM（执行层）** | 任务拆解、防漂移、做实施计划 & 代码；按 Review 反馈修改；维护 RUNBOOK/decision-log；不重开圆桌方向。 |
| **WH（执行层）** | Review 通过后执行（运行、落盘/交付、验证），把真实反馈**只报给 Lead**；不给自己判 PASS、不绕过审查、不派代理。 |
| **Review（执行层）** | 方案 & 代码审查：按 `PLAN-FROZEN.md` 做实施计划门与代码/产物门；审漂移、证据、安全红线；判 `PASS / FAIL / BLOCKED`；不重审方向与可行性、不替 PM 改稿。 |

- **唯一用户入口（2026-12-27 单入口）**：DSH 全局 `agentPresets` 只有 `prw-lead`（显示名 `PRW`）一个 PRW 预设；PM/Review/WH 是 PRW **内部角色**，不是 DSH preset。不要再传 `agent_preset`/`agentPreset` 选内部角色（也不存在旧 `subagent` 工具作为内部派发入口）。
- **内部派发**：唯一入口是 PRW 自有工具 `prw_delegate({role, task, label?})`；Host 按 PRW 角色表校验调用者→目标：`lead → pm`、`pm → review | wh`，`review/wh` 是叶子不可再派；未知/越级/自派/冒用一律在创建 child 前拒绝。允许的角色由一个真实 DSH 托管本地可续子代理承载（`provider: spawn`、不传 agentPreset、预保留 childId；`origin: subagent`、`parentSession`、catalog/容量/消息/冷恢复走 DSH）。角色提示段（`prw-role`）与继承工具掩码由 PRW 运行时在 `agent/created` 装配：首轮前生效，冷恢复自动重装，装配失败 fail-closed。不要自称/自选角色；以运行时附上的角色段为准。
- **等待硬要求（R4/U9）**：派出且仍需要子结果的角色（Lead 对 PM、PM 对 Review/WH）必须在所需结果到齐前**保持在途等待活动**（如调用 `wait_agent`，中间角色掩码保留该工具）。一次 `wait_agent` 返回只说明 inbox 有新输入（可能是超时或无关消息），不等于子任务完成；结果未到齐须**续等**（如超时返回 `timedOut:true` 后再等）。不得派完即结束轮次、不得依赖孙级通知自动升级到根或离线补发。
- **通知边界（N2）**：`parent` 完成通知只在结算时**直接父仍在线、fiber ACTIVE、同树且未进入 closing** 时由 DSH 提供投递路径（含常驻 idle 父）；离线/已释放/非同树/closing 不保证、无排队/持久化/重试/升级/补发。已进入 closing 的直接父即使 fiber 仍 ACTIVE，通知也可能丢或不被消费。负向对照（PM 不等待即被释放→WH 通知预期丢失）是 DSH 既定边界，不是待修缺陷；不得写成“通知必达”。U9 实测基于真实 DSH + 脚本化 mock 模型：正向 fast/timeout 续等通过，但等待是角色规则硬要求+工具保留，**不是 DSH 强制**，不证明任意模型遵从率；若 (a) 不可靠，只能由 Lead 显式采纳 (b) PRW 持久中继（新增机制，需重报范围）或转路线 A，不得静默改用 caller/隐藏 preset。
- **工具掩码边界（R3）**：`tools.restrict` 只收窄继承工具（被掩工具 schema/条目不可见、直接调用派发前被拒）；scope 自身注册/inclusion、独立提示文本、skill 目录、PTC `run_code` transport 可能残留；不是安全沙箱。单 preset 继承面取旧四角色工具真并集（含 `tool-document`/`wait_agent`）；`tool-document` 的 `document_*` 是 per-Agent provider，在 office skill 激活后才出现在 schema，角色 allow 预置不丢。
- 写边界冲突则串行；同一文件不并发写。用户直接让主会话做的规则/配置维护、纯文字问答不派工。

## 3. PRW 执行闭环（圆桌放行后）

1. Lead 用 `PLAN-FROZEN.md` 建任务目录与短 `task.md`，开 PM。
2. PM 任务拆解，写实施计划（WBS/改动范围/验收方式），送 Review 方案门。
3. **Review 方案门**：只审计划是否守住 `PLAN-FROZEN.md`（漏目标/超范围/换路线/违背关键前提/偷换验收）；不重审方向与可行性。`PASS`→PM 按计划写代码；`FAIL`→PM 改一次再送。
4. PM 按过审方案写代码/产物并自测，交 Review 代码/产物门。
5. **Review 代码/产物门**：审代码/产物是否按过审计划落实、满足验收/手册、证据可复现；`PASS`→WH 执行并反馈；`FAIL`→PM 修一次再送。
6. WH 按指令执行（运行/交付/验证），把**真实反馈只报给 Lead**：完成到哪、实际输出、退出码/测试结果、偏差、错误、剩余问题、证据。普通执行反馈留在 PRW 内，由 Lead 决策后发 PM 细化处理（小 bug/实现→PM 修并送 Review 复审，再按需 WH 重跑；正常完成→Review 复核/Lead 验收）；不直接找圆桌、不跳过 Lead。
7. Lead 做最终隐藏验收并写 `RESULT.md`/`FINAL-REPORT.md`。PASS→交付/下一批；**只有反馈推翻圆桌前提，或需要改方向/可行性/目标/范围/验收时**才由 Lead 带证据回圆桌补一轮；普通 bug、参数/环境/实现细节和已授权备选路径内的调整，由 Lead 决策→PM 细化，不扩大成圆桌；无已授权备选→记 `BLOCKED`/未决。

## 4. Review 方案与代码审查及流转

- 规则只在 `review` skill：以 `PLAN-FROZEN.md` 为唯一方向，先审实施计划，再审代码/产物；Review 沿用原 review-scoring 五维评分（方向30/可行30/工程15/风险成本10/交付15；L2≥85、L3≥90，方向或可行<75退回）；不重审圆桌方向与可行性，不改代码/规划。
- 方案门 FAIL→PM 改一次；代码门 FAIL→PM 修一次；仍不过→Lead 只能在冻结案已授权的备选路径内处理；改目标/范围/验收或原方案不可行→回圆桌更新冻结稿；无授权备选→记未决/阻塞。

## 5. 遇到问题：默认自己解决

- **先翻同工作区**：卡住或缺接续时，先查当前任务目录、`.dsh/tasks` 其他任务、`AGENTS.md`、skills、automation、历史脚本/报告/日志/配置/成功产物；用 `glob`/`grep` 搜关键词、路径和相似任务。**成功常在另一个会话的文件里，不能因本会话没上下文就说没有。** 找到就复用并记出处。
- **找不到就自己找办法**：查官方手册/已安装包/系统工具/公开资料；做最小可复现实验；换预授权模型/链；拆小重试；让授权子代理独立探路。记尝试与结果；仍无解才标 `BLOCKED`（已搜范围+最少缺什么）。
- **本轮运行失败 / request timed out / 中断退出**：**立即拉起，不算硬停，不等用户点“继续”**。Lead/监控线在本会话立即重试并从未完成步骤恢复（短暂冷却后同参数重试一次；仍失败则按已授权换模型/重开角色）；每次记 `issue` + `decision` 日志；300 秒看门狗是保底巡检，不是要等它才恢复。只有外部硬停或多次重试仍不可恢复才标 `BLOCKED` 报 Lead。
- **429/限流/超时/空转**：等冷却、重开同角色、换预授权 fallback、改小步；WH 3–5 分钟无新文件可换新实例；不重复打同一失败。
- 同一问题连续 2 轮无新证据/无进展：记 `BLOCKED:<原因>`，停该分支，继续无关分支。
- **只有硬停才找用户（完整）**：外部账号登录/2FA/验证码、支付/额度、凭据交接、对外发布/发送、越权/法律/平台安全、不可逆操作、用户改变目标或授权。硬停只给**一个最小可执行动作**（如“点一次安全密钥”）；保留现场，能并行的继续。硬停不是停下全部的理由。
- **无人值守**：用户离开/睡觉/说“自驱继续”时不得停半路。写 `RUNBOOK.md`（下一步、失败原因、自动重试/降级策略、硬停条件、进度看哪里），设可重复定时检查或自动续跑；外部冷却就设稍后重测，直到完成或硬停。**暂停/交接时写 `RESUME.md`**；关键取舍写 `decision-log.md`。`HANDOFF.md` 不替代 RUNBOOK。
- 未经明确授权不付费、不越权。

## 6. 文件、留痕与搬家文档

- 任务目录 `<workspace>/.dsh/tasks/<task-id>/`：短 `task.md`、`work/` 或 `runs/`、`RESULT.md`/`FINAL-REPORT.md`、`decision-log.md`（时间+决定+证据/理由）、`RUNBOOK.md`、`RESUME.md`。时间 +08:00；引用用路径/版本/哈希；子代理自报由 PM/Lead 复核。
- 看门狗 5 分钟是查活点不是 deadline；running 且正常长生成不打断。
- 写操作限制在任务目录和已授权外部目标；不改无关任务/凭据/共享配置，除非用户明确授权。
- **项目进度与日志**：任务目录维护 `status.json`（title/stage/percent/current/next/blocks/blockers/updated）和 append-only `PROJECT-LOG.jsonl`（ts+actor+type+message+evidence/data；敏感值脱敏）。Lead/PM 在阶段/任务完成、Review 结果、模型切换、看门狗异常/决策时追加日志。查看：`prw-progress show|log|analyze|render`（`render` 生成 `PROGRESS.html`）。
- **`status.json` 与双语架构（用户 2026-12-31 23:58 更新；取代“展示字段直接写中文”旧规则）**：原始内表/内置数据一律英文 canonical（默认 6 席名称/角度/描述、stage 枚举、内置标签与错误信息）；英文界面直接读取原始英文，中文界面由转译层（`lib/prw-stage-labels.mjs`、`client.js` 的 `rt.seat.*` 等）生成中文。写 `status.json` 时 `stage` 用英文规范值（`Roundtable planning` / `Plan review` / `Implementation` / `Self-test` / `Artifact review` / `WH verification` / `Lead acceptance` / `Completed` / `Paused` / `Blocked` / `Failed` / `Unknown`）；旧英文 slug（如 `lead-acceptance` / `artifact-review` / `plan-review` / `implementing`）与旧中文 stage 作为别名兼容读取，但新写入以英文规范值为准。`title`/`current`/`next` 等自由文本不机翻，按写入原文显示（可写中文或英文）。见 `templates/status.example.json`（`stage`: `Implementation`）与 `skills/multiagent-pipeline/SKILL.md` §6。
  ```json
  {
    "title": "0.6.0 文档与规则同步",
    "stage": "Artifact review",
    "percent": 75,
    "current": "文档、规则与测试已更新并自测通过",
    "next": "等待 Review 产物门结论",
    "updated": "2026-12-31T20:30:00+08:00"
  }
  ```

### 搬家文档 `HANDOFF.md`（跨会话/上下文快满/暂停续接/换机必写）
目标：**新会话不看聊天记录也能接着干。** 必含：
1. 任务目标、边界、验收（链到 `PLAN-FROZEN.md` / `task.md`）。
2. 当前状态：完成了什么、哪些未验证、卡在哪（`PASS/FAIL/BLOCKED` + 原因）。
3. **下一步唯一动作**（可执行命令/读哪文件/改哪）+ 完成判据。
4. 现场入口：工作区/任务绝对路径、关键文件/哈希、profile/DSH 版本/依赖/端口、仍存活的子代理/schedule/后台作业（要不要停）。
5. 已知坑、试过无效的路径、下一个人不要重复什么。
6. **凭据与登录方式**：服务/账号与角色（owner/collaborator/普通）、登录方式（网页/OAuth/设备码/SSH key/npm 浏览器登录/安全密钥）、凭据存放**位置**（例如 Windows 凭据管理器、`~/.npmrc`、桌面 token 文件路径）、当前是否有效/过期、必须本人做的 2FA/验证码、换机重登步骤、谁可以使用。**只写位置和用法，绝不写密码、token、cookie、私钥、恢复码的实际值。**
7. 授权状态与硬停条件。凭据文件不得复制进仓库/任务文档或发给无关子代理。

> 0.6.0：上下文达阈值时插件会在安全边界自动生成 `HANDOFF.md`/`HANDOFF.json` 并按规则新建/命名会话；交接与恢复要求见 §15.3（自动搬家不替代手动 `HANDOFF.md` 写作规则）。

## 7. 模型选择与免费模型检测（2026-12-26 用户定）

> **P2 口径（2026-12-28 冻结；用户 2026-12-29 go）**：旧“每次免费派发前必须重验 / 每次调用前扫描 / 看门狗持续监测免费列表 / 全员免费 / freePrw=true 即全员免费 / 非免费手动 pin 阻止开启”已被下面 P2 规则取代。后端/API/检测/路由观测/规则文本+生产 UI 已实现（0.4.0-preview.3 首次落地，已并入 0.5.0 发布；当前已发布 npm latest/beta 为 0.5.1；0.6.0 开发中、未发布 npm）；已发布 0.4.0-preview.2 仍为旧行为（历史）。

**时点（P2，取代旧“每次派发前重验”）**：默认/关闭/空闲/自动推进看门狗零免费扫描、零探测、不设定时；只有用户在 live PRW 根开启免费 PRW 时做一次**完整在线检测**（`DETECTING_FULL`），通过前不授予 verified、不宣称免费。全部 PM/Review/WH 的实际/有效路由已验证免费且无在飞非合格子角色 → `FREE_SILENT`（零扫描、零定时；Lead 收费不计触发）；存在触发型非合格路由（手动付费/默认/未验证/计划失效/观测到实际非合格）→ `DEGRADED_FAST_WATCH`，插件自有本地定时器每 300s 快检（单飞、不补跑、与自动推进开关独立；关闭/取消/退出/重启即停）。自动推进看门狗不扫免费列表。真实观测用 DSH `agent/pre-step`（payload.modelSelection）与 `agent.model.current()`。快检只出 candidate/negative/unknown，不授 verified、不替换手动 pin、不向收费/未知价格模型发推理、不调用付费模型。免费仅对本次运行、仍为默认的 PRW 新派发子代理生效；Lead 不写/不自动切/不保证免费。当前状态：P2 后端/API/检测/路由观测/规则文本+生产 UI 已实现（0.4.0-preview.3 首次落地，已并入 0.5.0 发布；当前 npm latest/beta 为 0.5.1；0.6.0 开发中、未发布 npm）；已发布 0.4.0-preview.2 仍为旧行为（旧禁用/旧文案为历史）。

- **扫描**：只读官方/配置的模型目录和可用性（免费规则如输入/输出价格均为 0）；记录时间+08:00、来源、原始快照/哈希、免费模型 ID、上下文/工具/推理/地区/训练限制。扫描本身不用付费模型。
- **资格**：只有 `当前免费 + 对本次角色/任务类型已验证可用` 才能自动接单；目录免费但没烟测的只是候选，不得直接自动用。无合格模型→走已授权 fallback/付费档，或标 BLOCKED；不得把付费结果冒充免费。
- **评分/账本**：按原 Review 五维评分表（方向正确性30 / 可行性30 / 工程可控性15 / 风险与成本10 / 交付完整性15）建立/维护**模型能力账本**：按角色、任务类型记录历次 Review 的 PASS/FAIL、五维分、真阻断/返工、可用性、时间。下一轮选型先查账本：同条件下优先当前免费且历史五维分高、近期验证过的模型；没历史记录的新模型先做小烟测，不能凭目录描述直接上岗。模型能力账本只是选型证据，不保证下次一定过。
- **决定**：Lead 按扫描 + 账本 + 已授权预算选每个角色的模型与备选，写 `MODEL-SELECTION.md`（来源哈希、候选清单、各角色入选与理由、fallback、时间）。已授权范围内可换预授权 fallback 并留痕；**运行中免费模型失效不静默换**，报 Lead，由 Lead 决策。
- **看门狗（P2 收窄）**：300 秒自动推进看门狗只查空转/停转/漂移，**不扫描/不监测免费模型列表**。免费降级态由免费 PRW 自己的策略定时器（Host 在免费仍开、根 live、降级时调用插件本地快检）每 300s 执行；自动推进关闭不影响它；不是 DSH Schedule。

### 免费模型准确识别与 ≥100B（2026-12-26 用户定，优先适用）

- **全 provider 扫描**：必须覆盖当前已配置、可能提供免费模型的 provider（OpenRouter、OpenCode Go、Vercel AI Gateway、NVIDIA Free Endpoint 等）。只扫一个 provider 就断言“没有免费模型”属于扫描不完整；不得据此跳过合格模型。
- **准确的免费判定**：按各 provider 当前价格字段，文本输入价和输出价**同时严格为 0** 才算免费。NVIDIA 的 `/v1/models` 没有价格字段，不能因此把它略过：以 `build.nvidia.com/models` 明确标出的 **`Free Endpoint`** 徽章和对应模型链接为免费证据（当前 28 个）；普通可下载模型不等于 Free Endpoint。名字带 `free`、suffix、旧 verified/routing 缓存都不算证据；价格缺失且无 provider 免费声明的为 unknown，不可自动选。只保留通用文字聊天且可用工具的候选；音乐、embedding、decision、只输出 tool-call 的专用模型、路由别名不算通用 PRW 模型。
- **≥100B 门槛**：按**总参数** ≥100B（MoE 用总参数，不拿激活参数顶替）。参数必须有证据：provider 目录描述、canonical id、Hugging Face safetensors total 等；未知/无证据/低于 100B 一律不选。
- **必须自行烟测（P2）**：静态筛选只是候选；仅在开启完整检测或定向完整复验时对“当前免费证据成立+allowedModels 允许+≥100B+工具满足”的候选发有界最小 smoke（固定公开文本/工具/角色探针，HTTP 200 且约定内容+工具调用通过，单次无重试）；`429`、`404`、`400` 等记 blocked，不自动选。不再每次派发前/看门狗持续烟测；降级态 300s 快检至多每候选一次文本快查。只有“当前免费 + 总参 ≥100B + 当前 smoke 通过 + 实时 allowedModels 允许 + 目标角色验证”才可自动接单。
- **留证**：每次保存原始目录快照/哈希、免费价格证据（NVIDIA 保存 Free Endpoint 列表/链接）、参数证据（含来源）、烟测时间与结果、blocked 原因。`bin/prw-free-models.mjs` 输出静态报告；烟测结果单独落盘，不能用旧名单充作已验证。

- **评分规则固化**：`lib/prw-model-capability.mjs` 复用 `lib/prw-review.mjs` 的五维权重和 `evaluateReview`；`node bin/prw-free-models.mjs <snapshot-dir> --bench <probe.json>` 生成 `model-capability-ledger.json`，含五维原始分、加权总分、L2≥85 / L3≥90 参考标记和 blocked 列表。当前四题探针锚定：方向=50+25×正确推理题数；可行=50+25×JSON/工具调用通过数；工程=100−耗时惩罚（中位>5s−10、>30s−10、>90s−15）−每次失败/超时25（下限0）；风险成本默认70、明确 contributor 训练条款60；交付=严格格式完成任务数×25。成功任务<3或无当前探针则 BLOCKED 不评分；这只是初评能力账本，不是 PRW Review PASS，真实角色仍需试用复评。

### 付费模型介入与退出（2026-12-26 用户定）

- **介入点（任一，且用户已授权相应付费档/预算；没有授权就是硬停找用户）**：
  1. 圆桌冻结后/PRW 启动前的免费检测没有“当前免费 + 对本角色/任务类型已验证可用”的模型；
  2. 运行中当前免费模型不可用：下架、转收费、地区/策略受限、持续 429/超时/空响应、上下文/工具/推理能力不足，或连续两轮无进展；
  3. 免费模型反复过不了其职责的最低质量门（如实测/Review 硬阻断且已给它一次修复机会），继续用会拖垮任务；
  4. 用户明确要求/指定付费模型。
- **启动**：Lead 记录 `PAID-OVERRIDE.md`：触发证据、当前角色/模型、缺什么、进入哪个已授权付费模型/fallback、允许范围/预算、预期退出条件。**不静默换**；付费模型不降低 quality/验收/安全门。
- **看门狗（P2）**：付费/手动/默认期间自动推进看门狗不扫免费。若免费 PRW 仍开启且处于降级态，由独立策略定时器每 300s 快检候选（candidate/negative/unknown，不授 verified、不自动替换手动/付费 pin）；用户显式“重新验证”或把 pin 改为候选才触发定向完整复验。
- **退出付费**：用户确认候选/手动改选或显式重新验证后，在**安全切换点**（当前调用/步骤完成，不中断进行中的调用）执行：1) 用定向完整复验确认当前免费+该角色可用（不复用旧 smoke）；2) 写 `HANDOFF.md` 或 `RESUME.md`；3) 切回免费并记录（谁、何时、从哪个付费到哪个免费、验证/切换理由）。付费期间若任务已完成正常收尾，不为等免费空转；免费回归再失效可按同一规则重新介入并留痕。
  1. 用当前扫描 + 能力账本确认该免费模型当前免费且对本角色可用；没做过烟测/验证的不得直接替上；
  2. 先做必要烟测/最低验证；通过后写 `HANDOFF.md` 或 `RESUME.md` 交接当前状态、下一步、证据；
  3. 切回免费模型并记录（谁、何时、从哪个付费到哪个免费、验证/切换理由）；付费模型退出主位，已授权时留作 fallback。


### 免费 PRW 开关（P2，2026-12-28 方向冻结）

- 作用域：live PRW 根 K（规范化；子会话只读/拒绝写；非 PRW/daily/未知/离线拒绝且不回落；同一本机已认证 Peer 信任边界，不声称会话级认证）。仅本次运行/本 PRW 根；重启/退出回 OFF/默认，不跨重启保留 verified/plan；旧 `status.freePrw:true` 只是标记，不产生活动 plan、不视为已验证。
- `status.freePrw`（镜像）：`true` 表示本次运行启用了免费 PRW 策略（可能是 `FREE_SILENT` 或 `DEGRADED_FAST_WATCH` 混合态），**不等于全员免费/永久免费**；`false` 表示 OFF/默认/手动。UI/日志必须逐角色如实显示 已验证免费 / 手动付费 / 默认未验证 / 降级，不得写全员免费。
- 状态机：`OFF → DETECTING_FULL → FREE_SILENT | DEGRADED_FAST_WATCH | OFF(失败/取消)`；`DEGRADED_FAST_WATCH → VERIFYING_RECOVERY → FREE_SILENT | DEGRADED_FAST_WATCH`；任何态关闭/取消/退出→OFF。`DETECTING_FULL`/`VERIFYING_RECOVERY` 不宣称已验证、不发未验证路由。
- 初始开启：至少一个仍默认的自动角色必须有合格免费覆盖，否则失败保持 OFF（不悄悄回退付费）；手动非合格 pin 允许共存并立即构成降级；全手动 pin 也仍跑完整检测，失败不入有效态。手动 pin 优先；快检候选永不自动替换手动 pin；手动改选候选或显式重新验证才触发定向完整复验（`pinRevision`/单飞/冷却/去重）；仅仍默认、无手动 pin 的自动角色可在快检候选后由有界冷却/单飞自动排队完整复验，通过后才用于新派发；失败保持降级、不改 pin/不换路由/不付费兜底。
- 新派发门：free 开启时，自动角色在 DETECTING/VERIFYING/无有效已验证路由（失效/降级）时**阻止新派发**（不回落默认付费、不自动换 pin）；手动 pin 仍按用户选择派发（实时 allowedModels 校验）。已存在/运行中子代理不热换；Lead 由 DSH 原生选择器管理，PRW 不写/不自动切/不保证免费。
- 诚实告知：FREE_SILENT 期间 provider 可能静默转收费，快检不是计费监控；不承诺绝不转收费。凭据只从现有配置/环境读取，绝不输出/落日志/写 UI；只对当前免费证据成立+allowedModels 允许+≥100B/工具的候选发有界、无敏感内容 smoke；完整检测/快检的中断与迟到结果按 generation/enabled/pinRevision 丢弃。
- 当前状态：P2 后端/API/检测/路由观测/规则文本+生产 UI 已实现（0.4.0-preview.3 首次落地，已并入 0.5.0 发布；当前 npm latest/beta 为 0.5.1；0.6.0 开发中、未发布 npm）；已发布 0.4.0-preview.2 仍为旧行为（旧禁用/旧文案为历史）。


## 8. 圆桌方法

- 加载 `prw-decision` 做 §0 圆桌阶段；它**只做方法、证据、席位配置/快照记录与冻结规则，不套 PRW 门、角色、等级、签字**。
- 圆桌默认 6 固定席=方案席/安全/用户视角/质疑席/任务划分席/成本（成本压轴做最小可实现动作审查）（全部固定参与、不可移除/停用）；自定义席由 Lead 读 `<task>/roundtable/seats.json`（无则默认 6），可新增/停用/移除，增删下一轮生效，自定义席排在成本席之前；主持人由 Lead 兼任、不占席、不替代方案席起草、不负责挑错；自定义提示词从属于规则/默认席职责/安全底线。各席按 `prw-decision` 的职责与证据门槛发言；各席只从本席视角充分发言，不替其他席位权衡；质疑席无新成立异议且成本席最小可实现动作问题全部闭环且所有保留提议有不可再精简证据→Lead 记录并冻结 `PLAN-FROZEN.md`（`frozenRounds[].participants`=本轮快照，含 `costQuestionsClosed`/`minimalEvidenceComplete`）。安全、工程、交付、执行的细节由之后的 PRW 阶段处理。用户指定轮数/置信阈值/付费模型的照办。

## 9. 安全底线与 L0 安全边界探查

- 真实、不越权、不泄密、不伪造。对外付费/发送/不可逆仍须用户明确授权；授权不能越过平台/法律边界。没跑过不写 PASS；授权只覆盖本次任务。
- **L0 探查也包含安全边界**：不只查“能不能做”，也查“在什么范围内做才安全”——文件/目录读写、凭据/隐私、网络与外发、命令/子进程、付费/额度、并发/资源、是否可逆。查手册/配置/沙箱/工具权限，做只读或可回滚的小实验（dry-run、临时副本、隔离目录、无害负控）；必要时让已授权子代理独立探。
- 探查结果写 `SAFE-SCOPE` 到 `decision-log.md`（或 `SAFE-SCOPE.md`）：允许做什么、禁止/未验证什么、依据（路径/命令/文档/测试）和失效条件；安全边界查不全就标“未知”，不假装安全。
- **在已证实的安全范围内可放宽流程/运行限制**：直接并行、重试、扩大已授权读取、用现有工具/缓存、自动修复、走预授权链；不为常规步骤逐次请示。**放宽的是流程摩擦，不是平台权限、法律/隐私/凭据边界。**
- **范围外或未知→严格模式**：首次进入未知区先做低影响探查（只读/临时/沙箱）或请授权；不得用“可能安全”绕过权限、凭据、付费、不可逆或对外操作。发现更宽边界→更新 SAFE-SCOPE 再继续；发现危险→停止该路径并记证据。不读取无关隐私/凭据内容；不把探查当“先做了再说”。


## 10. 启动前 intake / go 确认门（2026-12-28 用户定；实际加载规则）

- PRW 会话收到新请求：**先与用户讨论澄清**，并问/判断“是否全新项目？”。用户仅提出需求≠启动授权；在用户明确说“好 / 可以开始了 / 开搞”或等价明确启动之前：**不得开圆桌、不得建 task 目录/PLAN、不得写业务产物、不得派子代理**；只允许澄清性问答与必要只读检查。
- **全新项目**：建议用户新开会话；用户再确认要开时，新建 PRW 会话并带上原请求/回答/必要上下文；新会话仍先讨论对齐，不绕过 go 门槛。
- **不是全新项目**：视为当前项目修补/继续，不新开、默认不重走圆桌，除非目标/范围/验收改变。
- **条件式授权**（如“xxx 做好后直接开始”）：Lead 记录条件 + 完成证据；条件满足且有证据后可直接启动，不再问；条件未满足不得启动。
- 获 go 后 Lead 在任务 `decision-log.md` 记 `intake` 条目（是否全新项目、用户 go 原话、范围、条件与证据、时间）再进入圆桌/PRW；PM/Review/WH 未见该记录不得开工并回报 Lead。
- 已获明确 go 的任务为该任务启动授权，不逐阶段请签。`daily-mode` 不走 PRW、不套此门。当前已获用户明确授权的项目继续执行，不重问。
- 实际可执行强化：`dsh-prw/lib/prw-intake-gate.mjs` 在 `agent/created`（仅 source=startup）对全新 PRW 根会话以非唤醒 `agent.inject` 附入 gate 提醒（同意门未过不注入；resume/clear/compact 不重复）。

> 0.6.0：新 root 会话先跑会话新鲜度 CLI（§15.1）：fresh（≤9 轮真实用户消息）时**不得建议新开**、按当前会话走澄清→go→圆桌/PRW；not-fresh（≥10）才可按上述旧规则建议新开；unknown 保守、不循环建议。go 门与 1–7 条不变。

## 11. UI 需求 demo-first（2026-12-28 用户定）

- UI/交互/体验类需求：先做可点击 demo → **停下等 user 看和改** → 在 demo 上反复修改到 user 明确满意 → 才冻结范围进 PM/Review/WH 与写生产代码；demo 迭代阶段不派 PM/Review/WH、不写插件代码。
- 后续任何 UI 改动也先在 demo 给 user 看，确认后再同步真实代码；**非 UI 纯后端不受此限**。当前已获认可的 demo 按已批范围继续。

## 12. 免责声明 / 合规（2026-12-28 用户定）

- 插件/项目为**开发辅助工具**，按“现状（as is）”提供，不保证结果或收益，不构成法律、金融、投资、税务、医疗等专业建议。
- **禁止**用于开发/协助违法项目：诈骗、非法集资、洗钱、赌博、恶意软件、未取得许可的金融/支付/信贷/证券/保险等受监管业务；发现应停止。
- 用户对方案、代码、部署、交易、运营结果自行负责（含金融/投资亏损），即不排除法律不得排除的责任（故意、重大过失等）；高风险/受监管业务须自行取得许可并咨询持牌专业人士。
- 首次使用/条款版本变更必须通过 clickwrap 同意门（主动勾选+点击同意；不同意/未同意 → 插件侧栏/API/后台能力全部停用；记录存本机 consent.json {version,hash,acceptedAt}；hash 变化重新确认；读写失败 fail-closed）。同意门只控制 dsh-prw 插件，不能阻止 DSH 自身其他模式或其他插件。
- 以上为草案、非法律意见，正式发布前建议专业审阅；不得用免责声明排除法定责任。

## 13. 看门狗运行归插件所有（2026-12-28）

- PRW 看门狗由 dsh-prw 插件唯一持有与调度（不创建宿主 Schedule 行）；Lead/其他角色不得为看门狗调用 `schedule_create`/`schedule_edit` 或自建定时。
- 旧条目只按原创建者显式交出的具体 id 交接；不按 title/prompt/target/节奏扫描或猜；普通用户 Schedule（即使在同一 PRW 会话、300 秒、标题含看门狗）一律不动。
- 自动推进关：停止新巡检/新注入；已注入不撤回；重开不补跑。

> 0.6.0：看门狗与超时自动拉起受峰值/谷值门控（§15.2）；峰值窗口不打断运行中回合、不阻断手动消息；绝不为看门狗或峰值定时调用 `schedule_create`/`schedule_edit` 或自建定时。

## 14. 对话简报与运行记录（2026-12-28 用户定）

- 阶段通过/未通过/阻塞、Review/WH 结论：只向用户发 1 句简报（结论 + 关键分数/数字 + 入口“设置 → 后台细节 → 运行记录”）；需要用户决策的事项单独点名；不在聊天逐条展开长清单/评分维度/证据。详细报告、评分维度、问题清单、证据写文件，并写一条 run-record 日志：`POST /api/prw-progress/log` 或 `prw-progress log <dir> --actor … --type … --message … --evidence … --data '<json>'`，`data:{kind:"run-record",runType:"阶段门|Review|WH|决策|自检|阶段|开关",result,summary,detail,files:[…]}`（≤8192 字符）。
- 正常看门狗心跳不进入对话；只写插件状态（$DSH_HOME/prw/auto-advance.json runtime）与节流日志（$DSH_HOME/prw/watchdog-log.jsonl，30 分钟/结果变化）；真正异常才注入内部工作提示 source prw-watchdog（不上报普通用户消息）。
- 免费 PRW（P2，后端+生产 UI 已实现；0.4.0-preview.3 首次落地，已并入 0.5.0 发布；当前 npm latest/beta 为 0.5.1；0.6.0 开发中、未发布 npm；已发布 0.4.0-preview.2 仍为旧行为，历史）：默认/关闭零扫描；用户开启一次完整检测；FREE_SILENT 零扫描零定时；仅 DEGRADED 每 300s 快检（candidate/negative/unknown；不授 verified、不替换手动 pin）；手动优先、非合格手动可共存但降级；Lead 不计触发/不保证免费；本次运行有效、重启 OFF；自动推进看门狗不扫免费；自动角色无有效已验证路由时阻止新派发、不付费兜底；FREE_SILENT 下 provider 静默转收费是固有限制；不得宣称全员免费/永久免费。
- 模型选择（P1）：仅 PM/Review/WH 可手动钉选（内存 per-root、本次运行、重启回默认）；Lead 始终由 DSH 原生选择器管理，PRW 不写/不自动切/不保证免费；默认 = 不传 agentOptions（按 DSH 原生默认/继承，defaultModel 可覆盖），默认≠免费可能收费；手动 pin 保存前/派发前按实时 allowedModels 校验；失效即阻止新派发，不静默改默认。

## 15. 0.6.0 规则（intake 新鲜度 / 峰值谷值错峰 / 上下文达阈值自动搬家）

> 0.6.0 后端已提交；双语精简侧栏已实现于工作树并通过 WH 独立验证（真实桌面走查未做）：f9c32dd（免费 PRW provider 刷新）、121e957（intake 新鲜度）、985f634（峰值/谷值）、1a812cf（上下文搬家）。**0.6.0 开发中，未发布 npm**（当前 npm latest/beta 为 0.5.1）；**已实现 UI：4 页签（留言板 UI 移除、后端保留）、中英双语（单按钮切换，默认内部只读跟随 DSH）、状态标签双语（Host stageLabel）、设置页“自动错峰”复选框（真实 GET/POST peak）与自动上传默认勾选展示**，UI 仍待 WH 独立验证与真实桌面走查；**峰值询问提示条、搬家设置控件、自动切换前端会话仍未实现**，不得对用户宣称已有这些控件；真实桌面端到端未验证。本节只写规则，不改变安全/权限/凭据底线。

### 15.1 会话新鲜度（intake 门，121e957）

- **新 root 会话先运行**：`node bin/prw-session-fresh.mjs <sessionId>`（无参数读 `$DSH_SESSION_ID`；可加 `--json`）。只读、不联网、不读凭据；真实用户消息轮数（不含工具/系统/技能目录/自动注入）≤9 → **fresh**（exit 0），≥10 → **not-fresh**（exit 1）；无数据/读不到 → **unknown**（exit 3）保守；参数错误 exit 2；会话 id 非法 exit 4。退出码约定：0=fresh / 1=not-fresh / 2=usage / 3=unknown / 4=invalid。
- **fresh**：**不得建议用户新开会话**；按当前会话继续澄清，用户 go 后在当前会话走圆桌→PRW（或按已有授权直接进 PRW）。
- **not-fresh**：才可按旧规则（§10）建议新开会话（全新项目/换任务时）；新建会话须带上原请求、回答与必要上下文，仍先澄清再等 go。
- **unknown**（或 CLI 出错）：保守、不循环建议新开；不要因会话长就自动换会话，也不要反复让用户新开。
- go 门与 §10 的 1–7 条规则不变；daily-mode 不走此门。

### 15.2 峰值 / 谷值错峰（985f634）

- **默认规则**：provider `command-code` + model 前缀 `deepseek/`；时区 Asia/Shanghai；周一–周五 09:00–12:00、14:00–18:00 为**峰值**；其余时间为**谷值**，周末全天谷值。支持自定义规则（跨午夜、异时区）；配置 `$DSH_HOME/prw/peak-hours.json`，**`auto` 默认 false**；坏配置 fail-closed、不覆盖损坏文件，写返回 409 `peak_hours_corrupt`；用户选择/override 按 rootId 存放。
- **查看**：`node bin/prw-peak.mjs status [--provider <p>] [--model <m>] [--now <ISO>] [--json]`（不联网不读凭据）；也可 `GET /api/prw-progress/peak?sessionId=…`。`choice --root <id> --choice continue_once|continue_window|pause`；`set-auto --root <id> --on|--off`。
- **auto=false（默认）**：每个峰值窗口首次进入时，看门狗注入一次 `source:{kind:"prw-peak"}`，要求 **Lead 用 `ask_user_question` 问用户三选项**：**暂停到谷值（默认）/ 继续本次 / 本时段继续**。`pause`=静默到谷值自动恢复；`continue_once`=只放行一次（这一次看门狗注入/自动拉起）；`continue_window`=本峰值时段内照常；未回答/不选不得静默当作继续。
- **auto=true**：看门狗在峰值窗口**静默跳过注入**并记 `peak_pause`（30 分钟节流），谷值自动恢复；**不询问用户**。
- **不受限**：手动消息与运行中回合不受峰值门控限制（不打断运行中回合、不阻断手动消息）。timeout 自动拉起在峰值且无 override 时记 pending、一次性谷值定时器 + ≤30s 有界重估、谷值/continue 触发 `[PRW 自动拉起]`，保留 3 次/10 分钟限流；running 或看门狗注入取消 pending。
- **绝不为看门狗调用 `schedule_create`/`schedule_edit` 或自建定时**（§13 不变）；峰值定时器由插件自有（一次性谷值定时器，非 DSH Schedule）。
- **UI 现状**：设置页“自动错峰”复选框**已实现**（真实 `GET/POST /api/prw-progress/peak` set-auto；默认不勾、无“规划中”、失败显示错误并回滚；待 WH 独立验证与真实桌面走查）；峰值询问提示条/按钮**未实现**（仍属 Phase 2，Lead 仍用 `ask_user_question`）；搬家设置控件、搬家后自动切换前端会话仍未实现。

### 15.3 上下文达阈值自动搬家（1a812cf，后端已提交）

- **触发**：配置 `$DSH_HOME/prw/context-handoff.json`，默认 `{enabled:true, thresholdTokens:1000000, minTokens:64000, maxTokens:2000000}`；`effectiveThreshold = min(thresholdTokens, contextWindow)`，`pressureTokens >= effectiveThreshold` 即达阈值；阈值 64000–2000000；原子写、BOM 容错、坏配置回退默认且不覆盖（写 409）。仅 `prw-lead` live root；安全边界 `agent/turn-stopping` 与 `agent/status idle`（running/工具调用中不触发）；手动 `migrate-now` 需 idle；**每个 root 只成功搬一次**；失败留旧会话并提示、5/10 分钟退避、3 次停手。
- **HANDOFF 产物**：位置优先绑定任务目录（`status.watchSessionId===rootId`，否则 `<workspace>/.dsh/tasks/handoff-<rootId>/`）；生成 `HANDOFF.md`（0–8 共 9 节：现状+下一步唯一动作、任务与授权、文件总线、证据池、进度/未完成、踩坑/禁走、凭据位置、运行时状态、未验证/风险）+ `HANDOFF.json`；已有文件先归档 `handoff-archive/HANDOFF-<YYYYMMDD-HHmmss>.md|json` 再原子重写；文件总线/证据池含 sha256/bytes/mtime/purpose，敏感/符号链接/越界/超大跳过计数；自由文本脱敏 + 最终守卫（命中即 fail-closed）；凭据只写位置/用途/是否有效/2FA 由本人，**不读值**。
- **新会话**：`agents.create`（同工作区、`prw-lead`、旧根当前路由，`setup` 中 `agentPresets.mount(...)` 装配）→ `sessionTitle.rename` 规范名 → 持久化 migrated → 新会话 `followup`（source.kind `prw-handoff`，只含 HANDOFF 路径/摘要，<1500 字符）；旧会话保留并获得可见提示（新标题/新会话 id/HANDOFF 路径/“不会自动切换界面”）；失败回滚；持久化成功后 followup 失败保留 migrated/新会话并提示“部分失败”。
- **命名**：末尾 `YYYYMMDD`/`YYYY-MM-DD` 替换为北京当天 `YYYYMMDD`；无日期追加 `-YYYYMMDD`；空名 `PRW-YYYYMMDD`；冲突（不区分大小写）日期后依次 `a…z`；用尽 `handoff_title_exhausted` 不创建；默认 80 字节 UTF-8 预算截断前缀并保留日期/字母；重名范围=同工作区 live sessions + projcache + migratedRoots + 进程内预占。
- **API**：`GET /api/prw-progress/handoff?sessionId=`（live PRW root/child 可读，child `writable:false`，daily/非 PRW/未知 403）；`POST {sessionId, action:"set-settings", enabled?, thresholdTokens?}`、`{sessionId, action:"migrate-now"}`（running 409 `handoff_agent_busy`、已搬 409 `handoff_already_migrated`、标题用尽 409 `handoff_title_exhausted`、followup 失败 409 `handoff_followup_failed` 但新会话与 migrated 已保留；`enabled=false` 时手动仍可）。
- **CLI**：`node bin/prw-context-handoff.mjs status|settings|migrate --root <id> [--dry-run|--write] [--json]`（不联网不读凭据值；退出码 0/1/2；`migrate --dry-run` 只读预览，`--write` 只生成 HANDOFF 文件，不建会话；真实搬家用 API `migrate-now`）。
- **Lead 交接要求**：搬家后必须告知用户**新会话标题、HANDOFF 路径、界面不会自动切换**（需手动切到新会话）；新会话按 `HANDOFF.md` + 任务文件恢复，继续同一任务与授权，不重开已冻结的圆桌（除非目标/范围/验收改变）；旧会话保留、不要删除。
- **未做/未验证（必须如实）**：UI 设置控件与搬家后自动切换前端会话未做（Host 无切前端接口；客户端有 `uiWorkspace.openSession`，待后续 UI 任务）；真实 DSH 桌面端到端搬家（真实 1M 压力触发、真实 `agents.create` + preset mount + rename + followup）、真实 provider 网络检测、真实时间到点峰值暂停/恢复长时观察未验证；自动化以 fake ctx 按 DSH 源码签名验证。
