// Roundtable seats (任务级圆桌席位配置 + 真实圆桌记录读取).
// - Default 6 seats are frozen in code: never stored in seats.json, so config can never remove/rename/disable them.
// - Custom seats live in <task>/roundtable/seats.json (add / toggle / remove only; atomic write; corrupt => fail-safe to defaults).
// - Roundtable records live in <task>/roundtable/ROUNDTABLE.json (written by the Lead). current.seats / frozenRounds[].participants
//   are the round-opening snapshot (default 6 + custom enabled at that moment): changing seats.json never rewrites an open round.
import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { nowPlus8 } from "./prw-progress.mjs";
import { parseJsonText } from "./prw-json-compat.mjs";

export const SEATS_SCHEMA_VERSION = 1;
export const MAX_CUSTOM_SEATS = 12;
export const NAME_MAX = 30;
export const ANGLE_MAX = 80;
export const PROMPT_MAX = 600;
export const ROUNDTABLE_LOG_MAX_FILE = 512 * 1024;
export const SEATS_FILE_MAX_BYTES = 256 * 1024;
export const MIN_ROUND_SEATS = 6;
export const MAX_ROUND_SEATS = 38;
export const MAX_ROUND_RECORDS = 200;
export const MAX_FROZEN_ROUNDS = 20;
export const ROUNDTABLE_RETURN_RECORDS = 60;
export const ROUNDTABLE_RETURN_FROZEN = 5;

export const SEAT_KINDS = Object.freeze(["proposal", "objection", "response", "revision", "note", "cost_question", "cost_response", "minimal_evidence"]);
export const DEFAULT_SEAT_IDS = Object.freeze(["proposal", "safety", "user", "challenge", "split", "cost"]);
export const SEATS_CORRUPT_ERROR = "Seat configuration is corrupted; only the 6 default seats are used (custom seats unavailable, writes are blocked)";

export const ROUNDTABLE_HOST = Object.freeze({
  name: "Lead",
  role: "Host",
  note: "Runs the process, records objections and responses, and freezes the plan once the three conditions hold (no new valid objection from Challenge + all Cost minimal-action questions closed + every retained proposal has non-reducible evidence); does not draft for the Proposal seat and does not hunt for objections",
});

