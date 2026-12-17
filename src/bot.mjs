// The Telegram bot's logic: who it answers and what it says.
// No network here: the caller passes readWallet() for chain reads and
// dropCommand() (src/drop-commands.mjs), and sends the replies this returns. Tested in test/bot.test.mjs.
//
// Rules:
// - Answers only allowed Telegram user IDs, only in private chats. Everyone
//   else gets NO reply (not even "not allowed"), so the bot reveals nothing.
// - Never handles a key or a key blob. Replies are plain text
//   (no Markdown/HTML), so nothing in them can be read as formatting.
// - Skips messages older than MAX_AGE_S (sent while the bot was off).

import { ethers } from "ethers";
import { NETWORKS } from "./chains.mjs";

export const MAX_AGE_S = 120;

export const COMMANDS = [
  { command: "wallet", description: "Your WL wallet and its mint guard" },
  { command: "balance", description: "Your WL wallet's ETH balance" },
  { command: "adddrop", description: "Add a drop by its contract address" },
  { command: "limits", description: "Set how many to mint and your top price" },
  { command: "confirm", description: "Confirm a drop's limits" },
  { command: "approve", description: "Get a new link to approve a drop" },
  { command: "drops", description: "List your drops" },
  { command: "mint", description: "Mint an approved drop that is already open" },
  { command: "cancel", description: "Cancel a drop" },
  { command: "help", description: "What this bot can do" },
];

const HELP = [
  "Mint Guard (testnet). Commands:",
  "/wallet - your WL wallet and its mint guard",
  "/balance - your WL wallet's ETH balance",
  "/adddrop - add a drop by its contract address",
  "/limits - set how many to mint and your top price",
  "/confirm - confirm a drop's limits and get its approval link",
  "/approve - get a new approval link",
  "/drops - list your drops and what each one needs",
  "/mint - mint an approved drop that is already open",
  "/cancel - cancel a drop and erase its approval",
  "",
  "Once your wallet approves a drop, I remind you, mint it when it opens and tell you how it went.",
  "",
  "This bot never asks for your private key or seed phrase. Never send them here.",
].join("\n");

const DROP_COMMANDS = ["adddrop", "limits", "confirm", "approve", "drops", "mint", "cancel"];
const KNOWN = ["start", "help", "wallet", "balance", ...DROP_COMMANDS];
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function createBot({ allowedIds, users, readWallet, dropCommand, nowS = () => Math.floor(Date.now() / 1000) }) {
  const allowed = new Set(allowedIds);

  // Returns { replies: [{ chat_id, text }], deletes: [{ chat_id, message_id }], log } for one update.
  async function handle(update) {
    const m = update && update.message;
    if (!m || !m.from || !m.chat) return { replies: [], deletes: [], log: "ignored: not a message" };
    const id = String(m.from.id);
    if (m.chat.type !== "private" || m.chat.id !== m.from.id || m.from.is_bot !== false || !allowed.has(id)) {
      return { replies: [], deletes: [], log: "ignored: not an allowed account in a private chat" };
    }
    if (typeof m.date !== "number" || nowS() - m.date > MAX_AGE_S) return { replies: [], deletes: [], log: "ignored: an old message from before the bot started" };
    const text = typeof m.text === "string" ? m.text.trim() : "";
    const cmd = (text.match(/^\/([a-z]+)(@[A-Za-z0-9_]+)?(\s|$)/) || [])[1];
    const say = (reply) => ({ replies: [{ chat_id: m.chat.id, text: reply }], deletes: [], log: KNOWN.includes(cmd) ? `answered /${cmd}` : "answered an unknown command or message" }); // never the user's own words
    if (looksLikeSecret(text)) {
      return {
        replies: [{ chat_id: m.chat.id, text: "That looks like a private key or seed phrase, so I deleted your message. Never send one to any bot or chat. If it was a real key, treat that wallet as exposed and move its funds." }],
        deletes: [{ chat_id: m.chat.id, message_id: m.message_id }],
        log: "deleted a message that looked like a private key or seed phrase (not logged)",
      };
    }
    if (cmd === "start" || cmd === "help") return say(HELP);
    if (!KNOWN.includes(cmd)) return say(`I don't know that one.\n\n${HELP}`);

    const user = users[id];
    if (!user) return say("No WL wallet is linked to your account yet. (Setup: npm run bot:link on the server.)");
    const net = NETWORKS[user.network];

    if (cmd === "wallet") {
      return say([
        `Your WL wallet (${net.name}):`,
        user.wallet,
        "",
        `Mint guard id: ${user.guard}`,
        "(an id, not a wallet: never send funds to it)",
        `Spending ceiling: ${ethers.utils.formatEther(user.maxSpendWei)} ETH per mint, fixed in the guard's code`,
        `Vault: ${short(user.vault)}`,
        `Guard code: ${user.cid}`,
        "",
        `${net.explorer}/address/${user.wallet}`,
      ].join("\n"));
    }

    if (DROP_COMMANDS.includes(cmd)) return say(await dropCommand(cmd, text.split(/\s+/).slice(1), id, user));

    let w;
    try {
      w = await readWallet(user.network, user.wallet);
    } catch {
      return say(`Couldn't reach ${net.name} right now. Try again in a minute.`);
    }
    return say([
      `WL wallet ${short(user.wallet)} on ${net.name}:`,
      `${ethers.utils.formatEther(w.balance)} ETH`,
      w.pending > w.nonce ? `${w.pending - w.nonce} transaction(s) still pending` : "No transaction pending",
      `Spending ceiling: ${ethers.utils.formatEther(user.maxSpendWei)} ETH per mint`,
    ].join("\n"));
  }

  return { handle };
}

// A 64-hex private key, or a run of 12 or more BIP-39 English words (a seed phrase).
export function looksLikeSecret(text) {
  if (/(^|[^0-9a-fA-F])(0x)?[0-9a-fA-F]{64}([^0-9a-fA-F]|$)/.test(text)) return true;
  let run = 0;
  for (const w of text.toLowerCase().split(/[^a-z]+/).filter(Boolean)) {
    run = ethers.wordlists.en.getWordIndex(w) >= 0 ? run + 1 : 0;
    if (run >= 12) return true;
  }
  return false;
}
