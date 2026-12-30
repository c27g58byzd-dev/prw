// Dynamic provider discovery + strict pricing + NVIDIA listing hardening.
// All network is local (fetch spies or a loopback HTTP server); no real provider is contacted.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import {
  deriveModelsUrl, deriveChatUrl, endpointFor, fullDetect, fastCheck, verifyPinnedRoute,
  fetchNvidiaFreeListing, httpText, PROVIDER_ENDPOINTS, FREE_SMOKE_TOKEN,
} from "../lib/prw-free-detector.mjs";
import { toStrictPrice, extractFreeCandidates, hasReadablePriceEvidence } from "../lib/prw-free-models.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "sk-dynamic-SECRET-TOKEN-0123456789abcdef";
const allowedAll = (...routes) => ({ status: "ok", routes });
const catalog = (models) => ({ data: models });

// Generic / newly configured provider model shape (pricing.input/output by default).
function genericFreeModel(id, extra = {}) {
  return { id, name: id, description: "A general chat model with 200B total parameters and tool use.", pricing: { input: 0, output: 0 }, supported_parameters: ["tools"], context_length: 128000, ...extra };
}
// OpenRouter catalog shape.
function orFreeModel(id, extra = {}) {
  return { id, name: id, description: "A general chat model with 200B total parameters and tool use.", pricing: { prompt: "0", completion: "0" }, architecture: { output_modalities: ["text"] }, supported_parameters: ["tools"], context_length: 128000, ...extra };
}
function jsonRes(status, obj) { return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(obj) }; }
function makeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const rec = { url: String(url), method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null, headers: init.headers ?? {}, init };
    calls.push(rec);
    return handler(rec);
  };
  fn.calls = calls;
  return fn;
}
function chatReplyFor(body) {
  const prompt = String(body?.messages?.[0]?.content ?? "");
  const msg = { role: "assistant" };
  if (Array.isArray(body?.tools) && body.tools.length) msg.tool_calls = [{ id: "c1", type: "function", function: { name: "prw_probe_tool", arguments: "{\"ok\":true}" } }];
  else if (prompt.includes(FREE_SMOKE_TOKEN)) msg.content = FREE_SMOKE_TOKEN;
  else if (prompt.includes("PRW PM role")) msg.content = "{\"role\":\"PM\",\"ok\":true}";
  else if (prompt.includes("PRW Review role")) msg.content = "{\"role\":\"Review\",\"ok\":true}";
  else if (prompt.includes("PRW WH role")) msg.content = "{\"role\":\"WH\",\"ok\":true}";
  else msg.content = "unknown";
  return { status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ message: msg, finish_reason: "stop" }] }) };
}
const envOf = (providers, credential = SECRET) => ({ providers: Object.fromEntries(Object.entries(providers).map(([p, cfg]) => [p, { cfg, credential }])) });

test("deriveModelsUrl/deriveChatUrl/endpointFor: /v1, /chat/completions, trailing slash, already /models, unversioned, query/hash, empty", () => {
  assert.equal(deriveModelsUrl("https://example.test/v1"), "https://example.test/v1/models");
  assert.equal(deriveModelsUrl("https://example.test/v1/"), "https://example.test/v1/models");
  assert.equal(deriveModelsUrl("https://example.test/v1/chat/completions"), "https://example.test/v1/models");
  assert.equal(deriveModelsUrl("https://example.test/v1/models"), "https://example.test/v1/models");
  assert.equal(deriveModelsUrl("https://example.test/v1/models/"), "https://example.test/v1/models");
  assert.equal(deriveModelsUrl("https://example.test"), "https://example.test/models");
  assert.equal(deriveModelsUrl("https://example.test/openai?api-version=1#frag"), "https://example.test/openai/models");
  assert.equal(deriveModelsUrl("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080/v1/models");
  assert.equal(deriveModelsUrl(""), null);
  assert.equal(deriveModelsUrl("   "), null);
  assert.equal(deriveModelsUrl(null), null);
  assert.equal(deriveModelsUrl(undefined), null);
  assert.equal(deriveChatUrl("https://example.test/v1"), "https://example.test/v1/chat/completions");
  assert.equal(deriveChatUrl("https://example.test/v1/chat/completions"), "https://example.test/v1/chat/completions");
  assert.equal(deriveChatUrl("https://example.test/v1/models"), "https://example.test/v1/chat/completions");
  assert.equal(deriveChatUrl(""), null);
  // endpoints: known defaults; known with baseURL; opencode-go keeps its public catalog; unknown without baseURL = none
  assert.equal(endpointFor("openrouter").catalogUrl, "https://openrouter.ai/api/v1/models");
  assert.equal(endpointFor("strata", { baseURL: "http://127.0.0.1:8080/v1" }).catalogUrl, "http://127.0.0.1:8080/v1/models");
  assert.equal(endpointFor("strata", { baseURL: "http://127.0.0.1:8080/v1" }).chatUrl, "http://127.0.0.1:8080/v1/chat/completions");
  assert.equal(endpointFor("unknown-no-url", {}), null);
  assert.equal(endpointFor("opencode-go", { baseURL: "https://mirror.test/v1" }).catalogUrl, "https://opencode.ai/zen/go/v1/models");
  assert.equal(endpointFor("opencode-go", { baseURL: "https://mirror.test/v1" }).chatUrl, "https://mirror.test/v1/chat/completions");
});

test("new configured provider (not in the old four) is scanned via baseURL and can be verified; unconfigured provider is never requested", async () => {
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url === "https://example.test/v1/models") return jsonRes(200, catalog([
      genericFreeModel("strata/free-200b"),
      genericFreeModel("strata/free-not-allowed"),
      genericFreeModel("strata/paid", { pricing: { input: 0.2, output: 0.4 } }),
    ]));
    if (url === "https://example.test/v1/chat/completions") return chatReplyFor(body);
    throw new Error(`unexpected fetch ${url}`);
  });
  const allowed = allowedAll({ provider: "strata", model: "strata/free-200b" });
  const r = await fullDetect({ providerEnv: envOf({ strata: { baseURL: "https://example.test/v1" } }), allowed, fetchImpl });
  assert.equal(r.verified.length, 1, JSON.stringify(r.blocked));
  assert.equal(r.verified[0].provider, "strata");
  assert.equal(r.verified[0].model, "strata/free-200b");
  assert.deepEqual(r.verified[0].roles, ["PM", "Review", "WH"]);
  assert.equal(r.verified[0].freeEvidence, "price_zero");
  const meta = r.providers.strata;
  assert.equal(meta.ok, true); assert.equal(meta.models, 3); assert.equal(meta.priced, 3); assert.equal(meta.unknownPrice, 0);
  assert.equal(meta.freeCount, 2); assert.equal(meta.eligible, 2); assert.equal(meta.blocked, null);
  assert.deepEqual(r.candidates.map(c => c.model), ["strata/free-200b"], "allowedModels is still a hard filter");
  const catalogCalls = fetchImpl.calls.filter(c => c.method === "GET");
  assert.deepEqual(catalogCalls.map(c => c.url), ["https://example.test/v1/models"]);
  const chatCalls = fetchImpl.calls.filter(c => c.method === "POST");
  assert.equal(chatCalls.length, 5, "text + tool + 3 role probes, single attempt each");
  assert.ok(chatCalls.every(c => c.url === "https://example.test/v1/chat/completions"));
  assert.ok(chatCalls.every(c => c.body.model === "strata/free-200b"), "only the allowed free candidate is smoke-probed");
  assert.ok(!fetchImpl.calls.some(c => c.url.includes("ghost")), "unconfigured provider makes no request");
});

