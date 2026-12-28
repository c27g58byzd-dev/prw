/* DSH PRW v2 right-sidebar: 项目进度 | 证据池 | 设置 | 留言板, with first-use clickwrap consent gate. Plain React via host module table. */
window.__ModuleLoader__.load({
  id: 'dsh-prw',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const TABS = [
      { id: 'project', label: '项目进度' },
      { id: 'evidence', label: '证据池' },
      { id: 'settings', label: '设置' },
      { id: 'board', label: '留言板' },
    ];
    const PREFS_KEY = 'dsh-prw.ui-prefs.v1';
    const DEFAULT_PREFS = { defaultTab: 'project', defaultExpand: 'current', showDonePhases: true, compact: false, remindDecide: true, remindBlocked: true, remindDone: true };
    const REPO_URL = 'https://github.com/c27g58byzd-dev/prw';
    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    let fallbackOpenResource = null;

    function newSubmissionId() {
      try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID(); } catch { /* fall through */ }
      const hx = () => Math.floor(Math.random() * 16).toString(16);
      let s = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.floor(Math.random() * 16); const v = c === 'x' ? r : (r & 0x3) | 0x8; return v.toString(16); });
      return s;
    }
    function loadPrefs() {
      try { const raw = localStorage.getItem(PREFS_KEY); if (raw) { const j = JSON.parse(raw); if (j && typeof j === 'object') return { ...DEFAULT_PREFS, ...j }; } } catch { /* storage disabled: defaults */ }
      return { ...DEFAULT_PREFS };
    }
    function savePrefs(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ } }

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
      saveReviewRules: (id, sessionId, rules) => apiCall('POST', '/api/prw-progress/review-rules', { id, sessionId, rules }),
      saveFeedback: (payload) => apiCall('POST', '/api/prw-progress/feedback', payload),
      getEvidence: (id, sessionId) => apiCall('GET', '/api/prw-progress/evidence?' + qs({ id, sessionId })),
      getBoard: (sessionId) => apiCall('GET', '/api/prw-progress/board?' + qs({ sessionId })),
      postBoard: (payload) => apiCall('POST', '/api/prw-progress/board', payload),
      getAutoAdvance: (sessionId) => apiCall('GET', '/api/prw-progress/auto-advance?' + qs({ sessionId })),
      setAutoAdvance: (sessionId, enabled) => apiCall('POST', '/api/prw-progress/auto-advance', { sessionId, enabled }),
      getAutoFeedback: (sessionId) => apiCall('GET', '/api/prw-progress/auto-feedback?' + qs({ sessionId })),
      setAutoFeedback: (sessionId, enabled) => apiCall('POST', '/api/prw-progress/auto-feedback', { sessionId, enabled }),
      retryFeedback: (sessionId, fingerprint, confirmRepost) => apiCall('POST', '/api/prw-progress/auto-feedback/retry', { sessionId, fingerprint, confirmRepost: confirmRepost === true }),
    getModels: (sessionId) => apiCall('GET', '/api/prw-progress/models?' + qs({ sessionId })),
    saveModel: (sessionId, role, route) => apiCall('POST', '/api/prw-progress/models', { sessionId, role, route }),
    };

    const COL = {
      text: 'var(--dsw-alias-label-primary)', muted: 'var(--dsw-alias-label-secondary)', bg: 'var(--dsw-alias-bg-base)',
      layer: 'var(--dsw-alias-bg-layer-1)', layer2: 'var(--dsw-alias-bg-layer-2)', border: 'var(--dsw-alias-border-l1)',
      brand: 'var(--dsw-alias-brand-primary)', success: 'var(--dsw-alias-state-success-primary)', error: 'var(--dsw-alias-state-error-primary)', warn: 'var(--dsw-alias-state-warn-primary)',
    };
    const smallBtn = { font: 'inherit', fontSize: '12px', color: COL.text, background: COL.layer2, border: '1px solid ' + COL.border, borderRadius: '6px', padding: '3px 8px', cursor: 'pointer' };
    const boxStyle = { background: COL.layer, border: '1px solid ' + COL.border, borderRadius: '10px', padding: '10px', margin: '8px 0' };
    const inputStyle = { background: COL.layer2, color: COL.text, border: '1px solid ' + COL.border, borderRadius: '6px', padding: '4px 6px', font: 'inherit', fontSize: '12px', boxSizing: 'border-box', width: '100%' };
    const textBtn = { ...smallBtn, background: 'transparent', border: 'none', color: COL.brand, padding: '2px 0', cursor: 'pointer', textAlign: 'left' };
    const chipStyle = { display: 'inline-block', fontSize: '10.5px', padding: '1px 6px', borderRadius: '99px', border: '1px solid ' + COL.border, color: COL.muted, marginRight: '4px' };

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
    function statusLabel(s) { return ({ done: '已完成', running: '进行中', pending: '未开始', blocked: '阻塞', waiting: '等待依赖' })[s] || '未开始'; }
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
    function counterText(n) { const v = Number(n) || 0; return v ? String(v) + ' 项' : '0 项'; }

    // ---------- pure renderers (used by the stateful component and directly by Node UI tests) ----------
    function toneBadge(text, color) { return h('span', { style: { ...chipStyle, color, borderColor: color } }, text); }
    function progressBar(pct, color) { return h('div', { style: { height: '6px', background: COL.layer2, borderRadius: '99px', overflow: 'hidden', marginTop: '3px' } }, h('div', { style: { height: '100%', width: Math.max(0, Math.min(100, pct)) + '%', background: color || COL.brand } })); }

    function renderConsentGate(m) {
      const mode = m.mode || consentMode(m.consent, m);
      const terms = (m.consent && Array.isArray(m.consent.terms)) ? m.consent.terms : [];
      if (mode === 'blocked') {
        return h('div', { 'data-prw-consent': 'blocked', role: 'alert', style: { ...boxStyle, borderColor: COL.error } },
          h('strong', null, '插件功能已停用'),
          h('p', { style: { color: COL.muted } }, '你选择了不同意：插件功能已停用，不能继续进入项目进度、证据池、设置或留言板。需要使用时再重新打开并同意；DSH 自身的其他模式不受影响。'),
          h('button', { type: 'button', style: smallBtn, onClick: m.onReopen }, '重新查看并同意'));
      }
      if (mode === 'unavailable') {
        return h('div', { 'data-prw-consent': 'unavailable', role: 'alert', style: { ...boxStyle, borderColor: COL.error } },
          h('strong', null, '同意状态不可用（已停用）'),
          h('p', { style: { color: COL.muted } }, '无法读取本机同意记录或记录已损坏，插件功能保持停用。可重试读取；若仍失败请检查 $DSH_HOME/prw 的读写权限。'),
          m.error ? h('div', { style: { color: COL.error, fontSize: '12px' } }, m.error) : null,
          h('button', { type: 'button', style: smallBtn, onClick: m.onReload }, '重试读取'));
      }
      if (mode === 'loading') return h('div', { 'data-prw-consent': 'loading', style: { ...boxStyle, color: COL.muted } }, '正在读取使用条款…');
      return h('div', { 'data-prw-consent': 'gate', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'prw-consent-title', style: { ...boxStyle, padding: '14px', borderColor: COL.brand } },
        h('div', { style: { color: COL.muted, fontSize: '11px', marginBottom: '4px' } }, '首次使用确认'),
        h('h2', { id: 'prw-consent-title', style: { margin: '0 0 6px', fontSize: '18px' } }, '同意后才能使用'),
        h('p', { style: { color: COL.muted, fontSize: '12px', margin: '0 0 8px' } }, '下面是使用前必须确认的条款；未勾选或选择不同意时，插件功能不可用。同意门只控制 dsh-prw 插件自身的侧栏、接口与后台能力，不会阻止 DSH 自身其他模式或其他插件。'),
        h('div', { 'data-prw-terms': 'true', style: { maxHeight: '300px', overflow: 'auto', border: '1px solid ' + COL.border, borderRadius: '8px', padding: '8px 10px', background: COL.layer2, fontSize: '12px', lineHeight: 1.7 } },
          terms.map((p, i) => h('p', { key: i, style: { margin: '0 0 8px' } }, p))),
        h('label', { style: { display: 'flex', gap: '6px', alignItems: 'flex-start', marginTop: '10px', fontSize: '12px', cursor: 'pointer' } },
          h('input', { type: 'checkbox', role: 'checkbox', 'aria-label': '我已阅读并同意以上使用条款与免责声明', checked: m.checked === true, disabled: m.accepting === true, onChange: (e) => m.onCheck(e.target.checked) }),
          h('span', null, '我已阅读并同意以上使用条款与免责声明')),
        m.error ? h('div', { role: 'alert', style: { color: COL.error, fontSize: '12px', marginTop: '6px' } }, m.error) : null,
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px', flexWrap: 'wrap' } },
          h('button', { type: 'button', style: smallBtn, disabled: m.accepting === true, onClick: m.onDecline }, '不同意，停止使用'),
          h('button', { type: 'button', style: { ...smallBtn, background: COL.brand, color: '#fff', borderColor: COL.brand, opacity: m.canAccept ? 1 : 0.45 }, disabled: !m.canAccept || m.accepting === true, onClick: m.onAccept }, m.accepting ? '保存中…' : '同意并继续')));
    }

    function renderTaskRow(task, map, compact) {
      const waitTarget = task.waitingFor !== undefined ? map[String(task.waitingFor)] : null;
      const waitText = task.waitingFor !== undefined ? ('等 #' + (waitTarget && waitTarget.id !== undefined ? waitTarget.id : task.waitingFor) + ' 完成') : '';
      return h('div', { key: String(task.id), style: { padding: compact ? '4px 0' : '6px 0', borderTop: '1px solid ' + COL.border } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' } },
          h('span', { style: { ...chipStyle, fontWeight: 700 } }, task.status === 'done' ? '✓' : String(task.id)),
          h('span', { style: { fontWeight: 600, fontSize: '12.5px' } }, task.title || ('任务 ' + task.id)),
          waitText ? h('span', { title: waitTarget ? ('等待任务 ' + waitTarget.id + '「' + (waitTarget.title || '') + '」完成') : '等待依赖完成', style: { ...chipStyle, color: COL.warn, borderColor: COL.warn } }, waitText) : null,
          h('span', { 'data-task-status': task.status, style: { ...chipStyle, color: statusTone(task.status), borderColor: statusTone(task.status) } }, statusLabel(task.status)), h('span', { style: { marginLeft: 'auto', fontSize: '11.5px', color: statusTone(task.status), fontWeight: 700 } }, task.pct + '%')),
        task.step ? h('div', { style: { color: COL.muted, fontSize: '11.5px', marginLeft: '2px' } }, task.step) : null,
        h('div', { style: { marginLeft: '2px' } }, progressBar(task.pct, statusTone(task.status))));
    }

    function groupBrief(group) {
      if (group.brief) return group.brief;
      return (group.children || []).map(c => c.step || c.title).filter(Boolean).join('；').slice(0, 140);
    }

    function fmtClock(ms) { if (!ms) return '—'; const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function fmtLogTime(ts) { if (ts === null || ts === undefined || ts === '') return '—'; if (typeof ts === 'string' && /^\d{1,2}:\d{2}$/.test(ts)) return ts; const t = typeof ts === 'number' ? ts : Date.parse(ts); if (!Number.isFinite(t)) return '—'; const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function deriveRunRecords(logs, runtime, watchdogLog) {
  const out = [];
  const mapType = (t) => ({ watchdog: '自检', stage: '阶段', review: 'Review', decision: '决策', issue: '决策', wh: 'WH', task: '任务', project: '阶段', model: '模型', feedback: '反馈' }[t] || t || '记录');
  for (const e of Array.isArray(logs) ? logs : []) {
    if (!e || typeof e !== 'object') continue; const d = e.data && typeof e.data === 'object' ? e.data : null;
    if (d && d.kind === 'run-record') out.push({ ts: Date.parse(e.ts) || 0, time: fmtLogTime(e.ts), type: d.runType || d.category || mapType(e.type), result: d.result || '', summary: d.summary || e.message || '', detail: d.detail || '', files: Array.isArray(d.files) ? d.files.map(String).slice(0, 20) : [], actor: e.actor || '', source: 'task' });
    else if (e.type === 'watchdog') out.push({ ts: Date.parse(e.ts) || 0, time: fmtLogTime(e.ts), type: '自检', result: (d && d.result) || '', summary: e.message || '', detail: '', files: [], actor: e.actor || '', source: 'task' });
    else if (['stage', 'review', 'decision', 'issue', 'wh', 'model', 'feedback', 'task', 'project'].includes(e.type)) out.push({ ts: Date.parse(e.ts) || 0, time: fmtLogTime(e.ts), type: mapType(e.type), result: '', summary: e.message || '', detail: e.evidence ? '证据：' + String(e.evidence) : '', files: e.evidence ? [String(e.evidence)] : [], actor: e.actor || '', source: 'task' });
  }
  for (const w of Array.isArray(watchdogLog) ? watchdogLog : []) { if (!w || typeof w !== 'object') continue; out.push({ ts: Number(w.at) || 0, time: fmtClock(w.at), type: w.result === 'switch' ? '开关' : '自检', result: w.result || '', summary: w.summary || '', detail: w.detail || '', files: w.taskId ? ['execution-plan.json'] : [], actor: '自动推进', source: 'watchdog', taskId: w.taskId || null }); }
  if (runtime && typeof runtime === 'object' && runtime.lastError && runtime.lastError.at) {
    const r = runtime.lastError; const mapped = r.reason === 'stale' ? 'injected' : r.reason;
    if (!out.some(x => x.ts === r.at && x.result === mapped)) out.push({ ts: r.at, time: fmtClock(r.at), type: '自检', result: r.reason, summary: '看门狗异常：' + r.reason + (r.taskId ? '（任务 ' + r.taskId + '）' : ''), detail: '', files: [], actor: '自动推进', source: 'runtime' });
  }
  const seen = new Set(); const dedup = [];
  for (const x of out.sort((a, b) => b.ts - a.ts)) { const k = [x.ts, x.type, x.result, x.summary, x.taskId || ''].join('|'); if (seen.has(k)) continue; seen.add(k); dedup.push(x); }
  return dedup.slice(0, 100);
}
const OC_META = { outputs: { label: '已产出', icon: '✓', state: 'done' }, verified: { label: '已验证', icon: '✓', state: 'passed' }, unverified: { label: '尚未验证', icon: '○', state: 'pending' }, boundaries: { label: '已知边界', icon: '◆', state: 'info' } };
const OC_LIMIT = 5;
function ocShortTitle(raw) { let t = String(raw === null || raw === undefined ? '' : raw).replace(/\s+/g, ' ').trim(); t = t.split(/[；;。\n]/)[0].trim(); t = t.replace(/^(已完成|已通过|已实现|已产出|已验证)[：:]\s*/, ''); if (t.length > 34) t = t.slice(0, 33) + '…'; return t || '（未命名）'; }
function deriveOutputChecks(status) {
  const s = status && typeof status === 'object' ? status : {};
  const structured = (s.outputChecks && Array.isArray(s.outputChecks.items)) ? s.outputChecks.items : ((s.checks && Array.isArray(s.checks.items)) ? s.checks.items : null);
  const items = [];
  const add = (group, title, extra) => { const m = OC_META[group]; if (!m) return; const state = (extra && extra.state) || m.state; items.push({ id: (extra && extra.id) || null, group, title: String(title || '').slice(0, 80), kind: (extra && extra.kind) || ocKind(title, group), state, icon: state === 'blocked' ? '⚠' : m.icon, at: (extra && extra.at) || null, detail: (extra && extra.detail) || '', source: 'structured' }); };
  function ocKind(text, group) { const t = String(text || ''); if (/测试|单测|通过/.test(t)) return '测试'; if (/demo|演示|原型/i.test(t)) return '演示'; if (/文档|README|说明/.test(t)) return '文档'; if (/证据/.test(t)) return '证据'; if (/上传|GitHub|issue/i.test(t)) return '上传'; if (/看门狗|schedule/i.test(t)) return '看门狗'; if (/边界|限制|不覆盖/.test(t)) return '边界'; return group === 'outputs' ? '产出' : group === 'verified' ? '检查' : group === 'unverified' ? '待验证' : '边界'; }
  if (structured && structured.length) { for (const it of structured.slice(0, 400)) add(it && it.group, it && it.title, { id: it && it.id, kind: it && it.kind, state: it && it.state, at: it && it.at, detail: it && it.detail }); }
  if (!items.length) { for (const group of ['outputs', 'verified', 'unverified', 'boundaries']) { const arr = Array.isArray(s[group]) ? s[group] : []; for (const raw of arr) { if (raw === null || raw === undefined) continue; const text = String(raw); if (!text.trim()) continue; const state = group === 'unverified' && /BLOCKED/i.test(text) ? 'blocked' : OC_META[group].state; add(group, ocShortTitle(text), { state, detail: text }); } } }
  const groups = ['outputs', 'verified', 'unverified', 'boundaries'].map(g => { const arr = items.filter(x => x.group === g); return { key: g, label: OC_META[g].label, items: arr, total: arr.length, shown: arr.slice(0, OC_LIMIT), hidden: Math.max(0, arr.length - OC_LIMIT) }; });
  return { source: structured && structured.length ? 'structured' : (items.length ? 'legacy' : 'empty'), counts: { outputs: groups[0].total, verified: groups[1].total, unverified: groups[2].total, boundaries: groups[3].total, total: items.length }, groups };
}
function renderOutputChecks(status, onMore) {
  const d = deriveOutputChecks(status);
  return h('details', { key: 'checks', 'data-prw-output-checks': 'true', style: boxStyle },
    h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: '12.5px' } }, '产出与检查 ', h('span', { 'data-prw-oc-counts': 'true', style: { color: COL.muted, fontWeight: 400, fontSize: '11px' } }, '已产出 ' + d.counts.outputs + ' · 已验证 ' + d.counts.verified + ' · 待验证 ' + d.counts.unverified)),
    d.source === 'empty' ? h('div', { style: { color: COL.muted, marginTop: '4px', fontSize: '12px' } }, '尚未记录产出与检查结果') : h('div', { style: { marginTop: '6px' } }, d.groups.filter(g => g.total > 0).map(g => h('div', { key: g.key, 'data-prw-oc-group': g.key, style: { marginBottom: '6px' } },
      h('div', { style: { fontWeight: 700, fontSize: '12px' } }, g.label + '（' + g.total + '）'),
      g.shown.map((it, i) => h('div', { key: i, 'data-prw-oc-row': 'true', style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '11.5px', lineHeight: 1.6 } },
        h('span', { style: { width: '14px', textAlign: 'center', color: it.state === 'done' || it.state === 'passed' ? COL.success : it.state === 'pending' ? COL.warn : it.state === 'blocked' ? COL.error : COL.muted } }, it.icon),
        h('span', { style: { fontSize: '10px', border: '1px solid ' + COL.border, borderRadius: '5px', padding: '0 4px', color: COL.muted, whiteSpace: 'nowrap' } }, it.kind),
        h('span', { style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: it.title }, it.title),
        h('span', { style: { color: COL.muted, fontSize: '10.5px', whiteSpace: 'nowrap' } }, it.at ? fmtLogTime(it.at) : '—'))),
      g.hidden > 0 ? h('div', { style: { marginLeft: '20px', fontSize: '11px', color: COL.muted } }, h('button', { type: 'button', 'data-prw-oc-more': g.key, style: { ...smallBtn, fontSize: '10.5px', padding: '1px 5px' }, onClick: () => { if (typeof onMore === 'function') onMore(); } }, '还有 ' + g.hidden + ' 条 → 后台细节 / 运行记录')) : null))));
}
function renderProjectPage(m) {
      const s = m.status;
      if (!s) return h('div', { style: { ...boxStyle, color: COL.muted } }, m.loading ? '加载中…' : '暂无项目数据（请选择带 status.json 的任务）');
      const plan = s.plan && typeof s.plan === 'object' ? s.plan : null;
      const items = Array.isArray(m.execution) ? m.execution : null; // derived execution tree, or null
      const full = m.fullExecution || null;
      const map = indexTasks(items || []);
      const pct = items ? overallPct(items) : Math.max(0, Math.min(100, Number(s.percent) || 0));
      const prefs = m.prefs || DEFAULT_PREFS;
      const phaseOpen = m.phaseOpen || {};
      const groupOpen = m.groupOpen || {};
      const done = isDoneStatus(s);
      // reminders (in-app only)
      const reminders = [];
      if (prefs.remindDecide !== false && Array.isArray(s.needsDecision) && s.needsDecision.length) reminders.push('有 ' + s.needsDecision.length + ' 项需要你决定');
      if (prefs.remindBlocked !== false && Array.isArray(s.blockers) && s.blockers.length) reminders.push('有 ' + s.blockers.length + ' 项阻塞 / 等待依赖');
      if (prefs.remindDone !== false && (done || pct >= 100)) reminders.push('项目已完成');
      const activeIdx = prefs.defaultExpand === 'none' ? -1 : activePhaseIndex(items || []);
      const isPhaseOpen = (phase, idx) => phaseOpen[phase.id] !== undefined ? phaseOpen[phase.id] === true : idx === activeIdx;

      const parts = [];
      // header / hero
      parts.push(h('div', { key: 'hero', style: boxStyle },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px' } }, h('strong', { style: { fontSize: '15px', flex: '1 1 auto', wordBreak: 'break-word' } }, s.title || m.selected || '项目'), h('span', { style: { fontWeight: 800, fontSize: '16px' } }, pct + '%')),
        s.goal ? h('div', { style: { fontSize: '12.5px', marginTop: '2px' } }, s.goal) : null,
        progressBar(pct, COL.brand),
        h('div', { style: { color: COL.muted, fontSize: '11.5px', marginTop: '5px', display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          h('span', null, '阶段：' + (s.stage || '—')), s.next ? h('span', null, '下一步：' + s.next) : null, s.updated ? h('span', null, '更新：' + s.updated) : null),
        reminders.length ? h('div', { style: { marginTop: '6px', fontSize: '11.5px', color: COL.warn } }, '提醒：' + reminders.join('；')) : null));
      // approved plan card
      if (plan) {
        parts.push(h('div', { key: 'plan', style: boxStyle },
          h('div', { style: { color: COL.muted, fontSize: '11px', fontWeight: 700 } }, '已通过方案' + (plan.version ? ' · ' + plan.version : '') + (plan.approvedAt ? ' · ' + String(plan.approvedAt).slice(0, 10) + ' 通过' : '')),
          plan.title ? h('div', { style: { fontWeight: 700, fontSize: '13px', marginTop: '2px' } }, plan.title) : null,
          plan.goal ? h('p', { style: { fontSize: '12.5px', margin: '4px 0' } }, plan.goal) : null,
          (Array.isArray(plan.deliverables) && plan.deliverables.length) ? h('ul', { style: { margin: '4px 0', paddingLeft: '16px', fontSize: '12px' } }, plan.deliverables.map((x, i) => h('li', { key: i }, x))) : null,
          h('div', { style: { color: COL.muted, fontSize: '11.5px', marginTop: '4px' } },
            plan.deliverables ? '交付 ' + plan.deliverables.length + ' 项 · ' : '', plan.doneCriteria ? '完成条件 ' + plan.doneCriteria.length + ' 项 · ' : '', plan.version ? '批准版本 ' + plan.version : '',
            h('button', { type: 'button', style: { ...textBtn, marginLeft: '8px' }, 'aria-expanded': m.planOpen === true, onClick: m.onTogglePlan }, m.planOpen ? '收起方案全文 ↑' : '查看方案全文 ↓')),
          m.planOpen ? h('div', { style: { marginTop: '6px', fontSize: '12px', borderTop: '1px solid ' + COL.border, paddingTop: '6px' } },
            [['做什么', plan.inScope], ['不做什么', plan.outOfScope], ['验收', plan.acceptance], ['完成条件', plan.doneCriteria]].map(([label, arr]) => (Array.isArray(arr) && arr.length) ? h('div', { key: label, style: { marginBottom: '4px' } }, h('b', null, label + '：'), arr.join('；')) : null),
            (plan.evidence && m.onEvidenceJump) ? h('button', { type: 'button', style: textBtn, onClick: () => m.onEvidenceJump(plan.evidence) }, '在证据池查看方案原文 →') : null) : null));
      }
      // work breakdown
      const wb = [];
      if (items && items.length) {
        items.forEach((phase, idx) => {
          if (phase.status === 'done' && prefs.showDonePhases === false) return;
          const open = isPhaseOpen(phase, idx);
          wb.push(h('div', { key: 'ph-' + phase.id, style: { marginBottom: '4px' } },
            h('button', { type: 'button', 'data-phase-toggle': String(phase.id), 'aria-expanded': open, onClick: () => m.onTogglePhase(phase.id), style: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', background: 'transparent', border: 'none', borderBottom: '1px solid ' + COL.border, padding: '6px 2px', color: COL.text, cursor: 'pointer', font: 'inherit', textAlign: 'left' } },
              h('span', null, open ? '▾' : '▸'), h('span', { style: { fontWeight: 700, fontSize: '12.5px', flex: '1 1 auto' } }, phase.title || ('阶段 ' + phase.id)),
              h('span', { style: { fontSize: '11.5px', color: statusTone(phase.status), fontWeight: 700 } }, statusLabel(phase.status) + ' · ' + phase.pct + '%')),
            open ? h('div', { style: { paddingLeft: '6px' } }, (phase.children || []).map((node) => {
              if (node.type === 'group' || (Array.isArray(node.children) && node.children.length > 0)) {
                const expandable = node.mode !== 'serial';
                const gopen = expandable ? groupOpen[node.id] === true : true;
                const gb = groupBrief(node);
                return h('div', { key: 'g-' + node.id, style: { margin: '4px 0', border: '1px solid ' + COL.border, borderRadius: '8px' } },
                  h('button', { type: 'button', 'data-group-toggle': String(node.id), 'aria-expanded': expandable ? gopen : undefined, disabled: !expandable, onClick: () => expandable && m.onToggleGroup(node.id), style: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', background: 'transparent', border: 'none', padding: '6px 8px', color: COL.text, cursor: expandable ? 'pointer' : 'default', font: 'inherit', textAlign: 'left' } },
                    h('span', null, expandable ? (gopen ? '▾' : '▸') : ''), h('span', { style: { fontWeight: 700, fontSize: '12px', flex: '1 1 auto' } }, node.title || ('并行组 ' + node.id)),
                    h('span', { style: { ...chipStyle, color: COL.brand, borderColor: COL.brand } }, (node.mode === 'serial' ? '串行' : '并行') + ' · ' + (node.children || []).length + ' 项'),
                    h('span', { style: { fontSize: '11px', color: COL.muted, fontWeight: 700 } }, node.pct + '%')),
                  expandable && !gopen ? h('div', { 'data-group-brief': String(node.id), style: { padding: '0 8px 7px 24px', fontSize: '11.5px', color: COL.muted } }, h('b', null, '在做什么：'), gb || '暂无步骤简报') : null,
                  gopen ? h('div', { style: { padding: '0 8px 6px 10px' } }, (node.children || []).map((task) => (task.children && task.children.length) ? null : renderTaskRow(task, map, prefs.compact))) : null);
              }
              return renderTaskRow(node, map, prefs.compact);
            })) : null));
        });
      } else if (Array.isArray(s.blocks) && s.blocks.length) {
        wb.push(h('table', { key: 'legacy', style: { width: '100%', borderCollapse: 'collapse', fontSize: '12px' } },
          h('tbody', null, s.blocks.map((b) => h('tr', { key: b.id }, h('td', { style: { padding: '2px 4px', borderTop: '1px solid ' + COL.border } }, b.id), h('td', { style: { padding: '2px 4px', borderTop: '1px solid ' + COL.border } }, b.state), h('td', { style: { padding: '2px 4px', borderTop: '1px solid ' + COL.border } }, String(b.percent ?? '')))))));
        wb.push(h('div', { key: 'legacy-note', style: { color: COL.muted, fontSize: '11.5px', marginTop: '4px' } }, '旧项目未提供 execution-plan.json：仅显示任务块（无步骤明细）。'));
      } else {
        wb.push(h('div', { key: 'none', style: { color: COL.muted, fontSize: '12px' } }, '暂无工作拆分明细（可在任务目录提供 execution-plan.json）。'));
      }
      parts.push(h('div', { key: 'tree', style: boxStyle },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' } }, h('b', { style: { fontSize: '13px' } }, '工作拆分与进展'), h('span', { style: { color: COL.muted, fontSize: '11px' } }, '点击阶段 / 并行组展开 · 父级由子项等权汇总')),
        h('div', { 'data-prw-tree': 'true' }, wb)));
      // outputs & checks (grouped short rows; detail stays in backstage/run log)
parts.push(renderOutputChecks(s, m.onOpenRunLog));
// needs attention
      const risks = (Array.isArray(s.risks) ? s.risks : []).map(r => typeof r === 'string' ? { text: r } : (r && typeof r === 'object' ? r : null)).filter(Boolean);
      const decisions = Array.isArray(s.needsDecision) ? s.needsDecision : [];
      const blockers = Array.isArray(s.blockers) ? s.blockers : [];
      const needs = risks.length || decisions.length || blockers.length || s.next;
      if (needs) {
        parts.push(h('div', { key: 'warn', style: { ...boxStyle, borderColor: COL.warn } },
          h('div', { style: { fontWeight: 700, fontSize: '12.5px' } }, '需要留意'),
          blockers.map((b, i) => h('div', { key: 'b' + i, style: { color: COL.warn, fontSize: '12px', marginTop: '3px' } }, '阻塞：' + b)),
          decisions.map((d, i) => h('div', { key: 'd' + i, style: { fontSize: '12px', marginTop: '3px' } }, '需要你决定：' + d)),
          risks.map((r, i) => h('div', { key: 'r' + i, style: { fontSize: '12px', marginTop: '3px' } }, '留意：' + r.text, (r.evidence && m.onEvidenceJump) ? h('button', { type: 'button', style: { ...textBtn, marginLeft: '6px' }, onClick: () => m.onEvidenceJump(r.evidence) }, '相关证据 →') : null)),
          s.next ? h('div', { style: { fontSize: '12px', marginTop: '3px', color: COL.muted } }, '下一步：' + s.next) : null));
      }
      return h('div', { 'data-prw-page': 'project' }, parts);
    }

    function renderEvidencePage(m) {
      const ev = m.evidence;
      const ui = m.ui || {};
      const summaryOpen = ui.evSummaryOpen || {};
      const linksOpen = ui.evLinksOpen || {};
      const head = [h('div', { key: 'top', style: { marginBottom: '6px' } }, h('strong', { style: { fontSize: '14px' } }, '证据池'), h('div', { style: { color: COL.muted, fontSize: '11.5px' } }, '从标题开始，点击后逐层展开：标题 → 摘要 → 链接；默认不把所有内容铺出来。'))];
      if (m.evidenceError) return h('div', { 'data-prw-page': 'evidence' }, head, h('div', { role: 'alert', style: { ...boxStyle, borderColor: COL.error, color: COL.error } }, '证据暂不可用：' + m.evidenceError));
      if (!ev) return h('div', { 'data-prw-page': 'evidence' }, head, h('div', { style: { ...boxStyle, color: COL.muted } }, m.loading ? '加载中…' : '暂无证据条目'));
      const out = [...head];
      const notes = [];
      if (ev.manifest && ev.manifest.status === 'invalid') notes.push('证据清单暂不可读（撤下状态未知）；摘要自含定位的引用仍可用。');
      else if (ev.manifest && ev.manifest.status === 'missing') notes.push('未登记证据清单（显式登记为空）；摘要自含定位的引用仍可用。');
      if (ev.summaries && ev.summaries.status === 'invalid') notes.push('摘要来源部分损坏；清单直达条目仍可用。');
      if (notes.length) out.push(h('div', { key: 'notes', style: { ...boxStyle, fontSize: '11.5px', color: COL.warn } }, notes.join(' ')));
      const items = Array.isArray(ev.items) ? ev.items : [];
      if (!items.length) out.push(h('div', { key: 'empty', style: { ...boxStyle, color: COL.muted } }, '暂无证据条目。证据只来自摘要自含引用或 EVIDENCE-MANIFEST.json 显式登记；不自动扫描目录、不抓取外部链接。'));
      items.forEach((it) => {
        const hasSummary = Boolean(it.summary && String(it.summary).trim());
        const sOpen = hasSummary && summaryOpen[it.key] === true;
        const lOpen = linksOpen[it.key] === true;
        const stTone = it.state === 'present' || it.state === 'unverified' ? COL.success : (it.state === 'withdrawn' || it.state === 'blocked' ? COL.error : COL.warn);
        const stateText = ({ present: '可用', missing: '缺失', unreadable: '暂不可读', blocked: '定位不可用', withdrawn: '已撤下', unverified: '外部链接 · 未校验' })[it.state] || it.state;
        const titleBtn = h('button', { type: 'button', 'data-ev-title': it.key, 'aria-expanded': hasSummary ? sOpen : lOpen, onClick: () => hasSummary ? m.onToggleEvidenceSummary(it.key, it) : m.onToggleEvidenceLinks(it.key), style: { display: 'flex', alignItems: 'center', gap: '6px', width: '100%', background: 'transparent', border: 'none', padding: '7px 8px', color: COL.text, cursor: 'pointer', font: 'inherit', textAlign: 'left' } },
          h('span', { style: { color: COL.muted, fontSize: '11px' } }, it.kind === 'url' ? '↗' : it.kind === 'invalid' ? '—' : '▤'), h('span', { style: { fontWeight: 600, fontSize: '12.5px', flex: '1 1 auto', wordBreak: 'break-word' } }, it.title || it.label || it.key),
          toneBadge(stateText, stTone), h('span', { style: { color: COL.muted } }, hasSummary ? '›' : '↗'));
        const body = [];
        if (sOpen) {
          body.push(h('div', { 'data-ev-summary': it.key, style: { padding: '0 10px 6px 24px', fontSize: '12px', lineHeight: 1.6 } },
            h('p', { style: { margin: '0 0 4px' } }, it.summary),
            h('div', { style: { color: COL.muted, fontSize: '11px', display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } },
              toneBadge((it.summaryRefs && it.summaryRefs.length) ? '来自摘要引用' : '显式登记', COL.brand), toneBadge(stateText, stTone),
              h('span', null, (it.kind === 'url' ? '外部链接' : '本地文件') + (it.category ? ' · ' + it.category : '')),
              it.registeredAt ? h('span', null, '· 登记 ' + String(it.registeredAt).slice(0, 10)) : null),
            it.manifestNote ? h('div', { style: { color: COL.warn, fontSize: '11.5px' } }, it.manifestNote) : null,
            it.idIssue ? h('div', { style: { color: COL.warn, fontSize: '11.5px' } }, it.idIssue === 'id_location_mismatch' ? '清单关联不一致（未采用其元数据）' : '清单中未找到该关联 id') : null,
            it.withdrawn ? h('div', { style: { color: COL.error, fontSize: '11.5px' } }, '已撤下' + (it.withdrawn.at ? ' · ' + String(it.withdrawn.at).slice(0, 10) : '') + (it.withdrawn.reason ? ' · ' + it.withdrawn.reason : '')) : null,
            it.invalidRef ? h('div', { style: { color: COL.error, fontSize: '11.5px' } }, it.invalidRef.reason || '旧格式/缺少自含定位，不可直达') : null,
            h('button', { type: 'button', 'data-ev-links-toggle': it.key, 'aria-expanded': lOpen, style: { ...textBtn, marginTop: '4px' }, onClick: () => m.onToggleEvidenceLinks(it.key) }, lOpen ? '收起原文 / 直达链接 ↑' : '查看原文 / 直达链接 →')));
        }
        if (lOpen) {
          body.push(h('div', { 'data-ev-links': it.key, style: { padding: '0 10px 8px 24px' } }, renderEvidenceLink(it, m)));
          if (!sOpen) {
            const notes = [];
            if (it.manifestNote) notes.push(it.manifestNote);
            if (it.idIssue) notes.push(it.idIssue === 'id_location_mismatch' ? '清单关联不一致（未采用其元数据）' : '清单中未找到该关联 id');
            if (it.withdrawn) notes.push('已撤下' + (it.withdrawn.at ? ' · ' + String(it.withdrawn.at).slice(0, 10) : '') + (it.withdrawn.reason ? ' · ' + it.withdrawn.reason : ''));
            if (it.invalidRef) notes.push(it.invalidRef.reason || '旧格式/缺少自含定位，不可直达');
            if (notes.length) body.push(h('div', { style: { padding: '0 10px 8px 24px', fontSize: '11.5px', color: COL.warn } }, notes.join(' · ')));
          }
        }
        out.push(h('article', { key: it.key, 'data-evi': it.key, style: { border: '1px solid ' + COL.border, borderRadius: '8px', margin: '5px 0', background: COL.layer } }, titleBtn, body));
      });
      out.push(h('div', { key: 'foot', style: { color: COL.muted, fontSize: '11px', marginTop: '6px', lineHeight: 1.5 } }, '摘要只说明这份证据是什么、为什么相关，不替代原文。打开本地原文前会先确认（DSH 预览可能加载远程资源/执行沙箱脚本；DSH 会把预览路径/文件名存入本机 localStorage 的 dsh.sidebar-right.v1.<sessionId> 布局，原文内容不因布局写入）；外部链接只在最后点击时打开，不预取。'));
      out.push(h('div', { key: 'privacy', style: { color: COL.muted, fontSize: '10.5px', marginTop: '2px' } }, '证据接口只接受显式且可解析的有效 sessionId，不回落默认工作区；这是“调用者指定的有效会话”，不是当前会话认证。刷新不重置展开仅限同页 5 秒轮询/手动刷新；整页或 DSH 重载回折叠态。'));
      return h('div', { 'data-prw-page': 'evidence' }, out);
    }

    function renderEvidenceLink(it, m) {
      if (it.kind === 'url') {
        if (it.state === 'withdrawn' || it.openable === false) return h('span', { style: { color: COL.muted, fontSize: '11.5px' } }, '↗ ' + (it.label || it.displayUrl || '外部链接') + ' · 已撤下，不可打开');
        return h('a', { href: it.url, target: '_blank', rel: 'noopener noreferrer', 'data-ev-link': 'url', style: { color: COL.brand, fontSize: '12px', wordBreak: 'break-all' } }, '↗ ' + (it.label || '外部链接') + ' · ' + (it.displayUrl || ''));
      }
      if (it.invalidRef) return h('span', { style: { color: COL.muted, fontSize: '11.5px' } }, '▤ ' + (it.label || '引用') + ' · ' + (it.invalidRef.reason || '不可直达'));
      const reason = it.state === 'present' ? '' : (it.stateReason || ({ missing: '原文缺失', unreadable: '暂不可读', blocked: '定位不可用', withdrawn: '已撤下' })[it.state] || '不可打开');
      const label = it.label || it.title || (it.path || '').split('/').pop() || '原文';
      if (!it.openable || it.state !== 'present') return h('span', { 'data-ev-link': 'disabled', style: { color: COL.muted, fontSize: '11.5px' } }, '▤ ' + label + ' · ' + reason + (it.path ? '（' + it.path + '）' : ''));
      return h('button', { type: 'button', 'data-ev-link': 'local', 'data-ev-open': it.key, onClick: () => m.onRequestOpen(it), style: { ...textBtn, fontSize: '12px', wordWrap: 'break-word' } }, '▤ ' + label + ' · ' + (it.path || '') + (it.line ? ':' + it.line : '') + ' —— 打开原文');
    }

    function renderConfirmGate(m) {
      const it = m.item;
      if (!it) return null;
      return h('div', { role: 'dialog', 'aria-modal': 'true', 'data-prw-confirm': 'local', style: { ...boxStyle, borderColor: COL.warn, padding: '12px' } },
        h('strong', { style: { fontSize: '13px' } }, '打开本地预览前请确认'),
        h('p', { style: { fontSize: '11.5px', lineHeight: 1.65, color: COL.muted, margin: '4px 0' } }, '将由 DSH 在右栏打开/揭示此本地文件的预览 tab（证据页签保留）。DSH 会把该预览 tab 的地址（含任务相对路径/文件名）和 basename 标题存入本机浏览器 localStorage 的 dsh.sidebar-right.v1.<sessionId> 布局；原文内容不因此写入 localStorage。插件证据池自身不写这份布局存储。'),
        h('p', { style: { fontSize: '11.5px', lineHeight: 1.65, color: COL.warn, margin: '4px 0' } }, '此类型目前按“主动/未知”处理：不是离线只读。DSH 打开后可能自动加载远程图片/资源，或在交互预览开启时运行文档内的沙箱脚本，可能访问第三方站点/回环地址并消耗资源；沙箱只隔离父应用，不阻止网络请求。打开后的读取、自动刷新、布局恢复重渲染由 DSH 负责。'),
        h('p', { style: { fontSize: '11px', color: COL.muted, margin: '4px 0' } }, '本次确认只针对这一次打开；不写任何持久化许可。文件：' + (it.title || it.label || '') + (it.path ? '（' + it.path + (it.line ? ':' + it.line : '') + '）' : '')),
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '6px' } },
          h('button', { type: 'button', style: smallBtn, onClick: m.onCancel }, '取消'),
          h('button', { type: 'button', style: { ...smallBtn, background: COL.warn, borderColor: COL.warn, color: '#1a1a1a' }, onClick: m.onConfirm, 'data-prw-confirm-open': 'true' }, '继续由 DSH 打开')));
    }

    function lockedRow(name, value, tag) { return h('div', { key: name, 'data-planned': 'true', 'aria-disabled': 'true', style: { display: 'flex', alignItems: 'center', gap: '8px', opacity: 0.55, padding: '4px 0', fontSize: '12px' } }, h('span', { style: { flex: '1 1 auto' } }, name), h('span', { style: { color: COL.muted, textAlign: 'right' } }, value), h('span', { style: { ...chipStyle, color: COL.muted } }, tag || '规划中')); }
    function prefToggle(name, key, checked, prefs, onChange, note) { return h('label', { key: key, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: '12px', cursor: 'pointer' } }, h('input', { type: 'checkbox', 'data-pref': key, checked: checked === true, onChange: (e) => onChange(key, e.target.checked) }), h('span', { style: { flex: '1 1 auto' } }, name), h('span', { style: { color: COL.muted } }, checked ? '开' : '关'), h('span', { style: { ...chipStyle, color: COL.success, borderColor: COL.success } }, note || '可用·本机')); }
    function prefSelect(name, key, value, options, onChange) { return h('label', { key: key, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: '12px' } }, h('span', { style: { flex: '1 1 auto' } }, name), h('select', { 'data-pref': key, value: value, onChange: (e) => onChange(key, e.target.value), style: { ...inputStyle, width: 'auto', flex: '0 1 auto' } }, options.map(o => h('option', { key: o[0], value: o[0] }, o[1])))); }

    function renderSettingsPage(m) {
  const s = m.status, adv = m.autoAdvance, fb = m.autoFeedback, stats = (fb && fb.stats) || {}, prefs = m.prefs || {}, rt = (adv && adv.runtime) || {}, md = m.models || {}, allowed = Array.isArray(md.allowed) ? md.allowed : [], roles = md.roles || {};
  const consentTerms = (m.consent && Array.isArray(m.consent.terms)) ? m.consent.terms : [];
  const out = [];
  const advResultLabel = ({ normal: '正常（未注入）', injected: '异常 → 已注入', rate_limited: '限频跳过', error: '自检错误' })[rt.lastCheckResult] || '尚未自检';
  const advLine = '自动推进状态：最近自检 ' + fmtClock(rt.lastCheckAt) + ' · 结果 ' + advResultLabel + ' · 下次检查 ' + fmtClock(rt.nextCheckAt) + ' · 最近异常 ' + (rt.lastError ? (fmtClock(rt.lastError.at) + ' ' + (rt.lastError.taskId || '') + ' ' + rt.lastError.reason) : '无');
  const retryCount = (stats.rate_limited || 0) + (stats.pending || 0), failCount = stats.failed || 0;
  const needsRetry = retryCount > 0 || failCount > 0 || (stats.label_unverified || 0) > 0 || (stats.unknown_outcome || 0) > 0 || (stats.drafted || 0) > 0;
  out.push(h('div', { key: 'top' }, h('strong', { style: { fontSize: '14px' } }, '设置'), h('div', { style: { color: COL.muted, fontSize: '11.5px' } }, '所有开关和后台设置集中在这里；项目进度页不放设置。')));
  // 1) run switches (3 real switches; free PRW is NOT enabled in the preview and can never be toggled on here)
  out.push(h('div', { key: 'switches', 'data-prw-run-switches': 'true', style: boxStyle },
    h('div', { style: { fontWeight: 700, fontSize: '12.5px', marginBottom: '4px' } }, '运行开关 ', h('span', { style: { color: COL.muted, fontWeight: 400, fontSize: '11px' } }, '3 个运行开关（免费 PRW 按项目；自动推进 / 自动上传反馈按本机 PRW）')),
    h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', padding: '3px 0' } },
      h('input', { type: 'checkbox', role: 'switch', 'data-prw-free-switch': 'true', checked: false, disabled: true, 'aria-disabled': 'true', 'aria-label': '免费 PRW 开关（未启用）' }),
      h('span', { style: { fontWeight: 700 } }, '免费 PRW'), h('span', { style: { color: COL.muted } }, s && s.freePrw === true ? '旧版标记·未生效（预览版不含检测/自动分配）' : '未启用（预览版不含检测/自动分配）'), h('span', { style: { ...chipStyle } }, '本项目')),
    m.freeError ? h('div', { role: 'status', style: { color: COL.warn, fontSize: '11px' } }, m.freeError) : null,
    h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', padding: '3px 0' } },
      h('input', { type: 'checkbox', role: 'switch', checked: adv ? adv.enabled === true : false, disabled: !adv || m.saving === true, onChange: (e) => m.onToggleAutoAdvance(e.target.checked), 'aria-label': '自动推进开关' }),
      h('span', { style: { fontWeight: 700 } }, '自动推进'), h('span', { style: { color: adv && adv.enabled ? COL.success : COL.warn } }, adv ? (adv.enabled ? '已开启' : '已暂停') : '加载中'), h('span', { style: { ...chipStyle } }, '本机 PRW')),
    h('div', { style: { color: COL.muted, fontSize: '11px', marginTop: '3px', lineHeight: 1.55 } }, '自动推进 = 插件自有的定时自动检查（看门狗）+ 超时自动拉起，默认开。关闭后只停止新的检查/注入，不影响正在运行的任务；已注入的消息不撤回；再打开不补跑关闭期间的检查。'),
    h('div', { key: 'adv-status', 'data-prw-adv-status': 'true', style: { color: COL.muted, fontSize: '11px', marginTop: '2px', lineHeight: 1.55 } }, advLine),
    h('div', { key: 'adv-meta', style: { color: COL.muted, fontSize: '10.5px', marginTop: '1px' } }, adv ? ('插件看门狗：' + (adv.managed ? '运行中' : '未运行') + ' · 受管旧看门狗：' + ((adv.ledger && adv.ledger.retiredCount) || 0) + ' 条（显式 id 交接）· 只监控 status.watchSessionId 绑定的任务') : '加载中'),
    h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', padding: '3px 0' } },
      h('input', { type: 'checkbox', role: 'switch', checked: fb ? fb.enabled === true : false, disabled: !fb || m.saving === true, onChange: (e) => m.onToggleAutoFeedback(e.target.checked), 'aria-label': '自动上传反馈开关' }),
      h('span', { style: { fontWeight: 700 } }, '自动上传反馈'), h('span', { style: { color: fb && fb.enabled ? COL.success : COL.muted } }, fb ? (fb.enabled ? '已开启' : '已关闭') : '加载中'), h('span', { style: { ...chipStyle } }, '本机 PRW')),
    h('div', { key: 'af-counts', 'data-prw-upload-status': 'true', style: { fontSize: '11.5px', marginTop: '2px', lineHeight: 1.6 } }, '自动上传反馈：' + (fb && fb.enabled ? '已开启' : '已关闭') + ' · 已上传 ' + (stats.uploaded || 0) + ' · 待重试 ' + retryCount + ' · 失败 ' + failCount + ' · 仅管自动采集；手动提交仍会公开上传'),
    h('div', { style: { color: COL.muted, fontSize: '11px', lineHeight: 1.55 } }, '你手动点击“生成并上传（公开 Issue）”仍会公开上传；label / 仓库 / 凭据 / 逐条记录 / 错误码 / 对账在 后台细节 → 上传与诊断。'),
    needsRetry ? h('div', { key: 'retry-now', style: { marginTop: '3px' } }, h('button', { type: 'button', 'data-prw-retry-feedback': 'true', style: smallBtn, disabled: m.saving === true, onClick: m.onRetryFeedback }, '立即重试'), m.retryMessage ? h('span', { style: { marginLeft: '6px', color: COL.muted, fontSize: '11px' } }, m.retryMessage) : null) : (m.retryMessage ? h('div', { key: 'retry-msg', style: { marginTop: '3px', color: COL.muted, fontSize: '11px' } }, m.retryMessage) : null)));
  // 2) model selection card (P1 preview: manual/default only; free automatic detection/routing NOT shipped)
  const modelSelect = (role) => {
    const r = roles[role] || { pin: null, state: 'default' }; const cur = r.pin ? JSON.stringify(r.pin) : 'default';
    const opts = [h('option', { key: 'default', value: 'default' }, allowed.length ? '默认（DSH 原生默认/继承）' : '默认（无可用模型列表，保持默认）')].concat(allowed.map((x, i) => h('option', { key: i, value: JSON.stringify(x) }, x.provider + ' / ' + x.model)));
    if (r.pin && !allowed.some(x => x.provider === r.pin.provider && x.model === r.pin.model)) opts.push(h('option', { key: 'pin', value: JSON.stringify(r.pin) }, r.pin.provider + ' / ' + r.pin.model + '（不在白名单·不可用）'));
    return h('div', { key: role, 'data-prw-model-row': role, style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '12px', margin: '3px 0' } },
      h('label', { htmlFor: 'prw-model-' + role, style: { fontWeight: 600, minWidth: '48px' } }, role),
      h('select', { id: 'prw-model-' + role, value: cur, disabled: m.saving === true || md.writable === false, 'data-prw-model-role': role, 'aria-label': role + ' 模型', onChange: (e) => m.onChangeModel(role, e.target.value), style: { ...inputStyle, width: 'auto', maxWidth: '250px', fontSize: '11.5px', padding: '2px 5px' } }, opts),
      h('span', { 'data-prw-model-state': role, style: { color: r.state === 'manual' ? COL.success : r.state === 'unavailable' ? COL.warn : COL.muted, fontSize: '11px' } }, r.state === 'manual' ? '手动固定（下一次派发生效）' : r.state === 'unavailable' ? '不可用（不在白名单，请重选）' : '默认（DSH 原生默认/继承）'));
  };
  out.push(h('div', { key: 'models', 'data-prw-model-card': 'true', style: boxStyle },
    h('div', { style: { fontWeight: 700, fontSize: '12.5px' } }, '模型选择（本次 PRW 主会话） ', h('span', { style: { color: COL.muted, fontWeight: 400, fontSize: '11px' } }, '仅 PRW · daily-mode 不显示 · 本次运行有效（预览版）')),
    h('div', { style: { color: COL.muted, fontSize: '11px', lineHeight: 1.55, margin: '3px 0' } }, '仅影响 PRW 新派发的子代理。新项目默认全部“默认”：不传模型覆盖，按 DSH 原生默认/继承规则（仅当 DSH 未设置子代理默认模型时继承调用者；PRW 不保证默认一定跟随调用者）。默认 ≠ 免费，可能收费；未开启免费 PRW 时不检测、不新增模型调用。改动只对下一次新派发生效；已创建/运行中的子代理不热换。'),
    h('div', { key: 'lead', style: { fontSize: '12px', margin: '3px 0' } }, h('b', null, 'Lead '), h('span', { 'data-prw-lead-route': 'true' }, (md.lead && md.lead.note) || '当前路由暂不可读取（预览版不含路由观测）；请在 /model 或 composer 查看'), h('span', { style: { color: COL.muted, fontSize: '11px' } }, ' · 只读；PRW 不另建 Lead 下拉、不自动切换 Lead；不保证 Lead 免费。')),
    modelSelect('PM'), modelSelect('Review'), modelSelect('WH'),
    (md.allowedStatus && md.allowedStatus !== 'ok' && !md.error) ? h('div', { style: { color: COL.warn, fontSize: '11px' } }, '当前 Host 没有可用的显式模型白名单（status=' + md.allowedStatus + '）；只能使用默认。') : null,
    md.error ? h('div', { style: { color: COL.warn, fontSize: '11px' } }, '模型选择状态读取失败：' + md.error) : null,
    h('div', { key: 'free-status', 'data-prw-free-status': 'true', style: { color: COL.muted, fontSize: '11.5px', marginTop: '3px', lineHeight: 1.55 } }, '免费 PRW 状态：未启用（预览版不含自动检测/免费路由）· 不检测、不扫描、不调用模型、不宣称免费；请使用默认或手动模型。'),
    h('div', { style: { color: COL.muted, fontSize: '11px', lineHeight: 1.55, marginTop: '3px' } }, '手动优先：显式手动选择 > 免费自动补位 > 原生默认继承（预览版不含免费自动补位/自动分配）。手动路由保存前与派发前都按实时 allowedModels 白名单校验；不在白名单 → 保存被拒或标为不可用并阻止新派发，不静默改默认。')));
  // 3) display & reminders (7 real prefs merged, default collapsed)
  out.push(h('details', { key: 'display-prefs', 'data-prw-display-prefs': 'true', style: boxStyle },
    h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: '12.5px' } }, '显示与提醒 ', h('span', { style: { color: COL.muted, fontWeight: 400, fontSize: '11px' } }, '7 项本机偏好 · 默认折叠（localStorage 持久，重载恢复）')),
    h('div', { style: { marginTop: '6px' } },
      prefToggle('需要你决定时提醒', 'remindDecide', prefs.remindDecide !== false, prefs, m.onChangePref, '站内'),
      prefToggle('阻塞 / 等待依赖时提醒', 'remindBlocked', prefs.remindBlocked !== false, prefs, m.onChangePref, '站内'),
      prefToggle('项目完成时提醒', 'remindDone', prefs.remindDone !== false, prefs, m.onChangePref, '站内'),
      prefSelect('默认页签', 'defaultTab', prefs.defaultTab || 'project', [['project', '项目进度'], ['evidence', '证据池'], ['settings', '设置'], ['board', '留言板']], m.onChangePref),
      prefSelect('默认展开', 'defaultExpand', prefs.defaultExpand || 'current', [['current', '当前阶段'], ['none', '全部折叠']], m.onChangePref),
      prefToggle('显示已完成阶段', 'showDonePhases', prefs.showDonePhases !== false, prefs, m.onChangePref, '本机'),
      prefToggle('紧凑模式', 'compact', prefs.compact === true, prefs, m.onChangePref, '本机'))));
  // 4) fixed rules (3 sentences, read-only visible)
  out.push(h('div', { key: 'fixed', 'data-prw-fixed-rules': 'true', style: { ...boxStyle, fontSize: '11.5px', color: COL.muted, lineHeight: 1.6 } }, h('b', null, '固定规则 · 不是开关'),
    h('p', { style: { margin: '4px 0' } }, '证据原文/凭据不进反馈：脱敏始终开启；反馈固定附带环境 + 当前项目进度摘要 + 最近 20 条日志；证据原文/凭据不进反馈；异常时自动生成本地反馈草稿（仅本机、始终开启）；关闭自动上传只写本地草稿不联网、上传失败也保留本地草稿。'),
    h('p', { style: { margin: '4px 0' } }, '阻塞 / 需你决定 / 不可逆 / 付费 / 登录 / 跨系统：总是停下确认。'),
    h('p', { style: { margin: '4px 0' } }, '自动拉起同一 Agent 最多 3 次 / 10 分钟；本地文档打开前确认；外链不预取；刷新固定每 5 秒。')));
  // 5) manual feedback form (existing fields/semantics, default collapsed)
  const f = m.fbForm;
  out.push(h('details', { key: 'feedback-form', 'data-prw-feedback-form': 'true', style: boxStyle },
    h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: '12.5px' } }, '反馈 / 遇到问题 ', h('span', { style: { color: COL.muted, fontWeight: 400, fontSize: '11px' } }, '本机草稿 + 公开 Issue · 默认折叠')),
    h('div', { style: { marginTop: '6px' } },
      h('div', { style: { color: COL.muted, fontSize: '11px', lineHeight: 1.55, marginBottom: '4px' } }, '字段与生产一致：类型、标题、发生了什么必填；复现步骤 / 预期结果 / 联系方式可选（联系方式会公开）。提交后先在本机保存草稿，并把内容与固定三项公开上传到 GitHub Issues（c27g58byzd-dev/prw，label auto-feedback）。'),
      h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '4px' } },
        h('select', { value: f.type, onChange: (e) => m.onFbForm({ ...f, type: e.target.value }), 'aria-label': '反馈类型', style: { ...inputStyle, flex: '0 1 120px' } }, [['bug', 'Bug / 故障'], ['feature', '功能建议'], ['usage', '使用问题'], ['other', '其他']].map(x => h('option', { key: x[0], value: x[0] }, x[1]))),
        h('input', { value: f.title, onChange: (e) => m.onFbForm({ ...f, title: e.target.value }), placeholder: '标题（必填）', 'aria-label': '反馈标题', style: { ...inputStyle, flex: '1 1 160px' } })),
      h('textarea', { value: f.description, onChange: (e) => m.onFbForm({ ...f, description: e.target.value }), rows: 3, placeholder: '发生了什么（必填）？', 'aria-label': '反馈描述', style: { ...inputStyle, minHeight: '60px', resize: 'vertical' } }),
      h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '4px' } },
        h('input', { value: f.steps, onChange: (e) => m.onFbForm({ ...f, steps: e.target.value }), placeholder: '复现步骤（可选）', 'aria-label': '复现步骤', style: { ...inputStyle, flex: '1 1 140px' } }),
        h('input', { value: f.expected, onChange: (e) => m.onFbForm({ ...f, expected: e.target.value }), placeholder: '预期结果（可选）', 'aria-label': '预期结果', style: { ...inputStyle, flex: '1 1 140px' } }),
        h('input', { value: f.contact, onChange: (e) => m.onFbForm({ ...f, contact: e.target.value }), placeholder: '联系方式（可选，会公开）', 'aria-label': '联系方式', style: { ...inputStyle, flex: '1 1 140px' } })),
      h('div', { style: { fontSize: '11px', color: COL.muted, marginBottom: '5px', lineHeight: 1.5 } }, '固定附带（不可关闭）：环境信息 + 当前项目进度摘要 + 最近 20 条项目日志（安全投影，已脱敏）。后端忽略任何取消标记。证据条目不会进入反馈。'),
      h('div', { style: { fontSize: '11px', color: COL.warn, marginBottom: '5px', lineHeight: 1.5 } }, '点击按钮即公开上传；请勿填写密钥、密码或敏感项目信息。只有你点击此按钮才会提交你填写的内容；每次逻辑提交有独立 submissionId。'),
      h('button', { type: 'button', className: 'fb-btn', disabled: m.saving || !m.selected, style: smallBtn, onClick: m.onSubmitFeedback }, m.saving ? '生成/上传中…' : '生成并上传（公开 Issue）'),
      !m.selected ? h('span', { style: { marginLeft: '6px', color: COL.warn, fontSize: '11px' } }, '请先选择项目') : null,
      m.fbResult ? h('div', { style: { marginTop: '6px', borderTop: '1px solid ' + COL.border, paddingTop: '6px' } },
        h('div', { style: { color: COL.success, fontSize: '11.5px', wordBreak: 'break-word' } }, '本机草稿：', h('code', null, (m.fbResult.file || (m.fbResult.upload && m.fbResult.upload.draftFile) || '（草稿仅在本机）'))),
        h('div', { style: { fontSize: '11.5px', marginTop: '2px', color: m.fbResult.upload && m.fbResult.upload.status === 'uploaded' ? COL.success : COL.warn } }, '上传状态：' + (m.fbResult.upload ? (m.fbResult.upload.status || '—') : '未上传（仅本机草稿）') + (m.fbResult.upload && m.fbResult.upload.error ? (' · ' + m.fbResult.upload.error) : '')),
        m.fbResult.upload && m.fbResult.upload.issueUrl ? h('div', { style: { fontSize: '11.5px' } }, 'Issue：', h('a', { href: m.fbResult.upload.issueUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand } }, m.fbResult.upload.issueUrl)) : null,
        m.fbResult.markdown || (m.fbResult.upload && m.fbResult.upload.markdown) ? h('details', { style: { marginTop: '4px' } }, h('summary', { style: { cursor: 'pointer', fontSize: '11.5px' } }, '预览反馈包'), h('pre', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '11px', margin: '4px 0' } }, (m.fbResult.markdown || m.fbResult.upload.markdown).slice(0, 12000))) : null) : null)));
  // 6) backstage (default collapsed): run log, upload diagnostics, log form, review rules, raw events
  const records = deriveRunRecords(m.logs || [], rt, m.watchdogLog || []);
  const runLog = h('details', { key: 'runlog', 'data-prw-runlog': 'true', style: { marginBottom: '6px' } },
    h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: '12px' } }, '运行记录 ', h('span', { style: { color: COL.muted, fontWeight: 400, fontSize: '11px' } }, '时间 / 类型 / 结论 / 摘要 · 默认折叠 · 正常心跳不进入对话')),
    h('div', { style: { marginTop: '4px' } }, h('div', { style: { color: COL.muted, fontSize: '11px', marginBottom: '4px', lineHeight: 1.5 } }, '用户对话里只发一句简报（结论 + 关键数字 + 侧栏入口）；详细内容、证据与关联文件统一留在这里和 task 文件。正常看门狗心跳不产生聊天消息；真正异常的内部工作提示保留。'),
      records.length ? records.map((r, i) => h('details', { key: i, 'data-prw-run-item': 'true', style: { margin: '2px 0' } }, h('summary', { style: { cursor: 'pointer', fontSize: '11.5px' } }, r.time + ' · ' + r.type + ' · ' + (r.result || '—') + ' · ' + String(r.summary || '').slice(0, 120)), h('div', { style: { fontSize: '11px', color: COL.muted, lineHeight: 1.6, marginLeft: '8px' } }, r.detail || '（无详情）', r.files && r.files.length ? h('div', null, '关联文件：' + r.files.join(' · ')) : null))) : h('div', { style: { color: COL.muted, fontSize: '11px' } }, '暂无运行记录（尚未写入带 data.kind=run-record 的日志）')));
  const recs = Array.isArray(fb && fb.records) ? fb.records : [];
  const uploadDiag = h('details', { key: 'uploadDiag', 'data-prw-upload-diag': 'true', style: { marginBottom: '6px' } },
    h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: '12px' } }, '上传与诊断 ', h('span', { style: { color: COL.muted, fontWeight: 400, fontSize: '11px' } }, 'label / 凭据 / 逐条记录 / 错误码 / 对账 · 默认折叠')),
    h('div', { style: { marginTop: '4px', fontSize: '11.5px', lineHeight: 1.6 } },
      h('div', null, '目标：GitHub Issues · c27g58byzd-dev/prw · label auto-feedback'),
      h('div', null, fb && fb.tokenAvailable ? ('凭据：本机凭据可用（' + (fb.tokenSource || 'local') + '）') : '凭据：本机凭据不可用：上传会失败并保留本地草稿'),
      h('div', null, '计数：已上传 ' + (stats.uploaded || 0) + ' · 待重试 ' + retryCount + ' · 失败 ' + failCount + ' · label 未验证 ' + (stats.label_unverified || 0) + ' · 未知结果 ' + (stats.unknown_outcome || 0) + ' · 本地草稿 ' + (stats.drafted || 0)),
      stats.lastErrorCode ? h('div', { style: { color: COL.warn } }, '最近错误码：' + stats.lastErrorCode) : h('div', null, '最近错误码：无'),
      stats.lastIssueUrl ? h('div', null, '最近 Issue：', h('a', { href: stats.lastIssueUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand } }, stats.lastIssueUrl)) : h('div', null, '最近 Issue：—'),
      stats.nextRetryAt ? h('div', null, '下次重试：' + new Date(stats.nextRetryAt).toISOString()) : h('div', null, '下次重试：—'),
      recs.length ? h('div', { 'data-prw-upload-records': 'true', style: { marginTop: '4px' } }, recs.slice(0, 50).map(r => h('div', { key: r.fingerprint, 'data-prw-upload-record': r.fingerprint, style: { borderTop: '1px solid ' + COL.border, padding: '3px 0' } }, h('code', null, r.fingerprint), ' · ' + r.status + (r.lastError ? ' · ' + r.lastError : ''), r.issueUrl ? h('span', null, ' · ', h('a', { href: r.issueUrl, target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand } }, 'Issue')) : null, r.draftFile ? h('span', { style: { color: COL.muted } }, ' · 草稿 ' + String(r.draftFile).split(/[\\/]/).pop()) : null, r.status === 'uploaded' ? null : h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '2px' } }, h('button', { type: 'button', 'data-retry-record': r.fingerprint, disabled: m.saving === true, style: smallBtn, onClick: () => m.onRetryRecord && m.onRetryRecord(r.fingerprint, false) }, r.status === 'unknown_outcome' ? '对账（搜索已有 Issue）' : '重试这一条'), (r.status === 'unknown_outcome' && r.repostNotBefore && Date.now() >= r.repostNotBefore) ? h('button', { type: 'button', 'data-confirm-repost': r.fingerprint, disabled: m.saving === true, style: { ...smallBtn, background: COL.warn, borderColor: COL.warn, color: '#1a1a1a' }, onClick: () => m.onRetryRecord && m.onRetryRecord(r.fingerprint, true) }, '仍未找到，我确认再新建一条（可能重复）') : null)))) : h('div', { style: { color: COL.muted } }, '逐条记录：无待处理记录'),
      h('div', { style: { color: COL.muted, fontSize: '11px', marginTop: '3px' } }, '覆盖范围：模型/工具请求错误（所有模式）、超时、绑定任务失败（独立 60 秒采样）、看门狗异常、Host 未预期异常、手动提交的反馈。不覆盖：界面渲染层崩溃、DSH 核心/系统崩溃、其他应用、作为普通工具结果返回的错误。')));
  out.push(h('details', { key: 'backstage', 'data-prw-backstage': 'true', style: boxStyle },
    h('summary', { style: { cursor: 'pointer', fontWeight: 700, fontSize: '12.5px' } }, '后台细节（默认收起，不占主界面）'),
    h('div', { style: { marginTop: '6px' } },
      h('div', { style: { color: COL.muted, fontSize: '11px', marginBottom: '4px' } }, '这里才放流程/实现细节：角色、流程词、原始事件与日志、哈希、内部调度方式。'),
      runLog, uploadDiag,
      h('form', { onSubmit: m.onSubmitLog, style: { marginBottom: '6px' } },
        h('div', { style: { fontWeight: 600, fontSize: '12px', marginBottom: '3px' } }, '记一条项目日志'),
        h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginBottom: '4px' } },
          h('input', { value: m.logForm.actor, onChange: (e) => m.onLogForm({ ...m.logForm, actor: e.target.value }), placeholder: '角色/来源', 'aria-label': '日志角色', style: { ...inputStyle, flex: '0 1 90px' } }),
          h('select', { value: m.logForm.type, onChange: (e) => m.onLogForm({ ...m.logForm, type: e.target.value }), 'aria-label': '日志类型', style: { ...inputStyle, flex: '0 1 110px' } }, ['decision', 'stage', 'review', 'issue', 'watchdog', 'feedback', 'task', 'project', 'model'].map(t => h('option', { key: t, value: t }, t)))),
        h('input', { value: m.logForm.message, onChange: (e) => m.onLogForm({ ...m.logForm, message: e.target.value }), placeholder: '发生了什么？', 'aria-label': '日志内容', style: { ...inputStyle, marginBottom: '4px' } }),
        h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } },
          h('input', { value: m.logForm.evidence, onChange: (e) => m.onLogForm({ ...m.logForm, evidence: e.target.value }), placeholder: '证据路径（可选）', 'aria-label': '证据', style: { ...inputStyle, flex: '1 1 120px' } }),
          h('button', { type: 'submit', disabled: m.saving || !m.logForm.message.trim(), style: smallBtn }, m.saving ? '记录中…' : '记录'))),
      h('div', { style: { fontWeight: 600, fontSize: '12px', margin: '6px 0 3px' } }, '项目日志（最近 ' + (m.logs ? m.logs.length : 0) + ' 条）'),
      (m.logs && m.logs.length) ? h('ul', { style: { listStyle: 'none', padding: 0, margin: 0, maxHeight: '220px', overflowY: 'auto', fontSize: '11.5px' } }, m.logs.map((e, i) => h('li', { key: i, style: { padding: '3px 0', borderTop: i ? '1px solid ' + COL.border : 'none', color: COL.muted } }, (e.ts || '') + ' · ' + (e.actor || '') + ' · ' + e.type + ' · ' + String(e.message || '').slice(0, 200)))) : h('div', { style: { color: COL.muted, fontSize: '11px' } }, '暂无日志'),
      h('form', { onSubmit: m.onSaveRules, style: { marginTop: '6px' } },
        h('label', { htmlFor: 'prw-review-rules', style: { fontWeight: 600, display: 'block', fontSize: '12px', marginBottom: '3px' } }, '自定义 Review 规则（本项目）'),
        h('textarea', { id: 'prw-review-rules', value: m.rulesText, onChange: (e) => m.onRulesText(e.target.value), rows: 4, placeholder: '每行一条。只能加严，不可放宽已通过方案、官方手册或安全底线。', style: { ...inputStyle, minHeight: '70px', resize: 'vertical', fontFamily: 'inherit' } }),
        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', marginTop: '4px' } },
          h('button', { type: 'submit', disabled: m.saving, style: smallBtn }, m.saving ? '保存中…' : '保存 Review 规则'),
          m.rulesSaved ? h('span', { style: { color: COL.success, fontSize: '11px' } }, '已保存') : h('span', { style: { color: COL.muted, fontSize: '11px' } }, '保存到 REVIEW-RULES.md'))))));
  // disclaimer (view only; the gate is the consent dialog)
  out.push(h('details', { key: 'disclaimer', style: { ...boxStyle, fontSize: '11.5px', lineHeight: 1.70, color: COL.muted } },
    h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '免责声明（演示文案）'),
    h('div', { 'data-prw-disclaimer': 'true', style: { marginTop: '4px' } }, consentTerms.map((p, i) => h('p', { key: i, style: { margin: '0 0 6px' } }, p)), h('p', { style: { fontSize: '11px' } }, '条款版本 ' + ((m.consent && m.consent.termsVersion) || '—') + ' · SHA-256 ' + ((m.consent && m.consent.termsHash) || '—') + '。首次使用/版本变化须同意；记录存本机 consent.json。'))));
  out.push(h('div', { key: 'repo', style: { fontSize: '10.5px', color: COL.muted, marginTop: '6px' } }, '源码：', h('a', { href: REPO_URL, target: '_blank', rel: 'noopener noreferrer', style: { color: COL.brand } }, 'dsh-prw ↗')));
  return h('div', { 'data-prw-page': 'settings' }, out);
}

