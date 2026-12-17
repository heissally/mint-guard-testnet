// Milestone 4, step 2: save the Telegram bot token in .env, safely.
//
// Usage: npm run telegram:token
//
//   1. asks for the token BotFather gave you, at a hidden prompt (paste it,
//      press Enter; nothing is shown);
//   2. checks it with Telegram's official getMe, which only reads the bot's
//      own public profile, and shows the bot's username and settings;
//   3. saves it in .env as TELEGRAM_BOT_TOKEN (git-ignored, readable by your
//      user only). The token is never printed, logged or sent anywhere but
//      api.telegram.org.
// It sends no message and changes nothing on the bot.

import { execFileSync } from "node:child_process";
import { askHidden, ask } from "../src/prompt.mjs";
import { hasEnvValue, setEnvValue } from "../src/env-file.mjs";
import { TOKEN_ENV, botIdFromToken, isBotTokenShape, telegram } from "../src/telegram.mjs";

// .env must be git-ignored before a secret goes into it.
try {
  execFileSync("git", ["check-ignore", "-q", ".env"]);
} catch {
  throw new Error(".env is not git-ignored here. Stopping: nothing was saved.");
}

if (hasEnvValue(TOKEN_ENV)) {
  const yes = await ask(`.env already has ${TOKEN_ENV}. Replace it? Type yes to continue: `);
  if (yes.trim().toLowerCase() !== "yes") {
    console.log("Nothing was changed.");
    process.exit(0);
  }
}

const token = (await askHidden("Paste the bot token from BotFather (hidden), then press Enter: ")).trim();
if (!isBotTokenShape(token)) throw new Error("That doesn't look like a BotFather token (digits, a colon, then about 35 letters, digits, _ or -). Nothing was saved.");

let me;
try {
  me = await telegram(token, "getMe");
} catch (err) {
  if (err.status === 401 || err.status === 404) throw new Error("Telegram doesn't recognise this token (it may be mistyped or revoked). Nothing was saved.");
  throw err;
}
if (!me || me.is_bot !== true || String(me.id) !== botIdFromToken(token)) throw new Error("Telegram's answer doesn't match this token. Nothing was saved.");

setEnvValue(TOKEN_ENV, token);

console.log(`Telegram knows this token: bot @${me.username} ("${me.first_name}"), bot id ${me.id}.`);
console.log(`  Can be added to groups:     ${me.can_join_groups ? "YES (turn it off: BotFather > /setjoingroups > Disable)" : "no"}`);
console.log(`  Reads all group messages:   ${me.can_read_all_group_messages ? "yes" : "no"}`);
console.log(`  Inline mode:                ${me.supports_inline_queries ? "on (not needed; BotFather > /setinline to turn off)" : "off"}`);
console.log(`\nSaved it in .env as ${TOKEN_ENV} (not shown; .env is git-ignored and readable by your user only).`);
console.log("You can now delete the message with the token from your BotFather chat if you like: the token stays valid.");
