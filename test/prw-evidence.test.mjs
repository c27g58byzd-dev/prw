import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  resolveEvidence, normalizeRelPath, safeHttpUrl, canonicalKey, validateRef, validateManifestItem,
  loadManifest, observeFile, PASSIVE_VERIFIED_TYPES,
} from "../lib/prw-evidence.mjs";

function fixture() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "prw-evidence-"));
  const dir = path.join(ws, ".dsh", "tasks", "demo");
  fs.mkdirSync(path.join(dir, "evidence"), { recursive: true });
  fs.writeFileSync(path.join(dir, "PLAN.md"), "# plan\nhello\n", "utf8");
  fs.writeFileSync(path.join(dir, "evidence", "test.log"), "line1\nline2\n", "utf8");
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify({ title: "Demo", stage: "active", percent: 10 }), "utf8");
  return { ws, dir };
}
const read = (dir) => ({ manifest: JSON.parse(fs.readFileSync(path.join(dir, "EVIDENCE-MANIFEST.json"), "utf8")) });
function writeManifest(dir, obj) { fs.writeFileSync(path.join(dir, "EVIDENCE-MANIFEST.json"), typeof obj === "string" ? obj : JSON.stringify(obj), "utf8"); }
function writeSummaries(dir, lines) { fs.writeFileSync(path.join(dir, "SUMMARIES.jsonl"), lines.map(l => JSON.stringify(l)).join("\n") + "\n", "utf8"); }
const find = (view, key) => view.items.find(i => i.key === key);

test("refs must be self-contained objects: id-only/string/abs/.. /bad-scheme refs are invalid, never guessed from manifest", () => {
  assert.equal(validateRef("evidence/a.log").valid, false);
  assert.equal(validateRef({ evidenceId: "ev-1" }).valid, false);
  assert.equal(validateRef({ kind: "file", scope: "task", path: "../escape.md" }).valid, false);
  assert.equal(validateRef({ kind: "file", scope: "task", path: "C:/x.md" }).valid, false);
  assert.equal(validateRef({ kind: "file", scope: "task", path: "/abs.md" }).valid, false);
  assert.equal(validateRef({ kind: "file", scope: "nope", path: "a.md" }).valid, false);
  assert.equal(validateRef({ kind: "url", url: "javascript:alert(1)" }).valid, false);
  assert.equal(validateRef({ kind: "url", url: "https://user:pw@example.com/x" }).valid, false);
  assert.equal(validateRef({ kind: "url", url: "file:///c:/secret" }).valid, false);
  assert.equal(validateRef({ kind: "url", url: "data:text/html,hi" }).valid, false);
  assert.equal(validateRef({ kind: "file", scope: "task", path: "PLAN.md" }).valid, true);
  assert.equal(validateRef({ kind: "url", url: "https://example.com/a?token=1#frag" }).valid, true);
  assert.equal(normalizeRelPath("a//b"), null);
  assert.equal(normalizeRelPath("a/./b"), null);
  assert.equal(normalizeRelPath("a/\u0000b"), null);
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com/");
  assert.equal(canonicalKey({ kind: "file", scope: "task", path: "PLAN.md" }), "file:task:PLAN.md");
});

test("manifest validation isolates bad items and rejects duplicates/path escapes; missing manifest is valid-empty", () => {
  const { ws, dir } = fixture();
  assert.equal(loadManifest(dir).status, "missing");
  writeManifest(dir, "not json");
  assert.equal(loadManifest(dir).status, "invalid");
  writeManifest(dir, { schemaVersion: 1, items: [
    { id: "ok", kind: "file", scope: "task", path: "PLAN.md", label: "Plan" },
    { id: "ok", kind: "file", scope: "task", path: "evidence/test.log" },
    { id: "esc", kind: "file", scope: "task", path: "../outside.md" },
    { id: "dupe", kind: "file", scope: "task", path: "PLAN.md" },
    { id: "badurl", kind: "url", url: "javascript:x" },
    { id: "goodurl", kind: "url", url: "https://example.com/a?x=1#f", label: "Upstream", summary: "issue 里有相关讨论。" },
  ] });
  const m = loadManifest(dir);
  assert.equal(m.status, "ok");
  assert.deepEqual(m.items.map(i => i.id), ["ok", "goodurl"]);
  assert.ok(m.errors.length >= 4);
  const view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  const url = find(view, "url:https://example.com/a?x=1#f");
  assert.equal(url.state, "unverified"); assert.equal(url.displayUrl, "https://example.com/a");
  assert.equal(url.summary, "issue 里有相关讨论。");
  assert.equal(url.openable, true);
  assert.equal(view.items.every(i => i.risk === "active" && i.fullWarning === true), true);
  assert.deepEqual([...PASSIVE_VERIFIED_TYPES], []);
});

