// Dynamic (plugin-registered) provider discovery and strict free-evidence evaluation for Free PRW.
// Read-only: discovers providers/models through DSH ctx.llm (no inference), reads OFM public state
// from its data directory, and never reads/prints credentials or sends paid/account/aggregate requests.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseJsonText } from "./prw-json-compat.mjs";
import { MIN_FREE_PARAMS_B, parseTotalParametersB, parseTotalParametersBFromId } from "./prw-free-models.mjs";

export const OFM_PROVIDERS = Object.freeze(["our-free-model", "our-free-model-region"]);
export const OFM_FREE_EVIDENCE = "ofm_free_lane_catalog";
export const DYNAMIC_UNAVAILABLE = "dynamic_unavailable";
export const REQUIRED_SMOKE_ROLES = Object.freeze(["PM", "Review", "WH"]);

function sha256Hex(text) { return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex"); }
function isOfmProvider(provider) { return provider === "our-free-model" || provider === "our-free-model-region"; }
function routeAllowed(allowed, provider, model) {
  return !!allowed && allowed.status === "ok" && Array.isArray(allowed.routes) && allowed.routes.some(r => r.provider === provider && r.model === model);
}
function cleanModel(m, provider) {
  if (!m || typeof m !== "object" || typeof m.id !== "string" || !m.id) return null;
  const out = {
    provider: typeof m.provider === "string" && m.provider ? m.provider : provider,
    id: m.id,
    name: typeof m.name === "string" && m.name ? m.name : m.id,
  };
  if (typeof m.description === "string") out.description = m.description.slice(0, 2000);
  if (Array.isArray(m.inputModalities)) out.inputModalities = m.inputModalities.filter(x => typeof x === "string").slice(0, 8);
  if (m.badge && typeof m.badge === "object") {
    const text = typeof m.badge.text === "string" ? m.badge.text : (m.badge.text && typeof m.badge.text === "object" ? { ...m.badge.text } : null);
    if (text !== null) out.badge = { text, ...(typeof m.badge.tone === "string" ? { tone: m.badge.tone } : {}) };
  }
  return out;
}

function withTimeout(promise, ms, onTimeout = "timeout") {
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ __timeout: true, onTimeout }), Math.max(1, ms)); timer.unref?.(); });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

