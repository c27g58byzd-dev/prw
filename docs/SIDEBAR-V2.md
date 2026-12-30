# 侧边栏 v2 — 项目进度 / 圆桌 / 证据池 / 设置 / 留言板

> 依据：任务 `2026-12-27-prw-sidebar-v2` 的 `PLAN-FROZEN.md` v2 + `pm-plan-v2.md` rev.5（Review 方案门 v5 PASS）。
> 本文记录**已实现的后端契约**与**等待/未验证边界**；实现状态以任务 `status.json`、`work/evidence/`、`reviews/` 为准。

## 1. 用户可见结构（前端 client.js，等待 G-DEMO 确认后写入）

- 五个页签固定顺序：`项目进度 | 圆桌 | 证据池 | 设置 | 留言板`。项目进度前场只显示项目实际内容，不显示流程/角色词；圆桌页显示真实席位配置与真实圆桌记录（见 v2.4 契约）。
- 首次进入/条款版本变化：**clickwrap 同意门**（主动勾选 + 点击“同意并继续”才进入；未勾选按钮禁用；拒绝后只显示阻断页，业务 API 全部 403；可重新同意；记录存本机）。
- 项目进度：项目名/目标/派生总进度 → 已通过方案（可展开全文 + 链到证据）→ 工作拆分（阶段可点，默认仅当前阶段展开；并行组默认折叠 + “在做什么”简报；展开显示任务百分比/状态/步骤/“等 #N 完成”）→ 产出与检查 → 需要留意。旧项目无 `execution-plan.json` 时回退 `status.blocks`。
- 证据池：标题 → 摘要 → “查看原文 / 直达链接” → 链接；**无摘要的条目点标题直接到链接层**。所有本地打开先确认（披露 DSH 预览可能的远程加载/沙箱脚本与 `dsh.sidebar-right.v1.<sessionId>` localStorage 布局记录）；取消不调用 `openResource`。整页重载回折叠态；同页 5 秒轮询不重置；证据不写插件自己的存储。
- 设置：运行开关 = 免费 PRW（本项目）、自动推进（本机 PRW，合并插件看门狗+超时自动拉起）、自动上传反馈（本机 PRW，默认开；label `auto-feedback` → `c27g58byzd-dev/prw`）；显示偏好/站内提醒为本机 localStorage 偏好（`dsh-prw.ui-prefs.v1`）；其余分组灰显 planning；固定规则只读；后台细节默认折叠；底部可展开免责声明与源码小字链接。
- 留言板：本地、工作区级（`$WORKSPACE/.dsh/prw-board/`）、文本+类型+发布+列表（新留言/已读/已处理）+ 自动过滤记录（只原因/时间）。

## 2. 数据契约（任务目录）

- `status.json` 可选新增：`goal`、`plan{version,approvedAt,title?,goal,deliverables[],doneCriteria[],inScope[],outOfScope[],acceptance[],evidence?}`、`outputs[]`、`verified[]`、`unverified[]`、`boundaries[]`、`risks[]`、`needsDecision[]`、`failed?:boolean`、`watchSessionId?`。旧字段保持。
- `execution-plan.json`：活树（phase/group/task）；父级百分比/状态由直接子项等权派生（整数）；`waitingFor` 指向任务 id。
- `EVIDENCE-MANIFEST.json`：显式登记（file: `scope: task|workspace` + 相对 `path`；url: http(s)、无凭据）；可选 `title/summary/baseline/withdrawn*`；上限 512KB/500 项；单条非法隔离。
- `SUMMARIES.jsonl`：`{id,ts,text,refs}`；ref 必须是自含定位对象（`{kind:"file",scope,path,line?,label?,evidenceId?}` 或 `{kind:"url",url,label?,evidenceId?}`）；`evidenceId` 只关联；旧格式不可直达但仍显示。
- `roundtable/seats.json`（v2.4）：任务级自定义席位配置 `{schemaVersion:1,revision,updatedAt,custom:[{id:"custom-<8hex>",name,angle,prompt,enabled,createdAt,updatedAt}]}`；默认 6 固定席不存于文件（代码冻结）；原子写（同目录临时文件+rename）；损坏 fail-safe 回默认 6 + 告警，写动作 409 不覆盖。
- `roundtable/ROUNDTABLE.json`（v2.4，Lead 写）：`{schemaVersion:1,current:{round,status:"open"|"frozen",seats:[seatId…],records:[{seatId,kind,summary,evidence?,at?}]},frozenRounds:[{round,frozenAt,planFile,participants,noNewObjections,costQuestionsClosed?,minimalEvidenceComplete?}]}`；`current.seats`/`participants` 为**开轮快照**（默认 6 id 按 proposal→safety→user→challenge→split→cost 顺序 + 当时已启用自定义 id 排在成本之前；6..38 个、不重复）；`records[].seatId` 必须 ∈ 快照；`kind` 可为 `proposal|objection|response|revision|note|cost_question|cost_response|minimal_evidence`（其它归一为 `note`）；缺默认席→ok+warnings/`missingDefaultSeats`（不补造）；结构非法/文件过大/记录 seatId 越界→status `corrupt`（不显示进度）；配置变更不改写已开轮的快照；冻结硬条件：质疑席无新成立异议 + 成本席最小可实现动作问题全部闭环（`costQuestionsClosed=true`） + 各席所有保留提议有不可再精简证据（`minimalEvidenceComplete=true`）。
- 样例见 `templates/status.example.json`、`templates/execution-plan.example.json`、`templates/EVIDENCE-MANIFEST.example.json`。

