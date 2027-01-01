// PRW free-model detector (P2): online full detection (the ONLY path that can grant verified-free)
// and bounded fast check (candidate/negative/unknown only; never grants verified, never changes routes).
// Credentials are read from env or $DSH_HOME/.credentials.yaml refs and are only placed in request headers:
// they are never returned, logged, snapshotted, or embedded in error messages.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { extractFreeCandidates, selectLargeFreeModels, hasReadablePriceEvidence, MIN_FREE_PARAMS_B } from "./prw-free-models.mjs";
import { parseJsonText, stripJsonText } from "./prw-json-compat.mjs";
import { evaluateDynamicProviderModels } from "./prw-free-dynamic.mjs";

export const FREE_SMOKE_TOKEN = "PRW_FREE_OK";
export const FREE_SMOKE_PROMPT = `Reply with exactly the token ${FREE_SMOKE_TOKEN} and nothing else.`;
export const FREE_PROBE_TOOL = "prw_probe_tool";
export const FREE_ROLE_PROBES = Object.freeze({
  PM: 'You are the PRW PM role. Reply with ONLY a JSON object {"role":"PM","ok":true}.',
  Review: 'You are the PRW Review role. Reply with ONLY a JSON object {"role":"Review","ok":true}.',
  WH: 'You are the PRW WH role. Reply with ONLY a JSON object {"role":"WH","ok":true}.',
});
export const MAX_CATALOG_BYTES = 5 * 1024 * 1024;
export const SNAPSHOT_RETENTION = 5;

export const PROVIDER_ENDPOINTS = Object.freeze({
  openrouter: { catalogUrl: "https://openrouter.ai/api/v1/models", chatUrl: "https://openrouter.ai/api/v1/chat/completions", keyRequiredForChat: true },
  "vercel-ai-gateway": { catalogUrl: "https://ai-gateway.vercel.sh/v1/models", chatUrl: "https://ai-gateway.vercel.sh/v1/chat/completions", keyRequiredForChat: true },
  "opencode-go": { catalogUrl: "https://opencode.ai/zen/go/v1/models", chatUrl: "https://opencode.ai/inference/go/openai/v1/chat/completions", keyRequiredForChat: true, publicCatalog: true },
  nvidia: { catalogUrl: "https://integrate.api.nvidia.com/v1/models", chatUrl: "https://integrate.api.nvidia.com/v1/chat/completions", keyRequiredForChat: true, freeListingUrl: "https://build.nvidia.com/models?pageSize=96" },
});

export function sha256Hex(text) { return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex"); }

export function defaultDshHome() {
  if (process.env.DSH_HOME) return process.env.DSH_HOME;
  return path.join(os.homedir(), ".dsh");
}

function unquote(s) {
  let v = String(s ?? "").trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  return v;
}

/** Minimal indentation parser for llm-pi-ai.config.providers in a cordis.patch.yml. Returns {ok, providers, error}. */
export function parseProviderConfig(yamlText) {
  const lines = stripJsonText(yamlText).split(/\r\n|\r|\n/);
  const indentOf = (l) => (l.match(/^ */) ?? [""])[0].length;
  const providers = {};
  // Find the `id: llm-pi-ai` entry block.
  let blockStart = -1, blockIndent = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)-\s+id:\s*llm-pi-ai\s*$/.exec(lines[i]);
    if (m) { blockStart = i; blockIndent = m[1].length; break; }
  }
  if (blockStart < 0) return { ok: false, providers: {}, error: "llm_pi_ai_config_not_found" };
  let blockEnd = lines.length;
  for (let i = blockStart + 1; i < lines.length; i++) {
    if (lines[i].trim() && indentOf(lines[i]) <= blockIndent && /^\s*-\s+id:/.test(lines[i])) { blockEnd = i; break; }
  }
  // Find `providers:` inside the block.
  let pIdx = -1, pIndent = 0;
  for (let i = blockStart; i < blockEnd; i++) {
    const m = /^(\s*)providers:\s*$/.exec(lines[i]);
    if (m) { pIdx = i; pIndent = m[1].length; break; }
  }
  if (pIdx < 0) return { ok: false, providers: {}, error: "providers_section_not_found" };
  let entryIndent = -1;
  let current = null;
  for (let i = pIdx + 1; i < blockEnd; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const ind = indentOf(raw);
    if (ind <= pIndent) break;
    const trimmed = raw.trim();
    if (entryIndent < 0) entryIndent = ind;
    if (ind === entryIndent && /^([A-Za-z0-9._-]+):\s*$/.test(trimmed)) {
      current = { name: trimmed.replace(/:\s*$/, ""), apiKeyEnv: null, baseURL: null, models: [] };
      providers[current.name] = current;
      continue;
    }
    if (!current) continue;
    if (ind > entryIndent) {
      const envM = /^apiKeyEnv:\s*(.+)$/.exec(trimmed);
      if (envM && ind === entryIndent + 2) { current.apiKeyEnv = unquote(envM[1]); continue; }
      const baseM = /^baseURL:\s*(.+)$/.exec(trimmed);
      if (baseM && ind === entryIndent + 2) { current.baseURL = unquote(baseM[1]); continue; }
      if (ind === entryIndent + 4 && /^-\s+id:\s*(.+)$/.test(trimmed)) {
        current.models.push(unquote(trimmed.replace(/^-\s+id:\s*/, "")));
      } else if (ind === entryIndent + 6 && /^id:\s*(.+)$/.test(trimmed) && current._inModel) {
        // `- id:` style is handled above; bare `id:` under a list item is not used.
      }
    }
  }
  return { ok: true, providers, error: null };
}

/** Parse `refs:` map from $DSH_HOME/.credentials.yaml. Returns {} on missing/malformed. */
export function parseCredentialRefs(yamlText) {
  const lines = stripJsonText(yamlText).split(/\r\n|\r|\n/);
  const refs = {};
  let inRefs = false, refsIndent = 0;
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const ind = (line.match(/^ */) ?? [""])[0].length;
    if (!inRefs) {
      if (/^\s*refs:\s*(\{\})?\s*$/.test(line)) { inRefs = true; refsIndent = ind; }
      continue;
    }
    if (ind <= refsIndent) break;
    const m = /^\s*([A-Za-z0-9_.-]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const val = unquote(m[2]);
    if (val) refs[m[1]] = val;
  }
  return refs;
}

/** Parse subagent-model-selection-settings `allowedModels:` entries from a cordis.patch.yml (CLI/real-run helper). */
export function parseAllowedModels(yamlText) {
  const lines = stripJsonText(yamlText).split(/\r\n|\r|\n/);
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
    if (pm) { if (cur && cur.provider && cur.model) out.push(cur); cur = { provider: unquote(pm[1]), model: "" }; continue; }
    const mm = /^\s*model:\s*(.+)$/.exec(raw);
    if (mm && cur && !cur.model) cur.model = unquote(mm[1]);
  }
  if (cur && cur.provider && cur.model) out.push(cur);
  return out.filter((r, i, a) => a.findIndex(x => x.provider === r.provider && x.model === r.model) === i);
}

export function loadProviderEnv({ dshHome = defaultDshHome(), profile = process.env.DSH_PROFILE || "desktop", fsImpl = fs } = {}) {
  const cfgPath = path.join(dshHome, "profiles", profile, "cordis.patch.yml");
  let parsed;
  try {
    parsed = parseProviderConfig(fsImpl.readFileSync(cfgPath, "utf8"));
  } catch (e) { return { ok: false, providers: {}, refs: {}, error: "provider_config_unreadable", detail: e?.code ?? "read_error" }; }
  if (!parsed.ok) return { ok: false, providers: {}, refs: {}, error: parsed.error };
  let refs = {};
  try { refs = parseCredentialRefs(fsImpl.readFileSync(path.join(dshHome, ".credentials.yaml"), "utf8")); } catch { refs = {}; }
  return { ok: true, providers: parsed.providers, refs, error: null };
}

