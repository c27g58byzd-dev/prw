// Dynamic (plugin-registered) provider discovery + OFM free-evidence selection tests.
// Fully injected: fake ctx.llm, fake OFM data files, temp profile files. No network, no real model calls.
// The single real-machine test is READ-ONLY (public OFM catalog/settings/availability + profile hash).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  discoverDynamicProviders, createDynamicProviderResolver, readOfmPublicData, evaluateDynamicProviderModels,
  validateQualificationProof, appendAllowedModelsToProfile, createLlmStreamProbe, OFM_PROVIDERS, OFM_FREE_EVIDENCE,
  DYNAMIC_UNAVAILABLE, REQUIRED_SMOKE_ROLES,
} from "../lib/prw-free-dynamic.mjs";
import { fullDetect, fastCheck, verifyPinnedRoute, parseAllowedModels, FREE_SMOKE_TOKEN, FREE_PROBE_TOOL, FREE_ROLE_PROBES } from "../lib/prw-free-detector.mjs";
import { createFreePrwController, FREE_STATES } from "../lib/prw-free-prw.mjs";
import { createModelSelectionStore } from "../lib/prw-model-selection.mjs";

const tick = () => new Promise((r) => setImmediate(r));
async function flush(n = 10) { for (let i = 0; i < n; i++) await tick(); }
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `prw-ofm-${prefix}-`));
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const allowedOf = (...pairs) => ({ status: "ok", routes: pairs.map(([provider, model]) => ({ provider, model })) });

function writeOfmHome({ ids = ["m1"], settings = {}, availability = null } = {}) {
  const home = tmp("home");
  const dir = path.join(home, "our-free-model");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "catalog.json"), JSON.stringify({ version: 1, at: 1798814442666, entries: ids.map((id) => ({ id })) }));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({
    version: 1, enabled: true, hideFreeModels: false, exposeRegionModels: true, combos: [],
    // Secret-looking fields: readOfmPublicData must never return or retain them.
    gatewayKeys: { openrouter: "sekret-gateway-key-1234567890" }, feedbackAuth: "sekret-feedback-auth-1234567890",
    ...settings,
  }));
  const av = availability ?? { lane: { state: "available", at: 1798814442666 }, results: {}, manualResults: {} };
  fs.writeFileSync(path.join(dir, "availability.json"), JSON.stringify(av));
  return home;
}
const ofmAvail = ({ lane = "available", results = {}, manualResults = {} } = {}) => {
  const states = (m) => Object.fromEntries(Object.entries(m).map(([id, v]) => [id, typeof v === "string" ? { state: v, at: 1798814442666 } : v]));
  return { lane: { state: lane, at: 1798814442666 }, results: states(results), manualResults: states(manualResults) };
};
function fakeOfm({ ids, settings, availability } = {}) {
  return readOfmPublicData({ dshHome: writeOfmHome({ ids, settings, availability }) });
}
const modelRow = (id, extra = {}) => ({ provider: "our-free-model", id, name: id, description: `${id} model with 150B total parameters`, inputModalities: ["text"], ...extra });
function dynOf({ provider = "our-free-model", ids = ["m1"], settings, availability, models = null } = {}) {
  return {
    provider, name: provider, models: models ?? ids.map((id) => modelRow(id, { provider })),
    source: "ctx.llm", ofm: fakeOfm({ ids, settings, availability }),
  };
}
const PARAM_EVIDENCE_OK = (provider, id) => ({ [provider]: { [id]: { parametersB: 150, source: "public-model-card", url: "https://example.test/model-card" } } });
const tradeTable = (entries = {}) => ({ entries });

// ---------------------------------------------------------------------------------------------------------
// 1. Discovery via ctx.llm (read-only; listProviders + listModels)
// ---------------------------------------------------------------------------------------------------------
test("discoverDynamicProviders: lists providers/models via ctx.llm read-only, sanitizes fields, dedupes, tolerates one failure", async () => {
  let streamCalled = 0;
  const llm = {
    listProviders: () => ["our-free-model", { id: "future-plugin", name: "Future" }, { id: "our-free-model" }, { name: "no-id" }],
    listModels: async (provider) => {
      if (provider === "future-plugin") throw new Error("boom");
      return [
        { provider, id: "m1", name: "M1", description: "desc", inputModalities: ["text"], extraSecret: "sekret", apiKey: "sekret-key" },
        { id: "", name: "bad" }, null,
      ];
    },
    stream: () => { streamCalled += 1; throw new Error("must not be called during discovery"); },
  };
  const r = await discoverDynamicProviders({ llm, now: () => 1798814442666 });
  assert.equal(r.ok, true);
  assert.equal(r.unavailable, null);
  assert.deepEqual(r.providers.map((p) => p.id), ["our-free-model", "future-plugin"]);
  assert.deepEqual(r.providers[0].models, [{ provider: "our-free-model", id: "m1", name: "M1", description: "desc", inputModalities: ["text"] }]);
  assert.ok(!JSON.stringify(r).includes("sekret"), "secret-looking model fields are not retained");
  assert.deepEqual(r.providers[1].models, []);
  assert.deepEqual(r.errors, [{ provider: "future-plugin", stage: "listModels", error: "list_models_failed" }]);
  assert.equal(streamCalled, 0, "discovery never sends inference");
});

test("discoverDynamicProviders: llm missing/invalid/throwing => dynamic_unavailable (no crash)", async () => {
  for (const llm of [null, {}, { listProviders: () => { throw new Error("down"); } }, { listProviders: () => "nope" }]) {
    const r = await discoverDynamicProviders({ llm });
    assert.equal(r.ok, false);
    assert.equal(r.unavailable, DYNAMIC_UNAVAILABLE);
    assert.deepEqual(r.providers, []);
    assert.ok(r.errors.length >= 1);
  }
});

