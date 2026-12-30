// P2 free detector unit tests: strict pricing, NVIDIA Free Endpoint, >=100B, allowedModels, bounded smoke,
// credential redaction, snapshots, fast check semantics. All network is a local fetch spy (no real network).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  parseProviderConfig, parseCredentialRefs, parseAllowedModels, resolveCredential,
  parseNvidiaFreeEndpoints, fullDetect, fastCheck, verifyPinnedRoute, FREE_SMOKE_TOKEN, sha256Hex,
} from "../lib/prw-free-detector.mjs";

const SECRET = "sk-test-SUPER_SECRET_TOKEN_0123456789abcdef";
const ALL = [{ provider: "openrouter", model: "prov/free-100b" }];
const allowedAll = (...routes) => ({ status: "ok", routes });

function orCatalog(models) {
  return { data: models };
}
function freeModel(id, extra = {}) {
  return { id, name: id, description: "A general chat model with 200B total parameters and tool use.", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] }, supported_parameters: ["tools"], context_length: 128000, ...extra };
}
function makeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    const headers = init.headers ?? {};
    calls.push({ url: u, method, body, hasAuth: typeof headers.Authorization === "string", signal: init.signal });
    return handler({ url: u, method, body, headers });
  };
  fn.calls = calls;
  return fn;
}
function chatReply(body) {
  const msgs = body.messages ?? [];
  const prompt = String(msgs[0]?.content ?? "");
  const msg = { role: "assistant" };
  if (Array.isArray(body.tools) && body.tools.length) {
    msg.content = null;
    msg.tool_calls = [{ id: "call_1", type: "function", function: { name: "prw_probe_tool", arguments: "{\"ok\":true}" } }];
  } else if (prompt.includes(FREE_SMOKE_TOKEN)) msg.content = FREE_SMOKE_TOKEN;
  else if (prompt.includes("PRW PM role")) msg.content = "{\"role\":\"PM\",\"ok\":true}";
  else if (prompt.includes("PRW Review role")) msg.content = "{\"role\":\"Review\",\"ok\":true}";
  else if (prompt.includes("PRW WH role")) msg.content = "{\"role\":\"WH\",\"ok\":true}";
  else msg.content = "unknown";
  return { status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ message: msg, finish_reason: "stop" }] }) };
}
function jsonRes(status, obj) { return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(obj) }; }
const envOf = (providers, credential = SECRET) => ({ providers: Object.fromEntries(Object.entries(providers).map(([p, cfg]) => [p, { cfg, credential }])) });

test("config/credential parsers: providers + apiKeyEnv/baseURL/models, refs unquoted, allowedModels, env priority", () => {
  const yml = ["- id: llm-pi-ai", "  name: x", "  config:", "    providers:", "      openrouter:", "        apiKeyEnv: OPENROUTER_API_KEY", "        baseURL: 'https://example.test/v1'", "        models:", "          - id: model-a", "            name: A", "          - id: model-b", "      nvidia:", "        models:", "          - id: 'nv/model-c'", "        apiKeyEnv: NVIDIA_API_KEY", "- id: agent-default-model", "  name: y"].join("\n");
  const p = parseProviderConfig(yml);
  assert.equal(p.ok, true);
  assert.deepEqual(p.providers.openrouter.models, ["model-a", "model-b"]);
  assert.equal(p.providers.openrouter.apiKeyEnv, "OPENROUTER_API_KEY"); assert.equal(p.providers.openrouter.baseURL, "https://example.test/v1");
  assert.deepEqual(p.providers.nvidia.models, ["nv/model-c"]);
  assert.equal(parseProviderConfig("providers: {}").ok, false);
  const refs = parseCredentialRefs("version: 1\nrecords:\n  - kind: grant\nrefs:\n  OPENROUTER_API_KEY: \"abc123\"\n  OTHER: 'x'\n");
  assert.deepEqual(refs, { OPENROUTER_API_KEY: "abc123", OTHER: "x" });
  assert.equal(resolveCredential("OPENROUTER_API_KEY", { env: { OPENROUTER_API_KEY: "env-val" }, refs }), "env-val");
  assert.equal(resolveCredential("OPENROUTER_API_KEY", { env: {}, refs }), "abc123");
  assert.equal(resolveCredential("MISSING", { env: {}, refs }), "");
  const allowed = parseAllowedModels("x:\n  allowedModels:\n    - provider: spike-mock\n      model: mock-1\n    - provider: openrouter\n      model: prov/free-100b\nother: 1\n");
  assert.deepEqual(allowed, [{ provider: "spike-mock", model: "mock-1" }, { provider: "openrouter", model: "prov/free-100b" }]);
});

