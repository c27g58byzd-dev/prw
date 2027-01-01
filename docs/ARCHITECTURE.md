# PRW 插件架构（可编辑版）

> 更新：2027-01-01（0.6.0 **已发布 npm latest 与 beta（2027-01-01），未发布 GitHub release**；0.5.1 为上一版历史）· 仓库 `dsh-prw` HEAD `4f29809`  
> 可编辑可视化版：[`ARCHITECTURE.html`](ARCHITECTURE.html)。本文件是文字源；改这里或直接改 HTML 都可以。
> **只想快速看懂：** 先看 [`ONE-PAGE.html`](ONE-PAGE.html)（可编辑）或 [`ONE-PAGE.md`](ONE-PAGE.md)（文字/Mermaid 源）。
>
> **历史说明**：下方 §1–§7 为 2026-12-27 的架构初稿与后续增补（含 “npm latest 仍为 0.2.0”、“当前 106 tests” 等当时口径），不代表 0.6.0 现状；0.6.0 当前模块/API/CLI/未做 UI 以本文件顶部「0.6.0 当前状态」为准。

PRW 不是一条流程，而是**两条临时线 + 一套插件支撑**：

- **圆桌线**：Lead 主持；默认 6 固定席（方案席/安全/用户视角/质疑席/任务划分席/成本，成本压轴做最小可实现动作审查）+ 已启用自定义席；各席只从本席视角充分发言、不替其他席位权衡；质疑席提不出新成立异议 + 成本席最小可实现动作问题全部闭环 + 所有保留提议有不可再精简证据 → `PLAN-FROZEN.md` → 圆桌各席视角解散。
- **PRW 线**：只以冻结案启动，Lead 顶层负责，PM/Review/WH 执行，300 秒看门狗只报异常，完成/放弃即解散。
- **插件支撑**：把角色预设/技能、侧边栏、项目文件、校验器、免费模型门禁和评分账本做成可复用资产。

---

## 0.6.0 当前状态（2027-01-01；已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）

> 版本状态：**dsh-prw 0.6.0 已发布于 npm latest 与 beta（2027-01-01），未发布 GitHub release**；0.5.1 为上一版历史。tarball shasum 以 `npm view dsh-prw@0.6.0 dist.shasum` 为准（不在此写死）。本次追加双语侧栏 + UI 精简生产化：`lib/prw-stage-labels.mjs`（12 条双语状态表）+ `lib/prw-progress-api.mjs` 非破坏附加 `status.stageLabel:{zh,en}`；`client.js` 全量 zh/en 字典、单按钮语言切换（默认内部只读跟随 DSH 语言；`UI_LANG` store 同步面板/Header/chip `PaneTitle` seat）、4 页签去 board UI（后端 board 保留）、自动错峰真实接线、免费 PRW 单一入口、去啰嗦折叠、`::selection` 修复、`FS` 字号层级、Noto Sans SC（SIL OFL 1.1，`assets/fonts/`）；`index.js` 新增 `GET/HEAD /api/prw-progress/fonts/noto-sans-sc.woff2` 同源字体路由；`package.json.files` 加 `assets`。不改法律文本、不改 PM-24 未跟踪文件。0.6.0 后端提交：`f9c32dd`、`121e957`、`985f634`、`1a812cf`。

**新增/变更的后端模块与接线**

| 能力 | 模块 / 接线 | 说明 |
|---|---|---|
| 免费 PRW provider 刷新（f9c32dd） | `lib/prw-free-prw.mjs` + `index.js`（`getProviderEnv` live 回调读 profile YAML） | 开启/再次启用/revalidate 时清 `envCache` 重读 provider；profile `allowedModels` 已追加 command-code 4 个免费模型（重启后生效；真实 provider 网络调用未重测） |
| intake 会话新鲜度（121e957） | `lib/prw-session-fresh.mjs`、`bin/prw-session-fresh.mjs`、`lib/prw-intake-gate.mjs`（`INTAKE_GATE_PROMPT` 新规则） | 新 root 先跑 CLI；fresh ≤9 轮不得建议新开、not-fresh ≥10 才可、unknown 保守不循环建议；退出码 0/1/2/3/4；保留 go 门与 1–7 条；测试 `test/prw-session-fresh.test.mjs` 9 个 + intake 4 个 |
| 峰值/谷值错峰（985f634） | `lib/prw-peak-hours.mjs`、`lib/prw-auto-advance.mjs`（峰值门控）、`index.js`（timeout auto-resume 峰值 pending / 一次性谷值定时器 / ≤30s 有界重估）、`bin/prw-peak.mjs` | 默认 command-code + `deepseek/` 前缀，Asia/Shanghai 周一–周五 09:00–12:00、14:00–18:00 峰值，其余/周末全天谷值；`auto` 默认 false；坏配置 fail-closed 不覆盖（写 409 `peak_hours_corrupt`）；override 按 rootId；auto=true 静默跳过注入记 `peak_pause`（30 分钟节流）、谷值自动恢复；auto=false 每峰值窗口首次注入 `source:{kind:"prw-peak"}`，Lead 用 `ask_user_question` 问三选项（暂停到谷值（默认）/继续本次/本时段继续）；`continue_once` 只放行一次、`continue_window` 本时段照常、`pause` 静默；保留 3 次/10 分钟限流；不打断运行中回合、不阻断手动消息；`lib/prw-auto-resume.mjs` 未改；测试 `test/prw-peak-hours.test.mjs` 21 个 |
| 上下文达阈值自动搬家（1a812cf） | `lib/prw-context-handoff.mjs`、`bin/prw-context-handoff.mjs`、`index.js`（`installContextHandoff` + handoff 路由） | 配置 `$DSH_HOME/prw/context-handoff.json` 默认 `{enabled:true, thresholdTokens:1000000, minTokens:64000, maxTokens:2000000}`；`effectiveThreshold=min(thresholdTokens,contextWindow)`、`pressureTokens>=effectiveThreshold`；仅 `prw-lead` live root；安全边界 `agent/turn-stopping` + `agent/status idle`；手动 migrate-now 需 idle；每 root 只成功搬一次；失败留旧会话并提示、5/10 分钟退避、3 次停手；`HANDOFF.md` 0–8 共 9 节 + `HANDOFF.json`；归档 `handoff-archive/HANDOFF-<YYYYMMDD-HHmmss>.md|json` 后原子重写；文件总线/证据池 sha256/bytes/mtime/purpose（敏感/符号链接/越界/超大跳过计数）；脱敏 + 最终守卫 fail-closed；凭据只写位置/用途/是否有效/2FA 本人不读值；新会话 `agents.create`（同工作区、`prw-lead`、旧根路由、setup mount）→ rename（北京当天 `YYYYMMDD`、冲突 a…z、用尽 `handoff_title_exhausted` 不创建、80 字节 UTF-8 预算）→ 持久化 migrated → followup（`prw-handoff`，路径/摘要，<1500 字符）；旧会话保留并提示（新标题/新会话 id/HANDOFF 路径/不会自动切换界面）；失败回滚；followup 失败保留 migrated/新会话并提示部分失败；测试 `test/prw-context-handoff.test.mjs` 32 个 |

