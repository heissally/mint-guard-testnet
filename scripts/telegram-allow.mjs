// Milestone 4, step 3: add a Telegram account to the bot's allowlist.
//
// Usage: npm run telegram:allow
//
//   1. shows a one-time code HERE, in your terminal;
//   2. waits (up to 5 minutes) for someone to send that code to the bot in a
//      private chat. Only a message with the code counts: a stranger who finds
//      the bot never sees it. Other messages are ignored and not answered;
//   3. shows whose account sent it and asks you to confirm;
//   4. saves that Telegram user ID in .env as ALLOWED_TELEGRAM_IDS (never in
//      the repo), and the bot replies "You're on the allowlist" to that chat.
// Messages sent to the bot before this started are skipped.

import { ask } from "../src/prompt.mjs";
import { setEnvValue } from "../src/env-file.mjs";
import { TOKEN_ENV, telegram } from "../src/telegram.mjs";
import { ALLOWED_ENV, addAllowedId, matchAllowMessage, newAllowCode, parseAllowedIds } from "../src/allowlist.mjs";

const WAIT_MS = 5 * 60 * 1000;
const token = process.env[TOKEN_ENV];
if (!token) throw new Error(`${TOKEN_ENV} is not in .env. Run npm run telegram:token first.`);
const allowed = parseAllowedIds(process.env[ALLOWED_ENV]);

const me = await telegram(token, "getMe");
const hook = await telegram(token, "getWebhookInfo");
if (hook.url) throw new Error("This bot has a webhook set, so it can't read messages this way. Paste this back.");

// Skip anything sent before now: ask for the latest update only, then start after it.
const backlog = await telegram(token, "getUpdates", { offset: -1, timeout: 0, allowed_updates: ["message"] });
let offset = backlog.length ? backlog[backlog.length - 1].update_id + 1 : 0;
if (offset) await telegram(token, "getUpdates", { offset, timeout: 0 }); // mark the backlog as read

const code = newAllowCode();
console.log(`Bot @${me.username}. Accounts already on the allowlist: ${allowed.length}.`);
console.log(`\nIn Telegram, open a chat with @${me.username} and send it this code:\n\n    ${code}\n`);
console.log("(If the chat is new, press Start first; that message is ignored.) Waiting up to 5 minutes...");

const deadline = Date.now() + WAIT_MS;
let found = null;
let ignored = 0;
while (!found && Date.now() < deadline) {
  let updates;
  try {
    updates = await telegram(token, "getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, { timeoutMs: 35000 });
  } catch (err) {
    console.log(`  (network hiccup: ${err.message}; trying again)`);
    await new Promise((r) => setTimeout(r, 2000));
    continue;
  }
  for (const u of updates) {
    offset = u.update_id + 1;
    const match = matchAllowMessage(u, code);
    if (match && !found) found = match;
    else ignored++;
  }
}
if (offset) await telegram(token, "getUpdates", { offset, timeout: 0 }).catch(() => {}); // mark what we read as read
if (ignored) console.log(`  Ignored ${ignored} other message(s) (not the code). The bot didn't answer them.`);
if (!found) {
  console.log("No message with the code arrived in 5 minutes. Nothing was changed; run it again when ready.");
  process.exit(1);
}

console.log(`\nThe code came from: ${found.firstName}${found.username ? ` (@${found.username})` : " (no @username)"}, Telegram user ID ${found.id}.`);
if (allowed.includes(found.id)) {
  console.log("That account is already on the allowlist. Nothing was changed.");
  process.exit(0);
}
const yes = await ask("Is this your account? Type yes to add it to the allowlist: ");
if (yes.trim().toLowerCase() !== "yes") {
  console.log("Nothing was changed.");
  process.exit(0);
}
const updated = addAllowedId(allowed, found.id);
setEnvValue(ALLOWED_ENV, updated.join(","));
await telegram(token, "sendMessage", { chat_id: found.chatId, text: "You're on the allowlist for this bot." }).catch((err) => console.log(`  (Saved, but couldn't send the confirmation message: ${err.message})`));
console.log(`\nSaved: ${ALLOWED_ENV} in .env now has ${updated.length} account(s). It is not in the repo.`);
