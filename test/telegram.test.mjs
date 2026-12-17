// Milestone 4: the Telegram helpers. No real Telegram: fetch is faked.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBotTokenShape, botIdFromToken, telegram, TELEGRAM_API } from "../src/telegram.mjs";
import { hasEnvValue, setEnvValue } from "../src/env-file.mjs";

const TOKEN = "1234567890:AAHfakeFAKEfake_fake-FAKEfake1234567";

function withFetch(fake, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  return Promise.resolve(fn()).finally(() => { globalThis.fetch = real; });
}

test("token shape: BotFather tokens pass, other things don't", () => {
  assert.equal(isBotTokenShape(TOKEN), true);
  assert.equal(botIdFromToken(TOKEN), "1234567890");
  for (const bad of ["", "1234567890", "abc:AAHfakeFAKEfake_fake-FAKEfake1234567", "1234567890:short", `${TOKEN} `, `${TOKEN}\n`, "0x" + "ab".repeat(32), undefined, 12345]) {
    assert.equal(isBotTokenShape(bad), false, String(bad));
  }
});

test("telegram(): POSTs JSON to the official Bot API and returns result", async () => {
  let seen;
  await withFetch(async (url, init) => { seen = { url, init }; return Response.json({ ok: true, result: { id: 1234567890, is_bot: true } }); }, async () => {
    const r = await telegram(TOKEN, "getMe");
    assert.deepEqual(r, { id: 1234567890, is_bot: true });
  });
  assert.equal(seen.url, `${TELEGRAM_API}/bot${TOKEN}/getMe`);
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["content-type"], "application/json");
});

test("telegram(): errors never contain the token", async () => {
  await withFetch(async (url) => { throw new Error(`connect ECONNREFUSED while fetching ${url}`); }, async () => {
    const err = await telegram(TOKEN, "getMe").catch((e) => e);
    assert.match(err.message, /Could not reach Telegram/);
    assert.ok(!err.message.includes(TOKEN) && !err.message.includes(TOKEN.split(":")[1]));
  });
  await withFetch(async () => Response.json({ ok: false, error_code: 401, description: `Unauthorized for ${TOKEN}` }, { status: 401 }), async () => {
    const err = await telegram(TOKEN, "getMe").catch((e) => e);
    assert.equal(err.status, 401);
    assert.ok(!err.message.includes(TOKEN.split(":")[1]));
  });
  await withFetch(async () => new Response("<html>", { status: 502 }), async () => {
    const err = await telegram(TOKEN, "getMe").catch((e) => e);
    assert.match(err.message, /HTTP 502/);
  });
});

test("telegram(): refuses a malformed token or method without calling out", async () => {
  let called = false;
  await withFetch(async () => { called = true; return Response.json({ ok: true, result: {} }); }, async () => {
    await assert.rejects(telegram("nope", "getMe"), /doesn't look like a BotFather token/);
    await assert.rejects(telegram(TOKEN, "getMe/../x"), /Bad Bot API method/);
  });
  assert.equal(called, false);
});

test("setEnvValue: replaces or adds one line, keeps the rest, chmod 600", () => {
  const dir = mkdtempSync(join(tmpdir(), "envtest-"));
  const path = join(dir, ".env");
  writeFileSync(path, "LIT_USAGE_KEY=abc\nOTHER=1");
  assert.equal(hasEnvValue("TELEGRAM_BOT_TOKEN", path), false);
  setEnvValue("TELEGRAM_BOT_TOKEN", TOKEN, path);
  assert.equal(readFileSync(path, "utf8"), `LIT_USAGE_KEY=abc\nOTHER=1\nTELEGRAM_BOT_TOKEN=${TOKEN}\n`);
  assert.equal(hasEnvValue("TELEGRAM_BOT_TOKEN", path), true);
  setEnvValue("TELEGRAM_BOT_TOKEN", "999:$&$1$`", path); // replacement patterns are written literally
  assert.equal(readFileSync(path, "utf8"), "LIT_USAGE_KEY=abc\nOTHER=1\nTELEGRAM_BOT_TOKEN=999:$&$1$`\n");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.throws(() => setEnvValue("TELEGRAM_BOT_TOKEN", "a\nEVIL=1", path), /one line/);
  assert.throws(() => setEnvValue("bad name", "x", path), /Bad .env name/);
});
