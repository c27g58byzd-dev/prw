# 侧边栏 v2 — 项目进度 / 证据池 / 设置 / 留言板

> 依据：任务 `2026-12-27-prw-sidebar-v2` 的 `PLAN-FROZEN.md` v2 + `pm-plan-v2.md` rev.5（Review 方案门 v5 PASS）。
> 本文记录**已实现的后端契约**与**等待/未验证边界**；实现状态以任务 `status.json`、`work/evidence/`、`reviews/` 为准。

## 1. 用户可见结构（前端 client.js，等待 G-DEMO 确认后写入）

- 四个页签固定顺序：`项目进度 | 证据池 | 设置 | 留言板`。前场只显示项目实际内容，不显示流程/角色词。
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
- 样例见 `templates/status.example.json`、`templates/execution-plan.example.json`、`templates/EVIDENCE-MANIFEST.example.json`。

## 3. Host API（`/api/prw-progress/*`）

- 同意门：`GET/POST /consent`（唯一免门控路由）；所有旧+新业务路由在同意记录缺失/过期/损坏/拒绝时返回 `403 {ok:false,code:"consent_required"}`，不读文件/token、不建定时器、不写草稿。
- 旧路由保留：`GET /tasks`、`GET /task`、`POST /log`、`POST /free-prw`、`POST /review-rules`、`POST /feedback`（兼容解析；新安全边界不依赖其默认回落）。`/task` 响应新增 `execution`。
- 新路由（严格 sessionId：必须存在且能解析出工作目录，不回落默认目录；忽略前端 `workspace` 参数）：
  - `GET /evidence?sessionId=&id=` → 安全元数据视图（不含文件正文，不抓 URL）。
  - `GET/POST /board` → 留言板；POST `{action:"post"|"status", ...}`。
  - `GET/POST /auto-advance` → 自动推进开关/状态；`POST /auto-advance/handover {sessionId,id}` 显式 id 交接旧看门狗。
  - `GET/POST /auto-feedback` → 自动上传开关/状态（无 token 内容）；`POST /auto-feedback/retry {sessionId,fingerprint?,confirmRepost?}` 手动重试/对账。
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
- 半月分析由 Lead 日程读取 `label:auto-feedback` 的 issues；插件保证 label、标题 `[自动反馈][模块][类别] <fp16>`、正文含版本/模块/指纹/环境摘要/固定三项。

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


## v2.2 预览版契约（0.4.0-preview.2，本轮待发 beta）

- 版本：npm 最新已发布 dsh-prw@0.3.0；本树 0.4.0-preview.2 本轮将发布到 beta（latest 仍为 0.3.0；上一预览发布记录见 CHANGELOG）。
- auto-advance.json 增 runtime：`{lastCheckAt,lastCheckResult:"normal|injected|rate_limited|error"|null,nextCheckAt,lastHeartbeatResult,heartbeatLogAt,lastError:{at,taskId,reason:"stale|rate_limited|error"}|null,lastFiredAt:{at,taskId,sessionId}|null,recent:[{at,result,taskId?}](≤10)}`；缺省/损坏逐字段清洗为空；写 enabled 保留 runtime；GET/POST /auto-advance 返回安全 runtime（lastFiredAt 去 sessionId）。禁用/停表 nextCheckAt=null；start 才设；正常 tick 不清 lastError；normal 不调用 followup/onWatchdogAnomaly；injected 保留 onWatchdogAnomaly。
- 看门狗日志独立 `$DSH_HOME/prw/watchdog-log.jsonl`（结果 normal/injected/rate_limited/error/switch；normal 30min 或结果变化节流；读 200、裁剪 500），**不写任务 PROJECT-LOG**；stale 活动=max(status/execution-plan mtime, PROJECT-LOG 非 watchdog 可解析 ts 最大值)，无则 0 绝不用 mtime 兜底。`GET /task` 返回该任务 watchdogLog 最近 50。
- `POST /api/prw-progress/log` 接受可选 `data`（普通对象、JSON ≤8192 字符、经 redactSecrets）；run-record 约定 `{kind:"run-record",runType,result,summary,detail,files[]}`。client `deriveRunRecords(logs, runtime, watchdogLog)` 合并任务 run-record / watchdogLog / runtime 合成条目（按 ts+type+result+summary+taskId 去重，≤100，新→旧）。
- 模型例外：`GET /models?sessionId=` → `{ok,rootKey,writable,allowed[],allowedStatus:"ok|disabled|unavailable",roles:{PM:{pin,state:"default|manual|unavailable"},Review,WH},lead:{readonly:true,route:null,note},free:{state:"unavailable",enabled:false,reason}}`；`POST /models {sessionId,role,route:"default"|{provider,model}}` 仅 live PRW 根可写（agents.get→subagents.rootOf；root.id===header.id 且 prw-lead）；额外 scope 字段忽略；role 仅 PM/Review/WH（Lead/未知 → 400 model_role_invalid）；route 不合规 400 model_route_invalid；不在实时 `subagentModelSelection.allowedRoutes()` → 400 model_not_allowed；子会话 GET writable:false、POST 403 model_scope_unavailable。内存 per-root（globalThis Symbol 共享单例），本次运行，重启回默认。prw_delegate 仅手动 pin 且白名单通过时向 startActivation 传 agentOptions:{provider,model}，默认不传。
- 免费 PRW 预览：`POST /free-prw enabled:true` → HTTP 200 `{ok:false,code:"free_detector_unavailable",error}`，不改 status.freePrw；enabled:false 写 false。无任何免费扫描/检测/自动分配（P2）。
- 产出与检查：`status.outputChecks.items` 结构化（group:outputs|verified|unverified|boundaries,title,kind,state,at,detail）；旧 outputs/verified/unverified/boundaries 字符串数组自动降级短标题；每组 Unshown>5 → “还有 N 条”；详情只在后台/运行记录/报告文件。
- 留言板底部社区卡片（0.4.0-preview.2）：`renderBoardPage` 在「自动过滤记录」details 之后渲染可见卡片——标题「QQ 用户群」+「群号 799310080 · 自愿加入」、加入说明、敏感信息提示、120px 二维码（`client.js` 内嵌 data URL，离线可用）；只展示标题与群号 799310080；不进入同意门/条款/自动反馈，不改留言板数据/API/存储/权限。