test("NVIDIA free listing parser: only <li> blocks with Free Endpoint badge + linkbox-overlay link", () => {
  const html = [
    "<ul>",
    "<li><a class=\"linkbox-overlay\" href=\"/nvidia/nemotron-3.5-super-vl-120b-a12b\">Nemotron 3.5 Super VL 120B</a><span>Free Endpoint</span><p>Supports tool calling</p></li>",
    "<li><a class=\"linkbox-overlay\" href=\"/nvidia/nemotron-3-ultra-550b-a55b\">Nemotron 3 Ultra 550B</a><span>Downloadable</span></li>",
    "<li><span class=\"badge\">Free Endpoint</span><a href=\"/z-ai/glm-5.3-flash\" class=\"linkbox-overlay\">GLM-5.3-Flash</a></li>",
    "</ul>",
  ].join("");
  const eps = parseNvidiaFreeEndpoints(html);
  assert.equal(eps.length, 2);
  assert.equal(eps[0].id, "nvidia/nemotron-3.5-super-vl-120b-a12b"); assert.equal(eps[0].title, "Nemotron 3.5 Super VL 120B");
  assert.equal(eps[1].id, "z-ai/glm-5.3-flash"); assert.match(eps[1].href, /^\//);
});

test("fullDetect: strict free + >=100B + tools + allowed; bounded smoke (text+tool+3 roles); snapshot hash; credential never leaks", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-det-"));
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, orCatalog([
      freeModel("prov/free-100b"),
      freeModel("prov/paid", { pricing: { prompt: "0.0001", completion: "0" } }),
      freeModel("prov/missing-price", { pricing: {} }),
      freeModel("prov/small-50b", { description: "A chat model with 50B total parameters and tools" }),
      freeModel("prov/unknown-size", { description: "A chat model with tools" }),
      freeModel("~alias/free-100b"),
    ]));
    return chatReply(body);
  });
  const r = await fullDetect({ providerEnv: envOf({ openrouter: {} }), allowed: allowedAll(...ALL), fetchImpl, snapshotDir: dir, now: () => 1700000000000 });
  assert.equal(r.verified.length, 1, JSON.stringify(r.blocked));
  assert.equal(r.verified[0].model, "prov/free-100b"); assert.deepEqual(r.verified[0].roles, ["PM", "Review", "WH"]);
  const chatCalls = fetchImpl.calls.filter(c => c.method === "POST");
  assert.equal(chatCalls.length, 5, "text + tool + 3 role probes, single attempt each");
  assert.equal(chatCalls.filter(c => c.body.model !== "prov/free-100b").length, 0, "no inference sent to non-eligible/paid models");
  assert.ok(fetchImpl.calls.filter(c => c.url.includes("/models")).every(c => c.hasAuth), "credential used only as Authorization header");
  assert.ok(!JSON.stringify(r).includes(SECRET), "result never contains the credential");
  assert.ok(!JSON.stringify(r).includes("Bearer"), "no bearer text in result");
  const snap = r.snapshot; assert.ok(snap.dir && snap.files.length >= 2);
  for (const f of snap.files) assert.ok(!fs.readFileSync(f, "utf8").includes(SECRET), `snapshot file ${path.basename(f)} has no credential`);
  const catFile = snap.files.find(f => f.endsWith("catalog-openrouter.json"));
  assert.equal(sha256Hex(fs.readFileSync(catFile, "utf8")), r.snapshots.providers.openrouter.sha256);
  assert.equal(r.providers.openrouter.freeCount, 4); assert.equal(r.providers.openrouter.eligible, 1);
  // second candidate requiring >maxVerified? Coverage by first stops further smoke.
  assert.equal(r.durationMs >= 0, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("fullDetect: allowedModels is a hard filter; missing credential blocks chat without calling it; 429/network failure -> blocked, no false PASS", async () => {
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, orCatalog([freeModel("prov/free-100b")]));
    return chatReply(body);
  });
  const notAllowed = await fullDetect({ providerEnv: envOf({ openrouter: {} }), allowed: allowedAll({ provider: "openrouter", model: "other" }), fetchImpl });
  assert.equal(notAllowed.verified.length, 0);
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 0, "no smoke for routes outside allowedModels");

  const noKeyFetch = makeFetch(({ url }) => { if (url.endsWith("/models")) return jsonRes(200, orCatalog([freeModel("prov/free-100b")])); return chatReply({ messages: [] }); });
  const noKey = await fullDetect({ providerEnv: { providers: { openrouter: { cfg: {}, credential: "" } } }, allowed: allowedAll(...ALL), fetchImpl: noKeyFetch });
  assert.equal(noKey.verified.length, 0);
  assert.equal(noKeyFetch.calls.filter(c => c.method === "POST").length, 0, "no chat attempt without credential");
  assert.ok(noKey.blocked.some(b => b.reason === "credential_missing"));

  const errFetch = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(429, { error: "rate limited" });
    return chatReply(body);
  });
  const err = await fullDetect({ providerEnv: envOf({ openrouter: {} }), allowed: allowedAll(...ALL), fetchImpl: errFetch });
  assert.equal(err.verified.length, 0); assert.ok(err.providers.openrouter.blocked.includes("http_429"));
  assert.ok(!JSON.stringify(err).includes("rate limited"), "raw upstream error body is not copied");

  const timeoutFetch = makeFetch(({ url }) => { if (url.endsWith("/models")) { const e = new Error("aborted"); e.name = "AbortError"; throw e; } return jsonRes(500, {}); });
  const timed = await fullDetect({ providerEnv: envOf({ openrouter: {} }), allowed: allowedAll(...ALL), fetchImpl: timeoutFetch, timeoutMs: 20 });
  assert.equal(timed.verified.length, 0);
});

