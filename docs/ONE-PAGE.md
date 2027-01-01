# PRW 一张图（简明版）

> 可视化可编辑版：[ONE-PAGE.html](ONE-PAGE.html)（浏览器打开，点右上角「✏️ 开启编辑」，改完导出 HTML）。  
> 完整架构与修改指南：[ARCHITECTURE.md](ARCHITECTURE.md)。

## 一条主线

```text
① 圆桌（定方向，临时）
   Lead 主持 · 方案席出方向/可行方案 · 安全/用户视角/质疑席/任务划分席按本席视角提要求与改进（不替其他席位权衡） · 质疑席提有证据的新异议 · 任务划分席给任务树 · 成本席压轴做最小可实现动作审查（其他席位发言后逐项要不可再精简证据）
        ↓ 质疑席提不出新成立异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据
② PLAN-FROZEN.md（+ 任务树）→ 圆桌各席视角解散
        ↓ 只以冻结案启动
③ PRW 执行（临时）
   Lead 顶层负责
     └─ PM 拆解/方案/代码 → Review 方案门 → PM 实现 → Review 产物门 → WH 执行
            WH 真实反馈只报 Lead；Lead 决策后发 PM 细化；普通问题不重开圆桌
        ↓ 达标
④ Lead 验收 → 交付；完成或放弃即收尾解散
```

## 思维导图

```text
PRW
├─ ① 规划｜圆桌线（临时）
│   ├─ 方案席：方向 + 可行性 + 证据 + 边界 + 备选路线（逐条回应修订）
│   ├─ 质疑席：只提新异议；没证据或“我觉得”不算
│   ├─ 安全 / 用户视角 / 质疑席 / 任务划分席：按本席视角提要求与改进，不替其他席位权衡
│   ├─ 成本（压轴）：其他席位发言后逐项审查，要求不可再精简证据
│   ├─ 自定义席：名称 + 角度 + 可选提示词（增删下一轮生效）
│   ├─ 任务划分席：任务树；并行优先；串行/脉动写原因
│   └─ 出口：PLAN-FROZEN.md → 临时角色解散
│
├─ ② 执行｜PRW 线（临时）
│   ├─ Lead：目标 / 顶层规划 / 防漂移 / 全过程监控 / 最终验收
│   ├─ PM：任务拆解 / 实施方案 / 代码
│   ├─ Review：方案门 → 产物门（只看是否守住 PLAN-FROZEN）
│   └─ WH：Review PASS 后执行；真实反馈只报 Lead
│
├─ ③ 监控｜看门狗 + 自救 + 峰值门控
│   ├─ 300 秒只查：空转 / 停转 / 漂移（不扫免费模型名单）
│   ├─ 峰值窗口：auto=false 首次询问（暂停到谷值（默认）/继续本次/本时段继续）；auto=true 静默暂停、谷值恢复；不建 schedule（0.6.0 后端）
│   ├─ 有异常才报 Lead；正常静默
│   └─ request timed out：不等用户点“继续”，立即自动拉起（3 次/10 分钟/agent）；峰值无 override 记 pending，谷值/continue 触发
│
└─ ④ 支撑｜DSH 插件
    ├─ 看进度：标题栏「PRW 进度」→ 右侧栏，每 5 秒刷新
    ├─ 留痕迹：status.json（原始内表英文 canonical + 中文转译层）/ PROJECT-LOG.jsonl / REVIEW-RULES.md
    ├─ 选模型：免费 + ≥100B + 工具可用 → smoke/试测 → 五维评分
    ├─ 开关（P2，0.4.0-preview.3 首次实现，随 0.5.0 发布；0.6.0 已发布于 npm latest/beta（2027-01-01）；0.5.1 为上一版历史；已发布 0.4.0-preview.2 仍为旧行为历史）：true=本次运行启用免费策略（可能混合/降级，不等于全员免费）；false=默认/手动；Lead 不保证免费
    ├─ 0.6.0 后端（UI 已实现双语/精简/自动错峰/字体）：intake 新鲜度 CLI、峰值/谷值错峰 API+CLI、上下文自动搬家 HANDOFF+新会话 API+CLI
    └─ 反馈：本机生成反馈包；复制完整内容或打开 GitHub Issue（不自动提交）
```

## 只需记住

1. **先圆桌，后 PRW**；冻结后不再重开规划。
2. **两条线都临时，用完即散**；唯一跨线交接是 `PLAN-FROZEN.md`。
3. **Review 两门**：方案门 → 产物门，都 PASS 才让 WH 执行。
4. **WH 真实反馈只报 Lead**；Lead 决策→PM 细化。
5. **300 秒看门狗只报异常**；`request timed out` 立即自动拉起，不等用户。
6. **硬停才找用户**：外部登录/2FA、付费未授权、凭据交接、越权/不可逆、改目标/验收。
7. **进度看侧边栏，日志/Review 规则也在侧边栏**；模型只选免费且 ≥100B、工具可用、试测通过的。

## 改哪里