export function resolveCredential(name, { env = process.env, refs = {} } = {}) {
  if (!name) return "";
  const v = env?.[name];
  if (typeof v === "string" && v) return v;
  const r = refs?.[name];
  return typeof r === "string" ? r : "";
}

function normalizeBaseUrl(baseURL) {
  if (typeof baseURL !== "string") return null;
  let s = baseURL.trim();
  if (!s) return null;
  s = s.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return s || null;
}

/** Derive an OpenAI-compatible /models catalog URL from a configured provider baseURL.
 * Strips query/hash, trailing slashes and a trailing /chat/completions; keeps a URL already ending in
 * /models; otherwise appends /models. Returns null for empty/non-string input. */
export function deriveModelsUrl(baseURL) {
  let s = normalizeBaseUrl(baseURL);
  if (!s) return null;
  s = s.replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
  if (!s) return null;
  if (/\/models$/i.test(s)) return s;
  return `${s}/models`;
}

/** Derive the chat-completions URL from a baseURL (strip a trailing /chat/completions or /models, append /chat/completions). */
export function deriveChatUrl(baseURL) {
  let s = normalizeBaseUrl(baseURL);
  if (!s) return null;
  s = s.replace(/\/chat\/completions$/i, "").replace(/\/models$/i, "").replace(/\/+$/, "");
  if (!s) return null;
  return `${s}/chat/completions`;
}

/** Resolve catalog/chat endpoints for a provider. Known providers keep their built-in defaults (and the
 * opencode-go public catalog) when no baseURL is configured; any configured baseURL overrides catalog/chat
 * except that opencode-go keeps its public catalog. Any other provider is generic: baseURL drives both URLs,
 * and a generic provider without a baseURL has no endpoint (null => catalog_endpoint_unavailable, no request). */
export function endpointFor(provider, cfg = {}) {
  const base = normalizeBaseUrl(cfg?.baseURL);
  const defaults = PROVIDER_ENDPOINTS[provider];
  if (defaults) {
    if (!base) return defaults;
    return {
      ...defaults,
      catalogUrl: defaults.publicCatalog ? defaults.catalogUrl : deriveModelsUrl(base),
      chatUrl: deriveChatUrl(base),
    };
  }
  if (!base) return null;
  const catalogUrl = deriveModelsUrl(base);
  const chatUrl = deriveChatUrl(base);
  if (!catalogUrl || !chatUrl) return null;
  return { catalogUrl, chatUrl, keyRequiredForChat: false };
}

function errorDetailOf(e) {
  const parts = [];
  const c = e?.cause;
  if (c && typeof c === "object") {
    if (c.code) parts.push(String(c.code));
    if (c.message) parts.push(String(c.message));
  } else if (typeof c === "string" && c) parts.push(c);
  if (!parts.length && e?.message && e.message !== e?.name) parts.push(String(e.message));
  if (!parts.length) return null;
  const s = sanitizeError(parts.join(": "));
  return s || null;
}

/** Bounded HTTP fetch returning text with size/time limits. Never includes request headers in results/errors. */
export async function httpText(url, { fetchImpl = fetch, method = "GET", headers = {}, body = null, timeoutMs = 45000, maxBytes = MAX_CATALOG_BYTES, signal = null, redirect = "error" } = {}) {
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { ac.abort(); } catch { /* ignore */ } }, Math.max(1, timeoutMs));
  timer.unref?.();
  const onAbort = () => { try { ac.abort(); } catch { /* ignore */ } };
  if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener?.("abort", onAbort, { once: true }); }
  try {
    if (signal?.aborted) return { ok: false, status: 0, text: "", bytes: 0, tooLarge: false, timedOut: false, aborted: true, error: "aborted", location: null, errorDetail: null };
    const res = await fetchImpl(url, { method, headers, body: body === null ? undefined : JSON.stringify(body), signal: ac.signal, redirect });
    let location = null;
    if (redirect === "manual") { try { location = res?.headers?.get?.("location") ?? null; } catch { location = null; } }
    let text = "";
    try { text = await res.text(); } catch { text = ""; }
    const bytes = Buffer.byteLength(text, "utf8");
    return { ok: res.ok === true, status: Number(res.status) || 0, text, bytes, tooLarge: bytes > maxBytes, timedOut, error: null, location, errorDetail: null };
  } catch (e) {
    const name = e?.name || "Error";
    return { ok: false, status: 0, text: "", bytes: 0, tooLarge: false, timedOut: timedOut || name === "AbortError" || name === "TimeoutError", aborted: signal?.aborted === true, error: signal?.aborted ? "aborted" : (timedOut ? "timeout" : name), location: null, errorDetail: errorDetailOf(e) };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener?.("abort", onAbort);
  }
}

function authHeaders(provider, credential) {
  const headers = { Accept: "application/json", "User-Agent": "prw-free-detector/2" };
  if (credential) headers.Authorization = `Bearer ${credential}`;
  if (provider === "opencode-go") headers["x-opencode-session"] = `prw-free-${randomUUID()}`;
  if (provider === "openrouter") { headers["HTTP-Referer"] = "http://127.0.0.1"; headers["X-Title"] = "DeepSeek Harness PRW free detector"; }
  return headers;
}

/** Fetch one provider catalog + hash. Returns {ok, provider, status, raw, sha256, url, fetchedAt, error}. */
export async function fetchCatalog(provider, { cfg = {}, credential = "", fetchImpl = fetch, now = () => Date.now(), timeoutMs = 45000, signal = null } = {}) {
  const ep = endpointFor(provider, cfg);
  const at = new Date(now()).toISOString();
  if (!ep) return { ok: false, provider, status: 0, raw: "", sha256: null, url: null, fetchedAt: at, error: "catalog_endpoint_unavailable" };
  const headers = authHeaders(provider, credential);
  const r = await httpText(ep.catalogUrl, { fetchImpl, headers, timeoutMs, signal });
  if (!r.ok || r.tooLarge) return { ok: false, provider, status: r.status, raw: "", sha256: null, url: ep.catalogUrl, fetchedAt: at, error: r.tooLarge ? "response_too_large" : (r.error || `http_${r.status}`) };
  return { ok: true, provider, status: r.status, raw: r.text, sha256: sha256Hex(r.text), url: ep.catalogUrl, fetchedAt: at, error: null };
}

const NVIDIA_LISTING_MAX_REDIRECTS = 3;
const NVIDIA_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isLoopbackHost(hostname) {
  const h = String(hostname ?? "").toLowerCase();
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
}

function parseNvidiaListingUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const u = new URL(raw);
    if (u.username || u.password) return null;
    if (u.protocol === "https:") return u;
    if (u.protocol === "http:" && isLoopbackHost(u.hostname)) return u;
    return null;
  } catch { return null; }
}

/** Fetch the build.nvidia.com "Free Endpoint" listing (the only free evidence for NVIDIA; /v1/models has no prices).
 * - Production URL must be https; http is allowed only for loopback hosts (local test seam via listingUrl).
 * - Redirects are followed manually, bounded to <= 3 hops, never downgrade https -> http, and never carry credentials.
 * - A fetch-layer failure (status 0, not aborted) is retried once. HTTP errors / too-large / redirect errors are not retried.
 * - Never throws: any failure becomes {ok:false, error, detail, endpoints:[]}.
 */
