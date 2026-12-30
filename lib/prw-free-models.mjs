// PRW free-model identification (stdlib only).
// Free = the provider's current text input AND text output price are both exactly 0.
// Large = total parameters >= 100B (not active parameters); missing size evidence is not eligible.
// NVIDIA's /v1/models has no price fields: its only free evidence is the explicit build.nvidia.com
// "Free Endpoint" listing badge. A catalog without readable price evidence is never treated as free.

export const MIN_FREE_PARAMS_B = 100;
// Kept only for the offline snapshot CLI (bin/prw-free-models.mjs) compatibility.
// The online detector scans EVERY configured provider and no longer imports/uses this list as a gate.
export const FREE_PROVIDERS = Object.freeze(["openrouter", "vercel-ai-gateway", "opencode-go", "nvidia"]);

/** Strict price parser. Accepts only a finite number, a non-empty numeric string, or {price: <those>}.
 * Explicitly rejects booleans, arrays, null/undefined, blank strings, NaN/Infinity and objects without a
 * scalar price ({} / {price:null} / {price:{}} ...). Returns null when the value is not a readable price.
 * (Number(false) === 0, Number([]) === 0 and Number(" ") === 0 would otherwise misclassify free.)
 */
export function toStrictPrice(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (!Object.prototype.hasOwnProperty.call(value, "price")) return null;
    const inner = value.price;
    if (typeof inner === "number") return Number.isFinite(inner) ? inner : null;
    if (typeof inner === "string") {
      const s = inner.trim();
      if (!s) return null;
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }
  return null;
}

/** Whether a model entry carries at least one readable price value in one of the supported price shapes
 * (pricing.prompt/completion, pricing.input/output, cost.text.input/output). Used only for audit metadata. */
export function hasReadablePriceEvidence(m) {
  if (!m || typeof m !== "object") return false;
  const p = m.pricing;
  if (p && typeof p === "object" && !Array.isArray(p)) {
    if (toStrictPrice(p.prompt) !== null || toStrictPrice(p.completion) !== null) return true;
    if (toStrictPrice(p.input) !== null || toStrictPrice(p.output) !== null) return true;
  }
  const t = m.cost?.text;
  if (t && typeof t === "object" && !Array.isArray(t)) {
    if (toStrictPrice(t.input) !== null || toStrictPrice(t.output) !== null) return true;
  }
  return false;
}

const NON_CHAT_TYPE_RE = /embed|image|audio|video|rerank|moderation|music|tts|speech|transcri|ocr|vision|guard|classif|tool-call|decision/i;

/** Free evidence for a provider without a provider-specific catalog shape:
 * only the three explicit price shapes, both sides strictly 0. Returns the price field path or null. */
function genericFreePriceSource(m) {
  const p = m.pricing;
  if (p && typeof p === "object" && !Array.isArray(p)) {
    if (toStrictPrice(p.prompt) === 0 && toStrictPrice(p.completion) === 0) return "pricing.prompt/completion";
    if (toStrictPrice(p.input) === 0 && toStrictPrice(p.output) === 0) return "pricing.input/output";
  }
  const t = m.cost?.text;
  if (t && typeof t === "object" && !Array.isArray(t)) {
    if (toStrictPrice(t.input) === 0 && toStrictPrice(t.output) === 0) return "cost.text.input/output";
  }
  return null;
}

/** Tool-use evidence for the generic provider shape (explicit flags only). */
function genericToolEvidence(m) {
  if (m.supports_tools === true) return true;
  if (Array.isArray(m.supported_parameters) && m.supported_parameters.includes("tools")) return true;
  if (Array.isArray(m.tags) && (m.tags.includes("tool-use") || m.tags.includes("tools"))) return true;
  if (m.capabilities?.tools?.supported === true) return true;
  if (m.capabilities?.tools === true) return true;
  if (m.capabilities?.function_calling === true) return true;
  return false;
}