// Frozen default 6 seats. Built-in data is English canonical; the Chinese UI translates it by seat id
// (lib is the single Host source; custom seats are user content and stay as written in both languages).
export const DEFAULT_SEATS = Object.freeze([
  Object.freeze({
    id: "proposal", name: "Proposal seat", angle: "Plan drafting / objections / revisions",
    desc: "Proposal provider: drafts the plan, key premises and alternatives from direction and feasibility only; does not trade off other seats or self-limit by their preferences; answers objections one by one and revises until there is no new objection.",
    prompt: "From this seat's perspective (Proposal seat / direction and feasibility), propose an executable plan, key premises, alternatives and feasibility evidence; do not trade off other seats or self-limit; answer every seat's objections and the Cost seat's minimal-achievable-action review and revise until there is no new objection.",
  }),
  Object.freeze({
    id: "safety", name: "Safety", angle: "Safety boundaries / compliance risks",
    desc: "Only raises requirements and improvements for safety, permissions, irreversible actions and compliance risks; does not trade off other seats, does not manage cost or user concerns, never lowers safety for savings; offers the smallest viable mitigation for each risk.",
    prompt: "From this seat's perspective (Safety / permissions / irreversible actions / compliance risks), raise evidence-backed requirements, risks and improvements; do not trade off other seats or self-limit for cost; submit non-reducible evidence as required by the Cost seat.",
  }),
  Object.freeze({
    id: "user", name: "User perspective", angle: "User experience / usage scenarios",
    desc: "Only raises requirements and improvements from real users' scenarios, experience and clarity; does not trade off other seats or manage safety/cost; points out user pitfalls and improvements.",
    prompt: "From this seat's perspective (real user view), raise evidence-backed requirements, UX issues and improvements; do not trade off other seats, do not manage safety/cost, do not self-limit; submit non-reducible evidence as required by the Cost seat.",
  }),
  Object.freeze({
    id: "challenge", name: "Challenge seat", angle: "Independent challenge",
    desc: "Only raises new, evidence-backed objections from an independent review/challenge angle; does not trade off other seats' choices; no new valid objection is one necessary condition for freezing.",
    prompt: "Challenge with evidence only from an independent challenge perspective; do not trade off other seats; review only direction and feasibility until there is no new valid objection; submit non-reducible evidence as required by the Cost seat.",
  }),
  Object.freeze({
    id: "split", name: "Task-split seat", angle: "Task breakdown",
    desc: "Only proposes the task tree, parallel/pulse/serial execution shape and its evidence; does not trade off other seats' choices; outputs TASK-SPLIT.",
    prompt: "From this seat's perspective (task breakdown / execution shape), propose an evidence-backed task tree, parallel/pulse/serial split and rationale; do not trade off other seats; submit non-reducible evidence as required by the Cost seat.",
  }),
  Object.freeze({
    id: "cost", name: "Cost", angle: "Cost / resources & time / minimal-achievable-action review (last)",
    desc: "Final review: after the other seats have spoken fully, only from cost, resource use, time, return on effort and minimal achievable action, question each proposal item by item and require evidence that it cannot be reduced further; prefer cheaper options without lowering safety or acceptance baselines.",
    prompt: "Last (after other seats speak): review proposals only from cost / resources / time / return on effort and minimal achievable action; question the proposer item by item and require evidence that no further reduction is possible (reuse / shrink / degrade / what breaks if removed); require revision when reduction is possible and re-check next round; do not speak for other seats and do not lower safety or acceptance baselines; also keep the cost/resource/time/return duties and prefer cheaper options.",
  }),
]);

const RESERVED_NAMES = new Set([...DEFAULT_SEATS.map((s) => normName(s.name)), "主持人", "lead"]);
const CUSTOM_ID_RE = /^custom-[0-9a-f]{8}$/;
const C0_RE = /[\u0000-\u001f\u007f]/;
const C0_EXCEPT_NEWLINE_RE = /[\u0000-\u0009\u000b-\u001f\u007f]/;

function normName(v) { return String(v ?? "").trim().toLowerCase(); }
function isPlainObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

function seatError(message, code, statusCode) {
  const e = new Error(message);
  e.expose = true;
  e.code = code;
  if (statusCode) e.statusCode = statusCode;
  return e;
}

export function roundtableDir(taskDir) { return path.join(path.resolve(taskDir), "roundtable"); }
export function seatsFilePath(taskDir) { return path.join(roundtableDir(taskDir), "seats.json"); }
export function roundtableLogPath(taskDir) { return path.join(roundtableDir(taskDir), "ROUNDTABLE.json"); }

export function derivePrompt(name, angle) {
  return "From this seat's perspective (" + String(name ?? "") + ": " + String(angle ?? "") + "), raise evidence-backed opinions; do not trade off other seats; do not replace any default seat's duties; submit non-reducible evidence as required by the Cost seat.";
}

