// Real/effective model-route observation for PRW (P2).
// Subscribes to DSH `agent/pre-step` (waterfall; payload.modelSelection is the captured step selection),
// `agent/created` and `agent/disposed`. Zero network, zero timers; registration alone never scans or probes.
const ROLE_MAP = { pm: "PM", review: "Review", wh: "WH" };

function currentRoute(agent) {
  try {
    const cur = agent?.model?.current?.();
    if (cur && typeof cur.provider === "string" && typeof cur.model === "string" && cur.provider && cur.model) return { provider: cur.provider, model: cur.model };
  } catch { /* ignore */ }
  return null;
}

export function installRouteObserver(ctx, { roleOf, onObservation, onCreated, onDisposed, logger = null, now = () => Date.now() } = {}) {
  const agents = new Map(); // agentId -> info
  const byRoot = new Map(); // rootId -> { leadId, leadAgent }
  function rootIdOf(agent) {
    try {
      if (typeof ctx?.subagents?.rootOf === "function") {
        const r = ctx.subagents.rootOf(agent);
        if (r && typeof r.id === "string" && r.id) return r.id;
      }
    } catch { /* ignore */ }
    try {
      const reg = ctx?.get?.("agents");
      let cur = agent; let guard = 0;
      while (cur && guard++ < 16) {
        const parent = cur.parentSession ? reg?.get?.(cur.parentSession) : null;
        if (!parent) return cur.id ?? null;
        cur = parent;
      }
      return cur?.id ?? null;
    } catch { return agent?.id ?? null; }
  }
  function roleOfAgentSafe(agent) {
    try { const r = roleOf ? roleOf(agent) : null; return ROLE_MAP[r] ?? null; } catch { return null; }
  }
  function record(agent, route, source, extra = {}) {
    if (!agent?.id || !route) return null;
    const rootId = rootIdOf(agent);
    const role = roleOfAgentSafe(agent);
    const prev = agents.get(agent.id) ?? {};
    const info = { ...prev, agentId: agent.id, rootId, role, agent, route: { provider: route.provider, model: route.model }, source, at: now(), ...(extra.step !== undefined ? { step: extra.step } : {}) };
    agents.set(agent.id, info);
    try { onObservation?.(info, prev); } catch { /* observer must never break a step */ }
    return info;
  }
  function onCreatedSafe(payload) {
    try {
      const agent = payload?.agent; if (!agent?.id) return;
      const rootId = rootIdOf(agent);
      const isRoot = agent.id === rootId;
      const role = roleOfAgentSafe(agent);
      if (isRoot) {
        let rec = byRoot.get(rootId); if (!rec) { rec = { leadId: agent.id, leadAgent: agent, leadRoute: null, leadAt: null }; byRoot.set(rootId, rec); }
        else { rec.leadAgent = agent; rec.leadId = agent.id; }
      }
      const route = currentRoute(agent);
      if (route) {
        record(agent, route, "model.current", { created: true });
        if (isRoot) { const rec = byRoot.get(rootId); if (rec) { rec.leadRoute = route; rec.leadAt = now(); } }
      } else if (!isRoot) {
        const info = { agentId: agent.id, rootId, role, agent, route: null, source: null, at: now() };
        agents.set(agent.id, info);
        try { onCreated?.(info); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
  }
  const offs = [];
  try {
    offs.push(ctx.on("agent/created", onCreatedSafe));
    offs.push(ctx.on("agent/disposed", (payload) => {
      try {
        const a = payload?.agent; if (!a?.id) return;
        const info = agents.get(a.id); agents.delete(a.id);
        const rec = byRoot.get(info?.rootId ?? rootIdOf(a));
        if (rec && rec.leadId === a.id) { rec.leadAgent = null; }
        try { if (info) onDisposed?.(info); } catch { /* ignore */ }
      } catch { /* ignore */ }
    }));
    offs.push(ctx.on("agent/pre-step", (payload, next) => {
      try {
        const agent = payload?.agent;
        const sel = payload?.modelSelection;
        if (agent?.id && sel && typeof sel.provider === "string" && typeof sel.model === "string" && sel.provider && sel.model) {
          const info = record(agent, { provider: sel.provider, model: sel.model }, "pre-step", { step: payload.step });
          const rootId = info?.rootId;
          if (rootId && agent.id === rootId) { const rec = byRoot.get(rootId); if (rec) { rec.leadRoute = info.route; rec.leadAt = info.at; } }
        }
      } catch { /* ignore */ }
      return typeof next === "function" ? next() : undefined;
    }));
  } catch (e) { try { logger?.warn?.(`[prw-route-observer] install failed: ${e?.message ?? e}`); } catch { /* ignore */ } }

  function snapshot(rootId) {
    const rec = byRoot.get(rootId);
    let leadRoute = rec?.leadRoute ?? null, leadAt = rec?.leadAt ?? null, leadSource = leadRoute ? "model.current" : null;
    if (rec?.leadAgent) { const cur = currentRoute(rec.leadAgent); if (cur) { leadRoute = cur; leadSource = "model.current"; } }
    if (rec?.leadId) {
      const li = agents.get(rec.leadId);
      if (li?.route && li.source === "pre-step") { leadRoute = li.route; leadAt = li.at; leadSource = li.source; }
    }
    const children = { PM: [], Review: [], WH: [] };
    for (const info of agents.values()) {
      if (info.rootId !== rootId || info.agentId === rec?.leadId) continue;
      if (!info.role || !children[info.role]) continue;
      let route = info.route;
      let source = info.source;
      if (info.agent) { const cur = currentRoute(info.agent); if (cur && source !== "pre-step") { route = cur; source = "model.current"; } }
      children[info.role].push({ agentId: info.agentId, route: route ? { ...route } : null, source, at: info.at, step: info.step ?? null, assigned: info.assigned ?? null });
    }
    return { lead: { route: leadRoute ? { ...leadRoute } : null, at: leadAt, source: leadSource }, children };
  }

  function liveAgents(rootId) { return [...agents.values()].filter(i => i.rootId === rootId); }
  function setAssigned(childId, assigned) {
    const info = agents.get(childId);
    if (info) info.assigned = assigned ? { provider: assigned.provider, model: assigned.model, source: assigned.source ?? null } : null;
    else if (assigned?.rootId) agents.set(childId, { agentId: childId, rootId: assigned.rootId, role: assigned.role ?? null, agent: null, route: null, source: null, at: now(), assigned: { provider: assigned.provider, model: assigned.model, source: assigned.source ?? null } });
  }
  function leadRoute(rootId) { return snapshot(rootId).lead; }
  return { snapshot, liveAgents, setAssigned, leadRoute, dispose() { for (const off of offs) { try { if (typeof off === "function") off(); } catch { /* ignore */ } } offs.length = 0; agents.clear(); byRoot.clear(); } };
}
