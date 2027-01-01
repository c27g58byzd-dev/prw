// QA-COMPAT-ROSTER: V1 roster from the production bundle + legacy prw-lead root cold resume + locale parse.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  startMockLlm, makeIsolatedHome, mockProviderOverlay, runDsh, DRIVER, ENV_OVERLAY, REPO_DIR, qaBase, TASK_DIR,
} from "./fixtures/prw-single-entry/lifecycle/harness/qa.mjs";

test("production roster exposes exactly one PRW preset (prw-lead) and an old prw-lead root resumes in a fresh process", async () => {
  const group = "compat"; const name = "roster-1"; const base = qaBase(group, name);
  const mock = await startMockLlm({ script: () => ({ content: "QA-OLD-ROOT-OK" }) });
  const iso = makeIsolatedHome(name, { homeRoot: base, extraBundles: ["@local/prw-spike-driver", "dsh-prw"], links: { "@local/prw-spike-driver": DRIVER }, pluginDir: REPO_DIR });
  const providerOverlay = path.join(base, "mock-provider.yml");
  fs.writeFileSync(providerOverlay, mockProviderOverlay({ baseURL: mock.url }));
  const runtimeConfig = path.join(base, "qa-runtime-config.yml");
  fs.writeFileSync(runtimeConfig, ["- id: dsh-prw", "  name: dsh-prw", "  config:", "    roleDebug: true", ""].join("\n"));
  // Hash the real profile + installation before/after this isolated run (nothing here writes them).
  const realHashes = await hashReal();
  const rootId = `session-${crypto.randomUUID()}`;
  const scenario1 = path.join(base, "scenario-create.json"); const out1 = path.join(base, "evidence-create.json");
  fs.writeFileSync(scenario1, JSON.stringify({ mode: "run", task: "Reply with QA-OLD-ROOT-OK only.", preset: "prw-lead", sessionId: rootId, cwd: base, timeoutMs: 90000 }));
  const r1 = await runDsh({ home: iso.home, args: ["--patch", ENV_OVERLAY, "--patch", providerOverlay, "--patch", runtimeConfig], extraEnv: { PRW_SPIKE_DRIVER: scenario1, PRW_SPIKE_OUT: out1 }, timeoutMs: 140000 });
  const ev1 = fs.existsSync(out1) ? JSON.parse(fs.readFileSync(out1, "utf8")) : {};
  const scenario2 = path.join(base, "scenario-roster.json"); const out2 = path.join(base, "evidence-roster.json");
  fs.writeFileSync(scenario2, JSON.stringify({ mode: "roster", resumeSessions: [rootId], resumePreset: "prw-lead" }));
  const r2 = await runDsh({ home: iso.home, args: ["--patch", ENV_OVERLAY, "--patch", runtimeConfig], extraEnv: { PRW_SPIKE_DRIVER: scenario2, PRW_SPIKE_OUT: out2 }, timeoutMs: 140000 });
  const ev2 = fs.existsSync(out2) ? JSON.parse(fs.readFileSync(out2, "utf8")) : {};
  const hashesAfter = await hashReal();
  const roster = ev2.roster ?? [];
  const prwItems = roster.filter((p) => /prw/i.test(p.id) || /PRW/.test(p.name ?? ""));
  const internal = ["prw-pm", "prw-review", "prw-wh"];
  const inventoryRows = (ev2.inventory ?? []).flatMap((p) => p.rows ?? []);
  const presetRows = inventoryRows.filter((r) => r.kind === "preset" || r.id?.startsWith("preset-") || r.name === "@deepseek-ai/dsh-agent-preset" || r.packageName === "@deepseek-ai/dsh-agent-preset");
  const a = {
    boot1ExitZero: r1.code === 0, boot2ExitZero: r2.code === 0,
    rosterIds: roster.map((p) => p.id),
    prwItemCount: prwItems.length,
    onlyPrwLead: prwItems.length === 1 && prwItems[0].id === "prw-lead",
    noBroken: prwItems.every((p) => !p.broken),
    noInternalIds: internal.every((id) => !roster.some((p) => p.id === id)),
    oldRootCreated: ev1.settled === true && (ev1.rootTail ?? []).some((e) => e.type === "turn/end"),
    oldRootCreatedWithLeadRole: (ev1.roleState ?? []).some((x) => x.ok && x.role === "lead"),
    oldRootResumed: ev2.resumed?.[0]?.ok === true,
    resumedAgentHeader: ev2.resumed?.[0]?.agent?.header ?? null,
    resumedComposed: ev2.resumed?.[0]?.agent?.composed ?? null,
    realProfileUnchanged: realHashes.realProfile.aggregate === hashesAfter.realProfile.aggregate,
    installDirUnchanged: realHashes.installDir.aggregate === hashesAfter.installDir.aggregate,
    realProfileFiles: hashesAfter.realProfile.files,
    installDirFiles: hashesAfter.installDir.files,
    hashTargetsPresent: hashesAfter.realProfile.files > 0 && hashesAfter.installDir.files > 0,
  };
  a.ok = a.boot1ExitZero && a.boot2ExitZero && a.onlyPrwLead && a.noBroken && a.noInternalIds && a.oldRootCreated && a.oldRootCreatedWithLeadRole && a.oldRootResumed && a.resumedComposed === "prw-lead" && a.realProfileUnchanged && a.installDirUnchanged && a.hashTargetsPresent;
  fs.writeFileSync(path.join(base, "assertions.json"), JSON.stringify({ at: new Date().toISOString(), assertion: a, roster, inventorySummary: (ev2.inventory ?? []).map((p) => ({ id: p.id, name: p.name, rows: (p.rows ?? []).length })) }, null, 2));
  await mock.close();
  assert.equal(r1.code, 0, `boot1 stderr=${r1.stderr.slice(-500)}`);
  assert.equal(r2.code, 0, `boot2 stderr=${r2.stderr.slice(-500)}`);
  assert.equal(a.ok, true, JSON.stringify({ ...a, resumedAgentHeader: undefined }));
});