function renderBoardPage(m) {
      const msgs = Array.isArray(m.board && m.board.messages) ? m.board.messages : [];
      const filtered = Array.isArray(m.board && m.board.filtered) ? m.board.filtered : [];
      const kindLabel = { idea: '建议', bug: '问题', question: '提问' };
      const statusText = { new: '新留言', read: '已读', done: '已处理' };
      return h('div', { 'data-prw-page': 'board' },
        h('div', { style: { marginBottom: '6px' } }, h('strong', { style: { fontSize: '14px' } }, '留言板'), h('div', { style: { color: COL.muted, fontSize: '11.5px' } }, '问题、建议、一句话反馈都可以写在这里。发送前自动过滤；初版只保存在本机，不自动上传。')),
        h('div', { style: boxStyle },
          h('textarea', { value: m.boardText, onChange: (e) => m.onBoardText(e.target.value), maxLength: 1000, rows: 3, placeholder: '写下你的问题或建议…\n例：证据池希望支持搜索；或：本地 HTML 预览的确认提示能再明显一点。', 'aria-label': '留言内容', style: { ...inputStyle, minHeight: '66px', resize: 'vertical', fontFamily: 'inherit', marginBottom: '5px' } }),
          h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
            h('select', { value: m.boardKind, onChange: (e) => m.onBoardKind(e.target.value), 'aria-label': '留言类型', style: { ...inputStyle, flex: '0 1 110px', width: 'auto' } }, [['idea', '建议'], ['bug', '问题'], ['question', '提问']].map(x => h('option', { key: x[0], value: x[0] }, x[1]))),
            h('button', { type: 'button', style: { ...smallBtn, background: COL.brand, color: '#fff', borderColor: COL.brand, opacity: m.boardBusy ? 0.6 : 1 }, disabled: m.boardBusy === true, onClick: m.onBoardPost }, m.boardBusy ? '发布中…' : '发布留言')),
          m.boardMsg ? h('div', { role: 'status', 'data-board-msg': 'true', style: { fontSize: '11.5px', marginTop: '5px', color: m.boardMsg.ok ? COL.success : COL.error, whiteSpace: 'pre-wrap' } }, m.boardMsg.text) : null,
          h('div', { style: { color: COL.muted, fontSize: '10.5px', marginTop: '4px', lineHeight: 1.5 } }, '本地自动过滤：空/太短、太长、重复灌水、重复留言、疑似广告/推广、疑似密钥/凭据。被拦下的不发布、不保存原文，可修改后再发；过滤记录只留原因与时间。普通批评与普通链接不会被误杀。仅本机工作区可见，不自动上传。')),
        h('div', { style: { fontSize: '11.5px', color: COL.muted, margin: '6px 0' } }, '已发布 ' + msgs.length + ' 条 · 新留言 ' + msgs.filter(x => x.status === 'new').length + ' 条 · 自动过滤 ' + filtered.length + ' 条'),
        msgs.map((msg) => h('article', { key: msg.id, style: { ...boxStyle, padding: '8px 10px' } },
          h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', fontSize: '11px', color: COL.muted, flexWrap: 'wrap' } }, h('span', { style: { ...chipStyle, color: COL.brand, borderColor: COL.brand } }, kindLabel[msg.kind] || '留言'), h('span', null, msg.ts), h('span', { style: { marginLeft: 'auto', fontWeight: 700, color: msg.status === 'new' ? COL.brand : COL.success } }, statusText[msg.status] || msg.status)),
          h('div', { style: { fontSize: '12.5px', marginTop: '4px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, msg.text),
          msg.status !== 'done' ? h('div', { style: { marginTop: '4px' } }, h('button', { type: 'button', style: smallBtn, disabled: m.boardBusy === true, onClick: () => m.onBoardStatus(msg.id, msg.status === 'new' ? 'read' : 'done') }, msg.status === 'new' ? '标为已读' : '标为已处理')) : null)),
        msgs.length === 0 ? h('div', { style: { ...boxStyle, color: COL.muted, fontSize: '12px' } }, '还没有留言。写下第一条问题或建议吧。') : null,
        h('details', { style: boxStyle }, h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: '12px' } }, '自动过滤记录 ', h('span', { style: { color: COL.muted, fontWeight: 400 } }, filtered.length + ' 条 · 未发布')), h('div', { style: { marginTop: '4px', fontSize: '11.5px' } }, filtered.length ? filtered.map((f, i) => h('div', { key: i, style: { color: COL.muted, padding: '2px 0' } }, '不展示原文 · ' + f.reason + ' · ' + f.ts)) : h('div', { style: { color: COL.muted } }, '暂无过滤记录'))));
    }

    // ---------- session/preset guards (unchanged daily isolation) ----------
    function sessionPresetOf(state, sessionId) {
      const values = state && state.byId && state.byId[sessionId] ? state.byId[sessionId].projectionValues : undefined;
      return values && typeof values.agentPreset === 'string' ? values.agentPreset : undefined;
    }
    function isDailyModeSessionPreset(preset) { return preset === 'daily-mode'; }

    function ProgressPanel(props) {
      const useSessions = props && props.useSessions;
      const preset = typeof useSessions === 'function' ? useSessions((state) => sessionPresetOf(state, props ? props.sessionId : '')) : undefined;
      if (isDailyModeSessionPreset(preset)) {
        return h('div', { 'data-prw-daily-neutral': 'true', style: { padding: '10px', color: COL.text, fontSize: '13px', lineHeight: 1.55 } }, 'PRW 进度仅用于 PRW 模式。');
      }
      return h(PrwProgressBody, props);
    }

    function PrwProgressBody(props) {
      const sid = props && props.sessionId ? props.sessionId : '';
      const actions = props && props.actions ? props.actions : null;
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
      const [board, setBoard] = useState({ messages: [], filtered: [] });
      const [autoAdvance, setAutoAdvance] = useState(null);
      const [autoFeedback, setAutoFeedback] = useState(null);
  const [models, setModels] = useState(null);
  const [freeError, setFreeError] = useState('');
      const [prefs, setPrefs] = useState(() => loadPrefs());
      const [tab, setTabState] = useState(() => { const p = loadPrefs(); return ['project', 'evidence', 'settings', 'board'].includes(p.defaultTab) ? p.defaultTab : 'project'; });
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
      const [boardText, setBoardText] = useState('');
      const [boardKind, setBoardKind] = useState('idea');
      const [boardMsg, setBoardMsg] = useState(null);
      const [boardBusy, setBoardBusy] = useState(false);
      const selectedId = selectedRef.current;

      const loadConsent = useCallback(async () => {
        setConsentError('');
        try { const c = await api.getConsent(); setConsent(c); return c; } catch (e) { setConsentError(String(e.message || e)); return null; }
      }, []);

      const loadSelected = useCallback(async (id) => {
        if (!id) { setData(null); return; }
        try { const d = await api.getTask(id, sid); setData(d); setError(''); } catch (e) { setError(String(e.message || e)); }
      }, [sid]);
      const loadEvidence = useCallback(async (id) => {
        if (!id) { setEvidence(null); return; }
        try { const ev = await api.getEvidence(id, sid); setEvidence(ev); setEvidenceError(''); } catch (e) { if (e && e.code === 'consent_required') { loadConsent(); } setEvidenceError(String(e.message || e)); }
      }, [sid, loadConsent]);
      const loadBoard = useCallback(async () => {
        try { const b = await api.getBoard(sid); setBoard({ messages: b.messages || [], filtered: b.filtered || [] }); } catch (e) { if (e && e.code === 'consent_required') loadConsent(); }
      }, [sid, loadConsent]);
      const loadAuto = useCallback(async () => {
        try { const a = await api.getAutoAdvance(sid); setAutoAdvance(a); } catch (e) { if (e && e.code === 'consent_required') loadConsent(); }
        try { const f = await api.getAutoFeedback(sid); setAutoFeedback(f); } catch (e) { if (e && e.code === 'consent_required') loadConsent(); }
      }, [sid, loadConsent]);
      const loadModels = useCallback(async () => {
    try { const r = await api.getModels(sid); setModels(r); } catch (e) { setModels({ ok: false, error: String(e.message || e), allowed: [], roles: {} }); if (e && e.code === 'consent_required') loadConsent(); }
  }, [sid, loadConsent]);
  const loadTasks = useCallback(async () => {
        try {
          const res = await api.getTasks(sid); const ts = res.tasks || []; setTasks(ts); setError('');
          const prev = selectedRef.current;
          const next = (prev && ts.some(t => t.id === prev)) ? prev : (ts[0] ? ts[0].id : '');
          if (next !== selectedRef.current) { selectedRef.current = next; setSelected(next); }
          setLoading(false);
          return next;
        } catch (e) { if (e && e.code === 'consent_required') loadConsent(); setError(String(e.message || e)); setLoading(false); return selectedRef.current; }
      }, [sid, loadConsent]);
      const refreshAll = useCallback(async () => {
        const id = await loadTasks();
        const cur = id || selectedRef.current;
        await Promise.all([loadSelected(cur), loadEvidence(cur), loadBoard(), loadAuto(), loadModels()]);
      }, [loadTasks, loadSelected, loadEvidence, loadBoard, loadAuto, loadModels]);

      // initial consent read
      useEffect(() => {
        let alive = true;
        loadConsent().then((c) => { if (!alive) return; if (c && c.status === 'accepted') refreshAll(); });
        return () => { alive = false; };
      }, [loadConsent, refreshAll]);
      // single 5-second polling interval (only while consented) — manual refresh uses the same loader.
      useEffect(() => {
        if (!consent || consent.status !== 'accepted') return;
        refreshAll();
        const t = setInterval(() => { refreshAll(); }, 5000);
        return () => clearInterval(t);
      }, [consent && consent.status, refreshAll]);
      // rules editor tracks the selected task
      useEffect(() => {
        if (data && data.id !== rulesFor) { setRulesText((data.reviewRules) || ''); setRulesFor(data.id); setRulesSaved(false); }
      }, [data, rulesFor]);
      // when a new task is selected, reset expansion to defaults (current phase open, groups folded)
      useEffect(() => {
        setPhaseOpen({}); setGroupOpen({}); setPlanOpen(false); setConfirmItem(null);
        setEvSummaryOpen({}); setEvLinksOpen({});
      }, [selected]);
      useEffect(() => { selectedRef.current = selected; }, [selected]);

      function setTab(next) { if (['project', 'evidence', 'settings', 'board'].includes(next)) setTabState(next); }
      function changePref(key, value) { setPrefs((prev) => { const next = { ...prev, [key]: value }; savePrefs(next); return next; }); }
      function togglePhase(id) { setPhaseOpen((prev) => ({ ...prev, [id]: !(prev[id] !== undefined ? prev[id] === true : (activePhaseIndex(derivePlan(data && data.execution && data.execution.items || [])) === id || false)) })); }

      async function doAccept() { if (!canAcceptConsent(consent, consentUi.checked) || accepting) return; setAccepting(true); setConsentError(''); try { const c = await api.postConsent({ action: 'accept', version: consent.termsVersion, hash: consent.termsHash, checkbox: true }); setConsent(c); setConsentUi((u) => nextConsentUi(u, { type: 'accepted' })); if (c.status === 'accepted') { refreshAll(); } } catch (e) { setConsentError(String(e.message || e)); } finally { setAccepting(false); } }
      async function doDecline() { setAccepting(true); setConsentError(''); try { const c = await api.postConsent({ action: 'decline' }); setConsent(c); setConsentUi((u) => nextConsentUi(u, { type: 'decline' })); } catch (e) { setConsentError(String(e.message || e)); } finally { setAccepting(false); } }

      const mode = (!consent && consentError) ? 'unavailable' : consentMode(consent, { reopen: consentUi.reopen });
      if (mode !== 'accepted') {
        return h('div', { style: { padding: '10px', color: COL.text, fontSize: '13px', lineHeight: 1.55, height: '100%', overflowY: 'auto', background: COL.bg, boxSizing: 'border-box' } },
          renderConsentGate({ mode, consent, checked: consentUi.checked, canAccept: canAcceptConsent(consent, consentUi.checked), accepting, error: consentError, onCheck: (checked) => setConsentUi((u) => nextConsentUi(u, { type: 'check', checked })), onAccept: doAccept, onDecline: doDecline, onReopen: () => setConsentUi((u) => nextConsentUi(u, { type: 'reopen' })), onReload: () => loadConsent().then((c) => { if (c && c.status === 'accepted') refreshAll(); }) }));
      }

      // ----- business handlers (only reachable after consent accepted) -----
      async function toggleFreePrw(enabled) {
    if (!selected) return; setSaving(true); setError(''); setFreeError('');
    try { const r = await api.setFreePrw(selected, sid, enabled); if (enabled && r && r.ok === false) setFreeError(String(r.error || '免费 PRW 未启用')); await loadSelected(selected); }
    catch (e) { setFreeError(String(e.message || e)); }
    setSaving(false);
  }
  async function changeModel(role, value) {
    setSaving(true); setError('');
    try { let route = 'default'; if (value && value !== 'default') { try { route = JSON.parse(value); } catch { route = value; } } const r = await api.saveModel(sid, role, route); setModels(r); }
    catch (e) { setError(String(e.message || e)); try { const r = await api.getModels(sid); setModels(r); } catch { /* ignore */ } }
    setSaving(false);
  }
  async function toggleAutoAdvance(enabled) { setSaving(true); setError(''); try { const a = await api.setAutoAdvance(sid, enabled); setAutoAdvance({ ...(autoAdvance || {}), ...a }); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function toggleAutoFeedback(enabled) { setSaving(true); setError(''); try { const a = await api.setAutoFeedback(sid, enabled); setAutoFeedback(a); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function retryFeedbackNow() { setSaving(true); setRetryMessage(''); try { const r = await api.retryFeedback(sid); const rs = r.results || []; setRetryMessage(r.ok ? ('已重试/对账 ' + rs.length + ' 条' + (rs.length ? '（' + rs.map(x => (x.status || 'skipped')).join(', ') + '）' : '')) : '重试未完成'); const f = await api.getAutoFeedback(sid); setAutoFeedback(f); } catch (e) { setRetryMessage('重试失败：' + String(e.message || e)); } finally { setSaving(false); } }
      async function retryRecord(fp, confirmRepost) { setSaving(true); setRetryMessage(''); try { const r = await api.retryFeedback(sid, fp, confirmRepost === true); const x = r.result || {}; setRetryMessage('结果：' + (x.status || '已完成') + (x.error ? '（' + x.error + '）' : '') + (x.needsConfirm ? ' · 需要二次确认' : '') + (x.reconcile ? ' · 对账 ' + x.reconcile : '')); const f = await api.getAutoFeedback(sid); setAutoFeedback(f); } catch (e) { setRetryMessage('重试失败：' + String(e.message || e)); } finally { setSaving(false); } }
      async function submitLog(ev) { ev.preventDefault(); if (!selected || !logForm.message.trim()) return; setSaving(true); setError(''); try { await api.appendLog({ id: selected, sessionId: sid, actor: logForm.actor, type: logForm.type, message: logForm.message, evidence: logForm.evidence }); setLogForm((f) => ({ ...f, message: '', evidence: '' })); await loadSelected(selected); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function saveRules(ev) { ev.preventDefault(); if (!selected) return; setSaving(true); setError(''); setRulesSaved(false); try { await api.saveReviewRules(selected, sid, rulesText); setRulesSaved(true); await loadSelected(selected); } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); } }
      async function submitFeedback() {
        const f = fbRef.current;
        if (!selected) { setError('请先选择项目后再提交反馈'); return; }
        if (!f.title.trim() || !f.description.trim()) { setError('反馈标题和描述必填'); return; }
        if (!f.submissionId || !UUID_RE.test(f.submissionId)) { setFbForm((p) => ({ ...p, submissionId: newSubmissionId() })); setError('提交编号已重置，请再点一次'); return; }
        setSaving(true); setError('');
        try {
          const res = await api.saveFeedback({ sessionId: sid, projectId: selected, type: f.type, title: f.title, description: f.description, steps: f.steps, expected: f.expected, contact: f.contact, consent: true, submissionId: f.submissionId });
          setFbForm((p) => ({ ...p, result: res, submissionId: (res.upload && res.upload.status === 'uploaded') ? newSubmissionId() : p.submissionId }));
        } catch (e) { setError(String(e.message || e)); } finally { setSaving(false); }
      }
      async function postBoard() {
        const text = boardText;
        setBoardBusy(true); setBoardMsg(null); setError('');
        try {
          const res = await api.postBoard({ sessionId: sid, action: 'post', kind: boardKind, text });
          setBoard({ messages: res.messages || [], filtered: res.filtered || [] });
          if (res.result && res.result.ok === false) setBoardMsg({ ok: false, text: '未通过自动过滤：' + res.result.reason + '。没有发布，也没有保存原文。修改后可重试。' });
          else { setBoardMsg({ ok: true, text: '已通过自动过滤并发布（仅保存在本机，不自动上传）。' }); setBoardText(''); }
        } catch (e) { setBoardMsg({ ok: false, text: String(e.message || e) }); } finally { setBoardBusy(false); }
      }
      async function setBoardStatus(id, status) { setBoardBusy(true); setError(''); try { const res = await api.postBoard({ sessionId: sid, action: 'status', id, status }); setBoard({ messages: res.messages || [], filtered: res.filtered || [] }); } catch (e) { setError(String(e.message || e)); } finally { setBoardBusy(false); } }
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
          else setEvidenceError('预览不可用：当前面板没有 openResource 能力');
        } catch (e) { setEvidenceError('打开失败：' + String(e.message || e)); }
      }

      // derived data for pages
      const rawExec = data && data.execution && Array.isArray(data.execution.items) ? data.execution : null;
      const derivedItems = rawExec ? derivePlan(rawExec.items) : null;
      const logs = data && Array.isArray(data.log) ? [...data.log].reverse() : [];
      const s = data && data.status ? data.status : null;
      const currentTab = tab;
      const selectStyle = { maxWidth: '100%', minWidth: 0, flex: '1 1 150px', ...inputStyle, width: 'auto' };
      const compact = prefs.compact === true;

      const header = h('div', { key: 'header' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, h('strong', { style: { fontSize: '15px', flex: '1 1 auto' } }, '项目进度'), h('button', { type: 'button', style: smallBtn, onClick: () => { loadConsent(); refreshAll(); } }, '刷新')),
        h('div', { style: { color: COL.muted, fontSize: '11.5px', marginTop: '2px' } }, '每 5 秒自动刷新 · 固定间隔'),
        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', margin: '8px 0 4px', flexWrap: 'wrap' } },
          h('span', { style: { color: COL.muted, fontSize: '12px' } }, '项目'),
          tasks.length ? h('select', { value: selected, onChange: (e) => setSelected(e.target.value), style: selectStyle, 'aria-label': '选择项目' }, tasks.map(t => h('option', { key: t.id, value: t.id }, (t.title || t.id) + ' · ' + (t.percent || 0) + '%')))
            : h('span', { style: { color: COL.muted, fontSize: '12px' } }, loading ? '加载中…' : '暂无带 status.json 的任务')),
        error ? h('div', { role: 'alert', style: { color: COL.error, margin: '6px 0', whiteSpace: 'pre-wrap', fontSize: '12px' } }, error) : null,
        !tasks.length && !loading ? h('div', { style: { ...boxStyle, color: COL.muted } }, '在任务目录建立 status.json（参考 templates/status.example.json），这里会自动出现。') : null,
        h('div', { role: 'tablist', 'aria-label': '侧边栏视图', style: { display: 'flex', gap: '2px', borderBottom: '1px solid ' + COL.border, margin: '6px 0 8px', flexWrap: 'wrap' } },
          TABS.map(t => h('button', { key: t.id, type: 'button', role: 'tab', 'aria-selected': currentTab === t.id, 'data-prw-tab': t.id, onClick: () => setTab(t.id), style: { font: 'inherit', fontSize: '12.5px', padding: '5px 9px', border: 'none', borderBottom: currentTab === t.id ? '2px solid ' + COL.brand : '2px solid transparent', background: 'transparent', color: currentTab === t.id ? COL.brand : COL.muted, fontWeight: currentTab === t.id ? 700 : 400, cursor: 'pointer' } }, t.label))));

      let page = null;
      if (currentTab === 'project') {
        page = renderProjectPage({
          status: s, fullExecution: rawExec, execution: derivedItems, loading, selected, prefs, phaseOpen, groupOpen, planOpen,
          onTogglePhase: (id) => setPhaseOpen((p) => ({ ...p, [id]: !(p[id] !== undefined ? p[id] === true : (derivedItems ? activePhaseIndex(derivedItems) === derivedItems.findIndex(x => String(x.id) === String(id)) : false)) })),
          onToggleGroup: (id) => setGroupOpen((p) => ({ ...p, [id]: !(p[id] === true) })),
          onTogglePlan: () => setPlanOpen((v) => !v), onEvidenceJump: jumpEvidence, onOpenRunLog: openRunLog,
        });
      } else if (currentTab === 'evidence') {
        page = renderEvidencePage({ evidence: evidenceError ? null : evidence, evidenceError, loading, ui: { evSummaryOpen, evLinksOpen }, onToggleEvidenceSummary: toggleEvidenceSummary, onToggleEvidenceLinks: toggleEvidenceLinks, onRequestOpen: requestOpenLocal });
      } else if (currentTab === 'settings') {
        page = renderSettingsPage({
          status: s, prefs, autoAdvance, autoFeedback, consent, saving, retryMessage, models, freeError, watchdogLog: (data && data.watchdogLog) || [], onChangeModel: changeModel, logs, logForm, rulesText, rulesSaved, selected, fbForm, fbResult: fbForm.result,
          onChangePref: changePref, onToggleFreePrw: toggleFreePrw, onToggleAutoAdvance: toggleAutoAdvance, onToggleAutoFeedback: toggleAutoFeedback, onRetryFeedback: retryFeedbackNow, onRetryRecord: retryRecord,
          onSubmitLog: submitLog, onLogForm: setLogForm, onSaveRules: saveRules, onRulesText: (v) => { setRulesText(v); setRulesSaved(false); }, onFbForm: (next) => setFbForm(next), onSubmitFeedback: submitFeedback,
        });
      } else {
        page = renderBoardPage({ board, boardText, boardKind, boardMsg, boardBusy, onBoardText: setBoardText, onBoardKind: setBoardKind, onBoardPost: postBoard, onBoardStatus: setBoardStatus });
      }

      const confirm = confirmItem && currentTab === 'evidence' ? renderConfirmGate({ item: confirmItem, onCancel: () => setConfirmItem(null), onConfirm: confirmOpenLocal }) : null;

      return h('div', { 'data-prw-consent': 'accepted', style: { padding: '10px', color: COL.text, fontSize: '13px', lineHeight: 1.55, height: '100%', overflowY: 'auto', background: COL.bg, boxSizing: 'border-box', ...(compact ? { lineHeight: 1.4 } : {}) } },
        header, confirm, h('div', { 'data-prw-tabpanel': currentTab }, page));
    }

    // Header button factory: only the explicit daily-mode preset suppresses the PRW entry.
    function openRunLog() { setTabState('settings'); setTimeout(() => { try { const r = document.querySelector('[data-prw-runlog]'); const b = document.querySelector('[data-prw-backstage]'); if (r) r.open = true; if (b) b.open = true; } catch { /* ignore */ } }, 30); }
  function makeHeaderButton(ctx) {
      return function HeaderButton(props) {
        const useSessions = props && props.useSessions;
        const preset = typeof useSessions === 'function' ? useSessions((state) => sessionPresetOf(state, props ? props.sessionId : '')) : undefined;
        if (isDailyModeSessionPreset(preset)) return null;
        return h('button', { type: 'button', title: '打开项目进度侧边栏', onClick: () => ctx.sidebarRight.openTab('prw-progress'), style: { font: 'inherit', fontSize: '12px', padding: '2px 9px', border: '1px solid currentColor', borderRadius: '7px', background: 'transparent', color: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap' } }, '项目进度');
      };
    }

    return {
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        try { if (ctx.sidebarRight && typeof ctx.sidebarRight.openResource === 'function') fallbackOpenResource = (address, options) => ctx.sidebarRight.openResource(address, options); } catch { /* ignore */ }
        const HeaderButton = makeHeaderButton(ctx);
        ctx.effect(() => ctx.sidebarRightTabs.register({ id: 'prw:progress', kind: 'prw-progress', title: () => '项目进度' }));
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'prw:progress' }, ProgressPanel));
        ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({ name: 'conversation.session.header.actions', id: 'prw-progress-open', order: 50, label: '项目进度' }, HeaderButton));
      },
      __test: { deriveRunRecords, deriveOutputChecks, renderOutputChecks, ocShortTitle, fmtClock, fmtLogTime,
        sessionPresetOf, isDailyModeSessionPreset, ProgressPanel, PrwProgressBody, makeHeaderButton,
        derivePlan, overallPct, activePhaseIndex, indexTasks, canonicalKeyOf, evidenceAddress, consentMode, canAcceptConsent, nextConsentUi,
        renderConsentGate, renderProjectPage, renderEvidencePage, renderEvidenceLink, renderConfirmGate, renderSettingsPage, renderBoardPage,
        TABS, PREFS_KEY, DEFAULT_PREFS, loadPrefs,
      },
    };
  },
});