**0.6.0 API（`/api/prw-progress/*`，Host 已实现；自动错峰复选框与字体路由已接入 UI，其余 UI 现状见上）**

- `GET /api/prw-progress/peak?sessionId=…`：峰值/谷值状态、auto、override、规则、下次切换时间；坏配置 409 `peak_hours_corrupt`。
- `POST /api/prw-progress/peak`：`{sessionId,action:"set-auto",auto:boolean}` 或 `{sessionId,action:"choice",choice:"continue_once"|"continue_window"|"pause"}`；仅 live PRW root（子会话/daily/未知 403）；非峰值 choice 400 `peak_not_in_window`；坏配置 409。
- `GET /api/prw-progress/handoff?sessionId=`：live PRW root/child 可读（child `writable:false`；daily/非 PRW/未知 403）。
- `POST /api/prw-progress/handoff`：`{sessionId, action:"set-settings", enabled?, thresholdTokens?}`、`{sessionId, action:"migrate-now"}`；409 码 `handoff_agent_busy`、`handoff_already_migrated`、`handoff_title_exhausted`、`handoff_followup_failed`（后两者/后者语义见上表）；`enabled=false` 时手动仍可。

**0.6.0 新增 CLI（不联网、不读凭据值；`package.json` bin 已映射）**

```text
prw-session-fresh      bin/prw-session-fresh.mjs <sessionId> [--json]        # 无参数读 $DSH_SESSION_ID；退出码 0/1/2/3/4
prw-peak               bin/prw-peak.mjs status|choice|set-auto [...]        # choice --root <id> --choice …；set-auto --root <id> --on|--off
prw-context-handoff    bin/prw-context-handoff.mjs status|settings|migrate --root <id> [--dry-run|--write] [--json]  # 退出码 0/1/2
```

**0.6.0 双语架构与 status.json 写入（用户 2026-12-31 23:58 更新；取代“展示字段直接写中文”旧规则）**

- 原始内表/内置数据一律英文 canonical：默认 6 席名称/角度/描述/提示词、stage 枚举、免费 PRW 等内置标签与错误信息为英文；英文界面直接读取原始英文，中文界面由转译层（`lib/prw-stage-labels.mjs`、`client.js` `rt.seat.*`）生成中文；自定义席位/任务自写内容按原文显示、不机翻。
- `status.json` 的 `stage` 新写入用英文规范值（`Roundtable planning` / `Plan review` / `Implementation` / `Self-test` / `Artifact review` / `WH verification` / `Lead acceptance` / `Completed` / `Paused` / `Blocked` / `Failed` / `Unknown`）；旧英文 slug（如 `lead-acceptance` / `artifact-review` / `plan-review` / `implementing`）与旧中文 stage 作为别名兼容读取；`title`/`current`/`next` 自由文本不机翻（可写中文或英文）。
- 已同步位置：`skills/multiagent-pipeline/SKILL.md`（§6 + 示例）、`lib/prw-roles/lead.mjs` prompt（`STATUS.JSON / BILINGUAL SOURCE-OF-TRUTH`）、`cordis.patch.yml` PRW persona、`templates/status.example.json`（`stage: Implementation`）、README、本文件、`docs/ONE-PAGE.md`、`docs/SIDEBAR-V2.md` 与 `test/prw-v060-docs-rules.test.mjs`。不改 `lib/prw-progress.mjs` 校验/读取兼容逻辑。

**0.6.0 未做 / 未验证（如实）**

