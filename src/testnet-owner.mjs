// The testnet-only "test owner" wallet, used in Milestone 3 rehearsals as:
//   - the guard's owner (signs approvals, receives NFTs and withdrawals);
//   - the test drop's creator (deploys and sets up the test NFT contract);
//   - the stand-in for OpenSea's signer on the test drop.
// Its key lives only in .env as TESTNET_OWNER_KEY. It is created by
// `npm run testnet:owner` and never printed.
//
// TESTNET ONLY. loadTestnetOwner() refuses any chain but Robinhood Chain
// testnet (46630), and the guard built for it can only sign for testnet.
// On mainnet, approvals come from the owner's own wallet (MetaMask), never
// from a key in a file.

import { ethers } from "ethers";
import { NETWORKS, connect } from "./chains.mjs";

export const TESTNET_OWNER_ENV = "TESTNET_OWNER_KEY";

export function testnetNet() {
  const net = NETWORKS.testnet;
  return { ...net, rpcUrl: process.env[net.rpcEnv] || net.defaultRpc };
}

// Returns the test owner as an ethers Wallet connected to the testnet RPC.
export async function loadTestnetOwner() {
  const raw = process.env[TESTNET_OWNER_ENV];
  if (!raw) throw new Error(`${TESTNET_OWNER_ENV} is not in .env. Run npm run testnet:owner first.`);
  let wallet;
  try {
    wallet = new ethers.Wallet(raw);
  } catch {
    throw new Error(`${TESTNET_OWNER_ENV} in .env is not a valid key. Delete that line and run npm run testnet:owner again.`);
  }
  const net = testnetNet();
  if (net.chainId !== 46630) throw new Error("The test owner is for Robinhood Chain testnet only.");
  const provider = await connect(net); // refuses if the RPC is not chain 46630
  return wallet.connect(provider);
}
