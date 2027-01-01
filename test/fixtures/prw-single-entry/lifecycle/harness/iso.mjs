// Isolated DSH profile + CLI runner for spikes/QA. Never touches the real profile or install.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// WORKSPACE is the repository workspace root (the old TASK_DIR/../../.. shortcut broke once the fallback moved).
export const WORKSPACE = path.resolve(HERE, "../../../../../..");
// Regression evidence must never land in a previous task's evidence tree. The default is this task's
// work/regression tree; PRW_QA_TASK_DIR can point it elsewhere. The legacy old-task id is NOT a default.
export const TASK_DIR = process.env.PRW_QA_TASK_DIR || path.join(WORKSPACE, ".dsh", "tasks", "2026-12-27-daily-mode", "work", "regression");
export const REPO_DIR = path.join(WORKSPACE, "dsh-pjw"); // local checkout directory name is unchanged (package name is dsh-prw)
// Historical Windows desktop layout. Kept only on win32 and only when PRW_DSH_EXE is unset.
export const DEFAULT_EXE = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe";
const IS_WINDOWS = process.platform === "win32";

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function resolveNodeExecutable(env = process.env) {
  for (const candidate of [env.PRW_DSH_NODE, env.DSH_NODE_EXECUTABLE]) {
    if (candidate && isFile(candidate)) return candidate;
  }
  return process.execPath;
}

/** Locate the @deepseek-ai/dsh package root on POSIX from explicit env or the `dsh` shim on PATH. */
export function resolveDshInstallDir(env = process.env) {
  for (const candidate of [env.PRW_DSH_INSTALL_DIR, env.DSH_INSTALL_DIR]) {
    if (candidate && isFile(path.join(candidate, "lib", "bin.js"))) return path.resolve(candidate);
  }
  const pathEnv = env.PATH || env.Path || "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const shim = path.join(dir, "dsh");
    if (!isFile(shim)) continue;
    let real;
    try { real = fs.realpathSync(shim); } catch { continue; }
    // npm/pnpm global shims point at <pkg>/lib/bin.js; only trust the real dsh package entry.
    if (path.basename(real) !== "bin.js" || path.basename(path.dirname(real)) !== "lib") continue;
    const pkgRoot = path.resolve(path.dirname(real), "..");
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
      if (pkg.name === "@deepseek-ai/dsh") return pkgRoot;
    } catch { /* not the package root: keep looking */ }
  }
  return null;
}

/**
 * Resolve how to launch the DSH CLI for this platform.
 * win32: desktop Electron executable + desktop-host CLI (`--expose-internals <cli.js>`, ELECTRON_RUN_AS_NODE=1).
 * POSIX (Linux/fnOS): `node <install>/lib/bin.js --profile ...`; PRW_DSH_EXE may point at a CLI script/JS entry
 * or an executable wrapper, and PRW_DSH_INSTALL_DIR/DSH_INSTALL_DIR or `dsh` on PATH locate the package.
 */
export function resolveDshLaunch(env = process.env) {
  const override = env.PRW_DSH_EXE;
  if (IS_WINDOWS) {
    const exe = override || DEFAULT_EXE;
    const cliJs = path.join(path.dirname(exe), "resources", "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh-desktop-host", "lib", "cli.js");
    return { command: exe, prefixArgs: ["--expose-internals", cliJs], env: { ELECTRON_RUN_AS_NODE: "1" }, cliJs, installDir: null, override: Boolean(override), missing: false };
  }
  if (override) {
    if (/\.(?:mjs|cjs|js)$/i.test(override)) {
      return { command: resolveNodeExecutable(env), prefixArgs: [override], env: {}, cliJs: override, installDir: null, override: true, missing: false };
    }
    return { command: override, prefixArgs: [], env: {}, cliJs: null, installDir: null, override: true, missing: false };
  }
  const installDir = resolveDshInstallDir(env);
  if (installDir) {
    const cliJs = path.join(installDir, "lib", "bin.js");
    return { command: resolveNodeExecutable(env), prefixArgs: [cliJs], env: {}, cliJs, installDir, override: false, missing: false };
  }
  return { command: resolveNodeExecutable(env), prefixArgs: [], env: {}, cliJs: null, installDir: null, override: false, missing: true };
}

const INITIAL_LAUNCH = resolveDshLaunch();
export const DSH_EXE = INITIAL_LAUNCH.command;
export const CLI_JS = INITIAL_LAUNCH.cliJs;

