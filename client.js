/* DSH PRW v2 right-sidebar: 项目进度 | 圆桌 | 证据池 | 设置 (zh/en bilingual), with first-use clickwrap consent gate. Plain React via host module table. */
window.__ModuleLoader__.load({
  id: 'dsh-prw',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    // Fixed type scale (user rule 2026-12-31 23:08): every parent level is strictly larger than its children.
    // panel(18) > page(16) > section(15) > card(14) > sub(13) > item(12.5) > body(12) > small(11.5) > meta(11) > micro(10.5) > badge(10).
    // Readability floor: body >= 12px, meta >= 11px, badge/micro >= 10px; the hierarchy is enforced by resizing parents, not by shrinking children.
    const FS = Object.freeze({ panel: '18px', page: '16px', section: '15px', card: '14px', sub: '13px', item: '12.5px', body: '12px', small: '11.5px', meta: '11px', micro: '10.5px', badge: '10px' });

    const { useState, useEffect, useCallback, useRef } = React;

    // 0.6.0 bilingual concise sidebar: 4 tabs (the board UI is removed; the Host board API/data stay intact).
    const TABS = [
      { id: 'project', key: 'tab.project' },
      { id: 'roundtable', key: 'tab.roundtable' },
      { id: 'evidence', key: 'tab.evidence' },
      { id: 'settings', key: 'tab.settings' },
    ];
    const TAB_IDS = ['project', 'roundtable', 'evidence', 'settings'];
    const LANG_PREFS = ['auto', 'zh', 'en'];
    const PREFS_KEY = 'dsh-prw.ui-prefs.v1';
    // langPref: 'auto' (follow DSH, default) | 'zh' | 'en'; persisted locally in dsh-prw.ui-prefs.v1.
    const DEFAULT_PREFS = { defaultTab: 'project', defaultExpand: 'current', showDonePhases: true, compact: false, remindDecide: true, remindBlocked: true, remindDone: true, langPref: 'auto' };
    const REPO_URL = 'https://github.com/c27g58byzd-dev/prw';
    const REFRESH_INTERVAL_MS = 5000;      // fixed 5s polling cadence (implemented as 5 x 1s ticks)
    const REFRESH_TICK_MS = 1000;          // only ticker in the sidebar; also drives the countdown
    const REFRESH_STALE_MS = 15000;        // last successful refresh older than this => "可能已过期"
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    let fallbackOpenResource = null;

    function newSubmissionId() {
      try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID(); } catch { /* fall through */ }
      const hx = () => Math.floor(Math.random() * 16).toString(16);
      let s = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.floor(Math.random() * 16); const v = c === 'x' ? r : (r & 0x3) | 0x8; return v.toString(16); });
      return s;
    }
    function loadPrefs() {
      let p = { ...DEFAULT_PREFS };
      try { const raw = localStorage.getItem(PREFS_KEY); if (raw) { const j = JSON.parse(raw); if (j && typeof j === 'object') p = { ...DEFAULT_PREFS, ...j }; } } catch { /* storage disabled: defaults */ }
      // 0.6.0 migration: the removed 'board' tab (and any invalid value) falls back to 'project'; invalid langPref -> 'auto'.
      if (!TAB_IDS.includes(p.defaultTab)) p.defaultTab = 'project';
      if (!LANG_PREFS.includes(p.langPref)) p.langPref = 'auto';
      return p;
    }
    function savePrefs(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ } }

    // ---------- bilingual dictionary (zh/en; key parity enforced by tests) ----------
    // Keys follow the accepted demo's semantic naming (tab.* / refresh.* / project.* / rt.* / ev.* / set.* /
    // disclaimer.* / lang.* / aria.* ...) and the same English terminology. Production-only areas add keys.
    // Only UI copy lives here: task titles, current/next, evidence titles/summaries/paths, file names, custom seat
    // names, URLs, code, dates and numbers are shown as written and are never translated.
    const I18N_ROWS = [
      // common / tabs / header / refresh
      ['tab.project', '项目进度', 'Project progress'],
      ['tab.roundtable', '圆桌', 'Roundtable'],
      ['tab.evidence', '证据池', 'Evidence pool'],
      ['tab.settings', '设置', 'Settings'],
      ['header.open', '打开项目进度侧边栏', 'Open the project progress sidebar'],
      ['header.label', '项目进度', 'Project progress'],
      ['aria.tabs', '侧边栏视图', 'Sidebar views'],
      // One visible language toggle button (zh <-> en). The internal default (no manual pref / langPref 'auto')
      // still follows the DSH locale read-only; there is intentionally no visible "follow DSH" option.
      ['lang.btnEn', 'EN', 'EN'],
      ['lang.btnZh', '中文', '中文'],
      ['lang.switchEn', '切换到 English', 'Switch to English'],
      ['lang.switchZh', '切换到中文', 'Switch to Chinese'],
      ['refresh.fail', '刷新失败 · 数据可能已过期，点击“立即刷新”重试', 'Refresh failed · data may be stale; click "Refresh now" to retry'],
      ['refresh.button', '立即刷新', 'Refresh now'],
      ['refresh.lastPrefix', '上次刷新 ', 'Last refresh '],
      ['refresh.next', ' · 下次 ', ' · next '],
      ['refresh.autoNote', '每 5 秒自动刷新 · 回前台立即刷新', 'Auto-refresh every 5s · refresh on tab focus'],
      ['refresh.stale', '可能已过期', 'May be stale'],
      ['common.loading', '加载中…', 'Loading…'],
      ['common.cancel', '取消', 'Cancel'],
      ['common.remove', '移除', 'Remove'],
      ['common.on', '开', 'On'],
      ['common.off', '关', 'Off'],
      ['common.active', '进行中', 'In progress'],
      ['common.frozen', '已冻结', 'Frozen'],
      ['common.saving', '保存中…', 'Saving…'],
      ['common.submitting', '提交中…', 'Submitting…'],
      ['common.unknownError', '未知错误', 'Unknown error'],
      ['common.operationIncomplete', '操作未完成', 'Operation not completed'],
      ['status.done', '已完成', 'Completed'],
      ['status.running', '进行中', 'In progress'],
      ['status.pending', '未开始', 'Not started'],
      ['status.blocked', '阻塞', 'Blocked'],
      ['status.waiting', '等待依赖', 'Waiting for dependency'],
      ['counter.items', '{n} 项', '{n} items'],
      ['counter.zero', '0 项', '0 items'],
      ['item.unnamed', '（未命名条目）', '(unnamed item)'],
      // consent gate
      ['gate.blockedTitle', '插件功能已停用', 'Plugin features are disabled'],
      ['gate.blockedBody', '你选择了不同意：插件功能已停用，不能继续进入项目进度、证据池或设置。需要使用时再重新打开并同意；DSH 自身的其他模式不受影响。', 'You chose not to agree: plugin features are disabled, and you cannot continue to Project progress, Evidence pool or Settings. Reopen and agree when you want to use them again; other DSH modes are not affected.'],
      ['gate.reopen', '重新查看并同意', 'Review and agree again'],
      ['gate.unavailableTitle', '同意状态不可用（已停用）', 'Consent status is unavailable (features disabled)'],
      ['gate.unavailableBody', '无法读取本机同意记录或记录已损坏，插件功能保持停用。可重试读取；若仍失败请检查 $DSH_HOME/prw 的读写权限。', 'The local consent record cannot be read or is corrupted, so plugin features stay disabled. You can retry reading; if it still fails, check read/write permissions for $DSH_HOME/prw.'],
      ['gate.retry', '重试读取', 'Retry'],
      ['gate.loading', '正在读取使用条款…', 'Loading the terms of use…'],
      ['gate.firstUse', '首次使用确认', 'First-use confirmation'],
      ['gate.title', '同意后才能使用', 'Agree to continue'],
      ['gate.intro', '下面是使用前必须确认的条款；未勾选或选择不同意时，插件功能不可用。同意门只控制 dsh-prw 插件自身的侧栏、接口与后台能力，不会阻止 DSH 自身其他模式或其他插件。', 'These are the terms you must confirm before use; if you do not check the box or choose not to agree, plugin features are unavailable. This consent gate only controls the sidebar, API and background capabilities of the dsh-prw plugin itself; it does not block other DSH modes or other plugins.'],
      ['gate.checkLabel', '我已阅读并同意以上使用条款与免责声明', 'I have read and agree to the terms of use and disclaimer above'],
      ['gate.decline', '不同意，停止使用', 'Decline and stop using'],
      ['gate.accept', '同意并继续', 'Agree and continue'],
      ['gate.termsRecorded', '以上条款按本机记录的原文显示。', 'The terms above are shown as recorded on this machine.'],
      // project page
      ['project.title', '项目进度', 'Project progress'],
      ['project.defaultName', '项目', 'Project'],
      ['project.noData', '暂无项目数据（请选择带 status.json 的任务）', 'No project data (select a task with status.json)'],
      ['project.stagePrefix', '阶段：', 'Stage: '],
      ['project.updatedPrefix', '更新：', 'Updated: '],
      ['project.currentPrefix', '当前：', 'Current: '],
      ['project.nextPrefix', '下一步：', 'Next: '],
      ['project.remindPrefix', '提醒：', 'Reminders: '],
      ['project.remindDecide', '有 {n} 项需要你决定', '{n} items need your decision'],
      ['project.remindBlocked', '有 {n} 项阻塞 / 等待依赖', '{n} blockers / waiting dependencies'],
      ['project.remindInconsistent', '任务上报进度 {pct}% 与计划明细 {plan}% 不一致，请核对是否已同步（不视为已完成）', 'Task-reported progress {pct}% differs from plan detail {plan}%; check whether they are in sync (not treated as complete)'],
      ['project.remindDone', '项目已完成', 'Project completed'],
      ['project.warnTitle', '数据兼容提示 {n} 条 ▸', 'Data compatibility notes: {n} ▸'],
      ['project.warnDegraded', ' · 部分数据已降级展示', ' · some data is shown degraded'],
      ['project.warnOmitted', '另有 {n} 条已省略（详见任务日志/接口）', '{n} more omitted (see task logs / API)'],
      ['project.planTitle', '已通过方案', 'Approved plan'],
      ['project.approvedOn', '{date} 通过', 'approved {date}'],
      ['project.deliverablesCount', '交付 {n} 项 · ', 'Deliverables: {n} · '],
      ['project.doneCriteriaCount', '完成条件 {n} 项 · ', 'Done criteria: {n} · '],
      ['project.approvedVersion', '批准版本 {v}', 'Approved version {v}'],
      ['project.planCollapse', '收起方案全文 ↑', 'Hide full plan ↑'],
      ['project.planExpand', '查看方案全文 ↓', 'View full plan ↓'],
      ['project.inScope', '做什么', 'In scope'],
      ['project.outOfScope', '不做什么', 'Out of scope'],
      ['project.acceptance', '验收', 'Acceptance'],
      ['project.doneCriteria', '完成条件', 'Done criteria'],
      ['project.evidenceJump', '在证据池查看方案原文 →', 'View the plan source in Evidence pool →'],
      ['project.taskDefault', '任务 {id}', 'Task {id}'],
      ['project.waitFor', '等 #{id} 完成', 'waiting for #{id}'],
      ['project.waitTitle', '等待任务 {id}「{title}」完成', 'Waiting for task {id} “{title}” to finish'],
      ['project.waitDepTitle', '等待依赖完成', 'Waiting for a dependency to finish'],
      ['project.phaseDefault', '阶段 {id}', 'Phase {id}'],
      ['project.groupDefault', '并行组 {id}', 'Parallel group {id}'],
      ['project.serial', '串行', 'Serial'],
      ['project.parallel', '并行', 'Parallel'],
      ['project.groupMeta', '{mode} · {n} 项', '{mode} · {n} items'],
      ['project.whatDoing', '在做什么：', 'What it does: '],
      ['project.noBrief', '暂无步骤简报', 'No step brief yet'],
      ['project.legacyPlanNote', '旧版计划只读兼容展示；缺失字段显示“—”，请以任务状态为准。', 'Legacy plan shown read-only for compatibility; missing fields show “—”; task status is authoritative.'],
      ['project.owner', '负责人 {name}', 'Owner: {name}'],
      ['project.legacyBlocksNote', '旧项目未提供 execution-plan.json：仅显示任务块（无步骤明细）。', 'This legacy project has no execution-plan.json: only task blocks are shown (no step details).'],
      ['project.overviewTitle', '任务状态概览', 'Task status overview'],
      ['project.totalReported', '总进度（任务上报）：{pct}%', 'Overall progress (task-reported): {pct}%'],
      ['project.workTitle', '工作拆分与进展', 'Work breakdown & progress'],
      ['project.legacyBadge', '旧版兼容计划', 'Legacy-compatible plan'],
      ['project.planPercentBadge', '计划明细 {pct}%', 'Plan detail {pct}%'],
      ['project.blocksBadge', '旧任务块视图', 'Legacy task blocks view'],
      ['project.treeHintExpand', '点击阶段 / 并行组展开 · 父级由子项等权汇总', 'Click a phase / parallel group to expand · parents average their children equally'],
      ['project.treeHintReadonly', '只读展示 · 不修改任务数据', 'Read-only · task data is not modified'],
      ['project.mismatchLine', '计划明细 {plan}% · 可能未同步（相差 {diff} 个百分点）', 'Plan detail {plan}% · may be out of sync (difference: {diff} points)'],
      ['project.mismatchNote', '总进度以任务上报 {pct}% 为准；不静默取大/取小，也不自动改写任务数据。', 'Overall progress follows the task-reported {pct}%; no silent max/min choice and no automatic rewrite of task data.'],
      ['project.attention', '需要留意', 'Needs attention'],
      ['project.blockerPrefix', '阻塞：', 'Blocker: '],
      ['project.decisionPrefix', '需要你决定：', 'Your decision needed: '],
      ['project.riskPrefix', '留意：', 'Note: '],
      ['project.riskEvidence', '相关证据 →', 'Related evidence →'],
      // outputs & checks
      ['oc.title', '产出与检查', 'Outputs & checks'],
      ['oc.counts', '已产出 {o} · 已验证 {v} · 待验证 {u}', 'Outputs {o} · Verified {v} · Unverified {u}'],
      ['oc.empty', '尚未记录产出与检查结果', 'No output or check results recorded yet'],
      ['oc.group', '{label}（{n}）', '{label} ({n})'],
      ['oc.more', '还有 {n} 条 → 后台细节 / 运行记录', '{n} more → Backstage / Run log'],
      ['oc.label.outputs', '已产出', 'Outputs'],
      ['oc.label.verified', '已验证', 'Verified'],
      ['oc.label.unverified', '尚未验证', 'Not yet verified'],
      ['oc.label.boundaries', '已知边界', 'Known boundaries'],
      ['oc.kind.测试', '测试', 'Test'],
      ['oc.kind.演示', '演示', 'Demo'],
      ['oc.kind.文档', '文档', 'Docs'],
      ['oc.kind.证据', '证据', 'Evidence'],
      ['oc.kind.上传', '上传', 'Upload'],
      ['oc.kind.看门狗', '看门狗', 'Watchdog'],
      ['oc.kind.边界', '边界', 'Boundary'],
      ['oc.kind.产出', '产出', 'Output'],
      ['oc.kind.检查', '检查', 'Check'],
      ['oc.kind.待验证', '待验证', 'Pending verification'],
      // evidence pool
      ['ev.title', '证据池', 'Evidence pool'],
      ['ev.sub', '从标题开始，点击后逐层展开：标题 → 摘要 → 链接；默认不把所有内容铺出来。', 'Start with titles and expand layer by layer: title → summary → link; not everything is laid out at once.'],
      ['ev.unavailable', '证据暂不可用：{err}', 'Evidence is unavailable: {err}'],
      ['ev.empty', '暂无证据条目', 'No evidence yet'],
      ['ev.manifestInvalid', '证据清单暂不可读（撤下状态未知）；摘要自含定位的引用仍可用。', 'The evidence manifest is unreadable (withdrawal status unknown); self-locating summary references still work.'],
      ['ev.manifestMissing', '未登记证据清单（显式登记为空）；摘要自含定位的引用仍可用。', 'No evidence manifest is registered (explicitly empty); self-locating summary references still work.'],
      ['ev.summariesInvalid', '摘要来源部分损坏；清单直达条目仍可用。', 'Summary sources are partially corrupted; directly linked manifest entries still work.'],
      ['ev.emptyNote', '暂无证据条目。证据只来自摘要自含引用或 EVIDENCE-MANIFEST.json 显式登记；不自动扫描目录、不抓取外部链接。', 'No evidence entries yet. Evidence comes only from self-locating summary references or explicit EVIDENCE-MANIFEST.json entries; directories are not scanned and external links are not fetched automatically.'],
      ['ev.state.present', '可用', 'Available'],
      ['ev.state.missing', '缺失', 'Missing'],
      ['ev.state.unreadable', '暂不可读', 'Unreadable'],
      ['ev.state.blocked', '定位不可用', 'Location unavailable'],
      ['ev.state.withdrawn', '已撤下', 'Withdrawn'],
      ['ev.state.unverified', '外部链接 · 未校验', 'External link · unverified'],
      ['ev.fromSummary', '来自摘要引用', 'From summary reference'],
      ['ev.explicit', '显式登记', 'Explicitly registered'],
      ['ev.kind.url', '外部链接', 'External link'],
      ['ev.kind.file', '本地文件', 'Local file'],
      ['ev.registered', '· 登记 {date}', '· registered {date}'],
      ['ev.idMismatch', '清单关联不一致（未采用其元数据）', 'Manifest link mismatch (its metadata was not used)'],
      ['ev.idMissing', '清单中未找到该关联 id', 'Linked id not found in the manifest'],
      ['ev.withdrawnPrefix', '已撤下', 'Withdrawn'],
      ['ev.invalidRef', '旧格式/缺少自含定位，不可直达', 'Legacy format / missing self-locating reference; cannot open directly'],
      ['ev.more', '查看原文 / 直达链接 →', 'View source / open link →'],
      ['ev.less', '收起原文 / 直达链接 ↑', 'Hide source / open link ↑'],
      ['ev.footText', '摘要只说明这份证据是什么、为什么相关，不替代原文。打开本地原文前会先确认（DSH 预览可能加载远程资源/执行沙箱脚本；DSH 会把预览路径/文件名存入本机 localStorage 的 dsh.sidebar-right.v1.<sessionId> 布局，原文内容不因布局写入）；外部链接只在最后点击时打开，不预取。', 'A summary only says what this evidence is and why it is relevant; it does not replace the source. Opening a local source asks for confirmation first (a DSH preview may load remote resources or run sandboxed scripts; DSH stores the preview path/file name in the local localStorage layout dsh.sidebar-right.v1.<sessionId>; source content is not written by that layout). External links open only on the final click and are never prefetched.'],
      ['ev.privacyText', '证据接口只接受显式且可解析的有效 sessionId，不回落默认工作区；这是“调用者指定的有效会话”，不是当前会话认证。刷新不重置展开仅限同页 5 秒轮询/手动刷新；整页或 DSH 重载回折叠态。', 'The evidence API accepts only an explicit, parseable sessionId and never falls back to a default workspace; this is a caller-specified valid session, not authentication of the current session. Expansion survives refreshes only for same-page 5-second polling / manual refresh; a full page or DSH reload returns it to the collapsed state.'],
      ['ev.urlRemoved', ' · 已撤下，不可打开', ' · withdrawn, cannot open'],
      ['ev.urlFallback', '外部链接', 'External link'],
      ['ev.refFallback', '引用', 'reference'],
      ['ev.noDirect', '不可直达', 'cannot open directly'],
      ['ev.reason.missing', '原文缺失', 'Source file missing'],
      ['ev.reason.unreadable', '暂不可读', 'Unreadable'],
      ['ev.reason.blocked', '定位不可用', 'Location unavailable'],
      ['ev.reason.withdrawn', '已撤下', 'Withdrawn'],
      ['ev.reason.cannotOpen', '不可打开', 'Cannot open'],
      ['ev.sourceFallback', '原文', 'Source'],
      ['ev.openLocal', ' —— 打开原文', ' — Open source'],
      // local preview confirmation gate
      ['confirm.title', '打开本地预览前请确认', 'Confirm before opening a local preview'],
      ['confirm.p1', '将由 DSH 在右栏打开/揭示此本地文件的预览 tab（证据页签保留）。DSH 会把该预览 tab 的地址（含任务相对路径/文件名）和 basename 标题存入本机浏览器 localStorage 的 dsh.sidebar-right.v1.<sessionId> 布局；原文内容不因此写入 localStorage。插件证据池自身不写这份布局存储。', 'DSH will open/reveal a preview tab for this local file in the right sidebar (the Evidence tab is kept). DSH stores the preview tab address (including the task-relative path/file name) and basename title in the local browser localStorage layout dsh.sidebar-right.v1.<sessionId>; source content is not written to localStorage because of this. The plugin Evidence pool itself does not write that layout storage.'],
      ['confirm.p2', '此类型目前按“主动/未知”处理：不是离线只读。DSH 打开后可能自动加载远程图片/资源，或在交互预览开启时运行文档内的沙箱脚本，可能访问第三方站点/回环地址并消耗资源；沙箱只隔离父应用，不阻止网络请求。打开后的读取、自动刷新、布局恢复重渲染由 DSH 负责。', 'This type is currently treated as active/unknown: it is not offline read-only. After DSH opens it, remote images/resources may load automatically, or sandboxed scripts in the document may run when interactive preview is on; they may contact third-party sites or loopback addresses and consume resources. The sandbox isolates the parent app only and does not block network requests. Reading, auto-refresh and layout-restore re-rendering after opening are handled by DSH.'],
      ['confirm.p3', '本次确认只针对这一次打开；不写任何持久化许可。文件：', 'This confirmation covers this single open only; no persistent permission is written. File: '],
      ['confirm.open', '继续由 DSH 打开', 'Continue with DSH'],
      // settings / run switches / free PRW / models / paid fallback / automatic off-peak
      ['set.title', '设置', 'Settings'],
      ['set.sub', '所有开关和后台设置集中在这里；项目进度页不放设置。', 'All switches and background settings live here; the Project progress page has no settings.'],
      ['set.runSwitches', '运行开关', 'Run switches'],
      ['set.runSwitchesNote', '4 个运行开关（免费 PRW 按项目；自动推进 / 自动上传反馈 / 自动错峰按本机 PRW）', "4 run switches (Free PRW is per project; Auto-advance / Automatic feedback upload / Automatic off-peak follow this machine's PRW)"],
      ['set.scopeProject', '本项目', 'This project'],
      ['set.scopeLocal', '本机 PRW', 'Local PRW'],
      ['set.free', '免费 PRW', 'Free PRW'],
      ['set.freeSwitchAria', '免费 PRW 开关', 'Free PRW switch'],
      ['set.freeLegacy', '旧 status.freePrw 标记·未生效（不产生活动计划，以当前免费状态为准）', 'Legacy status.freePrw flag · not active (creates no active plan; the current free state is authoritative)'],
      ['set.auto', '自动推进', 'Auto-advance'],
      ['set.autoSwitchAria', '自动推进开关', 'Auto-advance switch'],
      ['set.on', '已开启', 'On'],
      ['set.off', '已关闭', 'Off'],
      ['set.paused', '已暂停', 'Paused'],
      ['set.loading', '加载中', 'Loading'],
      ['set.advExplain1', '自动推进 = 插件自有的定时自动检查（看门狗）+ 超时自动拉起，默认开。关闭后只停止新的检查/注入，不影响正在运行的任务；已注入的消息不撤回；再打开不补跑关闭期间的检查。', 'Auto-advance = the plugin-owned periodic check (watchdog) + automatic resume after a timeout; on by default. Turning it off only stops new checks/injections; running tasks are not affected; messages already injected are not withdrawn; turning it back on does not catch up on checks missed while off.'],
      ['set.advExplain2', '你手动点击“生成并上传（公开 Issue）”仍会公开上传；label / 仓库 / 凭据 / 逐条记录 / 错误码 / 对账在 后台细节 → 上传与诊断。', 'Clicking “Generate & upload (public Issue)” yourself still uploads publicly; label / repository / credentials / per-entry records / error codes / reconciliation live in Backstage → Upload & diagnostics.'],
      ['set.advLine', '自动推进状态：最近自检 {lastCheck} · 结果 {result} · 下次检查 {next} · 最近异常 {err}', 'Auto-advance status: last check {lastCheck} · result {result} · next check {next} · last error {err}'],
      ['set.advResult.normal', '正常（未注入）', 'Active (no injection)'],
      ['set.advResult.injected', '异常 → 已注入', 'Error → injected'],
      ['set.advResult.rate_limited', '限频跳过', 'Rate-limited (skipped)'],
      ['set.advResult.error', '自检错误', 'Self-check error'],
      ['set.advNever', '尚未自检', 'No self-check yet'],
      ['set.none', '无', 'None'],
      ['set.watchdog', '插件看门狗：{state} · 受管旧看门狗：{count} 条（显式 id 交接）· 只监控 status.watchSessionId 绑定的任务', 'Plugin watchdog: {state} · managed legacy watchdogs: {count} (explicit id handover) · only monitors tasks bound by status.watchSessionId'],
      ['set.watchdogRunning', '运行中', 'running'],
      ['set.watchdogStopped', '未运行', 'not running'],
      ['set.upload', '自动上传反馈', 'Automatic feedback upload'],
      ['set.uploadSwitchAria', '自动上传反馈开关', 'Automatic feedback upload switch'],
      ['set.uploadCounts', '自动上传反馈：{state} · 已上传 {uploaded} · 待重试 {retry} · 失败 {failed} · 仅管自动采集；手动提交仍会公开上传', 'Automatic feedback upload: {state} · uploaded {uploaded} · retry pending {retry} · failed {failed} · automatic collection only; manual submissions still upload publicly'],
      ['set.retryNow', '立即重试', 'Retry now'],
      ['set.modelSelection', '模型选择（本次 PRW 主会话）', 'Model selection (this PRW main session)'],
      ['set.modelSelectionNote', '仅 PRW · daily-mode 不显示 · 本次运行有效', 'PRW only · hidden in daily-mode · valid for this run'],
      ['set.modelIntro', '仅影响 PRW 新派发的子代理 · 默认 ≠ 免费，可能收费 · 改动只对下一次新派发生效；已创建/运行中的子代理不热换。', 'Affects only newly dispatched PRW subagents · Default is not free — it may incur charges · changes apply only to the next new dispatch; already created/running subagents are not hot-swapped.'],
      ['set.modelExplain1', '新项目默认全部“默认”：不传模型覆盖，按 DSH 原生默认/继承规则（仅当 DSH 未设置子代理默认模型时继承调用者；PRW 不保证默认一定跟随调用者）。', 'New projects default every role to “Default”: no model override is passed, following DSH native default/inheritance rules (the caller is inherited only when DSH has no subagent default model; PRW does not guarantee that Default follows the caller).'],
      ['set.modelExplain2', '默认 ≠ 免费，可能收费；未开启免费 PRW 时不检测、不新增模型调用。改动只对下一次新派发生效；已创建/运行中的子代理不热换。', 'Default is not free — it may incur charges; when Free PRW is off there is no detection and no extra model call. Changes apply only to the next new dispatch; already created/running subagents are not hot-swapped.'],
      ['set.leadNote', '在 DSH 原生选择器（/model 或 composer）里改。', 'Change it in the native DSH selector (/model or the composer).'],
      ['set.leadNoteUnavailable', '当前 Lead 路由暂不可读取；请在 DSH 原生选择器（/model 或 composer）里查看。', 'The current Lead route is unavailable; check the native DSH selector (/model or the composer).'],
      ['set.defaultOption', '默认', 'Default'],
      ['set.optVerified', '（已验证免费）', ' (verified free)'],
      ['set.optCandidate', '（快检候选·需复验）', ' (fast-check candidate · needs re-verification)'],
      ['set.optMayCharge', '（可能收费）', ' (may incur charges)'],
      ['set.optPinNotListed', '（不在白名单·不可用）', ' (not in allow-list · unavailable)'],
      ['set.modelAria', '{role} 模型', '{role} model'],
      ['set.allowedUnavailable', '当前插件宿主没有可用的显式允许模型列表（status={status}）；手动 pin 可能不可用，免费自动路由不生效。', 'This plugin host has no usable explicit allow-list (status={status}); manual pins may be unavailable and automatic free routing is inactive.'],
      ['set.modelsReadFail', '模型选择状态读取失败：{err}', 'Failed to read model selection state: {err}'],
      ['set.displayPrefsTitle', '显示与提醒', 'Display & reminders'],
      ['set.displayPrefsNote', '7 项本机偏好 · 默认折叠（localStorage 持久，重载恢复）', '7 local preferences · collapsed by default (persisted in localStorage, restored on reload)'],
      ['set.freeKicker', '免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）', 'Free first (new PRW subagent dispatches only, this run; verified when enabled / fast check every 300s when degraded)'],
      ['set.freeStateUnavailable', '不可用', 'Unavailable'],
      ['set.freeStateDetecting', '检测中', 'Checking'],
      ['set.freeStateSilent', '免费优先', 'Free first'],
      ['set.freeStateDegraded', '降级', 'Degraded'],
      ['set.freeStateVerifying', '复验中', 'Verifying'],
      ['set.freeStateOn', '免费优先', 'Free first'],
      ['set.freeStateFailed', '开启失败', 'Failed'],
      ['set.freeStateOff', '默认模型', 'Default models'],
      ['set.freeSpotUnavailable', '免费状态不可用/未知（以插件宿主返回为准）', 'Free status unavailable/unknown (the plugin host response is authoritative)'],
      ['set.freePaidSuffix', ' · 新派发将使用付费兜底（可能收费）', ' · new dispatches will use the paid fallback (may incur charges)'],
      ['set.freeBannerDetecting', '完整检测中…（尚未验证，不宣称免费）', 'Full detection in progress… (not verified yet; no free claim)'],
      ['set.freeBannerSilent', '免费优先已生效 · 静默：零扫描/无定时', 'Free first is active · silent: zero scans / no timers'],
      ['set.freeVerifiedAt', ' · 验证时间 {time}', ' · verified at {time}'],
      ['set.freeBannerDegraded', '降级 · 每 300s 快检（仅已验证角色免费）', 'Degraded · fast check every 300s (only verified roles are free)'],
      ['set.freeNextCheck', ' · 下次快检 {time}', ' · next fast check {time}'],
      ['set.freeBannerVerifying', '恢复验证中（定向完整复验，不复用旧 smoke；尚未生效）', 'Recovery verification in progress (targeted full re-verification, no reuse of old smoke; not active yet)'],
      ['set.freeTargets', ' · 目标：{targets}', ' · targets: {targets}'],
      ['set.freeBannerFailed', '未生效 / 开启失败（保持 OFF，不宣称免费）', 'Not active / enable failed (stays OFF; no free claim)'],
      ['set.freeBannerOff', '未启用（默认/手动）· 零扫描', 'Off (default/manual) · zero scans'],
      ['set.freeRoleUnavailable', '（状态不可用）', '(status unavailable)'],
      ['set.freeRoleUnavailableChip', '状态不可用/未知（以插件宿主返回为准）', 'Status unavailable/unknown (the plugin host response is authoritative)'],
      ['set.freeRolePinNotListed', '不在白名单·不可用（阻止新派发，请重选）', 'Not in allow-list · unavailable (new dispatches blocked; re-select)'],
      ['set.freeRoleVerifiedPin', '已验证免费（手动固定）', 'Verified free (manual pin)'],
      ['set.freeRoleManualUnverified', '手动固定·非已验证免费（{fail}按手动 pin 派发；触发降级）', 'Manual pin · not verified free ({fail}dispatched by manual pin; triggers degraded)'],
      ['set.freeRoleManualFailPrefix', '验证失败：{code}；', 'verification failed: {code}; '],
      ['set.freeRoleManualMayCharge', '手动固定（可能收费）', 'Manual pin (may incur charges)'],
      ['set.freeRoleDefault', '默认继承（未覆盖）', 'Default inheritance (no override)'],
      ['set.freeRoleDefaultChip', '默认未验证 · 可能收费', 'Default, unverified · may incur charges'],
      ['set.freeRoleAutoVerified', '免费自动分配·已验证免费（本次运行；仅新派发）', 'Automatic free assignment · verified free (this run; new dispatches only)'],
      ['set.freeRolePaidFallbackRoute', '（付费兜底路由以插件宿主返回为准）', '(paid fallback route: the plugin host response is authoritative)'],
      ['set.freeRolePaidFallbackChip', '新派发将使用付费兜底（可能收费）', 'New dispatches will use the paid fallback (may incur charges)'],
      ['set.freeRoleDetectingText', '（检测中，未分配）', '(detecting, not assigned)'],
      ['set.freeRoleDetectingChip', '检测中·未验证（新派发暂被阻止）', 'Detecting · unverified (new dispatches temporarily blocked)'],
      ['set.freeRoleVerifyingText', '（恢复验证中，未分配）', '(recovery verification, not assigned)'],
      ['set.freeRoleVerifyingChip', '恢复中·未验证（新派发暂被阻止）', 'Recovering · unverified (new dispatches temporarily blocked)'],
      ['set.freeRoleNoRouteText', '（无有效已验证路由）', '(no valid verified route)'],
      ['set.freeRoleNoRouteChip', '已失效/无路由·降级（新派发被阻止，不付费兜底）', 'Invalid/no route · degraded (new dispatches blocked; no paid fallback)'],
      ['set.observedPrefix', '；已观测在飞：{routes}', '; observed in flight: {routes}'],
      ['set.freeFastUnavailable', '免费状态不可用：不显示快检/候选/验证结论（以插件宿主返回为准）。', 'Free status unavailable: no fast-check/candidate/verification conclusions are shown (the plugin host response is authoritative).'],
      ['set.freeFastPrefix', '快检（仅降级态）：', 'Fast check (degraded only): '],
      ['set.freeFastLast', '最近 {at} · {results}{unknown}；', 'last {at} · {results}{unknown}; '],
      ['set.freeFastNoResult', '无结果', 'no results'],
      ['set.freeFastUnknown', ' · 存在 unknown（不当作无免费）', ' · unknown present (not treated as “no free models”)'],
      ['set.freeFastNever', '尚未快检（进入降级后才开始计时；单飞、不补跑）；', 'no fast check yet (timing starts only after entering degraded; single-flight, no catch-up); '],
      ['set.freeFastSummary', '累计快检 {n} 次 · 下一次 {next}。快检只出 candidate / negative / unknown，不授予 verified、不替换手动 pin。', '{n} fast checks so far · next {next}. Fast checks only produce candidate / negative / unknown; they never grant verified and never replace a manual pin.'],
      ['set.freeFastSilent', '静默中：零扫描、无定时；Lead 仍可能收费，不触发检测。provider 若中途静默转收费，本状态不会知道。', 'Silent: zero scans, no timers; Lead may still incur charges and does not trigger detection. If a provider silently starts charging, this state will not know.'],
      ['set.freeFastNoTimer', '尚未判定为降级，不启动快检定时器。', 'Not degraded yet; the fast-check timer is not started.'],
      ['set.freeFastOff', '关闭/默认：零免费扫描、零探测、无定时。', 'Off/default: no free scans, no probes, no timers.'],
      ['set.freeCandidate', '（probe {state}{params}；仅提示，不授予 verified）', ' (probe {state}{params}; hint only, does not grant verified)'],
      ['set.freeAdopt', '把 {role} 手动 pin 改选为候选（触发定向完整复验）', 'Pin {role} to the candidate (triggers targeted full re-verification)'],
      ['set.freeEnableFail', '开启失败：{msg}{code}{at}{roles}{blocked}', 'Enable failed: {msg}{code}{at}{roles}{blocked}'],
      ['set.freeCodeSuffix', '（{code}）', ' ({code})'],
      ['set.freeRolesPrefix', ' · 未覆盖角色：', ' · uncovered roles: '],
      ['set.freeBlockedPrefix', ' · blocked：', ' · blocked: '],
      ['set.freeReverifyFail', '复验失败（未授予 verified；保持当前 pin/降级{paid}）：{detail}', 'Re-verification failed (no verified granted; current pin/degraded state kept{paid}): {detail}'],
      ['set.freeVerifyPaid', '；无手动 pin 的自动角色新派发将使用付费兜底（可能收费）', '; new dispatches for automatic roles without a manual pin will use the paid fallback (may incur charges)'],
      ['set.freeVerifyNoPaid', '，不付费兜底', ', no paid fallback'],
      ['set.freeRevalidate', '重新验证', 'Re-verify'],
      ['set.freeRevalidateAria', '重新验证当前选择（定向完整复验）', 'Re-verify the current selection (targeted full re-verification)'],
      ['set.freeOffNote', 'OFF 下不扫描、不验证、不设定时；旧 status.freePrw:true 不产生活动 plan。', 'While OFF there are no scans, no verification and no timers; a legacy status.freePrw:true creates no active plan.'],
      ['set.freeNotesTitle', '免费 PRW 说明', 'About Free PRW'],
      ['set.freeNote1', '① 免费仅作用于 PRW 新派发的 PM/Review/WH 子代理，本次运行有效；关闭/重启回 OFF/默认；旧 status.freePrw:true 不产生活动 plan。', '① Free applies only to newly dispatched PRW PM/Review/WH subagents and lasts for this run; closing/restarting returns to OFF/default; a legacy status.freePrw:true creates no active plan.'],
      ['set.freeNote2', '② 不保证 Lead 免费；Lead 由 DSH 原生选择器管理，PRW 不写/不自动切。', '② Lead is not guaranteed to be free; Lead is managed by the native DSH selector and PRW neither writes nor switches it automatically.'],
      ['set.freeNote3', '③ FREE_SILENT 期间 provider 可能静默转收费——本策略不逐一计费监控，快检不是计费监控，不承诺长期免费。', '③ During FREE_SILENT a provider may silently start charging — this policy does not monitor each bill and fast checks are not billing monitoring; no long-term free guarantee is made.'],
      ['set.freeNote4', '④ 只有降级态才每 300s 快检；快检只出 candidate/negative/unknown，不授予 verified、不替换手动 pin；手动改选候选或显式“重新验证”才触发定向完整复验（不复用旧 smoke，单飞/冷却/去重）。', '④ Only the degraded state fast-checks every 300s; fast checks only produce candidate/negative/unknown and never grant verified or replace a manual pin; only manually selecting a candidate or explicitly clicking “Re-verify” triggers targeted full re-verification (no reuse of old smoke; single-flight/cooldown/dedupe).'],
      ['set.freeNote5', '⑤ 仅仍为默认、无手动 pin 的自动角色可由快检候选在有界冷却/单飞下自动排队完整复验，通过后只用于新派发。', '⑤ Only automatic roles that are still default and have no manual pin can be queued by fast-check candidates for full re-verification under bounded cooldown/single-flight; once passed, they are used only for new dispatches.'],
      ['set.freeNote6', '⑥ 检测中/恢复中/自动角色无有效已验证路由时阻止该角色新派发，不静默回落默认付费；手动非合格 pin 允许共存但立即构成降级（按用户手动 pin 派发）。', '⑥ While detecting/verifying, or when an automatic role has no valid verified route, that role is blocked from new dispatches and does not silently fall back to default paid routing; a manual non-qualified pin may coexist but immediately constitutes degraded state (dispatched by the user manual pin).'],
      ['set.freeNote7', '⑦ 自动推进看门狗不扫免费；降级快检是免费 PRW 自己的独立策略定时器。默认 ≠ 免费，可能收费；不保证每个角色都免费。', '⑦ The auto-advance watchdog does not scan for free models; the degraded fast check is Free PRW own independent policy timer. Default is not free — it may incur charges; not every role is guaranteed to be free.'],
      // automatic off-peak
      ['set.throttle', '自动错峰', 'Automatic off-peak'],
      ['set.throttleSwitchAria', '自动错峰开关', 'Automatic off-peak switch'],
      ['set.throttleOn', '已开启', 'On'],
      ['set.throttleOff', '未开启', 'Off'],
      ['set.throttleNote', '峰值暂停，谷值恢复。', 'Pauses at peak hours; resumes off-peak.'],
      ['set.throttleDetailsTitle', '自动错峰说明', 'Automatic off-peak notes'],
      ['set.throttleDetails1', '峰值时段暂停新派发，谷值时段恢复；不中断运行中的任务。', 'Pauses new dispatches during peak hours and resumes off-peak; running tasks are not interrupted.'],
      ['set.throttleStatusLine', '自动错峰状态：{state}', 'Automatic off-peak status: {state}'],
      ['set.throttlePeak', '峰值时段', 'Peak hours'],
      ['set.throttleValley', '谷值时段', 'Off-peak hours'],
      ['set.throttleLoadFail', '自动错峰状态读取失败：{err}', 'Failed to read automatic off-peak state: {err}'],
      ['set.throttleSaveFail', '自动错峰设置失败：{err}', 'Failed to update automatic off-peak: {err}'],
      // paid fallback
      ['set.paid', '付费兜底', 'Paid fallback'],
      ['paid.stateUnavailable', '状态不可用/未知（以插件宿主返回为准）', 'Status unavailable/unknown (the plugin host response is authoritative)'],
      ['paid.stateUnknown', '状态未知（插件宿主未返回 paidFallback；不猜测默认付费路由）', 'Status unknown (the plugin host returned no paidFallback; the default paid route is not guessed)'],
      ['paid.stateActive', '新派发将使用付费兜底（可能收费）', 'New dispatches will use the paid fallback (may incur charges)'],
      ['paid.stateCorrupt', '付费兜底状态损坏（不可用，不会自动改写；可由用户重新设置修复）', 'Paid fallback state is corrupted (unavailable; never rewritten automatically; it can be repaired by saving again as the user)'],
      ['paid.stateError', '付费兜底状态不可用（不会自动改写）', 'Paid fallback state is unavailable (never rewritten automatically)'],
      ['paid.stateMissing', '未配置（尚未首次快照）', 'Not configured (no first snapshot yet)'],
      ['paid.stateReady', '已配置 · 待命（可能收费）', 'Configured · standby (may incur charges)'],
      ['paid.stateNotListed', '已配置但不可用（不在实时允许模型列表）', 'Configured but unavailable (not in the live allowed model list)'],
      ['paid.warnReadFailed', '模型/兜底状态读取失败：{err}（保存已禁用，不猜测默认路由）', 'Failed to read model/fallback state: {err} (saving disabled; the default route is not guessed)'],
      ['paid.warnNotReturned', '插件宿主未返回付费兜底状态；保存已禁用，不猜测默认路由。', 'The plugin host returned no paid fallback state; saving is disabled and the default route is not guessed.'],
      ['paid.warnNotListed', '已保存的兜底模型不在实时允许模型列表（allowedModels）中，不可用；请重选并保存。', 'The saved fallback model is not in the live allowed model list (allowedModels), so it is unavailable; re-select and save.'],
      ['paid.warnCorrupt', '损坏标记：{err}', 'Corruption marker: {err}'],
      ['paid.warnError', '错误：{err}', 'Error: {err}'],
      ['paid.warnReason', '原因：{msg}', 'Reason: {msg}'],
      ['paid.warnLastFail', '最近付费兜底失败：{detail}（已停报，不自动尝试其它付费模型）', 'Last paid fallback failure: {detail} (stopped and reported; no automatic attempt with other paid models)'],
      ['paid.current', '当前兜底模型：{route}', 'Current fallback model: {route}'],
      ['paid.source', '来源：{source}', 'Source: {source}'],
      ['paid.sourceUser', '用户手动设置（之后不再自动改）', 'Set manually by the user (never changed automatically afterwards)'],
      ['paid.sourceInitial', '首次初始化快照（之后不会自动改）', 'First initialization snapshot (never changed automatically afterwards)'],
      ['paid.rules1', '仅用于 PRW 新派发的 PM / Review / WH；Lead 不自动切；失败停报、不自动链式换其它付费模型。', 'Used only for newly dispatched PRW PM / Review / WH; Lead is never switched automatically; on failure it stops and reports and never chains to other paid models automatically.'],
      ['paid.fallbackLabel', '兜底模型', 'Fallback model'],
      ['paid.selectAria', '付费兜底模型', 'Paid fallback model'],
      ['paid.save', '保存兜底模型', 'Save fallback model'],
      ['paid.placeholder', '选择模型…', 'Select a model…'],
      ['paid.noModels', '无可用模型（允许模型列表不可用）', 'No models available (allowed model list unavailable)'],
      ['paid.routeNotListed', '（不在实时白名单·不可用）', ' (not in the live allow-list · unavailable)'],
      ['paid.noAllowed', '当前插件宿主没有实时允许模型列表（allowedModels，status={status}），保存已禁用。', 'This plugin host has no live allowed model list (allowedModels, status={status}); saving is disabled.'],
      ['paid.explain1', '优先级：手动 pin（某角色明确选的路由）→ 已验证免费路由 → 这条付费兜底。', 'Priority: manual pin (a route explicitly selected for a role) → verified free route → this paid fallback.'],
      ['paid.explain2', '第一次初始化时保存当时 Lead 正在用的模型；之后即使换模型、免费检测变化、兜底失败或限流，也不会自动改写；只有你手动保存才改。', 'The first initialization saves the model Lead was using at that time; afterwards it is never rewritten automatically even if models change, free detection changes, or the fallback fails or is rate-limited; only your explicit save changes it.'],
      ['paid.explain3', '只使用列表中的这一条；失败停报，不自动链式尝试其它付费模型。', 'Only this one route from the list is used; on failure it stops and reports and never chains to other paid models automatically.'],
      ['paid.explain4', '免费不可用或失败时，新派发回退到这条付费兜底；手动 pin 优先且失败不会误用；重新验证免费通过后新派发可切回免费。', 'When free is unavailable or fails, new dispatches fall back to this paid route; a manual pin takes priority and its failure never misuses this route; after free re-verification passes, new dispatches can return to free.'],
      ['paid.explain5', '免费状态不会因为走了付费兜底而变成“免费”；运行记录会明确标“付费兜底（可能收费）”。', 'Using the paid fallback never turns the free status into “free”; the run log explicitly marks “Paid fallback (may incur charges)”.'],
      ['paid.explain6', 'Lead 始终由 DSH 原生选择器管理，本设置不改 Lead；GET 不写盘，仅 live PRW 根 + 实时允许模型列表（allowedModels）校验后的显式保存会持久化这一条路由。', 'Lead is always managed by the native DSH selector and this setting never changes Lead; GET does not write to disk, and only an explicit save validated against the live PRW root + live allowed model list (allowedModels) persists this route.'],
      ['paid.titleExplain', '付费兜底规则', 'Paid fallback rules'],
      ['paid.noteMayCharge', '付费兜底（可能收费）', 'Paid fallback (may incur charges)'],
      // display preferences
      ['pref.remindDecide', '需要你决定时提醒', 'Remind when a decision is needed'],
      ['pref.remindBlocked', '阻塞 / 等待依赖时提醒', 'Remind on blockers / waiting dependencies'],
      ['pref.remindDone', '项目完成时提醒', 'Remind when the project completes'],
      ['pref.defaultTab', '默认页签', 'Default tab'],
      ['pref.defaultExpand', '默认展开', 'Default expansion'],
      ['pref.expandCurrent', '当前阶段', 'Current phase'],
      ['pref.expandNone', '全部折叠', 'All collapsed'],
      ['pref.showDone', '显示已完成阶段', 'Show completed phases'],
      ['pref.compact', '紧凑模式', 'Compact mode'],
      ['pref.badgeSite', '站内', 'In-app'],
      ['pref.badgeLocal', '本机', 'Local'],
      ['pref.availableLocal', '可用·本机', 'Available · local'],
      // fixed rules
      ['set.fixedTitle', '固定规则 · 不是开关', 'Fixed rules · not switches'],
      ['set.fixedSummary', '脱敏始终开启 · 阻塞 / 需你决定 / 不可逆 / 付费 / 登录 / 跨系统总是停下确认 · 证据原文/凭据不进反馈。', 'Redaction always on · always stop and confirm when blocked, when your decision is needed, or before irreversible actions, payment, sign-in or cross-system operations · evidence sources and credentials never enter feedback.'],
      ['set.fixedExplain1', '证据原文/凭据不进反馈：脱敏始终开启；反馈固定附带环境 + 当前项目进度摘要 + 最近 20 条日志；证据原文/凭据不进反馈；异常时自动生成本地反馈草稿（仅本机、始终开启）；关闭自动上传只写本地草稿不联网、上传失败也保留本地草稿。', 'Evidence sources and credentials never enter feedback: redaction is always on; feedback always carries the environment + current project progress summary + the last 20 log entries; evidence sources and credentials never enter feedback; on an error a local feedback draft is generated automatically (local only, always on); with automatic upload off only a local draft is written without network access, and a failed upload also keeps the local draft.'],
      ['set.fixedExplain2', '阻塞 / 需你决定 / 不可逆 / 付费 / 登录 / 跨系统：总是停下确认。', 'Blocked / your decision needed / irreversible / payment / sign-in / cross-system: always stop and confirm.'],
      ['set.fixedExplain3', '自动拉起同一 Agent 最多 3 次 / 10 分钟；本地文档打开前确认；外链不预取；刷新固定每 5 秒。', 'The same Agent is auto-resumed at most 3 times per 10 minutes; local documents are confirmed before opening; external links are not prefetched; refresh is fixed at every 5 seconds.'],
      // feedback form
      ['set.feedbackTitle', '反馈 / 遇到问题', 'Feedback / Issues'],
      ['set.feedbackNote', '本机草稿 + 公开 Issue · 默认折叠', 'Local draft + public Issue · collapsed by default'],
      ['feedback.intro', '字段：类型、标题、发生了什么必填；复现步骤 / 预期结果 / 联系方式可选（联系方式会公开）。', 'Fields: type, title and what happened are required; steps / expected result / contact are optional (contact becomes public).'],
      ['feedback.explain1', '字段与生产一致：类型、标题、发生了什么必填；复现步骤 / 预期结果 / 联系方式可选（联系方式会公开）。提交后先在本机保存草稿，并把内容与固定三项公开上传到 GitHub Issues（c27g58byzd-dev/prw，label auto-feedback）。', 'Fields match production: type, title and what happened are required; steps / expected result / contact are optional (contact becomes public). After submitting, a local draft is saved first, then the content and the three fixed items are uploaded publicly to GitHub Issues (c27g58byzd-dev/prw, label auto-feedback).'],
      ['feedback.explain2', '固定附带（不可关闭）：环境信息 + 当前项目进度摘要 + 最近 20 条项目日志（安全投影，已脱敏）。后端忽略任何取消标记。证据条目不会进入反馈。', 'Always attached (cannot be turned off): environment information + current project progress summary + the last 20 project log entries (safe projection, redacted). The backend ignores any opt-out flag. Evidence entries never enter feedback.'],
      ['feedback.typeAria', '反馈类型', 'Feedback type'],
      ['feedback.type.bug', 'Bug / 故障', 'Bug'],
      ['feedback.type.feature', '功能建议', 'Feature request'],
      ['feedback.type.usage', '使用问题', 'Usage question'],
      ['feedback.type.other', '其他', 'Other'],
      ['feedback.titlePlaceholder', '标题（必填）', 'Title (required)'],
      ['feedback.titleAria', '反馈标题', 'Feedback title'],
      ['feedback.descPlaceholder', '发生了什么（必填）？', 'What happened (required)?'],
      ['feedback.descAria', '反馈描述', 'Feedback description'],
      ['feedback.stepsPlaceholder', '复现步骤（可选）', 'Steps to reproduce (optional)'],
      ['feedback.stepsAria', '复现步骤', 'Steps to reproduce'],
      ['feedback.expectedPlaceholder', '预期结果（可选）', 'Expected result (optional)'],
      ['feedback.expectedAria', '预期结果', 'Expected result'],
      ['feedback.contactPlaceholder', '联系方式（可选，会公开）', 'Contact (optional, will be public)'],
      ['feedback.contactAria', '联系方式', 'Contact'],
      ['feedback.fixedNote', '固定附带（不可关闭）：环境信息 + 当前项目进度摘要 + 最近 20 条日志（已脱敏）；证据条目不会进入反馈。', 'Always attached (cannot be turned off): environment information + current project progress summary + the last 20 log entries (redacted); evidence entries never enter feedback.'],
      ['feedback.publicWarn', '点击按钮即公开上传；请勿填写密钥、密码或敏感项目信息。只有你点击此按钮才会提交你填写的内容；每次逻辑提交有独立 submissionId。', 'Clicking the button uploads publicly; never include secrets, passwords or sensitive project information. Your content is submitted only when you click this button; every logical submission has its own submissionId.'],
      ['feedback.submitting', '生成/上传中…', 'Generating / uploading…'],
      ['feedback.submit', '生成并上传（公开 Issue）', 'Generate & upload (public Issue)'],
      ['feedback.selectProjectFirst', '请先选择项目', 'Select a project first'],
      ['feedback.draftLabel', '本机草稿：', 'Local draft: '],
      ['feedback.draftOnly', '（草稿仅在本机）', '(draft is local only)'],
      ['feedback.uploadStatus', '上传状态：', 'Upload status: '],
      ['feedback.notUploaded', '未上传（仅本机草稿）', 'Not uploaded (local draft only)'],
      ['feedback.preview', '预览反馈包', 'Preview feedback bundle'],
      // backstage: run log, upload diagnostics, log form, review rules
      ['backstage.runlog', '运行记录', 'Run log'],
      ['backstage.runlogNote', '时间 / 类型 / 结论 / 摘要 · 默认折叠 · 正常心跳不进入对话', 'Time / type / result / summary · collapsed by default · normal heartbeats never enter chat'],
      ['backstage.runlogIntro', '用户对话里只发一句简报（结论 + 关键数字 + 侧栏入口）；详细内容、证据与关联文件统一留在这里和 task 文件。正常看门狗心跳不产生聊天消息；真正异常的内部工作提示保留。', 'User chat gets only a one-sentence brief (verdict + key numbers + sidebar entry); details, evidence and related files all stay here and in task files. Normal watchdog heartbeats produce no chat message; internal work prompts for real anomalies are kept.'],
      ['backstage.noDetail', '（无详情）', '(no details)'],
      ['backstage.filesPrefix', '关联文件：', 'Related files: '],
      ['backstage.noRecords', '暂无运行记录（尚未写入带 data.kind=run-record 的日志）', 'No run records yet (no log with data.kind=run-record has been written)'],
      ['backstage.draftPrefix', ' · 草稿 ', ' · draft '],
      ['backstage.reconcile', '对账（搜索已有 Issue）', 'Reconcile (search existing Issues)'],
      ['backstage.retry', '重试这一条', 'Retry this entry'],
      ['backstage.confirmRepost', '仍未找到，我确认再新建一条（可能重复）', 'Still not found — create a new one (may duplicate)'],
      ['backstage.uploadDiag', '上传与诊断', 'Upload & diagnostics'],
      ['backstage.uploadDiagNote', 'label / 凭据 / 逐条记录 / 错误码 / 对账 · 默认折叠', 'label / credentials / per-entry records / error codes / reconciliation · collapsed by default'],
      ['backstage.target', '目标：GitHub Issues · c27g58byzd-dev/prw · label auto-feedback', 'Target: GitHub Issues · c27g58byzd-dev/prw · label auto-feedback'],
      ['backstage.credAvailable', '凭据：本机凭据可用（{source}）', 'Credentials: local credentials available ({source})'],
      ['backstage.credUnavailable', '凭据：本机凭据不可用：上传会失败并保留本地草稿', 'Credentials: local credentials unavailable: upload will fail and keep a local draft'],
      ['backstage.counts', '计数：已上传 {uploaded} · 待重试 {retry} · 失败 {failed} · label 未验证 {labelUnverified} · 未知结果 {unknown} · 本地草稿 {drafted}', 'Counts: uploaded {uploaded} · retry pending {retry} · failed {failed} · label unverified {labelUnverified} · unknown outcome {unknown} · local drafts {drafted}'],
      ['backstage.lastErr', '最近错误码：{code}', 'Last error code: {code}'],
      ['backstage.lastErrNone', '最近错误码：无', 'Last error code: none'],
      ['backstage.lastIssue', '最近 Issue：', 'Last Issue: '],
      ['backstage.nextRetry', '下次重试：', 'Next retry: '],
      ['backstage.noPending', '逐条记录：无待处理记录', 'Per-entry records: none pending'],
      ['backstage.coverage', '覆盖范围：模型/工具请求错误（所有模式）、超时、绑定任务失败（独立 60 秒采样）、看门狗异常、插件宿主未预期异常、手动提交的反馈。不覆盖：界面渲染层崩溃、DSH 核心/系统崩溃、其他应用、作为普通工具结果返回的错误。', 'Coverage: model/tool request errors (all modes), timeouts, bound-task failures (independent 60-second sampling), watchdog anomalies, unexpected plugin host exceptions and manually submitted feedback. Not covered: UI renderer crashes, DSH core/system crashes, other applications, and errors returned as ordinary tool results.'],
      ['backstage.title', '后台细节（默认收起，不占主界面）', 'Backstage (collapsed by default, out of the main view)'],
      ['backstage.intro', '这里才放流程/实现细节：角色、流程词、原始事件与日志、哈希、内部调度方式。', 'Process/implementation details live here: roles, workflow terms, raw events and logs, hashes, internal scheduling.'],
      ['backstage.logTitle', '记一条项目日志', 'Add a project log entry'],
      ['backstage.logActorPlaceholder', '角色/来源', 'Actor / source'],
      ['backstage.logActorAria', '日志角色', 'Log actor'],
      ['backstage.logTypeAria', '日志类型', 'Log type'],
      ['backstage.logMsgPlaceholder', '发生了什么？', 'What happened?'],
      ['backstage.logMsgAria', '日志内容', 'Log message'],
      ['backstage.logEvidencePlaceholder', '证据路径（可选）', 'Evidence path (optional)'],
      ['backstage.logEvidenceAria', '证据', 'Evidence'],
      ['backstage.logging', '记录中…', 'Saving…'],
      ['backstage.logSubmit', '记录', 'Log'],
      ['backstage.projectLog', '项目日志（最近 {n} 条）', 'Project log (latest {n})'],
      ['backstage.noLogs', '暂无日志', 'No logs yet'],
      ['backstage.rulesTitle', '自定义 Review 规则（本项目）', 'Custom Review rules (this project)'],
      ['backstage.rulesPlaceholder', '每行一条。只能加严，不可放宽已通过方案、官方手册或安全底线。', 'One per line. Rules may only tighten; they cannot relax the approved plan, official manuals or safety baselines.'],
      ['backstage.saveRules', '保存 Review 规则', 'Save Review rules'],
      ['backstage.saved', '已保存', 'Saved'],
      ['backstage.savedTo', '保存到 REVIEW-RULES.md', 'Saved to REVIEW-RULES.md'],
      // disclaimer (zh/en text matches the accepted demo §7, incl. the D1 clause)
      ['disclaimer.title', '免责声明', 'Disclaimer'],
      ['disclaimer.hint', '使用前请阅读', 'Please read before use'],
      ['disclaimer.p1', "本工具为开发辅助工具，按“现状（as is）”提供，不保证生成内容的准确性、完整性、适用性、结果或任何收益，也不构成法律、金融、投资、税务、医疗等专业建议。", "This tool is a development aid provided “as is”. It does not warrant the accuracy, completeness, fitness, results or any benefit of generated content, and it does not constitute legal, financial, investment, tax, medical or other professional advice."],
      ['disclaimer.warnLabel', '安全警告：', 'Safety warning: '],
      ['disclaimer.warnText', "不得用于开发、协助或运营违法项目，包括但不限于诈骗、非法集资、洗钱、赌博、恶意软件，以及未取得许可的金融、支付、信贷、证券、保险等受监管业务；发现相关需求应立即停止使用与协助。", "Do not use it to develop, assist with or operate illegal projects, including fraud, illegal fundraising, money laundering, gambling, malware, and unlicensed regulated financial, payment, credit, securities or insurance businesses; stop using and assisting immediately if you discover such a request."],
      ['disclaimer.p3', "你对使用本工具形成的方案、代码、部署、交易和运营结果自行负责，包括金融/投资亏损、数据或利润损失、第三方索赔等；涉及金融、投资等高风险或受监管业务，须自行取得相应许可并咨询持牌专业人士，合规责任由你自行承担。", "You are responsible for the plans, code, deployments, transactions and operational outcomes you produce with this tool, including financial/investment losses, data or profit loss, and third-party claims; for high-risk or regulated businesses such as finance or investment, you must obtain the required licenses yourself and consult a licensed professional, and you bear the compliance responsibility."],
      ['disclaimer.p3b', "措辞不排除法律不得排除的责任（如故意、重大过失等），也不为违法用途兜底。", "This wording does not exclude liability that cannot be excluded by law (e.g., intent or gross negligence), and it does not cover illegal purposes."],
      ['disclaimer.p6', '在法律允许的最大范围内，本工具按“现状”及“现有”基础提供，不作任何明示或默示保证，包括适销性、特定用途适用性、不侵权及无中断/无错误保证（依法不得排除的保证除外）；对于因使用或无法使用本工具导致的间接、附带、特殊或后果性损失（如数据丢失、利润损失、业务中断），在法律允许的范围内不承担责任。', 'To the maximum extent permitted by law, this tool is provided “as is” and “as available”, without any express or implied warranties, including merchantability, fitness for a particular purpose, non-infringement and uninterrupted or error-free operation (except warranties that cannot be excluded by law); to the extent permitted by law, it is not liable for indirect, incidental, special or consequential damages (such as loss of data, loss of profits or business interruption) arising from the use of or inability to use this tool.'],
      ['disclaimer.p7', 'AI/模型输出可能不准确、不完整或已过时；使用前请自行复核并确认其适用于你的场景。', 'AI/model outputs may be inaccurate, incomplete or out of date; review them yourself and confirm they fit your use before relying on them.'],
      ['disclaimer.p8', '第三方模型、API 与服务按其各自条款与计费规则提供；本插件不对其可用性、计费或变更负责。', 'Third-party models, APIs and services are provided under their own terms and billing rules; this plugin is not responsible for their availability, billing or changes.'],
      ['disclaimer.p9', '你自行负责数据备份、密钥管理、访问控制与使用合规；本插件不提供法律、金融、投资、税务、医疗等专业意见。', 'You are responsible for data backups, key management, access control and compliance in your use; this plugin does not provide legal, financial, investment, tax, medical or other professional advice.'],
      ['disclaimer.p10', '责任以适用法律允许的最大范围为限，且不排除法律不得排除的责任（如故意、重大过失）。', 'Liability is limited to the maximum extent permitted by law, and liability that cannot be excluded by law (e.g., intent or gross negligence) is not excluded.'],
      ['disclaimer.p4Label', '使用前提：', 'Precondition of use: '],
      ['disclaimer.p4', '首次使用或条款更新时，需主动勾选同意后才可启用；不同意则相关功能停用。', 'On first use or when the terms are updated, you must actively check to agree before the features can be enabled; if you do not agree, the relevant features are disabled.'],
      ['disclaimer.p5', "以上为产品提示与使用条款草案，不替代律师审阅；正式发布前须由专业人士审阅，并按适用法律允许的责任范围为限。", "The above are product notices and draft terms of use; they do not replace lawyer review. Before formal release, have them reviewed by a professional and limit liability to the extent permitted by applicable law."],
      ['disclaimer.recordedLabel', '本机记录的条款原文（准据文本，按原样显示）：', 'Terms recorded on this machine (authoritative text, shown as recorded):'],
      ['disclaimer.version', '条款版本 {version} · SHA-256 {hash}。首次使用/版本变化须同意；记录存本机 consent.json。', 'Terms version {version} · SHA-256 {hash}. First use or a version change requires consent; the record is stored in the local consent.json.'],
      ['set.repoLabel', '源码：', 'Source: '],
      ['set.contactTitle', '联系与社区', 'Contact & community'],
      ['community.groupTitle', 'QQ 用户群：{number}', 'QQ user group: {number}'],
      ['community.shortNote', '扫码加入 · 自愿加入 · 群里勿发 Token、密码、API Key', 'Scan to join · Join voluntarily · Never post tokens, passwords or API keys in the group'],
      ['community.groupNumber', '群号 {number} · 自愿加入', 'Group number {number} · join voluntarily'],
      ['community.joinNote', '有问题、想要更新或认识其他用户，可以用手机 QQ 扫码或搜索群号加入。', 'Questions, updates, or meeting other users: scan the QR code with mobile QQ or search for the group number.'],
      ['community.noSecrets', '群内请勿发送 Token、密码或 API Key。', 'Never post tokens, passwords or API keys in the group.'],
      ['community.qrAlt', 'QQ 用户群 {number} 二维码', 'QQ user group {number} QR code'],
      // roundtable
      ['rt.title', '圆桌', 'Roundtable'],
      ['rt.desc', '方案对齐阶段（不走 PRW 角色/门槛）：各席只从本席视角充分发言，不替其他席位权衡；成本席最后压轴做最小可实现动作审查，向各方提要求；质疑席无新异议且成本席问题全部闭环、所有保留提议最小性证据齐全才冻结。主持人由 Lead 兼任。默认 6 席固定（成本压轴，不可移除/停用），可新增或移除自定义席位（自定义席排在成本席之前）。', 'Plan alignment stage (no PRW roles/gates): each seat speaks fully from its own perspective and does not trade off other seats concerns; the Cost seat goes last with the minimal-achievable-action review and raises requirements for every side; the plan freezes only when Challenge has no new objection, all Cost questions are closed and every retained proposal has complete minimality evidence. The Lead also hosts. 6 default seats are fixed (Cost last, cannot be removed/disabled); custom seats may be added or removed (custom seats come before the Cost seat).'],
      ['rt.host', '主持人：{name}', 'Host: {name}'],
      ['rt.hostNote', '负责控流程、记录异议与回应、确认三条件（质疑席无新成立异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据）后收口冻结（不替代方案席起草，不负责挑错）', 'Runs the process, records objections and responses, and freezes the plan once the three conditions hold (no new valid objection from Challenge + all Cost minimal-action questions closed + every retained proposal has non-reducible evidence); does not draft for the Proposal seat and does not hunt for objections'],
      ['rt.orderTitle', '发言顺序：', 'Speaking order: '],
      ['rt.orderBody', '方案席 → 安全 → 用户视角 → 质疑席 → 任务划分席 → ', 'Proposal seat → Safety → User perspective → Challenge seat → Task-split seat → '],
      ['rt.orderCost', '成本席（压轴·最小可实现动作审查）', 'Cost seat (last · minimal-achievable-action review)'],
      ['rt.orderTail', ' → 被点名席位回应/修订 → 下一轮；自定义席位排在成本席之前。', ' → named seats respond/revise → next round; custom seats come before the Cost seat.'],
      ['rt.pickProject', '请先在「项目进度」选择一个项目（圆桌席位按任务保存）。', 'Select a project on Project progress first (roundtable seats are saved per task).'],
      ['rt.seatsUnavailable', '席位配置不可用', 'Seat configuration unavailable'],
      ['rt.seatsUnavailablePrefix', '席位配置暂不可用：', 'Seat configuration is temporarily unavailable: '],
      ['rt.tryLater', '请稍后重试', 'Please try again later'],
      ['rt.summaryCorrupt', '席位配置损坏：仅默认 6 席固定（不可移除/停用） · 主持人 {host}', 'Seat configuration corrupted: only the 6 fixed default seats (cannot be removed/disabled) · Host {host}'],
      ['rt.summarySelected', '已选择 {n} 席参与下一轮圆桌 · 默认 6 席固定（成本压轴，不可移除/停用）', '{n} seats selected for the next round · 6 default seats fixed (Cost last, cannot be removed/disabled)'],
      ['rt.summaryCustom', ' · 自定义 {n} 席（排在成本席之前）', ' · {n} custom seats (before the Cost seat)'],
      ['rt.summaryHost', ' · 主持人 {host}', ' · Host {host}'],
      ['rt.summaryRound', ' · 本轮第 {n} 轮（{status}）', ' · round {n} ({status})'],
      ['rt.summaryIdle', ' · 尚无圆桌记录（待命）', ' · no roundtable records yet (standby)'],
      ['rt.corruptWarn', '席位配置损坏：仅显示默认 6 席（无损回退）；自定义席位暂不可用，写入已阻止；请修复或删除 roundtable/seats.json 后重试。', 'Seat configuration corrupted: only the 6 default seats are shown (lossless fallback); custom seats are unavailable and writes are blocked; repair or delete roundtable/seats.json and retry.'],
      ['rt.readonly', '当前会话为只读（子会话），仅可查看席位配置；修改请在 Lead 根会话操作。', 'This session is read-only (child session); the seat configuration can only be viewed. Make changes in the Lead root session.'],
      ['rt.statusFixed', '固定参与', 'Always participates'],
      ['rt.statusEnabled', '下一轮参与', 'Participates next round'],
      ['rt.statusDisabled', '已停用 · 不参与下一轮', 'Disabled · not in the next round'],
      ['rt.checkAria', '{name} 参与圆桌', '{name} participates in the roundtable'],
      ['rt.tagCustom', '自定义', 'Custom'],
      ['rt.tagCost', '压轴 · 最小可实现动作审查', 'Last · minimal-achievable-action review'],
      ['rt.tagDefault', '默认 · 固定', 'Default · fixed'],
      ['rt.removeAria', '移除席位 {name}', 'Remove seat {name}'],
      ['rt.angle', '角度：', 'Angle: '],
      ['rt.prompt', ' · 提示词：', ' · prompt: '],
      ['rt.addSeat', '＋ 新增自定义席位（名称 + 角度 + 可选提示词）', '+ Add custom seat (name + angle + optional prompt)'],
      ['rt.formAria', '新增圆桌席位', 'Add a roundtable seat'],
      ['rt.nameLabel', '席位名称 *', 'Seat name *'],
      ['rt.namePlaceholder', '例如：法务 / 可访问性 / 运维', 'e.g. Legal / Accessibility / Operations'],
      ['rt.angleLabel', '角度 / 关注点 *', 'Angle / focus *'],
      ['rt.anglePlaceholder', '例如：合规边界与不可逆操作', 'e.g. Compliance boundaries and irreversible operations'],
      ['rt.promptLabel', '提示词（可选，不填则按“名称 + 角度”生成）', 'Prompt (optional; generated from name + angle when empty)'],
      ['rt.promptPlaceholder', '这个席位在圆桌里要问什么、守什么、输出什么格式…', 'What should this seat ask, guard and output, and in what format…'],
      ['rt.addSubmit', '添加席位', 'Add seat'],
      ['rt.hint', '默认 6 席全部固定（成本压轴，不可移除、不可停用）；主持人由 Lead 兼任，不占默认席位。自定义席位可新增、停用或移除（排在成本席之前）；先共用当前模型，只改变角度与提示词；增删在下一轮生效，不打断当前圆桌。', 'All 6 default seats are fixed (Cost last, cannot be removed or disabled); the Lead also hosts without occupying a default seat. Custom seats can be added, disabled or removed (before the Cost seat); they share the current model and only change angle and prompt; additions/removals take effect next round and do not interrupt the current roundtable.'],
      ['rt.currentRound', '本轮圆桌', 'This round'],
      ['rt.roundTitle', ' · 第 {n} 轮 ', ' · round {n} '],
      ['rt.currentSeats', '本轮参与 {n} 席（开场快照）：{names}', '{n} seats in this round (opening snapshot): {names}'],
      ['rt.missingDefaults', '本轮参与快照缺少默认席：{names}（不补造，记录可能不完整）', 'The opening snapshot is missing default seats: {names} (not fabricated; records may be incomplete)'],
      ['rt.logCorrupt', '圆桌记录暂不可读（文件损坏）；不显示任何进度。', 'Roundtable records are unreadable (corrupted file); no progress is shown.'],
      ['rt.evidence', ' · 证据：', ' · evidence: '],
      ['rt.noRecordsThisRound', '本轮尚无席位记录（待命）。', 'No seat records in this round yet (standby).'],
      ['rt.noRecords', '尚无圆桌记录（待命）：Lead 主持圆桌后写入任务 roundtable/ROUNDTABLE.json，这里显示真实记录。', 'No roundtable records yet (standby): records appear here after the Lead hosts the roundtable and writes roundtable/ROUNDTABLE.json in the task.'],
      ['rt.frozenRecords', '冻结记录', 'Frozen records'],
      ['rt.frozenRow', '第 {n} 轮 · 已冻结{plan} · 参与 {count} 席：{names}{at}', 'Round {n} · frozen{plan} · {count} seats: {names}{at}'],
      ['rt.freezeGateTitle', '冻结条件（硬门槛）：', 'Freeze conditions (hard gates): '],
      ['rt.freezeGateText', '质疑席提不出新的成立异议 + 成本席的最小可实现动作问题全部闭环 + 各席所有保留提议都有“不可再精简证据”（无证据不进入冻结稿；例外须用户明确同意）。', 'Challenge can raise no new valid objection + all Cost minimal-achievable-action questions are closed + every retained proposal from every seat has “non-reducible evidence” (no evidence, no place in the frozen plan; exceptions require explicit user consent).'],
      ['rt.kind.proposal', '方案', 'Proposal'],
      ['rt.kind.objection', '异议', 'Objection'],
      ['rt.kind.response', '回应', 'Response'],
      ['rt.kind.revision', '修订', 'Revision'],
      ['rt.kind.note', '说明', 'Note'],
      ['rt.kind.cost_question', '成本审查', 'Cost review'],
      ['rt.kind.cost_response', '审查回应', 'Review response'],
      ['rt.kind.minimal_evidence', '最小性证据', 'Minimality evidence'],
      // local error / status strings (handlers)
      ['err.operationIncomplete', '操作未完成', 'Operation not completed'],
      ['err.pickProjectForFree', '请先在「项目进度」选择一个项目（免费 PRW 作用于本次运行；项目仅用于状态镜像）', 'Select a project on Project progress first (Free PRW applies to this run; the project is only used for the status mirror)'],
      ['err.freeNotEnabled', '免费 PRW 未启用', 'Free PRW is not enabled'],
      ['err.freeNoTarget', '没有需要重新验证的目标（当前选择已验证或无可复验目标）', 'Nothing to re-verify (the current selection is verified or has no re-verifiable target)'],
      ['err.freeVerifyBusy', '复验/检测进行中，请稍候', 'Re-verification/detection is in progress; please wait'],
      ['err.modelNotAllowed', '该模型不在当前允许模型列表（allowedModels）中，改选被拒', 'That model is not in the live allowed model list (allowedModels); the change was rejected'],
      ['err.candidateMissing', '缺少候选模型信息，改选未执行', 'Candidate model information is missing; the change was not performed'],
      ['err.modelChangeIncomplete', '模型改选未完成', 'Model change did not complete'],
      ['err.pickFallbackFirst', '请先选择一个兜底模型', 'Select a fallback model first'],
      ['err.liveModelsUnreadable', '无法读取实时模型列表，未保存：{err}', 'Cannot read the live model list; not saved: {err}'],
      ['err.modelsReadFailNotSaved', '模型状态读取失败，未保存{err}', 'Failed to read model state; not saved{err}'],
      ['err.noLiveAllowed', '当前插件宿主没有实时允许模型列表（allowedModels，status={status}），未保存', 'This plugin host has no live allowed model list (allowedModels, status={status}); not saved'],
      ['err.readonlyPaid', '当前会话只读（仅 live PRW 根会话可设置付费兜底）', 'This session is read-only (only a live PRW root session can set the paid fallback)'],
      ['err.routeNotListedNotSaved', '所选模型不在实时允许模型列表（allowedModels）中，未保存', 'The selected model is not in the live allowed model list (allowedModels); not saved'],
      ['err.saveFailed', '保存失败：{err}', 'Save failed: {err}'],
      ['err.paidSaved', '已保存付费兜底：{route}（可能收费；仅用于 PRW 新派发，Lead 不自动切）', 'Paid fallback saved: {route} (may incur charges; new PRW dispatches only, Lead is never switched automatically)'],
      ['err.seatNameTaken', '已有同名席位，请换一个名称。', 'A seat with that name already exists; choose another name.'],
      ['err.seatsLimit', '自定义席位已达上限（最多 12 席），请先移除不用的席位。', 'The custom seat limit (12) has been reached; remove unused seats first.'],
      ['err.seatFixed', '默认 6 席固定参与，不可移除、停用或改名。', 'The 6 default seats always participate; they cannot be removed, disabled or renamed.'],
      ['err.seatNotFound', '席位不存在（可能已被移除），已刷新。', 'The seat does not exist (it may have been removed); refreshed.'],
      ['err.seatsCorrupt', '席位配置损坏，写入已阻止；请修复或删除 roundtable/seats.json 后重试。', 'Seat configuration is corrupted and writes are blocked; repair or delete roundtable/seats.json and retry.'],
      ['err.seatInvalid', '请检查席位名称/角度/提示词（必填、长度与控制字符）。', 'Check the seat name/angle/prompt (required fields, length and control characters).'],
      ['err.seatActionInvalid', '席位操作无效（仅支持新增/停用/启用/移除）。', 'Invalid seat action (only add/disable/enable/remove are supported).'],
      ['err.seatsScope', '当前会话无权修改席位配置（仅 Lead 根会话可写）。', 'This session cannot modify the seat configuration (only the Lead root session can write).'],
      ['err.seatsTaskUnavailable', '任务不存在或缺少 status.json，无法保存席位配置。', 'The task does not exist or has no status.json; the seat configuration cannot be saved.'],
      ['err.seatNeedNameAngle', '请填写席位名称和角度/关注点。', 'Fill in the seat name and angle/focus.'],
      ['err.pickProject', '请先在「项目进度」选择一个项目。', 'Select a project on Project progress first.'],
      ['err.seatAdded', '已添加席位：{name}（下一轮生效）', 'Seat added: {name} (takes effect next round)'],
      ['err.seatEnabled', '已选择 {name}（下一轮生效）', 'Selected {name} (takes effect next round)'],
      ['err.seatDisabled', '已停用 {name}（下一轮生效）', 'Disabled {name} (takes effect next round)'],
      ['err.seatRemoved', '已移除自定义席位：{name}（下一轮生效）', 'Custom seat removed: {name} (takes effect next round)'],
      ['err.retryDone', '已重试/对账 {n} 条{status}', 'Retried/reconciled {n} entries{status}'],
      ['err.retryIncomplete', '重试未完成', 'Retry did not complete'],
      ['err.retryFailed', '重试失败：{err}', 'Retry failed: {err}'],
      ['err.retryResult', '结果：{status}{err}{confirm}{reconcile}', 'Result: {status}{err}{confirm}{reconcile}'],
      ['err.retryNeedsConfirm', ' · 需要二次确认', ' · needs confirmation'],
      ['err.retryReconcile', ' · 对账 {value}', ' · reconcile {value}'],
      ['err.feedbackPickProject', '请先选择项目后再提交反馈', 'Select a project before submitting feedback'],
      ['err.feedbackRequired', '反馈标题和描述必填', 'Feedback title and description are required'],
      ['err.feedbackResetId', '提交编号已重置，请再点一次', 'The submission id was reset; click again'],
      ['err.previewUnavailable', '预览不可用：当前面板没有 openResource 能力', 'Preview unavailable: this panel has no openResource capability'],
      ['err.openFailed', '打开失败：{err}', 'Open failed: {err}'],
      ['project.pickAria', '选择项目', 'Select a project'],
      ['project.taskWarnTitle', '数据兼容提示 {n} 条，可能已降级展示', 'Data compatibility notes: {n}; some data may be shown degraded'],
      ['project.noTasks', '暂无带 status.json 的任务', 'No tasks with status.json yet'],
      ['project.createHint', '在任务目录建立 status.json（参考 templates/status.example.json），这里会自动出现。', 'Create status.json in a task directory (see templates/status.example.json) and it will appear here automatically.'],
      ['project.selectLabel', '项目', 'Project'],
      ['common.viewNotes', '查看说明 ▸', 'View notes ▸'],
      ['blocker.restartRequired', '需要重启 DSH 后生效', 'Restart DSH to take effect'],
      ['blocker.code', '代码：{code}', 'code: {code}'],
      ['blocker.evidence', '证据：{evidence}', 'evidence: {evidence}'],
      ['meta.selfCheck', '自检', 'Self-check'],
      ['meta.stage', '阶段', 'Stage'],
      ['meta.decision', '决策', 'Decision'],
      ['meta.task', '任务', 'Task'],
      ['meta.model', '模型', 'Model'],
      ['meta.feedback', '反馈', 'Feedback'],
      ['meta.record', '记录', 'Record'],
      ['meta.evidence', '证据：', 'Evidence: '],
      ['meta.switch', '开关', 'Switch'],
      ['meta.watchdogAnomaly', '看门狗异常：{reason}', 'Watchdog error: {reason}'],
      ['meta.watchdogTask', '（任务 {id}）', ' (task {id})'],
      ['actor.autoAdvance', '自动推进', 'Auto-advance'],
      ['set.freeNotActive', '未生效', 'not active'],
      ['free.err.noQualified', '本次完整检测没有合格免费模型', 'Full detection found no qualified free model'],
      ['free.err.coverageMissing', '仍有默认自动角色没有已验证免费覆盖', 'Some automatic roles still lack verified free coverage'],
      ['project.warnGeneric', '数据兼容提示（详见任务日志/接口）', 'Data compatibility warning (see task log/API)'],
      ['rt.customDesc', '自定义席位 · 角度：{angle}', 'Custom seat · angle: {angle}'],
      ['common.diagGeneric', '详见日志/接口', 'See the log/API for details'],
      ['gate.enSummaryLabel', '英文摘要（下方本机记录的条款为准据文本）：', 'English summary (the terms recorded on this machine below are authoritative):'],
      ['daily.only', 'PRW 进度仅用于 PRW 模式。', 'PRW progress is only used in PRW mode.'],
      ['common.notesTitle', '说明 ▸', 'Notes ▸'],
      ['set.rulesSafety', '规则与安全说明', 'Rules & safety notes'],
      ['disclaimer.short', '开发辅助工具，按现状提供，不保证结果；使用前请阅读并同意条款。', 'A development aid provided “as is”, with no guaranteed results; read and agree to the terms before use.'],
      ['confirm.short', '将由 DSH 打开本地预览，可能加载远程资源或运行沙箱脚本。', 'DSH will open a local preview; it may load remote resources or run sandboxed scripts.'],
      ['rt.freezeShort', '质疑席无新异议 · 成本席无疑问 · 无更简方案 → 冻结方案', 'no new objection from Challenge · no open question from Cost · no simpler option → freeze the plan'],
      ['project.goalTitle', '目标', 'Goal'],
      ['ev.notesTitle', '证据说明', 'Evidence notes'],
      ['rt.notesTitle', '圆桌说明', 'Roundtable notes'],
      ['rt.defaultSeats', '默认席位（{n}）', 'Default seats ({n})'],
      ['rt.seat.proposal.name', '方案席', 'Proposal seat'], ['rt.seat.proposal.angle', '方案起草 / 回应质疑 / 修订', 'Plan drafting / objections / revisions'], ['rt.seat.proposal.desc', '方案提供者：起草方案、回应质疑并修订。', 'Drafts the plan, answers objections and revises.'],
      ['rt.seat.safety.name', '安全', 'Safety'], ['rt.seat.safety.angle', '安全边界 / 合规风险', 'Safety boundaries / compliance risks'], ['rt.seat.safety.desc', '只从安全、权限、不可逆操作与合规风险角度提要求。', 'Safety, permissions, irreversible actions and compliance risks.'],
      ['rt.seat.user.name', '用户视角', 'User perspective'], ['rt.seat.user.angle', '用户体验 / 使用场景', 'User experience / usage scenarios'], ['rt.seat.user.desc', '只从真实用户场景、体验与易懂性角度提改进。', 'Real user scenarios, experience and clarity.'],
      ['rt.seat.challenge.name', '质疑席', 'Challenge seat'], ['rt.seat.challenge.angle', '独立质疑', 'Independent challenge'], ['rt.seat.challenge.desc', '只提有证据的新异议；无新成立异议是冻结条件之一。', 'Evidence-backed objections only; no new valid objection is a freeze condition.'],
      ['rt.seat.split.name', '任务划分席', 'Task-split seat'], ['rt.seat.split.angle', '任务拆分', 'Task breakdown'], ['rt.seat.split.desc', '提出任务树与并行/脉动/串行形态，输出 TASK-SPLIT。', 'Task tree, parallel/pulse/serial split and TASK-SPLIT.'],
      ['rt.seat.cost.name', '成本', 'Cost'], ['rt.seat.cost.angle', '成本 / 资源与时效 / 最小可实现动作审查（压轴）', 'Cost / resources & time / minimal-achievable-action review (last)'], ['rt.seat.cost.desc', '压轴做成本、资源、时效与最小可实现动作审查。', 'Cost, resources, time and minimal-achievable-action review (last).'],
      ['rt.seat.proposal.prompt', '只从本席（方案席/方向与可行性）视角充分提出可执行方案、关键前提、备选路线与可行性依据；不替其他席位权衡、不自我设限；逐条回应各席质疑与成本席最小可实现动作审查并修订，直到无新异议。', 'From this seat perspective (Proposal seat / direction and feasibility), propose an executable plan, key premises, alternatives and feasibility evidence; do not trade off other seats or self-limit; answer every seat objections and the Cost seat minimal-achievable-action review and revise until there is no new objection.'],
      ['rt.seat.safety.prompt', '只从本席（安全/权限/不可逆操作/合规风险）视角充分提出有证据的要求、风险与改进；不替其他席位权衡、不因成本顾虑自我设限；按成本席要求提交不可再精简证据。', 'From this seat perspective (Safety / permissions / irreversible actions / compliance risks), raise evidence-backed requirements, risks and improvements; do not trade off other seats or self-limit for cost; submit non-reducible evidence as required by the Cost seat.'],
      ['rt.seat.user.prompt', '只从本席（真实用户视角）充分提出有证据的要求、体验问题与改进；不替其他席位权衡、不管安全/成本等其他席位、不自我设限；按成本席要求提交不可再精简证据。', 'From this seat perspective (real user view), raise evidence-backed requirements, UX issues and improvements; do not trade off other seats, do not manage safety/cost, do not self-limit; submit non-reducible evidence as required by the Cost seat.'],
      ['rt.seat.challenge.prompt', '只从独立质疑视角用证据挑异议；不替其他席位权衡；只审方向和可行性，直到无新成立异议；按成本席要求提交不可再精简证据。', 'Challenge with evidence only from an independent challenge perspective; do not trade off other seats; review only direction and feasibility until there is no new valid objection; submit non-reducible evidence as required by the Cost seat.'],
      ['rt.seat.split.prompt', '只从本席（任务拆分/执行形态）视角提出有证据的任务树、并行/脉动/串行与依据；不替其他席位权衡；按成本席要求提交不可再精简证据。', 'From this seat perspective (task breakdown / execution shape), propose an evidence-backed task tree, parallel/pulse/serial split and rationale; do not trade off other seats; submit non-reducible evidence as required by the Cost seat.'],
      ['rt.seat.cost.prompt', '压轴（其他席位发言后）：只从成本/资源/时效/投入产出与最小可实现动作角度审查各方提议；逐项向提案席提问并要求证据证明不可再精简空间（可复用/可缩小/可降级/删去会破坏什么）；发现可精简处要求修订并下一轮复核；不替其他席位发言，不降低安全与验收底线。同时保留成本/资源消耗/时效/投入产出职责，优先给更省做法。', 'Last (after other seats speak): review proposals only from cost / resources / time / return on effort and minimal achievable action; question the proposer item by item and require evidence that no further reduction is possible (reuse / shrink / degrade / what breaks if removed); require revision when reduction is possible and re-check next round; do not speak for other seats and do not lower safety or acceptance baselines; also keep the cost/resource/time/return duties and prefer cheaper options.'],
      ['gate.moreTitle', '使用前须知', 'Before you agree'],
      ['set.advExplainTitle', '运行开关说明', 'Run switch notes'],
      ['model.status.ok', '已验证', 'Verified'],
      ['model.status.freeUnverified', '未验证', 'Unverified'],
      ['model.status.default', '默认', 'Default'],
      ['model.status.manualFree', '已验证免费', 'Verified free'],
      ['model.status.manualPaid', '可能收费', 'May incur charges'],
      ['model.status.pinBad', '不可用', 'Unavailable'],
      ['model.status.degraded', '降级', 'Degraded'],
      ['ev.shortSummary', '摘要', 'Summary'],
      ['ev.shortLink', '原文', 'Source'],
      ['err.modelsReadFailNotSavedBase', '模型状态读取失败，未保存', 'Failed to read model state; not saved'],
      ['err.detailColon', '：{detail}', ': {detail}'],
      ['err.retryStatusWrap', '（{status}）', ' ({status})'],
      ['err.parenItem', '（{text}）', ' ({text})'],
    ];
    const I18N = { zh: {}, en: {} };
    for (const row of I18N_ROWS) { I18N.zh[row[0]] = row[1]; I18N.en[row[0]] = row[2]; }
    /** Build a translate function for a language ('zh' default, 'en' when exactly 'en'). Missing keys fall back zh -> key. */
    function makeT(lang) {
      const L = lang === 'en' ? 'en' : 'zh';
      const dict = I18N[L];
      return function t(key, vars) {
        let s = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : (Object.prototype.hasOwnProperty.call(I18N.zh, key) ? I18N.zh[key] : key);
        if (vars && typeof s === 'string' && s.indexOf('{') !== -1) s = s.replace(/\{(\w+)\}/g, (m, name) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m));
        return s;
      };
    }

    // ---------- language: follow DSH (read-only probe) / zh / en ----------
    // DSH source of truth (installed @deepseek-ai/dsh-client-locale): the Client locale service exposes
    // ctx.locale.getSnapshot().active (LocaleSnapshot { active, locales, revision }) and subscribe(); the service
    // also keeps document.documentElement.lang in sync. We only READ it (never call setLocale, never register/modify
    // dictionaries, never write DSH settings). If the service is unavailable we read document.documentElement.lang;
    // if that is unavailable too, "auto" explicitly falls back to Chinese. DSH ships more locales than the sidebar
    // translates (ja/es/fr/de/ru/pt), so any non-English DSH locale maps to Chinese (fallback), never to the browser
    // language (the demo's browser-language simulation is demo-only).
    let dshLocaleActive = null;
    function localeToUiLang(tag) {
      const s = String(tag === null || tag === undefined ? '' : tag).trim().toLowerCase();
      if (!s) return null;
      return (s === 'en' || s.indexOf('en-') === 0 || s.indexOf('en_') === 0) ? 'en' : 'zh';
    }
    function detectDshUiLang() {
      if (dshLocaleActive) return localeToUiLang(dshLocaleActive);
      try { if (typeof document !== 'undefined' && document && document.documentElement && typeof document.documentElement.lang === 'string' && document.documentElement.lang) return localeToUiLang(document.documentElement.lang); } catch { /* ignore */ }
      return null;
    }
    /** Resolve the UI language: explicit pref wins; 'auto' uses the DSH language or falls back to Chinese. */
    function resolveLang(pref, detected) {
      if (pref === 'en') return 'en';
      if (pref === 'zh') return 'zh';
      return detected === 'en' ? 'en' : 'zh';
    }
    // Module-level subscribable language store: consumed by the panel body, the header button and the sidebar chip
    // (PaneTitle seat). Local pref changes (UI_LANG.setPref / changePref) and DSH locale changes (setDshLocale from
    // ctx.locale.subscribe) both notify subscribers, so every visible surface updates immediately.
    const uiLangListeners = new Set();
    const UI_LANG = {
      get() { const p = loadPrefs(); const dsh = detectDshUiLang(); return { langPref: p.langPref, dshLocale: dshLocaleActive, lang: resolveLang(p.langPref, dsh) }; },
      setDshLocale(active) { const s = String(active === null || active === undefined ? '' : active); if (s === (dshLocaleActive || '')) return; dshLocaleActive = s || null; UI_LANG.notify(); },
      setPref(v) { const val = LANG_PREFS.includes(v) ? v : 'auto'; const p = loadPrefs(); if (p.langPref !== val) savePrefs({ ...p, langPref: val }); UI_LANG.notify(); },
      notify() { for (const fn of Array.from(uiLangListeners)) { try { fn(); } catch { /* listener errors never break the UI */ } } },
      subscribe(fn) { if (typeof fn !== 'function') return () => {}; uiLangListeners.add(fn); return () => { uiLangListeners.delete(fn); }; },
    };
    // Injected panel CSS (rendered as a <style> child inside our own root; no host class names are referenced).
    // 1) Selection fix (user feedback 2026-12-31 22:59: selected text in the sidebar became unreadable because the
    //    host selection colors could match inline text colors): explicit high-contrast colors scoped to the PRW
    //    root keep selected text readable in light and dark themes (#2563eb background + #ffffff text, ~5.2:1),
    //    and text selection is explicitly enabled so nothing in the host panel can block it.
    // 2) Language toggle style is modeled on the installed DSH Client language selector
    //    (@deepseek-ai/dsh-client-locale/src/client/LanguageRow.module.css .selector): inline-flex, gap 12px,
    //    height 36px, padding 0 14px, border none, radius var(--dsw-radius-md), background
    //    var(--dsw-alias-bg-module-platform), color var(--dsw-alias-label-primary), hover
    //    var(--dsw-alias-interactive-bg-hover) (plus :active and :focus-visible using DSH tokens).
    const PANEL_CSS = [
      // Bundled UI font (the only font source of the production UI): Noto Sans SC (variable 100-900, SIL OFL 1.1;
      // license at assets/fonts/OFL.txt). Served same-origin by the Host route below; no CDN / external request.
      '@font-face { font-family: "Noto Sans SC"; src: url("/api/prw-progress/fonts/noto-sans-sc.woff2") format("woff2"); font-weight: 100 900; font-style: normal; font-display: swap; }',
      // Root + every control (buttons/inputs/selects/textareas/summary/options/code/toast) inherit the bundled font.
      // Only open/generic fallbacks are listed; no proprietary system font names. font-synthesis keeps weight/style
      // synthesis available (normal default) while the variable font covers 100-900.
      '[data-prw-root], [data-prw-root] button, [data-prw-root] input, [data-prw-root] select, [data-prw-root] textarea, [data-prw-root] summary, [data-prw-root] option, [data-prw-root] code, [data-prw-root] pre { font-family: "Noto Sans SC", "Source Han Sans SC", "Noto Sans CJK SC", sans-serif; font-synthesis: weight style; font-optical-sizing: auto; }',
      '[data-prw-root] { -webkit-user-select: text; user-select: text; }',
      '[data-prw-root]::selection, [data-prw-root] ::selection { background-color: #2563eb !important; color: #ffffff !important; -webkit-text-fill-color: #ffffff !important; text-shadow: none !important; }',
      '[data-prw-root]::-moz-selection, [data-prw-root] ::-moz-selection { background-color: #2563eb !important; color: #ffffff !important; text-shadow: none !important; }',
      '.prw-lang-toggle { display: inline-flex; align-items: center; justify-content: center; gap: 12px; height: 36px; padding: 0 14px; border: none; border-radius: var(--dsw-radius-md, 10px); background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2, #f1f5f9)); font: inherit; font-size: ' + FS.card + '; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary, inherit); cursor: pointer; white-space: nowrap; flex: 0 0 auto; }',
      '@media (hover: hover) { .prw-lang-toggle:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2, #e2e8f0)); } }',
      '.prw-lang-toggle:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2, #e2e8f0))); }',
      '.prw-lang-toggle:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #2563eb)); outline-offset: 2px; }',
    ].join('\n');
    function useUiLang() {
      const [, setLangRev] = useState(0);
      useEffect(() => UI_LANG.subscribe(() => setLangRev((n) => n + 1)), []);
      return UI_LANG.get();
    }
    function refreshFailText() { return makeT(UI_LANG.get().lang)('refresh.fail'); }
    // Default roundtable seat ids (their Host metadata is Chinese; English UI localizes by id).
    const DEFAULT_SEAT_IDS = ['proposal', 'safety', 'user', 'challenge', 'split', 'cost'];
    function hasCjkText(v) { return /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/.test(typeof v === 'string' ? v : safeText(v)); }
    // Host diagnostic text: in English UI, any Chinese prose is replaced by a localized generic line (codes/ASCII stay as diagnostics).
    function diagText(raw, lang, fallbackKey) { const s = safeText(raw); if (lang !== 'en' || !hasCjkText(s)) return s; return makeT('en')(fallbackKey || 'common.diagGeneric'); }

    function apiCall(method, url, body) {
      const init = { method, credentials: 'same-origin', cache: 'no-store' };
      if (body !== undefined) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(body); }
      return fetch(url, init).then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.ok === false) { const e = new Error(j.error || ('HTTP ' + r.status)); e.code = j.code; e.status = r.status; throw e; }
        return j;
      });
    }
    const qs = (params) => Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
    const api = {
      getConsent: () => apiCall('GET', '/api/prw-progress/consent'),
      postConsent: (payload) => apiCall('POST', '/api/prw-progress/consent', payload),
      getTasks: (sessionId) => apiCall('GET', '/api/prw-progress/tasks?' + qs({ sessionId })),
      getTask: (id, sessionId) => apiCall('GET', '/api/prw-progress/task?' + qs({ id, sessionId })),
      appendLog: (payload) => apiCall('POST', '/api/prw-progress/log', payload),
      setFreePrw: (id, sessionId, enabled) => apiCall('POST', '/api/prw-progress/free-prw', { id, sessionId, enabled }),
      freePrwAction: (id, sessionId, action, role) => apiCall('POST', '/api/prw-progress/free-prw', Object.assign({ id, sessionId, action }, role ? { role } : {})),
      saveReviewRules: (id, sessionId, rules) => apiCall('POST', '/api/prw-progress/review-rules', { id, sessionId, rules }),
      saveFeedback: (payload) => apiCall('POST', '/api/prw-progress/feedback', payload),
      getEvidence: (id, sessionId) => apiCall('GET', '/api/prw-progress/evidence?' + qs({ id, sessionId })),
      getAutoAdvance: (sessionId) => apiCall('GET', '/api/prw-progress/auto-advance?' + qs({ sessionId })),
      setAutoAdvance: (sessionId, enabled) => apiCall('POST', '/api/prw-progress/auto-advance', { sessionId, enabled }),
      getAutoFeedback: (sessionId) => apiCall('GET', '/api/prw-progress/auto-feedback?' + qs({ sessionId })),
      setAutoFeedback: (sessionId, enabled) => apiCall('POST', '/api/prw-progress/auto-feedback', { sessionId, enabled }),
      retryFeedback: (sessionId, fingerprint, confirmRepost) => apiCall('POST', '/api/prw-progress/auto-feedback/retry', { sessionId, fingerprint, confirmRepost: confirmRepost === true }),
      getPeak: (sessionId) => apiCall('GET', '/api/prw-progress/peak?' + qs({ sessionId })),
      setPeakAuto: (sessionId, auto) => apiCall('POST', '/api/prw-progress/peak', { sessionId, action: 'set-auto', auto: auto === true }),
    getModels: (sessionId) => apiCall('GET', '/api/prw-progress/models?' + qs({ sessionId })),
    saveModel: (sessionId, role, route) => apiCall('POST', '/api/prw-progress/models', { sessionId, role, route }),
    setPaidFallback: (sessionId, route) => apiCall('POST', '/api/prw-progress/models', { sessionId, action: 'set-paid-fallback', route }),
    getSeats: (id, sessionId) => apiCall('GET', '/api/prw-progress/roundtable-seats?' + qs({ id, sessionId })),
    seatAction: (id, sessionId, payload) => apiCall('POST', '/api/prw-progress/roundtable-seats', Object.assign({ id, sessionId }, payload)),
    };

    const COL = {
      text: 'var(--dsw-alias-label-primary)', muted: 'var(--dsw-alias-label-secondary)', bg: 'var(--dsw-alias-bg-base)',
      layer: 'var(--dsw-alias-bg-layer-1)', layer2: 'var(--dsw-alias-bg-layer-2)', border: 'var(--dsw-alias-border-l1)',
      brand: 'var(--dsw-alias-brand-primary)', success: 'var(--dsw-alias-state-success-primary)', error: 'var(--dsw-alias-state-error-primary)', warn: 'var(--dsw-alias-state-warn-primary)',
    };
    const smallBtn = { font: 'inherit', fontSize: FS.body, color: COL.text, background: COL.layer2, border: '1px solid ' + COL.border, borderRadius: '6px', padding: '3px 8px', cursor: 'pointer' };
    const boxStyle = { background: COL.layer, border: '1px solid ' + COL.border, borderRadius: '10px', padding: '10px', margin: '8px 0' };
    const inputStyle = { background: COL.layer2, color: COL.text, border: '1px solid ' + COL.border, borderRadius: '6px', padding: '4px 6px', font: 'inherit', fontSize: FS.body, boxSizing: 'border-box', width: '100%' };
    const textBtn = { ...smallBtn, background: 'transparent', border: 'none', color: COL.brand, padding: '2px 0', cursor: 'pointer', textAlign: 'left' };
    const chipStyle = { display: 'inline-block', fontSize: FS.micro, padding: '1px 6px', borderRadius: '99px', border: '1px solid ' + COL.border, color: COL.muted, marginRight: '4px' };
    // Community card on the board page: group number only; the QR is embedded as a local data URL (offline, no runtime file read).
    const QQ_GROUP_NUMBER = '799310080';
    const QQ_GROUP_QR_DATA_URL = 'data:image/png;base64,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';
    const communityCardStyle = { marginTop: '16px', padding: '12px', border: '1px solid ' + COL.border, borderRadius: '10px', background: COL.layer, display: 'flex', gap: '14px', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', boxSizing: 'border-box' };
    const communityQrStyle = { width: '120px', height: 'auto', borderRadius: '10px', border: '1px solid ' + COL.border, flex: '0 0 auto', display: 'block', background: '#ffffff', padding: '6px', boxSizing: 'border-box', boxShadow: '0 1px 3px rgba(0,0,0,0.08)' };
    // Roundtable tab styles (mapped from demo rev.4 tokens to the existing sidebar CSS-variable palette).
    const RT_HOST_FALLBACK = { name: 'Lead', note: '负责控流程、记录异议与回应、确认三条件（质疑席无新成立异议 + 成本席问题全部闭环 + 所有保留提议有不可再精简证据）后收口冻结（不替代方案席起草，不负责挑错）' };
    const SEAT_KIND_LABEL = { proposal: 'rt.kind.proposal', objection: 'rt.kind.objection', response: 'rt.kind.response', revision: 'rt.kind.revision', note: 'rt.kind.note', cost_question: 'rt.kind.cost_question', cost_response: 'rt.kind.cost_response', minimal_evidence: 'rt.kind.minimal_evidence' };
    const rtStyle = {
      host: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', border: '1px solid ' + COL.border, borderRadius: '10px', background: COL.layer2, padding: '7px 10px', fontSize: FS.small, lineHeight: 1.55, margin: '2px 0 8px' },
      summary: { fontSize: FS.small, color: COL.muted, margin: '2px 0 9px', lineHeight: 1.5 },
      card: { border: '1px solid ' + COL.border, borderRadius: '12px', background: COL.layer, padding: '10px 11px', marginBottom: '8px' },
      head: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' },
      check: { width: '15px', height: '15px', accentColor: COL.brand, cursor: 'pointer', margin: 0 },
      name: { fontWeight: 800, fontSize: FS.sub },
      tag: { fontSize: FS.badge, borderRadius: '99px', padding: '1px 6px', border: '1px solid ' + COL.border, color: COL.muted, background: COL.layer2 },
      tagFixed: { color: COL.brand, borderColor: COL.brand },
      status: { fontSize: FS.micro, fontWeight: 700, borderRadius: '99px', padding: '1px 6px', border: '1px solid ' + COL.border, background: COL.layer2, color: COL.muted, whiteSpace: 'nowrap' },
      actions: { marginLeft: 'auto', display: 'flex', gap: '8px', alignItems: 'center' },
      del: { border: '1px solid ' + COL.error, background: 'transparent', color: COL.error, borderRadius: '7px', fontSize: FS.micro, padding: '3px 7px', cursor: 'pointer' },
      desc: { fontSize: FS.small, color: COL.text, lineHeight: 1.6, margin: '6px 0 2px' },
      angle: { fontSize: FS.meta, color: COL.muted, lineHeight: 1.55 },
      addBtn: { border: '1px dashed ' + COL.border, background: 'transparent', color: COL.text, borderRadius: '9px', fontSize: FS.body, fontWeight: 700, padding: '8px 10px', cursor: 'pointer', width: '100%' },
      form: { border: '1px solid ' + COL.brand, background: COL.layer, borderRadius: '12px', padding: '10px', marginTop: '8px' },
      label: { display: 'block', fontSize: FS.meta, color: COL.muted, margin: '0 0 3px', fontWeight: 700 },
      input: { ...inputStyle, fontSize: FS.small, marginBottom: '6px' },
      textarea: { ...inputStyle, fontSize: FS.small, minHeight: '56px', resize: 'vertical', fontFamily: 'inherit' },
      msg: { fontSize: FS.meta, color: COL.error, margin: '5px 0 0', minHeight: '14px' },
      hint: { fontSize: FS.small, color: COL.muted, lineHeight: 1.55, margin: '7px 0 0' },
      round: { border: '1px solid ' + COL.border, borderRadius: '12px', background: COL.layer, padding: '10px 11px', marginTop: '10px' },
      roundTitle: { fontWeight: 800, fontSize: FS.sub, marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      logRow: { display: 'flex', gap: '7px', alignItems: 'flex-start', fontSize: FS.small, lineHeight: 1.6, padding: '3px 0' },
      dot: { flex: '0 0 auto', borderRadius: '99px', padding: '1px 6px', fontSize: FS.badge, fontWeight: 700, whiteSpace: 'nowrap', color: COL.brand, background: COL.layer2, border: '1px solid ' + COL.border },
      dotCustom: { color: COL.success, borderColor: COL.success },
      notice: { fontSize: FS.small, color: COL.success, margin: '4px 0', lineHeight: 1.5 },
      error: { fontSize: FS.small, color: COL.error, margin: '4px 0', lineHeight: 1.5 },
      warn: { ...boxStyle, borderColor: COL.warn, color: COL.warn, fontSize: FS.small },
    };

    // ---------- pure helpers (exported for Node component tests) ----------
    function nodePct(n) {
      if (!n || typeof n !== 'object') return 0;
      if (Array.isArray(n.children) && n.children.length) return Math.round(n.children.reduce((s, c) => s + nodePct(c), 0) / n.children.length);
      const v = Number(n.percent); return Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0;
    }
    function derivePlan(items) {
      return (Array.isArray(items) ? items : []).map((n) => {
        const children = Array.isArray(n.children) ? derivePlan(n.children) : [];
        let pct, status;
        if (children.length) {
          pct = Math.round(children.reduce((s, c) => s + c.pct, 0) / children.length);
          if (children.every(c => c.status === 'done' || c.pct >= 100)) status = 'done';
          else if (children.every(c => c.status === 'pending')) status = 'pending';
          else if (children.some(c => c.status === 'blocked')) status = 'blocked';
          else if (children.some(c => c.status === 'waiting')) status = 'waiting';
          else status = 'running';
        } else {
          pct = nodePct(n);
          status = ['pending', 'running', 'done', 'blocked', 'waiting'].includes(n.status) ? n.status : 'pending';
          if (status !== 'blocked' && pct >= 100) status = 'done';
          else if (status === 'pending' && pct > 0) status = 'running';
        }
        return { ...n, pct, status, children };
      });
    }
    function overallPct(derived) {
      if (!Array.isArray(derived) || !derived.length) return 0;
      return Math.round(derived.reduce((s, n) => s + n.pct, 0) / derived.length);
    }
    function activePhaseIndex(derived) {
      if (!Array.isArray(derived)) return -1;
      for (let i = 0; i < derived.length; i++) if (derived[i].type === 'phase' && derived[i].pct > 0 && derived[i].pct < 100) return i;
      for (let i = 0; i < derived.length; i++) if (derived[i].type === 'phase' && derived[i].pct < 100) return i;
      return -1;
    }
    function indexTasks(nodes, out = {}) { for (const n of nodes || []) { if (n && n.id !== undefined) out[String(n.id)] = n; if (n && n.children) indexTasks(n.children, out); } return out; }
    function statusLabel(s, lang) { const k = ({ done: 'status.done', running: 'status.running', pending: 'status.pending', blocked: 'status.blocked', waiting: 'status.waiting' })[s]; return makeT(lang)(k || 'status.pending'); }
    function statusTone(s) { return s === 'done' ? COL.success : (s === 'blocked' || s === 'waiting') ? COL.warn : s === 'running' ? COL.brand : COL.muted; }
    function isDoneStatus(status) { return status && (status.done === true || status.percent >= 100); }
    function canonicalKeyOf(ref) {
      if (!ref || typeof ref !== 'object') return null;
      if (ref.kind === 'url') { try { return 'url:' + new URL(ref.url).href; } catch { return null; } }
      if (ref.kind === 'file' && typeof ref.path === 'string') return 'file:' + (ref.scope === 'workspace' ? 'workspace' : 'task') + ':' + ref.path.replace(/\\/g, '/');
      return null;
    }
    function evidenceAddress(sessionId, workspacePath) {
      return 'dsh-resource://file/session/' + encodeURIComponent(String(sessionId || '')) + '/' + String(workspacePath || '').split('/').map(encodeURIComponent).join('/');
    }
    function consentMode(consent, ui = {}) {
      const status = consent ? consent.status : 'loading';
      if (!consent || status === 'loading') return 'loading';
      if (status === 'accepted') return 'accepted';
      if (status === 'declined' && !ui.reopen) return 'blocked';
      if (status === 'invalid' || status === 'error') return 'unavailable';
      return 'gate';
    }
    function canAcceptConsent(consent, checked) { return Boolean(consent && consent.termsVersion && consent.termsHash && checked === true); }
    function nextConsentUi(state, action) {
      const s = { checked: false, reopen: false, ...(state || {}) };
      if (action.type === 'check') return { ...s, checked: action.checked === true };
      if (action.type === 'decline') return { ...s, checked: false, reopen: false, declined: true };
      if (action.type === 'reopen') return { ...s, checked: false, reopen: true, declined: false };
      if (action.type === 'accepted') return { ...s, checked: false, reopen: false, declined: false };
      return s;
    }
    function counterText(n, lang) { const v = Number(n) || 0; return v ? makeT(lang)('counter.items', { n: v }) : makeT(lang)('counter.zero'); }
    function fmtHms(ms) { const t = Number(ms); if (!Number.isFinite(t) || t <= 0) return '—'; const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0'); }
    function fmtNum(n) { const v = Number(n); if (!Number.isFinite(v)) return '—'; return String(Math.round(v * 100) / 100); }
    /** React-safe text child: anything that is not a string/number/boolean becomes readable text, never a raw object child. */
    function safeText(v) {
      if (v === null || v === undefined) return '';
      if (typeof v === 'string') return v;
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      try { const j = JSON.stringify(v); return typeof j === 'string' ? j : String(v); } catch { return String(v); }
    }
    // ---------- display helpers (read-only; never rewrite task data) ----------
    // Stage labels are produced by the Host (single source: lib/prw-stage-labels.mjs -> status.stageLabel {zh,en}).
    // The client embeds no second mapping table and never folds "English original" behind a hint: free-form text
    // (title/current/next/blockers/logs) is shown exactly as written, in both languages.
    function stageTextOf(status, lang) {
      const s = (status && typeof status === 'object') ? status : {};
      const raw = s.stage === null || s.stage === undefined ? '' : (typeof s.stage === 'string' ? s.stage.trim() : safeText(s.stage).trim());
      const sl = (s.stageLabel && typeof s.stageLabel === 'object') ? s.stageLabel : null;
      let label = '';
      if (sl) label = lang === 'en' ? sl.en : sl.zh;
      if (typeof label !== 'string') label = '';
      if (!label) label = raw; // missing/empty stageLabel -> fall back to the original stage text
      return { raw, label: label || '—' };
    }
    function objectFieldText(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
      for (const k of ['text', 'title', 'message', 'label', 'description']) {
        if (typeof raw[k] === 'string' && raw[k].trim()) return raw[k].trim();
      }
      if (typeof raw.code === 'string' && raw.code.trim()) return raw.code.trim();
      if (raw.evidence !== undefined && raw.evidence !== null) {
        const ev = typeof raw.evidence === 'string' ? raw.evidence.trim() : safeText(raw.evidence).trim();
        if (ev) return ev;
      }
      return '';
    }
    /** status.needsDecision/blockers/risks: string or array (or mixed) -> display list; never throws. */
    function asTextList(value, keepObject, lang) {
      if (value === undefined || value === null) return [];
      const t = makeT(lang);
      const arr = Array.isArray(value) ? value : [value];
      const out = [];
      for (const raw of arr) {
        if (raw === undefined || raw === null) continue;
        if (typeof raw === 'string') { const s = raw.trim(); if (!s) continue; out.push(keepObject ? { text: s } : s); continue; }
        if (typeof raw === 'number' || typeof raw === 'boolean') { out.push(String(raw)); continue; }
        if (typeof raw === 'object' && !Array.isArray(raw)) {
          const text = objectFieldText(raw);
          if (keepObject) out.push({ ...raw, text: text || t('item.unnamed') });
          else if (text) out.push(text);
        }
      }
      return out;
    }
    function blockerCodeHint(code, lang) {
      const t = makeT(lang);
      return String(code === null || code === undefined ? '' : code).trim().toUpperCase() === 'RESTART_REQUIRED' ? t('blocker.restartRequired') : '';
    }
    function blockerTextOf(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '';
      for (const k of ['message', 'text', 'title', 'label', 'description']) {
        if (typeof raw[k] === 'string' && raw[k].trim()) return raw[k].trim();
      }
      return '';
    }
    /** Object/string blockers -> structured read-only display items shown verbatim (message/code/evidence, no folds). */
    function normalizeBlockers(value, lang) {
      if (value === undefined || value === null) return [];
      const t = makeT(lang);
      const arr = Array.isArray(value) ? value : [value];
      const out = [];
      for (const raw of arr) {
        if (raw === undefined || raw === null) continue;
        if (typeof raw === 'string') {
          const s = raw.trim();
          if (!s) continue;
          out.push({ code: '', hint: '', showHint: false, main: s, rawBlock: '', showRaw: false, rawLabel: '' });
          continue;
        }
        if (typeof raw === 'number' || typeof raw === 'boolean') {
          const s = String(raw);
          if (s) out.push({ code: '', hint: '', showHint: false, main: s, rawBlock: '', showRaw: false, rawLabel: '' });
          continue;
        }
        if (typeof raw !== 'object' || Array.isArray(raw)) continue;
        const code = typeof raw.code === 'string' ? raw.code.trim() : '';
        const message = blockerTextOf(raw);
        let evidence = '';
        if (raw.evidence !== undefined && raw.evidence !== null) {
          evidence = typeof raw.evidence === 'string' ? raw.evidence.trim() : safeText(raw.evidence).trim();
        }
        if (!code && !message && !evidence) continue;
        const codeHint = blockerCodeHint(code, lang);
        const extras = [];
        if (codeHint) extras.push(codeHint);
        if (code) extras.push(t('blocker.code', { code }));
        if (evidence) extras.push(t('blocker.evidence', { evidence }));
        let main;
        if (message) main = message + (extras.length ? ' · ' + extras.join(' · ') : '');
        else if (code) main = code + (extras.length ? ' · ' + extras.join(' · ') : '');
        else main = evidence || t('item.unnamed');
        out.push({ code, hint: message ? (codeHint || '') : '', showHint: !!codeHint, main, rawBlock: '', showRaw: false, rawLabel: '' });
      }
      return out;
    }
    function friendlyBlockState(raw, lang) {
      const t = makeT(lang);
      const code = typeof raw === 'string' ? raw.trim() : (raw === null || raw === undefined ? '' : safeText(raw).trim());
      if (!code) return '—';
      const key = ({ done: 'status.done', running: 'status.running', pending: 'status.pending', blocked: 'status.blocked', waiting: 'status.waiting' })[code.toLowerCase()];
      return key ? t(key) + ' · ' + code : code;
    }
    function renderReadableRow(label, disp, attrKey) {
      if (!disp) return null;
      return h('div', { 'data-prw-readable': attrKey, style: { fontSize: FS.body, marginTop: '3px', color: COL.muted, lineHeight: 1.55 } },
        h('span', null, label + disp.text));
    }
    /** Free-form current/next text: shown verbatim in both languages (no hints, no folding, no translation). */
    function readableStatusText(rawValue, lang) {
      const raw = rawValue === null || rawValue === undefined ? '' : (typeof rawValue === 'string' ? rawValue : safeText(rawValue)).trim();
      if (!raw) return null;
      return { raw, text: raw };
    }
    function sanitizePlanItems(items) {
      const arr = Array.isArray(items) ? items : [];
      const out = [];
      for (const n of arr) {
        if (!n || typeof n !== 'object' || Array.isArray(n)) continue;
        let node;
        try { node = { ...n }; } catch { continue; }
        if (Array.isArray(n.children)) node.children = sanitizePlanItems(n.children);
        else if (n.children !== undefined) node.children = [];
        out.push(node);
      }
      return out;
    }
    function safeDerivePlan(items) { try { return derivePlan(sanitizePlanItems(items)); } catch { return []; } }
    function normalizeWarnings(list, limit) {
      const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.round(Number(limit)) : 20;
      const arr = Array.isArray(list) ? list : [];
      const seen = new Set(); const out = [];
      for (const w of arr) {
        let text; try { text = typeof w === 'string' ? w : String(w === undefined || w === null ? '' : w); } catch { text = ''; }
        text = text.replace(/\s+/g, ' ').trim();
        if (!text || seen.has(text)) continue;
        seen.add(text); out.push(text.length > 300 ? text.slice(0, 300) + '…' : text);
        if (out.length >= max) break;
      }
      return out;
    }
    /** Read-only display view: prefers the Host executionView; falls back to the old client-side shape. */
    function displayViewOf(m, s) {
      const host = (m && m.executionView && typeof m.executionView === 'object' && !Array.isArray(m.executionView)) ? m.executionView : null;
      const warnings = normalizeWarnings(m && m.warnings, 20);
      const degraded = !!(m && m.degraded === true);
      if (host) {
        const rawKind = host.kind;
        const kind = ['plan', 'legacy-plan', 'blocks', 'none'].includes(rawKind) ? rawKind : 'none';
        const items = Array.isArray(host.items) ? host.items : [];
        const blocks = Array.isArray(host.blocks) ? host.blocks : [];
        const planPercent = (typeof host.planPercent === 'number' && Number.isFinite(host.planPercent)) ? host.planPercent : null;
        const consistency = (host.consistency && typeof host.consistency === 'object' && !Array.isArray(host.consistency)) ? host.consistency : null;
        return { kind, items, blocks, planPercent, consistency, warnings, degraded, fromHost: true };
      }
      const legacyItems = (m && Array.isArray(m.execution)) ? m.execution : null;
      if (legacyItems && legacyItems.length) {
        return { kind: 'plan', items: legacyItems, blocks: [], planPercent: overallPct(legacyItems), consistency: null, warnings, degraded, fromHost: false };
      }
      const legacyBlocks = (s && Array.isArray(s.blocks)) ? s.blocks : [];
      if (legacyBlocks.length) return { kind: 'blocks', items: [], blocks: legacyBlocks, planPercent: null, consistency: null, warnings, degraded, fromHost: false };
      return { kind: 'none', items: [], blocks: [], planPercent: null, consistency: null, warnings, degraded, fromHost: false };
    }
    function percentLabelOf(node) {
      if (!node || typeof node !== 'object') return '—';
      const unknown = node.percentKnown === false || (node.placeholder === true && !(Array.isArray(node.children) && node.children.length));
      if (unknown) return '—';
      const v = Number(node.pct);
      return Number.isFinite(v) ? String(Math.round(v)) + '%' : '—';
    }
    /** Paid fallback view: real Host fields only; never guesses a route; fully defensive on missing models/fields. */
    function paidFallbackInfo(md, lang) {
      const t = makeT(lang);
      const m = (md && typeof md === 'object') ? md : {};
      const free = (m.free && typeof m.free === 'object') ? m.free : null;
      const raw = (m.paidFallback && typeof m.paidFallback === 'object' && !Array.isArray(m.paidFallback)) ? m.paidFallback
        : (free && free.paidFallback && typeof free.paidFallback === 'object' && !Array.isArray(free.paidFallback)) ? free.paidFallback : null;
      const allowed = Array.isArray(m.allowed) ? m.allowed.filter(x => x && typeof x === 'object' && typeof x.provider === 'string' && typeof x.model === 'string') : [];
      const modelsKnown = m.ok !== false && !m.error;
      const writable = m.writable !== false;
      const allowedKnown = m.allowedStatus === 'ok';
      const route = (raw && raw.route && typeof raw.route.provider === 'string' && typeof raw.route.model === 'string') ? { provider: raw.route.provider, model: raw.route.model } : null;
      return {
        md: m, raw, route, allowed, allowedKnown, modelsKnown, writable,
        available: !!(raw && raw.available === true),
        active: !!(raw && raw.active === true),
        corrupt: !!(raw && raw.state === 'corrupt'),
        state: raw && typeof raw.state === 'string' ? raw.state : null,
        sourceText: (raw && raw.source === 'user') ? t('paid.sourceUser')
          : (raw && raw.source === 'initial_lead_route') ? t('paid.sourceInitial') : '—',
        error: (raw && typeof raw.error === 'string') ? raw.error : (typeof m.error === 'string' ? m.error : null),
      };
    }
    function paidRoleOf(role, md, info) {
      const m = (md && typeof md === 'object') ? md : {};
      const free = (info && info.free && typeof info.free === 'object') ? info.free : ((m.free && typeof m.free === 'object') ? m.free : null);
      const mr = (m.roles && m.roles[role]) || null;
      const fr = (free && free.roles && free.roles[role]) || null;
      return !!((mr && (mr.paidFallback === true || mr.paid === true)) || (fr && (fr.paidFallback === true || fr.paid === true)));
    }
    function explain(key, children, lang) {
      return h('details', { 'data-prw-explain': String(key), style: { marginTop: '4px' } },
        h('summary', { style: { cursor: 'pointer', fontSize: FS.small, color: COL.brand } }, makeT(lang)('common.viewNotes')),
        h('div', { style: { marginTop: '4px', color: COL.muted, fontSize: FS.meta, lineHeight: 1.6, whiteSpace: 'pre-wrap' } }, children));
    }

    // ---------- pure renderers (used by the stateful component and directly by Node UI tests) ----------
    function toneBadge(text, color) { return h('span', { style: { ...chipStyle, color, borderColor: color } }, text); }
    function progressBar(pct, color) { return h('div', { style: { height: '6px', background: COL.layer2, borderRadius: '99px', overflow: 'hidden', marginTop: '3px' } }, h('div', { style: { height: '100%', width: Math.max(0, Math.min(100, pct)) + '%', background: color || COL.brand } })); }

    function renderConsentGate(m) {
      const t = makeT(m.lang);
      const mode = m.mode || consentMode(m.consent, m);
      const terms = (m.consent && Array.isArray(m.consent.terms)) ? m.consent.terms : [];
      if (mode === 'blocked') {
        return h('div', { 'data-prw-consent': 'blocked', role: 'alert', style: { ...boxStyle, borderColor: COL.error } },
          h('strong', null, t('gate.blockedTitle')),
          h('p', { style: { color: COL.muted } }, t('gate.blockedBody')),
          h('button', { type: 'button', style: smallBtn, onClick: m.onReopen }, t('gate.reopen')));
      }
      if (mode === 'unavailable') {
        return h('div', { 'data-prw-consent': 'unavailable', role: 'alert', style: { ...boxStyle, borderColor: COL.error } },
          h('strong', null, t('gate.unavailableTitle')),
          h('p', { style: { color: COL.muted } }, t('gate.unavailableBody')),
          m.error ? h('div', { style: { color: COL.error, fontSize: FS.body } }, m.error) : null,
          h('button', { type: 'button', style: smallBtn, onClick: m.onReload }, t('gate.retry')));
      }
      if (mode === 'loading') return h('div', { 'data-prw-consent': 'loading', style: { ...boxStyle, color: COL.muted } }, t('gate.loading'));
      return h('div', { 'data-prw-consent': 'gate', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'prw-consent-title', lang: m.lang === 'en' ? 'en' : 'zh-CN', style: { ...boxStyle, padding: '14px', borderColor: COL.brand } },
        h('div', { style: { color: COL.muted, fontSize: FS.meta, marginBottom: '4px' } }, t('gate.firstUse')),
        h('h2', { id: 'prw-consent-title', style: { margin: '0 0 6px', fontSize: FS.panel } }, t('gate.title')),
        h('details', { style: { margin: '0 0 8px' } }, h('summary', { style: { cursor: 'pointer', color: COL.muted, fontSize: FS.small } }, t('gate.moreTitle')), h('p', { style: { color: COL.muted, fontSize: FS.body, margin: '4px 0' } }, t('gate.intro'))),
        m.lang === 'en' ? h('details', { 'data-prw-gate-en-summary': 'true', style: { border: '1px solid ' + COL.border, borderRadius: '8px', padding: '6px 10px', marginBottom: '8px', background: COL.layer, fontSize: FS.body, lineHeight: 1.65 } },
          h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.small } }, t('gate.enSummaryLabel')),
          h('p', { style: { margin: '4px 0 5px' } }, t('disclaimer.p1')),
          h('p', { style: { margin: '0 0 5px', color: COL.warn } }, h('b', null, t('disclaimer.warnLabel')), t('disclaimer.warnText')),
          h('p', { style: { margin: '0 0 5px' } }, t('disclaimer.p3') + ' ' + t('disclaimer.p3b')),
          h('p', { style: { margin: '0 0 5px' } }, h('b', null, t('disclaimer.p4Label')), t('disclaimer.p4')),
          ['p6', 'p7', 'p8', 'p9', 'p10'].map((k) => h('p', { key: k, style: { margin: '0 0 5px', color: COL.muted } }, t('disclaimer.' + k))),
          h('p', { style: { margin: 0, color: COL.muted } }, t('disclaimer.p5'))) : null,
        h('div', { 'data-prw-terms': 'true', style: { maxHeight: '300px', overflow: 'auto', border: '1px solid ' + COL.border, borderRadius: '8px', padding: '8px 10px', background: COL.layer2, fontSize: FS.body, lineHeight: 1.7 } },
          terms.map((p, i) => h('p', { key: i, style: { margin: '0 0 8px' } }, safeText(p)))),
        m.lang === 'en' ? h('div', { 'data-prw-gate-terms-note': 'true', style: { color: COL.muted, fontSize: FS.meta, marginTop: '4px' } }, t('gate.termsRecorded')) : null,
        h('label', { style: { display: 'flex', gap: '6px', alignItems: 'flex-start', marginTop: '10px', fontSize: FS.body, cursor: 'pointer' } },
          h('input', { type: 'checkbox', role: 'checkbox', 'aria-label': t('gate.checkLabel'), checked: m.checked === true, disabled: m.accepting === true, onChange: (e) => m.onCheck(e.target.checked) }),
          h('span', null, t('gate.checkLabel'))),
        m.error ? h('div', { role: 'alert', style: { color: COL.error, fontSize: FS.body, marginTop: '6px' } }, m.error) : null,
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px', flexWrap: 'wrap' } },
          h('button', { type: 'button', style: smallBtn, disabled: m.accepting === true, onClick: m.onDecline }, t('gate.decline')),
          h('button', { type: 'button', style: { ...smallBtn, background: COL.brand, color: '#fff', borderColor: COL.brand, opacity: m.canAccept ? 1 : 0.45 }, disabled: !m.canAccept || m.accepting === true, onClick: m.onAccept }, m.accepting ? t('common.saving') : t('gate.accept'))));
    }

    function renderTaskRow(task, map, compact, lang) {
      const t = makeT(lang);
      const waitTarget = task.waitingFor !== undefined ? map[String(task.waitingFor)] : null;
      const waitId = waitTarget && waitTarget.id !== undefined ? waitTarget.id : task.waitingFor;
      const waitText = task.waitingFor !== undefined ? t('project.waitFor', { id: waitId }) : '';
      const waitTitle = waitTarget ? t('project.waitTitle', { id: waitTarget.id, title: waitTarget.title || '' }) : t('project.waitDepTitle');
      const unknownPct = !task || task.percentKnown === false || (task.placeholder === true && !(Array.isArray(task.children) && task.children.length));
      return h('div', { key: String(task.id), style: { padding: compact ? '4px 0' : '6px 0', borderTop: '1px solid ' + COL.border } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' } },
          h('span', { style: { ...chipStyle, fontWeight: 700 } }, task.status === 'done' ? '✓' : String(task.id)),
          h('span', { style: { fontWeight: 600, fontSize: FS.item, wordBreak: 'break-word' } }, task.title || t('project.taskDefault', { id: task.id })),
          waitText ? h('span', { title: waitTitle, style: { ...chipStyle, color: COL.warn, borderColor: COL.warn } }, waitText) : null,
          h('span', { 'data-task-status': task.status, style: { ...chipStyle, color: statusTone(task.status), borderColor: statusTone(task.status) } }, statusLabel(task.status, lang)), h('span', { 'data-task-percent': unknownPct ? 'unknown' : 'known', style: { marginLeft: 'auto', fontSize: FS.small, color: statusTone(task.status), fontWeight: 700 } }, unknownPct ? '—' : task.pct + '%')),
        task.step ? h('div', { style: { color: COL.muted, fontSize: FS.small, marginLeft: '2px', wordBreak: 'break-word' } }, task.step) : null,
        unknownPct ? null : h('div', { style: { marginLeft: '2px' } }, progressBar(task.pct, statusTone(task.status))));
    }

    function groupBrief(group) {
      if (group.brief) return group.brief;
      return (group.children || []).map(c => c.step || c.title).filter(Boolean).join('；').slice(0, 140);
    }

    function fmtClock(ms) { if (!ms) return '—'; const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function fmtLogTime(ts) { if (ts === null || ts === undefined || ts === '') return '—'; if (typeof ts === 'string' && /^\d{1,2}:\d{2}$/.test(ts)) return ts; const t = typeof ts === 'number' ? ts : Date.parse(ts); if (!Number.isFinite(t)) return '—'; const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
    function deriveRunRecords(logs, runtime, watchdogLog, lang) {
      const t = makeT(lang);
      const out = [];
      const mapType = (ty) => ({ watchdog: t('meta.selfCheck'), stage: t('meta.stage'), review: 'Review', decision: t('meta.decision'), issue: t('meta.decision'), wh: 'WH', task: t('meta.task'), project: t('meta.stage'), model: t('meta.model'), feedback: t('meta.feedback') }[ty] || safeText(ty) || t('meta.record'));
      // Every field that is later rendered as text must be a string: log entries are written by many roles and
      // may carry structured objects (e.g. a status/overview snapshot) in detail/summary/result. Never hand a raw object to React.
      const pickText = (v, fallback) => { if (typeof v === 'string') return v || fallback || ''; if (v === null || v === undefined) return fallback || ''; return safeText(v); };
      for (const e of Array.isArray(logs) ? logs : []) {
        if (!e || typeof e !== 'object') continue; const d = e.data && typeof e.data === 'object' ? e.data : null;
        if (d && d.kind === 'run-record') out.push({ ts: Date.parse(e.ts) || 0, time: fmtLogTime(e.ts), type: typeof d.runType === 'string' ? d.runType : (typeof d.category === 'string' ? d.category : mapType(e.type)), result: pickText(d.result, ''), summary: pickText(d.summary, pickText(e.message, '')), detail: pickText(d.detail, ''), files: Array.isArray(d.files) ? d.files.map(safeText).slice(0, 20) : [], actor: pickText(e.actor, ''), source: 'task' });
        else if (e.type === 'watchdog') out.push({ ts: Date.parse(e.ts) || 0, time: fmtLogTime(e.ts), type: t('meta.selfCheck'), result: pickText(d && d.result, ''), summary: pickText(e.message, ''), detail: '', files: [], actor: pickText(e.actor, ''), source: 'task' });
        else if (['stage', 'review', 'decision', 'issue', 'wh', 'model', 'feedback', 'task', 'project'].includes(e.type)) out.push({ ts: Date.parse(e.ts) || 0, time: fmtLogTime(e.ts), type: mapType(e.type), result: '', summary: pickText(e.message, ''), detail: e.evidence ? t('meta.evidence') + safeText(e.evidence) : '', files: e.evidence ? [safeText(e.evidence)] : [], actor: pickText(e.actor, ''), source: 'task' });
      }
      for (const w of Array.isArray(watchdogLog) ? watchdogLog : []) { if (!w || typeof w !== 'object') continue; out.push({ ts: Number(w.at) || 0, time: fmtClock(w.at), type: w.result === 'switch' ? t('meta.switch') : t('meta.selfCheck'), result: pickText(w.result, ''), summary: pickText(w.summary, ''), detail: pickText(w.detail, ''), files: w.taskId ? ['execution-plan.json'] : [], actor: t('actor.autoAdvance'), source: 'watchdog', taskId: w.taskId || null }); }
      if (runtime && typeof runtime === 'object' && runtime.lastError && runtime.lastError.at) {
        const r = runtime.lastError; const reason = pickText(r.reason, ''); const mapped = reason === 'stale' ? 'injected' : reason;
        if (!out.some(x => x.ts === r.at && x.result === mapped)) out.push({ ts: r.at, time: fmtClock(r.at), type: t('meta.selfCheck'), result: reason, summary: t('meta.watchdogAnomaly', { reason }) + (r.taskId ? t('meta.watchdogTask', { id: safeText(r.taskId) }) : ''), detail: '', files: [], actor: t('actor.autoAdvance'), source: 'runtime' });
      }
      const seen = new Set(); const dedup = [];
      for (const x of out.sort((a, b) => b.ts - a.ts)) { const k = [x.ts, x.type, x.result, x.summary, x.taskId || ''].join('|'); if (seen.has(k)) continue; seen.add(k); dedup.push(x); }
      return dedup.slice(0, 100);
    }
    const OC_META = { outputs: { labelKey: 'oc.label.outputs', icon: '✓', state: 'done' }, verified: { labelKey: 'oc.label.verified', icon: '✓', state: 'passed' }, unverified: { labelKey: 'oc.label.unverified', icon: '○', state: 'pending' }, boundaries: { labelKey: 'oc.label.boundaries', icon: '◆', state: 'info' } };
    const OC_LIMIT = 5;
    function ocShortTitle(raw, lang) { let t = String(raw === null || raw === undefined ? '' : raw).replace(/\s+/g, ' ').trim(); t = t.split(/[；;。\n]/)[0].trim(); t = t.replace(/^(已完成|已通过|已实现|已产出|已验证|Completed|Done|Verified)[：:]\s*/i, ''); if (t.length > 34) t = t.slice(0, 33) + '…'; return t || makeT(lang)('item.unnamed'); }
    function deriveOutputChecks(status, lang) {
      const t = makeT(lang);
      const s = status && typeof status === 'object' ? status : {};
      const structured = (s.outputChecks && Array.isArray(s.outputChecks.items)) ? s.outputChecks.items : ((s.checks && Array.isArray(s.checks.items)) ? s.checks.items : null);
      const items = [];
      const add = (group, title, extra) => { const m = OC_META[group]; if (!m) return; const state = (extra && extra.state) || m.state; items.push({ id: (extra && extra.id) || null, group, title: String(title || '').slice(0, 80), kind: (extra && extra.kind) || ocKind(title, group), state, icon: state === 'blocked' ? '⚠' : m.icon, at: (extra && extra.at) || null, detail: (extra && extra.detail) || '', source: 'structured' }); };
      function ocKind(text, group) { const v = String(text || ''); if (/测试|单测|通过/.test(v)) return 'oc.kind.测试'; if (/demo|演示|原型/i.test(v)) return 'oc.kind.演示'; if (/文档|README|说明/.test(v)) return 'oc.kind.文档'; if (/证据/.test(v)) return 'oc.kind.证据'; if (/上传|GitHub|issue/i.test(v)) return 'oc.kind.上传'; if (/看门狗|schedule/i.test(v)) return 'oc.kind.看门狗'; if (/边界|限制|不覆盖/.test(v)) return 'oc.kind.边界'; return group === 'outputs' ? 'oc.kind.产出' : group === 'verified' ? 'oc.kind.检查' : group === 'unverified' ? 'oc.kind.待验证' : 'oc.kind.边界'; }
      if (structured && structured.length) { for (const it of structured.slice(0, 400)) add(it && it.group, it && it.title, { id: it && it.id, kind: it && it.kind, state: it && it.state, at: it && it.at, detail: it && it.detail }); }
      if (!items.length) { for (const group of ['outputs', 'verified', 'unverified', 'boundaries']) { const arr = Array.isArray(s[group]) ? s[group] : []; for (const raw of arr) { if (raw === null || raw === undefined) continue; const text = String(raw); if (!text.trim()) continue; const state = group === 'unverified' && /BLOCKED/i.test(text) ? 'blocked' : OC_META[group].state; add(group, ocShortTitle(text, lang), { state, detail: text }); } } }
      const groups = ['outputs', 'verified', 'unverified', 'boundaries'].map(g => { const arr = items.filter(x => x.group === g); return { key: g, labelKey: OC_META[g].labelKey, items: arr, total: arr.length, shown: arr.slice(0, OC_LIMIT), hidden: Math.max(0, arr.length - OC_LIMIT) }; });
      return { source: structured && structured.length ? 'structured' : (items.length ? 'legacy' : 'empty'), counts: { outputs: groups[0].total, verified: groups[1].total, unverified: groups[2].total, boundaries: groups[3].total, total: items.length }, groups };
    }
    function renderOutputChecks(status, onMore, lang) {
      const t = makeT(lang);
      const d = deriveOutputChecks(status, lang);
      return h('details', { key: 'checks', 'data-prw-output-checks': 'true', style: boxStyle },
        h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.section } }, t('oc.title') + ' ', h('span', { 'data-prw-oc-counts': 'true', style: { color: COL.muted, fontWeight: 400, fontSize: FS.meta } }, t('oc.counts', { o: d.counts.outputs, v: d.counts.verified, u: d.counts.unverified }))),
        d.source === 'empty' ? h('div', { style: { color: COL.muted, marginTop: '4px', fontSize: FS.body } }, t('oc.empty')) : h('div', { style: { marginTop: '6px' } }, d.groups.filter(g => g.total > 0).map(g => h('div', { key: g.key, 'data-prw-oc-group': g.key, style: { marginBottom: '6px' } },
          h('div', { style: { fontWeight: 700, fontSize: FS.sub } }, t('oc.group', { label: t(g.labelKey), n: g.total })),
          g.shown.map((it, i) => h('div', { key: i, 'data-prw-oc-row': 'true', style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: FS.body, lineHeight: 1.6, flexWrap: 'wrap' } },
            h('span', { style: { width: '14px', textAlign: 'center', color: it.state === 'done' || it.state === 'passed' ? COL.success : it.state === 'pending' ? COL.warn : it.state === 'blocked' ? COL.error : COL.muted } }, it.icon),
            h('span', { style: { fontSize: FS.badge, border: '1px solid ' + COL.border, borderRadius: '5px', padding: '0 4px', color: COL.muted, whiteSpace: 'normal', overflowWrap: 'anywhere' } }, typeof it.kind === 'string' && it.kind.indexOf('oc.kind.') === 0 ? t(it.kind) : it.kind),
            h('span', { style: { flex: '1 1 120px', minWidth: 0, wordBreak: 'break-word', overflowWrap: 'anywhere' }, title: it.title }, it.title),
            h('span', { style: { color: COL.muted, fontSize: FS.micro, whiteSpace: 'nowrap' } }, it.at ? fmtLogTime(it.at) : '—'))),
          g.hidden > 0 ? h('div', { style: { marginLeft: '20px', fontSize: FS.meta, color: COL.muted } }, h('button', { type: 'button', 'data-prw-oc-more': g.key, style: { ...smallBtn, fontSize: FS.micro, padding: '1px 5px', whiteSpace: 'normal' }, onClick: () => { if (typeof onMore === 'function') onMore(); } }, t('oc.more', { n: g.hidden }))) : null))));
    }
    function renderProjectPage(m) {
      const lang = m.lang === 'en' ? 'en' : 'zh';
      const t = makeT(lang);
      const s = m.status;
      if (!s) return h('div', { style: { ...boxStyle, color: COL.muted } }, m.loading ? t('common.loading') : t('project.noData'));
      const dv = (() => { try { return displayViewOf(m, s); } catch { return { kind: 'none', items: [], blocks: [], planPercent: null, consistency: null, warnings: [], degraded: false, fromHost: false }; } })();
      const plan = s.plan && typeof s.plan === 'object' ? s.plan : null;
      const hasPlanTree = dv.kind === 'plan' || dv.kind === 'legacy-plan';
      const items = hasPlanTree ? safeDerivePlan(dv.items) : null; // derived execution tree, or null
      const treeItems = items && items.length ? items : null;
      const map = indexTasks(treeItems || []);
      const statusPctNum = Number(s.percent);
      const statusPctValid = Number.isFinite(statusPctNum);
      const planPercent = (dv.planPercent === null || dv.planPercent === undefined) ? null : dv.planPercent;
      const consistency = dv.consistency;
      const mismatch = !!(hasPlanTree && consistency && consistency.match === false && planPercent !== null);
      const pct = statusPctValid ? Math.max(0, Math.min(100, Math.round(statusPctNum))) : (planPercent !== null ? planPercent : 0);
      const warnings = Array.isArray(dv.warnings) ? dv.warnings : [];
      const warningTotal = (m && Array.isArray(m.warnings)) ? m.warnings.length : warnings.length;
      const prefs = m.prefs || DEFAULT_PREFS;
      const phaseOpen = m.phaseOpen || {};
      const groupOpen = m.groupOpen || {};
      const done = isDoneStatus(s);
      // reminders (in-app only) — never claim "项目已完成" while the plan detail is behind status
      const decisionsList = asTextList(s.needsDecision, false, lang);
      const blockersList = normalizeBlockers(s.blockers, lang);
      const riskItems = asTextList(s.risks, true, lang);
      // Stage label: Host status.stageLabel {zh,en} (single mapping source). Missing stageLabel -> original stage text.
      const stageDisp = stageTextOf(s, lang);
      const curDisp = readableStatusText(s.current, lang);
      const nextDisp = readableStatusText(s.next, lang);
      const planBehind = hasPlanTree && planPercent !== null && planPercent < 100;
      const reminders = [];
      if (prefs.remindDecide !== false && decisionsList.length) reminders.push(t('project.remindDecide', { n: decisionsList.length }));
      if (prefs.remindBlocked !== false && blockersList.length) reminders.push(t('project.remindBlocked', { n: blockersList.length }));
      if (prefs.remindDone !== false && (done || pct >= 100)) {
        if (planBehind) reminders.push(t('project.remindInconsistent', { pct, plan: planPercent }));
        else reminders.push(t('project.remindDone'));
      }
      const activeIdx = prefs.defaultExpand === 'none' ? -1 : activePhaseIndex(treeItems || []);
      const isPhaseOpen = (phase, idx) => phaseOpen[phase.id] !== undefined ? phaseOpen[phase.id] === true : idx === activeIdx;

      const parts = [];
      // header / hero
      parts.push(h('div', { key: 'hero', style: boxStyle },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' } }, h('strong', { style: { fontSize: FS.page, flex: '1 1 auto', wordBreak: 'break-word', minWidth: 0 } }, s.title || m.selected || t('project.defaultName')), h('span', { style: { fontWeight: 800, fontSize: FS.page } }, pct + '%')),
        s.goal ? h('details', { key: 'goal', 'data-prw-goal': 'true', style: { marginTop: '2px' } }, h('summary', { style: { cursor: 'pointer', fontSize: FS.small, color: COL.muted } }, t('project.goalTitle')), h('div', { style: { fontSize: FS.body, marginTop: '2px', wordBreak: 'break-word' } }, safeText(s.goal))) : null,
        progressBar(pct, COL.brand),
        h('div', { style: { color: COL.muted, fontSize: FS.small, marginTop: '5px', display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          h('span', { 'data-prw-friendly-stage': 'true', wordBreak: 'break-word' }, t('project.stagePrefix') + stageDisp.label), s.updated ? h('span', null, t('project.updatedPrefix') + safeText(s.updated)) : null),
        renderReadableRow(t('project.currentPrefix'), curDisp, 'current'),
        renderReadableRow(t('project.nextPrefix'), nextDisp, 'next'),
        reminders.length ? h('div', { style: { marginTop: '6px', fontSize: FS.small, color: COL.warn, wordBreak: 'break-word' } }, t('project.remindPrefix') + reminders.join(lang === 'en' ? '; ' : '；')) : null));
      // data-compat diagnostics (top-level Host warnings only; collapsed by default, plain text, capped)
      if (warnings.length) {
        const omitted = Math.max(0, warningTotal - warnings.length);
        parts.push(h('details', { key: 'warnings', 'data-prw-warnings': 'true', style: { ...boxStyle, borderColor: COL.warn } },
          h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.sub, color: COL.warn } }, t('project.warnTitle', { n: warningTotal }) + (dv.degraded ? t('project.warnDegraded') : '')),
          h('div', { style: { marginTop: '4px', fontSize: FS.small, lineHeight: 1.6, wordBreak: 'break-word' } },
            warnings.map((w, i) => h('div', { key: i }, diagText(w, lang, 'project.warnGeneric'))),
            omitted > 0 ? h('div', { style: { color: COL.muted } }, t('project.warnOmitted', { n: omitted })) : null)));
      }
      // approved plan card
      if (plan) {
        parts.push(h('div', { key: 'plan', style: boxStyle },
          h('div', { style: { color: COL.muted, fontSize: FS.sub, fontWeight: 700 } }, t('project.planTitle')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '2px' } },
            h('span', { style: { color: COL.muted, fontSize: FS.small } }, [plan.version ? safeText(plan.version) : '', plan.approvedAt ? t('project.approvedOn', { date: String(plan.approvedAt).slice(0, 10) }) : ''].filter(Boolean).join(' · ')),
            h('button', { type: 'button', style: { ...textBtn, marginLeft: 'auto', whiteSpace: 'normal', textAlign: 'left' }, 'aria-expanded': m.planOpen === true, onClick: m.onTogglePlan }, m.planOpen ? t('project.planCollapse') : t('project.planExpand'))),
          m.planOpen ? h('div', { style: { marginTop: '6px', fontSize: FS.body, borderTop: '1px solid ' + COL.border, paddingTop: '6px', wordBreak: 'break-word' } },
            plan.title ? h('div', { style: { fontWeight: 700, fontSize: FS.card, marginBottom: '2px', wordBreak: 'break-word' } }, safeText(plan.title)) : null,
            plan.goal ? h('p', { style: { fontSize: FS.body, margin: '4px 0', wordBreak: 'break-word' } }, safeText(plan.goal)) : null,
            (Array.isArray(plan.deliverables) && plan.deliverables.length) ? h('ul', { style: { margin: '4px 0', paddingLeft: '16px', fontSize: FS.body, wordBreak: 'break-word' } }, plan.deliverables.map((x, i) => h('li', { key: i }, safeText(x)))) : null,
            h('div', { style: { color: COL.muted, fontSize: FS.small, marginTop: '4px', lineHeight: 1.55 } },
              plan.deliverables ? t('project.deliverablesCount', { n: plan.deliverables.length }) : '', plan.doneCriteria ? t('project.doneCriteriaCount', { n: plan.doneCriteria.length }) : '', plan.version ? t('project.approvedVersion', { v: safeText(plan.version) }) : ''),
            [[t('project.inScope'), plan.inScope], [t('project.outOfScope'), plan.outOfScope], [t('project.acceptance'), plan.acceptance], [t('project.doneCriteria'), plan.doneCriteria]].map(([label, arr]) => (Array.isArray(arr) && arr.length) ? h('div', { key: label, style: { marginBottom: '4px' } }, h('b', null, label + '：'), arr.map(safeText).join('；')) : null),
            (plan.evidence && m.onEvidenceJump) ? h('button', { type: 'button', style: textBtn, onClick: () => m.onEvidenceJump(plan.evidence) }, t('project.evidenceJump')) : null) : null));
      }
      // work breakdown
      const wb = [];
      if (hasPlanTree && items && items.length) {
        items.forEach((phase, idx) => {
          if (phase.status === 'done' && prefs.showDonePhases === false) return;
          const open = isPhaseOpen(phase, idx);
          wb.push(h('div', { key: 'ph-' + phase.id, style: { marginBottom: '4px' } },
            h('button', { type: 'button', 'data-phase-toggle': String(phase.id), 'aria-expanded': open, onClick: () => m.onTogglePhase(phase.id), style: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', background: 'transparent', border: 'none', borderBottom: '1px solid ' + COL.border, padding: '6px 2px', color: COL.text, cursor: 'pointer', font: 'inherit', textAlign: 'left', flexWrap: 'wrap' } },
              h('span', null, open ? '▾' : '▸'), h('span', { style: { fontWeight: 700, fontSize: FS.card, flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word' } }, phase.title || t('project.phaseDefault', { id: phase.id })),
              h('span', { 'data-phase-percent': percentLabelOf(phase) === '—' ? 'unknown' : 'known', style: { fontSize: FS.small, color: statusTone(phase.status), fontWeight: 700, overflowWrap: 'anywhere' } }, statusLabel(phase.status, lang) + ' · ' + percentLabelOf(phase))),
            open ? h('div', { style: { paddingLeft: '6px' } }, (phase.children || []).map((node) => {
              if (node.type === 'group' || (Array.isArray(node.children) && node.children.length > 0)) {
                const expandable = node.mode !== 'serial';
                const gopen = expandable ? groupOpen[node.id] === true : true;
                const gb = groupBrief(node);
                return h('div', { key: 'g-' + node.id, style: { margin: '4px 0', border: '1px solid ' + COL.border, borderRadius: '8px' } },
                  h('button', { type: 'button', 'data-group-toggle': String(node.id), 'aria-expanded': expandable ? gopen : undefined, disabled: !expandable, onClick: () => expandable && m.onToggleGroup(node.id), style: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', background: 'transparent', border: 'none', padding: '6px 8px', color: COL.text, cursor: expandable ? 'pointer' : 'default', font: 'inherit', textAlign: 'left', flexWrap: 'wrap' } },
                    h('span', null, expandable ? (gopen ? '▾' : '▸') : ''), h('span', { style: { fontWeight: 700, fontSize: FS.sub, flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word' } }, node.title || t('project.groupDefault', { id: node.id })),
                    h('span', { style: { ...chipStyle, color: COL.brand, borderColor: COL.brand, whiteSpace: 'normal' } }, t('project.groupMeta', { mode: node.mode === 'serial' ? t('project.serial') : t('project.parallel'), n: (node.children || []).length })),
                    h('span', { style: { fontSize: FS.meta, color: COL.muted, fontWeight: 700 } }, percentLabelOf(node))),
                  gopen ? h('div', { style: { padding: '0 8px 6px 10px' } }, (node.children || []).map((task) => (task.children && task.children.length) ? null : renderTaskRow(task, map, prefs.compact, lang))) : null);
              }
              return renderTaskRow(node, map, prefs.compact, lang);
            })) : null));
        });
        if (dv.kind === 'legacy-plan') wb.push(h('div', { key: 'legacy-plan-note', style: { color: COL.muted, fontSize: FS.small, marginTop: '4px', wordBreak: 'break-word' } }, t('project.legacyPlanNote')));
      } else if (dv.kind === 'blocks' && Array.isArray(dv.blocks) && dv.blocks.length) {
        wb.push(h('table', { key: 'legacy', style: { width: '100%', borderCollapse: 'collapse', fontSize: FS.body, tableLayout: 'fixed' } },
          h('tbody', null, dv.blocks.map((b, i) => {
            const raw = (b && typeof b === 'object') ? b : { title: String(b) };
            const bid = (raw.id !== undefined && raw.id !== null && String(raw.id)) ? String(raw.id) : ('legacy-' + (i + 1));
            const btitle = (typeof raw.title === 'string' && raw.title.trim()) ? raw.title.trim() : (raw.legacyText === true ? '' : bid);
            const bstate = (typeof raw.state === 'string' && raw.state.trim()) ? raw.state.trim() : 'unknown';
            const bpct = Number(raw.percent);
            const extra = [raw.owner ? t('project.owner', { name: safeText(raw.owner) }) : '', (typeof raw.note === 'string' && raw.note.trim()) ? raw.note.trim() : ''].filter(Boolean).join(' · ');
            const cell = { style: { padding: '2px 4px', borderTop: '1px solid ' + COL.border, verticalAlign: 'top', wordBreak: 'break-word' } };
            return h('tr', { key: bid + '-' + i },
              h('td', cell, btitle || bid),
              h('td', cell, friendlyBlockState(bstate, lang)),
              h('td', cell, Number.isFinite(bpct) ? String(bpct) + '%' : '—'),
              extra ? h('td', cell, extra) : null);
          }))));
        wb.push(h('div', { key: 'legacy-note', style: { color: COL.muted, fontSize: FS.small, marginTop: '4px', wordBreak: 'break-word' } }, t('project.legacyBlocksNote')));
      } else {
        wb.push(h('div', { key: 'none', 'data-prw-status-overview': 'true', style: { color: COL.muted, fontSize: FS.body, lineHeight: 1.65, wordBreak: 'break-word' } },
          h('div', { style: { color: COL.text, fontSize: FS.body, marginBottom: '3px' } }, t('project.overviewTitle')),
          h('div', { 'data-prw-friendly-stage': 'true' }, t('project.stagePrefix') + stageDisp.label),
          h('div', null, t('project.totalReported', { pct })),
          renderReadableRow(t('project.currentPrefix'), curDisp, 'current-overview'),
          renderReadableRow(t('project.nextPrefix'), nextDisp, 'next-overview'),
          s.updated ? h('div', null, t('project.updatedPrefix') + safeText(s.updated)) : null));
      }
      parts.push(h('div', { key: 'tree', style: boxStyle },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' } },
          h('b', { style: { fontSize: FS.section, marginRight: 'auto' } }, t('project.workTitle')),
          dv.kind === 'legacy-plan' ? h('span', { 'data-prw-plan-badge': 'legacy', style: { ...chipStyle, color: COL.warn, borderColor: COL.warn, whiteSpace: 'normal' } }, t('project.legacyBadge')) : null,
          (dv.kind === 'plan' && planPercent !== null) ? h('span', { 'data-prw-plan-badge': 'plan', style: { ...chipStyle, color: COL.brand, borderColor: COL.brand, whiteSpace: 'normal' } }, t('project.planPercentBadge', { pct: fmtNum(planPercent) })) : null,
          dv.kind === 'blocks' ? h('span', { 'data-prw-plan-badge': 'blocks', style: { ...chipStyle, color: COL.warn, borderColor: COL.warn, whiteSpace: 'normal' } }, t('project.blocksBadge')) : null),
        mismatch ? h('div', { 'data-prw-consistency-warning': 'true', role: 'status', style: { color: COL.warn, fontSize: FS.small, lineHeight: 1.55, margin: '2px 0 4px', wordBreak: 'break-word' } },
          h('div', null, t('project.mismatchLine', { plan: fmtNum(planPercent), diff: fmtNum(consistency && consistency.diff !== undefined && consistency.diff !== null ? Math.abs(Number(consistency.diff)) : Math.abs(pct - planPercent)) })),
          explain('mismatch', h('div', null, t('project.mismatchNote', { pct })), lang)) : null,
        h('div', { 'data-prw-tree': 'true' }, wb)));
      // outputs & checks (grouped short rows; detail stays in backstage/run log)
      parts.push(renderOutputChecks(s, m.onOpenRunLog, lang));
      // needs attention
      const needs = riskItems.length || decisionsList.length || blockersList.length || nextDisp;
      if (needs) {
        parts.push(h('div', { key: 'warn', style: { ...boxStyle, borderColor: COL.warn } },
          h('div', { style: { fontWeight: 700, fontSize: FS.section } }, t('project.attention')),
          blockersList.map((b, i) => h('div', { key: 'b' + i, 'data-prw-blocker': 'true', style: { color: COL.warn, fontSize: FS.body, marginTop: '3px', wordBreak: 'break-word' } },
            h('div', null, t('project.blockerPrefix') + b.main))),
          decisionsList.map((d, i) => h('div', { key: 'd' + i, style: { fontSize: FS.body, marginTop: '3px', wordBreak: 'break-word' } }, t('project.decisionPrefix') + d)),
          riskItems.map((r, i) => h('div', { key: 'r' + i, style: { fontSize: FS.body, marginTop: '3px', wordBreak: 'break-word' } }, t('project.riskPrefix') + r.text, (r.evidence && m.onEvidenceJump) ? h('button', { type: 'button', style: { ...textBtn, marginLeft: '6px', whiteSpace: 'normal' }, onClick: () => m.onEvidenceJump(r.evidence) }, t('project.riskEvidence')) : null)),
          renderReadableRow(t('project.nextPrefix'), nextDisp, 'next-attention')));
      }
      return h('div', { 'data-prw-page': 'project' }, parts);
    }

    function renderEvidencePage(m) {
      const lang = m.lang === 'en' ? 'en' : 'zh';
      const t = makeT(lang);
      const ev = m.evidence;
      const ui = m.ui || {};
      const summaryOpen = ui.evSummaryOpen || {};
      const linksOpen = ui.evLinksOpen || {};
      const head = [h('div', { key: 'top', style: { marginBottom: '6px' } }, h('strong', { style: { fontSize: FS.page } }, t('ev.title')))];
      if (m.evidenceError) return h('div', { 'data-prw-page': 'evidence' }, head, h('div', { role: 'alert', style: { ...boxStyle, borderColor: COL.error, color: COL.error, wordBreak: 'break-word' } }, t('ev.unavailable', { err: safeText(m.evidenceError) })));
      if (!ev) return h('div', { 'data-prw-page': 'evidence' }, head, h('div', { style: { ...boxStyle, color: COL.muted } }, m.loading ? t('common.loading') : t('ev.empty')));
      const out = [...head];
      const notes = [];
      if (ev.manifest && ev.manifest.status === 'invalid') notes.push(t('ev.manifestInvalid'));
      else if (ev.manifest && ev.manifest.status === 'missing') notes.push(t('ev.manifestMissing'));
      if (ev.summaries && ev.summaries.status === 'invalid') notes.push(t('ev.summariesInvalid'));
      if (notes.length) out.push(h('div', { key: 'notes', style: { ...boxStyle, fontSize: FS.small, color: COL.warn, wordBreak: 'break-word' } }, notes.join(' ')));
      const items = Array.isArray(ev.items) ? ev.items : [];
      if (!items.length) out.push(h('div', { key: 'empty', style: { ...boxStyle, color: COL.muted, wordBreak: 'break-word' } }, t('ev.emptyNote')));
      items.forEach((it) => {
        const hasSummary = Boolean(it.summary && String(it.summary).trim());
        const sOpen = hasSummary && summaryOpen[it.key] === true;
        const lOpen = linksOpen[it.key] === true;
        const stTone = it.state === 'present' || it.state === 'unverified' ? COL.success : (it.state === 'withdrawn' || it.state === 'blocked' ? COL.error : COL.warn);
        const stateText = ({ present: 'ev.state.present', missing: 'ev.state.missing', unreadable: 'ev.state.unreadable', blocked: 'ev.state.blocked', withdrawn: 'ev.state.withdrawn', unverified: 'ev.state.unverified' })[it.state] ? t(({ present: 'ev.state.present', missing: 'ev.state.missing', unreadable: 'ev.state.unreadable', blocked: 'ev.state.blocked', withdrawn: 'ev.state.withdrawn', unverified: 'ev.state.unverified' })[it.state]) : safeText(it.state);
        const idIssueText = it.idIssue === 'id_location_mismatch' ? t('ev.idMismatch') : (it.idIssue ? t('ev.idMissing') : '');
        const withdrawnText = it.withdrawn ? t('ev.withdrawnPrefix') + (it.withdrawn.at ? ' · ' + String(it.withdrawn.at).slice(0, 10) : '') + (it.withdrawn.reason ? ' · ' + diagText(it.withdrawn.reason, lang, 'common.diagGeneric') : '') : '';
        const invalidRefText = it.invalidRef ? (it.invalidRef.reason ? diagText(it.invalidRef.reason, lang, 'common.diagGeneric') : t('ev.invalidRef')) : '';
        const titleBtn = h('button', { type: 'button', 'data-ev-title': it.key, 'aria-expanded': hasSummary ? sOpen : lOpen, onClick: () => hasSummary ? m.onToggleEvidenceSummary(it.key, it) : m.onToggleEvidenceLinks(it.key), style: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', background: 'transparent', border: 'none', padding: '7px 8px', color: COL.text, cursor: 'pointer', font: 'inherit', textAlign: 'left', flexWrap: 'wrap' } },
          h('span', { style: { color: COL.muted, fontSize: FS.meta } }, it.kind === 'url' ? '↗' : it.kind === 'invalid' ? '—' : '▤'), h('span', { style: { fontWeight: 600, fontSize: FS.sub, flex: '1 1 120px', minWidth: 0, wordBreak: 'break-word' } }, it.title || it.label || it.key),
          toneBadge(stateText, stTone), h('span', { style: { color: COL.muted } }, hasSummary ? '›' : '↗'));
        const body = [];
        if (sOpen) {
          body.push(h('div', { 'data-ev-summary': it.key, style: { padding: '0 10px 6px 24px', fontSize: FS.body, lineHeight: 1.6, wordBreak: 'break-word' } },
            h('p', { style: { margin: '0 0 4px' } }, safeText(it.summary)),
            h('div', { style: { color: COL.muted, fontSize: FS.meta, display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } },
              toneBadge((it.summaryRefs && it.summaryRefs.length) ? t('ev.fromSummary') : t('ev.explicit'), COL.brand), toneBadge(stateText, stTone),
              h('span', null, (it.kind === 'url' ? t('ev.kind.url') : t('ev.kind.file')) + (it.category ? ' · ' + safeText(it.category) : '')),
              it.registeredAt ? h('span', null, t('ev.registered', { date: String(it.registeredAt).slice(0, 10) })) : null),
            it.manifestNote ? h('div', { style: { color: COL.warn, fontSize: FS.small, wordBreak: 'break-word' } }, diagText(it.manifestNote, lang, 'common.diagGeneric')) : null,
            it.idIssue ? h('div', { style: { color: COL.warn, fontSize: FS.small, wordBreak: 'break-word' } }, idIssueText) : null,
            it.withdrawn ? h('div', { style: { color: COL.error, fontSize: FS.small, wordBreak: 'break-word' } }, withdrawnText) : null,
            it.invalidRef ? h('div', { style: { color: COL.error, fontSize: FS.small, wordBreak: 'break-word' } }, invalidRefText) : null,
            h('button', { type: 'button', 'data-ev-links-toggle': it.key, 'aria-expanded': lOpen, style: { ...textBtn, fontSize: FS.small, marginTop: '4px', whiteSpace: 'normal' }, onClick: () => m.onToggleEvidenceLinks(it.key) }, lOpen ? t('ev.less') : t('ev.more'))));
        }
        if (lOpen) {
          body.push(h('div', { 'data-ev-links': it.key, style: { padding: '0 10px 8px 24px' } }, renderEvidenceLink(it, m)));
          if (!sOpen) {
            const linkNotes = [];
            if (it.manifestNote) linkNotes.push(diagText(it.manifestNote, lang, 'common.diagGeneric'));
            if (it.idIssue) linkNotes.push(idIssueText);
            if (it.withdrawn) linkNotes.push(withdrawnText);
            if (it.invalidRef) linkNotes.push(invalidRefText);
            if (linkNotes.length) body.push(h('div', { style: { padding: '0 10px 8px 24px', fontSize: FS.small, color: COL.warn, wordBreak: 'break-word' } }, linkNotes.join(' · ')));
          }
        }
        out.push(h('article', { key: it.key, 'data-evi': it.key, style: { border: '1px solid ' + COL.border, borderRadius: '8px', margin: '5px 0', background: COL.layer } }, titleBtn, body));
      });
      out.push(h('details', { key: 'evnotes', 'data-prw-ev-notes': 'true', style: boxStyle }, h('summary', { style: { cursor: 'pointer', fontSize: FS.small, color: COL.muted } }, t('ev.notesTitle')),
        h('div', { style: { color: COL.muted, fontSize: FS.meta, marginTop: '4px', lineHeight: 1.5, wordBreak: 'break-word' } }, h('div', null, t('ev.footText')), h('div', { style: { marginTop: '3px' } }, t('ev.privacyText')))));
      return h('div', { 'data-prw-page': 'evidence' }, out);
    }

    function renderEvidenceLink(it, m) {
      const lang = m && m.lang === 'en' ? 'en' : 'zh';
      const t = makeT(lang);
      if (it.kind === 'url') {
        if (it.state === 'withdrawn' || it.openable === false) return h('span', { style: { color: COL.muted, fontSize: FS.small, wordBreak: 'break-all' } }, '↗ ' + safeText(it.label || it.displayUrl || t('ev.urlFallback')) + t('ev.urlRemoved'));
        return h('a', { href: it.url, target: '_blank', rel: 'noopener noreferrer', 'data-ev-link': 'url', style: { color: COL.brand, fontSize: FS.small, wordBreak: 'break-all' } }, '↗ ' + safeText(it.label || t('ev.urlFallback')) + ' · ' + safeText(it.displayUrl || ''));
      }
      if (it.invalidRef) return h('span', { style: { color: COL.muted, fontSize: FS.small, wordBreak: 'break-word' } }, '▤ ' + safeText(it.label || t('ev.refFallback')) + ' · ' + (it.invalidRef.reason ? diagText(it.invalidRef.reason, lang, 'common.diagGeneric') : t('ev.noDirect')));
      const reason = it.state === 'present' ? '' : (it.stateReason ? diagText(it.stateReason, lang, 'common.diagGeneric') : ({ missing: 'ev.reason.missing', unreadable: 'ev.reason.unreadable', blocked: 'ev.reason.blocked', withdrawn: 'ev.reason.withdrawn' })[it.state] ? t(({ missing: 'ev.reason.missing', unreadable: 'ev.reason.unreadable', blocked: 'ev.reason.blocked', withdrawn: 'ev.reason.withdrawn' })[it.state]) : t('ev.reason.cannotOpen'));
      const label = it.label || it.title || (it.path || '').split('/').pop() || t('ev.sourceFallback');
      if (!it.openable || it.state !== 'present') return h('span', { 'data-ev-link': 'disabled', style: { color: COL.muted, fontSize: FS.small, wordBreak: 'break-word' } }, '▤ ' + safeText(label) + ' · ' + reason + (it.path ? '（' + safeText(it.path) + '）' : ''));
      return h('button', { type: 'button', 'data-ev-link': 'local', 'data-ev-open': it.key, onClick: () => m.onRequestOpen(it), style: { ...textBtn, fontSize: FS.small, wordWrap: 'break-word', overflowWrap: 'anywhere' } }, '▤ ' + safeText(label) + ' · ' + safeText(it.path || '') + (it.line ? ':' + it.line : '') + t('ev.openLocal'));
    }

    function renderConfirmGate(m) {
      const t = makeT(m.lang);
      const it = m.item;
      if (!it) return null;
      return h('div', { role: 'dialog', 'aria-modal': 'true', lang: m.lang === 'en' ? 'en' : 'zh-CN', 'data-prw-confirm': 'local', style: { ...boxStyle, borderColor: COL.warn, padding: '12px' } },
        h('strong', { style: { fontSize: FS.sub } }, t('confirm.title')),
        h('p', { style: { fontSize: FS.small, lineHeight: 1.65, color: COL.warn, margin: '4px 0', wordBreak: 'break-word' } }, t('confirm.short')),
        h('details', { style: { margin: '4px 0' } }, h('summary', { style: { cursor: 'pointer', fontSize: FS.small, color: COL.brand } }, t('common.notesTitle')),
          h('p', { style: { fontSize: FS.small, lineHeight: 1.65, color: COL.muted, margin: '4px 0', wordBreak: 'break-word' } }, t('confirm.p1')),
          h('p', { style: { fontSize: FS.small, lineHeight: 1.65, color: COL.warn, margin: '4px 0', wordBreak: 'break-word' } }, t('confirm.p2')),
          h('p', { style: { fontSize: FS.meta, color: COL.muted, margin: '4px 0', wordBreak: 'break-word' } }, t('confirm.p3') + safeText(it.title || it.label || '') + (it.path ? '（' + safeText(it.path) + (it.line ? ':' + it.line : '') + '）' : ''))),
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '6px' } },
          h('button', { type: 'button', style: smallBtn, onClick: m.onCancel }, t('common.cancel')),
          h('button', { type: 'button', style: { ...smallBtn, background: COL.warn, borderColor: COL.warn, color: '#1a1a1a', whiteSpace: 'normal', textAlign: 'left' }, onClick: m.onConfirm, 'data-prw-confirm-open': 'true' }, t('confirm.open'))));
    }

    function prefToggle(name, key, checked, prefs, onChange, note, lang) { const t = makeT(lang); return h('label', { key: key, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: FS.item, cursor: 'pointer', flexWrap: 'wrap' } }, h('input', { type: 'checkbox', 'data-pref': key, checked: checked === true, onChange: (e) => onChange(key, e.target.checked) }), h('span', { style: { flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word' } }, name), h('span', { style: { color: COL.muted, fontSize: FS.small } }, checked ? t('common.on') : t('common.off')), h('span', { style: { ...chipStyle, color: COL.success, borderColor: COL.success, whiteSpace: 'normal' } }, note || t('pref.availableLocal'))); }
    function prefSelect(name, key, value, options, onChange) { return h('label', { key: key, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: FS.item } }, h('span', { style: { flex: '1 1 auto' } }, name), h('select', { 'data-pref': key, value: value, onChange: (e) => onChange(key, e.target.value), style: { ...inputStyle, width: 'auto', flex: '0 1 auto' } }, options.map(o => h('option', { key: o[0], value: o[0] }, o[1])))); }

    // ---------- P2 free PRW view helpers (pure; only real Host fields, never demo data) ----------
    const FREE_KICKER_FALLBACK = '免费优先（仅 PRW 新派发子代理，本次运行；开启时验证 / 降级时每 300s 快检）';
    const FREE_STATES = ['OFF', 'DETECTING_FULL', 'FREE_SILENT', 'DEGRADED_FAST_WATCH', 'VERIFYING_RECOVERY'];
    const FREE_ROLE_NAMES = ['PM', 'Review', 'WH'];
    // Error code -> dictionary key (resolved per current UI language).
    const FREE_ACTION_ERRORS = {
      free_no_revalidate_target: 'err.freeNoTarget',
      free_prw_not_enabled: 'err.freeNotEnabled',
      free_verify_in_progress: 'err.freeVerifyBusy',
      model_not_allowed: 'err.modelNotAllowed',
    };
    // Honest free-PRW notes: dictionary keys (real Host fields; the list is rendered through t()).
    const FREE_HONEST_NOTES = ['set.freeNote1', 'set.freeNote2', 'set.freeNote3', 'set.freeNote4', 'set.freeNote5', 'set.freeNote6', 'set.freeNote7'];
    function fmtRoute(r) { return (r && r.provider && r.model) ? (r.provider + ' / ' + r.model) : ''; }
    /** Free view known/available? Only md.free's own enabled/state drive the switch; status.freePrw never does. */
    function freePrwInfo(md) {
      const m = (md && typeof md === 'object') ? md : {};
      const free = (m.free && typeof m.free === 'object') ? m.free : null;
      const known = !!free && typeof free.enabled === 'boolean' && FREE_STATES.includes(free.state);
      const unavailable = m.ok === false || !!m.error || !known;
      const enabled = !unavailable && free.enabled === true;
      const state = unavailable ? 'UNAVAILABLE' : (enabled ? free.state : 'OFF');
      const writable = !unavailable && m.writable !== false;
      return { m, free: free || {}, unavailable, enabled, state, writable };
    }
    function freeSwitchText(info, lang) {
      const t = makeT(lang);
      if (info.unavailable) return t('set.freeStateUnavailable');
      if (info.enabled) return ({ DETECTING_FULL: 'set.freeStateDetecting', FREE_SILENT: 'set.freeStateSilent', DEGRADED_FAST_WATCH: 'set.freeStateDegraded', VERIFYING_RECOVERY: 'set.freeStateVerifying' })[info.state] ? t(({ DETECTING_FULL: 'set.freeStateDetecting', FREE_SILENT: 'set.freeStateSilent', DEGRADED_FAST_WATCH: 'set.freeStateDegraded', VERIFYING_RECOVERY: 'set.freeStateVerifying' })[info.state]) : t('set.freeStateOn');
      return info.free && info.free.lastError ? t('set.freeStateFailed') : t('set.freeStateOff');
    }
    function freeBannerText(info, lang) {
      const t = makeT(lang);
      const f = info.free || {};
      const paidFb = (f.paidFallback && typeof f.paidFallback === 'object') ? f.paidFallback
        : ((info.m && info.m.paidFallback && typeof info.m.paidFallback === 'object') ? info.m.paidFallback : null);
      const paidActive = !!(paidFb && paidFb.active === true);
      const paidSuffix = (paidActive && (info.state === 'DETECTING_FULL' || info.state === 'VERIFYING_RECOVERY' || info.state === 'DEGRADED_FAST_WATCH')) ? t('set.freePaidSuffix') : '';
      if (info.unavailable) return t('set.freeSpotUnavailable');
      if (info.enabled) {
        if (info.state === 'DETECTING_FULL') return t('set.freeBannerDetecting') + paidSuffix;
        if (info.state === 'FREE_SILENT') return t('set.freeBannerSilent') + (f.verifiedAt ? t('set.freeVerifiedAt', { time: fmtClock(f.verifiedAt) }) : '');
        if (info.state === 'DEGRADED_FAST_WATCH') return t('set.freeBannerDegraded') + (f.nextCheckAt ? t('set.freeNextCheck', { time: fmtClock(f.nextCheckAt) }) : '') + paidSuffix;
        if (info.state === 'VERIFYING_RECOVERY') {
          const pv = f.pendingVerify || {};
          const targets = (Array.isArray(pv.roles) && pv.roles.length) ? pv.roles : (pv.role ? [pv.role] : []);
          return t('set.freeBannerVerifying') + (targets.length ? t('set.freeTargets', { targets: targets.join(lang === 'en' ? ', ' : '、') }) : '') + paidSuffix;
        }
      }
      if (f.lastError) return t('set.freeBannerFailed');
      return t('set.freeBannerOff');
    }
    function freeRoleInfo(info, role, lang) {
      const t = makeT(lang);
      const f = info.free || {}, m = info.m || {};
      const fr = (f.roles && f.roles[role]) || null;
      const mr = (m.roles && m.roles[role]) || {};
      const paidRole = paidRoleOf(role, m, info);
      const pin = (fr && fr.pin) || mr.pin || null;
      const verified = fr ? fr.verified === true : mr.verified === true;
      const effective = (fr && fr.effective) || mr.effective || (pin ? { provider: pin.provider, model: pin.model } : null);
      const observed = (fr && Array.isArray(fr.observed)) ? fr.observed : (Array.isArray(mr.observed) ? mr.observed : []);
      const allowed = Array.isArray(m.allowed) ? m.allowed : [];
      const pinListed = !!pin && allowed.some(x => x && x.provider === pin.provider && x.model === pin.model);
      const pinUnavailable = !!pin && (mr.state === 'unavailable' || (m.allowedStatus === 'ok' && !pinListed));
      let text, chip, tone;
      if (info.unavailable) { text = pin ? fmtRoute(pin) : t('set.freeRoleUnavailable'); chip = t('set.freeRoleUnavailableChip'); tone = 'bad'; }
      else if (pin) {
        text = fmtRoute(pin);
        if (pinUnavailable) { chip = t('set.freeRolePinNotListed'); tone = 'bad'; }
        else if (verified) { chip = t('set.freeRoleVerifiedPin'); tone = 'ok'; }
        else if (info.enabled) {
          const fail = (f.manualVerifyFailures && f.manualVerifyFailures[role]) ? String(f.manualVerifyFailures[role]) : '';
          chip = t('set.freeRoleManualUnverified', { fail: fail ? t('set.freeRoleManualFailPrefix', { code: fail }) : '' });
          tone = 'bad';
        }
        else { chip = t('set.freeRoleManualMayCharge'); tone = 'muted'; }
      } else if (!info.enabled) { text = t('set.freeRoleDefault'); chip = t('set.freeRoleDefaultChip'); tone = 'muted'; }
      else if (effective && verified) { text = fmtRoute(effective); chip = t('set.freeRoleAutoVerified'); tone = 'ok'; }
      else if (paidRole) { text = fmtRoute(effective) || t('set.freeRolePaidFallbackRoute'); chip = t('set.freeRolePaidFallbackChip'); tone = 'bad'; }
      else if (info.state === 'DETECTING_FULL') { text = t('set.freeRoleDetectingText'); chip = t('set.freeRoleDetectingChip'); tone = 'bad'; }
      else if (info.state === 'VERIFYING_RECOVERY') { text = t('set.freeRoleVerifyingText'); chip = t('set.freeRoleVerifyingChip'); tone = 'bad'; }
      else if (info.state === 'DEGRADED_FAST_WATCH') { text = t('set.freeRoleNoRouteText'); chip = t('set.freeRoleNoRouteChip'); tone = 'bad'; }
      else { text = t('set.freeRoleDefault'); chip = t('set.freeRoleDefaultChip'); tone = 'muted'; }
      const observedText = observed.length ? t('set.observedPrefix', { routes: observed.map(o => (o && o.provider && o.model) ? (o.provider + ' / ' + o.model) : '').filter(Boolean).join(lang === 'en' ? ', ' : '、') }) : '';
      return { pin, verified, effective, text, chip, tone, observedText, pinUnavailable };
    }

    function renderPaidFallbackPanel(m, md, paid, lang) {
      const t = makeT(lang);
      const raw = paid && paid.raw ? paid.raw : null;
      const allowed = (paid && Array.isArray(paid.allowed)) ? paid.allowed : [];
      const canEdit = paid && paid.modelsKnown === true && paid.writable === true && m.saving !== true;
      const allowedKnown = !!(paid && paid.allowedKnown === true);
      const currentRoute = (paid && paid.route) ? paid.route : null;
      const draft = (typeof m.paidDraft === 'string') ? m.paidDraft : '';
      const selectedValue = draft || (currentRoute ? JSON.stringify(currentRoute) : '');
      const opts = [h('option', { key: 'placeholder', value: '' }, allowed.length ? t('paid.placeholder') : t('paid.noModels'))];
      allowed.forEach((x, i) => opts.push(h('option', { key: 'a' + i, value: JSON.stringify({ provider: x.provider, model: x.model }) }, x.provider + ' / ' + x.model)));
      if (currentRoute && !allowed.some(x => x && x.provider === currentRoute.provider && x.model === currentRoute.model)) opts.push(h('option', { key: 'current', value: JSON.stringify(currentRoute) }, currentRoute.provider + ' / ' + currentRoute.model + t('paid.routeNotListed')));
      let picked = null; if (selectedValue) { try { const r = JSON.parse(selectedValue); if (r && typeof r.provider === 'string' && typeof r.model === 'string') picked = r; } catch { picked = null; } }
      const pickedListed = !!picked && allowed.some(x => x && x.provider === picked.provider && x.model === picked.model);
      const canSave = canEdit && allowedKnown && allowed.length > 0 && pickedListed;
      let stateText;
      if (!paid || paid.modelsKnown === false) stateText = t('paid.stateUnavailable');
      else if (!raw) stateText = t('paid.stateUnknown');
      else if (raw.active === true) stateText = t('paid.stateActive');
      else if (raw.state === 'corrupt') stateText = t('paid.stateCorrupt');
      else if (raw.state === 'error') stateText = t('paid.stateError');
      else if (raw.state === 'missing') stateText = t('paid.stateMissing');
      else if (raw.available === true) stateText = t('paid.stateReady');
      else stateText = t('paid.stateNotListed');
      const warnNodes = [];
      if (!paid || paid.modelsKnown === false) warnNodes.push(t('paid.warnReadFailed', { err: safeText((paid && paid.error) || (md && md.error) || t('common.unknownError')) }));
      else if (!raw) warnNodes.push(t('paid.warnNotReturned'));
      if (raw && raw.state === 'ready' && raw.available !== true) warnNodes.push(t('paid.warnNotListed'));
      if (raw && raw.state === 'corrupt' && raw.error) warnNodes.push(t('paid.warnCorrupt', { err: safeText(raw.error) }));
      if (raw && raw.state === 'error' && raw.error) warnNodes.push(t('paid.warnError', { err: safeText(raw.error) }));
      if (raw && raw.reason && typeof raw.reason === 'object' && raw.reason.message) warnNodes.push(t('paid.warnReason', { msg: safeText(raw.reason.message) }));
      if (raw && raw.lastFailure && typeof raw.lastFailure === 'object') warnNodes.push(t('paid.warnLastFail', { detail: [raw.lastFailure.role, raw.lastFailure.model, (raw.lastFailure.errorClass || raw.lastFailure.message)].filter(Boolean).map(safeText).join(' · ') }));
      return h('div', { 'data-prw-paid-fallback': 'true', style: { border: '1px dashed ' + COL.border, borderRadius: '9px', padding: '8px', margin: '6px 0', background: COL.layer2 } },
        h('div', { style: { fontWeight: 700, fontSize: FS.card, margin: '5px 0' } }, t('set.paid')),
        h('div', { 'data-prw-paid-state': 'true', style: { fontSize: FS.small, lineHeight: 1.55, color: (raw && raw.active === true) ? COL.warn : COL.muted, wordBreak: 'break-word' } }, stateText),
        (raw && raw.label) ? h('div', { 'data-prw-paid-label': 'true', style: { color: COL.muted, fontSize: FS.micro, marginTop: '1px', wordBreak: 'break-word' } }, safeText(raw.label)) : null,
        h('div', { 'data-prw-paid-route': 'true', style: { fontSize: FS.small, marginTop: '2px', wordBreak: 'break-word' } }, t('paid.current', { route: currentRoute ? (currentRoute.provider + ' / ' + currentRoute.model) : '—' })),
        h('div', { 'data-prw-paid-source': 'true', style: { color: COL.muted, fontSize: FS.meta, wordBreak: 'break-word' } }, t('paid.source', { source: (paid && paid.sourceText) || '—' })),
        warnNodes.length ? h('div', { 'data-prw-paid-warn': 'true', style: { color: COL.warn, fontSize: FS.meta, lineHeight: 1.55, marginTop: '3px', wordBreak: 'break-word' } }, warnNodes.map((w, i) => h('div', { key: i }, w))) : null,
        h('div', { style: { color: COL.muted, fontSize: FS.meta, lineHeight: 1.55, marginTop: '3px', wordBreak: 'break-word' } }, t('paid.rules1')),
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginTop: '5px' } },
          h('label', { htmlFor: 'prw-paid-fallback', style: { fontSize: FS.meta, color: COL.muted, fontWeight: 700 } }, t('paid.fallbackLabel')),
          h('select', { id: 'prw-paid-fallback', 'data-prw-paid-fallback-select': 'true', 'aria-label': t('paid.selectAria'), value: selectedValue, disabled: canEdit !== true, onChange: (e) => { if (m.onChangePaidFallback) m.onChangePaidFallback(e.target.value); }, style: { ...inputStyle, width: 'auto', maxWidth: '100%', fontSize: FS.small, padding: '2px 5px' } }, opts),
          h('button', { type: 'button', 'data-prw-paid-fallback-save': 'true', disabled: canSave !== true, style: { ...smallBtn, opacity: canSave ? 1 : 0.5, whiteSpace: 'normal' }, onClick: () => { if (m.onSavePaidFallback) m.onSavePaidFallback(); } }, m.saving === true ? t('common.saving') : t('paid.save'))),
        !allowedKnown ? h('div', { style: { color: COL.warn, fontSize: FS.meta, marginTop: '2px', wordBreak: 'break-word' } }, t('paid.noAllowed', { status: safeText((md && md.allowedStatus) || 'unknown') })) : null,
        m.paidError ? h('div', { 'data-prw-paid-error': 'true', role: 'alert', style: { color: COL.error, fontSize: FS.meta, marginTop: '3px', lineHeight: 1.55, wordBreak: 'break-word' } }, diagText(m.paidError, lang, 'common.unknownError')) : null,
        m.paidNotice ? h('div', { 'data-prw-paid-notice': 'true', role: 'status', style: { color: COL.success, fontSize: FS.meta, marginTop: '3px', lineHeight: 1.55, wordBreak: 'break-word' } }, diagText(m.paidNotice, lang, 'common.diagGeneric')) : null,
        explain('paid', [
          'paid.explain1', 'paid.explain2', 'paid.explain3', 'paid.explain4', 'paid.explain5', 'paid.explain6',
        ].map((k, i) => h('div', { key: i }, t(k))), lang));
    }

    function renderSettingsPage(m) {
      const lang = m.lang === 'en' ? 'en' : 'zh';
      const t = makeT(lang);
      const s = m.status, adv = m.autoAdvance, fb = m.autoFeedback, stats = (fb && fb.stats) || {}, prefs = m.prefs || {}, rt = (adv && adv.runtime) || {}, md = m.models || {}, allowed = Array.isArray(md.allowed) ? md.allowed : [], roles = md.roles || {};
      const consentTerms = (m.consent && Array.isArray(m.consent.terms)) ? m.consent.terms : [];
      const out = [];
      const advResultKeys = { normal: 'set.advResult.normal', injected: 'set.advResult.injected', rate_limited: 'set.advResult.rate_limited', error: 'set.advResult.error' };
      const advResultLabel = advResultKeys[rt.lastCheckResult] ? t(advResultKeys[rt.lastCheckResult]) : t('set.advNever');
      const lastErr = rt.lastError ? (fmtClock(rt.lastError.at) + ' ' + (rt.lastError.taskId || '') + ' ' + safeText(rt.lastError.reason)) : t('set.none');
      const advLine = t('set.advLine', { lastCheck: fmtClock(rt.lastCheckAt), result: advResultLabel, next: fmtClock(rt.nextCheckAt), err: lastErr });
      const retryCount = (stats.rate_limited || 0) + (stats.pending || 0), failCount = stats.failed || 0;
      const needsRetry = retryCount > 0 || failCount > 0 || (stats.label_unverified || 0) > 0 || (stats.unknown_outcome || 0) > 0 || (stats.drafted || 0) > 0;
      out.push(h('div', { key: 'top' }, h('strong', { style: { fontSize: FS.page } }, t('set.title'))));
      // 1) run switches: 4 real switches (auto-advance, auto-feedback, free PRW single entry, automatic off-peak)
      const fvi = freePrwInfo(md);
      const paid = paidFallbackInfo(md, lang);
      const paidUsable = paid.available === true || paid.active === true;
      const freeTone = fvi.unavailable ? COL.warn : (!fvi.enabled ? COL.muted : (fvi.state === 'FREE_SILENT' ? COL.success : COL.warn));
      const peakLoaded = !!(m.peak && typeof m.peak === 'object');
      const peakAuto = peakLoaded && m.peak.auto === true;
      const peakDisabled = !peakLoaded || m.peak.writable === false || m.saving === true;
      out.push(h('div', { key: 'switches', 'data-prw-run-switches': 'true', style: boxStyle },
        h('div', { style: { fontWeight: 700, fontSize: FS.section, marginBottom: '4px', wordBreak: 'break-word' } }, t('set.runSwitches')),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: FS.item, padding: '3px 0', flexWrap: 'wrap' } },
          h('input', { type: 'checkbox', role: 'switch', checked: adv ? adv.enabled === true : false, disabled: !adv || m.saving === true, onChange: (e) => m.onToggleAutoAdvance(e.target.checked), 'aria-label': t('set.autoSwitchAria') }),
          h('span', { style: { fontWeight: 700, fontSize: FS.sub } }, t('set.auto')), h('span', { style: { color: adv && adv.enabled ? COL.success : COL.warn, fontSize: FS.small, wordBreak: 'break-word' } }, adv ? (adv.enabled ? t('set.on') : t('set.paused')) : t('set.loading'))),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: FS.item, padding: '3px 0', flexWrap: 'wrap' } },
          h('input', { type: 'checkbox', role: 'switch', checked: fb ? fb.enabled === true : false, disabled: !fb || m.saving === true, onChange: (e) => m.onToggleAutoFeedback(e.target.checked), 'aria-label': t('set.uploadSwitchAria') }),
          h('span', { style: { fontWeight: 700, fontSize: FS.sub } }, t('set.upload')), h('span', { style: { color: fb && fb.enabled ? COL.success : COL.muted, fontSize: FS.small } }, fb ? (fb.enabled ? t('set.on') : t('set.off')) : t('set.loading'))),
        needsRetry ? h('div', { key: 'retry-now', style: { marginTop: '3px', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } }, h('button', { type: 'button', 'data-prw-retry-feedback': 'true', style: smallBtn, disabled: m.saving === true, onClick: m.onRetryFeedback }, t('set.retryNow')), m.retryMessage ? h('span', { style: { color: COL.muted, fontSize: FS.meta, wordBreak: 'break-word' } }, diagText(m.retryMessage, lang, 'common.unknownError')) : null) : (m.retryMessage ? h('div', { key: 'retry-msg', style: { marginTop: '3px', color: COL.muted, fontSize: FS.meta, wordBreak: 'break-word' } }, diagText(m.retryMessage, lang, 'common.unknownError')) : null),
        // Single Free PRW entry: this checkbox is the ONLY toggle (data-prw-free-switch).
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: FS.item, padding: '3px 0', flexWrap: 'wrap' } },
          h('input', { type: 'checkbox', role: 'switch', 'data-prw-free-switch': 'true', checked: fvi.enabled, disabled: !fvi.writable || m.saving === true, 'aria-disabled': (!fvi.writable || m.saving === true) ? 'true' : undefined, 'aria-label': t('set.freeSwitchAria'), onChange: (e) => m.onToggleFreePrw(e.target.checked) }),
          h('span', { style: { fontWeight: 700, fontSize: FS.sub } }, t('set.free')), h('span', { 'data-prw-free-switch-state': 'true', style: { color: freeTone, fontSize: FS.small, wordBreak: 'break-word' } }, freeSwitchText(fvi, lang))),
        (s && s.freePrw === true && !fvi.enabled) ? h('div', { key: 'free-legacy', 'data-prw-free-legacy': 'true', style: { color: COL.warn, fontSize: FS.meta, marginTop: '2px', lineHeight: 1.55, wordBreak: 'break-word' } }, t('set.freeLegacy')) : null,
        m.freeError ? h('div', { key: 'free-error', role: 'status', 'data-prw-free-error': 'true', style: { color: COL.warn, fontSize: FS.meta, wordBreak: 'break-word' } }, diagText(m.freeError, lang, 'common.operationIncomplete')) : null,
        // Automatic off-peak: real Host GET/POST /api/prw-progress/peak (set-auto). Unchecked until the Host says auto=true.
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: FS.item, padding: '3px 0', flexWrap: 'wrap' } },
          h('input', { type: 'checkbox', role: 'switch', 'data-prw-peak-switch': 'true', checked: peakAuto, disabled: peakDisabled, 'aria-disabled': peakDisabled ? 'true' : undefined, 'aria-label': t('set.throttleSwitchAria'), onChange: (e) => { if (m.onTogglePeakAuto) m.onTogglePeakAuto(e.target.checked); } }),
          h('span', { style: { fontWeight: 700, fontSize: FS.sub } }, t('set.throttle')), h('span', { 'data-prw-peak-state': 'true', style: { color: peakAuto ? COL.success : COL.muted, fontSize: FS.small } }, peakLoaded ? (peakAuto ? t('set.throttleOn') : t('set.throttleOff')) : '—')),
        m.peakError ? h('div', { key: 'peak-error', role: 'alert', 'data-prw-peak-error': 'true', style: { color: COL.warn, fontSize: FS.meta, marginTop: '2px', lineHeight: 1.55, wordBreak: 'break-word' } }, diagText(m.peakError, lang, 'common.unknownError')) : null,
        explain('throttle', [h('div', null, t('set.throttleDetails1')), h('div', { key: 'peak-note' }, t('set.throttleNote')), peakLoaded ? h('div', { key: 'peak-status', 'data-prw-peak-status': 'true' }, t('set.throttleStatusLine', { state: m.peak.isPeak ? t('set.throttlePeak') : t('set.throttleValley') })) : null], lang)));
      // 2) model selection card (manual/default pins + P2 free PRW view; real Host fields only, no demo controls/data, no second free switch)
      const routeLabel = (r) => fmtRoute(r);
      const leadInfo = (md.lead && typeof md.lead === 'object') ? md.lead : {};
      const leadRoute = (leadInfo.route && typeof leadInfo.route === 'object') ? leadInfo.route : null;
      const verifiedRoutes = Array.isArray(fvi.free.verifiedRoutes) ? fvi.free.verifiedRoutes : [];
      const candidates = (Array.isArray(fvi.free.candidates) ? fvi.free.candidates : []).filter(c => c && c.provider && c.model);
      const isVerifiedOption = (role, x) => verifiedRoutes.some(v => v && v.provider === x.provider && v.model === x.model && (Array.isArray(v.roles) ? v.roles.includes(role) : true));
      const isCandidateOption = (x) => candidates.some(c => c.provider === x.provider && c.model === x.model);
      const modelSelect = (role) => {
        const r = roles[role] || { pin: null, state: 'default' }; const cur = r.pin ? JSON.stringify(r.pin) : 'default';
        const opts = [h('option', { key: 'default', value: 'default' }, t('set.defaultOption'))].concat(allowed.map((x, i) => h('option', { key: i, value: JSON.stringify(x) }, x.provider + ' / ' + x.model + (isVerifiedOption(role, x) ? t('set.optVerified') : (isCandidateOption(x) ? t('set.optCandidate') : t('set.optMayCharge'))))));
        if (r.pin && !allowed.some(x => x.provider === r.pin.provider && x.model === r.pin.model)) opts.push(h('option', { key: 'pin', value: JSON.stringify(r.pin) }, r.pin.provider + ' / ' + r.pin.model + t('set.optPinNotListed')));
        const ri = freeRoleInfo(fvi, role, lang);
        return h('div', { key: role, 'data-prw-model-row': role, style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: FS.item, margin: '3px 0' } },
          h('label', { htmlFor: 'prw-model-' + role, style: { fontWeight: 600, minWidth: '48px', fontSize: FS.sub } }, role),
          h('select', { id: 'prw-model-' + role, value: cur, disabled: m.saving === true || md.writable === false, 'data-prw-model-role': role, 'aria-label': t('set.modelAria', { role }), onChange: (e) => m.onChangeModel(role, e.target.value), style: { ...inputStyle, width: 'auto', maxWidth: '100%', fontSize: FS.small, padding: '2px 5px' } }, opts),
          h('span', { 'data-prw-model-state': role, 'data-prw-free-role-state': role, style: { color: ri.tone === 'ok' ? COL.success : (ri.tone === 'bad' ? COL.warn : COL.muted), fontSize: FS.small, lineHeight: 1.55, flex: '1 1 120px', minWidth: 0, wordBreak: 'break-word' } }, h('code', { style: { fontSize: FS.meta, wordBreak: 'break-all' } }, ri.text), ' · ' + (ri.pinUnavailable ? t('model.status.pinBad') : (ri.tone === 'ok' ? t('model.status.ok') : (ri.tone === 'bad' ? t('model.status.degraded') : (ri.pin ? t('model.status.manualPaid') : t('model.status.default')))))));
      };
      // free PRW read-only status block: no section heading, no enable/cancel buttons; operations are revalidate/adopt only.
      const ff = fvi.free;
      const freeDisabled = !fvi.writable || m.saving === true;
      const freeBusyState = fvi.state === 'DETECTING_FULL' || fvi.state === 'VERIFYING_RECOVERY';
      const revalidateDisabled = !fvi.enabled || freeDisabled || freeBusyState;
      let fastLine;
      if (fvi.unavailable) fastLine = t('set.freeFastUnavailable');
      else if (fvi.state === 'DEGRADED_FAST_WATCH') {
        const lf = (ff.lastFast && typeof ff.lastFast === 'object') ? ff.lastFast : null;
        let line = t('set.freeFastPrefix');
        if (lf) {
          const res = (lf.results && typeof lf.results === 'object') ? Object.entries(lf.results).map(([p, r]) => p + '=' + diagText((r && r.status) || 'unknown', lang, 'common.diagGeneric')).join(lang === 'en' ? '; ' : '；') : '';
          line += t('set.freeFastLast', { at: lf.at ? fmtClock(lf.at) : '—', results: res || t('set.freeFastNoResult'), unknown: lf.anyUnknown ? t('set.freeFastUnknown') : '' });
        } else line += t('set.freeFastNever');
        line += t('set.freeFastSummary', { n: ff.fastChecks || 0, next: ff.nextCheckAt ? fmtClock(ff.nextCheckAt) : '—' });
        fastLine = line;
      } else if (fvi.state === 'FREE_SILENT') fastLine = t('set.freeFastSilent');
      else if (fvi.enabled) fastLine = t('set.freeFastNoTimer');
      else fastLine = t('set.freeFastOff');
      const candNodes = [];
      if (!fvi.unavailable && candidates.length) {
        candidates.forEach((c, i) => {
          const usable = c.probeState === 'ok' || c.probeState === 'skipped';
          candNodes.push(h('div', { key: 'cand-' + i, 'data-prw-free-candidate': c.provider + '|' + c.model, style: { fontSize: FS.meta, color: COL.muted, lineHeight: 1.6, wordBreak: 'break-word' } }, h('code', null, c.provider + ' / ' + c.model), t('set.freeCandidate', { state: diagText(c.probeState || 'skipped', lang, 'common.diagGeneric'), params: c.parametersB ? ' · ' + c.parametersB + 'B' : '' })));
          if (!usable) return;
          FREE_ROLE_NAMES.forEach((role) => {
            const ri = freeRoleInfo(fvi, role, lang);
            if (!ri.pin || ri.verified) return;
            if (ri.pin.provider === c.provider && ri.pin.model === c.model) return;
            const key = role + '|' + c.provider + '|' + c.model;
            candNodes.push(h('button', { key: 'adopt-' + key, type: 'button', 'data-prw-free-adopt': key, disabled: freeDisabled, style: { ...textBtn, fontSize: FS.small, opacity: freeDisabled ? 0.5 : 1, whiteSpace: 'normal', textAlign: 'left' }, onClick: () => m.onAdoptCandidate && m.onAdoptCandidate(role, { provider: c.provider, model: c.model }) }, t('set.freeAdopt', { role })));
          });
        });
      }
      const failureNodes = [];
      if (!fvi.unavailable && ff.lastError) {
        const le = ff.lastError;
        const blockedText = (Array.isArray(le.blocked) && le.blocked.length) ? le.blocked.slice(0, 3).map(b => ((b && b.provider) || '*') + '/' + ((b && b.model) || '*') + ' ' + diagText((b && b.reason) || 'blocked', lang, 'common.diagGeneric')).join(lang === 'en' ? '; ' : '；') : '';
        failureNodes.push(h('div', { key: 'free-last-error', 'data-prw-free-last-error': 'true', style: { color: COL.warn, fontSize: FS.small, marginTop: '4px', lineHeight: 1.55, wordBreak: 'break-word' } },
          t('set.freeEnableFail', {
            msg: lang === 'en' ? safeText(le.message || le.code || t('set.freeNotActive')) : (le.code === 'free_no_qualified_models' ? t('free.err.noQualified') : le.code === 'free_coverage_missing' ? t('free.err.coverageMissing') : t('set.freeNotActive')),
            code: le.code ? t('set.freeCodeSuffix', { code: le.code }) : '',
            at: le.at ? ' · ' + fmtClock(le.at) : '',
            roles: (Array.isArray(le.roles) && le.roles.length) ? t('set.freeRolesPrefix') + le.roles.join(lang === 'en' ? ', ' : '、') : '',
            blocked: blockedText ? t('set.freeBlockedPrefix') + blockedText : '',
          })));
      }
      if (!fvi.unavailable && ff.verifyError) {
        const ve = ff.verifyError;
        failureNodes.push(h('div', { key: 'free-verify-error', 'data-prw-free-verify-error': 'true', style: { color: COL.warn, fontSize: FS.small, marginTop: '4px', lineHeight: 1.55, wordBreak: 'break-word' } },
          t('set.freeReverifyFail', {
            paid: paidUsable ? t('set.freeVerifyPaid') : t('set.freeVerifyNoPaid'),
            detail: [ve.role, (ve.provider && ve.model) ? (ve.provider + ' / ' + ve.model) : '', diagText(ve.reason || ve.code || 'verify_failed', lang, 'common.diagGeneric')].filter(Boolean).map(safeText).join(' · '),
          })));
      }
      const freePanel = h('div', { 'data-prw-free-panel': 'true', style: { border: '1px dashed ' + COL.border, borderRadius: '9px', padding: '8px', margin: '6px 0', background: COL.layer2 } },
        fvi.enabled ? h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          h('button', { type: 'button', 'data-prw-free-revalidate': 'true', 'aria-label': t('set.freeRevalidateAria'), disabled: revalidateDisabled, style: { ...textBtn, opacity: revalidateDisabled ? 0.5 : 1, whiteSpace: 'normal', textAlign: 'left' }, onClick: () => m.onRevalidateFreePrw && m.onRevalidateFreePrw() }, t('set.freeRevalidate'))) : null,
        failureNodes,
        explain('free-notes', h('div', { 'data-prw-free-notes': 'true', style: { color: COL.muted, fontSize: FS.meta, lineHeight: 1.6, wordBreak: 'break-word' } },
          h('div', { key: 'banner', 'data-prw-free-banner': 'true', style: { fontWeight: 700 } }, freeBannerText(fvi, lang)),
          h('div', { key: 'kicker', 'data-prw-free-kicker': 'true' }, lang === 'en' ? (typeof ff.kicker === 'string' && ff.kicker ? ff.kicker : t('set.freeKicker')) : t('set.freeKicker')),
          h('div', { key: 'fast', 'data-prw-free-fast-watch': 'true' }, fastLine),
          candNodes.length ? h('div', { key: 'cands', 'data-prw-free-candidates': 'true' }, candNodes) : null,
          (!fvi.unavailable && !fvi.enabled && !(ff.lastError)) ? h('div', { key: 'off' }, t('set.freeOffNote')) : null,
          FREE_HONEST_NOTES.map((k, i) => h('div', { key: 'n' + i }, t(k)))), lang));
      out.push(h('div', { key: 'models', 'data-prw-model-card': 'true', style: boxStyle },
        h('div', { style: { fontWeight: 700, fontSize: FS.section, wordBreak: 'break-word' } }, t('set.modelSelection')),
        explain('model', [
          h('div', { key: 'note' }, t('set.modelSelectionNote')), h('div', { key: 'intro' }, t('set.modelIntro')),
          h('div', null, t('set.modelExplain1')),
          h('div', null, t('set.modelExplain2')),
        ].concat(FREE_ROLE_NAMES.map((role) => { const ri = freeRoleInfo(fvi, role, lang); return h('div', { key: 'role-' + role }, role + ' · ' + ri.text + ' · ' + ri.chip + (ri.observedText || '')); })), lang),
        // Lead row: real route + one native-selector sentence; no Lead select, no "read-only" wording, no extra claims.
        h('div', { key: 'lead', style: { fontSize: FS.item, margin: '3px 0', lineHeight: 1.6, wordBreak: 'break-word' } }, h('b', { style: { fontSize: FS.sub } }, 'Lead '),
          leadRoute ? h('code', { 'data-prw-lead-route': 'true', style: { fontSize: FS.meta, wordBreak: 'break-all' } }, routeLabel(leadRoute)) : null,
          leadRoute ? ' · ' : null,
          h('span', { 'data-prw-lead-note': 'true' }, leadRoute ? t('set.leadNote') : t('set.leadNoteUnavailable'))),
        modelSelect('PM'), modelSelect('Review'), modelSelect('WH'),
        (md.allowedStatus && md.allowedStatus !== 'ok' && !md.error) ? h('div', { style: { color: COL.warn, fontSize: FS.meta, wordBreak: 'break-word' } }, t('set.allowedUnavailable', { status: safeText(md.allowedStatus) })) : null,
        md.error ? h('div', { style: { color: COL.warn, fontSize: FS.meta, wordBreak: 'break-word' } }, t('set.modelsReadFail', { err: safeText(md.error) })) : null,
        freePanel, renderPaidFallbackPanel(m, md, paid, lang)));
      // 3) display & reminders (7 real prefs merged, default collapsed)
      out.push(h('details', { key: 'display-prefs', 'data-prw-display-prefs': 'true', style: boxStyle },
        h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.section } }, t('set.displayPrefsTitle')),
        h('div', { style: { marginTop: '6px' } },
          prefToggle(t('pref.remindDecide'), 'remindDecide', prefs.remindDecide !== false, prefs, m.onChangePref, t('pref.badgeSite'), lang),
          prefToggle(t('pref.remindBlocked'), 'remindBlocked', prefs.remindBlocked !== false, prefs, m.onChangePref, t('pref.badgeSite'), lang),
          prefToggle(t('pref.remindDone'), 'remindDone', prefs.remindDone !== false, prefs, m.onChangePref, t('pref.badgeSite'), lang),
          prefSelect(t('pref.defaultTab'), 'defaultTab', prefs.defaultTab || 'project', [['project', t('tab.project')], ['roundtable', t('tab.roundtable')], ['evidence', t('tab.evidence')], ['settings', t('tab.settings')]], m.onChangePref),
          prefSelect(t('pref.defaultExpand'), 'defaultExpand', prefs.defaultExpand || 'current', [['current', t('pref.expandCurrent')], ['none', t('pref.expandNone')]], m.onChangePref),
          prefToggle(t('pref.showDone'), 'showDonePhases', prefs.showDonePhases !== false, prefs, m.onChangePref, t('pref.badgeLocal'), lang),
          prefToggle(t('pref.compact'), 'compact', prefs.compact === true, prefs, m.onChangePref, t('pref.badgeLocal'), lang))));
      // 4) fixed rules (3 sentences, read-only visible)
      out.push(h('details', { key: 'fixed', 'data-prw-fixed-rules': 'true', style: boxStyle },
        h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.section } }, t('set.rulesSafety')),
        h('div', { style: { marginTop: '6px', fontSize: FS.body, color: COL.muted, lineHeight: 1.6, wordBreak: 'break-word' } },
          h('b', { style: { fontSize: FS.sub } }, t('set.fixedTitle')),
          h('div', { style: { margin: '4px 0' } }, t('set.fixedSummary')),
          explain('fixed-rules', [
            h('p', { style: { margin: '4px 0' } }, t('set.fixedExplain1')),
            h('p', { style: { margin: '4px 0' } }, t('set.fixedExplain2')),
            h('p', { style: { margin: '4px 0' } }, t('set.fixedExplain3')),
          ], lang),
          explain('switches', [
            h('div', null, t('set.advExplain1')),
            h('div', null, t('set.advExplain2')),
            h('div', { key: 'adv-status', 'data-prw-adv-status': 'true' }, advLine),
            h('div', { key: 'adv-meta' }, adv ? t('set.watchdog', { state: adv.managed ? t('set.watchdogRunning') : t('set.watchdogStopped'), count: (adv.ledger && adv.ledger.retiredCount) || 0 }) : t('common.loading')),
            h('div', { key: 'af-counts', 'data-prw-upload-status': 'true' }, t('set.uploadCounts', { state: fb && fb.enabled ? t('set.on') : t('set.off'), uploaded: stats.uploaded || 0, retry: retryCount, failed: failCount })),
            h('div', { key: 'consent' }, t('disclaimer.p4')),
          ], lang))));
      // 5) manual feedback form (existing fields/semantics, default collapsed)
      const f = m.fbForm;
      out.push(h('details', { key: 'feedback-form', 'data-prw-feedback-form': 'true', style: boxStyle },
        h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.section } }, t('set.feedbackTitle')),
        h('div', { style: { marginTop: '6px' } },
          h('div', { style: { color: COL.muted, fontSize: FS.small, lineHeight: 1.55, marginBottom: '4px', wordBreak: 'break-word' } }, t('feedback.intro')),
          explain('feedback', [
            h('div', null, t('feedback.explain1')),
            h('div', null, t('feedback.explain2')),
          ], lang),
          h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '4px' } },
            h('select', { value: f.type, onChange: (e) => m.onFbForm({ ...f, type: e.target.value }), 'aria-label': t('feedback.typeAria'), style: { ...inputStyle, flex: '0 1 120px' } }, [['bug', t('feedback.type.bug')], ['feature', t('feedback.type.feature')], ['usage', t('feedback.type.usage')], ['other', t('feedback.type.other')]].map(x => h('option', { key: x[0], value: x[0] }, x[1]))),
            h('input', { value: f.title, onChange: (e) => m.onFbForm({ ...f, title: e.target.value }), placeholder: t('feedback.titlePlaceholder'), 'aria-label': t('feedback.titleAria'), style: { ...inputStyle, flex: '1 1 160px', minWidth: 0 } })),
          h('textarea', { value: f.description, onChange: (e) => m.onFbForm({ ...f, description: e.target.value }), rows: 3, placeholder: t('feedback.descPlaceholder'), 'aria-label': t('feedback.descAria'), style: { ...inputStyle, minHeight: '60px', resize: 'vertical' } }),
          h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '4px' } },
            h('input', { value: f.steps, onChange: (e) => m.onFbForm({ ...f, steps: e.target.value }), placeholder: t('feedback.stepsPlaceholder'), 'aria-label': t('feedback.stepsAria'), style: { ...inputStyle, flex: '1 1 140px', minWidth: 0 } }),
            h('input', { value: f.expected, onChange: (e) => m.onFbForm({ ...f, expected: e.target.value }), placeholder: t('feedback.expectedPlaceholder'), 'aria-label': t('feedback.expectedAria'), style: { ...inputStyle, flex: '1 1 140px', minWidth: 0 } }),
            h('input', { value: f.contact, onChange: (e) => m.onFbForm({ ...f, contact: e.target.value }), placeholder: t('feedback.contactPlaceholder'), 'aria-label': t('feedback.contactAria'), style: { ...inputStyle, flex: '1 1 140px', minWidth: 0 } })),
          h('div', { style: { fontSize: FS.small, color: COL.muted, marginBottom: '5px', lineHeight: 1.5, wordBreak: 'break-word' } }, t('feedback.fixedNote')),
          h('div', { style: { fontSize: FS.small, color: COL.warn, marginBottom: '5px', lineHeight: 1.5, wordBreak: 'break-word' } }, t('feedback.publicWarn')),
          h('button', { type: 'button', className: 'fb-btn', disabled: m.saving || !m.selected, style: { ...smallBtn, whiteSpace: 'normal', textAlign: 'left' }, onClick: m.onSubmitFeedback }, m.saving ? t('feedback.submitting') : t('feedback.submit')),
          !m.selected ? h('span', { style: { marginLeft: '6px', color: COL.warn, fontSize: FS.meta } }, t('feedback.selectProjectFirst')) : null,
          m.fbResult ? h('div', { style: { marginTop: '6px', borderTop: '1px solid ' + COL.border, paddingTop: '6px' } },
            h('div', { style: { color: COL.success, fontSize: FS.small, wordBreak: 'break-word' } }, t('feedback.draftLabel'), h('code', null, safeText(m.fbResult.file || (m.fbResult.upload && m.fbResult.upload.draftFile) || t('feedback.draftOnly')))),
            h('div', { style: { fontSize: FS.small, marginTop: '2px', color: m.fbResult.upload && m.fbResult.upload.status === 'uploaded' ? COL.success : COL.warn, wordBreak: 'break-word' } }, t('feedback.uploadStatus') + (m.fbResult.upload ? safeText(m.fbResult.upload.status || '—') : t('feedback.notUploaded')) + (m.fbResult.upload && m.fbResult.upload.error ? (' · ' + diagText(m.fbResult.upload.error, lang, 'common.unknownError')) : '')),
            m.fbResult.upload && m.fbResult.upload.issueUrl ? h('div', { style: { fontSize: FS.small, wordBreak: 'break-word' } }, 'Issue：', h('a', { href: safeText(m.fbResult.upload.issueUrl), target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand } }, safeText(m.fbResult.upload.issueUrl))) : null,
            m.fbResult.markdown || (m.fbResult.upload && m.fbResult.upload.markdown) ? h('details', { style: { marginTop: '4px' } }, h('summary', { style: { cursor: 'pointer', fontSize: FS.small } }, t('feedback.preview')), h('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: FS.meta, margin: '4px 0' } }, safeText(m.fbResult.markdown || (m.fbResult.upload && m.fbResult.upload.markdown)).slice(0, 12000))) : null) : null)));
      // 6) backstage (default collapsed): run log, upload diagnostics, log form, review rules, raw events
      const records = deriveRunRecords(m.logs || [], rt, m.watchdogLog || [], lang);
      const runLog = h('details', { key: 'runlog', 'data-prw-runlog': 'true', style: { marginBottom: '6px' } },
        h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: FS.sub } }, t('backstage.runlog')),
        h('div', { style: { marginTop: '4px' } }, h('div', { style: { color: COL.muted, fontSize: FS.meta, marginBottom: '4px', lineHeight: 1.5, wordBreak: 'break-word' } }, t('backstage.runlogIntro')),
          records.length ? records.map((r, i) => h('details', { key: i, 'data-prw-run-item': 'true', style: { margin: '2px 0' } }, h('summary', { style: { cursor: 'pointer', fontSize: FS.small, wordBreak: 'break-word' } }, r.time + ' · ' + r.type + ' · ' + (r.result || '—') + ' · ' + String(r.summary || '').slice(0, 120)), h('div', { style: { fontSize: FS.meta, color: COL.muted, lineHeight: 1.6, marginLeft: '8px', wordBreak: 'break-word' } }, safeText(r.detail) || t('backstage.noDetail'), r.files && r.files.length ? h('div', null, t('backstage.filesPrefix') + r.files.join(' · ')) : null))) : h('div', { style: { color: COL.muted, fontSize: FS.meta } }, t('backstage.noRecords'))));
      const recs = Array.isArray(fb && fb.records) ? fb.records : [];
      const recNodes = recs.slice(0, 50).map((r, ri) => {
        const fp = safeText(r && r.fingerprint);
        const st = safeText(r && r.status);
        const repostOk = !!(r && r.status === 'unknown_outcome' && r.repostNotBefore && Date.now() >= Number(r.repostNotBefore));
        const draftName = (r && r.draftFile) ? safeText(r.draftFile).split(/[\\/]/).pop() : '';
        return h('div', { key: fp + '-' + ri, 'data-prw-upload-record': fp, style: { borderTop: '1px solid ' + COL.border, padding: '3px 0', wordBreak: 'break-word' } },
          h('code', null, fp), ' · ' + st + (r && r.lastError ? ' · ' + safeText(r.lastError) : ''),
          (r && r.issueUrl) ? h('span', null, ' · ', h('a', { href: safeText(r.issueUrl), target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand } }, 'Issue')) : null,
          draftName ? h('span', { style: { color: COL.muted } }, t('backstage.draftPrefix') + draftName) : null,
          (r && r.status === 'uploaded') ? null : h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '2px' } },
            h('button', { type: 'button', 'data-retry-record': fp, disabled: m.saving === true, style: { ...smallBtn, whiteSpace: 'normal', textAlign: 'left' }, onClick: () => m.onRetryRecord && m.onRetryRecord(fp, false) }, st === 'unknown_outcome' ? t('backstage.reconcile') : t('backstage.retry')),
            repostOk ? h('button', { type: 'button', 'data-confirm-repost': fp, disabled: m.saving === true, style: { ...smallBtn, background: COL.warn, borderColor: COL.warn, color: '#1a1a1a', whiteSpace: 'normal', textAlign: 'left' }, onClick: () => m.onRetryRecord && m.onRetryRecord(fp, true) }, t('backstage.confirmRepost')) : null));
      });
      const uploadDiag = h('details', { key: 'uploadDiag', 'data-prw-upload-diag': 'true', style: { marginBottom: '6px' } },
        h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: FS.sub } }, t('backstage.uploadDiag')),
        h('div', { style: { marginTop: '4px', fontSize: FS.small, lineHeight: 1.6, wordBreak: 'break-word' } },
          h('div', null, t('backstage.target')),
          h('div', null, fb && fb.tokenAvailable ? t('backstage.credAvailable', { source: safeText(fb.tokenSource || 'local') }) : t('backstage.credUnavailable')),
          h('div', null, t('backstage.counts', { uploaded: stats.uploaded || 0, retry: retryCount, failed: failCount, labelUnverified: stats.label_unverified || 0, unknown: stats.unknown_outcome || 0, drafted: stats.drafted || 0 })),
          stats.lastErrorCode ? h('div', { style: { color: COL.warn } }, t('backstage.lastErr', { code: safeText(stats.lastErrorCode) })) : h('div', null, t('backstage.lastErrNone')),
          stats.lastIssueUrl ? h('div', null, t('backstage.lastIssue'), h('a', { href: safeText(stats.lastIssueUrl), target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand, wordBreak: 'break-all' } }, safeText(stats.lastIssueUrl))) : h('div', null, t('backstage.lastIssue') + '—'),
          stats.nextRetryAt ? h('div', null, t('backstage.nextRetry') + (Number.isFinite(Number(stats.nextRetryAt)) ? (() => { try { return new Date(Number(stats.nextRetryAt)).toISOString(); } catch { return '—'; } })() : safeText(stats.nextRetryAt))) : h('div', null, t('backstage.nextRetry') + '—'),
          recNodes.length ? h('div', { 'data-prw-upload-records': 'true', style: { marginTop: '4px' } }, recNodes) : h('div', { style: { color: COL.muted } }, t('backstage.noPending')),
          h('div', { style: { color: COL.muted, fontSize: FS.meta, marginTop: '3px' } }, t('backstage.coverage'))));
      out.push(h('details', { key: 'backstage', 'data-prw-backstage': 'true', style: boxStyle },
        h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.section } }, t('backstage.title')),
        h('div', { style: { marginTop: '6px' } },
          h('div', { style: { color: COL.muted, fontSize: FS.meta, marginBottom: '4px', wordBreak: 'break-word' } }, t('backstage.intro')),
          runLog, uploadDiag,
          h('form', { onSubmit: m.onSubmitLog, style: { marginBottom: '6px' } },
            h('div', { style: { fontWeight: 600, fontSize: FS.item, marginBottom: '3px' } }, t('backstage.logTitle')),
            h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '4px' } },
              h('input', { value: m.logForm.actor, onChange: (e) => m.onLogForm({ ...m.logForm, actor: e.target.value }), placeholder: t('backstage.logActorPlaceholder'), 'aria-label': t('backstage.logActorAria'), style: { ...inputStyle, flex: '0 1 90px' } }),
              h('select', { value: m.logForm.type, onChange: (e) => m.onLogForm({ ...m.logForm, type: e.target.value }), 'aria-label': t('backstage.logTypeAria'), style: { ...inputStyle, flex: '0 1 110px' } }, ['decision', 'stage', 'review', 'issue', 'watchdog', 'feedback', 'task', 'project', 'model'].map(ty => h('option', { key: ty, value: ty }, ty)))),
            h('input', { value: m.logForm.message, onChange: (e) => m.onLogForm({ ...m.logForm, message: e.target.value }), placeholder: t('backstage.logMsgPlaceholder'), 'aria-label': t('backstage.logMsgAria'), style: { ...inputStyle, marginBottom: '4px' } }),
            h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } },
              h('input', { value: m.logForm.evidence, onChange: (e) => m.onLogForm({ ...m.logForm, evidence: e.target.value }), placeholder: t('backstage.logEvidencePlaceholder'), 'aria-label': t('backstage.logEvidenceAria'), style: { ...inputStyle, flex: '1 1 120px', minWidth: 0 } }),
              h('button', { type: 'submit', disabled: m.saving || !m.logForm.message.trim(), style: smallBtn }, m.saving ? t('backstage.logging') : t('backstage.logSubmit')))),
          h('div', { style: { fontWeight: 600, fontSize: FS.item, margin: '6px 0 3px' } }, t('backstage.projectLog', { n: m.logs ? m.logs.length : 0 })),
          (m.logs && m.logs.length) ? h('ul', { style: { listStyle: 'none', padding: 0, margin: 0, maxHeight: '220px', overflowY: 'auto', fontSize: FS.small, wordBreak: 'break-word' } }, m.logs.map((e, i) => h('li', { key: i, style: { padding: '3px 0', borderTop: i ? '1px solid ' + COL.border : 'none', color: COL.muted } }, safeText(e.ts || '') + ' · ' + safeText(e.actor || '') + ' · ' + safeText(e.type) + ' · ' + safeText(e.message || '').slice(0, 200)))) : h('div', { style: { color: COL.muted, fontSize: FS.meta } }, t('backstage.noLogs')),
          h('form', { onSubmit: m.onSaveRules, style: { marginTop: '6px' } },
            h('label', { htmlFor: 'prw-review-rules', style: { fontWeight: 600, display: 'block', fontSize: FS.item, marginBottom: '3px' } }, t('backstage.rulesTitle')),
            h('textarea', { id: 'prw-review-rules', value: m.rulesText, onChange: (e) => m.onRulesText(e.target.value), rows: 4, placeholder: t('backstage.rulesPlaceholder'), style: { ...inputStyle, minHeight: '70px', resize: 'vertical', fontFamily: 'inherit' } }),
            h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginTop: '4px', flexWrap: 'wrap' } },
              h('button', { type: 'submit', disabled: m.saving, style: { ...smallBtn, whiteSpace: 'normal' } }, m.saving ? t('common.saving') : t('backstage.saveRules')),
              m.rulesSaved ? h('span', { style: { color: COL.success, fontSize: FS.meta } }, t('backstage.saved')) : h('span', { style: { color: COL.muted, fontSize: FS.meta } }, t('backstage.savedTo')))))));
      // disclaimer (view only; the gate is the consent dialog). zh: the recorded terms (authoritative) as before.
      // en: localized disclaimer text (exact demo §7 wording incl. D1) + the recorded authoritative terms verbatim.
      const disclaimerCore = [
        h('p', { key: 'p1', style: { margin: '0 0 6px' } }, t('disclaimer.p1')),
        h('p', { key: 'warn', style: { margin: '0 0 6px', color: COL.warn, wordBreak: 'break-word' } }, t('disclaimer.warnLabel'), t('disclaimer.warnText')),
        h('p', { key: 'p3', style: { margin: '0 0 6px' } }, t('disclaimer.p3') + ' ' + t('disclaimer.p3b')),
        h('p', { key: 'p4', style: { margin: '0 0 6px' } }, t('disclaimer.p4Label'), t('disclaimer.p4')),
        h('p', { key: 'p5', style: { margin: '0 0 6px' } }, t('disclaimer.p5')),
        ['p6', 'p7', 'p8', 'p9', 'p10'].map((k) => h('p', { key: k, style: { margin: '0 0 6px' } }, t('disclaimer.' + k))),
      ];
      const recordedTerms = consentTerms.length ? h('div', { 'data-prw-recorded-terms': 'true', style: { marginTop: '6px', borderTop: '1px solid ' + COL.border, paddingTop: '6px' } }, h('div', { style: { fontWeight: 600, marginBottom: '3px', wordBreak: 'break-word' } }, t('disclaimer.recordedLabel')), consentTerms.map((p, i) => h('p', { key: i, style: { margin: '0 0 6px', wordBreak: 'break-word' } }, safeText(p)))) : null;
      out.push(h('div', { key: 'disc-short', 'data-prw-disclaimer-short': 'true', style: { color: COL.muted, fontSize: FS.small, marginTop: '8px', lineHeight: 1.5, wordBreak: 'break-word' } }, t('disclaimer.short')));
      out.push(h('details', { key: 'disclaimer', 'data-prw-disclaimer-box': 'true', style: { ...boxStyle, fontSize: FS.body, lineHeight: 1.70, color: COL.muted } },
        h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: FS.section } }, t('disclaimer.title') + ' ', h('span', { style: { color: COL.muted, fontWeight: 400 } }, t('disclaimer.hint'))),
        h('div', { 'data-prw-disclaimer': 'true', style: { marginTop: '4px', wordBreak: 'break-word' } },
          lang === 'en' ? disclaimerCore : h('div', { 'data-prw-disclaimer-ext': 'true', style: { marginTop: '6px', borderTop: '1px solid ' + COL.border, paddingTop: '6px' } }, ['p6', 'p7', 'p8', 'p9', 'p10'].map((k) => h('p', { key: k, style: { margin: '0 0 6px' } }, t('disclaimer.' + k)))),
          lang === 'en' ? recordedTerms : (consentTerms.length ? h('div', { 'data-prw-recorded-terms': 'true' }, consentTerms.map((p, i) => h('p', { key: i, style: { margin: '0 0 6px' } }, safeText(p)))) : null),
          h('p', { style: { fontSize: FS.meta, margin: '0 0 6px' } }, t('disclaimer.version', { version: safeText((m.consent && m.consent.termsVersion) || '—'), hash: safeText((m.consent && m.consent.termsHash) || '—') })))));
      out.push(h('div', { key: 'repo', style: { fontSize: FS.micro, color: COL.muted, marginTop: '6px' } }, t('set.repoLabel'), h('a', { href: REPO_URL, target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand } }, 'dsh-prw ↗')));
      // contact & community (moved from the removed board page to the bottom of Settings)
      out.push(h('div', { key: 'contact', 'data-prw-contact-section': 'true', style: { marginTop: '10px' } },
        h('div', { style: { fontWeight: 700, fontSize: FS.section, marginBottom: '4px' } }, t('set.contactTitle')),
        renderCommunityCard(lang)));
      return h('div', { 'data-prw-page': 'settings' }, out);
    }

