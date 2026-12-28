import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { filterBoardMessage, BoardStore, BOARD_KINDS, BOARD_STATUSES } from "../lib/prw-board.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "prw-board-"));

test("board filter: short/long/secret/ad/spam/duplicate blocked; normal criticism with ordinary links passes", () => {
  assert.equal(filterBoardMessage("").ok, false);
  assert.equal(filterBoardMessage("a").code, "too_short");
  assert.equal(filterBoardMessage("  也  ").ok, false);
  assert.equal(filterBoardMessage("字".repeat(801)).code, "too_long");
  assert.equal(filterBoardMessage("token sk-abcdefghijklmnop1234").code, "secret");
  assert.equal(filterBoardMessage("github_pat_" + "A".repeat(30)).code, "secret");
  assert.equal(filterBoardMessage("-----BEGIN RSA PRIVATE KEY----- abc").code, "secret");
  assert.equal(filterBoardMessage("api_key: abcdef123456").code, "secret");
  assert.equal(filterBoardMessage("加微信 领取课程").code, "ad");
  assert.equal(filterBoardMessage("刷单 兼职日结 联系我").code, "ad");
  assert.equal(filterBoardMessage("aaaaaaaaaaaa").code, "spam");
  assert.equal(filterBoardMessage("哈哈".repeat(60)).code, "spam");
  // Normal criticism and ordinary links must NOT be blocked.
  for (const okText of [
    "这个设计真的很难用，建议把设置页的开关分组再简化一下。",
    "证据池打不开 https://example.com/docs/guide?id=1 这个链接，麻烦看一下。",
    "自动上传我不想开，能不能默认关闭？另外报错信息太长了。",
    "我觉得这版比之前清楚很多，但项目进度页的说明还是有点绕。",
  ]) assert.equal(filterBoardMessage(okText).ok, true, `expected pass: ${okText}`);
  const existing = ["已经发布过的一条建议内容。"];
  assert.equal(filterBoardMessage("已经发布过的一条建议内容。", { existingTexts: existing }).code, "duplicate");
  assert.equal(filterBoardMessage("已经发布过过的一条建议内容。", { existingTexts: existing }).ok, true);
  assert.deepEqual([...BOARD_KINDS], ["idea", "bug", "question"]);
  assert.deepEqual([...BOARD_STATUSES], ["new", "read", "done"]);
});

test("board store: blocked never stores raw text (only reason/time), accepted persists, status transitions, restart read-back", () => {
  const ws = tmp();
  let t = "2026-12-28T10:00:00+08:00";
  const store = new BoardStore(ws, { now: () => t });
  const SECRET = "加微信 领取课程 UNIQUE-PRIVATE-MARKER";
  const blocked = store.post({ kind: "idea", text: SECRET });
  assert.equal(blocked.ok, false);
  const filteredRaw = fs.readFileSync(path.join(ws, ".dsh", "prw-board", "filtered.jsonl"), "utf8");
  assert.ok(!filteredRaw.includes("UNIQUE-PRIVATE-MARKER"));
  assert.ok(!filteredRaw.includes("领取课程"));
  const f = JSON.parse(filteredRaw.trim());
  assert.deepEqual(Object.keys(f).sort(), ["code", "reason", "ts"]);
  const messagesFile = path.join(ws, ".dsh", "prw-board", "messages.jsonl");
  assert.equal(fs.existsSync(messagesFile), false, "blocked message is not stored in messages.jsonl");

  const ok1 = store.post({ kind: "bug", text: "设置页开关点了没反应，麻烦修一下。" });
  assert.equal(ok1.ok, true); assert.equal(ok1.message.status, "new");
  t = "2026-12-28T10:01:00+08:00";
  assert.equal(store.post({ kind: "bug", text: "设置页开关点了没反应，麻烦修一下。" }).code, "duplicate");
  const ok2 = store.post({ kind: "question", text: "证据池会保存我点开的文件路径吗？" });
  assert.equal(ok2.ok, true);
  // dup check is whitespace-normalized
  assert.equal(store.post({ kind: "bug", text: "  设置页开关点了没反应，麻烦修一下。 " }).code, "duplicate");

  let read = store.read();
  assert.equal(read.messages.length, 2);
  assert.equal(read.messages[0].text, "证据池会保存我点开的文件路径吗？", "newest first");
  assert.equal(read.filtered.length, 3, "each blocked attempt (ad, duplicate, whitespace-duplicate) records only reason+code+time");
  assert.ok(read.filtered.every(f => !JSON.stringify(f).includes("UNIQUE-PRIVATE-MARKER") && !JSON.stringify(f).includes("设置页")));
  assert.deepEqual(Object.keys(read.filtered[0]).sort(), ["code", "reason", "ts"]);

  store.setStatus(ok1.message.id, "read");
  store.setStatus(ok1.message.id, "done");
  assert.throws(() => store.setStatus(ok1.message.id, "nope"), /invalid status/);
  assert.throws(() => store.setStatus("missing", "read"), /not found/);
  // Restart: new store instance reads the same files.
  const reopened = new BoardStore(ws).read();
  assert.equal(reopened.messages.find(m => m.id === ok1.message.id).status, "done");
  assert.equal(reopened.messages.find(m => m.id === ok2.message.id).status, "new");
  // filtered records never appear in messages
  assert.ok(reopened.messages.every(m => !m.text.includes("UNIQUE-PRIVATE-MARKER")));
});