/** Field-level validation for a custom seat. Unknown fields are ignored (caller passes only documented fields). */
export function validateSeatFields(input) {
  const errors = [];
  const src = isPlainObject(input) ? input : {};
  const name = typeof src.name === "string" ? src.name.trim() : "";
  const angle = typeof src.angle === "string" ? src.angle.trim() : "";
  const prompt = (typeof src.prompt === "string" ? src.prompt : "").replace(/\r\n?/g, "\n").trim();
  if (!name) errors.push("请填写席位名称。");
  else if (name.length > NAME_MAX) errors.push("席位名称过长（最多 " + NAME_MAX + " 字）。");
  else if (C0_RE.test(name)) errors.push("席位名称不能包含控制字符。");
  if (!angle) errors.push("请填写角度/关注点。");
  else if (angle.length > ANGLE_MAX) errors.push("角度/关注点过长（最多 " + ANGLE_MAX + " 字）。");
  else if (C0_RE.test(angle)) errors.push("角度/关注点不能包含控制字符。");
  if (prompt.length > PROMPT_MAX) errors.push("提示词过长（最多 " + PROMPT_MAX + " 字）。");
  else if (C0_EXCEPT_NEWLINE_RE.test(prompt)) errors.push("提示词不能包含控制字符（可含换行）。");
  if (errors.length) return { ok: false, errors, value: null };
  return { ok: true, errors: [], value: { name, angle, prompt } };
}

export function emptySeatsConfig() {
  return { schemaVersion: SEATS_SCHEMA_VERSION, revision: 0, updatedAt: null, custom: [] };
}

function parseSeatsConfig(raw) {
  if (!isPlainObject(raw)) return { ok: false };
  if (raw.schemaVersion !== SEATS_SCHEMA_VERSION) return { ok: false };
  if (!Number.isInteger(raw.revision) || raw.revision < 1) return { ok: false };
  if (raw.updatedAt !== undefined && raw.updatedAt !== null && (typeof raw.updatedAt !== "string" || raw.updatedAt.length > 40)) return { ok: false };
  if (!Array.isArray(raw.custom) || raw.custom.length > MAX_CUSTOM_SEATS) return { ok: false };
  const seenIds = new Set();
  const seenNames = new Set(RESERVED_NAMES);
  const custom = [];
  for (const rec of raw.custom) {
    if (!isPlainObject(rec)) return { ok: false };
    if (typeof rec.id !== "string" || !CUSTOM_ID_RE.test(rec.id) || seenIds.has(rec.id)) return { ok: false };
    const v = validateSeatFields({ name: rec.name, angle: rec.angle, prompt: rec.prompt });
    if (!v.ok) return { ok: false };
    const nn = normName(v.value.name);
    if (seenNames.has(nn)) return { ok: false };
    if (typeof rec.enabled !== "boolean") return { ok: false };
    for (const k of ["createdAt", "updatedAt"]) {
      if (rec[k] !== undefined && rec[k] !== null && (typeof rec[k] !== "string" || rec[k].length > 40)) return { ok: false };
    }
    seenIds.add(rec.id); seenNames.add(nn);
    custom.push({
      id: rec.id, name: v.value.name, angle: v.value.angle, prompt: v.value.prompt, enabled: rec.enabled,
      createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "", updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : "",
    });
  }
  return { ok: true, config: { schemaVersion: SEATS_SCHEMA_VERSION, revision: raw.revision, updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null, custom } };
}

/** Read <task>/roundtable/seats.json. Missing => defaults; invalid/corrupt => defaults + status "corrupt" (never throws). */
export function readSeatsConfig(taskDir) {
  let raw;
  try { raw = fs.readFileSync(seatsFilePath(taskDir), "utf8"); } catch (e) {
    if (e && e.code === "ENOENT") return { status: "missing", config: emptySeatsConfig(), error: null };
    return { status: "corrupt", config: emptySeatsConfig(), error: SEATS_CORRUPT_ERROR };
  }
  if (Buffer.byteLength(raw, "utf8") > SEATS_FILE_MAX_BYTES) return { status: "corrupt", config: emptySeatsConfig(), error: SEATS_CORRUPT_ERROR };
  const parsed = parseJsonText(raw);
  if (!parsed.ok) return { status: "corrupt", config: emptySeatsConfig(), error: SEATS_CORRUPT_ERROR };
  const res = parseSeatsConfig(parsed.value);
  if (!res.ok) return { status: "corrupt", config: emptySeatsConfig(), error: SEATS_CORRUPT_ERROR };
  return { status: "ok", config: res.config, error: null };
}