test("discoverDynamicProviders: one slow provider times out without blocking the other provider", async () => {
  const llm = {
    listProviders: () => ["slow", "fast"],
    listModels: (p) => p === "slow" ? new Promise(() => {}) : Promise.resolve([{ id: "fast-1", name: "F" }]),
  };
  const r = await discoverDynamicProviders({ llm, timeoutMs: 10 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.providers.find((p) => p.id === "slow").models, []);
  assert.deepEqual(r.providers.find((p) => p.id === "fast").models.map((m) => m.id), ["fast-1"]);
  assert.deepEqual(r.errors, [{ provider: "slow", stage: "listModels", error: "timeout" }]);
});

// ---------------------------------------------------------------------------------------------------------
// 2. Resolver: static + dynamic merge/dedupe, lazy llm, refresh, degraded
// ---------------------------------------------------------------------------------------------------------
test("resolver: merges dynamic providers, keeps static cfg/credential on same-id collision, attaches OFM public data only to OFM", async () => {
  const home = writeOfmHome({ ids: ["m1"] });
  const staticEnv = { ok: true, providers: { "our-free-model": { cfg: { baseURL: "https://static.example", apiKeyEnv: "X" }, credential: "cred-A" } }, error: null };
  const llm = {
    listProviders: () => ["our-free-model", "our-free-model-region", "other-dyn"],
    listModels: async (p) => [{ id: p === "our-free-model" ? "m1" : "x1", name: "N", description: "150B total parameters", inputModalities: ["text"] }],
  };
  const resolver = createDynamicProviderResolver({ llm, dshHome: home, now: () => 1 });
  const r = await resolver.resolve(staticEnv);
  assert.equal(r.ok, true);
  assert.deepEqual(r.dynamic.discovered, ["our-free-model", "our-free-model-region", "other-dyn"]);
  assert.equal(r.dynamic.status, "ok");
  // same-id: static cfg/credential preserved, dynamic metadata is additive
  assert.equal(r.providers["our-free-model"].cfg.baseURL, "https://static.example");
  assert.equal(r.providers["our-free-model"].credential, "cred-A");
  assert.equal(r.providers["our-free-model"].dynamic.source, "ctx.llm");
  assert.equal(r.providers["our-free-model"].dynamic.ofm.ok, true);
  // dynamic-only providers get cfg {dynamic:true}, empty credential
  assert.deepEqual(r.providers["our-free-model-region"].cfg, { dynamic: true });
  assert.equal(r.providers["our-free-model-region"].credential, "");
  assert.ok(r.providers["our-free-model-region"].dynamic.ofm.ok);
  assert.equal(r.providers["other-dyn"].dynamic.ofm, undefined, "non-OFM dynamic provider has no OFM evidence");
  assert.ok(!JSON.stringify(r).includes("sekret"), "public OFM state never includes credential fields");
});

test("resolver: getLlm is resolved lazily and each resolve refreshes models (no stale cache)", async () => {
  const home = writeOfmHome({ ids: ["m1", "m2"] });
  let live = null;
  let rows = ["m1"];
  const llm = { listProviders: () => ["our-free-model"], listModels: async () => rows.map((id) => ({ id, name: id })) };
  const resolver = createDynamicProviderResolver({ getLlm: () => live, dshHome: home, now: () => 1 });
  const first = await resolver.resolve({ ok: true, providers: {}, error: null });
  assert.equal(first.dynamic.status, DYNAMIC_UNAVAILABLE, "llm not registered yet => degraded static-only");
  assert.deepEqual(first.providers, {});
  live = llm;
  const second = await resolver.resolve({ ok: true, providers: {}, error: null });
  assert.deepEqual(second.providers["our-free-model"].dynamic.models.map((m) => m.id), ["m1"]);
  rows = ["m1", "m2"];
  const third = await resolver.resolve({ ok: true, providers: {}, error: null });
  assert.deepEqual(third.providers["our-free-model"].dynamic.models.map((m) => m.id), ["m1", "m2"], "refresh sees newly advertised models");
});

// ---------------------------------------------------------------------------------------------------------
// 3. readOfmPublicData whitelist / fail-closed
// ---------------------------------------------------------------------------------------------------------
test("readOfmPublicData: whitelists only public fields and fails closed on missing/bad files", () => {
  const home = writeOfmHome({ ids: ["m1", "m2"], availability: ofmAvail({ lane: "quota", results: { m1: "throttled" }, manualResults: { m2: "unknown" } }) });
  const d = readOfmPublicData({ dshHome: home });
  assert.equal(d.ok, true);
  assert.deepEqual(d.catalog.ids, ["m1", "m2"]);
  assert.equal(d.catalog.sha256.length, 64);
  assert.equal(d.settings.enabled, true);
  assert.equal(d.settings.hideFreeModels, false);
  assert.equal(d.settings.exposeRegionModels, true);
  assert.deepEqual(d.settings.combos, []);
  assert.equal(d.availability.laneState, "quota");
  assert.deepEqual(d.availability.results, { m1: "throttled" });
  assert.deepEqual(d.availability.manualResults, { m2: "unknown" });
  assert.ok(!JSON.stringify(d).includes("sekret"), "gatewayKeys/feedbackAuth are never retained");
  assert.ok(!("gatewayKeys" in d.settings) && !("feedbackAuth" in d.settings));

  const empty = readOfmPublicData({ dshHome: tmp("empty") });
  assert.equal(empty.ok, false);
  assert.deepEqual(empty.catalog.ids, []);
  assert.ok(empty.errors.some((e) => e.file === "catalog.json"));
  const bad = tmp("bad");
  fs.mkdirSync(path.join(bad, "our-free-model"), { recursive: true });
  fs.writeFileSync(path.join(bad, "our-free-model", "catalog.json"), "{not json");
  fs.writeFileSync(path.join(bad, "our-free-model", "settings.json"), "[]");
  const b = readOfmPublicData({ dshHome: bad });
  assert.equal(b.ok, false);
  assert.ok(b.errors.some((e) => e.file === "settings.json"));
});

// ---------------------------------------------------------------------------------------------------------
// 4. evaluateDynamicProviderModels: gate order + evidence + blocked reasons
// ---------------------------------------------------------------------------------------------------------
test("evaluate: OFM free-lane model passes all static gates and is returned as candidate with evidence", () => {
  const dyn = dynOf({ ids: ["m1"] });
  const r = evaluateDynamicProviderModels({
    provider: "our-free-model", models: dyn.models, dynamic: dyn,
    allowed: allowedOf(["our-free-model", "m1"]),
  });
  assert.equal(r.candidates.length, 1);
  assert.deepEqual(r.blocked, []);
  const c = r.candidates[0];
  assert.equal(c.free, true);
  assert.equal(c.freeEvidence, OFM_FREE_EVIDENCE);
  assert.equal(c.parametersB, 150);
  assert.equal(c.toolUnknown, true);
  assert.match(c.freeEvidenceSource.catalogSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(r.meta.dynamic, true);
  assert.equal(r.meta.eligible, 1);
});

test("evaluate: free evidence is never inferred from a -free name; non-catalog/combo/aggregate/account ids are blocked", () => {
  const ids = ["m1", "combo-member-free", "combo:recommended-free", "~alias-free", "account@mail/free", "kilo/free-model"];
  const dyn = dynOf({ ids: ["m1", "combo-member-free", "combo:recommended-free"], settings: { combos: [{ id: "combo:recommended-free", name: "combo", models: ["combo-member-free"] }] } });
  const models = ids.map((id) => modelRow(id));
  const r = evaluateDynamicProviderModels({ provider: "our-free-model", models, dynamic: dyn, allowed: allowedOf(...ids.map((id) => ["our-free-model", id])) });
  // Combo entries themselves are excluded, but a direct catalog model referenced as a combo member stays eligible
  // (free evidence still requires catalog.json membership, so non-catalog members are blocked).
  assert.deepEqual(r.candidates.map((c) => c.model), ["m1", "combo-member-free"]);
  for (const id of ["combo:recommended-free", "~alias-free", "account@mail/free", "kilo/free-model"]) {
    const b = r.blocked.find((x) => x.model === id);
    assert.equal(b.reason, "no_free_price_evidence", id);
  }
  // A -free id that is not in the free-lane catalog is blocked even if the provider advertises it.
  const notCatalog = dynOf({ ids: ["m1"] });
  const r2 = evaluateDynamicProviderModels({ provider: "our-free-model", models: [modelRow("ghost-free")], dynamic: notCatalog, allowed: allowedOf(["our-free-model", "ghost-free"]) });
  assert.deepEqual(r2.candidates, []);
  assert.equal(r2.blocked[0].reason, "no_free_price_evidence");
});

test("evaluate: disabled/hidden settings, region exposure and bad data fail closed", () => {
  const list = [modelRow("m1")];
  const base = { provider: "our-free-model", models: list, allowed: allowedOf(["our-free-model", "m1"]) };
  const disabled = dynOf({ ids: ["m1"], settings: { enabled: false } });
  assert.equal(evaluateDynamicProviderModels({ ...base, dynamic: disabled }).blocked[0].reason, "no_free_price_evidence");
  const hidden = dynOf({ ids: ["m1"], settings: { hideFreeModels: true } });
  assert.equal(evaluateDynamicProviderModels({ ...base, dynamic: hidden }).blocked[0].reason, "no_free_price_evidence");
  const noExpose = dynOf({ ids: ["m1"], settings: { exposeRegionModels: false } });
  const region = evaluateDynamicProviderModels({ provider: "our-free-model-region", models: [modelRow("m1", { provider: "our-free-model-region" })], dynamic: noExpose, allowed: allowedOf(["our-free-model-region", "m1"]) });
  assert.equal(region.blocked[0].reason, "region_models_not_exposed");
  // region route with exposure allowed still requires all gates and yields its own candidate
  const regionOk = evaluateDynamicProviderModels({ provider: "our-free-model-region", models: [modelRow("m1", { provider: "our-free-model-region" })], dynamic: dynOf({ ids: ["m1"] }), allowed: allowedOf(["our-free-model-region", "m1"]) });
  assert.equal(regionOk.candidates.length, 1);
  // bad/missing OFM data => free_evidence_unavailable
  const broken = { provider: "our-free-model", models: list, dynamic: { provider: "our-free-model", models: list, ofm: { ok: false } }, allowed: base.allowed };
  assert.equal(evaluateDynamicProviderModels(broken).blocked[0].reason, "free_evidence_unavailable");
  // non-OFM dynamic provider: no free evidence source => blocked
  const other = evaluateDynamicProviderModels({ provider: "some-future-plugin", models: [{ id: "x", name: "x", description: "150B total parameters" }], dynamic: { provider: "some-future-plugin", models: [] }, allowed: allowedOf(["some-future-plugin", "x"]) });
  assert.equal(other.blocked[0].reason, "free_evidence_unavailable");
  assert.deepEqual(other.candidates, []);
});

test("evaluate: parameter evidence requires >=100B and a checkable source; description/id/table/URL recorded", () => {
  const base = { provider: "our-free-model", dynamic: dynOf({ ids: ["m1"] }), allowed: allowedOf(["our-free-model", "m1"]) };
  // unknown params
  assert.equal(evaluateDynamicProviderModels({ ...base, models: [modelRow("m1", { description: "fast model" })] }).blocked[0].reason, "params_unknown_or_lt_100b");
  // <100B
  assert.equal(evaluateDynamicProviderModels({ ...base, models: [modelRow("m1", { description: "50B total parameters" })] }).blocked[0].reason, "params_unknown_or_lt_100b");
  // id evidence
  const byId = evaluateDynamicProviderModels({ ...base, models: [modelRow("m1", { description: "", id: "org/model-120b" })], dynamic: dynOf({ ids: ["org/model-120b"] }), allowed: allowedOf(["our-free-model", "org/model-120b"]) });
  // "/" in id is excluded as aggregate/route alias; use dash form instead
  assert.equal(byId.blocked[0].reason, "no_free_price_evidence");
  const byId2 = evaluateDynamicProviderModels({ ...base, models: [modelRow("model-120b", { description: "" })], dynamic: dynOf({ ids: ["model-120b"] }), allowed: allowedOf(["our-free-model", "model-120b"]) });
  assert.equal(byId2.candidates[0].parametersB, 120);
  assert.equal(byId2.candidates[0].parametersSource, "catalog-id");
  // public evidence table (source + URL recorded)
  const table = tradeTable({ m1: { parametersB: 300, source: "openrouter-catalog-description", url: "https://openrouter.ai/org/m1" } });
  const byTable = evaluateDynamicProviderModels({ ...base, models: [modelRow("m1", { description: "" })], parameterEvidenceTable: table });
  assert.equal(byTable.candidates[0].parametersB, 300);
  assert.equal(byTable.candidates[0].parametersSource, "openrouter-catalog-description");
  assert.equal(byTable.candidates[0].parametersUrl, "https://openrouter.ai/org/m1");
  // explicit parameterEvidence override for any provider
  const explicit = evaluateDynamicProviderModels({ ...base, models: [modelRow("m1", { description: "" })], parameterEvidence: PARAM_EVIDENCE_OK("our-free-model", "m1") });
  assert.equal(explicit.candidates[0].parametersB, 150);
});

test("evaluate: gate order free -> params -> text/tools -> allowedModels -> availability; first failure wins and all blocked listed", () => {
  const dyn = dynOf({ ids: ["m1"], availability: ofmAvail({ lane: "quota" }) });
  // fails params AND not allowed: params reason wins
  const r1 = evaluateDynamicProviderModels({ provider: "our-free-model", models: [modelRow("m1", { description: "tiny" })], dynamic: dyn, allowed: allowedOf() });
  assert.equal(r1.blocked[0].reason, "params_unknown_or_lt_100b");
  // passes params, fails allowed: not_in_allowed_models
  const r2 = evaluateDynamicProviderModels({ provider: "our-free-model", models: [modelRow("m1")], dynamic: dyn, allowed: allowedOf() });
  assert.equal(r2.blocked[0].reason, "not_in_allowed_models");
  // allowed unavailable
  const r3 = evaluateDynamicProviderModels({ provider: "our-free-model", models: [modelRow("m1")], dynamic: dyn, allowed: { status: "unavailable", routes: [] } });
  assert.equal(r3.blocked[0].reason, "allowed_models_unavailable");
  // text/tools metadata
  const r4 = evaluateDynamicProviderModels({ provider: "our-free-model", models: [modelRow("m1", { inputModalities: ["image"] })], dynamic: dyn, allowed: allowedOf(["our-free-model", "m1"]) });
  assert.equal(r4.blocked[0].reason, "not_general_text_chat");
  const r5 = evaluateDynamicProviderModels({ provider: "our-free-model", models: [modelRow("m1", { tools: false })], dynamic: dyn, allowed: allowedOf(["our-free-model", "m1"]) });
  assert.equal(r5.blocked[0].reason, "tools_unsupported");
});

test("evaluate: OFM availability precheck maps lane/model states to blocked reasons on both routes", () => {
  const allowed = allowedOf(["our-free-model", "m1"], ["our-free-model-region", "m1"]);
  const cases = [
    [{ availability: ofmAvail({ lane: "quota" }) }, "free_lane_quota"],
    [{ availability: ofmAvail({ lane: "locked" }) }, "free_lane_locked"],
    [{ availability: ofmAvail({ results: { m1: "throttled" } }) }, "ofm_throttled"],
    [{ availability: ofmAvail({ manualResults: { m1: "unavailable" } }) }, "ofm_unavailable"],
    [{ availability: ofmAvail({ results: { m1: "region-blocked" } }) }, "ofm_region_blocked"],
  ];
  for (const [opts, reason] of cases) {
    for (const provider of OFM_PROVIDERS) {
      const dyn = dynOf({ provider, ids: ["m1"], ...opts });
      const r = evaluateDynamicProviderModels({ provider, models: [modelRow("m1", { provider })], dynamic: dyn, allowed });
      assert.deepEqual(r.candidates, []);
      assert.equal(r.blocked[0].reason, reason, `${provider} ${reason}`);
    }
  }
  // available/unknown/missing state passes the precheck
  for (const availability of [ofmAvail({ lane: "available" }), ofmAvail({ results: { m1: "unknown" } }), null]) {
    const dyn = dynOf({ ids: ["m1"], ...(availability ? { availability } : {}) });
    const r = evaluateDynamicProviderModels({ provider: "our-free-model", models: [modelRow("m1")], dynamic: dyn, allowed });
    assert.equal(r.candidates.length, 1);
  }
});

// ---------------------------------------------------------------------------------------------------------
// 5. Detector: dynamic fullDetect / fastCheck / verifyPinnedRoute (fake ctx.llm.stream probe)
// ---------------------------------------------------------------------------------------------------------
function fakeProbe({ failText = null, failTool = null, badRole = null, counts = { text: 0, tool: 0, role: 0 } } = {}) {
  return async ({ prompt, tools }) => {
    if (Array.isArray(tools) && tools.length) {
      counts.tool += 1;
      if (failTool) return { ok: false, status: failTool.status ?? 0, error: failTool.error ?? "provider_error" };
      return { ok: true, status: 200, toolCalls: [{ id: "t1", name: FREE_PROBE_TOOL, arguments: JSON.stringify({ ok: true }) }], elapsedMs: 5 };
    }
    if (String(prompt).includes(FREE_SMOKE_TOKEN)) {
      counts.text += 1;
      if (failText) return { ok: false, status: failText.status ?? 0, error: failText.error ?? "provider_error" };
      return { ok: true, status: 200, content: FREE_SMOKE_TOKEN, elapsedMs: 5 };
    }
    counts.role += 1;
    const role = Object.keys(FREE_ROLE_PROBES).find((r) => FREE_ROLE_PROBES[r] === prompt);
    if (badRole) return { ok: true, status: 200, content: JSON.stringify({ role: "Wrong", ok: true }), elapsedMs: 5 };
    return { ok: true, status: 200, content: JSON.stringify({ role, ok: true }), elapsedMs: 5 };
  };
}
function dynEnv({ provider = "our-free-model", ids = ["m1"], settings, availability, models = null, ofm = null } = {}) {
  const dyn = dynOf({ provider, ids, settings, availability, models });
  const providers = {
    [provider]: { cfg: { dynamic: true }, credential: "", dynamic: dyn },
  };
  return { ok: true, providers, error: null, dynamic: { status: "ok", discovered: [provider], errors: [] } };
}

test("fullDetect: dynamic candidate that passes all gates + smoke is verified; blocked models are never probed", async () => {
  const env = dynEnv({ ids: ["m1", "m2"], models: [
    modelRow("m1"),
    modelRow("m2", { description: "tiny model" }), // fails params => blocked before smoke
  ], availability: ofmAvail({ lane: "available" }) });
  const counts = { text: 0, tool: 0, role: 0 };
  const res = await fullDetect({
    providerEnv: env, allowed: allowedOf(["our-free-model", "m1"], ["our-free-model", "m2"]),
    dynamicProbe: fakeProbe({ counts }), maxCandidates: 6, maxVerified: 3,
  });
  assert.equal(res.verified.length, 1);
  assert.equal(res.verified[0].provider, "our-free-model");
  assert.equal(res.verified[0].model, "m1");
  assert.deepEqual(res.verified[0].roles, ["PM", "Review", "WH"]);
  assert.equal(res.verified[0].dynamic, true);
  assert.equal(res.verified[0].freeEvidence, OFM_FREE_EVIDENCE);
  assert.equal(res.verified[0].textOk, true);
  assert.equal(res.verified[0].toolOk, true);
  const b2 = res.blocked.find((x) => x.model === "m2");
  assert.equal(b2.reason, "params_unknown_or_lt_100b");
  assert.deepEqual(counts, { text: 1, tool: 1, role: 3 }, "only the qualified candidate is probed (5 calls)");
  assert.equal(res.providers["our-free-model"].dynamic, true);
  assert.equal(res.dynamic.status, "ok");
  assert.ok(!JSON.stringify(res).includes("sekret"));
});

test("fullDetect: not in allowedModels is blocked without any probe; stream 429 is blocked after exactly 1 probe", async () => {
  // not allowed => probe 0
  const envBlocked = dynEnv({ ids: ["m1"] });
  const counts0 = { text: 0, tool: 0, role: 0 };
  const r0 = await fullDetect({ providerEnv: envBlocked, allowed: allowedOf(), dynamicProbe: fakeProbe({ counts: counts0 }) });
  assert.equal(r0.verified.length, 0);
  assert.equal(r0.blocked.find((x) => x.model === "m1").reason, "not_in_allowed_models");
  assert.deepEqual(counts0, { text: 0, tool: 0, role: 0 });

  // allowed + precheck passes but stream returns 429 => single attempt, blocked
  const counts1 = { text: 0, tool: 0, role: 0 };
  const r1 = await fullDetect({ providerEnv: envBlocked, allowed: allowedOf(["our-free-model", "m1"]), dynamicProbe: fakeProbe({ failText: { status: 429, error: "http_429" }, counts: counts1 }) });
  assert.equal(r1.verified.length, 0);
  assert.equal(r1.blocked.find((x) => x.model === "m1").reason, "http_429");
  assert.deepEqual(counts1, { text: 1, tool: 0, role: 0 }, "429 is a single bounded attempt (no retry)");
});

test("fullDetect: precheck blocked (quota/locked/throttled/unavailable/region-blocked) never calls stream", async () => {
  const cases = [
    ofmAvail({ lane: "quota" }), ofmAvail({ lane: "locked" }),
    ofmAvail({ results: { m1: "throttled" } }), ofmAvail({ manualResults: { m1: "unavailable" } }),
    ofmAvail({ results: { m1: "region-blocked" } }),
  ];
  for (const availability of cases) {
    const counts = { text: 0, tool: 0, role: 0 };
    const env = dynEnv({ ids: ["m1"], availability });
    const r = await fullDetect({ providerEnv: env, allowed: allowedOf(["our-free-model", "m1"]), dynamicProbe: fakeProbe({ counts }) });
    assert.equal(r.verified.length, 0);
    assert.match(r.blocked.find((x) => x.model === "m1").reason, /^(free_lane_|ofm_)/);
    assert.deepEqual(counts, { text: 0, tool: 0, role: 0 }, "precheck failure => probe 0");
  }
});

test("fullDetect: missing tool call / role mismatch / timeout / missing probe => blocked, never verified", async () => {
  const env = dynEnv({ ids: ["m1"] });
  const allowed = allowedOf(["our-free-model", "m1"]);
  const toolMissing = await fullDetect({ providerEnv: env, allowed, dynamicProbe: fakeProbe({ failTool: { status: 200, error: "tool_call_missing" } }) });
  assert.equal(toolMissing.verified.length, 0);
  assert.equal(toolMissing.blocked.find((x) => x.model === "m1").reason, "tool_call_missing");
  const roleBad = await fullDetect({ providerEnv: env, allowed, dynamicProbe: fakeProbe({ badRole: true }) });
  assert.equal(roleBad.verified.length, 0);
  assert.equal(roleBad.blocked.find((x) => x.model === "m1").reason, "role_format_mismatch");
  const timeout = await fullDetect({ providerEnv: env, allowed, dynamicProbe: fakeProbe({ failText: { status: 0, error: "timeout" } }) });
  assert.equal(timeout.verified.length, 0);
  assert.equal(timeout.blocked.find((x) => x.model === "m1").reason, "timeout");
  const noProbe = await fullDetect({ providerEnv: env, allowed, dynamicProbe: null });
  assert.equal(noProbe.verified.length, 0);
  assert.equal(noProbe.blocked.find((x) => x.model === "m1").reason, "dynamic_probe_unavailable");
});

test("fullDetect: createLlmStreamProbe drives ctx.llm.stream token/tool/role probes and maps finish errors", async () => {
  const seen = [];
  const llm = {
    stream: (opts) => {
      seen.push(opts);
      return (async function* () {
        if (Array.isArray(opts.tools)) {
          yield { type: "tool-call-delta", index: 0, id: "c1", name: FREE_PROBE_TOOL, argumentsDelta: '{"ok":true}' };
          yield { type: "finish", reason: { kind: "stop" } };
        } else if (String(opts.messages?.[0]?.content?.[0]?.text ?? "").includes(FREE_SMOKE_TOKEN)) {
          yield { type: "text-delta", text: FREE_SMOKE_TOKEN };
          yield { type: "finish", reason: { kind: "stop" } };
        } else {
          const prompt = opts.messages?.[0]?.content?.[0]?.text ?? "";
          const role = Object.keys(FREE_ROLE_PROBES).find((r) => FREE_ROLE_PROBES[r] === prompt);
          yield { type: "text-delta", text: JSON.stringify({ role, ok: true }) };
          yield { type: "finish", reason: { kind: "stop" } };
        }
      })();
    },
  };
  const probe = createLlmStreamProbe(llm);
  const env = dynEnv({ ids: ["m1"] });
  const res = await fullDetect({ providerEnv: env, allowed: allowedOf(["our-free-model", "m1"]), dynamicProbe: probe });
  assert.equal(res.verified.length, 1);
  assert.equal(seen.length, 5);
  assert.ok(seen.every((o) => o.provider === "our-free-model" && o.model === "m1" && o.temperature === 0 && o.signal));

  // finish error 429 maps to http_429; aborted maps to aborted
  const errLlm = { stream: () => (async function* () { yield { type: "finish", reason: { kind: "error", failure: { status: 429, code: "rate_limit" } } }; })() };
  const p429 = await createLlmStreamProbe(errLlm)({ provider: "our-free-model", model: "m1", prompt: "x" });
  assert.equal(p429.ok, false);
  assert.equal(p429.status, 429);
  assert.equal(p429.error, "http_429");
  assert.equal(createLlmStreamProbe(null), null);
  const throwLlm = { stream: () => { throw new Error("Bearer sekret-token-12345678901234567890"); } };
  const thr = await createLlmStreamProbe(throwLlm)({ provider: "our-free-model", model: "m1", prompt: "x" });
  assert.equal(thr.ok, false);
  assert.equal(thr.error, "provider_error");
  assert.ok(!JSON.stringify(thr).includes("sekret"));
});

test("fastCheck: dynamic candidate => candidate (text probe at most once), quota => unknown with probe 0, 429 => unknown", async () => {
  const c1 = { text: 0, tool: 0, role: 0 };
  const rOk = await fastCheck({ providerEnv: dynEnv({ ids: ["m1"] }), allowed: allowedOf(["our-free-model", "m1"]), dynamicProbe: fakeProbe({ counts: c1 }) });
  assert.equal(rOk.results["our-free-model"].status, "candidate");
  assert.equal(rOk.candidates.length, 1);
  assert.equal(rOk.candidates[0].model, "m1");
  assert.deepEqual(rOk.candidates[0].probe.state, "ok");
  assert.deepEqual(c1, { text: 1, tool: 0, role: 0 }, "fast check never runs tool/role probes or grants verified");
  assert.equal(rOk.verified, undefined);

  const c2 = { text: 0, tool: 0, role: 0 };
  const rQuota = await fastCheck({ providerEnv: dynEnv({ ids: ["m1"], availability: ofmAvail({ lane: "quota" }) }), allowed: allowedOf(["our-free-model", "m1"]), dynamicProbe: fakeProbe({ counts: c2 }) });
  assert.equal(rQuota.results["our-free-model"].status, "unknown");
  assert.equal(rQuota.results["our-free-model"].reason, "free_lane_quota");
  assert.deepEqual(c2, { text: 0, tool: 0, role: 0 });
  assert.deepEqual(rQuota.results["our-free-model"].blocked, [{ model: "m1", reason: "free_lane_quota" }]);

  const c3 = { text: 0, tool: 0, role: 0 };
  const r429 = await fastCheck({ providerEnv: dynEnv({ ids: ["m1"] }), allowed: allowedOf(["our-free-model", "m1"]), dynamicProbe: fakeProbe({ failText: { status: 429, error: "http_429" }, counts: c3 }) });
  assert.equal(r429.results["our-free-model"].status, "unknown");
  assert.deepEqual(c3, { text: 1, tool: 0, role: 0 });

  const rNotAllowed = await fastCheck({ providerEnv: dynEnv({ ids: ["m1"] }), allowed: allowedOf(), dynamicProbe: fakeProbe() });
  assert.equal(rNotAllowed.results["our-free-model"].status, "negative");
  assert.deepEqual(rNotAllowed.results["our-free-model"].blocked, [{ model: "m1", reason: "not_in_allowed_models" }]);
  assert.equal(rNotAllowed.candidates.length, 0);
});

test("verifyPinnedRoute: dynamic provider uses fresh evidence + smoke and returns block reasons on failure", async () => {
  const allowed = allowedOf(["our-free-model", "m1"]);
  const okCounts = { text: 0, tool: 0, role: 0 };
  const ok = await verifyPinnedRoute({ provider: "our-free-model", model: "m1", role: "PM", providerEnv: dynEnv({ ids: ["m1"] }), allowed, dynamicProbe: fakeProbe({ counts: okCounts }) });
  assert.equal(ok.ok, true);
  assert.equal(ok.dynamic, true);
  assert.deepEqual(ok.roles, ["PM"]);
  assert.equal(ok.freeEvidence, OFM_FREE_EVIDENCE);
  assert.deepEqual(okCounts, { text: 1, tool: 1, role: 1 });

  const notAllowed = await verifyPinnedRoute({ provider: "our-free-model", model: "m1", role: "PM", providerEnv: dynEnv({ ids: ["m1"] }), allowed: allowedOf(), dynamicProbe: fakeProbe() });
  assert.equal(notAllowed.ok, false);
  assert.equal(notAllowed.reason, "not_allowed");

  const counts = { text: 0, tool: 0, role: 0 };
  const quota = await verifyPinnedRoute({ provider: "our-free-model", model: "m1", role: "PM", providerEnv: dynEnv({ ids: ["m1"], availability: ofmAvail({ lane: "quota" }) }), allowed, dynamicProbe: fakeProbe({ counts }) });
  assert.equal(quota.ok, false);
  assert.equal(quota.reason, "free_lane_quota");
  assert.deepEqual(counts, { text: 0, tool: 0, role: 0 });

  const notAdvertised = await verifyPinnedRoute({ provider: "our-free-model", model: "ghost", role: "PM", providerEnv: dynEnv({ ids: ["m1"] }), allowed: allowedOf(["our-free-model", "ghost"]), dynamicProbe: fakeProbe() });
  assert.equal(notAdvertised.ok, false);
  assert.equal(notAdvertised.reason, "not_currently_free_eligible");

  const noTool = await verifyPinnedRoute({ provider: "our-free-model", model: "m1", role: "PM", providerEnv: dynEnv({ ids: ["m1"] }), allowed, dynamicProbe: fakeProbe({ failTool: { status: 200, error: "tool_call_missing" } }) });
  assert.equal(noTool.ok, false);
  assert.equal(noTool.reason, "tool_call_missing");

  const noProbe = await verifyPinnedRoute({ provider: "our-free-model", model: "m1", role: "PM", providerEnv: dynEnv({ ids: ["m1"] }), allowed, dynamicProbe: null });
  assert.equal(noProbe.ok, false);
  assert.equal(noProbe.reason, "dynamic_probe_unavailable");
});

// ---------------------------------------------------------------------------------------------------------
// 6. appendAllowedModelsToProfile (temp profile only; never the real profile)
// ---------------------------------------------------------------------------------------------------------
function tempProfile(extra = {}) {
  const dir = tmp("profile");
  const file = path.join(dir, "cordis.patch.yml");
  const content = [
    "plugins:",
    "  some-plugin:",
    "    apiKey: sekret-profile-value-1234567890",
    "  subagent-model-selection-settings:",
    "    config:",
    "      allowedModels:",
    "        - provider: opencode-go",
    "          model: model-a",
    "        - provider: nvidia",
    "          model: nvidia/model-b",
    "      other: value",
    "  keep: true",
    "",
  ].join("\n");
  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return { file, content };
}
const proofEntry = (over = {}) => ({
  provider: "our-free-model", model: "m1", freeEvidence: OFM_FREE_EVIDENCE, parametersB: 150,
  parametersSource: "openrouter-catalog-description", parametersUrl: "https://openrouter.ai/org/m1",
  allowedModels: true, smoke: { textOk: true, toolOk: true, roles: [...REQUIRED_SMOKE_ROLES] }, verifiedAt: "2027-01-01T14:00:00.000Z", ...over,
});

test("appendAllowedModelsToProfile: qualified entry is appended with backup + hashes + mode preserved; existing lines untouched", () => {
  const { file, content } = tempProfile();
  const r = appendAllowedModelsToProfile({ profilePath: file, entries: [proofEntry()], now: () => Date.UTC(2027, 0, 1, 14, 0, 0) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.added, [{ provider: "our-free-model", model: "m1" }]);
  assert.deepEqual(r.skipped, []);
  assert.equal(r.countBefore, 2);
  assert.equal(r.countAfter, 3);
  assert.equal(r.sha256Before, sha(content));
  const after = fs.readFileSync(file, "utf8");
  assert.equal(r.sha256After, sha(after));
  assert.ok(r.backupFile && fs.existsSync(r.backupFile), "backup file exists");
  assert.equal(fs.readFileSync(r.backupFile, "utf8"), content, "backup is the pre-write content");
  assert.match(path.basename(r.backupFile), /^cordis\.patch\.yml\.bak-before-ofm-allowed-20270101-140000$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "original mode preserved on the rewritten profile");
  assert.equal(fs.statSync(r.backupFile).mode & 0o777, 0o600, "backup inherits the original mode");
  assert.ok(after.includes("apiKey: sekret-profile-value-1234567890"), "unrelated lines preserved");
  assert.ok(!JSON.stringify(r).includes("sekret"), "result never contains profile content/secrets");
  const parsed = parseAllowedModels(after);
  assert.deepEqual(parsed, [
    { provider: "opencode-go", model: "model-a" },
    { provider: "nvidia", model: "nvidia/model-b" },
    { provider: "our-free-model", model: "m1" },
  ]);
  const text = fs.readdirSync(path.dirname(file));
  assert.ok(!text.some((n) => n.includes(".tmp-ofm-")), "no temp files left behind");

  // re-running with the same entry skips it and creates no new backup
  const r2 = appendAllowedModelsToProfile({ profilePath: file, entries: [proofEntry()], now: () => Date.UTC(2027, 0, 1, 14, 0, 0) });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.added, []);
  assert.deepEqual(r2.skipped, [{ provider: "our-free-model", model: "m1" }]);
  assert.equal(r2.backupFile, null);
  assert.equal(r2.sha256After, r2.sha256Before);
});

test("appendAllowedModelsToProfile: any missing qualification proof rejects the whole batch without writing", () => {
  const cases = [
    { freeEvidence: "" },
    { parametersB: 99.9 },
    { parametersSource: "" },
    { parametersSource: "openrouter-catalog-description", parametersUrl: null },
    { allowedModels: false },
    { smoke: { textOk: true, toolOk: false, roles: ["PM", "Review", "WH"] } },
    { smoke: { textOk: true, toolOk: true, roles: ["PM"] } },
    { verifiedAt: undefined },
  ];
  for (const over of cases) {
    const { file, content } = tempProfile();
    const r = appendAllowedModelsToProfile({ profilePath: file, entries: [proofEntry(), proofEntry(over)], now: () => 1 });
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.equal(r.code, "not_qualified");
    assert.ok(Array.isArray(r.reasons) && r.reasons.length >= 1);
    assert.equal(fs.readFileSync(file, "utf8"), content, "file unchanged on rejected batch");
    assert.ok(!fs.readdirSync(path.dirname(file)).some((n) => n.includes(".bak-before-ofm-allowed-")), "no backup created on rejected batch");
  }
  assert.equal(validateQualificationProof(proofEntry()).ok, true);
  assert.equal(validateQualificationProof(null).ok, false);
});

test("appendAllowedModelsToProfile: 0 entries writes nothing; malformed/missing/multiple allowedModels sections fail closed", () => {
  const { file, content } = tempProfile();
  const r0 = appendAllowedModelsToProfile({ profilePath: file, entries: [], now: () => 1 });
  assert.equal(r0.ok, true);
  assert.deepEqual(r0.added, []);
  assert.equal(r0.backupFile, null);
  assert.equal(r0.countBefore, 2);
  assert.equal(fs.readFileSync(file, "utf8"), content);

  const missing = path.join(tmp("missing"), "cordis.patch.yml");
  fs.writeFileSync(missing, "plugins:\n  other: true\n");
  const rm = appendAllowedModelsToProfile({ profilePath: missing, entries: [proofEntry()], now: () => 1 });
  assert.equal(rm.ok, false);
  assert.equal(rm.code, "allowed_models_section_missing");
  assert.equal(fs.readFileSync(missing, "utf8"), "plugins:\n  other: true\n");

  const dup = path.join(tmp("dup"), "cordis.patch.yml");
  const dupText = "a:\n  allowedModels:\n    - provider: p\n      model: m\nb:\n  allowedModels:\n    - provider: q\n      model: n\n";
  fs.writeFileSync(dup, dupText);
  const rd = appendAllowedModelsToProfile({ profilePath: dup, entries: [proofEntry()], now: () => 1 });
  assert.equal(rd.ok, false);
  assert.equal(rd.code, "allowed_models_block_ambiguous");
  assert.equal(fs.readFileSync(dup, "utf8"), dupText);
  const unr = appendAllowedModelsToProfile({ profilePath: path.join(tmp("none"), "nope.yml"), entries: [proofEntry()], now: () => 1 });
  assert.equal(unr.ok, false);
  assert.equal(unr.code, "profile_unreadable");
});

// ---------------------------------------------------------------------------------------------------------
// 7. Controller wiring: getDynamicProviderEnv + dynamicProbe + enable/re-enable refresh (real detector)
// ---------------------------------------------------------------------------------------------------------
function fakeObserver() {
  return {
    lead: { route: { provider: "paid", model: "lead-model" }, at: 1, source: "model.current" },
    children: { PM: [], Review: [], WH: [] },
    snapshot() { return { lead: this.lead, children: { PM: [...this.children.PM], Review: [...this.children.Review], WH: [...this.children.WH] } }; },
    setAssigned() {},
  };
}
function fakeTimerFns() {
  const timers = [];
  return {
    timers,
    setIntervalFn: (fn, ms) => { const t = { fn, ms, unref() {}, cleared: false }; timers.push(t); return t; },
    clearIntervalFn: (t) => { if (t) t.cleared = true; },
  };
}

test("controller + real detector + fake ctx.llm: enable discovers dynamic provider, verifies and dispatches free; re-enable refreshes", async () => {
  const home = writeOfmHome({ ids: ["m1"] });
  let advertised = ["m1"];
  let listModelsCalls = 0;
  let probes = 0;
  const llm = {
    listProviders: () => [{ id: "our-free-model", name: "OFM" }],
    listModels: async () => { listModelsCalls += 1; return advertised.map((id) => modelRow(id)); },
  };
  const resolver = createDynamicProviderResolver({ getLlm: () => llm, dshHome: home, now: () => 1 });
  const probe = async (args) => { probes += 1; return fakeProbe()(args); };
  const store = createModelSelectionStore();
  const tf = fakeTimerFns();
  let allowed = allowedOf(["our-free-model", "m1"]);
  const ctrl = createFreePrwController({
    modelSelection: store, allowedFn: () => allowed, observer: fakeObserver(),
    now: () => 1_700_000_000_000, setIntervalFn: tf.setIntervalFn, clearIntervalFn: tf.clearIntervalFn,
    snapshotDir: null, detector: undefined,
    getProviderEnv: () => ({ ok: true, providers: {}, error: null }),
    getDynamicProviderEnv: ({ staticEnv }) => resolver.resolve(staticEnv),
    dynamicProbe: probe,
  });
  ctrl.enable("root-ofm");
  await flush(30);
  const v = ctrl.view("root-ofm");
  assert.equal(v.state, FREE_STATES.FREE_SILENT);
  assert.deepEqual(v.verifiedRoutes.map((r) => [r.provider, r.model]), [["our-free-model", "m1"]]);
  assert.deepEqual(v.verifiedRoutes[0].roles.sort(), ["PM", "Review", "WH"]);
  assert.equal(tf.timers.filter((t) => !t.cleared).length, 0, "FREE_SILENT arms no fast timer");
  const d = ctrl.resolveDispatch("root-ofm", "PM");
  assert.equal(d.ok, true);
  assert.equal(d.source, "free");
  assert.deepEqual(d.route, { provider: "our-free-model", model: "m1" });
  assert.equal(probes, 5);
  assert.equal(listModelsCalls, 1, "discovery happens on enable, not at construction");

  // The plugin later drops the model: re-enable refreshes dynamic discovery and invalidates the plan.
  advertised = [];
  ctrl.enable("root-ofm");
  await flush(30);
  const v2 = ctrl.view("root-ofm");
  assert.equal(v2.enabled, false);
  assert.equal(v2.state, FREE_STATES.OFF);
  assert.equal(v2.lastError.code, "free_no_qualified_models");
  assert.ok(listModelsCalls >= 2, "re-enable re-reads ctx.llm models");
  assert.equal(ctrl.resolveDispatch("root-ofm", "PM").source, "default", "OFF => DSH default, no stale free route");
});

test("controller: dynamic resolver failure degrades to static providerEnv with dynamic_unavailable and never throws", async () => {
  const store = createModelSelectionStore();
  const tf = fakeTimerFns();
  const seen = [];
  let dynCalls = 0;
  const detector = {
    async fullDetect(opts) {
      seen.push(opts);
      return { verified: [{ provider: "static-free", model: "p/free", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: { providers: {} }, durationMs: 5 };
    },
    async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; },
    async verifyPinnedRoute() { return { ok: true }; },
  };
  const ctrl = createFreePrwController({
    modelSelection: store, allowedFn: () => allowedOf(["static-free", "p/free"]), observer: fakeObserver(),
    now: () => 1_700_000_000_000, setIntervalFn: tf.setIntervalFn, clearIntervalFn: tf.clearIntervalFn,
    snapshotDir: null, detector,
    getProviderEnv: () => ({ ok: true, providers: { "static-free": { cfg: {}, credential: "" } }, error: null }),
    getDynamicProviderEnv: async () => { dynCalls += 1; throw new Error("llm exploded Bearer sekret"); },
    dynamicProbe: () => { throw new Error("must not be called"); },
  });
  ctrl.enable("root-deg");
  await flush(10);
  assert.equal(dynCalls, 1);
  const v = ctrl.view("root-deg");
  assert.equal(v.enabled, true);
  assert.equal(v.state, FREE_STATES.FREE_SILENT, "static verified route is unaffected by dynamic degradation");
  assert.equal(seen[0].providerEnv.dynamic.status, "dynamic_unavailable");
  assert.ok(seen[0].providerEnv.providers["static-free"], "static providerEnv preserved");
  assert.equal(typeof seen[0].dynamicProbe, "function", "dynamicProbe is passed through to the detector");
  assert.ok(!JSON.stringify(v).includes("sekret"));
  ctrl.dispose();
});

test("controller: revalidate resolves dynamic providerEnv again (refresh on explicit revalidate)", async () => {
  const store = createModelSelectionStore();
  const tf = fakeTimerFns();
  let dynCalls = 0;
  const verifyEnvs = [];
  const detector = {
    async fullDetect() { return { verified: [{ provider: "p", model: "m", roles: ["PM", "Review", "WH"] }], blocked: [], snapshots: { providers: {} }, durationMs: 1 }; },
    async fastCheck() { return { results: {}, candidates: [], anyUnknown: false }; },
    async verifyPinnedRoute(opts) { verifyEnvs.push(opts.providerEnv); return { ok: true, roles: [opts.role] }; },
  };
  const ctrl = createFreePrwController({
    modelSelection: store, allowedFn: () => allowedOf(["p", "m"]), observer: fakeObserver(),
    now: () => 1_700_000_000_000, setIntervalFn: tf.setIntervalFn, clearIntervalFn: tf.clearIntervalFn,
    snapshotDir: null, detector,
    getProviderEnv: () => ({ ok: true, providers: {}, error: null }),
    getDynamicProviderEnv: async () => { dynCalls += 1; return { ok: true, providers: {}, error: null, dynamic: { status: "ok", discovered: ["our-free-model"], seq: dynCalls, errors: [] } }; },
    dynamicProbe: async () => ({ ok: false, status: 0, error: "dynamic_probe_unavailable" }),
  });
  ctrl.enable("root-reval");
  await flush(10);
  assert.equal(dynCalls, 1);
  const r = ctrl.revalidate("root-reval", { role: "PM" });
  assert.equal(r.ok, true);
  await flush(20);
  assert.equal(dynCalls, 2, "explicit revalidate re-resolves the dynamic provider env");
  assert.equal(verifyEnvs.at(-1).dynamic.seq, 2);
  ctrl.dispose();
});

// ---------------------------------------------------------------------------------------------------------
// 8. Real machine OFM data (read-only; skipped if absent). No real stream is ever called.
// ---------------------------------------------------------------------------------------------------------
test("real fnOS OFM public data: read-only evaluation yields 0 OFM verified, never writes profile, never calls real stream", async (t) => {
  const dshHome = process.env.DSH_HOME || "/home/agent/dsh-live/home";
  const ofmDir = path.join(dshHome, "our-free-model");
  if (!fs.existsSync(path.join(ofmDir, "catalog.json"))) { t.skip("no local OFM catalog at " + ofmDir); return; }
  const profilePath = path.join(dshHome, "profiles", process.env.DSH_PROFILE || "fnos", "cordis.patch.yml");
  const beforeProfile = fs.existsSync(profilePath) ? sha(fs.readFileSync(profilePath, "utf8")) : null;

  const pub = readOfmPublicData({ dshHome });
  assert.equal(pub.ok, true, "OFM catalog/settings readable");
  assert.ok(pub.catalog.ids.length >= 1);
  assert.ok(!JSON.stringify(pub).includes("gatewayKeys"));

  // listModels equivalent derived from catalog membership (catalog ids are the free-lane rows).
  const fakeLlm = {
    listProviders: () => OFM_PROVIDERS.map((id) => ({ id, name: id })),
    listModels: async (provider) => pub.catalog.ids.map((id) => ({ provider, id, name: id, description: "", inputModalities: ["text"] })),
    stream: () => { throw new Error("real stream must never be called by this test"); },
  };
  const resolver = createDynamicProviderResolver({ llm: fakeLlm, dshHome, now: () => 1 });
  const penv = await resolver.resolve({ ok: true, providers: {}, error: null });
  const allowedRoutes = fs.existsSync(profilePath) ? parseAllowedModels(fs.readFileSync(profilePath, "utf8")) : [];
  const allowed = { status: "ok", routes: allowedRoutes };
  const ofmAllowed = allowedRoutes.filter((r) => OFM_PROVIDERS.includes(r.provider));

  let calls = 0;
  const res = await fullDetect({ providerEnv: penv, allowed, dynamicProbe: async () => { calls += 1; return { ok: false, status: 0, error: "dynamic_probe_unavailable" }; } });

  // Any state: no OFM route is verified by this read-only evaluation.
  assert.equal(res.verified.filter((v) => OFM_PROVIDERS.includes(v.provider)).length, 0);

  const blockedByModel = new Map(res.blocked.filter((b) => b.model).map((b) => [`${b.provider}|${b.model}`, b.reason]));
  const evidenceModels = new Set(["mimo-v2.6-flash-free", "nemotron-3.5-super-vl-free"]);
  for (const id of pub.catalog.ids) {
    for (const provider of OFM_PROVIDERS) {
      const allowedHit = ofmAllowed.some((r) => r.provider === provider && r.model === id);
      if (!evidenceModels.has(id)) {
        assert.equal(blockedByModel.get(`${provider}|${id}`), "params_unknown_or_lt_100b", `${provider}/${id} lacks parameter evidence`);
      } else if (!allowedHit) {
        assert.equal(blockedByModel.get(`${provider}|${id}`), "not_in_allowed_models", `${provider}/${id} is not in allowedModels`);
      }
    }
  }
  if (ofmAllowed.length === 0) {
    assert.equal(calls, 0, "no OFM model is in allowedModels => zero smoke probes");
    for (const id of evidenceModels) {
      assert.equal(blockedByModel.get(`our-free-model|${id}`), "not_in_allowed_models");
    }
  }
  if (pub.availability.laneState === "quota" && ofmAllowed.length > 0) {
    assert.equal(calls, 0, "quota precheck blocks before any stream probe");
  }

  const afterProfile = fs.existsSync(profilePath) ? sha(fs.readFileSync(profilePath, "utf8")) : null;
  assert.equal(afterProfile, beforeProfile, "the real profile must not be modified by evaluation");
  if (process.env.PRW_OFM_REAL_REPORT === "1") {
    console.log(JSON.stringify({ catalog: pub.catalog.ids, laneState: pub.availability.laneState, ofmAllowed, blocked: [...blockedByModel.entries()] }, null, 2));
  }
});