function renderCommunityCard(lang) {
      const t = makeT(lang);
      return h('div', { 'data-prw-community-card': 'true', style: communityCardStyle },
        h('div', { style: { fontSize: FS.body, lineHeight: 1.7, color: COL.muted, minWidth: '200px', flex: 1 } },
          h('div', { style: { fontWeight: 750, fontSize: FS.sub, color: COL.text, wordBreak: 'break-word' } }, t('community.groupTitle', { number: QQ_GROUP_NUMBER }), h('span', { style: { fontSize: FS.micro, color: COL.muted, fontWeight: 500, marginLeft: '4px' } }, t('community.groupNumber', { number: QQ_GROUP_NUMBER }))),
          h('div', { 'data-prw-community-note': 'true', style: { fontSize: FS.small, color: COL.muted, wordBreak: 'break-word', marginTop: '2px' } }, t('community.shortNote')),
          h('details', { style: { marginTop: '2px' } }, h('summary', { style: { cursor: 'pointer', fontSize: FS.small } }, t('common.notesTitle')), h('div', { style: { wordBreak: 'break-word', fontSize: FS.small } }, t('community.joinNote')), h('div', { style: { fontSize: FS.micro, color: COL.muted, fontWeight: 500, wordBreak: 'break-word' } }, t('community.noSecrets')))),
        h('img', { src: QQ_GROUP_QR_DATA_URL, alt: t('community.qrAlt', { number: QQ_GROUP_NUMBER }), 'data-prw-community-qr': 'true', style: communityQrStyle }));
    }

    // ---------- roundtable page (pure renderer; real seat config + real Lead-written roundtable records only) ----------
    function renderRoundtablePage(m) {
      const lang = m.lang === 'en' ? 'en' : 'zh';
      const t = makeT(lang);
      const view = m.seats || null;
      const hostView = (view && view.host && typeof view.host.name === 'string' && view.host.name) ? view.host : null;
      const hostName = hostView ? hostView.name : RT_HOST_FALLBACK.name;
      // The built-in Lead host description is UI copy (localized); a custom host note from the view is shown verbatim.
      const isBuiltinHost = !hostView || hostView.name === RT_HOST_FALLBACK.name || hostView.name === 'Lead';
      const hostNote = isBuiltinHost ? (lang === 'en' ? String((hostView && hostView.note) || t('rt.hostNote')) : t('rt.hostNote')) : String(hostView.note || '');
      const head = h('div', { style: { marginBottom: '8px' } }, h('strong', { style: { fontSize: FS.page } }, t('rt.title')), h('div', { 'data-rt-freeze-short': 'true', style: { ...rtStyle.hint, margin: '4px 0 0', wordBreak: 'break-word' } }, h('b', null, t('rt.freezeGateTitle')), t('rt.freezeShort')));
      const hostRow = h('div', { 'data-rt-host': 'true', style: rtStyle.host }, h('span', { style: { wordBreak: 'break-word' } }, h('b', null, t('rt.host', { name: hostName })), ' · ' + hostNote));
      const orderRow = h('div', { 'data-rt-order': 'true', style: { ...rtStyle.hint, margin: '0 0 8px', wordBreak: 'break-word' } }, h('b', null, t('rt.orderTitle')), t('rt.orderBody'), h('b', null, t('rt.orderCost')), t('rt.orderTail'));
      let notesRow = null;
      const shell = (children) => h('div', { 'data-prw-page': 'roundtable' }, [head, notesRow, ...children].filter(Boolean));
      if (!m.selected) return shell([h('div', { key: 'pick', style: { ...boxStyle, color: COL.muted } }, t('rt.pickProject'))]);
      if (!view) return shell([h('div', { key: 'loading', style: { ...boxStyle, color: COL.muted } }, m.loading ? t('common.loading') : t('rt.seatsUnavailable'))]);
      if (view.ok === false) return shell([h('div', { key: 'unavailable', 'data-rt-error': 'true', role: 'alert', style: { ...boxStyle, borderColor: COL.error, color: COL.error, wordBreak: 'break-word' } }, t('rt.seatsUnavailablePrefix') + diagText(view.error || m.error || t('rt.tryLater'), lang, 'rt.seatsUnavailable'))]);
      const corrupt = view.status === 'corrupt';
      const seats = Array.isArray(view.seats) ? view.seats : [];
      const counts = view.counts || {};
      const editable = !corrupt && view.writable !== false && m.busy !== true;
      const customEnabled = seats.filter((s) => s.kind === 'custom' && s.enabled === true).length;
      const rtLog = view.roundtable || {};
      const cur = rtLog.current || null;
      // Default 6 seats: their Host metadata (name/angle/desc) is Chinese -> English UI localizes by fixed id. Custom seats stay verbatim.
      const seatView = (s) => { const fixed = s.kind === 'default' || s.fixed === true; const loc = lang !== 'en' && fixed && DEFAULT_SEAT_IDS.includes(s.id); return { fixed, name: loc ? t('rt.seat.' + s.id + '.name') : s.name, desc: !fixed ? t('rt.customDesc', { angle: s.angle || '' }) : (loc ? t('rt.seat.' + s.id + '.desc') : s.desc), angle: loc ? t('rt.seat.' + s.id + '.angle') : s.angle, prompt: loc ? t('rt.seat.' + s.id + '.prompt') : (s.effectivePrompt || s.prompt || '') }; };
      const seatName = (id) => { if (DEFAULT_SEAT_IDS.includes(String(id))) return lang !== 'en' ? t('rt.seat.' + id + '.name') : ((seats.find((x) => x.id === id) || {}).name || t('rt.seat.' + id + '.name')); const s = seats.find((x) => x.id === id); return s ? s.name : String(id); };
      const activeCount = Number.isFinite(Number(counts.active)) ? Number(counts.active) : (seats.filter((s) => s.kind === 'default' || s.enabled === true).length);
      const roundStatus = cur ? (cur.status === 'frozen' ? t('common.frozen') : t('common.active')) : '';
      const rtSummary = corrupt
        ? t('rt.summaryCorrupt', { host: hostName })
        : t('rt.summarySelected', { n: activeCount }) + (customEnabled ? t('rt.summaryCustom', { n: customEnabled }) : '') + t('rt.summaryHost', { host: hostName }) + (cur ? t('rt.summaryRound', { n: cur.round, status: roundStatus }) : t('rt.summaryIdle'));
      // Long descriptions / host note / speaking order / full freeze gate / seat angle+prompt: folded notes only.
      notesRow = h('details', { key: 'rtnotes', 'data-prw-rt-notes': 'true', style: { marginBottom: '8px' } }, h('summary', { style: { cursor: 'pointer', fontSize: FS.small, color: COL.muted } }, t('rt.notesTitle')),
        h('div', { style: { color: COL.muted, fontSize: FS.small, lineHeight: 1.6, wordBreak: 'break-word', marginTop: '4px' } },
          h('div', null, t('rt.desc')), hostRow, orderRow,
          h('div', { 'data-rt-summary': 'true', 'aria-live': 'polite', style: rtStyle.summary }, rtSummary),
          seats.map((s) => { const sv = seatView(s); return h('div', { key: 'seatangle-' + s.id }, safeText(sv.name) + ' · ' + t('rt.angle') + safeText(sv.angle || '') + (sv.prompt ? t('rt.prompt') + safeText(sv.prompt) : '')); }),
          h('div', { style: { ...rtStyle.hint, wordBreak: 'break-word' } }, t('rt.hint')),
          h('div', { 'data-rt-freeze-gate': 'true', style: { ...rtStyle.hint, margin: '6px 0 0', wordBreak: 'break-word' } }, h('b', null, t('rt.freezeGateTitle')), t('rt.freezeGateText'))));
      const out = [];
      if (corrupt) out.push(h('div', { key: 'corrupt', 'data-rt-warning': 'true', role: 'alert', style: rtStyle.warn }, t('rt.corruptWarn')));
      if (view.writable === false) out.push(h('div', { key: 'readonly', 'data-rt-readonly': 'true', style: { ...boxStyle, fontSize: FS.small, color: COL.muted, wordBreak: 'break-word' } }, t('rt.readonly')));
      if (m.notice) out.push(h('div', { key: 'notice', 'data-rt-notice': 'true', role: 'status', style: rtStyle.notice }, diagText(m.notice, lang, 'rt.tryLater')));
      if (m.error) out.push(h('div', { key: 'action-error', 'data-rt-error': 'true', role: 'alert', style: rtStyle.error }, diagText(m.error, lang, 'common.operationIncomplete')));
      // Seat card renderer: the 6 locked/default seats live in one default-collapsed group; custom seats stay
      // visible on their own (user feedback 2026-12-31 23:30: default seats folded behind a summary).
      const seatCard = (s) => {
        const sv = seatView(s);
        const fixed = sv.fixed;
        const checked = fixed ? true : s.enabled === true;
        const statusText = fixed ? t('rt.statusFixed') : (s.enabled === true ? t('rt.statusEnabled') : t('rt.statusDisabled'));
        const statusTone = fixed ? null : (s.enabled === true ? COL.success : COL.warn);
        return h('div', { key: s.id, 'data-rt-card': s.id, style: { ...rtStyle.card, ...(fixed ? { borderColor: COL.brand } : {}) } },
          h('div', { style: rtStyle.head },
            h('input', { type: 'checkbox', 'data-rt-check': s.id, 'aria-label': t('rt.checkAria', { name: safeText(sv.name) }), checked, disabled: fixed || !editable, onChange: (e) => { if (!fixed && m.onToggleSeat) m.onToggleSeat(s.id, !!(e && e.target && e.target.checked === true)); }, style: rtStyle.check }),
            h('span', { style: rtStyle.name }, safeText(sv.name)),
            s.kind === 'custom' ? h('span', { style: rtStyle.tag }, t('rt.tagCustom')) : null,
            s.id === 'cost' ? h('span', { style: { ...rtStyle.tag, ...rtStyle.tagFixed, whiteSpace: 'normal' } }, t('rt.tagCost')) : null,
            fixed ? h('span', { style: { ...rtStyle.tag, ...rtStyle.tagFixed, whiteSpace: 'normal' } }, t('rt.tagDefault')) : null,
            h('span', { 'data-rt-status': s.id, style: { ...rtStyle.status, ...(statusTone ? { color: statusTone, borderColor: statusTone } : {}), whiteSpace: 'normal' } }, statusText),
            s.kind === 'custom' ? h('span', { style: rtStyle.actions }, h('button', { type: 'button', 'data-rt-remove': s.id, 'aria-label': t('rt.removeAria', { name: safeText(sv.name) }), disabled: !editable, onClick: () => { if (m.onRemoveSeat) m.onRemoveSeat(s.id); }, style: rtStyle.del }, t('common.remove'))) : null),
          h('div', { style: { ...rtStyle.desc, wordBreak: 'break-word' } }, safeText(sv.desc || '')));
      };
      const defaultSeats = seats.filter((s) => s.kind === 'default' || s.fixed === true);
      const customSeats = seats.filter((s) => !(s.kind === 'default' || s.fixed === true));
      if (defaultSeats.length) {
        out.push(h('details', { key: 'default-seats', 'data-rt-default-group': 'true', style: { marginBottom: '8px' } },
          h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: FS.sub, padding: '2px 0' } }, t('rt.defaultSeats', { n: defaultSeats.length })),
          h('div', { 'data-rt-seat-list': 'default', style: { marginTop: '4px' } }, defaultSeats.map(seatCard))));
      }
      if (customSeats.length) out.push(h('div', { key: 'custom-seats', 'data-rt-seat-list': 'custom' }, customSeats.map(seatCard)));
      const formOpen = !!(m.form && m.form.open === true);
      const fv = { name: (m.form && m.form.name) || '', angle: (m.form && m.form.angle) || '', prompt: (m.form && m.form.prompt) || '' };
      const limits = view.limits || {};
      out.push(h('button', { key: 'add', type: 'button', 'data-rt-add': 'true', 'aria-expanded': formOpen, disabled: !editable, onClick: () => { if (m.onToggleForm) m.onToggleForm(); }, style: { ...rtStyle.addBtn, opacity: editable ? 1 : 0.6, fontWeight: 700, whiteSpace: 'normal', textAlign: 'left' } }, t('rt.addSeat')));
      out.push(h('div', { key: 'form', 'data-rt-form': formOpen ? 'open' : 'closed', role: 'form', 'aria-label': t('rt.formAria'), style: formOpen ? rtStyle.form : { display: 'none' } },
        h('label', { htmlFor: 'prw-rt-name', style: rtStyle.label }, t('rt.nameLabel')),
        h('input', { id: 'prw-rt-name', 'data-rt-name': 'true', maxLength: Number(limits.nameMax) || 30, value: fv.name, disabled: !editable, placeholder: t('rt.namePlaceholder'), onChange: (e) => { if (m.onFormChange) m.onFormChange({ name: e.target.value }); }, style: rtStyle.input }),
        h('label', { htmlFor: 'prw-rt-angle', style: rtStyle.label }, t('rt.angleLabel')),
        h('input', { id: 'prw-rt-angle', 'data-rt-angle': 'true', maxLength: Number(limits.angleMax) || 80, value: fv.angle, disabled: !editable, placeholder: t('rt.anglePlaceholder'), onChange: (e) => { if (m.onFormChange) m.onFormChange({ angle: e.target.value }); }, style: rtStyle.input }),
        h('label', { htmlFor: 'prw-rt-prompt', style: rtStyle.label }, t('rt.promptLabel')),
        h('textarea', { id: 'prw-rt-prompt', 'data-rt-prompt': 'true', maxLength: Number(limits.promptMax) || 600, value: fv.prompt, disabled: !editable, placeholder: t('rt.promptPlaceholder'), onChange: (e) => { if (m.onFormChange) m.onFormChange({ prompt: e.target.value }); }, style: rtStyle.textarea }),
        h('div', { 'data-rt-form-msg': 'true', role: 'status', 'aria-live': 'polite', style: rtStyle.msg }, safeText(m.msg || '')),
        h('div', { style: { display: 'flex', gap: '7px', justifyContent: 'flex-end', marginTop: '2px', flexWrap: 'wrap' } },
          h('button', { type: 'button', 'data-rt-add-cancel': 'true', disabled: m.busy === true, onClick: () => { if (m.onCancelForm) m.onCancelForm(); }, style: smallBtn }, t('common.cancel')),
          h('button', { type: 'button', 'data-rt-add-submit': 'true', disabled: !editable, onClick: () => { if (m.onAddSeat) m.onAddSeat(); }, style: { ...smallBtn, background: COL.brand, borderColor: COL.brand, color: '#fff', opacity: editable ? 1 : 0.6, whiteSpace: 'normal' } }, m.busy === true ? t('common.submitting') : t('rt.addSubmit')))));
      // Round block: real Lead-written snapshot + records; never fabricated progress.
      const frozen = Array.isArray(rtLog.frozenRounds) ? rtLog.frozenRounds : [];
      const roundChildren = [h('div', { key: 'title', style: rtStyle.roundTitle }, t('rt.currentRound'), cur ? t('rt.roundTitle', { n: cur.round }) : '', cur ? h('span', { 'data-rt-round-status': cur.status, style: { ...rtStyle.status, ...(cur.status === 'frozen' ? { color: COL.success, borderColor: COL.success } : {}), whiteSpace: 'normal' } }, roundStatus) : null)];
      if (cur) {
        const names = cur.seats.map(seatName).join(lang === 'en' ? ', ' : '、');
        roundChildren.push(h('div', { key: 'cur-seats', 'data-rt-current-seats': 'true', style: { fontSize: FS.meta, color: COL.muted, lineHeight: 1.6, marginBottom: '4px', wordBreak: 'break-word' } }, t('rt.currentSeats', { n: cur.seats.length, names })));
        if (Array.isArray(rtLog.missingDefaultSeats) && rtLog.missingDefaultSeats.length) roundChildren.push(h('div', { key: 'miss', 'data-rt-missing-defaults': 'true', role: 'status', style: { ...rtStyle.warn, margin: '4px 0' } }, t('rt.missingDefaults', { names: rtLog.missingDefaultSeats.map(seatName).join(lang === 'en' ? ', ' : '、') })));
      }
      if (rtLog.status === 'corrupt') roundChildren.push(h('div', { key: 'log-corrupt', 'data-rt-log-corrupt': 'true', role: 'alert', style: { ...rtStyle.warn, margin: '4px 0' } }, t('rt.logCorrupt')));
      if (rtLog.status === 'ok' && cur) {
        const recs = Array.isArray(cur.records) ? cur.records : [];
        if (recs.length) {
          recs.forEach((r, i) => {
            const kindKey = SEAT_KIND_LABEL[r.kind];
            const kindLabel = kindKey ? t(kindKey) : t('rt.kind.note');
            const evidence = typeof r.evidence === 'string' && r.evidence ? r.evidence : '';
            roundChildren.push(h('div', { key: 'rec-' + i, 'data-rt-log-row': String(i), style: rtStyle.logRow },
              h('span', { style: { ...rtStyle.dot, ...(String(r.seatId).indexOf('custom-') === 0 ? rtStyle.dotCustom : {}), whiteSpace: 'normal' } }, seatName(r.seatId)),
              h('span', { style: { wordBreak: 'break-word', minWidth: 0 } }, h('b', null, kindLabel + '：'), safeText(r.summary || ''), evidence ? h('span', { style: { color: COL.muted } }, t('rt.evidence') + (evidence.length > 120 ? evidence.slice(0, 120) + '…' : evidence)) : null, r.at ? h('span', { style: { color: COL.muted } }, ' · ' + safeText(r.at)) : null)));
          });
        } else {
          roundChildren.push(h('div', { key: 'rec-empty', 'data-rt-log-empty': 'true', style: { fontSize: FS.small, color: COL.muted } }, t('rt.noRecordsThisRound')));
        }
      }
      if (rtLog.status !== 'corrupt' && !cur && !frozen.length) roundChildren.push(h('div', { key: 'no-log', 'data-rt-log-empty': 'true', style: { fontSize: FS.small, color: COL.muted } }, t('rt.noRecords')));
      if (frozen.length) roundChildren.push(h('div', { key: 'frozen', 'data-rt-frozen': 'true', style: { marginTop: '6px', borderTop: '1px solid ' + COL.border, paddingTop: '5px' } },
        h('div', { style: { fontWeight: 700, fontSize: FS.sub, marginBottom: '2px' } }, t('rt.frozenRecords')),
        frozen.map((fz, i) => h('div', { key: 'fz-' + i, 'data-rt-frozen-row': String(fz.round), style: { fontSize: FS.meta, color: COL.muted, lineHeight: 1.6, wordBreak: 'break-word' } }, t('rt.frozenRow', {
          n: safeText(fz.round), plan: fz.planFile ? ' · ' + safeText(fz.planFile) : '',
          count: Array.isArray(fz.participants) ? fz.participants.length : 0,
          names: Array.isArray(fz.participants) ? fz.participants.map(seatName).join(lang === 'en' ? ', ' : '、') : '',
          at: fz.frozenAt ? ' · ' + safeText(fz.frozenAt) : '',
        })))));
      out.push(h('div', { key: 'round', 'data-rt-round': 'true', style: rtStyle.round }, roundChildren));
      return shell(out);
    }

    // ---------- session/preset guards (unchanged daily isolation) ----------
    function sessionPresetOf(state, sessionId) {
      const values = state && state.byId && state.byId[sessionId] ? state.byId[sessionId].projectionValues : undefined;
      return values && typeof values.agentPreset === 'string' ? values.agentPreset : undefined;
    }
    function isDailyModeSessionPreset(preset) { return preset === 'daily-mode'; }

    function ProgressPanel(props) {
      const uiLang = useUiLang();
      const useSessions = props && props.useSessions;
      const preset = typeof useSessions === 'function' ? useSessions((state) => sessionPresetOf(state, props ? props.sessionId : '')) : undefined;
      if (isDailyModeSessionPreset(preset)) {
        return h('div', { 'data-prw-daily-neutral': 'true', style: { padding: '10px', color: COL.text, fontSize: FS.sub, lineHeight: 1.55 } }, makeT(uiLang.lang)('daily.only'));
      }
      return h(PrwProgressBody, props);
    }

    function PrwProgressBody(props) {
      const sid = props && props.sessionId ? props.sessionId : '';
      const actions = props && props.actions ? props.actions : null;
      const uiLang = useUiLang();
      const lang = uiLang.lang;
      const t = makeT(lang);
      const [consent, setConsent] = useState(null);
      const [consentError, setConsentError] = useState('');
      const [consentUi, setConsentUi] = useState({ checked: false, reopen: false });
      const [accepting, setAccepting] = useState(false);
      const [tasks, setTasks] = useState([]);
      const [selected, setSelected] = useState('');
      const selectedRef = useRef('');
      const [data, setData] = useState(null);
      const [evidence, setEvidence] = useState(null);
      const [evidenceError, setEvidenceError] = useState('');
      const [autoAdvance, setAutoAdvance] = useState(null);
      const [autoFeedback, setAutoFeedback] = useState(null);
      const [peak, setPeak] = useState(null);
      const [peakError, setPeakError] = useState('');
      const [peakActionError, setPeakActionError] = useState('');
      const [models, setModels] = useState(null);
      const [freeError, setFreeError] = useState('');
      const [seats, setSeats] = useState(null);
      const [seatForm, setSeatForm] = useState({ open: false, name: '', angle: '', prompt: '' });
      const [seatMsg, setSeatMsg] = useState('');
      const [seatNotice, setSeatNotice] = useState('');
      const [seatError, setSeatError] = useState('');
      const [seatBusy, setSeatBusy] = useState(false);
      const seatUiRef = useRef({ formOpen: false, busy: false });
      const [prefs, setPrefs] = useState(() => loadPrefs());
      const [tab, setTabState] = useState(() => { const p = loadPrefs(); return TAB_IDS.includes(p.defaultTab) ? p.defaultTab : 'project'; });
      const [loading, setLoading] = useState(true);
      const [saving, setSaving] = useState(false);
      const [error, setError] = useState('');
      const [phaseOpen, setPhaseOpen] = useState({});
      const [groupOpen, setGroupOpen] = useState({});
      const [planOpen, setPlanOpen] = useState(false);
      const [evSummaryOpen, setEvSummaryOpen] = useState({});
      const [evLinksOpen, setEvLinksOpen] = useState({});
      const [confirmItem, setConfirmItem] = useState(null);
      const [retryMessage, setRetryMessage] = useState('');
      const [logForm, setLogForm] = useState({ actor: 'Lead', type: 'decision', message: '', evidence: '' });
      const [rulesText, setRulesText] = useState('');
      const [rulesFor, setRulesFor] = useState('');
      const [rulesSaved, setRulesSaved] = useState(false);
      const [fbForm, setFbForm] = useState({ type: 'bug', title: '', description: '', steps: '', expected: '', contact: '', submissionId: newSubmissionId(), result: null });
      const fbRef = useRef(null); fbRef.current = fbForm;
      // refresh bar (in-memory only): last success time, next auto-refresh target, failure streak + honest error
      const [refreshState, setRefreshState] = useState({ lastSuccessAt: 0, nextAt: 0, consecutiveFailures: 0, error: '' });
      const [, setRefreshTick] = useState(0);
      // paid fallback (explicit user action only; real Host view after every call, never optimistic)
      const [paidDraft, setPaidDraft] = useState('');
      const [paidError, setPaidError] = useState('');
      const [paidNotice, setPaidNotice] = useState('');

      const loadConsent = useCallback(async () => {
        setConsentError('');
        try { const c = await api.getConsent(); setConsent(c); return c; } catch (e) { setConsentError(String(e.message || e)); return null; }
      }, []);

      const loadSelected = useCallback(async (id, report) => {
        if (!id) { setData(null); return; }
        try { const d = await api.getTask(id, sid); setData(d); setError(''); } catch (e) { if (report) report.failures += 1; setError(String(e.message || e)); }
      }, [sid]);
      const loadEvidence = useCallback(async (id, report) => {
        if (!id) { setEvidence(null); return; }
        try { const ev = await api.getEvidence(id, sid); setEvidence(ev); setEvidenceError(''); } catch (e) { if (report) report.failures += 1; if (e && e.code === 'consent_required') { loadConsent(); } setEvidenceError(String(e.message || e)); }
      }, [sid, loadConsent]);
      const loadAuto = useCallback(async (report) => {
        try { const a = await api.getAutoAdvance(sid); setAutoAdvance(a); } catch (e) { if (report) report.failures += 1; if (e && e.code === 'consent_required') loadConsent(); }
        try { const f = await api.getAutoFeedback(sid); setAutoFeedback(f); } catch (e) { if (report) report.failures += 1; if (e && e.code === 'consent_required') loadConsent(); }
      }, [sid, loadConsent]);
      // Automatic off-peak: always read the real Host view (never optimistically flip the checkbox).
      const loadPeak = useCallback(async (report) => {
        try { const p = await api.getPeak(sid); setPeak(p); setPeakError(''); }
        catch (e) {
          if (report) report.failures += 1;
          if (e && e.code === 'consent_required') loadConsent();
          setPeak(null);
          setPeakError(makeT(UI_LANG.get().lang)('set.throttleLoadFail', { err: diagText(String((e && e.message) || e), UI_LANG.get().lang, 'common.unknownError') }));
        }
      }, [sid, loadConsent]);
      const loadModels = useCallback(async (report) => {
        try { const r = await api.getModels(sid); setModels(r); } catch (e) { if (report) report.failures += 1; setModels({ ok: false, error: String(e.message || e), allowed: [], roles: {} }); if (e && e.code === 'consent_required') loadConsent(); }
      }, [sid, loadConsent]);
      const loadSeats = useCallback(async (id, opts, report) => {
        if (!id) { setSeats(null); setSeatError(''); return null; }
        try {
          const r = await api.getSeats(id, sid);
          // Skip overwriting while the user is editing the form or a seat action is in flight (5s poll must not clobber input/notices).
          if (opts && opts.skipIfEditing === true && (seatUiRef.current.formOpen === true || seatUiRef.current.busy === true)) return null;
          setSeats(r); setSeatError(''); return r;
        } catch (e) {
          if (e && e.code === 'consent_required') loadConsent();
          if (opts && opts.skipIfEditing === true && (seatUiRef.current.formOpen === true || seatUiRef.current.busy === true)) return null;
          if (report) report.failures += 1;
          const err = { ok: false, error: String((e && e.message) || e || makeT(UI_LANG.get().lang)('rt.seatsUnavailable')) };
          setSeats(err); setSeatError(err.error); return err;
        }
      }, [sid, loadConsent]);
      const loadTasks = useCallback(async (report) => {
        try {
          const res = await api.getTasks(sid); const ts = res.tasks || []; setTasks(ts); setError('');
          const prev = selectedRef.current;
          const next = (prev && ts.some(tk => tk.id === prev)) ? prev : (ts[0] ? ts[0].id : '');
          if (next !== selectedRef.current) { selectedRef.current = next; setSelected(next); }
          setLoading(false);
          return next;
        } catch (e) { if (report) report.failures += 1; if (e && e.code === 'consent_required') loadConsent(); setError(String(e.message || e)); setLoading(false); return selectedRef.current; }
      }, [sid, loadConsent]);
      const refreshAll = useCallback(async () => {
        const report = { failures: 0 };
        try {
          const id = await loadTasks(report);
          const cur = id || selectedRef.current;
          await Promise.all([loadSelected(cur, report), loadEvidence(cur, report), loadAuto(report), loadPeak(report), loadModels(report), loadSeats(cur, { skipIfEditing: true }, report)]);
        } catch (e) { report.failures += 1; }
        const now = Date.now();
        if (report.failures === 0) setRefreshState({ lastSuccessAt: now, nextAt: now + REFRESH_INTERVAL_MS, consecutiveFailures: 0, error: '' });
        else setRefreshState((p) => ({ lastSuccessAt: p.lastSuccessAt, nextAt: now + REFRESH_INTERVAL_MS, consecutiveFailures: (p.consecutiveFailures || 0) + 1, error: refreshFailText() }));
      }, [loadTasks, loadSelected, loadEvidence, loadAuto, loadPeak, loadModels, loadSeats]);

      // initial consent read
      useEffect(() => {
        let alive = true;
        loadConsent().then((c) => { if (!alive) return; if (c && c.status === 'accepted') refreshAll(); });
        return () => { alive = false; };
      }, [loadConsent, refreshAll]);
      // single 1s ticker (only while consented): redraws the countdown every second and refreshes every 5 ticks.
      useEffect(() => {
        if (!consent || consent.status !== 'accepted') return;
        refreshAll();
        let ticks = 0;
        const tmr = setInterval(() => {
          ticks += 1;
          setRefreshTick((n) => n + 1);
          if (ticks % 5 === 0) refreshAll();
        }, REFRESH_TICK_MS);
        return () => clearInterval(tmr);
      }, [consent && consent.status, refreshAll]);
      // returning to the foreground refreshes immediately (no toast, no popup)
      useEffect(() => {
        if (!consent || consent.status !== 'accepted') return;
        if (typeof document === 'undefined' || !document || typeof document.addEventListener !== 'function') return;
        const onVisible = () => { try { if (document.visibilityState === 'visible') refreshAll(); } catch { /* ignore */ } };
        document.addEventListener('visibilitychange', onVisible);
        return () => { try { document.removeEventListener('visibilitychange', onVisible); } catch { /* ignore */ } };
      }, [consent && consent.status, refreshAll]);
      // rules editor tracks the selected task
      useEffect(() => {
        if (data && data.id !== rulesFor) { setRulesText((data.reviewRules) || ''); setRulesFor(data.id); setRulesSaved(false); }
      }, [data, rulesFor]);
      // when a new task is selected, reset expansion to defaults (current phase open, groups folded)
      useEffect(() => {
        setPhaseOpen({}); setGroupOpen({}); setPlanOpen(false); setConfirmItem(null);
        setEvSummaryOpen({}); setEvLinksOpen({});
        setSeatForm({ open: false, name: '', angle: '', prompt: '' }); setSeatMsg(''); setSeatNotice(''); setSeatError(''); seatUiRef.current = { ...seatUiRef.current, formOpen: false };
      }, [selected]);
      useEffect(() => { selectedRef.current = selected; }, [selected]);
      useEffect(() => { seatUiRef.current = { formOpen: seatForm.open === true, busy: seatBusy === true }; }, [seatForm.open, seatBusy]);

      function setTab(next) { if (TAB_IDS.includes(next)) setTabState(next); }
      function changePref(key, value) {
        if (key === 'langPref') {
          // Persist (validated) + notify every language surface; language switches never reset tab/expansion/inputs.
          UI_LANG.setPref(value);
          setPrefs((prev) => ({ ...prev, langPref: LANG_PREFS.includes(value) ? value : 'auto' }));
          return;
        }
        setPrefs((prev) => { const next = { ...prev, [key]: value }; savePrefs(next); return next; });
      }
      // executionView (Host) wins over the legacy execution field when both exist.
      function planSourceItems() {
        const ev = data && data.executionView;
        if (ev && typeof ev === 'object' && Array.isArray(ev.items)) return ev.items;
        return (data && data.execution && Array.isArray(data.execution.items)) ? data.execution.items : [];
      }
      function togglePhase(id) { setPhaseOpen((prev) => ({ ...prev, [id]: !(prev[id] !== undefined ? prev[id] === true : (activePhaseIndex(safeDerivePlan(planSourceItems())) === id || false)) })); }

      async function doAccept() { if (!canAcceptConsent(consent, consentUi.checked) || accepting) return; setAccepting(true); setConsentError(''); try { const c = await api.postConsent({ action: 'accept', version: consent.termsVersion, hash: consent.termsHash, checkbox: true }); setConsent(c); setConsentUi((u) => nextConsentUi(u, { type: 'accepted' })); if (c.status === 'accepted') { refreshAll(); } } catch (e) { setConsentError(String(e.message || e)); } finally { setAccepting(false); } }
      async function doDecline() { setAccepting(true); setConsentError(''); try { const c = await api.postConsent({ action: 'decline' }); setConsent(c); setConsentUi((u) => nextConsentUi(u, { type: 'decline' })); } catch (e) { setConsentError(String(e.message || e)); } finally { setAccepting(false); } }

      const mode = (!consent && consentError) ? 'unavailable' : consentMode(consent, { reopen: consentUi.reopen });
      if (mode !== 'accepted') {
        return h('div', { lang: lang === 'en' ? 'en' : 'zh-CN', 'data-prw-root': 'true', 'data-prw-lang': lang, style: { padding: '10px', color: COL.text, fontSize: FS.sub, lineHeight: 1.55, height: '100%', overflowY: 'auto', background: COL.bg, boxSizing: 'border-box' } },
          h('style', { key: 'prw-css' }, PANEL_CSS),
          renderConsentGate({ lang, mode, consent, checked: consentUi.checked, canAccept: canAcceptConsent(consent, consentUi.checked), accepting, error: consentError, onCheck: (checked) => setConsentUi((u) => nextConsentUi(u, { type: 'check', checked })), onAccept: doAccept, onDecline: doDecline, onReopen: () => setConsentUi((u) => nextConsentUi(u, { type: 'reopen' })), onReload: () => loadConsent().then((c) => { if (c && c.status === 'accepted') refreshAll(); }) }));
      }

      // ----- business handlers (only reachable after consent accepted) -----
      function freeErrorText(e) {
        const code = e && e.code ? String(e.code) : '';
        if (code && FREE_ACTION_ERRORS[code]) return t(FREE_ACTION_ERRORS[code]);
        return String((e && e.message) || e || t('common.operationIncomplete'));
      }
      async function refreshFreeViews() {
        // Always re-read the real Host view after an action; never flip local state optimistically.
        let ok = true;
        try { const r = await api.getModels(sid); setModels(r); } catch { ok = false; /* keep previous real view; 5s polling reloads */ }
        if (selectedRef.current) { try { const d = await api.getTask(selectedRef.current, sid); setData(d); } catch { ok = false; } }
        // an explicit action also counts as a refresh of the shown data
        const now = Date.now();
        if (ok) setRefreshState({ lastSuccessAt: now, nextAt: now + REFRESH_INTERVAL_MS, consecutiveFailures: 0, error: '' });
      }
      async function toggleFreePrw(enabled) {
        if (saving) return;
        if (enabled === true && !selected) { setFreeError(t('err.pickProjectForFree')); return; }
        setSaving(true); setError(''); setFreeError('');
        try {
          const r = await api.setFreePrw(selected || undefined, sid, enabled === true);
          if (r && r.ok === false) setFreeError(String(r.error || t('err.freeNotEnabled')));
        } catch (e) { setFreeError(freeErrorText(e)); }
        finally { await refreshFreeViews(); setSaving(false); }
      }
      async function freePrwAction(action, role, route) {
        if (saving) return;
        setSaving(true); setError(''); setFreeError('');
        try {
          if (action === 'adopt') {
            if (!role || !route) { setFreeError(t('err.candidateMissing')); return; }
            const r = await api.saveModel(sid, role, route);
            if (r && r.ok === false) setFreeError(String(r.error || t('err.modelChangeIncomplete')));
            setModels(r);
            return;
          }
          const r = await api.freePrwAction(selected || undefined, sid, action);
          if (r && r.ok === false) {
            const code = r.code ? String(r.code) : '';
            setFreeError((code && FREE_ACTION_ERRORS[code]) ? t(FREE_ACTION_ERRORS[code]) : String(r.error || r.code || t('common.operationIncomplete')));
          }
        } catch (e) { setFreeError(freeErrorText(e)); }
        finally { await refreshFreeViews(); setSaving(false); }
      }
      async function changeModel(role, value) {
        if (saving) return;
        setSaving(true); setError(''); setFreeError('');
        try {
          let route = 'default'; if (value && value !== 'default') { try { route = JSON.parse(value); } catch { route = value; } }
          const r = await api.saveModel(sid, role, route);
          if (r && r.ok === false) setFreeError(String(r.error || t('err.modelChangeIncomplete')));
          setModels(r);
        } catch (e) { setFreeError(freeErrorText(e)); try { const r = await api.getModels(sid); setModels(r); } catch { /* ignore */ } }
        finally { setSaving(false); }
      }
      function changePaidFallback(value) { setPaidDraft(typeof value === 'string' ? value : ''); setPaidError(''); setPaidNotice(''); }
      async function savePaidFallback() {
        if (saving) return;
        setPaidError(''); setPaidNotice('');
        let route = null;
        if (paidDraft) { try { route = JSON.parse(paidDraft); } catch { route = null; } }
        if (!route || typeof route.provider !== 'string' || typeof route.model !== 'string' || !route.provider || !route.model) { setPaidError(t('err.pickFallbackFirst')); return; }
        setSaving(true);
        try {
          // Validate against the LIVE Host view first; never update the route locally before the Host confirms.
          let live = null;
          try { live = await api.getModels(sid); } catch (e) { setPaidError(t('err.liveModelsUnreadable', { err: String((e && e.message) || e) })); return; }
          if (live) setModels(live);
          if (!live || live.ok === false || live.error) { setPaidError(t('err.modelsReadFailNotSavedBase') + (live && live.error ? t('err.detailColon', { detail: String(live.error) }) : '')); return; }
          if (live.allowedStatus !== 'ok') { setPaidError(t('err.noLiveAllowed', { status: String(live.allowedStatus || 'unknown') })); return; }
          if (live.writable === false) { setPaidError(t('err.readonlyPaid')); return; }
          const allowedRoutes = Array.isArray(live.allowed) ? live.allowed : [];
          if (!allowedRoutes.some(x => x && x.provider === route.provider && x.model === route.model)) { setPaidError(t('err.routeNotListedNotSaved')); return; }
          const r = await api.setPaidFallback(sid, route);
          if (r && r.ok === false) { setPaidError(t('err.saveFailed', { err: String(r.error || t('common.unknownError')) })); return; }
          setModels(r);
          setPaidDraft('');
          setPaidNotice(t('err.paidSaved', { route: route.provider + ' / ' + route.model }));
        } catch (e) {
          setPaidError(t('err.saveFailed', { err: String((e && e.message) || e || t('common.unknownError')) }));
          try { const r = await api.getModels(sid); setModels(r); } catch { /* keep last real view */ }
        } finally { setSaving(false); }
      }
      // Automatic off-peak toggle: POST set-auto; on 400/403/409/network failure keep the Host-proven previous value
      // (the checkbox is driven by `peak.auto`, so a failure leaves/rolls it back) and show the error.
      async function togglePeakAuto(enabled) {
        if (saving) return;
        setSaving(true); setError(''); setPeakActionError('');
        try {
          const r = await api.setPeakAuto(sid, enabled === true);
          if (r && r.ok === false) setPeakActionError(t('set.throttleSaveFail', { err: diagText(String(r.error || r.code || t('common.unknownError')), lang, 'common.unknownError') }));
          else if (r && typeof r === 'object') { setPeak(r); setPeakError(''); }
          else setPeakActionError(t('set.throttleSaveFail', { err: t('common.unknownError') }));
        } catch (e) { setPeakActionError(t('set.throttleSaveFail', { err: diagText(String((e && e.message) || e), lang, 'common.unknownError') })); }
        finally { setSaving(false); }
      }
      // ----- roundtable seat handlers (real API; response view is the graph of truth; never optimistic) -----
      function seatErrText(e) {
        const code = e && e.code ? String(e.code) : '';
        const map = {
          roundtable_seat_name_taken: 'err.seatNameTaken', roundtable_seats_limit: 'err.seatsLimit', roundtable_seat_fixed: 'err.seatFixed',
          roundtable_seat_not_found: 'err.seatNotFound', roundtable_seats_corrupt: 'err.seatsCorrupt', roundtable_seat_invalid: 'err.seatInvalid',
          roundtable_seat_action_invalid: 'err.seatActionInvalid', roundtable_seats_scope_unavailable: 'err.seatsScope', roundtable_seats_task_unavailable: 'err.seatsTaskUnavailable',
        };
        if (code && map[code]) return t(map[code]);
        return String((e && e.message) || e || t('common.operationIncomplete'));
      }
      async function refreshSeatsNow(id) { const cur = id || selectedRef.current; if (cur) await loadSeats(cur, { skipIfEditing: false }); }
      async function addSeat() {
        if (seatBusy) return;
        const name = String(seatForm.name || '').trim();
        const angle = String(seatForm.angle || '').trim();
        const prompt = String(seatForm.prompt || '').trim();
        if (!name || !angle) { setSeatMsg(t('err.seatNeedNameAngle')); return; }
        const cur = seats && seats.ok !== false && Array.isArray(seats.seats) ? seats.seats : [];
        const norm = (v) => String(v || '').trim().toLowerCase();
        const nn = norm(name);
        if (nn === '主持人' || nn === 'lead' || cur.some((s) => norm(s.name) === nn)) { setSeatMsg(t('err.seatNameTaken')); return; }
        const id = selectedRef.current; if (!id) { setSeatError(t('err.pickProject')); return; }
        setSeatBusy(true); setSeatMsg(''); setSeatError(''); setSeatNotice('');
        try {
          const r = await api.seatAction(id, sid, { action: 'add', name, angle, prompt });
          setSeats(r); setSeatForm({ open: false, name: '', angle: '', prompt: '' }); setSeatNotice(t('err.seatAdded', { name }));
        } catch (e) { setSeatMsg(seatErrText(e)); await refreshSeatsNow(id); }
        finally { setSeatBusy(false); }
      }
      async function toggleSeat(seatId, enabled) {
        if (seatBusy) return;
        const id = selectedRef.current; if (!id) return;
        const cur = seats && seats.ok !== false && Array.isArray(seats.seats) ? seats.seats : [];
        const seat = cur.find((s) => s.id === seatId);
        if (!seat || seat.fixed === true || seat.kind === 'default') return;
        setSeatBusy(true); setSeatError(''); setSeatNotice(''); setSeatMsg('');
        try {
          const r = await api.seatAction(id, sid, { action: 'toggle', seatId, enabled: enabled === true });
          setSeats(r); setSeatNotice(enabled === true ? t('err.seatEnabled', { name: seat.name }) : t('err.seatDisabled', { name: seat.name }));
        } catch (e) { setSeatError(seatErrText(e)); await refreshSeatsNow(id); }
        finally { setSeatBusy(false); }
      }
      async function removeSeat(seatId) {
        if (seatBusy) return;
        const id = selectedRef.current; if (!id) return;
        const cur = seats && seats.ok !== false && Array.isArray(seats.seats) ? seats.seats : [];
        const seat = cur.find((s) => s.id === seatId);
        if (!seat || seat.fixed === true || seat.kind === 'default') return;
        setSeatBusy(true); setSeatError(''); setSeatNotice(''); setSeatMsg('');
        try {
          const r = await api.seatAction(id, sid, { action: 'remove', seatId });
          setSeats(r); setSeatNotice(t('err.seatRemoved', { name: seat.name }));
        } catch (e) { setSeatError(seatErrText(e)); await refreshSeatsNow(id); }
        finally { setSeatBusy(false); }
      }
      async function toggleAutoAdvance(enabled) { setSaving(true); setError(''); try { const a = await api.setAutoAdvance(sid, enabled); setAutoAdvance({ ...(autoAdvance || {}), ...a }); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function toggleAutoFeedback(enabled) { setSaving(true); setError(''); try { const a = await api.setAutoFeedback(sid, enabled); setAutoFeedback(a); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function retryFeedbackNow() { setSaving(true); setRetryMessage(''); try { const r = await api.retryFeedback(sid); const rs = r.results || []; setRetryMessage(r.ok ? t('err.retryDone', { n: rs.length, status: rs.length ? t('err.retryStatusWrap', { status: rs.map(x => (x.status || 'skipped')).join(', ') }) : '' }) : t('err.retryIncomplete')); const f = await api.getAutoFeedback(sid); setAutoFeedback(f); } catch (e) { setRetryMessage(t('err.retryFailed', { err: String(e.message || e) })); } finally { setSaving(false); } }
      async function retryRecord(fp, confirmRepost) { setSaving(true); setRetryMessage(''); try { const r = await api.retryFeedback(sid, fp, confirmRepost === true); const x = r.result || {}; setRetryMessage(t('err.retryResult', { status: safeText(x.status || t('status.done')), err: x.error ? t('err.parenItem', { text: safeText(x.error) }) : '', confirm: x.needsConfirm ? t('err.retryNeedsConfirm') : '', reconcile: x.reconcile ? t('err.retryReconcile', { value: safeText(x.reconcile) }) : '' })); const f = await api.getAutoFeedback(sid); setAutoFeedback(f); } catch (e) { setRetryMessage(t('err.retryFailed', { err: String(e.message || e) })); } finally { setSaving(false); } }
      async function submitLog(ev) { ev.preventDefault(); if (!selected || !logForm.message.trim()) return; setSaving(true); setError(''); try { await api.appendLog({ id: selected, sessionId: sid, actor: logForm.actor, type: logForm.type, message: logForm.message, evidence: logForm.evidence }); setLogForm((f) => ({ ...f, message: '', evidence: '' })); await loadSelected(selected); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function saveRules(ev) { ev.preventDefault(); if (!selected) return; setSaving(true); setError(''); setRulesSaved(false); try { await api.saveReviewRules(selected, sid, rulesText); setRulesSaved(true); await loadSelected(selected); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function submitFeedback() {
        const f = fbRef.current;
        if (!selected) { setError(t('err.feedbackPickProject')); return; }
        if (!f.title.trim() || !f.description.trim()) { setError(t('err.feedbackRequired')); return; }
        if (!f.submissionId || !UUID_RE.test(f.submissionId)) { setFbForm((p) => ({ ...p, submissionId: newSubmissionId() })); setError(t('err.feedbackResetId')); return; }
        setSaving(true); setError('');
        try {
          const res = await api.saveFeedback({ sessionId: sid, projectId: selected, type: f.type, title: f.title, description: f.description, steps: f.steps, expected: f.expected, contact: f.contact, consent: true, submissionId: f.submissionId });
          setFbForm((p) => ({ ...p, result: res, submissionId: (res.upload && res.upload.status === 'uploaded') ? newSubmissionId() : p.submissionId }));
        } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); }
      }
      function toggleEvidenceSummary(key) { setEvSummaryOpen((p) => ({ ...p, [key]: !(p[key] === true) })); }
      function toggleEvidenceLinks(key) { setEvLinksOpen((p) => ({ ...p, [key]: !(p[key] === true) })); }
      function jumpEvidence(ref) {
        const key = canonicalKeyOf(ref); if (!key) return;
        setTab('evidence');
        setEvSummaryOpen((p) => ({ ...p, [key]: true }));
        if (!evidence || !(evidence.items || []).some(it => it.key === key && it.summary)) setEvLinksOpen((p) => ({ ...p, [key]: true }));
      }
      function requestOpenLocal(item) { if (!item || item.state !== 'present' || !item.openable) return; setConfirmItem(item); }
      function confirmOpenLocal() {
        const item = confirmItem; setConfirmItem(null); if (!item) return;
        try {
          const addr = evidenceAddress(sid, item.workspacePath || '');
          const opts = item.line ? { params: { line: item.line } } : {};
          if (actions && typeof actions.openResource === 'function') actions.openResource(addr, opts);
          else if (typeof fallbackOpenResource === 'function') fallbackOpenResource(addr, opts);
          else setEvidenceError(t('err.previewUnavailable'));
        } catch (e) { setEvidenceError(t('err.openFailed', { err: String(e.message || e) })); }
      }

      // derived data for pages
      const rawExec = data && data.execution && Array.isArray(data.execution.items) ? data.execution : null;
      const execView = data && data.executionView && typeof data.executionView === 'object' ? data.executionView : null;
      const derivedItems = execView ? safeDerivePlan(execView.items) : (rawExec ? safeDerivePlan(rawExec.items) : null);
      const logs = data && Array.isArray(data.log) ? [...data.log].reverse() : [];
      const s = data && data.status ? data.status : null;
      const currentTab = tab;
      const selectStyle = { maxWidth: '100%', minWidth: 0, flex: '1 1 150px', ...inputStyle, width: 'auto' };
      const compact = prefs.compact === true;
      const nowMs = Date.now();
      const lastAt = Number(refreshState.lastSuccessAt) || 0;
      const nextAt = Number(refreshState.nextAt) || 0;
      const nextIn = refreshState.error ? null : (nextAt > 0 ? Math.max(0, Math.ceil((nextAt - nowMs) / 1000)) : null);
      const stale = lastAt > 0 && (nowMs - lastAt > REFRESH_STALE_MS || Number(refreshState.consecutiveFailures) >= 2);

      function openRunLog() { setTabState('settings'); setTimeout(() => { try { const r = document.querySelector('[data-prw-runlog]'); const b = document.querySelector('[data-prw-backstage]'); if (r) r.open = true; if (b) b.open = true; } catch { /* ignore */ } }, 30); }
      const header = h('div', { key: 'header' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: FS.panel, flex: '1 1 auto', minWidth: 0, wordBreak: 'break-word' } }, t('tab.project')),
          // Single language toggle button (zh <-> en), visible on every tab; the default (no manual choice) follows DSH read-only.
          (() => {
            const nextLang = lang === 'en' ? 'zh' : 'en';
            const label = nextLang === 'zh' ? t('lang.btnZh') : t('lang.btnEn');
            const switchLabel = nextLang === 'zh' ? t('lang.switchZh') : t('lang.switchEn');
            return h('button', { key: 'lang-toggle', type: 'button', className: 'prw-lang-toggle', 'data-prw-lang-toggle': 'true', 'data-prw-lang-next': nextLang, 'aria-label': switchLabel, title: switchLabel, onClick: () => { changePref('langPref', nextLang); } }, label);
          })(),
          h('button', { type: 'button', 'data-prw-refresh-now': 'true', style: { ...smallBtn, whiteSpace: 'normal' }, onClick: () => { refreshAll(); } }, t('refresh.button'))),
        h('div', { 'data-prw-refresh-bar': 'true', style: { color: COL.muted, fontSize: FS.small, marginTop: '2px', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' } },
          h('span', { 'data-prw-refresh-last': 'true' }, t('refresh.lastPrefix') + (lastAt > 0 ? fmtHms(lastAt) : '—') + t('refresh.next') + (nextIn === null ? '—' : nextIn + 's')),
          stale ? h('span', { 'data-prw-refresh-stale': 'true', style: { ...chipStyle, color: COL.warn, borderColor: COL.warn } }, t('refresh.stale')) : null),
        refreshState.error ? h('div', { 'data-prw-refresh-error': 'true', role: 'alert', style: { color: COL.warn, fontSize: FS.small, marginTop: '2px', lineHeight: 1.55 } }, t('refresh.fail')) : null,
        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', margin: '8px 0 4px', flexWrap: 'wrap' } },
          h('span', { style: { color: COL.muted, fontSize: FS.body } }, t('project.selectLabel')),
          tasks.length ? h('select', { value: selected, onChange: (e) => setSelected(e.target.value), style: selectStyle, 'aria-label': t('project.pickAria') }, tasks.map(tk => { const wc = Number(tk && tk.warningCount); const flagged = (Number.isFinite(wc) && wc > 0) || (tk && tk.degraded === true); return h('option', { key: tk.id, value: tk.id, title: flagged ? t('project.taskWarnTitle', { n: Number.isFinite(wc) && wc > 0 ? wc : 0 }) : undefined }, safeText(tk.title || tk.id) + ' · ' + (tk.percent || 0) + '%' + (flagged ? ' ⚠' : '')); }))
            : h('span', { style: { color: COL.muted, fontSize: FS.body } }, loading ? t('common.loading') : t('project.noTasks'))),
        error ? h('div', { role: 'alert', style: { color: COL.error, margin: '6px 0', whiteSpace: 'pre-wrap', fontSize: FS.body, wordBreak: 'break-word' } }, diagText(error, lang, 'common.operationIncomplete')) : null,
        !tasks.length && !loading ? h('div', { style: { ...boxStyle, color: COL.muted, wordBreak: 'break-word' } }, t('project.createHint')) : null,
        h('div', { role: 'tablist', 'aria-label': t('aria.tabs'), style: { display: 'flex', gap: '2px', borderBottom: '1px solid ' + COL.border, margin: '6px 0 8px', flexWrap: 'wrap' } },
          TABS.map(tb => h('button', { key: tb.id, type: 'button', role: 'tab', 'aria-selected': currentTab === tb.id, 'data-prw-tab': tb.id, onClick: () => setTab(tb.id), style: { font: 'inherit', fontSize: FS.item, padding: '5px 9px', border: 'none', borderBottom: currentTab === tb.id ? '2px solid ' + COL.brand : '2px solid transparent', background: 'transparent', color: currentTab === tb.id ? COL.brand : COL.muted, fontWeight: currentTab === tb.id ? 700 : 400, cursor: 'pointer', whiteSpace: 'normal' } }, t(tb.key)))));

      let page = null;
      if (currentTab === 'project') {
        page = renderProjectPage({
          lang, status: s, fullExecution: rawExec, execution: derivedItems, executionView: execView, warnings: (data && Array.isArray(data.warnings)) ? data.warnings : [], degraded: !!(data && data.degraded === true), loading, selected, prefs, phaseOpen, groupOpen, planOpen,
          onTogglePhase: (id) => setPhaseOpen((p) => { const src = safeDerivePlan(planSourceItems()); return { ...p, [id]: !(p[id] !== undefined ? p[id] === true : (activePhaseIndex(src) === src.findIndex(x => String(x.id) === String(id)))) }; }),
          onToggleGroup: (id) => setGroupOpen((p) => ({ ...p, [id]: !(p[id] === true) })),
          onTogglePlan: () => setPlanOpen((v) => !v), onEvidenceJump: jumpEvidence, onOpenRunLog: openRunLog,
        });
      } else if (currentTab === 'roundtable') {
        page = renderRoundtablePage({
          lang, seats, selected, loading, error: seatError, notice: seatNotice, msg: seatMsg, busy: seatBusy, form: seatForm,
          onToggleForm: () => setSeatForm((f) => ({ ...f, open: !(f.open === true) })),
          onFormChange: (patch) => setSeatForm((f) => ({ ...f, ...patch })),
          onCancelForm: () => { setSeatForm({ open: false, name: '', angle: '', prompt: '' }); setSeatMsg(''); },
          onAddSeat: addSeat, onToggleSeat: toggleSeat, onRemoveSeat: removeSeat,
        });
      } else if (currentTab === 'evidence') {
        page = renderEvidencePage({ lang, evidence: evidenceError ? null : evidence, evidenceError, loading, ui: { evSummaryOpen, evLinksOpen }, onToggleEvidenceSummary: toggleEvidenceSummary, onToggleEvidenceLinks: toggleEvidenceLinks, onRequestOpen: requestOpenLocal });
      } else {
        page = renderSettingsPage({
          lang, status: s, prefs, autoAdvance, autoFeedback, peak, peakError: peakActionError || peakError, onTogglePeakAuto: togglePeakAuto, consent, saving, retryMessage, models, freeError, watchdogLog: (data && data.watchdogLog) || [], onChangeModel: changeModel, logs, logForm, rulesText, rulesSaved, selected, fbForm, fbResult: fbForm.result,
          paidDraft, paidError, paidNotice, onChangePaidFallback: changePaidFallback, onSavePaidFallback: savePaidFallback,
          onChangePref: changePref, onToggleFreePrw: toggleFreePrw, onRevalidateFreePrw: () => freePrwAction('revalidate'), onAdoptCandidate: (role, route) => freePrwAction('adopt', role, route), onToggleAutoAdvance: toggleAutoAdvance, onToggleAutoFeedback: toggleAutoFeedback, onRetryFeedback: retryFeedbackNow, onRetryRecord: retryRecord,
          onSubmitLog: submitLog, onLogForm: setLogForm, onSaveRules: saveRules, onRulesText: (v) => { setRulesText(v); setRulesSaved(false); }, onFbForm: (next) => setFbForm(next), onSubmitFeedback: submitFeedback,
        });
      }

      const confirm = confirmItem && currentTab === 'evidence' ? renderConfirmGate({ item: confirmItem, lang, onCancel: () => setConfirmItem(null), onConfirm: confirmOpenLocal }) : null;

      return h('div', { 'data-prw-consent': 'accepted', 'data-prw-root': 'true', lang: lang === 'en' ? 'en' : 'zh-CN', 'data-prw-lang': lang, style: { padding: '10px', color: COL.text, fontSize: FS.sub, lineHeight: 1.55, height: '100%', overflowY: 'auto', background: COL.bg, boxSizing: 'border-box', overflowX: 'hidden', ...(compact ? { lineHeight: 1.4 } : {}) } },
        h('style', { key: 'prw-css' }, PANEL_CSS), header, confirm, h('div', { 'data-prw-tabpanel': currentTab }, page));
    }

    // Header button factory: only the explicit daily-mode preset suppresses the PRW entry.
    // Sidebar chip title seat: DSH captures sidebarRightTabs.register().title at open time, so the live chip text
    // must come from this registered title seat, which subscribes to UI_LANG (local pref + DSH locale changes).
    function PaneTitle() {
      const ui = useUiLang();
      return makeT(ui.lang)('tab.project');
    }
    function makeHeaderButton(ctx) {
      return function HeaderButton(props) {
        const ui = useUiLang();
        const useSessions = props && props.useSessions;
        const preset = typeof useSessions === 'function' ? useSessions((state) => sessionPresetOf(state, props ? props.sessionId : '')) : undefined;
        if (isDailyModeSessionPreset(preset)) return null;
        const t = makeT(ui.lang);
        return h('button', { type: 'button', title: t('header.open'), 'aria-label': t('header.open'), onClick: () => ctx.sidebarRight.openTab('prw-progress'), style: { font: 'inherit', fontSize: FS.body, padding: '2px 9px', border: '1px solid currentColor', borderRadius: '7px', background: 'transparent', color: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap' } }, t('header.label'));
      };
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        try { if (ctx.sidebarRight && typeof ctx.sidebarRight.openResource === 'function') fallbackOpenResource = (address, options) => ctx.sidebarRight.openResource(address, options); } catch { /* ignore */ }
        // "Follow DSH" language source: read-only binding to the Client locale service (never setLocale / never write DSH settings).
        try {
          const bindLocale = (loc) => {
            if (!loc || typeof loc.getSnapshot !== 'function') return;
            const syncLocale = () => { try { const snap = loc.getSnapshot(); if (snap && typeof snap.active === 'string') UI_LANG.setDshLocale(snap.active); } catch { /* ignore */ } };
            syncLocale();
            if (typeof loc.subscribe === 'function') { const off = loc.subscribe(syncLocale); if (typeof ctx.effect === 'function') ctx.effect(() => off); }
          };
          if (ctx.locale) bindLocale(ctx.locale);
          else if (typeof ctx.inject === 'function') ctx.inject(['locale'], (sub) => { try { bindLocale(sub && sub.locale ? sub.locale : null); } catch { /* ignore */ } });
        } catch { /* locale service unavailable -> fall back to documentElement.lang -> Chinese */ }
        const HeaderButton = makeHeaderButton(ctx);
        ctx.effect(() => ctx.sidebarRightTabs.register({ id: 'prw:progress', kind: 'prw-progress', title: () => makeT(UI_LANG.get().lang)('tab.project') }));
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'prw:progress' }, ProgressPanel));
        ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'prw:progress' }, PaneTitle));
        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'prw-progress-open', order: 50, label: 'PRW' }, HeaderButton));
      },
      __test: { deriveRunRecords, deriveOutputChecks, renderOutputChecks, ocShortTitle, fmtClock, fmtLogTime,
        sessionPresetOf, isDailyModeSessionPreset, ProgressPanel, PrwProgressBody, makeHeaderButton, PaneTitle,
        derivePlan, overallPct, activePhaseIndex, indexTasks, canonicalKeyOf, evidenceAddress, consentMode, canAcceptConsent, nextConsentUi,
        renderConsentGate, renderProjectPage, renderRoundtablePage, renderEvidencePage, renderEvidenceLink, renderConfirmGate, renderSettingsPage, renderCommunityCard,
        SEAT_KIND_LABEL, RT_HOST_FALLBACK,
        TABS, TAB_IDS, LANG_PREFS, PREFS_KEY, DEFAULT_PREFS, loadPrefs, savePrefs, QQ_GROUP_NUMBER, QQ_GROUP_QR_DATA_URL,
        I18N, I18N_ROWS, makeT, resolveLang, detectDshUiLang, UI_LANG, useUiLang, refreshFailText, stageTextOf, PANEL_CSS, FS,
        freePrwInfo, freeSwitchText, freeBannerText, freeRoleInfo, fmtRoute, FREE_KICKER_FALLBACK, FREE_HONEST_NOTES, FREE_ACTION_ERRORS,
        fmtHms, fmtNum, safeText, asTextList, sanitizePlanItems, safeDerivePlan, normalizeWarnings, displayViewOf, percentLabelOf,
        readableStatusText, normalizeBlockers, friendlyBlockState, renderReadableRow, 
        paidFallbackInfo, paidRoleOf, renderPaidFallbackPanel, explain,
        REFRESH_INTERVAL_MS, REFRESH_TICK_MS, REFRESH_STALE_MS,
      },
    };
  },
});
