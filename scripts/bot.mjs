// Milestones 4 to 7: run the Telegram bot (testnet). Stop it with Ctrl+C.
//
// Usage: npm run bot          (on a server, systemd runs it: server/mint-guard.service)
//
// It uses ONLY these from .env (on a server: encrypted secrets, src/settings.mjs): TELEGRAM_BOT_TOKEN, ALLOWED_TELEGRAM_IDS,
// RPC_URL_TESTNET, LIT_USAGE_KEY (it can run the guards, nothing else) and the
// OpenSea API key (to warn before it expires). It never reads a wallet key, and
// it refuses to start if anything that looks like a private key is in its
// environment. Approved drops are minted by the guard in Lit (src/minter.mjs). It answers only allowed accounts (src/bot.mjs); its terminal
// log never shows message text, Telegram IDs or the token.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { ethers } from "ethers";
import { onServer, publicUrl, readSettings } from "../src/settings.mjs";
import { MOVED_PATH } from "../src/server-link.mjs";
import { TOKEN_ENV, telegram } from "../src/telegram.mjs";
import { ALLOWED_ENV, parseAllowedIds } from "../src/allowlist.mjs";
import { loadUsers, USERS_PATH } from "../src/users.mjs";
import { NETWORKS, connect } from "../src/chains.mjs";
import { COMMANDS, createBot } from "../src/bot.mjs";
import { createDropCommands, utc } from "../src/drop-commands.mjs";
import { LEAD_S, createMinter, scrub } from "../src/minter.mjs";
import { createMintIo } from "../src/mint-io.mjs";
import { loadTestStage, readDrop } from "../src/drop-reader.mjs";
import { openDrops } from "../src/drops.mjs";
import { createApprovalServer } from "../src/approval-server.mjs";
import { KEY_ENV, createKeyWatch } from "../src/opensea-key.mjs";

for (const [k, v] of Object.entries(process.env)) {
  if (k === "TESTNET_OWNER_KEY" || /^(0x)?[0-9a-fA-F]{64}$/.test(String(v).trim())) {
    throw new Error(`Refusing to start: ${k} in this process's environment looks like a private key. Start the bot with npm run bot.`);
  }
}
// Two copies of the bot would both start the same mints.
if (existsSync(MOVED_PATH)) throw new Error("Refusing to start: this bot was moved to your server, and only one copy may run. To bring it back here: npm run server -- back");
const env = readSettings([TOKEN_ENV, ALLOWED_ENV, "RPC_URL_TESTNET", "LIT_USAGE_KEY"]);
if (!env.LIT_USAGE_KEY) throw new Error("LIT_USAGE_KEY is missing, so the bot couldn't run your guard.");
const token = env[TOKEN_ENV];
if (!token) throw new Error(`${TOKEN_ENV} is missing. Run npm run telegram:token first.`);
const allowedIds = parseAllowedIds(env[ALLOWED_ENV]);
if (allowedIds.length === 0) throw new Error("Nobody is on the allowlist. Run npm run telegram:allow first.");
const users = loadUsers();

const providers = {};
async function testnet(network) {
  if (network !== "testnet") throw new Error("testnet only for now");
  if (!providers.testnet) providers.testnet = await connect({ ...NETWORKS.testnet, rpcUrl: env.RPC_URL_TESTNET || NETWORKS.testnet.defaultRpc });
  return providers.testnet;
}
async function readWallet(network, address) {
  const p = await testnet(network);
  const [balance, nonce, pending] = await Promise.all([p.getBalance(address), p.getTransactionCount(address, "latest"), p.getTransactionCount(address, "pending")]);
  return { balance, nonce, pending };
}

