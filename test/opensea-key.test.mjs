// The OpenSea key: clear messages, safe checks, and a warning before it expires.

import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPaste } from "../src/prompt.mjs";
import { KeyProblem, checkNewKey, createInstantKey, createKeyWatch, describeKey, isApiKeyShape, isPastedTwice, keyInfo, otherCase, readRealDrop, retryAfterSeconds } from "../src/opensea-key.mjs";

const HOUR = 3600_000;
const T0 = Date.parse("2026-12-15T12:00:00Z");
async function withFetch(fake, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try { return await fn(); } finally { globalThis.fetch = real; }
}

test("429 becomes a short message with OpenSea's own wait time", async () => {
  const answer = (h) => async () => Response.json({ errors: ["Key creation rate limit exceeded."] }, { status: 429, headers: h });
  const e1 = await withFetch(answer({ "retry-after": "7200" }), () => createInstantKey().catch((e) => e));
  assert.ok(e1 instanceof KeyProblem);
  assert.match(e1.message, /wait 2 hours/);
  assert.equal(e1.retryAfterS, 7200);
  assert.match((await withFetch(answer({}), () => createInstantKey().catch((e) => e))).message, /didn't say how long/);
  assert.equal(retryAfterSeconds("Tue, 15 Dec 2026 12:01:00 GMT", T0), 60);
  assert.equal(retryAfterSeconds("soon", T0), null);
});

test("keyInfo: valid, refused, and a fault that isn't 'expired'", async () => {
  assert.deepEqual(await withFetch(async (url, init) => { assert.ok(url.endsWith("/auth/keys/info")); assert.equal(init.headers["X-API-KEY"], "k"); return Response.json({ expires_at: "x", rate_limits: { read: "600/h" } }); }, () => keyInfo("k")), { valid: true, expiresAt: "x", rateLimits: { read: "600/h" } });
  assert.deepEqual(await withFetch(async () => new Response("", { status: 401 }), () => keyInfo("k")), { valid: false, reason: null, ref: null });
  assert.equal((await withFetch(async () => Response.json({ errors: ["Invalid API key"] }, { status: 401 }), () => keyInfo("abc123"))).reason, "Invalid API key");
  assert.equal((await withFetch(async () => Response.json({ errors: ["bad key abc123"] }, { status: 401 }), () => keyInfo("abc123"))).reason, null, "never repeats the key");
  for (const status of [403, 429, 503]) await assert.rejects(withFetch(async () => new Response("", { status }), () => keyInfo("k")), KeyProblem);
});

function watch({ leftH = 12, valid = true, key = "k".repeat(32) } = {}) {
  const w = { now: T0, infos: 0, said: [], key, expiresAt: leftH === null ? null : new Date(T0 + leftH * HOUR).toISOString(), valid };
  w.k = createKeyWatch({
    read: () => w.key, now: () => w.now, notify: async (t) => { w.said.push(t); },
    info: async (k) => { w.infos++; w.asked = k; if (w.down) throw new KeyProblem("down"); return w.valid ? { valid: true, expiresAt: w.expiresAt } : { valid: false }; },
  });
  w.run = async (hours) => { for (let m = 0; m < hours * 60; m++) { w.now += 60_000; await w.k.tick(); } };
  return w;
}

test("the bot warns once, right as the key enters its last 24 hours, then once a day", async () => {
  const w = watch({ leftH: 50 });
  await w.k.tick();
  await w.run(25.9);
  assert.deepEqual(w.said, []);
  await w.run(0.2);
  assert.equal(w.said.length, 1);
  assert.match(w.said[0], /expires 2026-12-17 14:00 UTC.*npm run opensea:save-key$/);
  await w.run(20);
  assert.equal(w.said.length, 1);
  assert.ok(w.infos < 12, `asks OpenSea rarely (${w.infos})`);
});

test("it warns about a refused key, stays quiet without a date, a key or a connection, and picks up a new key", async () => {
  const bad = watch({ valid: false });
  await bad.k.tick();
  assert.match(bad.said[0], /has expired or was revoked/);
  bad.key = "n".repeat(32); bad.valid = true; bad.expiresAt = null;
  await bad.run(30);
  assert.deepEqual([bad.asked, bad.said.length], [bad.key, 1]);
  for (const w of [watch({ leftH: null }), watch({ key: "", valid: false }), Object.assign(watch({ valid: false }), { down: true })]) {
    await w.k.tick();
    await w.run(3);
    assert.deepEqual(w.said, []);
  }
});

test("a pasted private key is never taken for an API key", () => {
  assert.equal(isApiKeyShape("ab12".repeat(8)), true);
  for (const bad of ["ab12".repeat(16), "0x" + "ab12".repeat(16), "", "short", "has spaces in the middle of it", "12345678:" + "A".repeat(35)]) assert.equal(isApiKeyShape(bad), false, bad);
});

test("pasted text is cleaned: paste codes, spaces and line breaks", () => {
  const k = "3f9c1a7be2d04c58a6b1e90d7c24f85a";
  for (const t of [k, `\u001b[200~${k}\u001b[201~`, ` ${k}\n`, `\r\n\t${k.slice(0, 9)} \n${k.slice(9)}\u00a0`, `\ufeff${k}\u200b`]) assert.equal(cleanPaste(t), k);
  assert.equal(describeKey(k), "32 characters, only 0-9 and a-f, in small letters");
  assert.match(describeKey(k.toUpperCase()), /in CAPITALS$/);
  assert.match(describeKey(k.slice(0, 16) + k.slice(16).toUpperCase()), /mixed/);
  assert.deepEqual([otherCase(k), otherCase(k.toUpperCase()), otherCase("1234"), otherCase("xyz_A")], [k.toUpperCase(), k, null, null]);
  assert.equal(isPastedTwice(k + k), true);
  for (const one of [k, k + k.slice(1) + "0"]) assert.equal(isPastedTwice(one), false);
});

test("a brand-new key is tried again for about a minute, then given up on", async () => {
  let n = 0, waited = 0;
  const sleep = async (ms) => { waited += ms; };
  const k = "_key_"; // no letter case to swap
  assert.deepEqual(await checkNewKey(k, { sleep, info: async () => ({ valid: ++n === 3 }) }), { valid: true, key: k });
  assert.deepEqual([n, waited], [3, 40_000]);
  n = 0; waited = 0;
  assert.equal((await checkNewKey(k, { sleep, info: async () => { n++; return { valid: false }; } })).valid, false);
  assert.deepEqual([n, waited], [4, 60_000]);
  await assert.rejects(checkNewKey("k", { sleep, info: async () => { throw new KeyProblem("busy"); } }), /busy/);
});

test("a key copied in the wrong letter case is found and returned in the right one", async () => {
  const k = "3f9c1a7be2d04c58a6b1e90d7c24f85a", asked = [];
  for (const [pasted, right] of [[k.toUpperCase(), k], [k, k.toUpperCase()], [k, k]]) {
    assert.equal((await checkNewKey(pasted, { info: async (x) => { asked.push(x); return { valid: x === right }; } })).key, right);
  }
  assert.equal(asked.length, 5, "the other case is tried only after a refusal");
});

test("the request: OpenSea's documented URL and header, then one drop as a second opinion", async () => {
  const sent = [];
  const fake = (second, headers = {}) => async (url, init) => {
    sent.push([init.method || "GET", url, init.headers["X-API-KEY"]]);
    return url.endsWith("/auth/keys/info") ? Response.json({ errors: ["Invalid API key"] }, { status: 401 }) : new Response("{}", { status: second, headers });
  };
  assert.deepEqual(await withFetch(fake(200), () => keyInfo("abc123")), { valid: true, expiresAt: null, rateLimits: {} });
  assert.deepEqual(sent, [["GET", "https://api.opensea.io/api/v2/auth/keys/info", "abc123"], ["GET", "https://api.opensea.io/api/v2/drops?type=upcoming&limit=1", "abc123"]]);
  assert.deepEqual(await withFetch(fake(401, { "cf-ray": "abc" }), () => keyInfo("abc123")), { valid: false, reason: "Invalid API key", ref: "abc" });
  await assert.rejects(withFetch(fake(200, { "cf-cache-status": "HIT" }), () => keyInfo("abc123")), KeyProblem, "a cached answer proves nothing");
  await assert.rejects(withFetch(fake(503), () => keyInfo("abc123")), KeyProblem);
});

test("reading a real drop: a stored copy never counts as proof that the key works", async () => {
  const contract = `0x${"1".repeat(40)}`;
  const fake = (cache, status = 200) => async (url, init) => {
    assert.equal(init.method, undefined, "only reads");
    if (url.includes("/drops?")) return Response.json({ drops: [{ chain: "base", collection_slug: "other" }, { chain: "robinhood", collection_slug: "a" }, { chain: "robinhood", collection_slug: "b" }] }, { headers: { "cf-cache-status": "HIT" } });
    const slug = url.split("/").pop();
    return Response.json({ chain: "robinhood", collection_name: `Drop ${slug}\x1b[31m`, contract_address: contract, stages: [{}, {}], is_minting: true }, { status, headers: { "cf-cache-status": cache[slug] } });
  };
  assert.deepEqual(await withFetch(fake({ a: "HIT", b: "BYPASS" }), () => readRealDrop("k")), { name: "Drop b[31m", chain: "robinhood", contract, stages: 2, minting: true });
  assert.equal(await withFetch(fake({ a: "HIT", b: "STALE" }), () => readRealDrop("k")), null);
  await assert.rejects(withFetch(fake({ a: "BYPASS" }, 401), () => readRealDrop("k")), /refused the key/);
});
