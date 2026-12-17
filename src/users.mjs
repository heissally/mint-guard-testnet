// Which WL wallet and guard each allowed Telegram account uses.
// data/users.json is git-ignored (Telegram IDs and wallet
// addresses never go in the repo). It holds only public guard details: no key,
// no key blob, no token.
//   { "<telegram user id>": { network, chainId, wallet, guard, cid, maxSpendWei, vault, linkedAt } }

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ethers } from "ethers";
import { isTelegramUserId } from "./allowlist.mjs";
import { NETWORKS } from "./chains.mjs";

export const USERS_PATH = "data/users.json";
const FIELDS = ["network", "chainId", "wallet", "guard", "cid", "maxSpendWei", "vault", "linkedAt"];

export function checkUserEntry(e) {
  if (!e || typeof e !== "object") throw new Error("a user entry must be an object");
  for (const k of Object.keys(e)) if (!FIELDS.includes(k)) throw new Error(`unexpected field in a user entry: ${k}`);
  const net = NETWORKS[e.network];
  if (!net || net.chainId !== e.chainId) throw new Error("a user entry has an unknown network");
  for (const k of ["wallet", "guard", "vault"]) {
    if (typeof e[k] !== "string" || !ethers.utils.isAddress(e[k]) || ethers.utils.getAddress(e[k]) !== e[k]) throw new Error(`a user entry's ${k} is not a checksummed address`);
  }
  if (typeof e.maxSpendWei !== "string" || !/^[1-9][0-9]{0,30}$/.test(e.maxSpendWei)) throw new Error("a user entry's maxSpendWei is malformed");
  if (typeof e.cid !== "string" || !/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(e.cid)) throw new Error("a user entry's cid is malformed");
  return e;
}

export function loadUsers(path = USERS_PATH) {
  if (!existsSync(path)) return {};
  const users = JSON.parse(readFileSync(path, "utf8"));
  for (const [id, e] of Object.entries(users)) {
    if (!isTelegramUserId(id)) throw new Error(`${path} has a key that isn't a Telegram user ID`);
    checkUserEntry(e);
  }
  return users;
}

export function saveUser(id, entry, path = USERS_PATH) {
  if (!isTelegramUserId(id)) throw new Error("Not a Telegram user ID.");
  checkUserEntry(entry);
  const users = loadUsers(path);
  users[id] = entry;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(users, null, 2) + "\n");
  chmodSync(path, 0o600);
  return users;
}
