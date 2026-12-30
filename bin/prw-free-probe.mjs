#!/usr/bin/env node
// Explicit, manual-only online free-model probe for PRW (P2). It is NEVER run automatically by the plugin.
// It reads provider config/credentials from the current DSH profile, but never prints or writes credentials.
// Usage: node bin/prw-free-probe.mjs --full|--fast [--profile desktop] [--out result.json] [--max-probes 2] [--snapshot-dir <dir>]
//   --snapshot-dir <dir>  optional: where full mode writes catalog snapshots (default: $DSH_HOME/prw/free-prw/snapshots)
import fs from "node:fs";
import path from "node:path";
import { loadProviderEnv, resolveCredential, fullDetect, fastCheck, parseAllowedModels, defaultDshHome } from "../lib/prw-free-detector.mjs";

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d = null) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
if (has("-h") || has("--help")) { console.log("Usage: node bin/prw-free-probe.mjs --full|--fast [--profile desktop] [--out result.json] [--max-probes 2] [--timeout 120000] [--snapshot-dir <dir>]"); process.exit(0); }
const mode = has("--full") ? "full" : has("--fast") ? "fast" : null;
if (!mode) { console.error("choose --full or --fast (never runs automatically)"); process.exit(2); }
const profile = val("--profile", process.env.DSH_PROFILE || "desktop");
const dshHome = defaultDshHome();
const outFile = val("--out", null);
const snapshotDirArg = val("--snapshot-dir", null);
const maxProbes = Number(val("--max-probes", "2"));
const timeoutMs = Number(val("--timeout", "120000"));
try {
  const loaded = loadProviderEnv({ dshHome, profile });
  if (!loaded.ok) { console.error(`provider config error: ${loaded.error}`); process.exit(1); }
  const cfgPath = path.join(dshHome, "profiles", profile, "cordis.patch.yml");
  let allowedRoutes = [];
  try { allowedRoutes = parseAllowedModels(fs.readFileSync(cfgPath, "utf8")); } catch { allowedRoutes = []; }
  const allowed = allowedRoutes.length ? { status: "ok", routes: allowedRoutes } : { status: "unavailable", routes: [] };
  const providerEnv = { providers: {} };
  for (const [name, cc] of Object.entries(loaded.providers)) {
    providerEnv.providers[name] = { cfg: { apiKeyEnv: cc.apiKeyEnv, baseURL: cc.baseURL, models: cc.models }, credential: resolveCredential(cc.apiKeyEnv ?? "", { env: process.env, refs: loaded.refs }) };
  }
  const result = mode === "full"
    ? await fullDetect({ providerEnv, allowed, snapshotDir: snapshotDirArg ? path.resolve(snapshotDirArg) : path.join(dshHome, "prw", "free-prw", "snapshots"), timeoutMs: Math.min(timeoutMs, 45000), smokeTimeoutMs: timeoutMs })
    : await fastCheck({ providerEnv, allowed, maxProbes: Number.isFinite(maxProbes) ? maxProbes : 2, timeoutMs: Math.min(timeoutMs, 25000), probeTimeoutMs: timeoutMs });
  const sanitized = { mode, at: new Date().toISOString(), profile, dshHome: dshHome.replace(/\\/g, "/"), allowedStatus: allowed.status, allowedCount: allowedRoutes.length, ...result };
  delete sanitized.snapshotsInternal;
  const text = JSON.stringify(sanitized, null, 2) + "\n";
  if (outFile) {
    fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
    fs.writeFileSync(path.resolve(outFile), text, "utf8");
    console.log(`wrote ${path.resolve(outFile)} (mode=${mode}, verified=${result.verified?.length ?? 0}, candidates=${result.candidates?.length ?? result.candidatesFound ?? 0})`);
  } else {
    process.stdout.write(text);
  }
} catch (e) { console.error(`prw-free-probe error: ${String(e?.message ?? e).replace(/Bearer\s+\S+/gi, "Bearer <redacted>")}`); process.exit(1); }