## 3. Host API（`/api/prw-progress/*`）

- 同意门：`GET/POST /consent`（唯一免门控路由）；所有旧+新业务路由在同意记录缺失/过期/损坏/拒绝时返回 `403 {ok:false,code:"consent_required"}`，不读文件/token、不建定时器、不写草稿。
- 旧路由保留：`GET /tasks`、`GET /task`、`POST /log`、`POST /free-prw`、`POST /review-rules`、`POST /feedback`（兼容解析；新安全边界不依赖其默认回落）。`/task` 响应新增 `execution`。
- 新路由（严格 sessionId：必须存在且能解析出工作目录，不回落默认目录；忽略前端 `workspace` 参数）：
  - `GET /evidence?sessionId=&id=` → 安全元数据视图（不含文件正文，不抓 URL）。
  - `GET/POST /board` → 留言板；POST `{action:"post"|"status", ...}`。
  - `GET/POST /auto-advance` → 自动推进开关/状态；`POST /auto-advance/handover {sessionId,id}` 显式 id 交接旧看门狗。
  - `GET/POST /auto-feedback` → 自动上传开关/状态（无 token 内容）；`POST /auto-feedback/retry {sessionId,fingerprint?,confirmRepost?}` 手动重试/对账。
  - `GET /roundtable-seats?sessionId=&id=` / `POST /roundtable-seats`（v2.4）→ 任务级圆桌席位视图与写动作（`add`/`toggle`/`remove`）；作用域/错误码/损坏 fail-safe 见 v2.4 契约。
- `POST /feedback` 需要 `projectId`（必填）+ `consent:true` + `submissionId`（UUID v4）；固定三项由后端强制（忽略 include*）。

## 4. 自动推进（插件自有看门狗 + 超时自动拉起）

- 状态：`$DSH_HOME/prw/auto-advance.json` `{enabled:boolean}`，缺省开，损坏/不可读按关（fail-closed）；同意门未过不启动。
- 自动拉起：`agent/error` 超时且 PRW Agent → `whenIdle()` 后再次检查开关+同意 → `agent.followup({id:UUID,role:"user",source:{kind:"prw-auto-resume"},content})`；3 次/10 分钟；关后不注入已排队项；已注入不撤回。
- 看门狗：`setInterval(300s).unref()`（不创建 Host Schedule 行）；跟踪 `prw-lead` 根 Agent；只对 `status.watchSessionId === 会话 id` 的绑定任务、非终态、无 blockers/needsDecision、活动 mtime 超 10 分钟且 Agent idle 时注入一次 `source.kind:"prw-watchdog"` 的自查提醒（3 次/10 分钟限频），追加 `watchdog` 日志并触发自动反馈。
- 旧 Lead 看门狗：只按**显式 id** `schedule.view` → 核对目标会话 → `schedule.edit(active:false)` → 复核 paused → 写 `$DSH_HOME/prw/watchdog-ledger.json`；从不 `list/catalog`、不按标题/节奏猜、不动普通用户 Schedule；retired 不被重开复活。真实 `ctx.get("schedule")` 集成未实测（仅 fake service 单测）。
- 未绑定任务、未交接旧条目、运行中回合、已入收件箱消息不在管控内。

## 5. 自动上传反馈（label `auto-feedback`）