/** Atomic write: temp file in the same directory, then rename over seats.json. Cleans the temp file on failure. */
export function writeSeatsConfigAtomic(taskDir, config) {
  const dir = roundtableDir(taskDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = seatsFilePath(taskDir);
  const tmp = path.join(dir, "seats.json.tmp-" + process.pid + "-" + randomBytes(6).toString("hex"));
  const text = JSON.stringify(config, null, 2) + "\n";
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore cleanup failure */ }
    throw e;
  }
  return config;
}

function newCustomId(existingIds) {
  for (let i = 0; i < 8; i++) {
    const id = "custom-" + randomUUID().replace(/-/g, "").slice(0, 8);
    if (!existingIds.has(id)) return id;
  }
  return "custom-" + randomBytes(4).toString("hex");
}

/**
 * Apply one whitelisted write action to a normalized config. Returns the next config; never writes files.
 * Allowed actions: add / toggle / remove. Default 6 seat ids are always rejected with roundtable_seat_fixed.
 */
export function applySeatAction(config, body, { now = nowPlus8() } = {}) {
  const base = parseSeatsConfig(config);
  const cur = base.ok ? base.config : emptySeatsConfig();
  const next = { schemaVersion: SEATS_SCHEMA_VERSION, revision: cur.revision + 1, updatedAt: now, custom: cur.custom.map((c) => ({ ...c })) };
  const src = isPlainObject(body) ? body : {};
  const action = typeof src.action === "string" ? src.action : "";
  if (action === "add") {
    const v = validateSeatFields({ name: src.name, angle: src.angle, prompt: src.prompt });
    if (!v.ok) throw seatError(v.errors.join(" "), "roundtable_seat_invalid", 400);
    const nn = normName(v.value.name);
    if (RESERVED_NAMES.has(nn) || next.custom.some((c) => normName(c.name) === nn)) throw seatError("已有同名席位，请换一个名称。", "roundtable_seat_name_taken", 409);
    if (next.custom.length >= MAX_CUSTOM_SEATS) throw seatError("自定义席位已达上限（最多 " + MAX_CUSTOM_SEATS + " 席），请先移除不用的席位。", "roundtable_seats_limit", 409);
    const id = newCustomId(new Set(next.custom.map((c) => c.id)));
    next.custom.push({ id, name: v.value.name, angle: v.value.angle, prompt: v.value.prompt || derivePrompt(v.value.name, v.value.angle), enabled: true, createdAt: now, updatedAt: now });
    return next;
  }
  const seatId = typeof src.seatId === "string" ? src.seatId : "";
  if (action === "toggle" || action === "remove") {
    if (!seatId) throw seatError("缺少 seatId。", "roundtable_seat_invalid", 400);
    if (DEFAULT_SEAT_IDS.includes(seatId)) throw seatError("默认 6 席固定参与，不可移除或停用。", "roundtable_seat_fixed", 400);
    const idx = next.custom.findIndex((c) => c.id === seatId);
    if (idx < 0) throw seatError("席位不存在（可能已被移除）。", "roundtable_seat_not_found", 404);
    if (action === "toggle") {
      if (typeof src.enabled !== "boolean") throw seatError("enabled 必须是布尔值。", "roundtable_seat_invalid", 400);
      next.custom[idx].enabled = src.enabled;
      next.custom[idx].updatedAt = now;
      return next;
    }
    next.custom.splice(idx, 1);
    return next;
  }
  throw seatError("席位动作无效（仅支持 add / toggle / remove）。", "roundtable_seat_action_invalid", 400);
}

function validateSnapshotList(list) {
  if (!Array.isArray(list) || list.length < MIN_ROUND_SEATS || list.length > MAX_ROUND_SEATS) return null;
  const seen = new Set();
  for (const id of list) {
    if (typeof id !== "string" || !id || id.length > 64 || C0_RE.test(id)) return null;
    if (seen.has(id)) return null;
    seen.add(id);
  }
  return [...list];
}
function missingDefaults(seats) { return DEFAULT_SEAT_IDS.filter((id) => !seats.includes(id)); }