- 流程/角色规则：`skills/multiagent-pipeline/SKILL.md`、`skills/review/SKILL.md`
- 侧边栏：`client.js`；Host API/自动拉起：`index.js`
- 五维权重：`lib/prw-review.mjs`
- 免费识别/≥100B：`lib/prw-free-models.mjs`；模型评分：`lib/prw-model-capability.mjs`
- 完整文件树/改哪张表：`ARCHITECTURE.md`

---

## 2027-01-01 0.6.0 当前状态（已发布 npm latest 与 beta，未发布 GitHub release，UI 已实现双语与精简）

> **版本**：**dsh-prw 0.6.0 已发布于 npm latest 与 beta（2027-01-01），未发布 GitHub release**；**0.5.1 为上一版历史**。tarball shasum 以 `npm view dsh-prw@0.6.0 dist.shasum` 为准（不在此写死）。0.6.0 后端提交 `f9c32dd`、`121e957`、`985f634`、`1a812cf`；本次追加双语侧栏 + UI 精简生产化（`client.js`/`lib/prw-stage-labels.mjs`/Host 字体同源路由 `GET/HEAD /api/prw-progress/fonts/noto-sans-sc.woff2`/`package.json.files` 加 `assets`）与测试/文档；不改法律文本。

- **intake 会话新鲜度（121e957）**：新 root 先跑 `node bin/prw-session-fresh.mjs <sessionId>`（无参数读 `$DSH_SESSION_ID`；`--json`；退出码 0=fresh/1=not-fresh/2=usage/3=unknown/4=invalid）。真实用户消息轮数 ≤9 为 fresh → **不得建议新开**，按当前会话澄清→go→圆桌/PRW；≥10 为 not-fresh → 才可按旧规则建议新开；unknown 保守、不循环建议；保留 go 门与 1–7 条。`lib/prw-intake-gate.mjs` 的 `INTAKE_GATE_PROMPT` 已含此规则。
- **峰值/谷值错峰（985f634）**：`lib/prw-peak-hours.mjs` + `lib/prw-auto-advance.mjs` 门控 + `index.js` timeout auto-resume pending/谷值定时器 + `bin/prw-peak.mjs`；默认 command-code + `deepseek/` 前缀，Asia/Shanghai 周一–周五 09:00–12:00、14:00–18:00 峰值，其余/周末全天谷值；配置 `$DSH_HOME/prw/peak-hours.json`，`auto` 默认 false；坏配置 fail-closed 不覆盖（写 409 `peak_hours_corrupt`）。auto=false：峰值窗口首次注入 `source:{kind:"prw-peak"}`，Lead 用 `ask_user_question` 问三选项：暂停到谷值（默认）/继续本次/本时段继续；auto=true：静默跳过注入记 `peak_pause`（30 分钟节流）、谷值自动恢复、不询问；手动消息与运行中回合不受限；绝不为看门狗建 `schedule_create`/`schedule_edit`。API `GET/POST /api/prw-progress/peak`；CLI `prw-peak status|choice|set-auto`；测试 `test/prw-peak-hours.test.mjs` 21 个。**设置页“自动错峰”复选框已真实接线（默认不勾、失败回滚）；峰值提示条/按钮仍属 Phase 2（未实现）。**
- **上下文达阈值自动搬家（1a812cf，后端）**：`lib/prw-context-handoff.mjs` + `bin/prw-context-handoff.mjs` + `index.js` `installContextHandoff` + `GET/POST /api/prw-progress/handoff`；默认 `{enabled:true, thresholdTokens:1000000}`（64K–2M 可调），`effectiveThreshold=min(thresholdTokens,contextWindow)`，`pressureTokens>=effectiveThreshold`；仅 `prw-lead` live root；安全边界 `agent/turn-stopping`/`agent/status idle`；每 root 只成功搬一次；失败留旧会话并提示、5/10 分钟退避、3 次停手；`HANDOFF.md`（9 节 0–8）+ `HANDOFF.json`；旧文件归档 `handoff-archive/`；脱敏 + 最终守卫 fail-closed；凭据只写位置不读值；新会话 `agents.create`（同工作区、`prw-lead`、旧根路由、setup mount）→ 按北京当天 `YYYYMMDD` 命名（无日期追加、空名 `PRW-YYYYMMDD`、冲突 a…z、用尽 `handoff_title_exhausted`、80 字节预算）→ 持久化 migrated → `prw-handoff` followup（<1500 字符）→ 旧会话保留并提示（新标题/新会话 id/HANDOFF 路径/不会自动切换界面）；失败回滚；followup 失败保留 migrated/新会话并提示部分失败。**不自动切前端界面**；Lead 必须告知用户新会话标题/HANDOFF 路径并让用户手动切换。测试 `test/prw-context-handoff.test.mjs` 32 个。
- **免费 PRW provider 刷新（f9c32dd）**：开启/再次启用/revalidate 清 `envCache` 重读 provider；`index.js` 用 `getProviderEnv` live 回调读 profile YAML；profile `allowedModels` 已追加 command-code 4 个免费模型（重启后生效；真实 provider 网络调用未重测）。
- **`status.json` 与双语架构（用户 2026-12-31 23:58 更新；取代“展示字段直接写中文”旧规则）**：原始内表/内置数据一律英文 canonical（默认 6 席名称/角度/描述、stage 枚举、内置标签与错误信息）；英文界面直接读取原始英文，中文界面由转译层（`lib/prw-stage-labels.mjs`、`client.js` 的 `rt.seat.*` 等）生成中文。写 `status.json` 时 `stage` 用英文规范值（`Roundtable planning` / `Plan review` / `Implementation` / `Self-test` / `Artifact review` / `WH verification` / `Lead acceptance` / `Completed` / `Paused` / `Blocked` / `Failed` / `Unknown`）；旧英文 slug（如 `lead-acceptance` / `artifact-review` / `plan-review` / `implementing`）与旧中文 stage 作为别名兼容读取，但新写入以英文规范值为准。`title`/`current`/`next` 等自由文本不机翻，按写入原文显示（可写中文或英文）。见 `templates/status.example.json`（`stage`: `Implementation`）与 `skills/multiagent-pipeline/SKILL.md` §6。
- **已完成 UI（0.6.0）**：4 页签（留言板移除、后端保留）、联系方式进设置、自动错峰复选框真实接线（`GET/POST /api/prw-progress/peak`）、免费 PRW 单一入口、自动上传默认勾选、全量 zh/en 字典双语文案（单按钮中↔英切换；默认内部只读跟随 DSH 语言）、状态标签双语（Host `stageLabel`）、去啰嗦（长说明/规则收进默认折叠，合规文本保留可展开）、`::selection` 高对比修复、严格字号层级 `FS`（18/16/15/14/13/12.5/12/11.5/11/10.5/10）、Noto Sans SC（SIL OFL 1.1，免费可商用，随包同源提供、无外部 CDN，许可证 `assets/fonts/OFL.txt`）。
- **Phase 2 未做 UI / 未验证**：峰值询问提示条/按钮（Lead 仍用 `ask_user_question`）、搬家设置控件、搬家后自动切换前端会话（不自动切前端界面，需告知用户）未做；真实 DSH 桌面端到端搬家、真实 provider 网络检测、真实时间到点峰值暂停/恢复长时观察、真实桌面侧栏逐项点击/字体视觉走查未验证；日常模式自动推进与 `progress-table` 钩子仍未实现；`execution-plan` 仍为 PM-24 未跟踪占位文件。详见 `ARCHITECTURE.md` 顶部「0.6.0 当前状态」与 `SIDEBAR-V2.md` 文末。