- 状态/账本：`$DSH_HOME/prw/auto-feedback.json`；盐：`feedback-salt`；草稿：`<workspace>/.dsh/feedback/auto-feedback-*.md` 或 `$DSH_HOME/prw/feedback-drafts/`。
- 唯一出站内容由 `buildAutoFeedbackPayload` 白名单 DTO 构造：环境标量（版本/平台/arch/`profileKind`，无 userAgent）、项目枚举标量（HMAC `projectAlias`、`stageOk` 布尔、percent 等，无项目名/标题/current/next）、日志仅 `ts/actor/type` + 固定占位（`evidence`/`data`/自由文本不上传）、事件只出 `errorClass` 枚举（`timeout|auth|rate_limit|invalid_request|network|server|aborted|unknown|host_error`）。自动指纹只由 module/kind/errorClass/httpStatus/toolError/projectAlias 计算；手动反馈每次提交用随机 `submissionId`（UUID v4）作指纹身份，不哈希自由文本。
- 事件源：`agent/error`（所有 preset；超时/非超时/真实 loop 内层 cause；`aborted` 跳过）、独立 60 秒绑定任务失败采样（`status.failed===true` 或 stage failed，自动推进关且无轮询也能上传一次）、看门狗异常、手动结构化反馈、Host 未预期异常（`err.expose!==true`）、上传失败状态（不递归上传）。**不覆盖**：渲染层 JS 崩溃、DSH 核心/OS 崩溃、其他应用、作为普通工具结果返回给模型的工具错误。
- 状态机：`drafted → pending → uploading → uploaded | failed | rate_limited | label_unverified | unknown_outcome`。按指纹 in-flight 单飞（事件/定时器/手动重试同一入口）；每次 POST 尝试先原子落盘；滚动 1h≤6、24h≤30 次 POST 尝试；401/403/404/422 等确定失败不自动重试；429 退避自动重试≤5；请求已发出后的超时/网络/408/5xx → `unknown_outcome` 不自动重发，仅手动 retry 先用 title 含指纹的 GitHub search（**不限定 label**）对账，命中则采纳并补标；未命中且已过 24h 且 `confirmRepost:true` 才允许一次新 POST；重启时 `uploading` → `unknown_outcome(interrupted_unknown)`。`label_unverified` 只补标不新建 Issue；关闭开关/拒绝同意只阻止新请求与新定时器，在途 201/4xx/5xx 结果仍落账。
- label：创建前 `ensureLabel`（GET label；404→POST labels；任何失败 `label_unavailable` 不建 Issue）；201 后校验响应 labels，缺失则 add-label 一次并核对，仍缺记 `label_unverified`（不记 uploaded、保留 issueUrl、不重发新 Issue）。422 按校验失败，不触发建 label。
- Token：`PRW_FEEDBACK_TOKEN_FILE` → `~/Desktop/token.txt` → `gh auth token`；只在内存中进 Authorization header；不写入草稿/账本/错误/状态/测试输出；状态 API 只返回 `tokenAvailable/tokenSource`。
- 手动反馈：`consent:true` + 项目必选；固定三项结构始终存在（未绑定写占位）；上传开关只管自动采集——已同意用户手动点击“生成并上传（公开 Issue）”仍会公开上传；自动事件在开关关时只写安全草稿。
- 周分析（每周五 09:00 Asia/Shanghai，本机日程「自动反馈 Issue 每周分析」）由 Lead 读取 `label:auto-feedback` 的 issues（最近 7 天新增/更新优先）；插件保证 label、标题 `[自动反馈][模块][类别] <fp16>`、正文含版本/模块/指纹/环境摘要/固定三项。

## 6. 免责声明 / 同意门 / intake / demo-first

