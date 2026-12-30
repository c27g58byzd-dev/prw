// Test-only driver plugin for isolated DSH spikes/QA. Never installed in the real profile.
// Reads a JSON scenario from PRW_SPIKE_DRIVER and writes evidence JSON to PRW_SPIKE_OUT.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

export const name = "prw-spike-driver";
export const inject = ["agents", "agentPresets", "subagents", "tools"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => b?.type === "text" ? b.text : `[${b?.type}]`).join("\n");
  return JSON.stringify(content ?? null);
}

function summarizeMessage(message) {
  if (!message) return null;
  return {
    id: message.id ?? null,
    role: message.role ?? null,
    sourceKind: message.source?.kind ?? null,
    text: textOf(message.content).slice(0, 1200),
    fullLength: textOf(message.content).length,
  };
}

export function apply(ctx) {
  const scenarioPath = process.env.PRW_SPIKE_DRIVER;
  const outPath = process.env.PRW_SPIKE_OUT;
  if (!scenarioPath || !outPath) return; // inert unless explicitly driven by an isolated run
  let scenario;
  try { scenario = JSON.parse(fs.readFileSync(scenarioPath, "utf8")); } catch (error) { scenario = { mode: "invalid", error: String(error) }; }
  const timeline = [];
  let seq = 0;
  const push = (type, data) => {
    seq += 1;
    timeline.push({ seq, at: now(), t: Date.now(), type, ...data });
  };
  let finished = false;
  const finish = (payload, code = 0) => {
    if (finished) return;
    finished = true;
    const evidence = { mode: scenario.mode, scenario, startedAt: scenario.startedAt ?? null, at: now(), timeline, ...payload };
    try {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2));
    } catch (error) {
      try { fs.writeFileSync(`${outPath}.write-error.txt`, String(error?.stack ?? error)); } catch { /* ignore */ }
      code = code || 1;
    }
    try { ctx.get("loader")?.logger?.info?.(`prw-spike-driver finished mode=${scenario.mode} code=${code}`); } catch { /* ignore */ }
    setTimeout(() => { try { process.exit(code); } catch { /* ignore */ } }, 100);
  };

  // ---- observation listeners (registered before any agent is created) ----
  const describeAgent = (agent) => {
    let header = null;
    try {
      const h = agent.session.header;
      header = { id: h.id, origin: h.origin ?? null, parentSession: h.parentSession ?? null, agentPreset: h.agentPreset ?? null, cwd: h.cwd ?? null, delegationDepth: h.delegationDepth ?? null };
    } catch { /* ignore */ }
    let composed = null;
    try { composed = ctx.agentPresets.composedPreset(agent.ctx) ?? null; } catch { /* ignore */ }
    let toolNames = [];
    try { toolNames = ctx.tools.getAll(agent).map((d) => d.name); } catch (error) { toolNames = [`<getAll failed: ${String(error?.message ?? error).slice(0, 120)}>`]; }
    return { id: agent.id, status: agent.status, header, composed, toolNames };
  };
  ctx.on("agent/created", ({ agent, source }) => { push("agent/created", { source, agent: describeAgent(agent) }); });
  ctx.on("agent/disposed", ({ agent }) => { push("agent/disposed", { agentId: agent.id }); });
  ctx.on("agent/status", ({ agent, status }) => { push("agent/status", { agentId: agent.id, status }); });
  // Observation only (used by the R1 timeout tests): the agent loop dispatches agent/error with the real
  // agent injected; record the preset header + error class so evidence shows a real timeout event fired.
  ctx.on("agent/error", ({ agent, error }) => {
    const header = agent?.session?.header ?? {};
    push("agent/error", {
      agentId: agent?.id ?? null,
      preset: header.agentPreset ?? null,
      origin: header.origin ?? null,
      message: String(error?.message ?? error ?? "").slice(0, 600),
      code: error?.code ?? null,
      name: error?.name ?? null,
    });
  });
  ctx.on("agent/inbox/inserted", ({ agent, message }) => { push("agent/inbox/inserted", { agentId: agent.id, message: summarizeMessage(message) }); });
  ctx.on("agent/inbox/claimed", ({ agent, message, turn }) => { push("agent/inbox/claimed", { agentId: agent.id, turn, messageId: message?.id ?? null }); });
  ctx.on("agent/inbox/discarded", ({ agent, message }) => { push("agent/inbox/discarded", { agentId: agent.id, messageId: message?.id ?? null }); });
  ctx.on("subagent/start", (info) => { push("subagent/start", { info: { runId: info.runId, provider: info.provider, parentSessionId: info.parentSessionId, id: info.id, local: info.local } }); });
  ctx.on("subagent/end", (info) => { push("subagent/end", { info: { runId: info.runId, provider: info.provider, parentSessionId: info.parentSessionId, id: info.id, local: info.local, stopReason: info.stopReason ?? null } }); });
  ctx.on("tools/change", () => { push("tools/change", {}); });
  ctx.on("session/event", (session, event) => {
    if (event && (event.type === "subagent/catalog" || event.type === "subagent/descriptor" || event.type === "agent-preset/selected" || event.type === "turn/end" || event.type === "tool/call" || event.type === "tool/result")) {
      push("session/event", { sessionId: session?.id ?? session?.header?.id ?? null, eventType: event.type, data: event.type === "subagent/catalog" ? event.data : undefined });
    }
  });

  const waitReady = async () => {
    try { await ctx.get("loader")?.await?.(); } catch { /* ignore */ }
    await sleep(150);
  };

  const settleRoot = async (root, { limitMs = 120000 } = {}) => {
    const started = Date.now();
    let stable = 0;
    while (Date.now() - started < limitMs) {
      await root.whenIdle();
      if (root.status === "idle") {
        let joined = false;
        try { joined = await ctx.subagents.waitForTreeWork(root); } catch { joined = false; }
        if (!joined) {
          await sleep(200);
          let joinedAgain = false;
          try { joinedAgain = await ctx.subagents.waitForTreeWork(root); } catch { joinedAgain = false; }
          if (!joinedAgain && root.status === "idle") { stable += 1; if (stable >= 2) return true; continue; }
        } else stable = 0;
      } else stable = 0;
      await sleep(100);
    }
    return false;
  };

  const collectLive = () => {
    try { return ctx.agents.list().map((a) => describeAgent(a)); } catch (error) { return [{ error: String(error?.message ?? error) }]; }
  };
  const collectDescendants = async (rootId) => {
    try { return await ctx.subagents.listDescendants(rootId, AbortSignal.timeout(5000)); } catch (error) { return [{ error: String(error?.message ?? error) }]; }
  };
  const readRoleState = () => {
    try {
      const mod = globalThis.__prwRoleRuntimeDebug;
      return mod ? mod.snapshot() : null;
    } catch { return null; }
  };

  const run = async () => {
    await waitReady();
    const presets = ctx.agentPresets;
    const roster = [];
    try {
      for (const p of await presets.list()) roster.push(p);
    } catch (error) { push("roster-error", { error: String(error?.stack ?? error) }); }
    let inventory = null;
    try { inventory = typeof presets.compositionInventory === "function" ? await presets.compositionInventory() : null; } catch (error) { inventory = { error: String(error?.message ?? error) }; }
    const baseEvidence = { roster, inventory };

    if (scenario.mode === "roster") {
      const resumed = [];
      for (const id of scenario.resumeSessions ?? []) {
        let entry = { id, ok: false };
        try {
          const recorded = await (async () => {
            const all = await presets.list();
            return all.map((p) => p.id);
          })();
          const handle = await ctx.agents.resume({ resumeSessionId: id, setup: async (agentCtx) => { await presets.mount(agentCtx, scenario.resumePreset ?? "prw-lead"); } });
          entry.ok = true;
          entry.agent = describeAgent(handle.agent);
          entry.recorded = recorded;
          await handle.dispose().catch(() => undefined);
        } catch (error) { entry.error = String(error?.message ?? error).slice(0, 800); entry.code = error?.code ?? null; }
        resumed.push(entry);
      }
      finish({ ...baseEvidence, resumed });
      return;
    }

    if (scenario.mode === "run" || scenario.mode === "cold-child") {
      const sessionId = scenario.sessionId ?? `session-${randomUUID()}`;
      const mountId = scenario.preset ?? "prw-lead";
      let handle;
      if (scenario.mode === "cold-child") {
        handle = await ctx.agents.resume({
          resumeSessionId: sessionId,
          setup: async (agentCtx) => { await presets.mount(agentCtx, mountId); },
        });
        push("root-resumed", { agent: describeAgent(handle.agent) });
      } else {
        let defaultModel = null;
        try { defaultModel = ctx.get("agentDefaultModel")?.currentSelection?.() ?? ctx.agentDefaultModel?.currentSelection?.() ?? null; } catch { defaultModel = null; }
        const createOptions = {
          sessionId,
          meta: { cwd: scenario.cwd ?? process.cwd(), agentPreset: mountId },
          setup: async (agentCtx) => { await presets.mount(agentCtx, mountId); },
        };
        if (defaultModel) createOptions.agentOptions = { ...defaultModel };
        handle = await ctx.agents.create(createOptions);
        push("root-model-options", { defaultModel });
        push("root-created", { agent: describeAgent(handle.agent) });
        try { await presets.select(handle.agent, mountId); } catch (error) { push("preset-select-error", { error: String(error?.message ?? error) }); }
      }
      const root = handle.agent;
      // QA-only P2 free-PRW setup: swap the shared in-memory controller/store/observer BEFORE any delegation.
      if (scenario.freeTest && scenario.mode === "run") {
        try {
          const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../..");
          const imp = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
          const [{ createFreePrwController, setSharedFreePrw }, { installRouteObserver }, { resetSharedModelSelection, getSharedModelSelection }, { roleOfAgent }, { createPaidFallbackStore }] = await Promise.all([
            imp("lib/prw-free-prw.mjs"), imp("lib/prw-route-observer.mjs"), imp("lib/prw-model-selection.mjs"), imp("lib/prw-role-runtime.mjs"), imp("lib/prw-paid-fallback.mjs"),
          ]);
          resetSharedModelSelection();
          const store = getSharedModelSelection();
          const ft = scenario.freeTest;
          for (const [role, pin] of Object.entries(ft.pins ?? {})) store.setPin(root.id, role, pin);
          const observations = [];
          const obs = installRouteObserver(ctx, { roleOf: roleOfAgent, onObservation: (i, prev) => observations.push({ agentId: i.agentId, role: i.role, route: i.route, source: i.source, at: i.at, step: i.step ?? null, assigned: i.assigned ?? null, prevRoute: prev?.route ?? null }) });
          const allowed = { status: "ok", routes: ft.allowed ?? [] };
          const verified = ft.verified ?? [];
          // Isolated paid fallback (only when scenario opts in): file lives under this run's isolated DSH_HOME.
          let paidFallback = null;
          if (ft.paidFallback) {
            const isoHome = String(process.env.DSH_HOME ?? "").trim();
            if (isoHome) paidFallback = createPaidFallbackStore({ file: path.join(isoHome, "prw", "paid-fallback.json"), getCurrentRoute: () => ft.paidFallback });
          }
          const detector = ft.blockFull
            ? { fullDetect: () => new Promise(() => {}), fastCheck: async () => ({ results: {}, candidates: [], anyUnknown: false }), verifyPinnedRoute: async () => ({ ok: false, reason: "blocked_full_test" }) }
            : {
                fullDetect: async () => ({ verified, blocked: [], snapshots: {}, durationMs: 1 }),
                fastCheck: async () => ({ results: {}, candidates: [], anyUnknown: false }),
                verifyPinnedRoute: async (o) => { const ok = verified.some(v => v.provider === o.provider && v.model === o.model && (v.roles ?? []).includes(o.role)); return { ok, roles: ok ? [o.role] : [], reason: ok ? null : "not_currently_free_eligible" }; },
              };
          const ctrl = createFreePrwController({ modelSelection: store, allowedFn: () => allowed, observer: obs, paidFallback, now: () => Date.now(), setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {}, detector, snapshotDir: null });
          if (ft.mode === "free" || ft.mode === "blocked") {
            ctrl.enable(root.id);
            if (ft.mode === "free") for (let i = 0; i < 200 && ctrl.view(root.id).state === "DETECTING_FULL"; i++) await sleep(5);
          }
          setSharedFreePrw(ctrl);
          push("free-test-ready", { state: ctrl.view(root.id).state, pins: ft.pins ?? {}, verified, allowed: ft.allowed ?? [] });
          globalThis.__prwFreeTestEvidence = () => ({ view: ctrl.view(root.id), observer: obs.snapshot(root.id), observations });
        } catch (error) { push("free-test-error", { error: String(error?.stack ?? error).slice(0, 1500) }); }
      }
      if (scenario.mode === "cold-child") {
        const targets = Array.isArray(scenario.messages) ? scenario.messages : [{ childId: scenario.childId, text: scenario.message ?? "COLD-MSG" }];
        for (const target of targets) {
          try {
            const messageId = await ctx.subagents.sendMessage(root, target.childId, [{ type: "text", text: target.text }], { signal: AbortSignal.timeout(scenario.sendTimeoutMs ?? 120000) });
            push("send-message-accepted", { childId: target.childId, messageId });
          } catch (error) { push("send-message-error", { childId: target.childId, error: String(error?.message ?? error), code: error?.code ?? null }); }
        }
      } else {
        root.followup({ id: randomUUID(), role: "user", source: { kind: "user" }, content: [{ type: "text", text: scenario.task ?? "SPIKE TASK" }] });
        push("root-followup", { text: scenario.task ?? "SPIKE TASK" });
      }
      const settled = await settleRoot(root, { limitMs: scenario.timeoutMs ?? 120000 });
      await sleep(scenario.settleDelayMs ?? 400);
      // Optional isolation control: an unrelated, preset-free Agent in the same process must stay untouched.
      let plain = null;
      if (scenario.plainTask) {
        try {
          const plainId = `session-${randomUUID()}`;
          let plainModel = null;
          try { plainModel = ctx.get("agentDefaultModel")?.currentSelection?.() ?? null; } catch { plainModel = null; }
          const plainOptions = { sessionId: plainId, meta: { cwd: scenario.cwd ?? process.cwd() } };
          if (plainModel) plainOptions.agentOptions = { ...plainModel };
          const plainHandle = await ctx.agents.create(plainOptions);
          plainHandle.agent.followup({ id: randomUUID(), role: "user", source: { kind: "user" }, content: [{ type: "text", text: scenario.plainTask }] });
          await settleRoot(plainHandle.agent, { limitMs: 60000 });
          plain = { id: plainId, describe: describeAgent(plainHandle.agent) };
          await plainHandle.dispose().catch(() => undefined);
        } catch (error) { plain = { error: String(error?.message ?? error).slice(0, 800) }; }
        push("plain-agent", plain);
      }
      // Read the root transcript tail from the durable session log.
      let rootTail = [];
      try {
        const events = await root.session.readEvents(0, root.session.seq);
        rootTail = events.filter((e) => ["turn/end", "assistant/message", "tool/result", "tool/call", "user/message"].includes(e.type)).slice(-40).map((e) => ({ seq: e.seq, type: e.type, data: e.type === "assistant/message" ? { text: textOf(e.data?.message?.content ?? e.data?.content) } : e.type === "user/message" ? { text: textOf(e.data?.message?.content ?? e.data?.content).slice(0, 500), sourceKind: e.data?.message?.source?.kind ?? null } : e.type === "tool/call" ? { name: e.data?.name, args: JSON.stringify(e.data?.arguments ?? e.data?.args ?? null).slice(0, 500) } : e.type === "tool/result" ? { text: textOf(e.data?.message?.content ?? e.data?.content ?? e.data).slice(0, 800) } : e.data }));
      } catch (error) { rootTail = [{ error: String(error?.message ?? error) }]; }
      const liveBeforeDispose = collectLive();
      const descendants = await collectDescendants(root.id);
      let disposed = false;
      try { await handle.dispose(); disposed = true; } catch (error) { push("root-dispose-error", { error: String(error?.message ?? error) }); }
      finish({ ...baseEvidence, sessionId, settled, descendants, liveBeforeDispose, liveAfterDispose: collectLive(), rootTail, disposed, plain, roleState: readRoleState(), freeTest: (() => { try { return globalThis.__prwFreeTestEvidence?.() ?? null; } catch (error) { return { error: String(error?.message ?? error) }; } })() });
      return;
    }

    if (scenario.mode === "resume-root") {
      let entry = { ok: false };
      try {
        const handle = await ctx.agents.resume({ resumeSessionId: scenario.sessionId, setup: async (agentCtx) => { await presets.mount(agentCtx, scenario.preset ?? "prw-lead"); } });
        entry.ok = true;
        entry.agent = describeAgent(handle.agent);
        const root = handle.agent;
        if (scenario.task) {
          root.followup({ id: randomUUID(), role: "user", source: { kind: "user" }, content: [{ type: "text", text: scenario.task }] });
          entry.settled = await settleRoot(root, { limitMs: scenario.timeoutMs ?? 60000 });
          await sleep(300);
        }
        await handle.dispose().catch(() => undefined);
      } catch (error) { entry.error = String(error?.message ?? error).slice(0, 900); entry.code = error?.code ?? null; entry.stack = String(error?.stack ?? "").split("\n").slice(0, 6).join("\n"); }
      finish({ ...baseEvidence, resume: entry });
      return;
    }

    finish({ ...baseEvidence, error: `unknown driver mode: ${scenario.mode}` }, 1);
  };

  run().catch((error) => finish({ error: String(error?.stack ?? error) }, 1));
}
