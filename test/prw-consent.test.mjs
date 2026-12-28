import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  TERMS_VERSION, TERMS_HASH, TERMS_PARAGRAPHS, canonicalTermsText, computeTermsHash, renderDisclaimerText,
} from "../lib/prw-terms.mjs";
import {
  CONSENT_FILE, DECLINED_FILE, evaluateConsent, acceptConsent, declineConsent, consentView, consentIsAccepted,
} from "../lib/prw-consent.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "prw-consent-"));

test("terms: fixed version/hash vector, 5 clauses incl. licensed-professional review, any text/version change changes hash", () => {
  assert.equal(TERMS_VERSION, "2026-12-28.2");
  assert.equal(TERMS_HASH, "442b10e33f4148e7f5d2a22b7ec0da7cc238ea8e118b5187a8e4256b1755a3a2");
  assert.equal(TERMS_PARAGRAPHS.length, 5);
  const all = TERMS_PARAGRAPHS.join("\n");
  for (const needle of ["开发辅助工具", "现状", "不构成法律", "诈骗", "洗钱", "赌博", "未取得许可", "持牌专业人士", "不排除法律不得排除的责任", "非法律意见", "专业审阅", "金融"]) {
    assert.ok(all.includes(needle), `terms include ${needle}`);
  }
  assert.notEqual(computeTermsHash("2026-12-28.3", TERMS_PARAGRAPHS), TERMS_HASH);
  assert.notEqual(computeTermsHash(TERMS_VERSION, TERMS_PARAGRAPHS.map((p, i) => i === 0 ? p + "（改）" : p)), TERMS_HASH);
  assert.ok(renderDisclaimerText().includes(TERMS_HASH));
  assert.ok(canonicalTermsText().includes(TERMS_VERSION));
});

test("evaluateConsent: missing=required, corrupt=invalid, valid=accepted, version/hash mismatch=outdated", () => {
  const dir = tmp();
  assert.equal(evaluateConsent({ stateDir: dir }).status, "required");
  fs.writeFileSync(path.join(dir, CONSENT_FILE), "{not json");
  assert.equal(evaluateConsent({ stateDir: dir }).status, "invalid");
  fs.writeFileSync(path.join(dir, CONSENT_FILE), JSON.stringify({ version: TERMS_VERSION }));
  assert.equal(evaluateConsent({ stateDir: dir }).status, "invalid");
  assert.equal(acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true }).version, TERMS_VERSION);
  assert.equal(evaluateConsent({ stateDir: dir }).status, "accepted");
  assert.equal(consentIsAccepted(dir), true);
  const rec = JSON.parse(fs.readFileSync(path.join(dir, CONSENT_FILE), "utf8"));
  assert.equal(rec.hash, TERMS_HASH); assert.ok(rec.acceptedAt);
  fs.writeFileSync(path.join(dir, CONSENT_FILE), JSON.stringify({ ...rec, version: "old" }));
  assert.equal(evaluateConsent({ stateDir: dir }).status, "outdated");
  fs.writeFileSync(path.join(dir, CONSENT_FILE), JSON.stringify({ ...rec, hash: "0".repeat(64) }));
  assert.equal(evaluateConsent({ stateDir: dir }).status, "outdated");
  // A read error (stateDir is a file, not a directory) is fail-closed => error (never accepted).
  const fileAsDir = path.join(tmp(), "not-a-dir"); fs.writeFileSync(fileAsDir, "x");
  assert.equal(evaluateConsent({ stateDir: fileAsDir }).status, "error");
  assert.equal(consentIsAccepted(fileAsDir), false);
});

test("acceptConsent validates checkbox/version/hash and fails closed on write failure", () => {
  const dir = tmp();
  assert.throws(() => acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: false }), /勾选/);
  assert.throws(() => acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH }), /勾选/);
  assert.throws(() => acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: "bad", checkbox: true }), /条款已更新/);
  assert.throws(() => acceptConsent({ stateDir: dir, version: "x", hash: TERMS_HASH, checkbox: true }), /条款已更新/);
  assert.equal(evaluateConsent({ stateDir: dir }).status, "required");
  // Write failure: consent.json path is a directory => atomic rename fails => throw + still not accepted.
  const dir2 = tmp(); fs.mkdirSync(path.join(dir2, CONSENT_FILE));
  assert.throws(() => acceptConsent({ stateDir: dir2, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true }), /写入失败/);
  assert.notEqual(evaluateConsent({ stateDir: dir2 }).status, "accepted");
});

test("decline persists; re-accept clears decline; restart still accepted; consentView exposes only public terms + own record", () => {
  const dir = tmp();
  acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  declineConsent({ stateDir: dir });
  assert.equal(evaluateConsent({ stateDir: dir }).status, "declined");
  assert.equal(fs.existsSync(path.join(dir, CONSENT_FILE)), false);
  assert.ok(fs.existsSync(path.join(dir, DECLINED_FILE)));
  assert.equal(consentIsAccepted(dir), false);
  acceptConsent({ stateDir: dir, version: TERMS_VERSION, hash: TERMS_HASH, checkbox: true });
  assert.equal(evaluateConsent({ stateDir: dir }).status, "accepted");
  assert.equal(fs.existsSync(path.join(dir, DECLINED_FILE)), false, "accept clears the stale decline marker");
  // Simulate restart: a fresh evaluation reads the same file.
  assert.equal(evaluateConsent({ stateDir: dir }).status, "accepted");
  // Stale decline marker (old hash) together with a valid accept record => accepted wins.
  fs.writeFileSync(path.join(dir, DECLINED_FILE), JSON.stringify({ version: "old", hash: "old", declinedAt: "x" }));
  assert.equal(evaluateConsent({ stateDir: dir }).status, "accepted");
  const view = consentView(dir);
  assert.equal(view.status, "accepted"); assert.equal(view.termsVersion, TERMS_VERSION); assert.equal(view.termsHash, TERMS_HASH);
  assert.equal(view.terms.length, 5); assert.equal(view.consent.hash, TERMS_HASH);
});