- 条款单一来源 `lib/prw-terms.mjs`：`TERMS_VERSION = 2026-12-28.2`、`TERMS_HASH = 442b10e33f4148e7f5d2a22b7ec0da7cc238ea8e118b5187a8e4256b1755a3a2`（①开发辅助 as-is 不保证/不构成专业建议；②禁止违法与未许可受监管业务；③用户自担但不排除法定责任；④高风险/受监管业务须持牌专业人士；⑤非法律意见、发布前专业审阅）。`DISCLAIMER.md`、README 章节、设置页免责声明、同意门弹窗由同一来源生成或逐字断言。**文本为草案，不替代法律意见；正式发布前建议专业审阅。**
- 同意记录 `$DSH_HOME/prw/consent.json` `{version,hash,acceptedAt}`；`consent-declined.json` 拒绝标记（接受成功会清除）；`evaluateConsent` 六态 `accepted|required|declined|outdated|invalid|error` 全部 fail-closed；写失败拒绝并保持停用。同意门只控制 dsh-prw 插件自身侧栏/API/后台；不能阻止 DSH 自己其他模式/其他插件；daily-mode preset 的模型回合由 DSH 控制。
- intake/go 门、UI demo-first、看门狗插件托管、免责声明已写入实际加载面：`~/.dsh/AGENTS.md`、`cordis.patch.yml` 的 PRW/daily persona、`skills/multiagent-pipeline/SKILL.md`（§10–13）、`skills/daily-mode/SKILL.md`、四个角色 prompt；`lib/prw-intake-gate.mjs` 在新建 PRW 根会话（`agent/created` 且 `source==="startup"`）以非唤醒 `agent.inject` 附入 gate 提醒。真实模型遵从率未实测。

## 7. 验证边界（不写 PASS 的项）

- 真实 DSH 侧栏加载新前端并做同意门点击/拒绝/版本变化：待 G-DEMO 用户确认后写 client.js，再由 WH 实测。
- 真实 DSH `openResource` 本地预览、确认门前无网络/无 tab、DSH localStorage 布局记录：WH 探针；未过则本地“打开原文”按钮不可用/BLOCKED。
- 真实插件计时/看门狗注入、真实 `ctx.get("schedule")` 交接：fake 单测已有；真实隔离 DSH 由 WH 验证；未过则自动推进标 BLOCKED。
- 真实 GitHub token 权限、label、上传与对账：本机 `%USERPROFILE%\Desktop\token.txt` 存在（PM 未读取其值）；由 WH 在授权内做安全 smoke；未过则设置显示“上传受阻/BLOCKED”，不记已验收。
- 真实模型对新增指示（intake/go、demo-first、免责声明、看门狗托管）的遵从率未实测。


## v2.2 预览版契约（0.4.0-preview.2，已发布 beta 历史）

- 版本：npm 最新已发布 dsh-prw@0.3.0；该历史契约对应已发布 0.4.0-preview.2（旧行为；后续预览见 CHANGELOG 与 v2.3 契约）。
- auto-advance.json 增 runtime：`{lastCheckAt,lastCheckResult:"normal|injected|rate_limited|error"|null,nextCheckAt,lastHeartbeatResult,heartbeatLogAt,lastError:{at,taskId,reason:"stale|rate_limited|error"}|null,lastFiredAt:{at,taskId,sessionId}|null,recent:[{at,result,taskId?}](≤10)}`；缺省/损坏逐字段清洗为空；写 enabled 保留 runtime；GET/POST /auto-advance 返回安全 runtime（lastFiredAt 去 sessionId）。禁用/停表 nextCheckAt=null；start 才设；正常 tick 不清 lastError；normal 不调用 followup/onWatchdogAnomaly；injected 保留 onWatchdogAnomaly。
- 看门狗日志独立 `$DSH_HOME/prw/watchdog-log.jsonl`（结果 normal/injected/rate_limited/error/switch；normal 30min 或结果变化节流；读 200、裁剪 500），**不写任务 PROJECT-LOG**；stale 活动=max(status/execution-plan mtime, PROJECT-LOG 非 watchdog 可解析 ts 最大值)，无则 0 绝不用 mtime 兜底。`GET /task` 返回该任务 watchdogLog 最近 50。
- `POST /api/prw-progress/log` 接受可选 `data`（普通对象、JSON ≤8192 字符、经 redactSecrets）；run-record 约定 `{kind:"run-record",runType,result,summary,detail,files[]}`。client `deriveRunRecords(logs, runtime, watchdogLog)` 合并任务 run-record / watchdogLog / runtime 合成条目（按 ts+type+result+summary+taskId 去重，≤100，新→旧）。
- 模型例外：`GET /models?sessionId=` → `{ok,rootKey,writable,allowed[],allowedStatus:"ok|disabled|unavailable",roles:{PM:{pin,state:"default|manual|unavailable"},Review,WH},lead:{readonly:true,route:null,note},free:{state:"unavailable",enabled:false,reason}}`；`POST /models {sessionId,role,route:"default"|{provider,model}}` 仅 live PRW 根可写（agents.get→subagents.rootOf；root.id===header.id 且 prw-lead）；额外 scope 字段忽略；role 仅 PM/Review/WH（Lead/未知 → 400 model_role_invalid）；route 不合规 400 model_route_invalid；不在实时 `subagentModelSelection.allowedRoutes()` → 400 model_not_allowed；子会话 GET writable:false、POST 403 model_scope_unavailable。内存 per-root（globalThis Symbol 共享单例），本次运行，重启回默认。prw_delegate 仅手动 pin 且白名单通过时向 startActivation 传 agentOptions:{provider,model}，默认不传。
- 免费 PRW（P2，0.4.0-preview.2 历史：未交付——开关禁用/旧文案；仓库 0.4.0-preview.3 已实现后端+生产 UI，行为见 v2.3 契约）：`POST /free-prw enabled:true` 启动一次完整检测（GET 轮询状态）；`enabled:false`/`action:"disable"|"cancel"` 停一切回 OFF；`action:"revalidate"` 定向完整复验；成功才写 status.freePrw=true；默认/关闭零扫描；FREE_SILENT 零扫描零定时；仅 DEGRADED 每 300s 快检（candidate/negative/unknown）。
- 产出与检查：`status.outputChecks.items` 结构化（group:outputs|verified|unverified|boundaries,title,kind,state,at,detail）；旧 outputs/verified/unverified/boundaries 字符串数组自动降级短标题；每组 Unshown>5 → “还有 N 条”；详情只在后台/运行记录/报告文件。
- 留言板底部社区卡片（0.4.0-preview.2）：`renderBoardPage` 在「自动过滤记录」details 之后渲染可见卡片——标题「QQ 用户群」+「群号 799310080 · 自愿加入」、加入说明、敏感信息提示、120px 二维码（`client.js` 内嵌 data URL，离线可用）；只展示标题与群号 799310080；不进入同意门/条款/自动反馈，不改留言板数据/API/存储/权限。