- **Phase 2 UI 未做（本次已实现双语侧栏 + 精简 UI，见上）**：峰值询问提示条/按钮（Lead 仍用 `ask_user_question`）、搬家设置控件、搬家后自动切换前端会话。Host 无切前端接口；客户端有 `uiWorkspace.openSession`，留待后续 UI 任务。真实 DSH 桌面逐项点击与菜单/字体视觉走查未做。
- **真实端到端未验证**：真实 DSH 桌面端到端搬家（真实 1M 压力触发、真实 `agents.create` + preset mount + rename + followup）、真实 provider 网络检测、真实时间到点峰值暂停/恢复长时观察、真实 DSH 桌面侧栏逐项点击与字体加载视觉走查；自动化以 fake ctx/fake React 按 DSH 源码签名与渲染测试验证。
- **仍未实现**：日常模式自动推进（daily-mode 不运行 PRW 看门狗/自动推进）；`progress-table` 钩子；`execution-plan` 仍为 PM-24 未跟踪占位文件（未提交、未纳入 0.6.0）。
- **测试基线（开工）**：`node --test test/*.test.mjs` → 506 tests / 505 pass / 0 fail / 1 skipped / exit 0；本次同步后数字与日志见任务 `2026-12-31-prw-v060-docs-rules` 的 `work/evidence/` 与自测报告。
- **规则文本同步**：`skills/multiagent-pipeline/SKILL.md` §15（intake 新鲜度 / 峰值谷值 / 上下文搬家）+ P2 状态 4 处修正；`skills/prw-decision/SKILL.md` 记录边界小引；`lib/prw-roles/lead.mjs` 追加 `0.6.0 RULES` 段；`cordis.patch.yml` PRW persona 同步；仓库外全局 AGENTS/skills/profile persona 由 Lead 另处理。

---

## 1. 运行流程（两条临时线）

```mermaid
flowchart TB
  U[用户] --> L[Lead 主持]
  subgraph RT[圆桌线 · 规划 · 用完即散]
    L --> B[方案席：方向/可行性方案]
    L --> R[质疑席：有证据的新异议]
    L --> T[任务划分席：任务树/并行优先]
    L --> S[安全/成本/用户视角：约束与改进]
    B <--> R
  end
  RT --> F[PLAN-FROZEN.md + TASK-SPLIT]
  F --> P[PRW 线 · 执行 · 用完即散]
  subgraph P
    L2[Lead 顶层：目标/顶层规划/防漂移/监控/验收] --> PM[PM：拆解/方案/代码]
    PM --> G1[Review 方案门]
    G1 -->|PASS| PM2[PM：按过审方案实现]
    PM2 --> G2[Review 代码·产物门]
    G2 -->|PASS| WH[WH：执行并回报]
    WH -->|真实反馈只报 Lead| L2
    L2 -->|普通反馈| PM
    L2 -->|推翻前提/改方向| RT
    W[300s 看门狗：空转/停转/漂移/免费名单] -->|异常才报| L2
    AR[Host 自动拉起：timeout 后 followup] --> L2
  end
  P --> D[交付 / 验收 / 收尾]
```

**不能混的边界**

- 圆桌和 PRW **各自临时、用完即散**；跨线唯一交接是 `PLAN-FROZEN.md`（+ 冻结的 `TASK-SPLIT`）。
- WH 反馈只给 Lead；Lead 决策后再发 PM。普通实现问题不重开圆桌。
- Review 不改产物、不重审方向/可行性；两门都拿 `PLAN-FROZEN` 当方向源。
- 本轮 `request timed out` / 运行失败**不是硬停**：立即重试/恢复，不等用户点“继续”，也不等 300 秒心跳；只有反复不可恢复才 `BLOCKED`。
- 硬停找用户：外部登录/2FA、付费未授权、凭据交接、越权/不可逆、改目标/范围/验收。

---

## 2. 软件分层（代码里长这样）

```mermaid
flowchart LR
  subgraph Browser[DSH Web Client · 浏览器]
    HB[会话标题栏按钮\n「PRW 进度」]
    SB[右侧栏 tab\nPRW 进度每5秒刷新]
    PF[项目选择 / 进度条 / 任务块 / 日志]
    FT[免费 PRW 开关 / 记日志 / Review 规则输入]
    HB --> SB --> PF --> FT
  end

  subgraph Host[DSH Host 插件 · index.js]
    H1[HTTP 路由 /api/prw-progress/*\n同源检查]
    H2[installAutoResume\nagent/error timeout → followup]
    H3[workspaceDirFor(sessionId)\nsessions + workingDirectory]
  end

  subgraph Lib[纯逻辑库 · 可单测 · 无网络]
    L1[prw-progress.mjs\n进度/日志/渲染]
    L2[prw-progress-api.mjs\n任务读写/freePrw/Review规则]
    L3[prw-review.mjs\n五维/阈值/evaluateReview]
    L4[prw-task-split.mjs\n任务树校验]
    L5[prw-free-models.mjs\n免费候选 + ≥100B]
    L6[prw-model-capability.mjs\n探针 → 五维账本]
    L7[prw-auto-resume.mjs\n超时判定/限流]
  end

  subgraph Data[本地文件 · 唯一事实源]
    D1[.dsh/tasks/&lt;id&gt;/status.json]
    D2[PROJECT-LOG.jsonl]
    D3[REVIEW-RULES.md]
    D4[free-models-report.json\nmodel-capability-ledger.json]
  end

  subgraph CLI[CLI 工具]
    C1[prw-preflight]
    C2[prw-progress]
    C3[prw-free-models --bench]
  end

  Browser -->|same-origin fetch| H1
  H1 --> H3
  H1 --> L2
  L2 --> L1
  L2 --> Data
  H2 --> L7
  L3 --> L6
  L5 --> C3
  L6 --> C3
  C3 --> D4
  C1 --> L3
  C1 --> L4
  C2 --> L1
  Data --> C2
```