/** Discover runtime-registered providers via DSH ctx.llm (read-only listProviders + listModels per provider). */
export async function discoverDynamicProviders({ llm = null, timeoutMs = 5000, now = () => Date.now() } = {}) {
  const at = new Date(now()).toISOString();
  const out = { ok: false, at, providers: [], errors: [], unavailable: null };
  if (!llm || typeof llm.listProviders !== "function") {
    out.unavailable = DYNAMIC_UNAVAILABLE;
    out.errors.push({ stage: "listProviders", error: "llm_unavailable" });
    return out;
  }
  let listed;
  try { listed = llm.listProviders(); }
  catch { out.unavailable = DYNAMIC_UNAVAILABLE; out.errors.push({ stage: "listProviders", error: "list_providers_failed" }); return out; }
  if (!Array.isArray(listed)) { out.unavailable = DYNAMIC_UNAVAILABLE; out.errors.push({ stage: "listProviders", error: "list_providers_invalid" }); return out; }
  const seen = new Set();
  for (const p of listed) {
    const id = typeof p === "string" ? p : (p && typeof p.id === "string" ? p.id : "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof p?.name === "string" && p.name ? p.name : id;
    let models = [];
    try {
      if (typeof llm.listModels !== "function") throw Object.assign(new Error("listModels unavailable"), { code: "list_models_unavailable" });
      const raw = await withTimeout(Promise.resolve().then(() => llm.listModels(id)), timeoutMs);
      if (raw && raw.__timeout) { out.errors.push({ provider: id, stage: "listModels", error: "timeout" }); }
      else if (Array.isArray(raw)) models = raw.map(m => cleanModel(m, id)).filter(Boolean);
      else out.errors.push({ provider: id, stage: "listModels", error: "invalid_models" });
    } catch {
      out.errors.push({ provider: id, stage: "listModels", error: "list_models_failed" });
    }
    out.providers.push({ id, name, models });
  }
  out.ok = true;
  return out;
}

/** Read only the whitelisted public OFM state: catalog free-lane ids, settings switches, availability states. */
export function readOfmPublicData({ dshHome = process.env.DSH_HOME || "", fsImpl = fs } = {}) {
  const dir = path.join(String(dshHome || ""), "our-free-model");
  const out = {
    ok: false, at: null, dir,
    catalog: { ok: false, ids: [], sha256: null, at: null },
    settings: { ok: false, enabled: false, hideFreeModels: null, exposeRegionModels: null, combos: [] },
    availability: { ok: false, laneState: null, at: null, results: {}, manualResults: {} },
    errors: [],
  };
  // catalog.json (the free-lane model catalog)
  try {
    const raw = fsImpl.readFileSync(path.join(dir, "catalog.json"), "utf8");
    const parsed = parseJsonText(raw);
    if (parsed.ok && parsed.value && Array.isArray(parsed.value.entries)) {
      const ids = parsed.value.entries.map(e => (e && typeof e.id === "string" ? e.id : null)).filter(Boolean);
      out.catalog = { ok: true, ids, sha256: sha256Hex(raw), at: Number.isFinite(parsed.value.at) ? parsed.value.at : null };
    } else out.errors.push({ file: "catalog.json", error: "invalid_catalog" });
  } catch { out.errors.push({ file: "catalog.json", error: "unreadable" }); }
  // settings.json (whitelist only; never retain gatewayKeys/feedbackAuth/etc.)
  try {
    const raw = fsImpl.readFileSync(path.join(dir, "settings.json"), "utf8");
    const parsed = parseJsonText(raw);
    if (parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
      const s = parsed.value;
      const combos = Array.isArray(s.combos) ? s.combos.map(c => ({
        id: typeof c?.id === "string" ? c.id : null,
        name: typeof c?.name === "string" ? c.name : null,
        models: Array.isArray(c?.models) ? c.models.filter(x => typeof x === "string") : [],
      })) : [];
      out.settings = {
        ok: true,
        enabled: s.enabled === true,
        hideFreeModels: typeof s.hideFreeModels === "boolean" ? s.hideFreeModels : null,
        exposeRegionModels: typeof s.exposeRegionModels === "boolean" ? s.exposeRegionModels : null,
        combos,
      };
    } else out.errors.push({ file: "settings.json", error: "invalid_settings" });
  } catch { out.errors.push({ file: "settings.json", error: "unreadable" }); }
  // availability.json (optional for evidence; used only for smoke prechecks)
  try {
    const raw = fsImpl.readFileSync(path.join(dir, "availability.json"), "utf8");
    const parsed = parseJsonText(raw);
    if (parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)) {
      const a = parsed.value;
      const pickStates = (m) => {
        const o = {};
        if (m && typeof m === "object" && !Array.isArray(m)) for (const [k, v] of Object.entries(m)) if (v && typeof v === "object" && typeof v.state === "string") o[k] = v.state;
        return o;
      };
      out.availability = {
        ok: true,
        laneState: typeof a.lane?.state === "string" ? a.lane.state : null,
        at: Number.isFinite(a.lane?.at) ? a.lane.at : null,
        results: pickStates(a.results),
        manualResults: pickStates(a.manualResults),
      };
    } else out.errors.push({ file: "availability.json", error: "invalid_availability" });
  } catch { out.errors.push({ file: "availability.json", error: "unreadable" }); }
  out.ok = out.catalog.ok && out.settings.ok;
  out.at = new Date().toISOString();
  return out;
}

/**
 * Merge static providerEnv with freshly discovered dynamic providers. Same-id keeps static cfg/credential.
 * `getLlm` (optional) resolves the live ctx.llm at every resolve so a service that appears later is picked up.
 */
