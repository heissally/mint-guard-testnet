// Who the bot answers: Telegram user IDs in .env as ALLOWED_TELEGRAM_IDS
// (comma-separated). Telegram IDs are private details: they live only in
// .env, never in the repo.

import { randomInt } from "node:crypto";

export const ALLOWED_ENV = "ALLOWED_TELEGRAM_IDS";

// Telegram user IDs are positive whole numbers (up to 52 bits).
export function isTelegramUserId(v) {
  return typeof v === "string" && /^[1-9][0-9]{4,15}$/.test(v) && Number.isSafeInteger(Number(v));
}

// "123,456" -> ["123", "456"]. Refuses anything that isn't a clean list.
export function parseAllowedIds(raw) {
  if (raw === undefined || raw.trim() === "") return [];
  const ids = raw.split(",").map((s) => s.trim());
  for (const id of ids) if (!isTelegramUserId(id)) throw new Error(`${ALLOWED_ENV} in .env has something that isn't a Telegram user ID. Fix or delete that line.`);
  return [...new Set(ids)];
}

export function addAllowedId(ids, id) {
  if (!isTelegramUserId(id)) throw new Error("Not a Telegram user ID.");
  return ids.includes(id) ? ids : [...ids, id];
}

// A one-time code, easy to type: 6 characters, no 0/O/1/I.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function newAllowCode() {
  let code = "";
  for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

// Is this update a person sending the code to the bot in a private chat?
// Returns { id, firstName, username } or null. Forwarded messages, groups,
// channels, edits and other bots never count.
export function matchAllowMessage(update, code) {
  const m = update && update.message;
  if (!m || typeof m.text !== "string") return null;
  if (!m.from || m.from.is_bot !== false || !m.chat || m.chat.type !== "private" || m.chat.id !== m.from.id) return null;
  if (m.forward_origin || m.forward_from || m.forward_date) return null;
  const text = m.text.trim().toUpperCase().replace(/^\/ALLOW(@[A-Z0-9_]+)?\s+/, "");
  if (text !== code) return null;
  const id = String(m.from.id);
  if (!isTelegramUserId(id)) return null;
  return { id, firstName: String(m.from.first_name || "").slice(0, 64), username: m.from.username ? String(m.from.username).slice(0, 64) : null, chatId: m.chat.id };
}