## v2.3 预览版契约（0.4.0-preview.3，待发布 beta；P2 后端+生产 UI）

- 版本/发布：npm 最新已发布 dsh-prw@0.3.0；beta 标签最新已发布 0.4.0-preview.2（旧行为：免费 PRW 开关禁用/旧文案）。本树 0.4.0-preview.3 含 P2 后端+生产 UI，本轮将发布到 npm beta（未发布 npm；由 Lead 另行确认）。
- 免费 PRW 生产 UI（`client.js`，用户确认 demo rev.13）：设置页运行开关区「免费 PRW」真实开关（`data-prw-free-switch`，`checked=md.free.enabled`、`disabled=!md.writable || saving`）；`onChange` → `POST /api/prw-progress/free-prw {id: selected, sessionId, enabled}`；状态短文案/面板 banner 覆盖 OFF / DETECTING_FULL / FREE_SILENT / DEGRADED_FAST_WATCH / VERIFYING_RECOVERY / 开启失败（`lastError`）；kicker：`free.kicker`（缺省“免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）”）。
- 模型卡（`data-prw-model-card`）：保留 P1 结构（Lead 只读+指路 `/model` 或 composer、PM/Review/WH 下拉取实时 `allowed`，已验证免费/快检候选加注、白名单外 pin 标注不可用）；Lead 显示 `md.lead.route`（真实观测）+ `md.lead.note`，无 Lead select。逐角色 `data-prw-free-role-state` 显示 `free.roles[role]` 的真实 `pin/source/effective/verified/degraded/observed`，chip 覆盖：默认未验证·可能收费 / 检测中·未验证（新派发暂被阻止）/ 恢复中·未验证（新派发暂被阻止）/ 免费自动分配·已验证免费（本次运行；仅新派发）/ 已验证免费（手动固定）/ 手动固定·非已验证免费（按手动 pin 派发；触发降级）/ 已失效/无路由·降级（新派发被阻止，不付费兜底）/ 不在白名单不可用。
- 免费面板（`data-prw-free-panel`，虚线框；无演示场景条/模拟按钮/假模型名/假数据）：真实字段 `lastFast`/`fastChecks`/`nextCheckAt`/`candidates`/`pendingVerify`/`lastError`/`verifyError`；候选改选按钮（`data-prw-free-adopt="role|provider|model"`）只对“手动 pin 且未 verified、且 pin≠候选”的角色显示 → `POST /api/prw-progress/models {sessionId, role, route:{provider,model}}`（后端 `onPinChanged` 命中候选才启动定向完整复验；UI 的“验证中”只认刷新后的 `free.state/pendingVerify`）；「重新验证当前选择（定向完整复验）」→ `POST /free-prw {id, sessionId, action:"revalidate"}`（`disabled = !enabled || saving || !writable || state∈{DETECTING_FULL,VERIFYING_RECOVERY}`）；「取消 / 关闭免费 PRW」→ `action:"cancel"`（`disabled = !enabled || saving || !writable`）。
- 动作失败/缺省视图：`ok:false`（HTTP 200 或 4xx）一律映射为诚实错误写入 `m.freeError`（`free_no_revalidate_target` / `free_prw_not_enabled` / `free_verify_in_progress` / `model_not_allowed` 等），`finally` 始终 `GET /models`（+ 已选项目 `GET /task`）刷新，不做乐观翻转；`md.error` / `md.free` 缺失 / 未知 state（含旧 `"unavailable"`）→ banner“免费状态不可用/未知（以 Host 返回为准）”、开关与全部免费动作禁用、不显示“免费优先已生效”、不伪造角色/候选；`md.writable=false`（子会话只读）→ 开关/动作/下拉/改选候选全禁用。
- 旧 `status.freePrw` 不产生活动状态：开关 checked 只来自 `md.free.enabled`；`status.freePrw===true` 且 free 未启用仅显示“旧 status.freePrw 标记·未生效（不产生活动计划，以当前免费状态为准）”；`free.enabled=true` 即使 `status.freePrw=false` 也按 Host view 显示已开启。
- 诚实文案：仅写“免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）”；不写全员免费/永久免费/绝不转收费；不原样粘贴后端 `free.label`/`free.notes.*`（改写避免禁词子串）；保留 FREE_SILENT 静默转收费盲区（provider 可能静默转收费；快检不是计费监控；不承诺长期免费）；仅降级每 300s 快检、快检只出 candidate/negative/unknown、不授 verified、不替换手动 pin、手动优先/非合格手动共存但降级、Lead 不计触发/不保证免费、仅本次运行/重启 OFF。
- 测试：`test/prw-free-p2b-ui.test.mjs`（假 React 各状态渲染/逐角色/Lead 只读/按钮禁用/缺省不可用/禁词/无假数据/静态无 demo 标记与新增定时器）、`test/prw-sidebar-v2-stateful.test.mjs`（hooks 运行时 + mock fetch：开启/取消/重新验证/改选候选/失败路径的真实请求 body 与刷新）、`test/prw-free-p2b-docs.test.mjs`（版本/文档/规则当前状态）；默认/关闭/页面刷新/5s 轮询不触发任何免费扫描（后端 P2-A 语义未改）。
- 边界：不改 P2-A 后端语义、同意门/terms/自动反馈、demo 文件；不 commit/push/publish。真实桌面 DSH GUI 需重启后由用户/Lead 确认；P2-B 仅以 Node/假 React/stateful 测试 + 静态渲染验证（真实免费模型 E2E 见 P2-A spike 报告）。