export async function fetchNvidiaFreeListing({ fetchImpl = fetch, now = () => Date.now(), timeoutMs = 45000, signal = null, listingUrl = PROVIDER_ENDPOINTS.nvidia.freeListingUrl } = {}) {
  const at = new Date(now()).toISOString();
  const requestedUrl = typeof listingUrl === "string" ? listingUrl.trim() : "";
  const baseFail = (error, extra = {}) => ({ ok: false, status: extra.status ?? 0, raw: "", sha256: null, url: extra.url ?? (requestedUrl || null), fetchedAt: at, error, detail: extra.detail ?? null, endpoints: [] });
  const first = parseNvidiaListingUrl(requestedUrl);
  if (!first) return baseFail("free_listing_url_invalid");
  const startIsLoopbackHttp = first.protocol === "http:" && isLoopbackHost(first.hostname);
  const headers = { Accept: "text/html", "User-Agent": "prw-free-detector/2" };
  let last = { error: "free_listing_unavailable", status: 0, url: first.href, detail: null };
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) return baseFail("aborted", { url: first.href });
      let current = first;
      let redirects = 0;
      let done = null;
      for (;;) {
        const r = await httpText(current.href, { fetchImpl, headers, timeoutMs, signal, maxBytes: MAX_CATALOG_BYTES, redirect: "manual" });
        last = { error: "free_listing_unavailable", status: r.status, url: current.href, detail: r.errorDetail ?? null };
        if (NVIDIA_REDIRECT_STATUSES.has(r.status)) {
          if (redirects >= NVIDIA_LISTING_MAX_REDIRECTS) { last = { error: "free_listing_too_many_redirects", status: r.status, url: current.href, detail: null }; break; }
          const loc = typeof r.location === "string" ? r.location.trim() : "";
          let next = null;
          try { next = loc ? new URL(loc, current) : null; } catch { next = null; }
          if (!next || next.username || next.password) { last = { error: "free_listing_redirect_invalid", status: r.status, url: current.href, detail: null }; break; }
          // https start may never downgrade to http (even loopback); loopback http test start may only
          // redirect to https or to another loopback http URL.
          const targetOk = next.protocol === "https:" || (startIsLoopbackHttp && next.protocol === "http:" && isLoopbackHost(next.hostname));
          if (!targetOk) { last = { error: "free_listing_redirect_invalid", status: r.status, url: current.href, detail: null }; break; }
          redirects += 1;
          current = next;
          continue;
        }
        if (r.tooLarge) { last = { error: "response_too_large", status: r.status, url: current.href, detail: null }; break; }
        if (r.status >= 300 && r.status < 400) { last = { error: "free_listing_redirect_invalid", status: r.status, url: current.href, detail: null }; break; }
        if (!r.ok) {
          if (r.status === 0) {
            if (r.aborted === true || signal?.aborted === true) return baseFail("aborted", { url: current.href });
            last = { error: "free_listing_unavailable", status: 0, url: current.href, detail: r.errorDetail ?? (r.error === "timeout" ? "timeout" : null), retryable: true };
          } else {
            last = { error: r.error || `http_${r.status}`, status: r.status, url: current.href, detail: r.errorDetail ?? null };
          }
          break;
        }
        done = { text: r.text, status: r.status, url: current.href };
        break;
      }
      if (done) {
        const endpoints = parseNvidiaFreeEndpoints(done.text);
        return { ok: true, status: done.status, raw: done.text, sha256: sha256Hex(done.text), url: done.url, fetchedAt: at, error: null, detail: null, endpoints };
      }
      if (last.retryable !== true || attempt === 1) break;
    }
    return baseFail(last.error, { status: last.status, url: last.url, detail: last.detail });
  } catch (e) {
    return baseFail("free_listing_unavailable", { url: last.url, detail: sanitizeError(e?.message ?? e) });
  }
}