test("fullDetect NVIDIA: Free Endpoint badge is the free evidence; /v1/models has no prices; >=100B from listing description", async () => {
  const html = "<ul><li><a class=\"linkbox-overlay\" href=\"/nvidia/nemotron-3.5-super-vl-120b-a12b\">Nemotron 3.5 Super VL 120B</a><span>Free Endpoint</span><p>120B total parameters, tool calling</p></li><li><a class=\"linkbox-overlay\" href=\"/nvidia/paid-big\">Paid Big</a><span>Downloadable</span></li></ul>";
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.includes("build.nvidia.com")) return { status: 200, ok: true, text: async () => html };
    if (url.endsWith("/models")) return jsonRes(200, { data: [{ id: "nvidia/nemotron-3.5-super-vl-120b-a12b", supports_tools: true, context_window: 100000 }, { id: "nvidia/paid-big", supports_tools: true }] });
    return chatReply(body);
  });
  const r = await fullDetect({ providerEnv: envOf({ nvidia: {} }), allowed: allowedAll({ provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b" }, { provider: "nvidia", model: "nvidia/paid-big" }), fetchImpl });
  assert.equal(r.verified.length, 1, JSON.stringify(r.blocked));
  assert.equal(r.verified[0].model, "nvidia/nemotron-3.5-super-vl-120b-a12b");
  assert.equal(r.verified[0].freeEvidence, "NVIDIA build.nvidia.com listing badge: Free Endpoint");
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST" && c.body.model === "nvidia/paid-big").length, 0, "Downloadable-only model never probed");
  assert.equal(r.providers.nvidia.freeCount, 1);
});

test("fastCheck: candidate/negative/unknown only; bounded probes; 429 -> unknown; never returns verified; never probes paid/unknown-price models", async () => {
  let mode = "ok";
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, orCatalog([freeModel("prov/free-100b"), freeModel("prov/paid", { pricing: { prompt: "0.001", completion: "0" } }), freeModel("prov/free-2")]));
    if (mode === "429") return jsonRes(429, { error: "rate" });
    if (mode === "net") { const e = new Error("reset"); e.name = "TypeError"; throw e; }
    return chatReply(body);
  });
  const env = envOf({ openrouter: {} });
  const allowed = allowedAll({ provider: "openrouter", model: "prov/free-100b" }, { provider: "openrouter", model: "prov/paid" }, { provider: "openrouter", model: "prov/free-2" });
  const ok = await fastCheck({ providerEnv: env, allowed, fetchImpl, maxProbes: 1, now: () => 1700000000000 });
  assert.equal("verified" in ok, false, "fast check never returns verified routes");
  assert.equal(ok.results.openrouter.status, "candidate");
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 1, "maxProbes bounds probes per tick");
  assert.ok(fetchImpl.calls.filter(c => c.method === "POST").every(c => c.body.model !== "prov/paid"));
  assert.equal(ok.candidates.length, 2, "both static-eligible candidates listed; only one probed");
  mode = "429";
  const unk = await fastCheck({ providerEnv: env, allowed, fetchImpl, maxProbes: 2 });
  assert.equal(unk.results.openrouter.status, "unknown"); assert.equal(unk.anyUnknown, true);
  mode = "net";
  const unk2 = await fastCheck({ providerEnv: env, allowed, fetchImpl, maxProbes: 2 });
  assert.equal(unk2.results.openrouter.status, "unknown");
});