export function sha256File(file) {
  // Lazy import keeps this helper usable from plain Node.
  return import("node:crypto").then(({ createHash }) => new Promise((resolve, reject) => {
    const h = createHash("sha256");
    const s = fs.createReadStream(file);
    s.on("data", (c) => h.update(c));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  }));
}

export function hashTree(root, { maxFiles = 20000, skip = () => false } = {}) {
  const entries = [];
  let count = 0;
  const walk = (dir) => {
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of list) {
      if (count >= maxFiles) return;
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full);
      if (skip(rel, ent)) continue;
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        count += 1;
        try {
          const h = crypto.createHash("sha256");
          const fd = fs.openSync(full, "r");
          const buf = Buffer.alloc(1 << 20);
          let n;
          while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
          fs.closeSync(fd);
          entries.push({ rel: rel.replaceAll("\\", "/"), hash: h.digest("hex") });
        } catch { /* unreadable file: skip */ }
      }
    }
  };
  walk(root);
  entries.sort((a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);
  const all = crypto.createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  return { root, files: entries.length, hash: all, entries };
}

export function ensureJunction(linkPath, target) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try { fs.rmSync(linkPath, { recursive: false, force: true }); } catch { /* ignore */ }
  try {
    const st = fs.lstatSync(linkPath);
    if (st.isSymbolicLink() || st.isDirectory()) fs.rmSync(linkPath, { recursive: true, force: true });
  } catch { /* absent */ }
  fs.symlinkSync(target, linkPath, "junction");
}

export function copyDir(src, dst, { skip = () => false } = {}) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const rel = ent.name;
    if (skip(rel, ent)) continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d, { skip: () => false });
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

/** Create a fresh isolated DSH_HOME with a headless-derived custom profile `spk`.
 * `extraBundles`: bundle package names appended after base+headless.
 * `links`: { packageName: absoluteDir } junctioned into profile node_modules and declared as link deps. */
export function makeIsolatedHome(name, { homeRoot, profileName = "spk", extraBundles = [], links = {}, pluginDir = REPO_DIR } = {}) {
  const base = homeRoot || path.join(TASK_DIR, "work", "spikes", "vertical", "runs", name);
  const home = path.join(base, "home");
  fs.rmSync(home, { recursive: true, force: true });
  const profileDir = path.join(home, "profiles", profileName);
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, "cordis.yml"), "[]\n");
  fs.writeFileSync(path.join(profileDir, "cordis.patch.yml"), "[]\n");
  fs.writeFileSync(path.join(profileDir, "pnpm-workspace.yaml"), "packages: []\n");
  const allLinks = { ...links };
  if (pluginDir) allLinks["dsh-prw"] = pluginDir;
  const dependencies = {};
  for (const [pkg, dir] of Object.entries(allLinks)) {
    ensureJunction(path.join(profileDir, "node_modules", ...pkg.split("/")), dir);
    dependencies[pkg] = `link:${dir}`;
  }
  fs.writeFileSync(path.join(profileDir, "package.json"), JSON.stringify({
    name: `dsh-profile-${profileName}`,
    private: true,
    dependencies,
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", ...extraBundles] } },
  }, null, 2));
  return { base, home, profileDir, profileName };
}

export function mockProviderOverlay({ provider = "spike-mock", baseURL, model = "mock-1", models = null, retryPolicy } = {}) {
  const lines = [
    "- insert:",
    "    - id: llm-pi-ai-spike",
    "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
    "      config:",
    `        provider: ${provider}`,
    "        displayName: Spike Mock (isolated)",
    "        api: openai-completions",
    `        baseURL: ${baseURL}`,
    "        apiKeyEnv: SPIKE_MOCK_API_KEY",
    "        defaultContextWindow: 131072",
    "        defaultMaxTokens: 4096",
    "        compat:",
    "          supportsDeveloperRole: false",
    "          supportsReasoningEffort: false",
  ];
  if (retryPolicy) {
    lines.push(
      "        retryPolicy:",
      `          mode: ${retryPolicy.mode}`,
    );
    if (retryPolicy.maxRetries !== undefined) lines.push(`          maxRetries: ${retryPolicy.maxRetries}`);
    if (retryPolicy.retryableCodes !== undefined) lines.push(`          retryableCodes: [${retryPolicy.retryableCodes.join(", ")}]`);
  }
  lines.push("        models:");
  for (const m of (Array.isArray(models) && models.length ? models : [model])) {
    lines.push(
      `          - id: ${m}`,
      `            name: Spike Mock Model ${m}`,
      "            contextWindow: 131072",
      "            maxTokens: 4096",
      "            input:",
      "              - text",
    );
  }
  lines.push(
    "- id: agent-default-model",
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    "  config:",
    `    provider: ${provider}`,
    `    model: ${model}`,
    "- id: subagent",
    "  name: '@deepseek-ai/dsh-subagent'",
    "  config:",
    "    maxActiveSubagents: 8",
    "    maxDepth: 8",
    "",
  );
  return lines.join("\n");
}

