# dsh-prw 0.4.0-preview.2 — 预览说明

> npm 最新**已发布**版本：0.3.0。本 preview（0.4.0-preview.2）本轮将发布到 npm **beta** 标签：`npm i -g dsh-prw@beta`；latest 仍为 0.3.0。（上一预览 0.4.0-preview.1 已发布到 beta，记录见 CHANGELOG。）

## 已包含（P1）
- 留言板底部社区卡片（0.4.0-preview.2 新增）：位于「自动过滤记录」之后的可折叠区外可见卡片；标题「QQ 用户群」+「群号 799310080 · 自愿加入」、加入说明与「群内请勿发送 Token、密码或 API Key。」提示；右侧 120px 二维码以 base64 data URL 内嵌在 client.js（浏览器端离线可用、无外部 URL/无运行时文件读取）；只展示标题与群号 799310080；不进入同意门/使用条款，不进入自动反馈 Issue，不改留言板数据/API/存储/权限；README 与 docs/COMMUNITY.md 已带群入口（二维码资产 docs/assets/qq-group-799310080.png）。
- 设置页精简：3 个真开关；自动推进一行紧凑状态（最近自检/结果/下次/最近异常）；自动上传只显示计数，有失败/待重试才显示「立即重试」；7 个本机偏好合为默认折叠「显示与提醒」；固定规则三句；默认折叠「反馈 / 遇到问题」手动表单（6 字段与现有语义不变）；后台细节默认折叠含运行记录、上传与诊断、记日志、Review 规则。
- 模型选择（手动/默认）：模型卡 Lead 只读（预览版不读取/不显示实际路由，请用 /model 或 composer）；PM/Review/WH 下拉仅「默认」或 DSH 实时 allowedModels 路由；按 live PRW 根内存态生效，仅本次运行，重启/新项目回默认；prw_delegate 对 PM/Review/WH 手动 pin 传 agentOptions.provider/model，默认不传；白名单外 pin 保存被拒/标不可用，不静默改默认；不改 Lead。
- 运行记录与静默看门狗：runtime 状态（lastCheckAt/lastCheckResult/nextCheckAt/lastHeartbeatResult/heartbeatLogAt/lastError/lastFiredAt/recent）；正常心跳只写插件状态 + 节流日志一条/状态不进入对话/不调用 onWatchdogAnomaly/不上传；真正异常内部提示保留（onWatchdogAnomaly 保持）；看门狗日志独立 `$DSH_HOME/prw/watchdog-log.jsonl`，不写任务 PROJECT-LOG、不刷新 stale 判据；`POST /log` 可选 data（普通对象 ≤8192 字符，经 redactSecrets）；run-record 约定经 /log data 写入；`/task` 返回该任务的 watchdogLog；GET/POST /auto-advance 返回安全 runtime（不含 sessionId）。
- 产出与检查：status.outputChecks.items 结构化四组（或旧 outputs/verified/unverified/boundaries 字符串降级短标题）；顶部 counts 摘要、默认折叠、每组最多 5 短行（图标/类型/标题/时间）+ 还有 N 条；长详情/证据/Review 报告只留后台细节/运行记录/报告文件。

## 未包含（P2 长尾；不得宣称可用）
- 免费 PRW 自动检测（完整在线检测/价格/资格/smoke/凭据/快照）、300s 快检脚本、自动免费路由分配、真实路由观测（agent/pre-step）、手动 pin 定向复验/自动角色候选复验、DEGRADED_FAST_WATCH/FREE_SILENT 状态机、免费自动补位。
- P1 行为：免费 PRW 开关一律未勾选/不可开启；POST /free-prw enabled:true → HTTP 200 {ok:false, code:"free_detector_unavailable", error} 且不改 status.freePrw；零扫描、零探测、不授予 verified-free；旧 status.freePrw:true 仅显示“旧版标记·未生效”。
- G1 指示面已在 0.4.0-preview.1 补齐（后续预览沿用）：skill §14 + 免费口径收窄、四角色 prompt、cordis PRW persona、全局 AGENTS、G1 after/hashes（.before 保留）；docs/SIDEBAR-V2.md 已写 v2.2 契约。

## 数据/兼容
- 数据目录 `$DSH_HOME/prw/` 不变；terms 版本/hash 不变（2026-12-28.2 / 442b10e3…a3a2），无需重新同意；显示偏好 localStorage 键 dsh-prw.ui-prefs.v1 不变。
- 0.4.0-preview.2 仅新增留言板底部社区卡片与版本号；留言板数据/API/存储/权限与同意门/自动反馈均不变。
- 回退：用回 0.3.0 包即可；preview 新增的 watchdog-log.jsonl 不影响旧版。