### 2.1 Client 半（`client.js`）

- 由 `package.json` 的 `dsh.client` 加载（`platform: web`, `immediately: true`）；模块 id `dsh-prw`。
- 注册点：
  - `ctx.sidebarRightTabs.register({ id: 'prw:progress', kind: 'prw-progress', title: () => 'PRW 进度' })`
  - `ctx.slots.register` on `sidebar.right.pane.tab` key `prw:progress` → `ProgressPanel`
  - `ctx.slots.register` on `conversation.session.header.actions` id `prw-progress-open` → 标题栏 **PRW 进度** 按钮
- `ProgressPanel` 每 5 秒 fetch 当前会话 `GET /api/prw-progress/tasks` 和 `task?id=...`；服务端用 `sessionId` 解析当前会话工作目录。
- 面板内容（0.4.0-preview.3 已同步 P2 生产 UI，待发布 beta；已发布 0.4.0-preview.2 仍为旧禁用/旧文案历史）：项目下拉、总进度条、当前/下一步/阻塞、任务块表、项目日志、**记一条项目日志**、**免费 PRW 开关**（真实开关：OFF/DETECTING_FULL/FREE_SILENT/DEGRADED_FAST_WATCH/VERIFYING_RECOVERY/开启失败；逐角色实际/有效路由与来源、重新验证/取消/改选候选走真实 API；Lead 只读实际路由+指路 DSH 原生选择器；无演示控件/假数据）、**自定义 Review 规则** textarea（保存到 `REVIEW-RULES.md`）。
- 使用 `--dsw-alias-*` 主题变量，不另外 iframe/独立站。
- 底部折叠的 **「反馈 / 遇到问题」**：类型、标题、描述、复现/预期/可选联系方式 + 勾选是否附带环境/项目摘要/最近 20 条日志；生成只写本地，提供「复制完整反馈内容」「打开 GitHub 新建 Issue」「预览反馈包」。

### 2.2 Host 半（`index.js`）

- `ctx.inject(['webServer'], ...)` 注册 6 条 exact route（不处理别的路径）：

| Method | Path | 作用 | 数据落点 |
|---|---|---|---|
| GET | `/api/prw-progress/tasks` | 当前会话工作区 `.dsh/tasks` 中有 `status.json` 的项目 | 读 `status.json` |
| GET | `/api/prw-progress/task?id=` | 项目进度、日志（最后 200 条）、Review 规则 | 读 |
| POST | `/api/prw-progress/log` | 追加日志（自动脱敏） | `PROJECT-LOG.jsonl` |
| GET/POST | `/api/prw-progress/free-prw` | P2（0.4.0-preview.3 已实现，未发布 npm；生产 UI 已同步；已发布 0.4.0-preview.2 仍为旧行为）：GET 返回根作用域免费状态视图（子会话只读）；POST `{sessionId,enabled:true}` 开启一次完整检测（DETECTING_FULL）；`enabled:false`/`action:disable|cancel` 停一切并 OFF；`action:revalidate`（`role?`）定向完整复验；只读 `sessionId/id/enabled/action/role`，忽略额外 scope 字段；检测成功才镜像 `status.freePrw:true`，失败/取消/关闭为 false | 内存 plan + `status.json` 镜像 |
| POST | `/api/prw-progress/review-rules` | 写项目自定义 Review 规则 | `REVIEW-RULES.md` |
| POST | `/api/prw-progress/feedback` | 组装并脱敏反馈包，保存到本机；返回 GitHub 新建 Issue URL（不自动提交） | `.dsh/feedback/feedback-*.md` |

- 同源检查；只允许合法 task id（不允许 `..`、路径分隔）；错误 NodeError → 400 JSON。
- `workspaceDirFor(sessionId)`：用 `sessions.get(id)` + `workingDirectory.get(session)` 取该会话真实工作目录；无会话时退回 `defaultDirectory`。
- `installAutoResume(ctx)`：监听 `agent/error`，仅 timeout 类错误 → 等待 `agent.whenIdle()` → `agent.followup({source:{kind:'prw-auto-resume'}, ...})`；每个 agent 10 分钟最多 3 次，`agent/disposed` 清理，非 timeout 忽略。
- Host 插件通过 `cordis.patch.yml` 的 `- id: dsh-prw / name: dsh-prw` 行挂载（不是自动加载 `index.js`）。

### 2.3 纯逻辑模块（改行为优先改这里）

