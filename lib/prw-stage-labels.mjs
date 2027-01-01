// Static zh/en mapping for PRW task status labels (single source consumed by the Host API view).
// No translation engine, no network: 12 frozen entries; unknown values are shown exactly as written.
//
// Display contract (PLAN-FROZEN §1.1 / demo):
//   - normalize: trim -> lowercase -> whitespace/underscore runs -> '-'
//   - match against key, zh, en and aliases (case/space/underscore insensitive)
//   - zh display: an input that already contains CJK keeps its own Chinese wording (trimmed);
//     English labels / legacy slugs are normalized to the table's zh label; unknown -> raw
//   - en display: a hit uses the table's en label; unknown -> raw
//   - free-form text is never translated

const ENTRIES = [
  { key: 'roundtable', zh: '圆桌规划中', en: 'Roundtable planning', aliases: ['roundtable', 'planning', 'roundtable-planning', 'roundtable_planning', 'roundtable planning', '圆桌', '圆桌规划'] },
  { key: 'plan-review', zh: '方案门审查', en: 'Plan review', aliases: ['plan-review', 'plan_review', 'plan review', 'planning-review', 'review-plan', '方案评审', '方案评审中'] },
  { key: 'implementation', zh: '实施中', en: 'Implementation', aliases: ['implementing', 'implementation', 'implement', 'in-progress', 'in_progress', 'executing', '实现中'] },
  { key: 'self-test', zh: '自测中', en: 'Self-test', aliases: ['self-test', 'self_test', 'self test', 'selftest', 'testing', '自测'] },
  { key: 'artifact-review', zh: '产物门审查', en: 'Artifact review', aliases: ['artifact-review', 'artifact_review', 'artifact review', 'review', 'code-review', '产物审查'] },
  { key: 'wh-verify', zh: 'WH 独立验证', en: 'WH verification', aliases: ['wh-verify', 'wh_verify', 'wh verification', 'wh-verification', 'verification', 'verify', '独立验证', 'WH独立验证'] },
  { key: 'lead-acceptance', zh: '等待 Lead 验收', en: 'Lead acceptance', aliases: ['lead-acceptance', 'lead_acceptance', 'lead acceptance', 'acceptance', '待 lead 验收', '等待lead验收'] },
  { key: 'done', zh: '已完成', en: 'Completed', aliases: ['done', 'completed', 'complete', 'finished', '完成'] },
  { key: 'paused', zh: '已暂停', en: 'Paused', aliases: ['paused', 'pause', 'on-hold', 'suspended', '暂停'] },
  { key: 'blocked', zh: '阻塞', en: 'Blocked', aliases: ['blocked', 'block', '已阻塞'] },
  { key: 'failed', zh: '失败', en: 'Failed', aliases: ['failed', 'fail', 'error', 'failed-state'] },
  { key: 'unknown', zh: '未知', en: 'Unknown', aliases: ['unknown', 'n/a', 'na'] },
];

/** Frozen 12-entry table; each entry is { key, zh, en, aliases }. Single source for Host + tests. */
export const STAGE_LABELS = Object.freeze(ENTRIES.map((e) => Object.freeze({ key: e.key, zh: e.zh, en: e.en, aliases: Object.freeze(e.aliases.slice()) })));

const ENTRIES_BY_KEY = STAGE_LABELS;

/** Normalize a stage token: trim -> lowercase -> whitespace/underscore runs become '-'. Empty stays empty. */
export function normStage(value) {
  return String(value === null || value === undefined ? '' : value).trim().toLowerCase().replace(/[\s_]+/g, '-');
}

/** Find the table entry for a raw stage value; null when there is no match (never guesses). */
export function lookupStageLabel(raw) {
  const key = normStage(raw);
  if (!key) return null;
  for (const entry of ENTRIES_BY_KEY) {
    if (normStage(entry.key) === key || normStage(entry.zh) === key || normStage(entry.en) === key) return entry;
    for (const alias of entry.aliases) if (normStage(alias) === key) return entry;
  }
  return null;
}

/** Safe text form of any raw stage value (never throws, never translates free text). */
function rawText(raw) {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw.trim();
  try { return String(raw).trim(); } catch { return ''; }
}

const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

/**
 * Resolve a raw stage value into display labels.
 * Returns { key, zh, en, raw, hasCjk }: key is the matched entry key or null; zh/en are the display labels
 * for the Chinese/English UI (CJK input keeps its own Chinese wording in zh; unknown values are raw).
 */
export function resolveStageLabel(raw) {
  const text = rawText(raw);
  const hasCjk = CJK_RE.test(text);
  const hit = lookupStageLabel(text);
  if (!hit) return { key: null, zh: text, en: text, raw: text, hasCjk };
  // zh UI: Chinese input keeps its original wording; English labels / legacy slugs normalize to table zh.
  const zh = hasCjk ? text : hit.zh;
  return { key: hit.key, zh, en: hit.en, raw: text, hasCjk };
}

/**
 * Format a stage value for a UI language ('zh' default, 'en'). Empty input renders as an em dash.
 * Unknown values are returned verbatim; free-form text is never translated.
 */
export function formatStageLabel(raw, lang) {
  const r = resolveStageLabel(raw);
  if (!r.raw) return '—';
  return lang === 'en' ? r.en : r.zh;
}

/** Non-destructive display field attached to API views: { zh, en } only. */
export function stageLabelOf(raw) {
  const r = resolveStageLabel(raw);
  return { zh: r.zh, en: r.en };
}