test("verifyPinnedRoute: targeted full re-verification needs fresh catalog free evidence + allowed + text/tool/role smoke; rejects non-free providers without network", async () => {
  const fetchImpl = makeFetch(({ url, body }) => { if (url.endsWith("/models")) return jsonRes(200, orCatalog([freeModel("prov/free-100b"), freeModel("prov/small-50b", { description: "50B total parameters tools" })])); return chatReply(body); });
  const env = envOf({ openrouter: {} });
  const allowed = allowedAll({ provider: "openrouter", model: "prov/free-100b" }, { provider: "openrouter", model: "prov/small-50b" });
  const ok = await verifyPinnedRoute({ provider: "openrouter", model: "prov/free-100b", role: "Review", providerEnv: env, allowed, fetchImpl });
  assert.equal(ok.ok, true, JSON.stringify(ok)); assert.deepEqual(ok.roles, ["Review"]);
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 3, "text + tool + one role probe");
  const small = await verifyPinnedRoute({ provider: "openrouter", model: "prov/small-50b", role: "PM", providerEnv: env, allowed, fetchImpl });
  assert.equal(small.ok, false); assert.equal(small.reason, "not_eligible_large_tool_free");
  const notAllowed = await verifyPinnedRoute({ provider: "openrouter", model: "prov/free-100b", role: "PM", providerEnv: env, allowed: allowedAll(), fetchImpl });
  assert.equal(notAllowed.ok, false); assert.equal(notAllowed.reason, "not_allowed");
  const before = fetchImpl.calls.length;
  const paid = await verifyPinnedRoute({ provider: "deepseek-account", model: "deepseek-flash", role: "PM", providerEnv: env, allowed: allowedAll({ provider: "deepseek-account", model: "deepseek-flash" }), fetchImpl });
  assert.equal(paid.ok, false); assert.equal(paid.reason, "provider_not_configured");
  assert.equal(fetchImpl.calls.length, before, "no network/inference for providers that are not configured");
});