| 文件 | 职责 | 关键导出/行为 |
|---|---|---|
| `lib/prw-progress.mjs` | 进度/日志基础 | `validateStatus`, `appendLog`(append-only + 脱敏), `readLog`, `summarize`, `renderProgressHtml` |
| `lib/prw-progress-api.mjs` | 任务目录读写 | `listTaskProjects`, `readTaskProject`, `appendTaskLog`, `setFreePrw`, `writeReviewRules` |
| `lib/prw-review.mjs` | 原五维评分**唯一来源** | `REVIEW_DIMENSIONS` {方向30,可行30,工程15,风险成本10,交付15}, `PASS_LINES {L2:85,L3:90}`, `weightedScore`, `evaluateReview` |
| `lib/prw-task-split.mjs` | 圆桌任务划分席输出校验 | `parallel/pulse/serial`, 非 parallel 必须 modeReason, 叶节点 ≤ freeModelMaxScale, sibling 写范围不重叠 |
| `lib/prw-free-models.mjs` | 免费候选识别 | 读 catalog 快照；OpenRouter/Vercel/OpenCode=价格字段；NVIDIA=Free Endpoint 列表；`selectLargeFreeModels` 总参数≥100B + 工具可用 |
| `lib/prw-model-capability.mjs` | 模型能力账本 | 复用 `prw-review`；`deriveModelScores`, `scoreProbeResults`, `buildCapabilityLedger`；4 题探针锚定，BLOCKED 不评分 |
| `lib/prw-auto-resume.mjs` | 超时自动拉起辅助 | `isTimeoutFailure`, `createResumeLimiter`, `autoResumePrompt` |
| `lib/prw-feedback.mjs` | 用户反馈包 | `validateFeedbackInput`, `buildFeedbackReport`, `buildGitHubIssueUrl`, `truncateForIssue`；只生成 / 保存，不自动提交；反馈类型 bug/feature/usage/other；默认附带环境、当前项目摘要、最近20条日志，均可取消；自动脱敏；GitHub URL 只带截断正文，完整内容在本机文件并可复制 |

### 2.4 CLI

```text
bin/prw-preflight.mjs     review <json> | task-split <json> | project <dir>
bin/prw-progress.mjs      show <dir> | log <dir> ... | analyze <dir> | render <dir>
bin/prw-free-models.mjs   <snapshot-dir> [--bench <probe.json>] [--ledger <out.json>]
```

- 所有 CLI 是 Node ESM、无第三方依赖、无网络调用；`--bench` 的探针 JSON 由外部采集器提供（同一格式 4 题 × 模型）。
- `prw-free-models` 读 snapshot 目录：`catalog-openrouter.json`、`catalog-vercel-ai-gateway.json`、`catalog-opencode-go.json`、`catalog-nvidia.json`、`parameter-evidence.json`、`nvidia-free-endpoints.json`、可选 `model-capability-bench.json`。
- 有 bench 才输出 `model-capability-ledger.json`；没 bench 只输出 `free-models-report.json`。

### 2.5 预设与技能（规范层）

- `cordis.patch.yml` 只注入**一个** DSH Agent preset：`prw-lead`（显示名 PRW，唯一用户入口；旧 `prw-pm`/`prw-wh`/`prw-review` 声明已删除）。PM/Review/WH 等是 PRW 内部角色：`lib/prw-roles/*.mjs` + `lib/prw-role-table.mjs` + `lib/prw-role-runtime.mjs` + `lib/prw-delegate-tool.mjs`，在 `agent/created` 装配，不是用户可选 preset；skills 路径由 `dsh-prw/package.json` 的 `skills` 目录解析。
- `skills/multiagent-pipeline/SKILL.md`：总流程 / 角色 / 硬停 / 自动拉起 / 模型选择 / 免费开关 / 看门狗。
- `skills/prw-decision/SKILL.md`：圆桌（Lead 主持；默认 6 固定席 + 自定义席；开轮快照记 `roundtable/ROUNDTABLE.json`）；只规划，不套 PRW。
- `skills/review/SKILL.md`：Review 两门、五维评分、真阻断、扣分、自定义 Review 规则、模型能力账本。
- 运行时全局副本：`~/.dsh/skills/<name>/SKILL.md`；全局规则：`~/.dsh/AGENTS.md`。

---

## 3. 数据流与文件事实源

```text
浏览器 ProgressPanel
  └─ fetch /api/prw-progress/* (same-origin, sessionId)
       └─ Host index.js → workspaceDirFor(sessionId)
            └─ <workspace>/.dsh/tasks/<task-id>/
                 status.json         进度、freePrw、blockers、blocks
                 PROJECT-LOG.jsonl   append-only，appendTaskLog 自动脱敏
                 REVIEW-RULES.md     项目自定义 Review 规则（只能加严）
  └─ 返回 {status, log, reviewRules}

反馈生成（不自动外发）
  ProgressPanel 反馈表单 → POST /api/prw-progress/feedback
       → <workspace>/.dsh/feedback/feedback-YYYYMMDD-HHMMSS.md
       → 返回 file + markdown + GitHub new-issue URL（用户自行复制/提交）

离线检测/评分（不联网）
  catalog-*.json + parameter-evidence.json + nvidia-free-endpoints.json
       → bin/prw-free-models.mjs → free-models-report.json
       + model-capability-bench*.json → model-capability-ledger.json
```

- 状态文件由 Lead/PM 维护或由侧边栏写；UI 不另存数据库。
- 真实任务目录里的其他规则文件：`PLAN-FROZEN.md`（圆桌冻结）、`task-split.json` / `TASK-SPLIT`、`review.json`、`REVIEW-RULES.md`、`PAID-OVERRIDE.md`（若付费）、`HANDOFF.md`、`RUNBOOK.md`、`RESUME.md`、`decision-log.md`。

---

## 4. 免费模型门禁与评分链（固化在代码里）

```mermaid
flowchart LR
  A[provider 目录快照] --> B[提取免费候选]
  B --> C[筛选：通用文字聊天 / 工具可用 / 排除别名]
  C --> D[总参数 ≥100B + 参数证据]
  D --> E[free-models-report.json]
  E -->|当前可用的模型| F[4题探针：2推理 + JSON + 工具调用]
  E -->|当前不可用/超时/429/400/404| G[BLOCKED\n不评分]
  F --> H[五维评分\nprw-model-capability.mjs]
  H --> I[model-capability-ledger.json\n原始五维 + 加权 + L2/L3 参考]
  I --> J[Lead 选择 + allowedModels + 真实角色试用]
```