test("summary refs + manifest merge by canonical location; multi backlinks; bad/old refs stay visible but not openable", () => {
  const { ws, dir } = fixture();
  writeManifest(dir, { schemaVersion: 1, revision: 2, updated: "2026-12-28T10:00:00+08:00", items: [
    { id: "ev-plan", kind: "file", scope: "task", path: "PLAN.md", label: "方案原文", summary: "已通过方案。", registeredBy: "Lead", registeredAt: "2026-12-28T10:00:00+08:00" },
  ] });
  writeSummaries(dir, [
    { id: "s1", ts: "t1", text: "第一条摘要", refs: [{ kind: "file", scope: "task", path: "PLAN.md", evidenceId: "ev-plan", label: "方案" }, { kind: "url", url: "https://example.com/doc", label: "外部文档" }] },
    { id: "s2", ts: "t2", text: "第二条摘要", refs: [{ kind: "file", scope: "task", path: "PLAN.md" }, { evidenceId: "ev-plan" }, "evidence/test.log"] },
  ]);
  const view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  const plan = find(view, "file:task:PLAN.md");
  assert.equal(plan.state, "present"); assert.equal(plan.openable, true);
  assert.equal(plan.summary, "已通过方案。");
  assert.equal(plan.summaryRefs.length, 2, "two summaries -> two backlinks on one canonical item");
  assert.deepEqual(plan.evidenceIds.sort(), ["ev-plan"]);
  assert.equal(plan.workspacePath, ".dsh/tasks/demo/PLAN.md");
  assert.equal(plan.invalidRef, null);
  // old-format refs become blocked placeholder items; they never break the valid ones
  const invalid = view.items.filter(i => i.kind === "invalid");
  assert.equal(invalid.length, 2, "s2 has one id-only object ref and one string ref; valid refs in s1/s2 stay intact");
  assert.ok(invalid.every(i => i.state === "blocked" && i.openable === false));
  // ref-only URL item: no manifest entry, has summary=null so the UI lets the title jump straight to the link layer (N1)
  const ext = find(view, "url:https://example.com/doc");
  assert.equal(ext.summary, null); assert.equal(ext.state, "unverified"); assert.equal(ext.openable, true);
  // response never contains file content
  assert.ok(!JSON.stringify(view).includes("line1"));
  assert.ok(!JSON.stringify(view).includes("# plan"));
});

test("manifest missing/broken does NOT block self-contained refs and discloses unknown withdrawal; id conflicts do not redirect", () => {
  const { ws, dir } = fixture();
  writeSummaries(dir, [{ id: "s1", ts: "t1", text: "x", refs: [{ kind: "file", scope: "task", path: "PLAN.md", evidenceId: "ev-plan" }] }]);
  // manifest missing
  let view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  let plan = find(view, "file:task:PLAN.md");
  assert.equal(plan.state, "present"); assert.equal(plan.openable, true);
  assert.match(plan.manifestNote, /清单暂不可读/);
  assert.equal(view.manifest.status, "missing");
  // manifest broken/truncated
  writeManifest(dir, "{\"schemaVersion\":1,\"items\":[");
  view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  plan = find(view, "file:task:PLAN.md");
  assert.equal(plan.state, "present"); assert.equal(plan.openable, true);
  assert.match(plan.manifestNote, /清单暂不可读/);
  assert.equal(view.manifest.status, "invalid");
  // readable manifest: id points to another location => no redirect/metadata theft; ref still opens by its own location
  writeManifest(dir, { schemaVersion: 1, items: [
    { id: "ev-plan", kind: "file", scope: "task", path: "evidence/test.log", label: "log", baseline: { bytes: 12 } },
  ] });
  view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  plan = find(view, "file:task:PLAN.md");
  assert.equal(plan.summary, null); assert.equal(plan.baseline, null); assert.equal(plan.label, "PLAN.md");
  assert.equal(plan.idIssue, "id_location_mismatch"); assert.equal(plan.openable, true);
  const log = find(view, "file:task:evidence/test.log");
  assert.equal(log.label, "log");
});

