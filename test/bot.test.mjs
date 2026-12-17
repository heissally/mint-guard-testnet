// Milestone 4: the bot's logic, the user links and reading .env selectively.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import { createBot, looksLikeSecret, MAX_AGE_S } from "../src/bot.mjs";
import { loadUsers, saveUser } from "../src/users.mjs";
import { readEnvValues } from "../src/env-file.mjs";

const ME = "55512345";
const STRANGER = "66612345";
const NOW = 1_800_000_000;
const user = {
  network: "testnet",
  chainId: 46630,
  wallet: ethers.utils.getAddress("0x" + "a1".repeat(20)),
  guard: ethers.utils.getAddress("0x" + "b2".repeat(20)),
  cid: "Qm" + "T".repeat(44),
  maxSpendWei: "1000000000000000",
  vault: ethers.utils.getAddress("0x" + "c3".repeat(20)),
  linkedAt: "2026-12-15T13:30:00.000Z",
};
const msg = (text, { from = ME, chat, date = NOW - 1, isBot = false, id = 9 } = {}) => ({
  update_id: 1,
  message: { message_id: id, date, text, from: { id: Number(from), is_bot: isBot, first_name: "x" }, chat: chat || { id: Number(from), type: "private" } },
});

function makeBot({ users = { [ME]: user }, readWallet } = {}) {
  const reads = [];
  const bot = createBot({
    allowedIds: [ME],
    users,
    nowS: () => NOW,
    readWallet: readWallet || (async (network, address) => { reads.push([network, address]); return { balance: ethers.utils.parseEther("0.0123"), nonce: 4, pending: 4 }; }),
  });
  return { bot, reads };
}
const textOf = (out) => out.replies.map((r) => r.text).join("\n---\n");

test("strangers, groups, bots and old messages get no reply at all", async () => {
  const { bot, reads } = makeBot();
  for (const u of [
    msg("/wallet", { from: STRANGER }),
    msg("/balance", { from: STRANGER }),
    msg("/start", { from: STRANGER }),
    msg("/wallet", { chat: { id: -100777, type: "group" } }),
    msg("/wallet", { chat: { id: Number(STRANGER), type: "private" } }),
    msg("/wallet", { isBot: true }),
    msg("/wallet", { date: NOW - MAX_AGE_S - 1 }),
    { update_id: 2, edited_message: msg("/wallet").message },
    {},
    null,
  ]) {
    const out = await bot.handle(u);
    assert.deepEqual(out.replies, [], JSON.stringify(u));
    assert.deepEqual(out.deletes, []);
  }
  assert.equal(reads.length, 0, "no chain reads for anyone not allowed");
});

test("/wallet shows the WL wallet, the guard id (not a wallet) and the ceiling", async () => {
  const { bot, reads } = makeBot();
  const out = await bot.handle(msg("/wallet"));
  assert.equal(out.replies.length, 1);
  assert.equal(out.replies[0].chat_id, Number(ME));
  const t = textOf(out);
  assert.ok(t.includes(user.wallet) && t.includes(user.guard) && t.includes(user.cid));
  assert.match(t, /never send funds to it/);
  assert.match(t, /0\.001 ETH per mint/);
  assert.match(t, /Robinhood Chain testnet/);
  assert.ok(t.includes(`https://explorer.testnet.chain.robinhood.com/address/${user.wallet}`));
  assert.equal(reads.length, 0, "/wallet needs no chain read");
  assert.ok((await bot.handle(msg("/wallet@example_test_bot"))).replies.length === 1);
});

test("/balance reads the WL wallet on testnet", async () => {
  const { bot, reads } = makeBot();
  const t = textOf(await bot.handle(msg("/balance")));
  assert.deepEqual(reads, [["testnet", user.wallet]]);
  assert.match(t, /0\.0123 ETH/);
  assert.match(t, /No transaction pending/);
  const pendingBot = makeBot({ readWallet: async () => ({ balance: ethers.BigNumber.from(0), nonce: 4, pending: 5 }) }).bot;
  assert.match(textOf(await pendingBot.handle(msg("/balance"))), /1 transaction\(s\) still pending/);
});

