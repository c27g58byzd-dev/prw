// Daily-mode isolated QA harness: boots the REAL production dsh-prw bundle in an isolated DSH_HOME
// with a local deterministic mock LLM. Evidence lands in this task's work/evidence/isolated/<case>/.
// Never touches the real ~/.dsh profile: makeIsolatedHome creates a fresh home under the case dir.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  startMockLlm, makeIsolatedHome, mockProviderOverlay, runDsh, DRIVER, ENV_OVERLAY, REPO_DIR, TASK_DIR,
} from "../../prw-single-entry/lifecycle/harness/qa.mjs";

export { startMockLlm, TASK_DIR, REPO_DIR };
export const WORK_ROOT = path.resolve(TASK_DIR, ".."); // <task>/work
export const TASK_EVIDENCE = path.resolve(TASK_DIR, "..", "..", "evidence"); // <task>/evidence
export const ISOLATED_ROOT = process.env.PRW_DAILY_EVIDENCE_DIR || path.join(WORK_ROOT, "evidence", "isolated");

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function defaultAgentsFile() {
  return process.env.PRW_DAILY_AGENTS_FILE || path.join(TASK_EVIDENCE, "AGENTS.after.md");
}

const OFFICE_OVERLAY = [
  "# Test-only host capabilities mirroring the real desktop web-app composition (never in the plugin patch).",
  "- insert:",
  "    - id: daily-qa-office-kit",
  "      name: '@deepseek-ai/dsh-office-kit'",
  "    - id: daily-qa-skill-office",
  "      name: '@deepseek-ai/dsh-skill-office'",
  "      config:",
  "        pythonEnvironment: user",
  "",
].join("\n");

/**
 * Boot the production bundle for one isolated case.
 * @param {object} opts
 * @param {string} opts.caseName unique directory name under work/evidence/isolated
 * @param {object} opts.scenario driver scenario (mode/preset/task/cwd/...); startedAt added here
 * @param {Function} opts.script deterministic mock LLM decision function
 * @param {object} [opts.retryPolicy] provider retryPolicy (e.g. { mode: "normal", maxRetries: 0 })
 * @param {boolean} [opts.officeOverlay] add test-only office-kit + skill-office host rows
 * @param {string} [opts.agentsFile] real modified AGENTS.md to seed as the isolated $DSH_HOME/AGENTS.md
 * @param {number} [opts.timeoutMs]
 * @param {object} [opts.env] extra child env (never credentials)
 */
