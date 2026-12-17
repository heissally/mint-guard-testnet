// Where the bot's settings come from.
//
// On your own computer: the named lines of .env.
// On a server (Milestone 7): systemd decrypts each secret for the bot's service
// only, as one file in $CREDENTIALS_DIRECTORY (memory, never the disk). There
// is no .env there, and none is looked for: a missing secret is an error, not a
// reason to read something else. Values are never printed.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readEnvValues } from "./env-file.mjs";

// The server's secrets. It never gets a wallet key or the Lit account key.
export const SERVER_SECRETS = ["TELEGRAM_BOT_TOKEN", "LIT_USAGE_KEY", "ALLOWED_TELEGRAM_IDS", "RPC_URL_TESTNET"];

export const onServer = (env = process.env) => Boolean(env.CREDENTIALS_DIRECTORY);

export function readSettings(names, { env = process.env, envPath } = {}) {
  if (!onServer(env)) return readEnvValues(names, envPath);
  const out = {};
  for (const name of names) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error("Bad setting name.");
    const path = join(env.CREDENTIALS_DIRECTORY, name);
    if (existsSync(path)) out[name] = readFileSync(path, "utf8").trim();
  }
  return out;
}

// The approval page's public address, for example https://my-name.duckdns.org,
// or null when the page is for this computer only.
export function publicUrl(value) {
  if (value === undefined || value === "") return null;
  let u = null;
  try { u = new URL(value); } catch { /* refused below */ }
  if (!u || u.protocol !== "https:" || u.origin !== value || u.port || !isPublicName(u.hostname)) throw new Error("PUBLIC_URL must be https:// and a name, with nothing after it, like https://my-name.duckdns.org");
  return u.origin;
}

// A full lower-case DNS name: at least two parts, not an IP address.
export const isPublicName = (s) => typeof s === "string" && s.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(s);