/** Parse a total-parameter count in billions from official model metadata text.
 * Does not treat active-parameter counts (e.g. "12B active") as total size.
 */
export function parseTotalParametersB(text) {
  let s = String(text ?? "");
  s = s.replace(/\b\d+(?:\.\d+)?\s*B\s*[-\s]?\s*(?:active|activated)\b(?:\s+parameters?)?/gi, " ");
  s = s.replace(/\b\d+(?:\.\d+)?\s*billion\s*(?:active|activated)\b/gi, " ");
  const patterns = [
    /(\d+(?:\.\d+)?)\s*B\s*[-\s]\s*(?:total(?:\s+parameters?)?|parameters?|params)\b/gi,
    /(\d+(?:\.\d+)?)\s*B\s+(?:dense|MoE)\b/gi,
    /(\d+(?:\.\d+)?)\s*billion\s+(?:total\s+)?parameters?\b/gi,
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (m) return { parametersB: Number(m[1]), source: "catalog-description" };
  }
  return null;
}

export function parseTotalParametersBFromId(id) {
  const m = /(?:^|[-_/])(\d+(?:\.\d+)?)b(?:-a\d+(?:\.\d+)?b)?(?=$|[^a-z0-9])/i.exec(String(id ?? ""));
  return m ? { parametersB: Number(m[1]), source: "catalog-id" } : null;
}

function evidenceFor(evidence, provider, id) {
  if (!evidence) return null;
  const p = evidence[provider];
  if (!p) return null;
  const e = p[id];
  if (e === undefined || e === null) return null;
  if (typeof e === "number") return { parametersB: e, source: "parameter-evidence" };
  if (typeof e === "object" && Number.isFinite(Number(e.parametersB))) {
    return { parametersB: Number(e.parametersB), source: e.source || "parameter-evidence", ...(e.url ? { url: e.url } : {}), ...(e.huggingFaceId ? { huggingFaceId: e.huggingFaceId } : {}) };
  }
  return null;
}

function base(provider, m) {
  return {
    provider, id: String(m.id ?? ""), name: String(m.name ?? m.id ?? ""),
    alias: String(m.id ?? "").startsWith("~") || m.id === "openrouter/free",
    description: String(m.description ?? ""),
  };
}

function normalizeNvidiaId(id) {
  return String(id ?? "").trim().replace(/^\/+|\/+$/g, "").toLowerCase().replace(/[._]/g, "-");
}

/** Extract all free general chat candidates from one provider's raw /models JSON.
 * options.nvidiaFreeEndpoints: entries from the NVIDIA model listing whose badge is "Free Endpoint"
 * (NVIDIA's /v1/models has no price fields, so the explicit Free Endpoint listing is the evidence).
 */