function emptyRoundtableLog(status) {
  return { status, current: null, frozenRounds: [], warnings: [], missingDefaultSeats: [] };
}

/**
 * Read <task>/roundtable/ROUNDTABLE.json (Lead-written).
 * current.seats / frozenRounds[].participants are round-opening snapshots (id arrays incl. the 6 defaults).
 * Structural problems => status "corrupt" (never throws). Valid snapshots missing some default ids => ok + warnings (never fabricated).
 */
export function readRoundtableLog(taskDir) {
  let raw;
  try { raw = fs.readFileSync(roundtableLogPath(taskDir), "utf8"); } catch (e) {
    if (e && e.code === "ENOENT") return emptyRoundtableLog("missing");
    return emptyRoundtableLog("corrupt");
  }
  if (Buffer.byteLength(raw, "utf8") > ROUNDTABLE_LOG_MAX_FILE) return emptyRoundtableLog("corrupt");
  const parsedRes = parseJsonText(raw);
  if (!parsedRes.ok) return emptyRoundtableLog("corrupt");
  const parsed = parsedRes.value;
  if (!isPlainObject(parsed) || parsed.schemaVersion !== 1) return emptyRoundtableLog("corrupt");
  const warnings = [];
  let current = null;
  if (parsed.current !== undefined && parsed.current !== null) {
    const c = parsed.current;
    if (!isPlainObject(c) || !Number.isInteger(c.round) || c.round < 1 || !["open", "frozen"].includes(c.status)) return emptyRoundtableLog("corrupt");
    const seats = validateSnapshotList(c.seats);
    if (!seats) return emptyRoundtableLog("corrupt");
    const rawRecords = c.records === undefined ? [] : c.records;
    if (!Array.isArray(rawRecords)) return emptyRoundtableLog("corrupt");
    const records = [];
    for (const r of rawRecords) {
      if (!isPlainObject(r)) return emptyRoundtableLog("corrupt");
      if (typeof r.seatId !== "string" || !seats.includes(r.seatId)) return emptyRoundtableLog("corrupt");
      if (typeof r.summary !== "string" || !r.summary.trim()) return emptyRoundtableLog("corrupt");
      if (r.evidence !== undefined && r.evidence !== null && typeof r.evidence !== "string") return emptyRoundtableLog("corrupt");
      if (r.at !== undefined && r.at !== null && typeof r.at !== "string") return emptyRoundtableLog("corrupt");
      records.push({
        seatId: r.seatId,
        kind: typeof r.kind === "string" && SEAT_KINDS.includes(r.kind) ? r.kind : "note",
        summary: r.summary.trim().slice(0, 500),
        evidence: typeof r.evidence === "string" ? r.evidence.trim().slice(0, 300) : "",
        at: typeof r.at === "string" ? r.at.trim().slice(0, 40) : "",
      });
    }
    current = { round: c.round, status: c.status, seats, records: records.slice(-MAX_ROUND_RECORDS) };
    const miss = missingDefaults(seats);
    if (miss.length) warnings.push("missing_default_seats:" + c.round + ":" + miss.join(","));
  }
  let frozenRounds = [];
  if (parsed.frozenRounds !== undefined && parsed.frozenRounds !== null) {
    if (!Array.isArray(parsed.frozenRounds)) return emptyRoundtableLog("corrupt");
    for (const f of parsed.frozenRounds) {
      if (!isPlainObject(f) || !Number.isInteger(f.round) || f.round < 1) return emptyRoundtableLog("corrupt");
      const participants = validateSnapshotList(f.participants);
      if (!participants) return emptyRoundtableLog("corrupt");
      if (f.frozenAt !== undefined && f.frozenAt !== null && typeof f.frozenAt !== "string") return emptyRoundtableLog("corrupt");
      if (f.planFile !== undefined && f.planFile !== null && typeof f.planFile !== "string") return emptyRoundtableLog("corrupt");
      frozenRounds.push({
        round: f.round, frozenAt: typeof f.frozenAt === "string" ? f.frozenAt.trim().slice(0, 40) : "",
        planFile: typeof f.planFile === "string" ? f.planFile.trim().slice(0, 200) : "", participants,
        noNewObjections: f.noNewObjections === true,
        costQuestionsClosed: f.costQuestionsClosed === true,
        minimalEvidenceComplete: f.minimalEvidenceComplete === true,
      });
      const miss = missingDefaults(participants);
      if (miss.length) warnings.push("missing_default_seats:" + f.round + ":" + miss.join(","));
    }
    frozenRounds = frozenRounds.slice(-MAX_FROZEN_ROUNDS);
  }
  return {
    status: "ok", current, frozenRounds, warnings,
    missingDefaultSeats: current ? missingDefaults(current.seats) : [],
  };
}