export function createDynamicProviderResolver({ llm = null, getLlm = null, dshHome = process.env.DSH_HOME || "", fsImpl = fs, timeoutMs = 5000, now = () => Date.now() } = {}) {
  async function resolve(staticEnv = null) {
    const providers = {};
    for (const [name, env] of Object.entries(staticEnv?.providers ?? {})) {
      providers[name] = { cfg: { ...(env?.cfg ?? {}) }, credential: env?.credential ?? "" };
    }
    let liveLlm = llm;
    if (typeof getLlm === "function") { try { liveLlm = getLlm(); } catch { liveLlm = null; } }
    const discovery = await discoverDynamicProviders({ llm: liveLlm, timeoutMs, now });
    for (const p of discovery.providers) {
      const ofm = isOfmProvider(p.id) ? readOfmPublicData({ dshHome, fsImpl }) : null;
      const dynamic = { provider: p.id, name: p.name, models: p.models, source: "ctx.llm", ...(ofm ? { ofm } : {}) };
      if (providers[p.id]) providers[p.id] = { ...providers[p.id], dynamic };
      else providers[p.id] = { cfg: { dynamic: true }, credential: "", dynamic };
    }
    const status = discovery.unavailable ? DYNAMIC_UNAVAILABLE : "ok";
    return {
      ok: staticEnv?.ok !== false,
      providers,
      error: staticEnv?.error ?? null,
      dynamic: {
        status,
        discovered: discovery.providers.map(p => p.id),
        modelCounts: Object.fromEntries(discovery.providers.map(p => [p.id, p.models.length])),
        errors: discovery.errors,
        unavailable: discovery.unavailable,
      },
    };
  }
  return { resolve };
}

function excludedId(id, settings) {
  if (id.startsWith("~") || id.startsWith("combo:") || id.includes("@") || id.includes("/")) return true;
  for (const c of settings?.combos ?? []) {
    // Exclude combo/routing-group entries themselves (by id/name), never a direct model merely because it
    // is referenced as a member of some combo: free evidence still requires membership of catalog.json
    // (free-lane direct models), so non-catalog members remain blocked at the catalog gate.
    if (c.id === id || c.name === id) return true;
  }
  return false;
}

function ofmFreeCheck(provider, model, ofm) {
  if (!ofm?.ok) return { ok: false, reason: "free_evidence_unavailable" };
  const id = String(model.id ?? "");
  const s = ofm.settings ?? {};
  if (s.enabled !== true || s.hideFreeModels === true) return { ok: false, reason: "no_free_price_evidence" };
  if (excludedId(id, s)) return { ok: false, reason: "no_free_price_evidence" };
  if (!Array.isArray(ofm.catalog?.ids) || !ofm.catalog.ids.includes(id)) return { ok: false, reason: "no_free_price_evidence" };
  if (provider === "our-free-model-region" && s.exposeRegionModels === false) return { ok: false, reason: "region_models_not_exposed" };
  return { ok: true, freeEvidence: OFM_FREE_EVIDENCE, freeEvidenceSource: { file: "catalog.json", catalogSha256: ofm.catalog.sha256 ?? null } };
}

function availabilityPrecheck(provider, id, ofm) {
  if (!ofm?.ok || !ofm.availability?.ok) return null;
  const lane = ofm.availability.laneState;
  if (lane === "quota") return "free_lane_quota";
  if (lane === "locked") return "free_lane_locked";
  const states = [];
  for (const map of [ofm.availability.results, ofm.availability.manualResults]) {
    const st = map?.[id];
    if (typeof st === "string") states.push(st);
  }
  // A region-blocked row is never used on either route (conservative: excluded as region confusion).
  if (states.includes("region-blocked")) return "ofm_region_blocked";
  if (states.includes("throttled")) return "ofm_throttled";
  if (states.includes("unavailable")) return "ofm_unavailable";
  return null;
}

let OFM_PARAM_EVIDENCE_CACHE = null;
export function loadOfmParameterEvidence(fsImpl = fs) {
  if (OFM_PARAM_EVIDENCE_CACHE) return OFM_PARAM_EVIDENCE_CACHE;
  try {
    const p = path.join(path.dirname(fileURLToPath(import.meta.url)), "prw-free-ofm-parameter-evidence.json");
    const parsed = parseJsonText(fsImpl.readFileSync(p, "utf8"));
    OFM_PARAM_EVIDENCE_CACHE = parsed.ok && parsed.value && parsed.value.entries && typeof parsed.value.entries === "object" ? parsed.value : { entries: {} };
  } catch { OFM_PARAM_EVIDENCE_CACHE = { entries: {} }; }
  return OFM_PARAM_EVIDENCE_CACHE;
}