/** Run the real DSH CLI under an isolated DSH_HOME (desktop exe on win32, node + lib/bin.js on POSIX). */
export function runDsh({ home, profile = "spk", patch, args = [], extraEnv = {}, cwd = TASK_DIR, timeoutMs = 180000, stdinText } = {}) {
  const launch = resolveDshLaunch();
  if (launch.missing) {
    return Promise.reject(new Error(
      "No DSH CLI found: set PRW_DSH_EXE to the dsh executable or PRW_DSH_INSTALL_DIR to the @deepseek-ai/dsh package root (or put dsh on PATH).",
    ));
  }
  const cliArgs = [...launch.prefixArgs, "--profile", profile];
  if (patch) cliArgs.push("--patch", patch);
  cliArgs.push(...args);
  const env = { ...process.env };
  for (const key of ["DSH_PROFILE_DIR", "DSH_PROFILE", "DSH_SESSION_ID", "DSH_SHELL", "DSH_WEB_URL", "DSH_NODE_EXECUTABLE", "DSH_INSTALL_DIR", "DSH_HOME"]) delete env[key];
  for (const key of Object.keys(env)) if (key.startsWith("PRW_DSH_")) delete env[key];
  if (!IS_WINDOWS) delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, {
    DSH_HOME: home,
    SPIKE_MOCK_API_KEY: "spike-dummy-key",
    ...launch.env,
    ...extraEnv,
  });
  return new Promise((resolve, reject) => {
    // Sandbox-friendly stdio: file descriptors instead of named pipes. In confined Windows sandboxes
    // child_process.spawn with piped stdio fails with EPERM; file-backed stdout/stderr keeps the exact
    // same returned shape ({ code, signal, timedOut, stdout, stderr, argv }) and byte-equivalent logs.
    const logDir = path.join(home, ".qa-cli-logs");
    fs.mkdirSync(logDir, { recursive: true });
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const outFile = path.join(logDir, `${suffix}.stdout.log`);
    const errFile = path.join(logDir, `${suffix}.stderr.log`);
    const outFd = fs.openSync(outFile, "w");
    const errFd = fs.openSync(errFile, "w");
    let fdsOpen = true;
    const closeFds = () => { if (!fdsOpen) return; fdsOpen = false; try { fs.closeSync(outFd); } catch { /* ignore */ } try { fs.closeSync(errFd); } catch { /* ignore */ } };
    const readLogs = () => { let o = ""; let e = ""; try { o = fs.readFileSync(outFile, "utf8"); } catch { /* ignore */ } try { e = fs.readFileSync(errFile, "utf8"); } catch { /* ignore */ } return { o, e }; };
    let settled = false;
    let timedOut = false;
    let timer = null;
    let killTimer = null;
    let giveUpTimer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (giveUpTimer) clearTimeout(giveUpTimer);
      closeFds();
    };
    const resolveOnce = (payload) => { if (settled) return; settled = true; cleanup(); resolve(payload); };
    const rejectOnce = (err) => { if (settled) return; settled = true; cleanup(); reject(err); };
    let child;
    try {
      child = spawn(launch.command, cliArgs, { cwd, env, stdio: ["ignore", outFd, errFd], windowsHide: true });
    } catch (err) {
      rejectOnce(err);
      return;
    }
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* already exited */ }
      killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* already exited */ } }, 500);
      killTimer.unref?.();
      // Bounded fallback for a process that ignores even SIGKILL (should not happen); unref so it cannot hold the test loop.
      giveUpTimer = setTimeout(() => {
        const { o, e } = readLogs();
        resolveOnce({ code: null, signal: null, timedOut: true, stdout: o, stderr: e, argv: cliArgs });
      }, 5000);
      giveUpTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.on("error", (err) => { rejectOnce(err); });
    child.on("close", (code, signal) => {
      const { o, e } = readLogs();
      resolveOnce({ code, signal, timedOut, stdout: o, stderr: e, argv: cliArgs });
    });
    if (stdinText !== undefined) { /* stdin is ignored in file-backed mode; no QA scenario passes stdin */ }
  });
}

export function writeRunFiles(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }
}