test("/balance when the chain can't be reached: a plain message, no details", async () => {
  const { bot } = makeBot({ readWallet: async () => { throw new Error("connect ECONNREFUSED https://secret-rpc.example/key123"); } });
  const t = textOf(await bot.handle(msg("/balance")));
  assert.match(t, /Couldn't reach Robinhood Chain testnet/);
  assert.ok(!t.includes("secret-rpc") && !t.includes("key123"));
});

test("help, unknown commands and an allowed account with no linked wallet", async () => {
  const { bot } = makeBot();
  assert.match(textOf(await bot.handle(msg("/start"))), /\/wallet.*\n.*\/balance/s);
  assert.match(textOf(await bot.handle(msg("/help"))), /never asks for your private key/);
  assert.match(textOf(await bot.handle(msg("/sweep now"))), /I don't know that one/);
  assert.match(textOf(await bot.handle(msg("hello"))), /I don't know that one/);
  const unlinked = makeBot({ users: {} }).bot;
  assert.match(textOf(await unlinked.handle(msg("/wallet"))), /No WL wallet is linked/);
  assert.match(textOf(await unlinked.handle(msg("/balance"))), /No WL wallet is linked/);
});

test("a pasted private key or seed phrase is deleted and warned about", async () => {
  const { bot, reads } = makeBot();
  const key = ethers.Wallet.createRandom();
  for (const text of [key.privateKey, key.privateKey.slice(2), `my key is ${key.privateKey} ok`, key.mnemonic.phrase, `seed: ${key.mnemonic.phrase}`]) {
    const out = await bot.handle(msg(text, { id: 77 }));
    assert.deepEqual(out.deletes, [{ chat_id: Number(ME), message_id: 77 }], text.slice(0, 10));
    assert.match(textOf(out), /deleted your message/);
    assert.ok(!textOf(out).includes(text) && !out.log.includes(text));
  }
  assert.equal(reads.length, 0);
  // A stranger's pasted key: still no reply (the bot doesn't talk to strangers).
  assert.deepEqual((await bot.handle(msg(key.privateKey, { from: STRANGER }))).replies, []);
});

test("secret detection doesn't flag normal text", () => {
  assert.equal(looksLikeSecret("/balance"), false);
  assert.equal(looksLikeSecret("what is my balance on the testnet right now please tell me soon ok"), false);
  assert.equal(looksLikeSecret(user.wallet), false); // 40 hex: an address, not a key
  assert.equal(looksLikeSecret("0x" + "12ab".repeat(16)), true); // 64 hex is treated as a key (a tx hash looks the same)
});

test("users file: only valid public entries, saved private (chmod 600)", () => {
  const dir = mkdtempSync(join(tmpdir(), "users-"));
  const path = join(dir, "data", "users.json");
  assert.deepEqual(loadUsers(path), {});
  saveUser(ME, user, path);
  assert.deepEqual(loadUsers(path), { [ME]: user });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.throws(() => saveUser("abc", user, path), /Not a Telegram user ID/);
  assert.throws(() => saveUser(ME, { ...user, wrapped: "blob" }, path), /unexpected field/);
  assert.throws(() => saveUser(ME, { ...user, wallet: user.wallet.toLowerCase() }, path), /checksummed/);
  assert.throws(() => saveUser(ME, { ...user, chainId: 4663 }, path), /unknown network/);
  writeFileSync(path, JSON.stringify({ [ME]: { ...user, privateKey: "x" } }));
  assert.throws(() => loadUsers(path), /unexpected field/);
});

test("readEnvValues returns only the names asked for", () => {
  const dir = mkdtempSync(join(tmpdir(), "env-"));
  const path = join(dir, ".env");
  writeFileSync(path, `# comment\nTESTNET_OWNER_KEY=0x${"ab".repeat(32)}\nTELEGRAM_BOT_TOKEN=123:abc\nALLOWED_TELEGRAM_IDS=55512345\nRPC_URL_TESTNET="https://rpc.example"\n`);
  assert.deepEqual(readEnvValues(["TELEGRAM_BOT_TOKEN", "ALLOWED_TELEGRAM_IDS", "RPC_URL_TESTNET", "MISSING"], path), {
    TELEGRAM_BOT_TOKEN: "123:abc",
    ALLOWED_TELEGRAM_IDS: "55512345",
    RPC_URL_TESTNET: "https://rpc.example",
  });
});

test("the log line is always one of the bot's fixed sentences, never the user's words", async () => {
  const FIXED = new Set([
    "ignored: not a message",
    "ignored: not an allowed account in a private chat",
    "ignored: an old message from before the bot started",
    "answered /start", "answered /help", "answered /wallet", "answered /balance",
    "answered an unknown command or message",
    "deleted a message that looked like a private key or seed phrase (not logged)",
  ]);
  const { bot } = makeBot();
  const inputs = ["/mintnow", "/secretword", "hello there", "/wallet extra words", "/balance@example_test_bot", "/abcdef0123", "/Wallet", "0x" + "ab".repeat(32)];
  for (let i = 0; i < 20; i++) inputs.push(ethers.Wallet.createRandom().mnemonic.phrase);
  for (const text of inputs) {
    for (const from of [ME, STRANGER]) {
      const out = await bot.handle(msg(text, { from }));
      assert.ok(FIXED.has(out.log), `unexpected log line: ${out.log}`);
    }
  }
  assert.equal((await bot.handle(msg("/mintnow"))).log, "answered an unknown command or message");
});