---

## 2026-12-27 单入口更新（历史口径；0.6.0 现状见上）

一个用户入口 `PRW`（唯一 DSH preset `prw-lead`）；内部 PM/Review/WH 由 PRW 角色表 + 运行时在 `agent/created` 装配（职责段 + 继承工具掩码，首轮前生效、冷恢复重装、失败 fail-closed）。派发只用 `prw_delegate`（Host 授权树 lead→pm、pm→review|wh；预保留 childId 的耐久身份；DSH 托管 spawn 本地可续子代理，不传 agentPreset）。等待：中间角色须在所需结果到齐前保持 `wait_agent` 在途，超时/无关输入返回≠完成须续等；parent 通知只在直接父在线/ACTIVE/同树且未 closing 时送达，离线/释放/closing 不保证、不升级/不补发；脚本化 mock 模型实测 fast/timeout 续等通过，不构成任意模型遵从率或通知必达。掩码仅继承面、非安全沙箱。任何日志记录过 prw-pm/prw-review/prw-wh 的会话不可冷恢复（旧日志只读保留），旧 prw-lead 根可恢复。详见 README 同日章节与 docs/MIGRATION-SINGLE-ENTRY.md。

### 并列补充（2026-12-27）：日常模式 daily-mode

除 PRW 外新增并列、独立的用户自选模式 `daily-mode`（显示名「日常模式」）：单一直接执行者，查官方手册/帮助/本地文档 → 最短可行步骤 → 实际验证 → 简明报告；不启用圆桌/PLAN-FROZEN/PRW/PM/Review/WH/Review 门/看门狗/PRW 进度日志。独立工具面（文件/终端/搜索/jobs/普通 schedule+goal/web/cordis/skills/plugin manager+market/document/todo/ask-user/present）不含 `prw-role-toolkit`/`prw_delegate`/`tool-subagent-control`；`tool-skill.excludedSkills` 排除 `multiagent-pipeline/prw-decision/review` 并保留 `dsh-doc`/新增 `daily-mode` 指引；PRW 的 `excludedSkills` 只追加 `daily-mode` 以保持其可见目录不变。R1 自动拉起仅 `prw-lead`（根/子代理）；R3 仅 daily 会话隐藏「PRW 进度」按钮/面板换单行中性提示；全局 AGENTS 仅对 daily 豁免流程条款，不豁免安全/权限/隐私/确认，强制 PRW 条首句有例外指针。安全边界为 persona/skill 行为边界 + DSH 原生审批/沙箱，非强沙箱、不声称真实模型 100% 遵从；真实模型/GUI 未实测项见任务报告。详见 README「日常模式（daily-mode）」。