test("generic provider: pricing.input/output and cost.text.input/output zeros are free; missing/partial/non-zero price is not free and never smoke-probed", async () => {
  const models = [
    genericFreeModel("gen/input-output-free", { pricing: { input: 0, output: 0 }, tags: ["tools"] }),
    genericFreeModel("gen/cost-text-free", { cost: { text: { input: { price: 0 }, output: { price: "0" } } }, capabilities: { tools: { supported: true } } }),
    genericFreeModel("gen/prompt-only", { pricing: { prompt: 0 } }),
    genericFreeModel("gen/no-price"),
    genericFreeModel("gen/paid", { pricing: { input: 0.001, output: 0 } }),
  ];
  delete models[1].pricing;
  delete models[3].pricing;
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, catalog(models));
    return chatReplyFor(body);
  });
  const allowed = allowedAll(...models.map(m => ({ provider: "gen", model: m.id })));
  const r = await fullDetect({ providerEnv: envOf({ gen: { baseURL: "https://gen.test/v1" } }), allowed, fetchImpl });
  assert.equal(r.verified.length, 1, JSON.stringify(r.blocked));
  assert.equal(r.verified[0].model, "gen/input-output-free");
  const posts = fetchImpl.calls.filter(c => c.method === "POST").map(c => c.body.model);
  assert.ok(posts.length === 5 && posts.every(m => m === "gen/input-output-free"), "no inference to non-free models: " + posts.join(","));
  assert.equal(r.providers.gen.freeCount, 2);
  assert.equal(r.providers.gen.eligible, 2);
  assert.equal(r.providers.gen.priced, 4, "paid + input/output free + cost.text free + prompt-only have readable price evidence");
  assert.equal(r.providers.gen.unknownPrice, 1);
  assert.equal(r.providers.gen.blocked, null);
  // Both shapes directly via extractFreeCandidates
  const c = extractFreeCandidates("gen", catalog(models));
  assert.deepEqual(c.map(x => x.id).sort(), ["gen/cost-text-free", "gen/input-output-free"]);
  assert.equal(c.find(x => x.id === "gen/input-output-free").priceSource, "pricing.input/output");
  assert.equal(c.find(x => x.id === "gen/cost-text-free").priceSource, "cost.text.input/output");
  assert.equal(c.find(x => x.id === "gen/input-output-free").freeEvidence, "price_zero");
  // pricing.prompt/completion zeros also work for a generic provider
  const pc = extractFreeCandidates("gen2", catalog([{ id: "gen2/pc", description: "200B total parameters", supported_parameters: ["tools"], pricing: { prompt: "0", completion: 0 } }]));
  assert.equal(pc.length, 1);
  assert.equal(pc[0].priceSource, "pricing.prompt/completion");
});

