// JSON input compatibility helpers: tolerate UTF-8 BOM, CRLF and surrounding whitespace.
// Reads are lenient about formatting only; structural validation stays with each caller.
import fs from "node:fs";

/** Strip leading BOM(s) and surrounding whitespace; inner CRLF/content is preserved. */
export function stripJsonText(raw) {
  let s = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw ?? "");
  s = s.replace(/^\uFEFF+/, "");
  return s.trim();
}

/** Sanitized parse error with line/column only (never echoes raw file content, which may hold secrets). */
export function describeJsonError(error, text) {
  const msg = String(error?.message ?? error ?? "invalid json");
  const m = /position\s+(\d+)/i.exec(msg);
  if (m) {
    const pos = Math.max(0, Math.min(Number(m[1]) || 0, text.length));
    const before = text.slice(0, pos);
    const lines = before.split(/\r\n|\r|\n/);
    const line = lines.length;
    const col = lines[lines.length - 1].length + 1;
    return `JSON 解析失败（第 ${line} 行第 ${col} 列）`;
  }
  return "JSON 解析失败（语法或结构无效）";
}

/** Parse JSON text leniently about BOM/CRLF/trim. Returns {ok:true,value} or {ok:false,error}. */
export function parseJsonText(raw) {
  const text = stripJsonText(raw);
  if (!text) return { ok: false, error: "JSON 内容为空" };
  try { return { ok: true, value: JSON.parse(text) }; }
  catch (e) { return { ok: false, error: describeJsonError(e, text) }; }
}

/** Read a JSON file leniently. Missing file is reported as {ok:false,missing:true} without throwing. */
export function readJsonFileCompat(file, fsImpl = fs) {
  let raw;
  try { raw = fsImpl.readFileSync(file, "utf8"); }
  catch (e) {
    if (e && e.code === "ENOENT") return { ok: false, missing: true, error: "文件不存在" };
    return { ok: false, missing: false, error: `读取失败（${String(e?.code ?? "EIO").slice(0, 24)}）` };
  }
  const r = parseJsonText(raw);
  return r.ok ? { ok: true, value: r.value } : { ok: false, missing: false, error: r.error };
}