function parametersFor(provider, model, parameterEvidence, evidenceTable) {
  const id = String(model.id ?? "");
  const explicit = parameterEvidence?.[provider]?.[id];
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit === "number" && Number.isFinite(explicit)) return { parametersB: explicit, source: "parameter-evidence", url: null };
    if (typeof explicit === "object" && Number.isFinite(Number(explicit.parametersB))) {
      return { parametersB: Number(explicit.parametersB), source: typeof explicit.source === "string" && explicit.source ? explicit.source : "parameter-evidence", url: typeof explicit.url === "string" ? explicit.url : null };
    }
  }
  if (isOfmProvider(provider)) {
    const reg = evidenceTable?.entries?.[id];
    if (reg && Number.isFinite(Number(reg.parametersB))) {
      return { parametersB: Number(reg.parametersB), source: reg.source || "public-model-card", url: typeof reg.url === "string" ? reg.url : null };
    }
  }
  const parsed = parseTotalParametersB(model.description ?? "") ?? parseTotalParametersBFromId(id);
  if (parsed) return { parametersB: parsed.parametersB, source: parsed.source, url: null };
  return null;
}

function generalTextCheck(model) {
  const id = String(model.id ?? "");
  if (/embed|rerank|moderation|\btts\b|speech|transcri|audio-|music-|image-gen|video-gen/i.test(id)) return false;
  if (Array.isArray(model.inputModalities) && model.inputModalities.length && !model.inputModalities.includes("text")) return false;
  return true;
}
function toolsMetaCheck(model) {
  if (model.tools === false || model.supports_tools === false || model.capabilities?.tools === false) return false;
  return true;
}

/**
 * Evaluate dynamic provider models with the fixed gate order:
 * free evidence -> parameter evidence -> text/tool metadata -> live allowedModels -> OFM availability precheck.
 * Smoke is performed later by the detector only for returned candidates. Every failed model is in `blocked`.
 */
export function evaluateDynamicProviderModels({ provider, models = [], dynamic = null, parameterEvidence = null, allowed = null, parameterEvidenceTable = null } = {}) {
  const list = Array.isArray(models) && models.length ? models : (Array.isArray(dynamic?.models) ? dynamic.models : []);
  const out = { provider, candidates: [], blocked: [], freeCount: 0, meta: null };
  const block = (model, reason, checks) => out.blocked.push({ provider, model: String(model?.id ?? ""), reason, checks });
  if (!isOfmProvider(provider)) {
    for (const m of list) block(m, "free_evidence_unavailable", { freeEvidence: "unsupported_dynamic_provider" });
    out.meta = { configured: true, ok: false, dynamic: true, models: list.length, priced: 0, unknownPrice: 0, freeCount: 0, eligible: 0, blocked: "free_evidence_unavailable" };
    return out;
  }
  const ofm = dynamic?.ofm ?? null;
  const evidenceTable = parameterEvidenceTable ?? loadOfmParameterEvidence();
  if (!ofm?.ok) {
    for (const m of list) block(m, "free_evidence_unavailable", { freeEvidence: "ofm_public_data_unavailable" });
    out.meta = { configured: true, ok: false, dynamic: true, models: list.length, priced: 0, unknownPrice: 0, freeCount: 0, eligible: 0, blocked: "free_evidence_unavailable" };
    return out;
  }
  for (const m of list) {
    const id = String(m.id ?? "");
    const checks = {};
    // 1. free evidence
    const free = ofmFreeCheck(provider, m, ofm);
    checks.freeEvidence = free.ok ? { source: free.freeEvidence, catalogSha256: free.freeEvidenceSource.catalogSha256 } : free.reason;
    if (!free.ok) { block(m, free.reason, checks); continue; }
    out.freeCount += 1;
    // 2. parameter evidence
    const params = parametersFor(provider, m, parameterEvidence, evidenceTable);
    checks.parameters = params ? { parametersB: params.parametersB, source: params.source, url: params.url ?? null } : null;
    if (!params || !(params.parametersB >= MIN_FREE_PARAMS_B)) { block(m, "params_unknown_or_lt_100b", checks); continue; }
    // 3. text / tool metadata
    if (!generalTextCheck(m)) { block(m, "not_general_text_chat", checks); continue; }
    if (!toolsMetaCheck(m)) { block(m, "tools_unsupported", checks); continue; }
    // 4. live allowedModels
    if (allowed?.status !== "ok") { checks.allowedModels = "unavailable"; block(m, "allowed_models_unavailable", checks); continue; }
    if (!routeAllowed(allowed, provider, id)) { checks.allowedModels = "not_allowed"; block(m, "not_in_allowed_models", checks); continue; }
    checks.allowedModels = "allowed";
    // 5. availability precheck (no stream call when blocked)
    const pre = availabilityPrecheck(provider, id, ofm);
    if (pre) { checks.availability = pre; block(m, pre, checks); continue; }
    checks.availability = "ok_or_unknown";
    out.candidates.push({
      provider, model: id, id, name: String(m.name ?? id), description: String(m.description ?? ""),
      free: true, tools: null, toolUnknown: true,
      parametersB: params.parametersB, parametersSource: params.source, parametersUrl: params.url ?? null,
      freeEvidence: free.freeEvidence, freeEvidenceSource: free.freeEvidenceSource, checks,
    });
  }
  out.meta = {
    configured: true, ok: true, dynamic: true, models: list.length, priced: 0, unknownPrice: 0,
    freeCount: out.freeCount, eligible: out.candidates.length,
    blocked: out.freeCount === 0 ? "no_free_price_evidence" : null,
  };
  return out;
}