test("toStrictPrice rejects non-numeric price types; invalid/blank/array/boolean/object prices never count as free and never trigger smoke POST", async () => {
  assert.equal(toStrictPrice(0), 0);
  assert.equal(toStrictPrice(1.5), 1.5);
  assert.equal(toStrictPrice("0"), 0);
  assert.equal(toStrictPrice(" 0.0 "), 0);
  assert.equal(toStrictPrice("1e-3"), 0.001);
  assert.equal(toStrictPrice({ price: 0 }), 0);
  assert.equal(toStrictPrice({ price: "0" }), 0);
  for (const bad of [false, true, [], [0], null, undefined, "", "   ", "abc", NaN, Infinity, -Infinity, {}, { price: null }, { price: false }, { price: [] }, { price: {} }, { price: { price: 0 } }, { value: 0 }]) {
    assert.equal(toStrictPrice(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
  const invalidModels = [
    genericFreeModel("bad/bool", { pricing: { input: false, output: false } }),
    genericFreeModel("bad/blank", { pricing: { prompt: " ", completion: " " } }),
    genericFreeModel("bad/array", { pricing: { input: [], output: [] } }),
    genericFreeModel("bad/object", { pricing: { input: {}, output: {} } }),
  ];
  assert.equal(extractFreeCandidates("gen", catalog(invalidModels)).length, 0);
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, catalog(invalidModels));
    return chatReplyFor(body);
  });
  const r = await fullDetect({ providerEnv: envOf({ gen: { baseURL: "https://gen.test/v1" } }), allowed: allowedAll(...invalidModels.map(m => ({ provider: "gen", model: m.id }))), fetchImpl });
  assert.equal(r.verified.length, 0);
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 0, "invalid price types never trigger smoke");
  assert.equal(r.providers.gen.priced, 0); assert.equal(r.providers.gen.unknownPrice, 4);
  assert.equal(r.providers.gen.blocked, "no_free_price_evidence");
  assert.ok(r.blocked.some(b => b.provider === "gen" && b.reason === "no_free_price_evidence"));
  // Known providers use the same strict parser
  const known = [
    ...extractFreeCandidates("openrouter", catalog([orFreeModel("or/bool", { pricing: { prompt: false, completion: false } }), orFreeModel("or/blank", { pricing: { prompt: " ", completion: " " } })])),
    ...extractFreeCandidates("vercel-ai-gateway", catalog([{ id: "v/arr", type: "language", description: "200B parameters", tags: ["tool-use"], pricing: { input: [], output: [] } }])),
    ...extractFreeCandidates("opencode-go", catalog([{ id: "oc/obj", type: "chat", description: "200B parameters", capabilities: { tools: { supported: true } }, cost: { text: { input: {}, output: {} } } }])),
  ];
  assert.equal(known.length, 0);
  assert.equal(hasReadablePriceEvidence({ id: "x", pricing: { input: false, output: false } }), false);
  assert.equal(hasReadablePriceEvidence({ id: "x", pricing: { input: 0 } }), true);
});

test("new provider: free price alone is not enough — <100B, unknown size, no tool evidence and alias are not eligible or probed", async () => {
  const models = [
    genericFreeModel("q/small-50b", { description: "A chat model with 50B total parameters and tools" }),
    genericFreeModel("q/unknown-size", { description: "A chat model with tools" }),
    genericFreeModel("q/no-tools", { supported_parameters: [], tags: ["chat"] }),
    genericFreeModel("~alias/free-200b", { supported_parameters: ["tools"] }),
    genericFreeModel("q/big-200b"),
  ];
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, catalog(models));
    return chatReplyFor(body);
  });
  const allowed = allowedAll(...models.map(m => ({ provider: "q", model: m.id })));
  const r = await fullDetect({ providerEnv: envOf({ q: { baseURL: "https://q.test/v1" } }), allowed, fetchImpl });
  assert.equal(r.verified.length, 1, JSON.stringify(r.blocked));
  assert.equal(r.verified[0].model, "q/big-200b");
  assert.equal(r.providers.q.freeCount, 5);
  assert.equal(r.providers.q.eligible, 1);
  assert.equal(r.providers.q.models, 5);
  const posts = fetchImpl.calls.filter(c => c.method === "POST").map(c => c.body.model);
  assert.ok(posts.length === 5 && posts.every(m => m === "q/big-200b"), "no inference for ineligible free models: " + posts.join(","));
  // Tool evidence variants that DO count; non-chat type / non-text output are skipped
  const tooly = [
    { id: "t/supports-tools", description: "200B total parameters", pricing: { input: 0, output: 0 }, supports_tools: true },
    { id: "t/params", description: "200B total parameters", pricing: { input: 0, output: 0 }, supported_parameters: ["tools"] },
    { id: "t/tags", description: "200B total parameters", pricing: { input: 0, output: 0 }, tags: ["tool-use"] },
    { id: "t/cap", description: "200B total parameters", pricing: { input: 0, output: 0 }, capabilities: { tools: { supported: true } } },
    { id: "t/capbool", description: "200B total parameters", pricing: { input: 0, output: 0 }, capabilities: { tools: true } },
    { id: "t/fn", description: "200B total parameters", pricing: { input: 0, output: 0 }, capabilities: { function_calling: true } },
    { id: "t/embed", description: "200B total parameters", pricing: { input: 0, output: 0 }, type: "embedding", supported_parameters: ["tools"] },
    { id: "t/image-out", description: "200B total parameters", pricing: { input: 0, output: 0 }, supported_parameters: ["tools"], output_modalities: ["text", "image"] },
  ];
  const tc = extractFreeCandidates("t", catalog(tooly));
  assert.deepEqual(tc.map(x => x.id).sort(), ["t/cap", "t/capbool", "t/fn", "t/params", "t/supports-tools", "t/tags"]);
  assert.ok(tc.every(x => x.tools === true && x.eligibleForLargeFree === true));
  assert.equal(extractFreeCandidates("t", catalog([{ id: "t/no-tool", description: "200B total parameters", pricing: { input: 0, output: 0 } }]))[0].tools, false);
});