export async function bootDaily({ caseName, scenario, script, retryPolicy, officeOverlay = false, agentsFile, timeoutMs = 200000, env = {} }) {
  const base = path.join(ISOLATED_ROOT, caseName);
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(path.join(base, "cwd"), { recursive: true });
  const mock = await startMockLlm({ script: script ?? (() => ({ content: "OK" })) });
  const iso = makeIsolatedHome(caseName, {
    homeRoot: base,
    extraBundles: ["@local/prw-spike-driver", "dsh-prw"],
    links: { "@local/prw-spike-driver": DRIVER },
    pluginDir: REPO_DIR,
  });
  const seedFile = agentsFile || defaultAgentsFile();
  if (!fs.existsSync(seedFile)) throw new Error(`AGENTS seed missing: ${seedFile} (real readback evidence/AGENTS.after.md must exist before the model-isolation run)`);
  fs.copyFileSync(seedFile, path.join(iso.home, "AGENTS.md"));
  // Consent gate (v2): isolated test homes pre-accept the current terms so pre-existing PRW
  // auto-resume / daily isolation tests exercise post-consent behaviour. Never touches the real ~/.dsh.
  try {
    const terms = await import("../../../../lib/prw-terms.mjs");
    fs.mkdirSync(path.join(iso.home, "prw"), { recursive: true });
    fs.writeFileSync(path.join(iso.home, "prw", "consent.json"), JSON.stringify({ version: terms.TERMS_VERSION, hash: terms.TERMS_HASH, acceptedAt: new Date().toISOString() }), "utf8");
    // Isolated QA homes must never reach the real GitHub API: auto-upload is explicitly OFF here
    // (events still write local drafts under the isolated cwd only). Tests of the uploader inject fetch/token.
    fs.writeFileSync(path.join(iso.home, "prw", "auto-feedback.json"), JSON.stringify({ schemaVersion: 1, enabled: false, records: {}, attemptTimes: [] }), "utf8");
  } catch { /* terms module unavailable: leave unconsented (tests then observe the consent gate) */ }
  const agentsSeed = { file: seedFile, sha256: sha256File(seedFile), equalsTaskAfter: path.resolve(seedFile) === path.resolve(TASK_EVIDENCE, "AGENTS.after.md") };

  const providerOverlay = path.join(base, "mock-provider.yml");
  fs.writeFileSync(providerOverlay, mockProviderOverlay({ baseURL: mock.url, retryPolicy }));
  const patches = ["--patch", ENV_OVERLAY, "--patch", providerOverlay];
  const runtimeConfig = path.join(base, "qa-runtime-config.yml");
  fs.writeFileSync(runtimeConfig, ["- id: dsh-prw", "  name: dsh-prw", "  config:", "    roleDebug: true", ""].join("\n"));
  patches.push("--patch", runtimeConfig);
  if (officeOverlay) {
    const office = path.join(base, "qa-office-overlay.yml");
    fs.writeFileSync(office, OFFICE_OVERLAY);
    patches.push("--patch", office);
  }
  const scenarioPath = path.join(base, "scenario.json");
  const fullScenario = { ...scenario, cwd: scenario.cwd || path.join(base, "cwd"), startedAt: new Date().toISOString() };
  fs.writeFileSync(scenarioPath, JSON.stringify(fullScenario, null, 2));
  const outPath = path.join(base, "evidence.json");
  fs.rmSync(outPath, { force: true });
  const result = await runDsh({
    home: iso.home,
    args: patches,
    timeoutMs,
    extraEnv: { PRW_SPIKE_DRIVER: scenarioPath, PRW_SPIKE_OUT: outPath, ...env },
  });
  let evidence = null;
  try { evidence = JSON.parse(fs.readFileSync(outPath, "utf8")); } catch { evidence = null; }
  const views = mock.requests.map((_, i) => mock.view(i));
  const meta = {
    caseName, at: new Date().toISOString(), base, home: iso.home, scenario: fullScenario,
    exit: { code: result.code, timedOut: result.timedOut === true }, stderrTail: result.stderr.slice(-3000),
    stdoutTail: result.stdout.slice(-1500), evidencePath: outPath, mockRequests: mock.requests.length,
    agentsSeed, retryPolicy: retryPolicy ?? null, officeOverlay,
  };
  fs.writeFileSync(path.join(base, "run-meta.json"), JSON.stringify(meta, null, 2));
  if (evidence) {
    fs.writeFileSync(path.join(base, "model-views.json"), JSON.stringify({ at: new Date().toISOString(), agentsSeed, views }, null, 2));
    fs.writeFileSync(path.join(base, "raw-evidence.json"), JSON.stringify(evidence, null, 2));
  }
  return { result, mock, evidence, views, iso, base, meta, agentsSeed, providerOverlay };
}

/** Flatten one model-visible message content (string or text-block array) into plain text (unescaped newlines). */
export function textOfContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === "object" && b.type === "text" ? b.text : JSON.stringify(b))).join("\n");
  return JSON.stringify(content ?? "");
}

/** Concatenated model-visible text of every system/developer message in one recorded request view. */
export function systemOfView(view) {
  return (view?.messages ?? []).filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => textOfContent(m.content)).join("\n");
}

/** Concatenated model-visible text of every message in one recorded request view. */
export function allTextOfView(view) {
  return (view?.messages ?? []).map((m) => textOfContent(m.content)).join("\n");
}

/** Tool-result message contents in one view, as strings. */
export function toolResultTexts(view) {
  return (view?.messages ?? []).filter((m) => m.role === "tool").map((m) => textOfContent(m.content));
}

/** Names of tools called by the final assistant message of one view. */
export function toolCallsOfView(view) {
  const assistants = (view?.messages ?? []).filter((m) => m.role === "assistant");
  const last = assistants[assistants.length - 1];
  return (last?.tool_calls ?? []).map((c) => ({ name: c.function?.name ?? c.name, args: c.function?.arguments ?? c.arguments }));
}

export function agentErrorMessageOf(evidence) {
  return (evidence?.timeline ?? []).filter((e) => e.type === "agent/error");
}

export function inboxInsertedOf(evidence) {
  return (evidence?.timeline ?? []).filter((e) => e.type === "agent/inbox/inserted");
}
