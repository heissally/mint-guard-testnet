// Where a user's v2 guard lives on disk. guards/ is git-ignored: each guard
// names its owner's wallet, and holds that owner's (double-locked) key blob.
//   guards/v2-testnet-0xabc....js            the exact code Lit runs (template + manifest)
//   guards/v2-testnet-0xabc....json          its settings, CID, and later the wrapped key blob
//   guards/v2-testnet-0xabc....details.json  the guard details, as a bot would hand them to the user

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { GUARD_CHAINS } from "./guard-v2.mjs";
import { TESTNET_OWNER_ENV } from "./testnet-owner.mjs";

export const GUARD_DIR = "guards";

// Whose guard: `--owner 0x…` (a wallet whose key we never have), or the testnet
// test owner from .env. Returns { owner, isTestOwner, flag }; flag is what to
// add to the next command so it means the same wallet.
export function guardOwner(args, env = process.env) {
  if (args.some((a) => /^(0x)?[0-9a-fA-F]{64}$/.test(a))) throw new Error("That looks like a private key. Never put one in a command: only the wallet's address (0x and 40 characters). Don't use that key for anything real again.");
  const i = args.indexOf("--owner");
  if (i !== -1) {
    const a = args[i + 1];
    if (typeof a !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(a) || !ethers.utils.isAddress(a)) throw new Error("--owner needs the wallet's address: 0x and 40 characters, copied whole.");
    const owner = ethers.utils.getAddress(a);
    return { owner, isTestOwner: false, flag: ` --owner ${owner}` };
  }
  if (!env[TESTNET_OWNER_ENV]) throw new Error(`Say whose guard: --owner <wallet address>. (Without it, this uses the test owner, and ${TESTNET_OWNER_ENV} is not in .env.)`);
  return { owner: new ethers.Wallet(env[TESTNET_OWNER_ENV]).address, isTestOwner: true, flag: "" };
}

export function guardV2Paths(network, owner) {
  if (!GUARD_CHAINS[network]) throw new Error(`Unknown network "${network}".`);
  const base = `${GUARD_DIR}/v2-${network}-${ethers.utils.getAddress(owner).toLowerCase()}`;
  return { code: `${base}.js`, info: `${base}.json`, details: `${base}.details.json` };
}

export function saveGuardV2(network, owner, code, info) {
  mkdirSync(GUARD_DIR, { recursive: true });
  const paths = guardV2Paths(network, owner);
  writeFileSync(paths.code, code);
  writeFileSync(paths.info, JSON.stringify(info, null, 2) + "\n");
  return paths;
}

export function loadGuardV2(network, owner) {
  const paths = guardV2Paths(network, owner);
  if (!existsSync(paths.code) || !existsSync(paths.info)) throw new Error(`No v2 ${network} guard built for ${owner} yet. Run npm run guard2:build first.`);
  return { paths, code: readFileSync(paths.code, "utf8"), info: JSON.parse(readFileSync(paths.info, "utf8")) };
}

export function updateGuardV2Info(network, owner, changes) {
  const { paths, info } = loadGuardV2(network, owner);
  const updated = { ...info, ...changes };
  writeFileSync(paths.info, JSON.stringify(updated, null, 2) + "\n");
  return updated;
}