test("fastCheck: every configured provider gets a results entry (negative/unknown semantics); verifyPinnedRoute works for new providers and fails closed", async () => {
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url === "https://newfree.test/v1/models") return jsonRes(200, catalog([
      genericFreeModel("nf/free-200b"),
      genericFreeModel("nf/small-50b", { description: "50B total parameters tools" }),
      genericFreeModel("nf/paid", { pricing: { input: 1, output: 2 } }),
    ]));
    if (url === "https://allpaid.test/v1/models") return jsonRes(200, catalog([genericFreeModel("ap/paid", { pricing: { input: 1, output: 2 } })]));
    if (url === "https://noprice.test/v1/models") return jsonRes(200, catalog([{ id: "np/model", description: "200B total parameters", supported_parameters: ["tools"] }]));
    if (url === "https://broken.test/v1/models") return jsonRes(500, { error: "boom" });
    if (url.endsWith("/chat/completions")) return chatReplyFor(body);
    throw new Error(`unexpected fetch ${url}`);
  });
  const providers = {
    newfree: { baseURL: "https://newfree.test/v1" },
    allpaid: { baseURL: "https://allpaid.test/v1" },
    noprice: { baseURL: "https://noprice.test/v1" },
    broken: { baseURL: "https://broken.test/v1" },
    noendpoint: {},
  };
  const allowed = allowedAll(
    { provider: "newfree", model: "nf/free-200b" }, { provider: "newfree", model: "nf/small-50b" }, { provider: "newfree", model: "nf/paid" },
    { provider: "allpaid", model: "ap/paid" }, { provider: "noprice", model: "np/model" }, { provider: "broken", model: "b" }, { provider: "noendpoint", model: "x" },
  );
  const f = await fastCheck({ providerEnv: envOf(providers), allowed, fetchImpl, maxProbes: 4 });
  assert.deepEqual(Object.keys(f.results).sort(), ["allpaid", "broken", "newfree", "noendpoint", "noprice"]);
  assert.equal("verified" in f, false, "fast check never returns verified routes");
  assert.equal(f.results.newfree.status, "candidate");
  assert.equal(f.results.newfree.eligible, 1);
  assert.equal(f.results.newfree.candidates.length, 1);
  assert.equal(f.results.newfree.candidates[0].model, "nf/free-200b");
  assert.equal(f.results.allpaid.status, "negative");
  assert.equal(f.results.allpaid.reason, "no_eligible_free_candidate");
  assert.deepEqual(f.results.allpaid.candidates, []);
  assert.equal(f.results.allpaid.freeCount, 0);
  assert.equal(f.results.noprice.status, "unknown");
  assert.equal(f.results.noprice.reason, "no_free_price_evidence");
  assert.equal(f.results.noprice.freeCount, 0);
  assert.equal(f.results.broken.status, "unknown");
  assert.equal(f.results.broken.reason, "http_500");
  assert.equal(f.results.noendpoint.status, "unknown");
  assert.equal(f.results.noendpoint.reason, "catalog_endpoint_unavailable");
  assert.equal(f.anyUnknown, true);
  const posts = fetchImpl.calls.filter(c => c.method === "POST").map(c => c.body.model);
  assert.ok(posts.length === 1 && posts.every(m => m === "nf/free-200b"), "only the free eligible allowed candidate is probed: " + posts.join(","));
  assert.equal(fetchImpl.calls.some(c => c.url.includes("noendpoint")), false);

  // verifyPinnedRoute: new provider success path
  fetchImpl.calls.length = 0;
  const env = envOf(providers);
  const vOk = await verifyPinnedRoute({ provider: "newfree", model: "nf/free-200b", role: "Review", providerEnv: env, allowed, fetchImpl });
  assert.equal(vOk.ok, true, JSON.stringify(vOk));
  assert.deepEqual(vOk.roles, ["Review"]);
  assert.equal(vOk.freeEvidence, "price_zero");
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 3, "fresh text + tool + one role probe");
  assert.deepEqual(fetchImpl.calls.filter(c => c.method === "GET").map(c => c.url), ["https://newfree.test/v1/models"], "fresh catalog, no NVIDIA listing");

  // failure paths
  fetchImpl.calls.length = 0;
  const vSmall = await verifyPinnedRoute({ provider: "newfree", model: "nf/small-50b", role: "PM", providerEnv: env, allowed, fetchImpl });
  assert.equal(vSmall.ok, false); assert.equal(vSmall.reason, "not_eligible_large_tool_free");
  const vPaid = await verifyPinnedRoute({ provider: "newfree", model: "nf/paid", role: "PM", providerEnv: env, allowed, fetchImpl });
  assert.equal(vPaid.ok, false); assert.equal(vPaid.reason, "not_currently_free_eligible");
  const vAllPaid = await verifyPinnedRoute({ provider: "allpaid", model: "ap/paid", role: "PM", providerEnv: env, allowed, fetchImpl });
  assert.equal(vAllPaid.ok, false); assert.equal(vAllPaid.reason, "not_currently_free_eligible");
  assert.equal(fetchImpl.calls.filter(c => c.method === "POST").length, 0, "no smoke for non-free/ineligible models");
  const before = fetchImpl.calls.length;
  const vUnconf = await verifyPinnedRoute({ provider: "ghost", model: "g/1", role: "PM", providerEnv: env, allowed: allowedAll({ provider: "ghost", model: "g/1" }), fetchImpl });
  assert.equal(vUnconf.ok, false); assert.equal(vUnconf.reason, "provider_not_configured");
  const vNoEp = await verifyPinnedRoute({ provider: "noendpoint", model: "x", role: "PM", providerEnv: env, allowed, fetchImpl });
  assert.equal(vNoEp.ok, false); assert.equal(vNoEp.reason, "catalog_endpoint_unavailable");
  assert.equal(fetchImpl.calls.length, before, "unconfigured / endpoint-less providers make no network request");
});