function decodeEntities(s) {
  return String(s ?? "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, " ");
}
function stripTags(html) { return decodeEntities(String(html ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim(); }

/** Parse build.nvidia.com listing HTML: <li> blocks carrying a "Free Endpoint" badge and a linkbox-overlay link. */
export function parseNvidiaFreeEndpoints(html) {
  const s = String(html ?? "");
  const out = [];
  const liRe = /<li\b[^>]*>[\s\S]*?<\/li>/gi;
  let block;
  while ((block = liRe.exec(s)) !== null) {
    const text = stripTags(block[0]);
    if (!/(?:^|\s)Free Endpoint(?:\s|$)/.test(text)) continue;
    const aRe = /<a\b[^>]*class="[^"]*linkbox-overlay[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i;
    let m = aRe.exec(block[0]);
    if (!m) {
      const aAlt = /<a\b[^>]*href="([^"]+)"[^>]*class="[^"]*linkbox-overlay[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block[0]);
      m = aAlt;
    }
    if (!m) continue;
    const href = decodeEntities(m[1]);
    const title = stripTags(m[2]);
    const id = href.replace(/^\/+/, "").replace(/[?#].*$/, "");
    if (!id) continue;
    out.push({ href, title, id });
  }
  return out;
}

function routeAllowed(allowed, provider, model) {
  return !!allowed && allowed.status === "ok" && Array.isArray(allowed.routes) && allowed.routes.some(r => r.provider === provider && r.model === model);
}

// ---- dynamic (plugin-registered) provider support: DSH ctx.llm.models / stream, never HTTP endpoints ----
// A provider is dynamic-only when the resolver attached `dynamic` metadata and there is no static HTTP endpoint.
function isDynamicOnlyProvider(provider, env) {
  return !!(env?.dynamic && !endpointFor(provider, env?.cfg ?? {}));
}
function hasSmokeToken(content, reasoning) {
  const text = `${content ?? ""}\n${reasoning ?? ""}`;
  return new RegExp(`(?:^|[^A-Za-z0-9_])${FREE_SMOKE_TOKEN}(?:$|[^A-Za-z0-9_])`).test(text);
}
async function dynamicProbeCall(dynamicProbe, args) {
  if (typeof dynamicProbe !== "function") return { ok: false, status: 0, error: "dynamic_probe_unavailable", elapsedMs: null };
  try {
    const r = await dynamicProbe(args);
    return r && typeof r === "object" ? r : { ok: false, status: 0, error: "provider_error", elapsedMs: null };
  } catch { return { ok: false, status: 0, error: "provider_error", elapsedMs: null }; }
}
function probeElapsed(r) { return Number.isFinite(r?.elapsedMs) ? r.elapsedMs : null; }
/** Dynamic text smoke: same token contract as smokeText, but through ctx.llm.stream (no HTTP/credential). */
export async function smokeTextDynamic({ dynamicProbe, provider, model, timeoutMs = 120000, signal = null } = {}) {
  const r = await dynamicProbeCall(dynamicProbe, { provider, model, prompt: FREE_SMOKE_PROMPT, timeoutMs, signal });
  const elapsedMs = probeElapsed(r);
  if (r.error === "aborted") return { ok: false, status: r.status ?? 0, error: "aborted", elapsedMs };
  if (r.ok !== true) return { ok: false, status: r.status ?? 0, error: r.error || (r.status ? `http_${r.status}` : "provider_error"), elapsedMs };
  const ok = hasSmokeToken(r.content, r.reasoning);
  return { ok, status: r.status ?? 200, error: ok ? null : "token_mismatch", elapsedMs, replyHash: r.replyHash ?? null };
}
/** Dynamic tool smoke: model must emit prw_probe_tool({"ok":true}) through ctx.llm.stream. */
export async function smokeToolDynamic({ dynamicProbe, provider, model, timeoutMs = 120000, signal = null } = {}) {
  const tools = [{ type: "function", function: { name: FREE_PROBE_TOOL, description: "PRW free-route capability probe", parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } } }];
  const r = await dynamicProbeCall(dynamicProbe, { provider, model, prompt: `Call the ${FREE_PROBE_TOOL} function with {"ok":true}. Do not answer in plain text.`, tools, timeoutMs, signal });
  const elapsedMs = probeElapsed(r);
  if (r.error === "aborted") return { ok: false, status: r.status ?? 0, error: "aborted", elapsedMs };
  if (r.ok !== true) return { ok: false, status: r.status ?? 0, error: r.error || (r.status ? `http_${r.status}` : "provider_error"), elapsedMs };
  for (const tc of (Array.isArray(r.toolCalls) ? r.toolCalls : [])) {
    if (tc?.name !== FREE_PROBE_TOOL) continue;
    let args = tc.arguments;
    if (typeof args === "string") { const p = parseJsonText(args); if (!p.ok) continue; args = p.value; }
    if (args && args.ok === true) return { ok: true, status: r.status ?? 200, elapsedMs };
  }
  return { ok: false, status: r.status ?? 0, error: "tool_call_missing", elapsedMs };
}
/** Dynamic role probe: same role-format JSON contract as smokeRole. */
export async function smokeRoleDynamic({ dynamicProbe, provider, model, role, timeoutMs = 120000, signal = null } = {}) {
  const prompt = FREE_ROLE_PROBES[role];
  if (!prompt) return { ok: false, status: 0, error: "unknown_role", elapsedMs: null };
  const r = await dynamicProbeCall(dynamicProbe, { provider, model, prompt, timeoutMs, signal });
  const elapsedMs = probeElapsed(r);
  if (r.error === "aborted") return { ok: false, status: r.status ?? 0, error: "aborted", elapsedMs };
  if (r.ok !== true) return { ok: false, status: r.status ?? 0, error: r.error || (r.status ? `http_${r.status}` : "provider_error"), elapsedMs };
  const parsed = parseJsonReply(r.content);
  const ok = !!parsed && parsed.role === role && parsed.ok === true;
  return { ok, status: r.status ?? 200, error: ok ? null : "role_format_mismatch", elapsedMs };
}

function normalizeChatUrl(provider, cfg, defaults) {
  const ep = endpointFor(provider, cfg) || defaults;
  return ep.chatUrl;
}

function contentOf(json) {
  try {
    const c = json?.choices?.[0];
    const msg = c?.message ?? {};
    return { content: typeof msg.content === "string" ? msg.content : "", reasoning: typeof msg.reasoning === "string" ? msg.reasoning : (typeof msg.reasoning_content === "string" ? msg.reasoning_content : ""), finish: c?.finish_reason ?? null, toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [], raw: c ?? null };
  } catch { return { content: "", reasoning: "", finish: null, toolCalls: [], raw: null }; }
}

async function chatProbe({ provider, model, cfg, credential, body, fetchImpl, timeoutMs, signal, now }) {
  const ep = endpointFor(provider, cfg);
  if (!ep) return { ok: false, status: 0, error: "catalog_endpoint_unavailable" };
  if (ep.keyRequiredForChat && !credential) return { ok: false, status: 0, error: "credential_missing" };
  const started = now();
  const r = await httpText(ep.chatUrl, { fetchImpl, method: "POST", headers: { ...authHeaders(provider, credential), "Content-Type": "application/json" }, body, timeoutMs, signal, maxBytes: 2 * 1024 * 1024 });
  const elapsedMs = now() - started;
  if (!r.ok || r.tooLarge) return { ok: false, status: r.status, error: r.tooLarge ? "response_too_large" : (r.error || `http_${r.status}`), elapsedMs, aborted: r.aborted === true };
  const parsed = parseJsonText(r.text);
  if (!parsed.ok) return { ok: false, status: r.status, error: "invalid_json", elapsedMs };
  return { ok: true, status: r.status, elapsedMs, json: parsed.value };
}

function parseJsonReply(content) {
  let s = String(content ?? "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = s.indexOf("{"), end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  const parsed = parseJsonText(s.slice(start, end + 1));
  return parsed.ok ? parsed.value : null;
}

/** Text smoke: HTTP 200 + expected token. Single attempt. */
export async function smokeText({ provider, model, cfg = {}, credential = "", fetchImpl = fetch, timeoutMs = 120000, signal = null, now = () => Date.now() }) {
  const r = await chatProbe({ provider, model, cfg, credential, fetchImpl, timeoutMs, signal, now, body: { model, messages: [{ role: "user", content: FREE_SMOKE_PROMPT }], max_tokens: 2048, temperature: 0 } });
  if (!r.ok) return { ok: false, status: r.status, error: r.error, elapsedMs: r.elapsedMs ?? null };
  const c = contentOf(r.json);
  const text = `${c.content}\n${c.reasoning}`;
  const has = new RegExp(`(?:^|[^A-Za-z0-9_])${FREE_SMOKE_TOKEN}(?:$|[^A-Za-z0-9_])`).test(text);
  return { ok: has, status: r.status, error: has ? null : "token_mismatch", elapsedMs: r.elapsedMs, replyHash: sha256Hex(c.content).slice(0, 16) };
}

/** Tool smoke: model must emit a tool_call for prw_probe_tool with {"ok":true}. Single attempt. */
export async function smokeTool({ provider, model, cfg = {}, credential = "", fetchImpl = fetch, timeoutMs = 120000, signal = null, now = () => Date.now() }) {
  const body = {
    model, temperature: 0, max_tokens: 1024,
    messages: [{ role: "user", content: `Call the ${FREE_PROBE_TOOL} function with {"ok":true}. Do not answer in plain text.` }],
    tools: [{ type: "function", function: { name: FREE_PROBE_TOOL, description: "PRW free-route capability probe", parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } } }],
  };
  const r = await chatProbe({ provider, model, cfg, credential, fetchImpl, timeoutMs, signal, now, body });
  if (!r.ok) return { ok: false, status: r.status, error: r.error, elapsedMs: r.elapsedMs ?? null };
  const c = contentOf(r.json);
  for (const tc of c.toolCalls) {
    const fn = tc?.function ?? tc;
    if (fn?.name !== FREE_PROBE_TOOL) continue;
    let args = fn?.arguments;
    if (typeof args === "string") { const p = parseJsonText(args); if (!p.ok) continue; args = p.value; }
    if (args && args.ok === true) return { ok: true, status: r.status, elapsedMs: r.elapsedMs };
  }
  return { ok: false, status: r.status, error: "tool_call_missing", elapsedMs: r.elapsedMs };
}

/** Role/task probe: fixed short instruction; requires role-format JSON. */
export async function smokeRole({ provider, model, role, cfg = {}, credential = "", fetchImpl = fetch, timeoutMs = 120000, signal = null, now = () => Date.now() }) {
  const prompt = FREE_ROLE_PROBES[role];
  if (!prompt) return { ok: false, status: 0, error: "unknown_role" };
  const r = await chatProbe({ provider, model, cfg, credential, fetchImpl, timeoutMs, signal, now, body: { model, messages: [{ role: "user", content: prompt }], max_tokens: 2048, temperature: 0 } });
  if (!r.ok) return { ok: false, status: r.status, error: r.error, elapsedMs: r.elapsedMs ?? null };
  const c = contentOf(r.json);
  const parsed = parseJsonReply(c.content);
  const ok = !!parsed && parsed.role === role && parsed.ok === true;
  return { ok, status: r.status, error: ok ? null : "role_format_mismatch", elapsedMs: r.elapsedMs };
}

/** Resolve provider credentials/config for a detector call. Pure options may override everything (tests). */
export function resolveProviderEnv({ providers = null, credentials = null, env = process.env, dshHome = defaultDshHome() } = {}) {
  if (providers) {
    const out = {};
    for (const [name, cfg] of Object.entries(providers)) {
      const cc = { ...(cfg ?? {}) };
      const cred = cc.credential ?? resolveCredential(cc.apiKeyEnv ?? "", { env, refs: credentials ?? {} });
      delete cc.credential;
      out[name] = { cfg: cc, credential: cred };
    }
    return { ok: true, providers: out, error: null };
  }
  const loaded = loadProviderEnv({ dshHome });
  const envObj = {};
  for (const [name, cc] of Object.entries(loaded.providers)) {
    const cred = resolveCredential(cc.apiKeyEnv ?? "", { env, refs: credentials ?? loaded.refs ?? {} });
    envObj[name] = { cfg: { apiKeyEnv: cc.apiKeyEnv, baseURL: cc.baseURL, models: cc.models }, credential: cred };
  }
  return { ok: loaded.ok, providers: envObj, error: loaded.error };
}

function sanitizeError(e) { const s = String(e?.message ?? e); return s.replace(/Bearer\s+\S+/gi, "Bearer <redacted>").replace(/[A-Za-z0-9_-]{24,}/g, "<redacted>").slice(0, 200); }

function buildCandidatesFromCatalogs({ providerEnvs, catalogs, nvidiaListing, allowed, parameterEvidence }) {
  const candidates = [];
  const providerMeta = {};
  const baseMeta = (extra) => ({ configured: true, ok: false, models: 0, priced: 0, unknownPrice: 0, freeCount: 0, eligible: 0, blocked: null, ...extra });
  for (const [provider, env] of Object.entries(providerEnvs)) {
    // Dynamic-only providers are evaluated by evaluateDynamicProviderModels (never via HTTP catalogs).
    if (isDynamicOnlyProvider(provider, env)) continue;
    const cat = catalogs[provider];
    if (!cat || !cat.ok) { providerMeta[provider] = baseMeta({ blocked: cat?.error ?? "catalog_unavailable" }); continue; }
    const parsedCat = parseJsonText(cat.raw);
    if (!parsedCat.ok) { providerMeta[provider] = baseMeta({ blocked: "invalid_catalog_json" }); continue; }
    const raw = parsedCat.value;
    if (provider === "nvidia") {
      if (!nvidiaListing || !nvidiaListing.ok) { providerMeta[provider] = baseMeta({ blocked: nvidiaListing?.error ?? "free_listing_unavailable" }); continue; }
      if (!Array.isArray(nvidiaListing.endpoints) || !nvidiaListing.endpoints.length) { providerMeta[provider] = baseMeta({ blocked: "free_endpoint_listing_empty" }); continue; }
    }
    const list = extractFreeCandidates(provider, raw, parameterEvidence, provider === "nvidia" ? { nvidiaFreeEndpoints: nvidiaListing?.endpoints ?? [] } : {});
    const eligible = selectLargeFreeModels(list, MIN_FREE_PARAMS_B);
    for (const c of eligible) {
      if (!routeAllowed(allowed, provider, c.id)) continue;
      candidates.push({ provider, model: c.id, parametersB: c.parametersB, parametersSource: c.parametersSource, freeEvidence: c.freeEvidence ?? "price_zero", freeEvidenceUrl: c.freeEvidenceUrl ?? null, tools: c.tools, name: c.name });
    }
    // Additive audit metadata: ok:true only means "catalog readable", never "free".
    const models = catalogModelsOf(raw);
    let priced = 0, unknownPrice = 0;
    for (const m of models) {
      if (!m || typeof m !== "object") { unknownPrice += 1; continue; }
      if (hasReadablePriceEvidence(m)) priced += 1; else unknownPrice += 1;
    }
    // Non-NVIDIA catalog without ANY readable price evidence => unknown price; mark blocked (never free).
    const blocked = (provider !== "nvidia" && priced === 0) ? "no_free_price_evidence" : null;
    providerMeta[provider] = baseMeta({ ok: true, status: cat.status, sha256: cat.sha256, url: cat.url, fetchedAt: cat.fetchedAt, models: models.length, priced, unknownPrice, freeCount: list.length, eligible: eligible.length, blocked });
  }
  return { candidates, providerMeta };
}

function catalogModelsOf(raw) {
  const models = Array.isArray(raw) ? raw : (raw?.data ?? raw?.models ?? []);
  return Array.isArray(models) ? models : [];
}

function cleanupSnapshots(dir, retention = SNAPSHOT_RETENTION) {
  try {
    const names = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && /^\d{4}/.test(e.name)).map(e => e.name).sort();
    for (const old of names.slice(0, Math.max(0, names.length - retention))) { try { fs.rmSync(path.join(dir, old), { recursive: true, force: true }); } catch { /* ignore */ } }
  } catch { /* ignore */ }
}

function writeSnapshots(snapshotDir, { providerEnvs, catalogs, nvidiaListing, at, dynamicSnapshots = {} }) {
  const files = [];
  if (!snapshotDir) return { files, dir: null, error: null };
  try {
    fs.mkdirSync(snapshotDir, { recursive: true });
    const stamp = new Date(at).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    const dir = path.join(snapshotDir, `${stamp}-${randomUUID().slice(0, 8)}`);
    fs.mkdirSync(dir, { recursive: true });
    const meta = { at: new Date(at).toISOString(), providers: {}, nvidiaFreeListing: null };
    for (const [provider, cat] of Object.entries(catalogs)) {
      if (!cat?.ok) { meta.providers[provider] = { ok: false, error: cat?.error ?? "unavailable" }; continue; }
      const f = path.join(dir, `catalog-${provider}.json`);
      fs.writeFileSync(f, cat.raw, "utf8");
      files.push(f);
      meta.providers[provider] = { ok: true, sha256: cat.sha256, url: cat.url, bytes: Buffer.byteLength(cat.raw, "utf8"), file: path.basename(f) };
    }
    // Dynamic providers: store only listModels metadata + whitelisted OFM public evidence (never credentials).
    for (const [provider, dyn] of Object.entries(dynamicSnapshots)) {
      const f = path.join(dir, `catalog-${provider}.json`);
      const raw = JSON.stringify({ source: "ctx.llm", provider, models: dyn?.models ?? [], evidence: dyn?.evidence ?? null }, null, 2) + "\n";
      fs.writeFileSync(f, raw, "utf8");
      files.push(f);
      meta.providers[provider] = { ok: true, source: "ctx.llm", models: Array.isArray(dyn?.models) ? dyn.models.length : 0, sha256: sha256Hex(raw), bytes: Buffer.byteLength(raw, "utf8"), file: path.basename(f) };
    }
    if (nvidiaListing?.ok) {
      const h = path.join(dir, "nvidia-models-listing.html");
      fs.writeFileSync(h, nvidiaListing.raw, "utf8");
      files.push(h);
      meta.nvidiaFreeListing = { sha256: nvidiaListing.sha256, url: nvidiaListing.url, count: nvidiaListing.endpoints.length, endpoints: nvidiaListing.endpoints };
    }
    const mf = path.join(dir, "meta.json");
    fs.writeFileSync(mf, JSON.stringify(meta, null, 2) + "\n", "utf8");
    files.push(mf);
    cleanupSnapshots(snapshotDir, SNAPSHOT_RETENTION);
    return { files, dir, error: null };
  } catch (e) { return { files, dir: null, error: sanitizeError(e) }; }
}

export function allowedFor(providers, provider, model) { return routeAllowed(providers, provider, model); }

/**
 * Full detection: the ONLY path that can return verified-free routes. Bounded network use.
 * options: {providerEnv, allowed, fetchImpl, now, snapshotDir, timeoutMs, smokeTimeoutMs, signal, maxCandidates, maxVerified, maxRoleProbe}
 */
export async function fullDetect({ providerEnv, allowed, fetchImpl = fetch, now = () => Date.now(), snapshotDir = null, timeoutMs = 45000, smokeTimeoutMs = 120000, signal = null, maxCandidates = 6, maxVerified = 3, probeRoles = ["PM", "Review", "WH"], dynamicProbe = null, parameterEvidence = null } = {}) {
  const started = now();
  const at = new Date(started).toISOString();
  const envs = providerEnv?.providers ?? providerEnv ?? {};
  const result = { at, durationMs: 0, providers: {}, verified: [], blocked: [], snapshot: null, allowedStatus: allowed?.status ?? "unavailable", dynamic: null };
  if (signal?.aborted) { result.blocked.push({ provider: "*", reason: "aborted" }); result.durationMs = now() - started; return result; }
  const catalogs = {};
  const configuredProviders = Object.keys(envs);
  if (!configuredProviders.length) result.blocked.push({ provider: "*", reason: "no_configured_providers" });
  const dynamicProviders = new Set();
  for (const provider of configuredProviders) {
    if (signal?.aborted) { result.blocked.push({ provider, reason: "aborted" }); break; }
    const env = envs[provider] ?? {};
    // Dynamic-only providers: models come from ctx.llm; no HTTP catalog fetch / no endpoint inference.
    if (isDynamicOnlyProvider(provider, env)) { dynamicProviders.add(provider); continue; }
    const cat = await fetchCatalog(provider, { cfg: env.cfg ?? {}, credential: env.credential, fetchImpl, now, timeoutMs, signal });
    catalogs[provider] = cat;
  }
  let nvidiaListing = null;
  if (envs.nvidia && catalogs.nvidia?.ok && !signal?.aborted) {
    nvidiaListing = await fetchNvidiaFreeListing({ fetchImpl, now, timeoutMs: Math.min(timeoutMs, 30000), signal });
  }
  const { candidates, providerMeta } = buildCandidatesFromCatalogs({ providerEnvs: envs, catalogs, nvidiaListing, allowed, parameterEvidence: null });
  for (const [provider, meta] of Object.entries(providerMeta)) {
    result.providers[provider] = meta;
    if (meta.blocked) result.blocked.push({ provider, reason: meta.blocked });
  }
  // Dynamic providers: strict evidence gates (free -> params -> text/tools -> allowedModels -> OFM availability).
  // Only fully qualified candidates receive a bounded smoke probe below; every failed model is reported blocked.
  const dynamicSnapshots = {};
  if (providerEnv?.dynamic) {
    result.dynamic = { status: providerEnv.dynamic.status ?? "ok", discovered: [...(providerEnv.dynamic.discovered ?? [])], errors: providerEnv.dynamic.errors ?? [] };
  }
  if (dynamicProviders.size) {
    if (!result.dynamic) result.dynamic = { status: "ok", discovered: [...dynamicProviders], errors: [] };
    for (const provider of dynamicProviders) {
      const env = envs[provider];
      const dyn = env.dynamic ?? {};
      const evalRes = evaluateDynamicProviderModels({ provider, models: dyn.models ?? [], dynamic: dyn, parameterEvidence, allowed });
      result.providers[provider] = { ...evalRes.meta, provider, dynamic: true };
      for (const b of evalRes.blocked) result.blocked.push({ provider, model: b.model, reason: b.reason, ...(b.checks ? { checks: b.checks } : {}) });
      for (const c of evalRes.candidates) candidates.push({ ...c, dynamic: true });
      dynamicSnapshots[provider] = { provider, models: dyn.models ?? [], evidence: dyn.ofm ?? null };
    }
  }
  result.candidates = candidates.map(c => ({ provider: c.provider, model: c.model, parametersB: c.parametersB, parametersSource: c.parametersSource, ...(c.dynamic ? { dynamic: true } : {}) }));
  if (allowed?.status !== "ok") result.blocked.push({ provider: "*", reason: `allowed_models_${allowed?.status ?? "unavailable"}` });
  const covered = new Set();
  let smokeBudget = Math.max(0, Math.floor(maxCandidates) * 5);
  for (const c of candidates) {
    if (result.verified.length >= maxVerified || smokeBudget < 5) break;
    if (probeRoles.every(r => covered.has(r))) break;
    if (signal?.aborted) { result.blocked.push({ provider: c.provider, model: c.model, reason: "aborted" }); break; }
    const env = envs[c.provider];
    const isDyn = c.dynamic === true;
    const rec = { provider: c.provider, model: c.model, parametersB: c.parametersB, parametersSource: c.parametersSource, freeEvidence: c.freeEvidence, freeEvidenceUrl: c.freeEvidenceUrl ?? c.parametersUrl ?? null, textOk: false, toolOk: false, roleOk: {}, roles: [] };
    const text = isDyn
      ? await smokeTextDynamic({ dynamicProbe, provider: c.provider, model: c.model, timeoutMs: smokeTimeoutMs, signal })
      : await smokeText({ provider: c.provider, model: c.model, cfg: env.cfg, credential: env.credential, fetchImpl, timeoutMs: smokeTimeoutMs, signal, now });
    smokeBudget -= 1;
    if (text.error === "aborted") { result.blocked.push({ provider: c.provider, model: c.model, reason: "aborted" }); break; }
    if (!text.ok) { rec.reason = text.error || "text_failed"; rec.status = text.status; result.blocked.push({ provider: c.provider, model: c.model, reason: rec.reason, status: text.status ?? null }); continue; }
    rec.textOk = true;
    const tool = isDyn
      ? await smokeToolDynamic({ dynamicProbe, provider: c.provider, model: c.model, timeoutMs: smokeTimeoutMs, signal })
      : await smokeTool({ provider: c.provider, model: c.model, cfg: env.cfg, credential: env.credential, fetchImpl, timeoutMs: smokeTimeoutMs, signal, now });
    smokeBudget -= 1;
    if (tool.error === "aborted") { result.blocked.push({ provider: c.provider, model: c.model, reason: "aborted" }); break; }
    if (!tool.ok) { rec.reason = tool.error || "tool_failed"; rec.status = tool.status; result.blocked.push({ provider: c.provider, model: c.model, reason: rec.reason, status: tool.status ?? null }); continue; }
    rec.toolOk = true;
    for (const role of probeRoles) {
      if (covered.has(role)) continue;
      if (smokeBudget <= 0) break;
      const rp = isDyn
        ? await smokeRoleDynamic({ dynamicProbe, provider: c.provider, model: c.model, role, timeoutMs: smokeTimeoutMs, signal })
        : await smokeRole({ provider: c.provider, model: c.model, role, cfg: env.cfg, credential: env.credential, fetchImpl, timeoutMs: smokeTimeoutMs, signal, now });
      smokeBudget -= 1;
      if (rp.error === "aborted") { rec.aborted = true; break; }
      rec.roleOk[role] = rp.ok === true;
      if (rp.ok) rec.roles.push(role);
      else result.blocked.push({ provider: c.provider, model: c.model, role, reason: rp.error || "role_failed" });
    }
    if (rec.aborted) { result.blocked.push({ provider: c.provider, model: c.model, reason: "aborted" }); break; }
    if (rec.roles.length) {
      result.verified.push({ provider: rec.provider, model: rec.model, roles: rec.roles.slice(), parametersB: rec.parametersB, parametersSource: rec.parametersSource, freeEvidence: rec.freeEvidence, freeEvidenceUrl: rec.freeEvidenceUrl, textOk: true, toolOk: true, roleOk: rec.roleOk, ...(isDyn ? { dynamic: true } : {}) });
      for (const r of rec.roles) covered.add(r);
    } else {
      result.blocked.push({ provider: c.provider, model: c.model, reason: "role_probe_failed" });
    }
  }
  // M5/M6: a cancelled/aborted detection must not write any new snapshot files.
  result.snapshot = signal?.aborted ? { files: [], dir: null, error: "aborted" } : writeSnapshots(snapshotDir, { providerEnvs: envs, catalogs, nvidiaListing, at: started, dynamicSnapshots });
  result.snapshots = { providers: { ...Object.fromEntries(Object.entries(catalogs).map(([p, c]) => [p, { ok: c.ok, status: c.status, sha256: c.sha256, url: c.url, fetchedAt: c.fetchedAt, error: c.error }])), ...Object.fromEntries(Object.keys(dynamicSnapshots).map(p => [p, { ok: true, source: "ctx.llm", sha256: null, url: null, fetchedAt: at, error: null }])) }, nvidiaFreeListing: nvidiaListing ? { ok: nvidiaListing.ok, sha256: nvidiaListing.sha256, url: nvidiaListing.url, count: nvidiaListing.endpoints?.length ?? 0, error: nvidiaListing.error } : null };
  result.durationMs = now() - started;
  return result;
}

/**
 * Targeted full re-verification of one pinned route (manual pin / explicit revalidate / auto candidate).
 * Uses fresh catalog evidence (strict free, >=100B, tools, allowed) and fresh text+tool+role probes. Never reuses old smoke.
 */
export async function verifyPinnedRoute({ provider, model, role, providerEnv, allowed, fetchImpl = fetch, now = () => Date.now(), timeoutMs = 45000, smokeTimeoutMs = 120000, signal = null, parameterEvidence = null, dynamicProbe = null } = {}) {
  const started = now();
  const at = new Date(started).toISOString();
  const envs = providerEnv?.providers ?? providerEnv ?? {};
  const fail = (reason, extra = {}) => ({ ok: false, at, provider, model, role, reason, ...extra });
  if (!role || !["PM", "Review", "WH"].includes(role)) return fail("unknown_role");
  if (!provider || !model) return fail("route_invalid");
  const env = envs[provider];
  if (!env) return fail("provider_not_configured");
  if (!routeAllowed(allowed, provider, model)) return fail("not_allowed");
  if (signal?.aborted) return fail("aborted");
  if (isDynamicOnlyProvider(provider, env)) {
    // Dynamic provider: no HTTP endpoint/catalog; use ctx.llm-advertised models + OFM free evidence +
    // params + allowedModels + availability precheck, then fresh dynamic smoke (never reused).
    const dyn = env.dynamic ?? {};
    const advertised = Array.isArray(dyn.models) ? dyn.models.find(m => m && m.id === model) : null;
    if (!advertised) return fail("not_currently_free_eligible");
    const evalRes = evaluateDynamicProviderModels({ provider, models: [advertised], dynamic: dyn, parameterEvidence, allowed });
    const blocked = evalRes.blocked.find(b => b.model === model);
    if (blocked) return fail(blocked.reason, blocked.checks ? { checks: blocked.checks } : {});
    const cand = evalRes.candidates.find(c => c.model === model);
    if (!cand) return fail("not_currently_free_eligible");
    if (signal?.aborted) return fail("aborted");
    const text = await smokeTextDynamic({ dynamicProbe, provider, model, timeoutMs: smokeTimeoutMs, signal });
    if (text.error === "aborted") return fail("aborted");
    if (!text.ok) return fail(text.error || "text_failed", { status: text.status });
    const tool = await smokeToolDynamic({ dynamicProbe, provider, model, timeoutMs: smokeTimeoutMs, signal });
    if (tool.error === "aborted") return fail("aborted");
    if (!tool.ok) return fail(tool.error || "tool_failed", { status: tool.status });
    const rp = await smokeRoleDynamic({ dynamicProbe, provider, model, role, timeoutMs: smokeTimeoutMs, signal });
    if (rp.error === "aborted") return fail("aborted");
    if (!rp.ok) return fail(rp.error || "role_failed", { status: rp.status });
    return { ok: true, at, provider, model, roles: [role], role, parametersB: cand.parametersB, parametersSource: cand.parametersSource, freeEvidence: cand.freeEvidence, freeEvidenceUrl: cand.parametersUrl ?? null, catalogSha256: cand.freeEvidenceSource?.catalogSha256 ?? null, dynamic: true, durationMs: now() - started };
  }
  if (!endpointFor(provider, env.cfg ?? {})) return fail("catalog_endpoint_unavailable");
  const cat = await fetchCatalog(provider, { cfg: env.cfg ?? {}, credential: env.credential, fetchImpl, now, timeoutMs, signal });
  if (!cat.ok) return fail(cat.error || "catalog_unavailable", { status: cat.status });
  const parsedCat = parseJsonText(cat.raw);
  if (!parsedCat.ok) return fail("invalid_catalog_json");
  const raw = parsedCat.value;
  let nvidiaListing = null;
  if (provider === "nvidia") {
    nvidiaListing = await fetchNvidiaFreeListing({ fetchImpl, now, timeoutMs: Math.min(timeoutMs, 30000), signal });
    if (!nvidiaListing.ok) return fail(nvidiaListing.error || "free_listing_unavailable");
  }
  const list = extractFreeCandidates(provider, raw, parameterEvidence, provider === "nvidia" ? { nvidiaFreeEndpoints: nvidiaListing.endpoints } : {});
  const eligible = selectLargeFreeModels(list, MIN_FREE_PARAMS_B);
  const cand = eligible.find(c => c.id === model);
  if (!cand) {
    // Distinguish "present but not eligible" from "not free".
    const any = list.find(c => c.id === model);
    return fail(any ? "not_eligible_large_tool_free" : "not_currently_free_eligible", { catalogSha256: cat.sha256 });
  }
  if (signal?.aborted) return fail("aborted");
  const text = await smokeText({ provider, model, cfg: env.cfg, credential: env.credential, fetchImpl, timeoutMs: smokeTimeoutMs, signal, now });
  if (text.error === "aborted") return fail("aborted");
  if (!text.ok) return fail(text.error || "text_failed", { status: text.status });
  const tool = await smokeTool({ provider, model, cfg: env.cfg, credential: env.credential, fetchImpl, timeoutMs: smokeTimeoutMs, signal, now });
  if (tool.error === "aborted") return fail("aborted");
  if (!tool.ok) return fail(tool.error || "tool_failed", { status: tool.status });
  const rp = await smokeRole({ provider, model, role, cfg: env.cfg, credential: env.credential, fetchImpl, timeoutMs: smokeTimeoutMs, signal, now });
  if (rp.error === "aborted") return fail("aborted");
  if (!rp.ok) return fail(rp.error || "role_failed", { status: rp.status });
  return { ok: true, at, provider, model, roles: [role], role, parametersB: cand.parametersB, parametersSource: cand.parametersSource, freeEvidence: cand.freeEvidence ?? "price_zero", freeEvidenceUrl: cand.freeEvidenceUrl ?? null, catalogSha256: cat.sha256, durationMs: now() - started };
}

/**
 * Fast check: catalogs + free evidence + static eligibility + allowedModels, optional at most one bounded text probe per
 * static candidate (<= maxProbes). Produces candidate / negative / unknown only. Never grants verified or changes routes.
 */
export async function fastCheck({ providerEnv, allowed, fetchImpl = fetch, now = () => Date.now(), timeoutMs = 25000, probeTimeoutMs = 60000, maxProbes = 2, signal = null, parameterEvidence = null, dynamicProbe = null } = {}) {
  const started = now();
  const at = new Date(started).toISOString();
  const envs = providerEnv?.providers ?? providerEnv ?? {};
  const results = {};
  const catalogs = {};
  const dynamicProviders = new Set();
  let unknown = false;
  for (const [provider, env] of Object.entries(envs)) {
    if (signal?.aborted) { results[provider] = { status: "unknown", reason: "aborted", candidates: [], freeCount: 0, eligible: 0 }; unknown = true; continue; }
    if (isDynamicOnlyProvider(provider, env)) { dynamicProviders.add(provider); continue; }
    const cat = await fetchCatalog(provider, { cfg: env.cfg ?? {}, credential: env.credential, fetchImpl, now, timeoutMs, signal });
    catalogs[provider] = cat;
    if (!cat.ok) { results[provider] = { status: "unknown", reason: cat.error || "catalog_unavailable", candidates: [], freeCount: 0, eligible: 0 }; unknown = true; }
  }
  let nvidiaListing = null;
  if (envs.nvidia && catalogs.nvidia?.ok && !signal?.aborted) {
    nvidiaListing = await fetchNvidiaFreeListing({ fetchImpl, now, timeoutMs: Math.min(timeoutMs, 30000), signal });
    if (!nvidiaListing.ok) { results.nvidia = { status: "unknown", reason: nvidiaListing.error || "free_listing_unavailable", candidates: [], freeCount: 0, eligible: 0 }; unknown = true; }
  }
  const { providerMeta, candidates } = buildCandidatesFromCatalogs({ providerEnvs: envs, catalogs, nvidiaListing, allowed, parameterEvidence });
  // Dynamic providers: evidence gates + at most one bounded text probe per candidate (never verified here).
  const dynamicCandidates = [];
  const dynamicInconclusive = ["free_evidence_unavailable", "allowed_models_unavailable", "free_lane_quota", "free_lane_locked", "ofm_throttled", "ofm_unavailable", "ofm_region_blocked"];
  for (const provider of dynamicProviders) {
    if (signal?.aborted) { results[provider] = { status: "unknown", reason: "aborted", candidates: [], freeCount: 0, eligible: 0 }; unknown = true; continue; }
    const env = envs[provider];
    const dyn = env.dynamic ?? {};
    const evalRes = evaluateDynamicProviderModels({ provider, models: dyn.models ?? [], dynamic: dyn, parameterEvidence, allowed });
    const reasons = evalRes.blocked.map(b => b.reason);
    const inconclusive = evalRes.meta?.ok !== true || reasons.some(r => dynamicInconclusive.includes(r));
    const hasCand = evalRes.candidates.length > 0;
    // With candidates the probe loop below decides candidate/unknown/negative; without candidates use evidence status.
    const status = hasCand ? "negative" : (inconclusive ? "unknown" : "negative");
    results[provider] = {
      status,
      reason: hasCand ? null : (inconclusive ? (evalRes.meta?.ok !== true ? (evalRes.meta?.blocked ?? "free_evidence_unavailable") : (reasons.find(r => dynamicInconclusive.includes(r)) ?? "unknown")) : "no_eligible_free_candidate"),
      candidates: [], freeCount: evalRes.freeCount, eligible: evalRes.candidates.length,
      models: evalRes.meta?.models ?? 0, blocked: evalRes.blocked.map(b => ({ model: b.model, reason: b.reason })),
    };
    if (status === "unknown") unknown = true;
    for (const c of evalRes.candidates) dynamicCandidates.push({ ...c, dynamic: true });
  }
  // Every configured provider gets a results entry (zero-candidate providers never go missing).
  for (const [provider, meta] of Object.entries(providerMeta)) {
    if (results[provider]) continue; // catalog / listing failure already recorded as unknown
    if (!meta.ok) { results[provider] = { status: "unknown", reason: meta.blocked ?? "catalog_or_listing_unavailable", candidates: [], freeCount: meta.freeCount ?? 0, eligible: 0 }; unknown = true; continue; }
    if (meta.blocked === "no_free_price_evidence") {
      // Readable catalog but no readable price evidence at all: unknown, never free, never probed.
      results[provider] = { status: "unknown", reason: "no_free_price_evidence", candidates: [], freeCount: meta.freeCount ?? 0, eligible: 0, models: meta.models, priced: meta.priced, unknownPrice: meta.unknownPrice };
      unknown = true;
      continue;
    }
    results[provider] = { status: "negative", reason: null, freeCount: meta.freeCount ?? 0, eligible: 0, candidates: [] };
  }
  const byProvider = new Map();
  for (const c of [...candidates, ...dynamicCandidates]) { if (!byProvider.has(c.provider)) byProvider.set(c.provider, []); byProvider.get(c.provider).push(c); }
  let probes = 0;
  const allCandidates = [];
  for (const [provider, list] of byProvider) {
    if (results[provider]?.status === "unknown") continue;
    const meta = providerMeta[provider];
    const out = results[provider] ?? { status: "negative", freeCount: meta?.freeCount ?? 0, eligible: list.length, candidates: [] };
    out.freeCount = meta?.freeCount ?? out.freeCount ?? 0;
    out.eligible = list.length;
    const env = envs[provider];
    for (const c of list) {
      let probe = { state: "skipped" };
      if (probes < maxProbes && !signal?.aborted) {
        probes += 1;
        const r = c.dynamic === true
          ? await smokeTextDynamic({ dynamicProbe, provider, model: c.model, timeoutMs: probeTimeoutMs, signal })
          : await smokeText({ provider, model: c.model, cfg: env.cfg ?? {}, credential: env.credential, fetchImpl, timeoutMs: probeTimeoutMs, signal, now });
        if (r.error === "aborted") probe = { state: "aborted" };
        else if (r.ok) probe = { state: "ok", status: r.status };
        else if ([0, 429, 500, 502, 503, 504].includes(r.status ?? 0) || ["timeout", "credential_missing", "dynamic_probe_unavailable"].includes(r.error)) probe = { state: "unknown", status: r.status ?? 0, error: r.error };
        else probe = { state: "failed", status: r.status ?? 0, error: r.error };
      }
      const item = { provider, model: c.model, parametersB: c.parametersB, probe, ...(c.dynamic ? { dynamic: true } : {}) };
      out.candidates.push(item);
      allCandidates.push(item);
      if (probe.state === "ok" || probe.state === "skipped") out.status = "candidate";
    }
    if (out.status === "negative" && list.length === 0) out.reason = "no_eligible_free_candidate";
    // A rate-limit/timeout/403/401 on a probe is NOT evidence of "no free model": mark the provider unknown.
    const inconclusive = (c) => c.probe.state === "unknown" || c.probe.state === "aborted" ||
      (c.probe.state === "failed" && ([0, 400, 401, 403, 404, 408, 409, 425].includes(c.probe.status ?? 0) || ["credential_missing", "invalid_json", "response_too_large"].includes(c.probe.error)));
    if (out.candidates.some(inconclusive)) { unknown = true; if (out.status !== "candidate") { out.status = "unknown"; out.reason = out.reason ?? "probe_inconclusive"; } }
    results[provider] = out;
  }
  // M3: providers with zero static-eligible/allowed free candidates are negative (never missing, never free).
  for (const [provider, r] of Object.entries(results)) {
    if (r && r.status === "negative" && (r.candidates?.length ?? 0) === 0) r.reason = "no_eligible_free_candidate";
  }
  return {
    at, durationMs: now() - started, results, candidates: allCandidates,
    candidatesFound: allCandidates.filter(c => c.probe.state === "ok" || c.probe.state === "skipped").length,
    anyUnknown: unknown || Object.values(results).some(r => r.status === "unknown"),
    allowedStatus: allowed?.status ?? "unavailable",
    snapshots: { ...Object.fromEntries(Object.entries(catalogs).map(([p, c]) => [p, { ok: c.ok, status: c.status, sha256: c.sha256, url: c.url, error: c.error }])), ...Object.fromEntries([...dynamicProviders].map(p => [p, { ok: true, source: "ctx.llm", sha256: null, url: null, error: null }])) },
  };
}
