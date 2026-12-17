// Builds a user's mint guard from the template, and signs the owner's approvals.
//
// A guard = lit-actions/mint-guard-v1.js + a fixed MANIFEST (owner, chain).
// Lit derives the guard's wallet from the exact code, so this must produce
// the same bytes every time for the same owner and chain: keys are sorted,
// the owner address is checksummed, and nothing else varies.
// See docs/milestone-3-design.md.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";

export const TEMPLATE_PATH = fileURLToPath(new URL("../lit-actions/mint-guard-v1.js", import.meta.url));
export const GUARD_CHAINS = { testnet: 46630, mainnet: 4663 };

// Same types as APPROVAL_TYPES in the template. The tests sign with these and
// the guard checks with its own, so any difference makes the tests fail.
export const APPROVAL_TYPES = {
  MintApproval: [
    { name: "guard", type: "address" },
    { name: "nftContract", type: "address" },
    { name: "dropSlug", type: "string" },
    { name: "quantity", type: "uint256" },
    { name: "maxPricePerNftWei", type: "uint256" },
    { name: "notBefore", type: "uint256" },
    { name: "notAfter", type: "uint256" },
    { name: "id", type: "uint256" },
  ],
  DeliverApproval: [
    { name: "guard", type: "address" },
    { name: "nftContract", type: "address" },
    { name: "tokenIds", type: "uint256[]" },
    { name: "nonce", type: "uint256" },
    { name: "notAfter", type: "uint256" },
    { name: "id", type: "uint256" },
  ],
  WithdrawApproval: [
    { name: "guard", type: "address" },
    { name: "amountWei", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "notAfter", type: "uint256" },
    { name: "id", type: "uint256" },
  ],
};

export function approvalDomain(chainId) {
  return { name: "Mint Guard", version: "1", chainId };
}

export function readTemplate() {
  return readFileSync(TEMPLATE_PATH, "utf8");
}

// The manifest as fixed text: sorted keys, checksummed owner, whole-number chain.
export function canonicalManifest({ owner, chainId }) {
  if (!Object.values(GUARD_CHAINS).includes(chainId)) throw new Error(`chainId must be one of ${Object.values(GUARD_CHAINS).join(", ")}`);
  if (typeof owner !== "string" || !ethers.utils.isAddress(owner)) throw new Error("owner must be a wallet address");
  const checksummed = ethers.utils.getAddress(owner);
  if (checksummed === ethers.constants.AddressZero) throw new Error("owner can't be the zero address");
  return JSON.stringify({ chainId, owner: checksummed }); // keys already in sorted order
}

// The exact code Lit runs for one user's guard.
export function guardSource({ owner, chainId }, template = readTemplate()) {
  return `${template}\nconst MANIFEST=${canonicalManifest({ owner, chainId })};\nasync function main(params){return run(MANIFEST,params)}\n`;
}

// The owner signs an approval (EIP-712). `signer` is an ethers v5 Wallet or
// any signer with _signTypedData. Returns the signature.
export async function signApproval(signer, chainId, kind, approval) {
  if (!APPROVAL_TYPES[kind]) throw new Error(`unknown approval kind ${kind}`);
  return signer._signTypedData(approvalDomain(chainId), { [kind]: APPROVAL_TYPES[kind] }, approval);
}

// A random approval id (shows up in logs; does no checking).
export function newApprovalId() {
  return ethers.BigNumber.from(ethers.utils.randomBytes(8)).toString();
}