**免费判定（按 provider 不同证据）**

- OpenRouter：`pricing.prompt==0 && pricing.completion==0`；输出模态 exact `["text"]`；需工具。
- Vercel AI Gateway：`type=='language' && pricing.input==0 && pricing.output==0`；工具 via tags `tool-use`。
- OpenCode Go：`type=='chat' && cost.text.input.price==0 && cost.text.output.price==0`；tools `capabilities.tools.supported`。
- NVIDIA：`/v1/models` 无价格字段；必须读 [build.nvidia.com/models](https://build.nvidia.com/models?pageSize=96) 上明确 `Free Endpoint` 徽章的列表（当前 28 个），再用 API id 匹配。普通 Downloadable 不算。`Free Endpoint` 证据 URL 保存在候选 `freeEvidenceUrl`。

**参数与测试**

- 总参数按 MoE 的 **total**（不是 active）≥100B；证据来自 provider 描述、canonical id、HF safetensors total（`parameter-evidence.json`）。未知大小/无工具证据不入选。
- 静态合格只是候选；派发前还要当前 smoke/4 题探针实际返回成功。429/404/400 隐私限制/超时都记 `BLOCKED`，不自动选。
- `freePrw` 镜像（P2，0.4.0-preview.3 已实现，未发布 npm；已发布 0.4.0-preview.2 仍为旧行为）：true 表示本次运行启用免费 PRW 策略（可能 FREE_SILENT 或 DEGRADED 混合态，不等于全员免费/永久免费）；false 表示 OFF/默认/手动；旧 true 不产生活动 plan。状态机/检测/快检/路由观测见 `lib/prw-free-detector.mjs`、`lib/prw-free-prw.mjs`、`lib/prw-route-observer.mjs`；生产 UI 已在 0.4.0-preview.3 同步（待发布 beta；已发布 0.4.0-preview.2 的旧禁用/旧文案为历史）。

**评分锚定（当前版本，见 `lib/prw-model-capability.mjs`）**

- 方向 30：`50 + 25×` 推理正确题数（2 题）
- 可行 30：`50 + 25×` JSON 格式/工具调用正确题数（2 题）
- 工程 15：`100 −` 延迟惩罚（成功任务中位 >5s −10、>30s −10、>90s −15）`− 25×` 失败/超时数（下限 0）
- 风险成本 10：默认 70；明确 contributor 训练条款 60；允许 `riskCostOverrides`
- 交付 15：严格格式完成题数 `×25`
- 加权 = Σ(分×权重%)；复用 `prw-review.mjs` 的权重与 `evaluateReview`，不另起权重；L2≥85、L3≥90 仅作参考线，方向/可行<75 不过。
- 成功任务 <3，或无当前探针 → `BLOCKED` 不评分；**初评小样本 ≠ PRW Review PASS / 角色认证**。

---

## 5. 文件树（可修改位置）

```text
dsh-prw/
├─ package.json                 # 版本、dsh.client、bin、exports、files
├─ cordis.patch.yml             # 唯一 preset prw-lead + PRW toolkit/Host 插入行
├─ index.js                     # Host/preset 双分支：progress API + auto-resume + 角色运行时/prw_delegate
├─ client.js                    # Client：PRW 进度按钮 + 右侧栏 panel
├─ README.md / CHANGELOG.md
├─ icon.svg
├─ locale/{en,zh}.json
├─ docs/
│  ├─ ARCHITECTURE.md           # 本文件
│  ├─ ARCHITECTURE.html         # 可编辑图（contenteditable + 导出 HTML）
│  └─ PROJECT-001-PREFLIGHT.md
├─ lib/
│  ├─ prw-progress.mjs
│  ├─ prw-progress-api.mjs
│  ├─ prw-review.mjs
│  ├─ prw-task-split.mjs
│  ├─ prw-free-models.mjs
│  ├─ prw-model-capability.mjs
│  ├─ prw-auto-resume.mjs
│  └─ prw-feedback.mjs
├─ bin/
│  ├─ prw-preflight.mjs
│  ├─ prw-progress.mjs
│  └─ prw-free-models.mjs
├─ skills/
│  ├─ multiagent-pipeline/SKILL.md
│  ├─ prw-decision/SKILL.md
│  └─ review/SKILL.md
├─ templates/
│  ├─ review-L2.example.json
│  ├─ task-split.example.json
│  └─ status.example.json
└─ test/
   ├─ prw-review.test.mjs
   ├─ prw-task-split.test.mjs
   ├─ prw-progress.test.mjs
   ├─ prw-progress-api.test.mjs
   ├─ prw-free-models.test.mjs
   ├─ prw-model-capability.test.mjs
   ├─ prw-auto-resume.test.mjs
   └─ prw-feedback.test.mjs
```

**桌面 profile 侧（不属于 repo，修改前先备份）**

- `~/.dsh/profiles/desktop/cordis.patch.yml`
  - `llm-pi-ai.config.providers`: opencode-go / openrouter / vercel-ai-gateway / nvidia 等 provider 与 models。
  - `subagent-model-selection-settings.allowedModels`: 允许子代理调用的模型清单（已包含通过测试的免费 ≥100B 模型）。
- 已存在备份：`cordis.patch.yml.bak-20261226-before-prw-allowed-models`、`cordis.patch.yml.bak-20261226-before-nvidia-glm-allowed`。

---

## 6. 修改指南（改哪个文件）

| 想改什么 | 改哪里 | 注意 |
|---|---|---|
| 五维权重 / 及格线 / 扣分 | `lib/prw-review.mjs` + `skills/review/SKILL.md` + 本文件 | 权重只有这一个代码源；模型评分 `prw-model-capability.mjs` 直接 import |
| 模型评分锚定 / 题量 / BLOCKED 阈值 | `lib/prw-model-capability.mjs` + 测试 | 改后同步 README/技能；试测脚本输出也要匹配 task 名 |
| 免费判定（价格字段、Free Endpoint、≥100B） | `lib/prw-free-models.mjs` + `bin/prw-free-models.mjs` + 技能 | NVIDIA 不能把“可下载”当免费；跟 build.nvidia 列表比对 |
| 自动拉起条件/次数/文案 | `lib/prw-auto-resume.mjs`（纯逻辑）+ `index.js`（事件挂接） | 当前 3 次/10 分钟/agent；非 timeout 不触发 |
| 用户反馈表单 / 收集字段 / GitHub 预填 | `client.js` + `lib/prw-feedback.mjs` + `index.js` + `test/prw-feedback.test.mjs` | 只保存本地，不自动上传；默认日志 20 条、环境/项目摘要可取消勾选；整包脱敏；GitHub URL 只带截断正文，完整内容复制到 Issue |
| 进度字段、日志格式、HTML 快照 | `lib/prw-progress.mjs` + `templates/status.example.json` | `status.freePrw` 是布尔；日志 append-only |
| 侧边栏 UI / 文案 / 刷新间隔 | `client.js` | 用 `--dsw-alias-*` 主题；注册 slots 后需重载插件/刷新页 |
| Host API 路由 / 权限 | `index.js` | 只注册 exact route；task id 校验；同源检查 |
| 预设提示词 / 角色 | `cordis.patch.yml` 唯一 `prw-lead` preset；内部角色 `lib/prw-roles/*.mjs` + `lib/prw-role-table.mjs` + `lib/prw-role-runtime.mjs`；`skills/` | 新增内部角色只改 PRW 角色表/运行时，不加 DSH preset；改技能后同步 `~/.dsh/skills` 和 AGENTS；需重载 |
| 模型可用清单 | `~/.dsh/profiles/desktop/cordis.patch.yml` 的 provider models + allowedModels | 先备份；改后验证 YAML；`plugin_manager set_bundle target=dsh-prw enabled=true` 重载 |
| 项目数据 | `~/.dsh/.../default-workspace/.dsh/tasks/<task-id>/` | 改状态/日志/Review 规则请走 CLI/侧边栏或同一 schema |

## 7. 修改后怎么验证

```sh
cd dsh-prw
node --test test/*.test.mjs                # 当前 106 tests（既有 40 + 新单测 53 + 生产 QA 集成 13）
node --check index.js && node --check client.js
node bin/prw-free-models.mjs <snapshot-dir> --bench <probe.json>
node bin/prw-progress.mjs show <task-dir>
node bin/prw-progress.mjs render <task-dir>
```

- 改客户端/宿主：`plugin_manager set_bundle` 返回 `application: applied` 后，在 DSH 当前会话标题栏点「PRW 进度」验证真实侧边栏；仅槽位注册成功不等于页面可见。
- 改脚本后：对同一 snapshot 跑出的 `free-models-report.json` / `model-capability-ledger.json` 应与旧证据对齐；别把 BLOCKED 算作分数。

---

**编辑方式**

1. 纯文字/Mermaid：直接改本文件。
2. 图形版：用浏览器打开 `docs/ARCHITECTURE.html` → 右上角 **「✏️ 开启编辑」** → 直接改文字 → **「⬇️ 导出修改后的 HTML」** 保存修改版。

---

## 2026-12-27 架构更新：单 preset + PRW 角色运行时（当前实现）

- `cordis.patch.yml`：唯一 `@deepseek-ai/dsh-agent-preset` 行 `preset-prw-lead`（config.id `prw-lead`，name `PRW`）；原 `preset-prw-pm/wh/review` 三行与 `subagent` 工具行已删除。预设内新增 `prw-role-toolkit`（`dsh-prw` 的 preset 作用域半体，仅注册继承工具 `prw_delegate`）与 `tool-document`；保留 `tool-subagent-control`（`wait_agent/list_agents/send_message` 可用；`interrupt_agent` 因当前 `interrupt:false` 不提供，`droppedUnknown` 含它）。
- `index.js`：`apply(ctx, config)` 双分支——`config.role === 'preset-toolkit'` 时只 `installRoleToolkit`；主机挂载保留自动拉起+6 条侧边栏 HTTP 路由并 `installRoleRuntime`。`roleFaults`/`roleDebug` 仅隔离测试注入/只读诊断，发布配置不设。
- `lib/prw-role-table.mjs` + `lib/prw-roles/{lead,pm,review,wh}.mjs` + `lib/prw-role-schema.mjs`：纯数据/纯校验的内部角色表（lead→pm；pm→review|wh；叶不可派），无 DSH preset 注册。
- `lib/prw-role-identity.mjs`：`$DSH_HOME/prw/role-identities.json`（可 `PRW_ROLE_STORE`）耐久 `childId→role`；`reserve` 生成 `session-<uuid>` 并原子写（fsync+rename）；仅允许子角色 pm/review/wh（child 不能声称 lead）。
- `lib/prw-delegate-policy.mjs`：纯授权/模型策略（inherit，不硬编码模型名/不传 agentOptions/agentPreset）。
- `lib/prw-role-assembly.mjs`：`planRoleAssembly(role, inheritedTools)`（allow 仅取实际继承面、缺必需工具 fail-closed、**不点名 `run_code`**、不把 scope 自身/inclusion 当掩码目标）。
- `lib/prw-role-runtime.mjs`：主机 `agent/created` listener；根 Lead 由 `agentPresets.composedPreset(agent.ctx)==='prw-lead'` 且非 subagent 识别；子代理只读自身持久记录；用 `tools.restrict({allow})` 自身校验继承面（将 `providerGated` 的 document_*/web_*/exit_plan_mode 预置 allow，仅丢弃 DSH 报 unknown 的平台缺失名），随后 `planRoleAssembly` 校验必需工具，失败/异常抛 `PRW_ROLE_ASSEMBLY_FAILED` 拒绝创建/恢复；成功才记 WeakMap 角色与审计。
- `lib/prw-delegate-tool.mjs`：plain `ToolDefinition` `prw_delegate`（无需 import `@deepseek-ai/dsh-tools`）；顺序=授权→模型策略→`reserve`→`startActivation({provider:'spawn', childId, label, parent, prompt, signal, delivery:'parent'})`；拒绝/异常审计+失败状态。
- 通知/等待/掩码边界与迁移代价见 `README.md` 同日期章节与 `docs/MIGRATION-SINGLE-ENTRY.md`；实测证据在任务目录 `work/spikes/**`（W0）与 `runs/qa/**`（生产 QA）；均为隔离 DSH_HOME + 本地 mock LLM，不触碰真实 profile/安装目录。未端到端实测：office skill 激活后 `document_*` 在 PM/Review/WH 的真实 schema/调用（仅 DSH `restrict` 接受 `providerGated` 与源码机制证据）、真实 Web UI/真实 profile 切换、真实模型等待遵从率、真实 timeout 对 PRW 子代理端到端自动拉起、PTC 根（默认 native 未启用）。

---

## 2026-12-27 日常模式 daily-mode（并列独立，补充）

- `cordis.patch.yml` 现在有**两个**用户 preset：`preset-prw-lead`（id `prw-lead`/name `PRW`/order 20，内部角色仍由 PRW 角色运行时装配，唯一 PRW 入口）与 `preset-daily-mode`（id `daily-mode`/name `日常模式`/order 30）。daily 独立 persona/agent-instructions/time-context + 通用工具：`tool-bash`∨`tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-schedule`、`command-goal`+`tool-goal`、compaction 组、`tool-ask-user`、`tool-todo`、`tool-web`、`tool-cordis`、`skill-filesystem`、`tool-skill`、`present`、`tool-plugin-manager`、`tool-plugin-market`、`tool-document`。**不挂** `prw-role-toolkit`/`prw_delegate`/`tool-subagent-control`/delegation/plan-mode/任何 PRW 角色运行时或角色表。`tool-skill.excludedSkills=[official-plugins, personalized-pages, multiagent-pipeline, prw-decision, review]`：三件套在 catalog、显式加载与 `/name` 均不可注入（含全局同名副本）；`dsh-doc` 等官方助手保留；`skills/daily-mode/SKILL.md` 只服务日常。PRW 的 `tool-skill.excludedSkills` 仅追加 `daily-mode`，保持 PRW 可见 catalog 与改前一致（PRW 其他行不动）。
- R1：`lib/prw-auto-resume.mjs` 新增 `agentPresetId(agent,ctx)`（`agentPresets.composedPreset(agent.ctx)` 优先、`session.header.agentPreset` 回落、未知 null）与 `isPrwAutoResumeAgent`；`index.js` 的 `installAutoResume` 在 `isTimeoutFailure` 后、pending/limiter 前守卫，仅 `prw-lead`（根/子代理）收到 `[PRW 自动拉起]`；daily/其他/未知不注入也不消耗 limiter。PRW 既有 followup `id`/`role` 脏改保留。
- R3：`client.js` 以 `useSessions(state.byId[sessionId].projectionValues.agentPreset)` 判定；仅 `daily-mode` 时 header 按钮返回 null、`ProgressPanel` 返回单行中性提示「PRW 进度仅用于 PRW 模式。」（不调用原 `PrwProgressBody`、不发 PRW API、无 PRW 控件）；`prw-lead`/其他/未知会话保持原按钮与原主体。组件/条件测试为 Node + fake React（不是真实 GUI）。
- 全局 `~/.dsh/AGENTS.md`：仅在活动模式 `daily-mode` 时对本文件/skills 的强制 PRW/先圆桌/PLAN-FROZEN/PM/Review/WH/看门狗/Review 门等**流程**条款豁免；`强制 PRW` 条首句加例外指针；不豁免安全/权限/隐私/用户确认，其他模式不变；entries 备份/哈希/读回见任务 `evidence/AGENTS.*`。
- 测试：`test/daily-mode-{static,r1,ui,isolated,timeout}.test.mjs`（证据在任务 `work/evidence/**`）；旧 PRW QA 的隔离证据落点改到当前任务 `work/regression/**`（旧任务不再被写入）；`prw-host-wiring` 双用户 preset 守卫适配，其余旧测试不动。未在真实 profile 上以真实模型/GUI 端到端验证；真实重载仅由 WH 在 Review 产物门 PASS 后用官方 `plugin_manager set_bundle`，结果见任务 `WH-REPORT.md`/`verify/**`。
