// Bundled UI font tests (user rule 2026-12-31 23:09): Noto Sans SC (SIL OFL 1.1) served same-origin from the plugin
// package; injected @font-face + font-family; no proprietary system font names; package ships the assets.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const FONT_REL = path.join("assets", "fonts", "NotoSansSC-VF.woff2");
const OFL_REL = path.join("assets", "fonts", "OFL.txt");
const FONT_ROUTE_PATH = "/api/prw-progress/fonts/noto-sans-sc.woff2";

function makeHost() {
  const routes = new Map();
  const webServer = { register(def) { routes.set(def.path, def.handler); return () => { routes.delete(def.path); }; } };
  const services = { webServer, sessions: { get: () => undefined }, workingDirectory: { get: () => null, defaultDirectory: null } };
  const hostCtx = { webServer, get(n) { return services[n]; }, effect() {} };
  const ctx = {
    logger: { info() {}, warn() {} },
    on() { return () => {}; },
    effect() { return () => {}; },
    inject(_deps, cb) { cb(hostCtx); return () => {}; },
    get(n) { return services[n]; },
  };
  return { ctx, routes };
}

async function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prw-font-host-"));
  const prwHome = path.join(root, "prw-home"); fs.mkdirSync(prwHome, { recursive: true });
  const h = makeHost();
  let tokenCalls = 0;
  const { apply } = await import("../index.js?font-route-test=" + Date.now());
  apply(h.ctx, {
    prwHome, fetchImpl: async () => ({ status: 404, json: async () => ({}) }),
    tokenProvider: () => { tokenCalls++; return { token: "never", source: "test" }; }, now: () => Date.now(),
    setIntervalFn: (fn, ms) => ({ fn, ms, unref() {}, cleared: false }), clearIntervalFn() {},
    setTimeoutFn: (fn, ms) => ({ fn, ms, unref() {}, cleared: false }), clearTimeoutFn() {},
    taskScanIntervalMs: 60000, requestTimeoutMs: 5000,
  });
  async function request(method, pathWithQuery, headers = {}) {
    const u = new URL(pathWithQuery, "http://127.0.0.1"); const handler = h.routes.get(u.pathname);
    if (!handler) return { status: 404, headers: {}, body: Buffer.alloc(0), noRoute: true };
    const req = { method, url: pathWithQuery, headers: { host: "127.0.0.1", ...headers } };
    const res = {
      status: 0, headers: {}, chunks: [],
      writeHead(s, hdrs) { this.status = s; this.headers = Object.fromEntries(Object.entries(hdrs || {}).map(([k, v]) => [k.toLowerCase(), String(v)])); },
      end(s) { if (s !== undefined && s !== null) this.chunks.push(Buffer.isBuffer(s) ? s : Buffer.from(String(s))); },
    };
    await handler(req, res);
    return { status: res.status, headers: res.headers, body: Buffer.concat(res.chunks) };
  }
  return { h, request, tokenCalls: () => tokenCalls };
}

test("font asset: NotoSansSC-VF.woff2 (7,783,644 bytes, sha256 98D4A6E7...) + OFL.txt (SIL OFL 1.1) are bundled unchanged; package.json ships assets and stays 0.6.0", () => {
  const asset = path.join(REPO, FONT_REL);
  assert.ok(fs.existsSync(asset), "font asset exists");
  const buf = fs.readFileSync(asset);
  assert.equal(buf.length, 7783644);
  assert.equal(crypto.createHash("sha256").update(buf).digest("hex").toUpperCase(), "98D4A6E744117D4B7908E7C6350292E5195EFD5D78246DB6D6A0A88AE21AB736");
  assert.equal(buf.subarray(0, 4).toString("latin1"), "wOF2", "real WOFF2 signature");
  const ofl = fs.readFileSync(path.join(REPO, OFL_REL), "utf8");
  assert.ok(ofl.includes("SIL OPEN FONT LICENSE") && ofl.includes("Version 1.1"), "OFL 1.1 full text");
  assert.ok(ofl.includes("Adobe") && /Reserved Font Name/i.test(ofl), "copyright + reserved font name notice present");
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.6.0", "version stays 0.6.0");
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes("assets"), "package.json files includes assets (npm pack ships the font + OFL)");
});

