// Where a user's built guard lives on disk, and what we know about it.
//
// guards/ is git-ignored: each guard names its owner's wallet address.
//   guards/v1-testnet-0xabc....js    the exact code Lit runs (template + manifest)
//   guards/v1-testnet-0xabc....json  its CID and, once Lit told us, its wallet address

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { GUARD_CHAINS } from "./guard.mjs";

export const GUARD_DIR = "guards";
export const TEMPLATE_VERSION = "v1";

export function guardPaths(network, owner) {
  if (!GUARD_CHAINS[network]) throw new Error(`Unknown network "${network}". Use testnet or mainnet.`);
  const base = `${GUARD_DIR}/${TEMPLATE_VERSION}-${network}-${ethers.utils.getAddress(owner).toLowerCase()}`;
  return { code: `${base}.js`, info: `${base}.json` };
}

export function saveGuard(network, owner, code, info) {
  mkdirSync(GUARD_DIR, { recursive: true });
  const paths = guardPaths(network, owner);
  writeFileSync(paths.code, code);
  writeFileSync(paths.info, JSON.stringify(info, null, 2) + "\n");
  return paths;
}

export function loadGuard(network, owner) {
  const paths = guardPaths(network, owner);
  if (!existsSync(paths.code) || !existsSync(paths.info)) {
    throw new Error(`No ${network} guard built for ${owner} yet. Run npm run guard:build -- --network ${network} first.`);
  }
  return { paths, code: readFileSync(paths.code, "utf8"), info: JSON.parse(readFileSync(paths.info, "utf8")) };
}

export function updateGuardInfo(network, owner, changes) {
  const { paths, info } = loadGuard(network, owner);
  const updated = { ...info, ...changes };
  writeFileSync(paths.info, JSON.stringify(updated, null, 2) + "\n");
  return updated;
}