export function extractFreeCandidates(provider, rawCatalog, parameterEvidence = null, options = {}) {
  const models = Array.isArray(rawCatalog) ? rawCatalog : (rawCatalog?.data ?? rawCatalog?.models ?? []);
  const out = [];
  const nvFree = provider === "nvidia" ? new Map((options.nvidiaFreeEndpoints ?? []).map(e => {
    const key = normalizeNvidiaId(typeof e === "string" ? e : (e.id ?? e.href ?? ""));
    return [key, typeof e === "string" ? {} : e];
  })) : null;
  for (const m of models) {
    if (!m || typeof m !== "object") continue;
    let free = false, tools = false, context = null, kind = "";
    let nvMeta = null;
    let priceSource = null;
    if (provider === "openrouter") {
      const price = m.pricing ?? {};
      free = toStrictPrice(price.prompt) === 0 && toStrictPrice(price.completion) === 0;
      priceSource = "pricing.prompt/completion";
      const outs = m.architecture?.output_modalities ?? [];
      if (!Array.isArray(outs) || outs.length !== 1 || outs[0] !== "text") continue;
      tools = Array.isArray(m.supported_parameters) && m.supported_parameters.includes("tools");
      context = m.context_length ?? null;
      kind = "text-chat";
    } else if (provider === "vercel-ai-gateway") {
      if (m.type !== "language") continue;
      const price = m.pricing ?? {};
      free = toStrictPrice(price.input) === 0 && toStrictPrice(price.output) === 0;
      priceSource = "pricing.input/output";
      tools = Array.isArray(m.tags) && m.tags.includes("tool-use");
      context = m.context_window ?? null;
      kind = "language";
    } else if (provider === "opencode-go") {
      if (m.type !== "chat") continue;
      const t = m.cost?.text ?? {};
      free = toStrictPrice(t.input) === 0 && toStrictPrice(t.output) === 0;
      priceSource = "cost.text.input/output";
      tools = m.capabilities?.tools?.supported === true;
      context = m.limit?.context ?? null;
      kind = "chat";
    } else if (provider === "nvidia") {
      nvMeta = nvFree.get(normalizeNvidiaId(m.id)) ?? null;
      if (!nvMeta) continue;
      free = true;
      // NVIDIA /v1/models exposes supports_tools on some entries; the Free Endpoint description
      // supplies the tool-use evidence on others.
      tools = typeof m.supports_tools === "boolean" ? m.supports_tools : /tool[\s-]?call|tool[\s-]?use|\bagentic\b/i.test(String(nvMeta.description ?? ""));
      context = m.context_window ?? null;
      kind = "nvidia-free-endpoint";
    } else {
      // Generic / newly configured provider: free only with an explicit readable price shape whose
      // input AND output are both strictly zero. Missing/partial/invalid price => not free (fail-closed).
      const src = genericFreePriceSource(m);
      if (!src) continue;
      if (typeof m.type === "string" && NON_CHAT_TYPE_RE.test(m.type)) continue;
      const outs = m.architecture?.output_modalities ?? m.output_modalities;
      if (outs !== undefined) {
        if (!Array.isArray(outs) || outs.length !== 1 || outs[0] !== "text") continue;
      }
      free = true;
      priceSource = src;
      tools = genericToolEvidence(m);
      context = m.context_length ?? m.context_window ?? m.limit?.context ?? null;
      kind = typeof m.type === "string" ? m.type : "text-chat";
    }
    if (!free || !m.id) continue;
    const c = { ...base(provider, m), free: true, kind, tools, context };
    if (provider === "nvidia") {
      if (nvMeta) { c.name = String(nvMeta.title ?? nvMeta.name ?? c.name); c.description = String(nvMeta.description ?? ""); c.freeEvidence = "NVIDIA build.nvidia.com listing badge: Free Endpoint"; if (nvMeta.href) c.freeEvidenceUrl = "https://build.nvidia.com" + String(nvMeta.href); }
    } else {
      c.freeEvidence = "price_zero";
      if (priceSource) c.priceSource = priceSource;
    }
    const ev = evidenceFor(parameterEvidence, provider, c.id);
    const parsed = ev ?? parseTotalParametersB(c.description || m.description) ?? parseTotalParametersBFromId(m.canonical_id) ?? parseTotalParametersBFromId(m.id);
    if (parsed) { c.parametersB = parsed.parametersB; c.parametersSource = parsed.source; if (parsed.url) c.parametersUrl = parsed.url; if (parsed.huggingFaceId) c.parametersHuggingFaceId = parsed.huggingFaceId; }
    else c.parametersB = null;
    c.eligibleForLargeFree = c.parametersB !== null && c.parametersB >= MIN_FREE_PARAMS_B && c.tools && !c.alias;
    out.push(c);
  }
  return out;
}

export function selectLargeFreeModels(candidates, minParametersB = MIN_FREE_PARAMS_B) {
  return candidates.filter(c => c.free && c.tools && !c.alias && typeof c.parametersB === "number" && c.parametersB >= minParametersB);
}