test("withdrawal by canonical location survives mismatched evidenceId; withdrawn entries stay visible but not openable", () => {
  const { ws, dir } = fixture();
  writeManifest(dir, { schemaVersion: 1, items: [
    { id: "ev-old", kind: "file", scope: "task", path: "PLAN.md", label: "旧方案", withdrawnAt: "2026-12-28T09:00:00+08:00", withdrawnBy: "Lead", withdrawReason: "登记错误" },
  ] });
  writeSummaries(dir, [{ id: "s1", ts: "t1", text: "x", refs: [{ kind: "file", scope: "task", path: "PLAN.md", evidenceId: "some-other-id" }] }]);
  const view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  const plan = find(view, "file:task:PLAN.md");
  assert.equal(plan.state, "withdrawn"); assert.equal(plan.openable, false);
  assert.equal(plan.withdrawn.by, "Lead"); assert.equal(plan.withdrawn.reason, "登记错误");
  assert.equal(plan.idIssue, "id_not_found");
  assert.equal(plan.summaryRefs.length, 1, "historical backlink still resolves");
});

test("observation states: missing/unreadable/blocked; baseline compare never rewrites; restore recovers; symlink/junction escape blocked", () => {
  const { ws, dir } = fixture();
  const bytes = fs.statSync(path.join(dir, "PLAN.md")).size;
  const sha = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, "PLAN.md"))).digest("hex");
  writeManifest(dir, { schemaVersion: 1, items: [
    { id: "p", kind: "file", scope: "task", path: "PLAN.md", baseline: { bytes, sha256: sha } },
    { id: "m", kind: "file", scope: "task", path: "gone.md" },
    { id: "d", kind: "file", scope: "task", path: "evidence" },
  ] });
  let view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  let plan = find(view, "file:task:PLAN.md");
  assert.equal(plan.baselineState, "match"); assert.equal(plan.bytes, bytes); assert.ok(plan.modifiedAt);
  const missing = find(view, "file:task:gone.md");
  assert.equal(missing.state, "missing"); assert.equal(missing.openable, false); assert.equal(missing.bytes, null);
  const dirItem = find(view, "file:task:evidence");
  assert.equal(dirItem.state, "blocked"); assert.equal(dirItem.openable, false);
  // content change => changed (baseline is never rewritten)
  fs.writeFileSync(path.join(dir, "PLAN.md"), "# plan\nhello changed\n", "utf8");
  view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  assert.equal(find(view, "file:task:PLAN.md").baselineState, "changed");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "EVIDENCE-MANIFEST.json"), "utf8")).items[0].baseline.bytes, bytes);
  // file comes back => present again
  fs.writeFileSync(path.join(dir, "gone.md"), "back", "utf8");
  view = resolveEvidence({ workspaceDir: ws, taskId: "demo" });
  assert.equal(find(view, "file:task:gone.md").state, "present");
  // junction/symlink escape
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "prw-outside-"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "TOP-SECRET", "utf8");
  let linked = false;
  try { fs.symlinkSync(outside, path.join(dir, "linkdir"), "junction"); linked = true; } catch { /* privileges */ }
  assert.equal(linked, true, "junction fixture must be created for the escape test to be meaningful");
  {
    const obs = observeFile({ workspaceDir: ws, taskId: "demo", scope: "task", relPath: "linkdir/secret.txt", signal: "file:task:linkdir/secret.txt" });
    assert.equal(obs.state, "blocked");
    assert.ok(!JSON.stringify(obs).includes("TOP-SECRET"));
  }
  const direct = observeFile({ workspaceDir: ws, taskId: "demo", scope: "task", relPath: "PLAN.md", signal: "file:task:PLAN.md" });
  assert.equal(direct.state, "present");
  const bad = observeFile({ workspaceDir: ws, taskId: "demo", scope: "task", relPath: "../x", signal: "file:task:x" });
  assert.equal(bad.state, "blocked");
});