test("Host font route: GET/HEAD 200, font/woff2 + immutable cache + content-length, exact bytes/hash, no consent gate, POST 405, cross-origin 403, missing asset 404", async () => {
  const e = await makeEnv();
  const asset = fs.readFileSync(path.join(REPO, FONT_REL));
  assert.ok(e.h.routes.has(FONT_ROUTE_PATH), "exact font route registered");
  // No consent has been accepted in this fresh prwHome; the public font still loads (not behind the consent gate).
  const g = await e.request("GET", FONT_ROUTE_PATH);
  assert.equal(g.status, 200);
  assert.equal(g.headers["content-type"], "font/woff2");
  assert.equal(g.headers["cache-control"], "public, max-age=31536000, immutable");
  assert.equal(g.headers["content-length"], String(asset.length));
  assert.equal(g.body.length, asset.length, "served body byte length matches the bundled asset");
  assert.ok(g.body.equals(asset), "served bytes equal assets/fonts/NotoSansSC-VF.woff2 byte for byte");
  assert.equal(crypto.createHash("sha256").update(g.body).digest("hex").toUpperCase(), "98D4A6E744117D4B7908E7C6350292E5195EFD5D78246DB6D6A0A88AE21AB736");
  assert.equal(e.tokenCalls(), 0, "font route never touches credentials");
  const hd = await e.request("HEAD", FONT_ROUTE_PATH);
  assert.equal(hd.status, 200); assert.equal(hd.headers["content-type"], "font/woff2"); assert.equal(hd.headers["content-length"], String(asset.length)); assert.equal(hd.body.length, 0, "HEAD has no body");
  const post = await e.request("POST", FONT_ROUTE_PATH);
  assert.equal(post.status, 405); assert.equal(post.headers.allow, "GET, HEAD");
  const evil = await e.request("GET", FONT_ROUTE_PATH, { origin: "https://evil.example" });
  assert.equal(evil.status, 403, "cross-origin request rejected");
  // no arbitrary file path surface: another path under the fonts directory is not registered by this route
  const other = await e.request("GET", "/api/prw-progress/fonts/other.woff2");
  assert.equal(other.noRoute, true, "only the single exact asset path is registered");
  const traversal = await e.request("GET", FONT_ROUTE_PATH + "/../../package.json");
  assert.equal(traversal.noRoute === true || traversal.status === 404 || traversal.status === 200 && false, true, "no traversal route");
  // missing asset tolerance -> 404 (simulated by making the single font read fail; file itself is untouched)
  const orig = fs.readFileSync;
  fs.readFileSync = function (p, ...rest) { if (typeof p === "string" && p.endsWith("NotoSansSC-VF.woff2")) { const err = new Error("ENOENT"); err.code = "ENOENT"; throw err; } return orig.call(fs, p, ...rest); };
  try {
    const miss = await e.request("GET", FONT_ROUTE_PATH);
    assert.equal(miss.status, 404, "missing asset yields 404");
    const missHead = await e.request("HEAD", FONT_ROUTE_PATH);
    assert.equal(missHead.status, 404);
  } finally { fs.readFileSync = orig; }
  const again = await e.request("GET", FONT_ROUTE_PATH);
  assert.equal(again.status, 200, "route still serves after the simulated miss is restored");
});

test("client.js font wiring: injected @font-face (bundled route, woff2, 100-900, swap) + root/control font stack; no proprietary font names", () => {
  const src = fs.readFileSync(path.join(REPO, "client.js"), "utf8");
  const must = [
    "@font-face { font-family: \"Noto Sans SC\"; src: url(\"/api/prw-progress/fonts/noto-sans-sc.woff2\") format(\"woff2\"); font-weight: 100 900; font-style: normal; font-display: swap; }",
    "[data-prw-root], [data-prw-root] button, [data-prw-root] input, [data-prw-root] select, [data-prw-root] textarea, [data-prw-root] summary, [data-prw-root] option, [data-prw-root] code, [data-prw-root] pre { font-family: \"Noto Sans SC\", \"Source Han Sans SC\", \"Noto Sans CJK SC\", sans-serif;",
    "font-synthesis: weight style",
    "font-optical-sizing: auto",
  ];
  for (const m of must) assert.ok(src.includes(m), "client.js includes: " + m.slice(0, 80));
  assert.ok(!/data:font|fonts\.googleapis|fonts\.gstatic|\/\/cdn/i.test(src), "no CDN/data-URL/external font source");
  for (const bad of ["Microsoft YaHei", "Segoe UI", "Consolas", "Cascadia", "PingFang", "Arial", "Helvetica", "Menlo", "Monaco", "system-ui"]) {
    assert.equal(src.includes(bad), false, "no proprietary/system font name in client.js: " + bad);
  }
  // font-family declarations only use the bundled font + open/generic fallbacks
  const families = [...src.matchAll(/font-family:\s*([^;}]+)/g)].map((m) => m[1]);
  assert.ok(families.length >= 2, "font-family declarations present");
  for (const fam of families) {
    if (fam.includes("var(")) continue;
    for (const bad of ["Microsoft YaHei", "Segoe UI", "Consolas", "Cascadia", "PingFang", "Arial", "Menlo", "Monaco", "Helvetica"]) assert.equal(fam.includes(bad), false, "font stack clean: " + fam);
  }
});