test("locale JSON files parse and have identical key sets; migration doc states the known cold-resume cost", () => {
  for (const locale of ["zh", "en"]) {
    const data = JSON.parse(fs.readFileSync(new URL(`../locale/${locale}.json`, import.meta.url), "utf8"));
    assert.ok(data && typeof data === "object");
    const other = JSON.parse(fs.readFileSync(new URL(`../locale/${locale === "zh" ? "en" : "zh"}.json`, import.meta.url), "utf8"));
    assert.deepEqual(Object.keys(data).sort(), Object.keys(other).sort());
  }
  const migration = fs.readFileSync(new URL("../docs/MIGRATION-SINGLE-ENTRY.md", import.meta.url), "utf8");
  for (const id of ["prw-pm", "prw-review", "prw-wh"]) assert.ok(migration.includes(id), `migration names ${id}`);
  assert.match(migration, /不可冷恢复|不能冷恢复|cannot cold-resume|cannot be cold-resumed/i);
  assert.match(migration, /prw-lead/);
});

async function hashReal() {
  const out = {};
  const os = await import("node:os");
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const dshHome = process.env.DSH_HOME || path.join(home, ".dsh");
  const profilesDir = path.join(dshHome, "profiles");
  let profileName = process.env.DSH_PROFILE || null;
  if (!profileName) {
    if (fs.existsSync(path.join(profilesDir, "desktop"))) profileName = "desktop";
    else if (fs.existsSync(path.join(profilesDir, "fnos"))) profileName = "fnos";
  }
  // Real DSH installation: explicit env, then the `dsh` shim on PATH (npm global: <pkg>/lib/bin.js), then the old Windows path.
  let installDir = process.env.PRW_DSH_INSTALL_DIR || process.env.DSH_INSTALL_DIR || null;
  if (installDir && !fs.existsSync(path.join(installDir, "lib", "bin.js"))) installDir = null;
  if (!installDir) {
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      if (!dir) continue;
      try {
        const real = fs.realpathSync(path.join(dir, "dsh"));
        if (path.basename(real) !== "bin.js" || path.basename(path.dirname(real)) !== "lib") continue;
        const pkgRoot = path.resolve(path.dirname(real), "..");
        try {
          const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
          if (pkg.name === "@deepseek-ai/dsh") { installDir = pkgRoot; break; }
        } catch { /* not the dsh package root */ }
      } catch { /* no dsh shim in this PATH entry */ }
    }
  }
  if (!installDir && process.platform === "win32") installDir = "C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness";
  const targets = {
    realProfile: profileName ? path.join(profilesDir, profileName) : null,
    installDir,
  };
  for (const [key, root] of Object.entries(targets)) {
    const entries = [];
    if (root && fs.existsSync(root)) {
      const hashFile = (file) => {
        const h = crypto.createHash("sha256");
        const fd = fs.openSync(file, "r");
        const buf = Buffer.alloc(1 << 20);
        let n;
        try {
          while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
        } finally { fs.closeSync(fd); }
        return h.digest("hex");
      };
      const walk = (dir) => {
        let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of list) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(full);
          else if (ent.isFile()) {
            let st; try { st = fs.statSync(full); } catch { continue; }
            if (st.size > 600 * 1024 * 1024) continue;
            try { entries.push(`${path.relative(root, full).replaceAll("\\", "/")}:${hashFile(full)}`); } catch { /* unreadable file: skip */ }
          }
        }
      };
      walk(root);
      entries.sort();
    }
    out[key] = { files: entries.length, aggregate: crypto.createHash("sha256").update(entries.join("\n")).digest("hex"), exists: Boolean(root && fs.existsSync(root)) };
  }
  return out;
}