/** Build the GET/POST response view for one task. Pure read; never throws on corrupt files. */
export function seatsView({ taskDir, rootKey = null, id = null, writable = true } = {}) {
  const seatState = readSeatsConfig(taskDir);
  const log = readRoundtableLog(taskDir);
  const custom = seatState.config.custom;
  const customEnabledList = custom.filter((c) => c.enabled === true);
  const customEnabled = customEnabledList.length;
  // Default order: proposal, safety, user, challenge, split, cost. Custom seats insert before cost (last default).
  const nonCostDefaults = DEFAULT_SEATS.filter((s) => s.id !== "cost");
  const costDefault = DEFAULT_SEATS.find((s) => s.id === "cost");
  const seats = [
    ...nonCostDefaults.map((s) => ({ id: s.id, name: s.name, angle: s.angle, desc: s.desc, prompt: s.prompt, kind: "default", fixed: true, enabled: true, removable: false, toggleable: false })),
    ...custom.map((c) => ({
      id: c.id, name: c.name, angle: c.angle, desc: "Custom seat · angle: " + c.angle, prompt: c.prompt, effectivePrompt: c.prompt || derivePrompt(c.name, c.angle),
      kind: "custom", fixed: false, enabled: c.enabled === true, removable: true, toggleable: true, createdAt: c.createdAt, updatedAt: c.updatedAt,
    })),
    ...(costDefault ? [{
      id: costDefault.id, name: costDefault.name, angle: costDefault.angle, desc: costDefault.desc, prompt: costDefault.prompt,
      kind: "default", fixed: true, enabled: true, removable: false, toggleable: false,
    }] : []),
  ];
  return {
    ok: true, schemaVersion: SEATS_SCHEMA_VERSION, id, rootKey, writable: writable !== false,
    host: { ...ROUNDTABLE_HOST },
    seats,
    counts: { default: DEFAULT_SEATS.length, customTotal: custom.length, customEnabled, active: DEFAULT_SEATS.length + customEnabled },
    activeSeatIds: [...nonCostDefaults.map((s) => s.id), ...customEnabledList.map((c) => c.id), "cost"],
    revision: seatState.config.revision, updatedAt: seatState.config.updatedAt,
    status: seatState.status, error: seatState.status === "corrupt" ? SEATS_CORRUPT_ERROR : null,
    limits: { maxCustom: MAX_CUSTOM_SEATS, nameMax: NAME_MAX, angleMax: ANGLE_MAX, promptMax: PROMPT_MAX },
    roundtable: {
      status: log.status,
      current: log.current ? { ...log.current, records: log.current.records.slice(-ROUNDTABLE_RETURN_RECORDS) } : null,
      frozenRounds: log.frozenRounds.slice(-ROUNDTABLE_RETURN_FROZEN),
      warnings: log.warnings, missingDefaultSeats: log.missingDefaultSeats,
    },
  };
}