## v2.4 预览版契约（0.4.0-preview.3，待发布 beta；圆桌席位）

- 版本/发布：仍是 0.4.0-preview.3（未发布 npm；已发布 0.4.0-preview.2 仍为旧行为；发布/commit/push 由 Lead 另行确认）。本轮只新增圆桌席位生产实现，不改 P2-A/B 语义（除 `route()` 错误序列化加法附加 `code`），不改 terms/consent/免责声明。
- 页签与 UI：`TABS` = 项目进度 / 圆桌 / 证据池 / 设置 / 留言板（roundtable 为第 2 个）；`defaultTab`/`setTab` 白名单含 `roundtable`；daily-mode 仍不渲染 PRW 面板/圆桌（既有隔离不动）。圆桌页（`data-prw-page="roundtable"`）真实数据渲染：`data-rt-host`（主持人 Lead + note；Lead 兼任、不占席、不替代方案席起草、不负责挑错）、`data-rt-summary`（下一轮参与计数 + 本轮轮次/待命）、`data-rt-card="<seatId>"`（6 默认固定席 + 自定义席，成本压轴；`data-rt-check` 默认席 disabled+checked、无 `data-rt-remove`；自定义 `data-rt-remove` 可停用/启用/移除，自定义席排在成本席之前）、`data-rt-status`（固定参与 / 下一轮参与 / 已停用 · 不参与下一轮；成本卡片额外显示“压轴 · 最小可实现动作审查”）、`data-rt-add`/`data-rt-form`（open/closed）/`data-rt-name`(≤30)/`data-rt-angle`(≤80)/`data-rt-prompt`(≤600)/`data-rt-add-cancel`/`data-rt-add-submit`/`data-rt-form-msg`、`data-rt-notice`、`data-rt-error`、`data-rt-readonly`、`data-rt-warning`（seats 配置损坏）、`data-rt-round`（`data-rt-round-status`、`data-rt-current-seats` 本轮快照参与席、`data-rt-missing-defaults`、`data-rt-log-row` 真实记录、`data-rt-log-empty`、`data-rt-frozen` 冻结记录、`data-rt-log-corrupt`）；**没有记录时不编造进度**，缺失快照默认席不补造。
- 数据与 API：`GET /api/prw-progress/roundtable-seats?sessionId=&id=` → `{ok:true,schemaVersion:1,id,rootKey,writable,host:{name:"Lead",role:"主持人",note},seats:[{id,name,angle,desc,prompt,effectivePrompt?,kind:"default"|"custom",fixed,enabled,removable,toggleable,...}],counts:{default:6,customTotal,customEnabled,active},activeSeatIds:[下一轮已启用席 id],revision,updatedAt,status:"ok"|"missing"|"corrupt",error,limits:{maxCustom:12,nameMax:30,angleMax:80,promptMax:600},roundtable:{status:"ok"|"missing"|"corrupt",current,frozenRounds,warnings,missingDefaultSeats}}`；`POST` body `{sessionId,id,action:"add"|"toggle"|"remove",name?,angle?,prompt?,seatId?,enabled?}` → 成功返回同款视图，失败 `{ok:false,code,error}`。**只支持 add/toggle/remove（无 update/改名/改角度端点；`update`/未知 action → 400 `roundtable_seat_action_invalid`）**。
- 作用域与安全（沿用 models API 安全模式）：GET 必须显式有效 `sessionId`（`strictWorkspaceFor` 不回落）+ `resolveLiveRoot` ok（根或子会话）；子会话 `writable:false`；POST 仅 live PRW 根（`!isChild && rootId===sessionId`）。daily / 非 PRW / 未知会话 / 空 sessionId → 403 `roundtable_seats_scope_unavailable`；未知任务/非法 id → 404 `roundtable_seats_task_unavailable`；额外 scope 字段（rootId/projectId/watchSessionId/workspace/scope…）一律忽略（白名单重构入参）；只读文档字段（body 不做白名单外透传）；同意门未过 → 403 `consent_required` 且不读/写；响应不回显任务 status 正文/凭据。
- 校验/错误码：`roundtable_seat_invalid`(400：空名称/空角度/超长/控制字符/enabled 非布尔/缺 seatId)；`roundtable_seat_fixed`(400：对默认 6 席 toggle/remove)；`roundtable_seat_not_found`(404)；`roundtable_seat_name_taken`(409：与默认/保留名“主持人”“Lead”/现有自定义重名，忽略大小写，含已停用)；`roundtable_seats_limit`(409：≥12 个自定义席)；`roundtable_seat_action_invalid`(400)；`roundtable_seats_corrupt`(409：seats.json 损坏时不覆盖)。提示词可选（空则按“名称+角度”生成）；名称/角度拒绝全部控制字符；提示词仅允许换行（拒绝 tab 等其余控制字符）。
- `seats.json` 写入/损坏处理：成功写动作为原子写（同目录临时文件+rename，失败清理临时文件，无残留）；损坏时 GET 200 `status:"corrupt"`，`seats` 只回默认 6 席（`counts.active=6`）；UI 警告 + 摘要只写“席位配置损坏：仅默认 6 席固定（不可移除/停用） · 主持人 Lead”（**不显示“已选择”**），添加/勾选/移除禁用；POST 409 且文件不被改写。
- 记录/快照：`roundtable/ROUNDTABLE.json` 只读、无写 API（Lead 写文件）；`current.seats`/`frozenRounds[].participants` 为开轮快照（id 数组，6..38、不重复；默认 6 必须全在；缺默认席 → ok + `warnings`/`missingDefaultSeats`，不补造；结构非法/越界 seatId → corrupt）；**`missingDefaultSeats` 仅指 current 快照；`frozenRounds[].participants` 缺默认席只记入 `warnings`（`missing_default_seats:<round>:<ids>`），不在 UI 的“本轮…”告警中重复展示**；`records[].kind` 非枚举归一为 `note`，`summary`≤500/`evidence`≤300/`at`≤40 截断；文件记录保留最近 200 条/冻结 20 轮，GET 视图返回最近 60 条记录/最近 5 轮冻结；读取时保留 `frozenRounds[].noNewObjections`/`costQuestionsClosed`/`minimalEvidenceComplete`（缺省归一 `false`，不丢弃）。**增删下一轮生效、不打断当前** 由“配置（seats）与快照（ROUNDTABLE.json）分离读取”保证，有 unit/host 测试。
- `route()` 错误序列化：catch 在 `err.code` 为非空字符串时附加 `code`（加法）；无 code 的旧错误响应保持 `{ok:false,error}`；500 内部错误保持不暴露。既有 `/models`、`/free-prw` coded 4xx 因此也带 code（客户端 `client.js` 本就读取 `j.code`）。
- 客户端刷新/竞态：`refreshAll` 的 5s 轮询与「刷新」按钮加载 `GET /roundtable-seats`；但 **表单打开（`seatForm.open`）或 `seatBusy` 时跳过对 `seats` 的覆盖**，不冲掉输入/提示；POST 后以响应视图为准（无乐观翻转），POST 失败后强制 GET 刷新并显示映射后的中文错误；不新增 `setInterval`/`setTimeout`（仍各 1 处）与 `localStorage`（仍 2 处）；无 `dangerouslySetInnerHTML`。
- 与 demo rev.4 的 deviation（合理且有意）：① 无“恢复默认席位”按钮（demo 中隐藏；默认 6 席不可移除/停用，不存在恢复需求）；② 自定义卡片 `desc`=「自定义席位 · 角度：<angle>」（与 demo 同式派生）；③ 状态 pills 用真实参与态（固定参与 / 下一轮参与 / 已停用 · 不参与下一轮），不用 demo 的假状态（已提交方案 v2/已核对安全边界/9 项·4 并行组/待命·下一轮生效）；④ 本轮块读真实 `ROUNDTABLE.json`（无→「尚无圆桌记录（待命）」；有→本轮快照参与席、记录、冻结记录），无 demo 的第 2 轮/已冻结（6 席）假数据；⑤ 主持人 note 来自服务端视图（默认文案与 demo 一致）；⑥ 表单占位示例改“法务 / 可访问性 / 运维”（demo 示例含默认席名，易触发重名）；⑦ 校验比 demo 更严（控制字符、保留名、上限 12）；⑧ 无演示控件/模拟按钮。已同步 rev.4 的 head 口径、`data-rt-order`“发言顺序”块与 `data-rt-freeze-gate`“冻结条件（硬门槛）”块；自定义席默认提示词（`derivePrompt`）与 demo rev.4 一致。
- 规则/文档/全局同步：仓库 `skills/multiagent-pipeline/SKILL.md`、`skills/prw-decision/SKILL.md`、`skills/review/SKILL.md`、`skills/daily-mode/SKILL.md`、四角色 prompt（lead 新增 ROUNDTABLE SEATS 段；pm/review/wh 加执行角色不进圆桌默认席位句）、`cordis.patch.yml` persona（PRW 固定入口+默认 6 席/自定义/快照/主持边界；daily 去旧词）、README/PREVIEW/CHANGELOG/docs(md+html)/locale/package.json；全局 `~/.dsh/AGENTS.md`（7 行：7/17/19/25/59/65/74）与 `~/.dsh/skills/{multiagent-pipeline,prw-decision,review}/SKILL.md` 主文件；nested 旧副本与 `.bak-*` 判遗留不加载（记录不改）。证据与哈希见任务 `work/evidence/`。
- 测试：`test/prw-roundtable-seats.test.mjs`、`prw-roundtable-seats-host.test.mjs`、`prw-roundtable-ui.test.mjs`、`prw-roundtable-stateful.test.mjs`、`prw-roundtable-docs.test.mjs`；`prw-sidebar-v2-ui.test.mjs`（5 tab）、`prw-sidebar-v2-stateful.test.mjs`（5 tab + seats mock）、`prw-g1-instructions.test.mjs`（roundtable planning needle）、`daily-mode-static.test.mjs`（不启用圆桌）同步。
- 边界/未验证：不改 demo；不改已发布 preview.2；不 commit/push/publish；不新增通用派发后门（圆桌各席为 Lead 组织的席位视角并如实记录，不冒充独立子代理）；**真实桌面 GUI 重载、含自定义席的真实 Lead 圆桌执行（真实模型会话）未端到端验证**；已做 Node 假 React/stateful 测试（未做生产 UI 的 headless CDP 或真实 DSH GUI 重载；headless Edge CDP 23/23 仅针对 demo rev.4）。
