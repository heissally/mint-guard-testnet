// Reads and updates single values in the local .env file (git-ignored).
// Values are never printed by these helpers.

import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

export const ENV_PATH = ".env";

function readEnv(path) {
  if (!existsSync(path)) throw new Error("No .env file here. Run this from the mint-guard folder.");
  return readFileSync(path, "utf8");
}

export function hasEnvValue(name, path = ENV_PATH) {
  return new RegExp(`^${name}=.+$`, "m").test(readEnv(path));
}

// Replaces the NAME=... line, or adds one at the end. The file is left
// readable by your user only (chmod 600).
export function setEnvValue(name, value, path = ENV_PATH) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`Bad .env name: ${name}`);
  if (typeof value !== "string" || /[\r\n]/.test(value)) throw new Error(`The value for ${name} must be one line.`);
  const env = readEnv(path);
  const line = `${name}=${value}`;
  const re = new RegExp(`^${name}=.*$`, "m");
  const updated = re.test(env) ? env.replace(re, () => line) : `${env.replace(/\n?$/, "\n")}${line}\n`;
  writeFileSync(path, updated);
  chmodSync(path, 0o600);
}

// Reads only the named values from .env, without putting the rest of the file
// (keys, tokens) into process.env. Missing names are left out.
export function readEnvValues(names, path = ENV_PATH) {
  const out = {};
  for (const line of readEnv(path).split(/\r?\n/)) {
    const m = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
    if (m && names.includes(m[1])) out[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return out;
}