const nowS = () => Math.floor(Date.now() / 1000);
const drops = openDrops(); // data/drops.db, git-ignored
const stamp = () => new Date().toISOString().slice(11, 19);
// Sends a message, trying three times: a mint's result matters.
async function notify(telegramId, text) {
  for (let i = 1; ; i++) {
    try {
      return await telegram(token, "sendMessage", { chat_id: Number(telegramId), text, link_preview_options: { is_disabled: true } });
    } catch (err) {
      if (i === 3) return console.log(`${stamp()}  could not send a message (${scrub(err.message)}); see /drops`);
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}
// The approval page: on 127.0.0.1 only. On a server, Caddy passes HTTPS requests on to it.
const pageUrl = publicUrl(process.env.PUBLIC_URL);
const approvals = createApprovalServer({
  publicUrl: pageUrl,
  save(q, signature) {
    if (nowS() > Number(q.approval.notAfter) || !drops.approve(q.telegramId, q.dropId, q.approval, signature)) return false;
    console.log(`${stamp()}  an approval was signed and saved`);
    const opens = Number(q.approval.notBefore);
    const open = nowS() >= opens;
    if (open) drops.markAsked(q.dropId, nowS()); // this message asks
    notify(q.telegramId, `Drop ${q.dropId} is approved by your WL wallet: ${q.quantity} NFT(s), at most ${ethers.utils.formatEther(q.approval.maxPricePerNftWei)} ETH each.\n\n${open
      ? `It's already open, so I won't start it by myself. To mint it now: /mint ${q.dropId}`
      : `I'll mint it by myself when it opens, at ${utc(opens)}.\nTo stop it: /cancel ${q.dropId}, until ${LEAD_S} seconds before.`}`);
    return true;
  },
});
const readStages = async (network, nftContract, wallet) => {
  const p = await testnet(network);
  return readDrop({ send: (method, params) => p.send(method, params), nftContract, wallet, testStage: loadTestStage() });
};
const minter = createMinter({
  drops,
  users,
  readDrop: readStages,
  ...createMintIo({ provider: testnet, litUsageKey: env.LIT_USAGE_KEY }),
  keepAwake: !onServer(),
  notify,
  log: (text) => console.log(`${stamp()}  ${text}`),
});
const dropCommand = createDropCommands({ drops, approvals, nowS, readDrop: readStages, mintNow: minter.mintNow });
const bot = createBot({ allowedIds, users, readWallet, dropCommand, nowS });
const me = await telegram(token, "getMe");
if ((await telegram(token, "getWebhookInfo")).url) throw new Error("This bot has a webhook set, so it can't poll. Paste this back.");

// The command menu: shown only in allowed accounts' chats, none for anyone else.
await telegram(token, "deleteMyCommands", {});
for (const id of allowedIds) {
  await telegram(token, "setMyCommands", { commands: COMMANDS, scope: { type: "chat", chat_id: Number(id) } }).catch(() => {});
}

// Warns a day before the OpenSea key expires. It never makes or changes a key.
// Messages go to the first account on the allowlist: whoever runs the bot.
const keyWatch = createKeyWatch({
  read: () => readSettings([KEY_ENV])[KEY_ENV],
  notify: async (text) => {
    console.log(`${stamp()}  sent a message about the OpenSea key`);
    await telegram(token, "sendMessage", { chat_id: Number(allowedIds[0]), text }).catch((err) => console.log(`${stamp()}  could not send a reply: ${err.message}`));
  },
});
const at = await approvals.start();
console.log(`Bot @${me.username} running (testnet). Allowed accounts: ${allowedIds.length}; linked wallets: ${Object.keys(users).length} (${USERS_PATH}).`);
console.log(`Approval page: ${at.address}:${at.port}, ${pageUrl ? `public at ${pageUrl}/approve through Caddy` : "reachable from this computer only"}.`);
// On a Mac, keep it awake while the bot runs. Ends with the bot.
if (process.platform === "darwin") {
  const c = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: true });
  c.on("error", () => console.log("Couldn't keep this Mac awake; turn off sleep yourself."));
  c.unref();
  console.log("Keeping this Mac awake while the bot runs. Closing the lid still puts it to sleep.");
}
console.log("Send it /help in Telegram. Stop with Ctrl+C.\n");

// Ctrl+C, or systemd stopping or restarting the service (SIGTERM).
let stopping = false;
function stop() {
  if (stopping) process.exit(0);
  stopping = true;
  clearInterval(ticker); // start nothing new
  console.log(minter.running()
    ? "\nA mint is running. Waiting for it to finish (Ctrl+C again to quit now; the next start looks up how it ended)..."
    : "\nStopping after the current poll (Ctrl+C again to quit now)...");
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
minter.recover();
const ticker = setInterval(() => {
  try { minter.tick(); } catch { console.log(`${stamp()}  an error while checking the drops (no details shown)`); }
}, 1000);

let offset = 0;
let conflicts = 0;
while (!stopping) {
  keyWatch.tick(); // in the background; does nothing unless a check is due
  let updates;
  const polledAt = Date.now();
  try {
    updates = await telegram(token, "getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, { timeoutMs: 35000 });
    conflicts = 0;
  } catch (err) {
    // 409: someone else is reading this bot's messages, so a second copy is running.
    if (err.status === 409 && ++conflicts >= 3) {
      console.log(`${stamp()}  another copy of this bot is running; stopping this one`);
      process.exitCode = 1;
      if (!stopping) stop();
      continue;
    }
    console.log(`${stamp()}  network hiccup (${err.message}); retrying in 3 s`);
    await new Promise((r) => setTimeout(r, 3000));
    continue;
  }
  // Telegram holds an empty poll open for up to 25 s. If one comes back empty
  // at once, pause a second so the loop can never spin (and Ctrl+C always works).
  if (updates.length === 0 && Date.now() - polledAt < 1000) await new Promise((r) => setTimeout(r, 1000));
  for (const u of updates) {
    offset = u.update_id + 1;
    let out;
    try {
      out = await bot.handle(u);
    } catch {
      out = { replies: [], deletes: [], log: "error while handling a message (no reply sent)" };
    }
    for (const d of out.deletes) await telegram(token, "deleteMessage", d).catch(() => console.log(`${stamp()}  could not delete that message; delete it yourself`));
    for (const r of out.replies) await telegram(token, "sendMessage", { ...r, link_preview_options: { is_disabled: true } }).catch((err) => console.log(`${stamp()}  could not send a reply: ${err.message}`));
    console.log(`${stamp()}  ${out.log}`);
  }
}
await telegram(token, "getUpdates", { offset, timeout: 0 }).catch(() => {}); // mark what we handled as read
await approvals.stop();
await minter.idle();
drops.close();
console.log("Bot stopped.");