const NV_HTML = '<ul><li><a class="linkbox-overlay" href="/nvidia/nemotron-3.5-super-vl-120b-a12b">Nemotron 3.5 Super VL 120B</a><span>Free Endpoint</span><p>120B total parameters, tool calling</p></li><li><a class="linkbox-overlay" href="/nvidia/paid-big">Paid Big</a><span>Downloadable</span></li></ul>';

test("NVIDIA listing: loopback redirects (302->200, max 3 hops), no credentials, downgrade rejected, invalid location, garbage HTML, no retry on HTTP error", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization ?? null });
    if (req.url === "/redirect") { res.writeHead(302, { Location: "/listing" }); res.end(); return; }
    if (req.url === "/r0") { res.writeHead(301, { Location: "/r1" }); res.end(); return; }
    if (req.url === "/r1") { res.writeHead(302, { Location: "/r2" }); res.end(); return; }
    if (req.url === "/r2") { res.writeHead(307, { Location: "/listing" }); res.end(); return; }
    if (req.url === "/r3") { res.writeHead(302, { Location: "/r0" }); res.end(); return; }
    if (req.url === "/bad-location") { res.writeHead(302); res.end(); return; }
    if (req.url === "/bad-proto") { res.writeHead(302, { Location: "http://example.com/listing" }); res.end(); return; }
    if (req.url === "/garbage") { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<html><body>not the listing</body></html>"); return; }
    if (req.url === "/error500") { res.writeHead(500); res.end("err"); return; }
    if (req.url === "/listing") { res.writeHead(200, { "Content-Type": "text/html" }); res.end(NV_HTML); return; }
    res.writeHead(404); res.end("nf");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 302 -> 200 (the old redirect:"error" logic turned this into TypeError)
    const ok = await fetchNvidiaFreeListing({ listingUrl: `${base}/redirect` });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.endpoints.length, 1);
    assert.equal(ok.endpoints[0].id, "nvidia/nemotron-3.5-super-vl-120b-a12b");
    assert.equal(ok.url, `${base}/listing`);
    assert.equal(seen.every(s => s.auth === null), true, "listing requests never carry Authorization");
    assert.equal(seen.filter(s => s.url === "/listing").length, 1);
    // 3 hops allowed
    const three = await fetchNvidiaFreeListing({ listingUrl: `${base}/r0` });
    assert.equal(three.ok, true, JSON.stringify(three));
    assert.equal(three.endpoints.length, 1);
    // 4th redirect -> too many
    const tooMany = await fetchNvidiaFreeListing({ listingUrl: `${base}/r3` });
    assert.equal(tooMany.ok, false); assert.equal(tooMany.error, "free_listing_too_many_redirects");
    // missing Location
    const badLoc = await fetchNvidiaFreeListing({ listingUrl: `${base}/bad-location` });
    assert.equal(badLoc.ok, false); assert.equal(badLoc.error, "free_listing_redirect_invalid");
    // loopback http start -> non-loopback http target rejected
    const badProto = await fetchNvidiaFreeListing({ listingUrl: `${base}/bad-proto` });
    assert.equal(badProto.ok, false); assert.equal(badProto.error, "free_listing_redirect_invalid");
    // garbage HTML -> ok with zero endpoints (caller marks blocked)
    const garbage = await fetchNvidiaFreeListing({ listingUrl: `${base}/garbage` });
    assert.equal(garbage.ok, true); assert.deepEqual(garbage.endpoints, []);
    // HTTP error is not retried
    const before = seen.length;
    const e500 = await fetchNvidiaFreeListing({ listingUrl: `${base}/error500` });
    assert.equal(e500.ok, false); assert.equal(e500.error, "http_500");
    assert.equal(seen.length - before, 1, "HTTP 500 is not retried");
    // non-loopback http / non-URL / embedded credentials / other scheme rejected before any request
    const before2 = seen.length;
    for (const badUrl of ["http://example.com/models", "not a url", "http://user:pass@127.0.0.1:1/models", "ftp://127.0.0.1/models"]) {
      const r = await fetchNvidiaFreeListing({ listingUrl: badUrl });
      assert.equal(r.ok, false); assert.equal(r.error, "free_listing_url_invalid", badUrl);
    }
    assert.equal(seen.length, before2, "invalid listing URLs never send requests");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  // https start may never downgrade to http (even loopback); listing carries no Authorization
  const calls = [];
  const downgradeFetch = async (url, init) => {
    calls.push({ url: String(url), redirect: init.redirect, headers: init.headers });
    return { status: 302, ok: false, headers: new Headers({ location: "http://127.0.0.1:9/listing" }), text: async () => "" };
  };
  const dg = await fetchNvidiaFreeListing({ listingUrl: PROVIDER_ENDPOINTS.nvidia.freeListingUrl, fetchImpl: downgradeFetch });
  assert.equal(dg.ok, false); assert.equal(dg.error, "free_listing_redirect_invalid");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].redirect, "manual");
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(PROVIDER_ENDPOINTS.nvidia.freeListingUrl.startsWith("https://"), true, "production listing URL is https");
  // persistent fetch-layer TypeError: retried once, blocked as free_listing_unavailable with sanitized cause, never throws
  let n = 0;
  const persistent = await fetchNvidiaFreeListing({ fetchImpl: async () => { n += 1; throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET", message: "socket hang up" } }); }, timeoutMs: 500 });
  assert.equal(persistent.ok, false); assert.equal(persistent.error, "free_listing_unavailable");
  assert.match(persistent.detail, /ECONNRESET/);
  assert.equal(n, 2, "one retry, two total attempts");
  // transient TypeError then success: 2 attempts, ok
  let m = 0;
  const htmlRes = { status: 200, ok: true, headers: new Headers(), text: async () => NV_HTML };
  const transient = await fetchNvidiaFreeListing({ fetchImpl: async () => { m += 1; if (m === 1) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); return htmlRes; }, timeoutMs: 500 });
  assert.equal(transient.ok, true, JSON.stringify(transient));
  assert.equal(transient.endpoints.length, 1);
  assert.equal(m, 2);
  // httpText: default redirect stays "error", manual returns Location, errorDetail keeps a sanitized cause
  let seenRedirect = null;
  const r1 = await httpText("https://example.test/x", { fetchImpl: async (u, init) => { seenRedirect = init.redirect; return { status: 302, ok: false, headers: new Headers({ location: "https://example.test/y" }), text: async () => "" }; } });
  assert.equal(seenRedirect, "error"); assert.equal(r1.status, 302); assert.equal(r1.location, null);
  const r2 = await httpText("https://example.test/x", { redirect: "manual", fetchImpl: async () => ({ status: 302, ok: false, headers: new Headers({ location: "https://example.test/y" }), text: async () => "" }) });
  assert.equal(r2.location, "https://example.test/y");
  const r3 = await httpText("https://example.test/x", { fetchImpl: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET", message: "socket hang up" } }); } });
  assert.equal(r3.ok, false); assert.equal(r3.error, "TypeError"); assert.match(r3.errorDetail, /ECONNRESET/);
});

test("fullDetect NVIDIA: transient TypeError then success still verifies; persistent failure/404/garbage is blocked without POST and never breaks other providers; listing carries no credentials", async () => {
  const nvCatalog = catalog([{ id: "nvidia/nemotron-3.5-super-vl-120b-a12b", supports_tools: true, context_window: 100000 }, { id: "nvidia/paid-big", supports_tools: true }]);
  const orCatalogFree = catalog([orFreeModel("prov/free-100b")]);
  const allowed = allowedAll({ provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b" }, { provider: "nvidia", model: "nvidia/paid-big" }, { provider: "openrouter", model: "prov/free-100b" });

  // (a) transient TypeError on listing then success -> verified
  let listingCalls = 0; let listingAuth = null;
  const transientFetch = makeFetch(({ url, method, body, headers }) => {
    if (url.includes("build.nvidia.com")) { listingCalls += 1; listingAuth = headers.Authorization ?? null; if (listingCalls === 1) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); return { status: 200, ok: true, headers: new Headers(), text: async () => NV_HTML }; }
    if (url.endsWith("/models")) return jsonRes(200, url.includes("nvidia") ? nvCatalog : orCatalogFree);
    return chatReplyFor(body);
  });
  const a = await fullDetect({ providerEnv: envOf({ nvidia: {}, openrouter: {} }), allowed, fetchImpl: transientFetch });
  assert.equal(listingCalls, 2, "listing retried once after a fetch-layer TypeError");
  assert.equal(listingAuth, null, "NVIDIA listing request carries no Authorization header");
  const nvVerified = a.verified.find(v => v.provider === "nvidia");
  assert.ok(nvVerified, JSON.stringify(a.blocked));
  assert.equal(nvVerified.model, "nvidia/nemotron-3.5-super-vl-120b-a12b");
  assert.equal(nvVerified.freeEvidence, "NVIDIA build.nvidia.com listing badge: Free Endpoint");
  assert.equal(a.providers.nvidia.ok, true);
  assert.equal(transientFetch.calls.filter(c => c.method === "POST" && c.body.model === "nvidia/paid-big").length, 0, "Downloadable-only model never probed");

  // (b) persistent TypeError -> nvidia blocked, openrouter still verified, nvidia model never smoke-probed
  const persistentFetch = makeFetch(({ url, method, body }) => {
    if (url.includes("build.nvidia.com")) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET", message: "socket hang up" } });
    if (url.endsWith("/models")) return jsonRes(200, url.includes("nvidia") ? nvCatalog : orCatalogFree);
    return chatReplyFor(body);
  });
  const b = await fullDetect({ providerEnv: envOf({ nvidia: {}, openrouter: {} }), allowed, fetchImpl: persistentFetch });
  assert.equal(b.providers.nvidia.ok, false);
  assert.equal(b.providers.nvidia.blocked, "free_listing_unavailable");
  assert.ok(b.blocked.some(x => x.provider === "nvidia" && x.reason === "free_listing_unavailable"));
  assert.ok(b.verified.some(v => v.provider === "openrouter" && v.model === "prov/free-100b"), "other providers unaffected");
  assert.equal(b.verified.some(v => v.provider === "nvidia"), false);
  assert.equal(persistentFetch.calls.filter(c => c.method === "POST" && c.body.model.startsWith("nvidia/")).length, 0, "NVIDIA model never probed when listing failed");
  assert.equal(persistentFetch.calls.filter(c => c.url.includes("build.nvidia.com")).length, 2, "exactly one retry");

  // (c) listing 404 -> blocked http_404, no POST to nvidia, not retried
  const nf = makeFetch(({ url, method, body }) => {
    if (url.includes("build.nvidia.com")) return jsonRes(404, { error: "not found" });
    if (url.endsWith("/models")) return jsonRes(200, url.includes("nvidia") ? nvCatalog : orCatalogFree);
    return chatReplyFor(body);
  });
  const c = await fullDetect({ providerEnv: envOf({ nvidia: {} }), allowed: allowedAll({ provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b" }), fetchImpl: nf });
  assert.equal(c.providers.nvidia.blocked, "http_404");
  assert.equal(nf.calls.filter(x => x.method === "POST").length, 0);
  assert.equal(nf.calls.filter(x => x.url.includes("build.nvidia.com")).length, 1, "HTTP 404 is not retried");

  // (d) listing 200 garbage HTML -> free_endpoint_listing_empty blocked, no POST
  const gf = makeFetch(({ url, method, body }) => {
    if (url.includes("build.nvidia.com")) return { status: 200, ok: true, text: async () => "<html><body>no listing here</body></html>" };
    if (url.endsWith("/models")) return jsonRes(200, nvCatalog);
    return chatReplyFor(body);
  });
  const d = await fullDetect({ providerEnv: envOf({ nvidia: {} }), allowed: allowedAll({ provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b" }), fetchImpl: gf });
  assert.equal(d.providers.nvidia.blocked, "free_endpoint_listing_empty");
  assert.equal(gf.calls.filter(x => x.method === "POST").length, 0);
  assert.equal(d.verified.length, 0);
});

test("fastCheck: NVIDIA listing failure is unknown and does not hide other providers; never returns verified", async () => {
  const nvCatalog = catalog([{ id: "nvidia/nemotron-3.5-super-vl-120b-a12b", supports_tools: true }]);
  const fetchImpl = makeFetch(({ url, method, body }) => {
    if (url.includes("build.nvidia.com")) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    if (url.endsWith("/models")) return jsonRes(200, url.includes("nvidia") ? nvCatalog : catalog([orFreeModel("or/free-200b")]));
    return chatReplyFor(body);
  });
  const f = await fastCheck({ providerEnv: envOf({ nvidia: {}, openrouter: {} }), allowed: allowedAll({ provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b" }, { provider: "openrouter", model: "or/free-200b" }), fetchImpl, maxProbes: 2 });
  assert.deepEqual(Object.keys(f.results).sort(), ["nvidia", "openrouter"]);
  assert.equal(f.results.nvidia.status, "unknown");
  assert.equal(f.results.nvidia.reason, "free_listing_unavailable");
  assert.equal(f.anyUnknown, true);
  assert.equal("verified" in f, false);
  assert.equal(f.results.openrouter.status, "candidate", "other provider is still evaluated");
});

test("credential never leaks for a new provider: result, blocked reasons, errorDetail and snapshots", async () => {
  const SECRET2 = "sk-new-provider-SECRET-0123456789abcdef";
  // catalog fetch fails with a secret-bearing cause
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prw-dyn-sec-"));
  const failFetch = makeFetch(() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED", message: `connect failed with Bearer ${SECRET2}` } }); });
  const r1 = await fullDetect({ providerEnv: envOf({ strata: { baseURL: "https://strata.test/v1" } }, SECRET2), allowed: allowedAll({ provider: "strata", model: "s/free" }), fetchImpl: failFetch, snapshotDir: dir });
  assert.equal(r1.verified.length, 0);
  assert.equal(r1.providers.strata.ok, false);
  assert.equal(JSON.stringify(r1).includes(SECRET2), false, "result must not contain the credential");
  assert.equal(JSON.stringify(r1).includes("Bearer "), false, "no bearer text in result");
  for (const f of r1.snapshot.files) assert.equal(fs.readFileSync(f, "utf8").includes(SECRET2), false, `snapshot ${path.basename(f)} no credential`);
  fs.rmSync(dir, { recursive: true, force: true });
  // successful catalog but chat 401 with secret in body
  const chatFail = makeFetch(({ url, method, body }) => {
    if (url.endsWith("/models")) return jsonRes(200, catalog([genericFreeModel("strata/free-200b")]));
    return jsonRes(401, { error: { message: `invalid key ${SECRET2}`, auth: `Bearer ${SECRET2}` } });
  });
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "prw-dyn-sec2-"));
  const r2 = await fullDetect({ providerEnv: envOf({ strata: { baseURL: "https://strata.test/v1" } }, SECRET2), allowed: allowedAll({ provider: "strata", model: "strata/free-200b" }), fetchImpl: chatFail, snapshotDir: dir2 });
  assert.equal(r2.verified.length, 0);
  assert.equal(JSON.stringify(r2).includes(SECRET2), false);
  assert.equal(JSON.stringify(r2).includes("Bearer "), false);
  for (const f of r2.snapshot.files) assert.equal(fs.readFileSync(f, "utf8").includes(SECRET2), false);
  assert.ok(r2.blocked.some(b => b.reason === "http_401"));
  fs.rmSync(dir2, { recursive: true, force: true });
  // errorDetail sanitizes secrets from a thrown cause
  const ht = await httpText("https://strata.test/v1/models", { fetchImpl: async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET", message: `Bearer ${SECRET2} reset` } }); } });
  assert.equal(ht.ok, false);
  assert.equal(ht.error, "TypeError");
  assert.ok(typeof ht.errorDetail === "string" && ht.errorDetail.includes("ECONNRESET"));
  assert.equal(ht.errorDetail.includes(SECRET2), false, "errorDetail redacts the secret");
  assert.equal(JSON.stringify(ht).includes(SECRET2), false);
});

test("CLI --snapshot-dir: real probe writes snapshots only to the given dir (production snapshot dir untouched) and verifies a newly configured provider", async () => {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(catalog([genericFreeModel("strata/free-200b")])));
        return;
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        let body; try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
        const reply = chatReplyFor(body);
        res.writeHead(reply.status, { "Content-Type": "application/json" });
        reply.text().then((t) => res.end(t));
        return;
      }
      res.writeHead(404); res.end("nf");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prw-cli-"));
  try {
    const home = path.join(tmp, "home");
    const profileDir = path.join(home, "profiles", "desktop");
    fs.mkdirSync(profileDir, { recursive: true });
    const yml = [
      "- id: llm-pi-ai",
      "  name: x",
      "  config:",
      "    providers:",
      "      strata:",
      `        baseURL: 'http://127.0.0.1:${port}/v1'`,
      "- id: subagent-model-selection-settings",
      "  name: y",
      "  config:",
      "    allowedModels:",
      "      - provider: strata",
      "        model: strata/free-200b",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), yml, "utf8");
    // production snapshot dir sentinel must remain untouched
    const prodSnaps = path.join(home, "prw", "free-prw", "snapshots");
    const sentinel = path.join(prodSnaps, "20260101000000-sentinel");
    fs.mkdirSync(sentinel, { recursive: true });
    fs.writeFileSync(path.join(sentinel, "keep.txt"), "keep", "utf8");
    const taskSnaps = path.join(tmp, "task-evidence", "snapshots");
    const outFile = path.join(tmp, "task-evidence", "real-full-probe.json");
    const { stdout } = await execFileAsync(process.execPath, [path.join(repoRoot, "bin", "prw-free-probe.mjs"), "--full", "--profile", "desktop", "--timeout", "20000", "--snapshot-dir", taskSnaps, "--out", outFile], { cwd: repoRoot, env: { ...process.env, DSH_HOME: home }, timeout: 60000 });
    assert.match(stdout, /wrote /);
    const out = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(out.mode, "full");
    assert.equal(out.allowedStatus, "ok");
    assert.equal(out.verified.length, 1, JSON.stringify(out.blocked));
    assert.equal(out.verified[0].provider, "strata");
    assert.equal(out.verified[0].model, "strata/free-200b");
    assert.deepEqual(out.verified[0].roles, ["PM", "Review", "WH"]);
    assert.ok(out.snapshot.dir && out.snapshot.dir.startsWith(taskSnaps), "snapshot written under --snapshot-dir");
    const snapDirs = fs.readdirSync(taskSnaps).filter(n => fs.statSync(path.join(taskSnaps, n)).isDirectory());
    assert.equal(snapDirs.length, 1);
    assert.ok(fs.readdirSync(path.join(taskSnaps, snapDirs[0])).includes("catalog-strata.json"));
    assert.equal(fs.readFileSync(path.join(sentinel, "keep.txt"), "utf8"), "keep");
    assert.deepEqual(fs.readdirSync(prodSnaps), ["20260101000000-sentinel"], "production snapshot dir untouched (no new snapshot, sentinel not cleaned)");
    const help = await execFileAsync(process.execPath, [path.join(repoRoot, "bin", "prw-free-probe.mjs"), "--help"], { cwd: repoRoot });
    assert.match(help.stdout, /--snapshot-dir/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
