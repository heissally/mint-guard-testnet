// Shared by the guard:* scripts: which network, and whose guard.
//   --network testnet (default) | mainnet
//   --owner 0x...   required on mainnet; on testnet defaults to the test owner
//                   (the address of TESTNET_OWNER_KEY in .env)

import { ethers } from "ethers";
import { TESTNET_OWNER_ENV } from "../src/testnet-owner.mjs";

export function guardTarget(argv) {
  const opt = (name) => (argv.indexOf(name) !== -1 ? argv[argv.indexOf(name) + 1] : undefined);
  const network = opt("--network") || "testnet";
  if (network !== "testnet" && network !== "mainnet") throw new Error(`Unknown network "${network}". Use --network testnet or --network mainnet.`);
  let owner = opt("--owner");
  if (owner) {
    if (!ethers.utils.isAddress(owner)) throw new Error("--owner must be a wallet address (0x...).");
    owner = ethers.utils.getAddress(owner);
  } else if (network === "testnet") {
    const key = process.env[TESTNET_OWNER_ENV];
    if (!key) throw new Error(`${TESTNET_OWNER_ENV} is not in .env. Run npm run testnet:owner first, or give --owner 0x...`);
    owner = new ethers.Wallet(key).address;
  } else {
    throw new Error("A mainnet guard needs --owner 0x... (the owner's own main wallet).");
  }
  return { network, owner };
}