const PROOF_SMOKE_ROLES = ["PM", "Review", "WH"];
/** Code-level admission gate: only fully proven qualified entries may be appended to allowedModels. */
export function validateQualificationProof(entry) {
  const reasons = [];
  if (!entry || typeof entry !== "object") return { ok: false, reasons: ["entry_invalid"] };
  if (typeof entry.provider !== "string" || !entry.provider) reasons.push("provider_missing");
  if (typeof entry.model !== "string" || !entry.model) reasons.push("model_missing");
  if (typeof entry.freeEvidence !== "string" || !entry.freeEvidence) reasons.push("free_evidence_missing");
  if (typeof entry.parametersB !== "number" || !Number.isFinite(entry.parametersB) || entry.parametersB < MIN_FREE_PARAMS_B) reasons.push("parameters_below_100b_or_missing");
  if (typeof entry.parametersSource !== "string" || !entry.parametersSource) reasons.push("parameters_source_missing");
  if (typeof entry.parametersSource === "string" && /openrouter|model[- ]?card|public|vendor|catalog-description/i.test(entry.parametersSource)) {
    if (typeof entry.parametersUrl !== "string" || !/^https?:\/\//.test(entry.parametersUrl)) reasons.push("parameters_url_missing");
  }
  if (entry.allowedModels !== true) reasons.push("allowed_models_not_confirmed");
  const s = entry.smoke;
  if (!s || typeof s !== "object" || s.textOk !== true || s.toolOk !== true) reasons.push("smoke_not_passed");
  else if (!Array.isArray(s.roles) || !PROOF_SMOKE_ROLES.every(r => s.roles.includes(r))) reasons.push("smoke_roles_incomplete");
  if (!(typeof entry.verifiedAt === "string" && entry.verifiedAt) && !(typeof entry.verifiedAt === "number" && Number.isFinite(entry.verifiedAt))) reasons.push("verified_at_missing");
  return { ok: reasons.length === 0, reasons };
}

function parseAllowedModelsLocal(yamlText) {
  const lines = String(yamlText ?? "").replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const out = [];
  let start = -1, baseIndent = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)allowedModels:\s*$/.exec(lines[i]);
    if (m) { start = i; baseIndent = m[1].length; break; }
  }
  if (start < 0) return out;
  let cur = null;
  for (let i = start + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const ind = (raw.match(/^ */) ?? [""])[0].length;
    if (ind <= baseIndent) break;
    const pm = /^\s*-\s*provider:\s*(.+)$/.exec(raw);
    if (pm) { if (cur && cur.provider && cur.model) out.push(cur); const v = pm[1].trim().replace(/^['"]|['"]$/g, ""); cur = { provider: v, model: "" }; continue; }
    const mm = /^\s*model:\s*(.+)$/.exec(raw);
    if (mm && cur && !cur.model) cur.model = mm[1].trim().replace(/^['"]|['"]$/g, "");
  }
  if (cur && cur.provider && cur.model) out.push(cur);
  return out.filter((r, i, a) => a.findIndex(x => x.provider === r.provider && x.model === r.model) === i);
}

function yamlScalar(v) {
  const s = String(v);
  return /^[A-Za-z0-9._:/@+-]+$/.test(s) ? s : JSON.stringify(s);
}
function stampOf(nowMs) {
  const d = new Date(nowMs); const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/**
 * Append ONLY fully proven entries to the profile's allowedModels list.
 * Fail-closed: any entry missing qualification proof rejects the whole batch without writing.
 * Returns counts/hashes only (never file content or secret-bearing lines).
 */
export function appendAllowedModelsToProfile({ profilePath, entries = [], now = () => Date.now(), fsImpl = fs } = {}) {
  if (typeof profilePath !== "string" || !profilePath) return { ok: false, code: "profile_path_invalid" };
  if (!Array.isArray(entries)) return { ok: false, code: "entries_invalid" };
  for (let i = 0; i < entries.length; i++) {
    const v = validateQualificationProof(entries[i]);
    if (!v.ok) return { ok: false, code: "not_qualified", index: i, reasons: v.reasons };
  }
  let before;
  try { before = fsImpl.readFileSync(profilePath, "utf8"); }
  catch { return { ok: false, code: "profile_unreadable" }; }
  const beforeList = parseAllowedModelsLocal(before);
  const sha256Before = sha256Hex(before);
  const stamp = stampOf(now());
  if (!entries.length) return { ok: true, added: [], skipped: [], countBefore: beforeList.length, countAfter: beforeList.length, backupFile: null, sha256Before, sha256After: sha256Before };
  const lines = before.split(/\r\n|\r|\n/);
  const matches = [];
  for (let i = 0; i < lines.length; i++) { const m = /^(\s*)allowedModels:\s*$/.exec(lines[i]); if (m) matches.push({ index: i, indent: m[1].length }); }
  if (!matches.length) return { ok: false, code: "allowed_models_section_missing" };
  if (matches.length > 1) return { ok: false, code: "allowed_models_block_ambiguous" };
  const { index: start, indent: baseIndent } = matches[0];
  let blockEnd = start + 1;
  let lastContent = start;
  for (let i = start + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const ind = (raw.match(/^ */) ?? [""])[0].length;
    if (ind <= baseIndent) { blockEnd = i; break; }
    blockEnd = i + 1;
    if (!raw.trim().startsWith("#")) lastContent = i;
  }
  let entryIndent = -1;
  for (let i = start + 1; i < blockEnd; i++) {
    if (/^\s*-\s*provider:/.test(lines[i])) { entryIndent = (lines[i].match(/^ */) ?? [""])[0].length; break; }
  }
  if (entryIndent < 0) entryIndent = baseIndent + 2;
  const existing = parseAllowedModelsLocal(before);
  const added = [], skipped = [];
  const newLines = [];
  for (const e of entries) {
    if (existing.some(x => x.provider === e.provider && x.model === e.model)) { skipped.push({ provider: e.provider, model: e.model }); continue; }
    existing.push({ provider: e.provider, model: e.model });
    added.push({ provider: e.provider, model: e.model });
    newLines.push(`${" ".repeat(entryIndent)}- provider: ${yamlScalar(e.provider)}`);
    newLines.push(`${" ".repeat(entryIndent + 2)}model: ${yamlScalar(e.model)}`);
  }
  if (!added.length) return { ok: true, added: [], skipped, countBefore: beforeList.length, countAfter: beforeList.length, backupFile: null, sha256Before, sha256After: sha256Before };
  const insertAt = lastContent + 1;
  const afterLines = [...lines.slice(0, insertAt), ...newLines, ...lines.slice(insertAt)];
  const after = afterLines.join("\n");
  const parsedAfter = parseAllowedModelsLocal(after);
  if (parsedAfter.length !== beforeList.length + added.length) return { ok: false, code: "allowed_models_parse_mismatch" };
  let mode = 0o600;
  try { mode = fsImpl.statSync(profilePath).mode & 0o777; } catch { /* keep conservative default */ }
  let backupFile = `${profilePath}.bak-before-ofm-allowed-${stamp}`;
  for (let n = 1; n < 100; n++) {
    let exists = false;
    try { exists = !!fsImpl.existsSync(backupFile) || !!fsImpl.readFileSync(backupFile); } catch { exists = false; }
    if (!exists) break;
    backupFile = `${profilePath}.bak-before-ofm-allowed-${stamp}-${n}`;
  }
  const tmp = `${profilePath}.tmp-ofm-${randomUUID().slice(0, 8)}`;
  try {
    fsImpl.writeFileSync(backupFile, before, { mode });
    fsImpl.chmodSync?.(backupFile, mode);
    fsImpl.writeFileSync(tmp, after, { mode, flag: "wx" });
    fsImpl.chmodSync?.(tmp, mode);
    fsImpl.renameSync(tmp, profilePath);
  } catch {
    try { fsImpl.unlinkSync?.(tmp); } catch { /* ignore */ }
    return { ok: false, code: "profile_write_failed", backupFile };
  }
  return { ok: true, added, skipped, countBefore: beforeList.length, countAfter: parsedAfter.length, backupFile, sha256Before, sha256After: sha256Hex(after) };
}

/** Build a bounded ctx.llm.stream probe used only by the detector for candidates that passed all static gates. */
export function createLlmStreamProbe(llm = null) {
  if (!llm || typeof llm.stream !== "function") return null;
  return async function streamProbe({ provider, model, prompt, tools = null, maxTokens = 2048, timeoutMs = 60000, signal = null } = {}) {
    const started = Date.now();
    const ac = new AbortController();
    let timedOut = false;
    const onAbort = () => { try { ac.abort(); } catch { /* ignore */ } };
    if (signal) { if (signal.aborted) ac.abort(); else signal.addEventListener?.("abort", onAbort, { once: true }); }
    const timer = setTimeout(() => { timedOut = true; try { ac.abort(); } catch { /* ignore */ } }, Math.max(1, timeoutMs));
    timer.unref?.();
    let content = "", reasoning = "", finishKind = null, failure = null;
    const calls = [];
    try {
      const messages = [{ role: "user", content: [{ type: "text", text: String(prompt ?? "") }] }];
      const iter = llm.stream({ provider, model, messages, ...(Array.isArray(tools) && tools.length ? { tools } : {}), maxTokens, temperature: 0, signal: ac.signal });
      for await (const chunk of iter) {
        if (!chunk || typeof chunk !== "object") continue;
        if (chunk.type === "text-delta" && typeof chunk.text === "string") content += chunk.text;
        else if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") reasoning += chunk.text;
        else if (chunk.type === "tool-call-delta") {
          const i = Number.isInteger(chunk.index) ? chunk.index : 0;
          const rec = calls[i] ?? (calls[i] = { id: chunk.id ?? null, name: "", arguments: "" });
          if (typeof chunk.name === "string") rec.name = chunk.name;
          if (typeof chunk.argumentsDelta === "string") rec.arguments += chunk.argumentsDelta;
          if (chunk.id) rec.id = chunk.id;
        } else if (chunk.type === "block-end" && chunk.block?.type === "tool-call") {
          calls.push({ id: chunk.block.id ?? null, name: String(chunk.block.name ?? ""), arguments: String(chunk.block.arguments ?? "") });
        } else if (chunk.type === "finish") {
          finishKind = chunk.reason?.kind ?? null;
          failure = chunk.reason?.failure ?? null;
        }
      }
    } catch {
      if (timedOut) return { ok: false, status: 0, error: "timeout", elapsedMs: Date.now() - started };
      if (ac.signal.aborted) return { ok: false, status: 0, error: "aborted", elapsedMs: Date.now() - started };
      return { ok: false, status: 0, error: "provider_error", elapsedMs: Date.now() - started };
    } finally { clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort); }
    if (timedOut) return { ok: false, status: 0, error: "timeout", elapsedMs: Date.now() - started };
    if (ac.signal.aborted) return { ok: false, status: 0, error: "aborted", elapsedMs: Date.now() - started };
    if (finishKind === "error" || finishKind === "aborted") {
      const status = Number.isFinite(failure?.status) ? Number(failure.status) : 0;
      const code = String(failure?.code ?? "");
      const err = status === 429 || /quota|rate|limit/i.test(code) ? "http_429" : (status ? `http_${status}` : (finishKind === "aborted" ? "aborted" : "provider_error"));
      return { ok: false, status, error: err, errorCode: code || undefined, elapsedMs: Date.now() - started };
    }
    const toolCalls = calls.filter(c => c && c.name);
    const replyHash = sha256Hex(content).slice(0, 16);
    return { ok: true, status: 200, content, reasoning, toolCalls, finishKind, elapsedMs: Date.now() - started, replyHash };
  };
}

export { isOfmProvider };
