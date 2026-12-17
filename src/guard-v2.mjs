// Builds a user's v2 mint guard (option D: mints from the user's own WL
// wallet) and signs the owner's mint approvals.
//
// A guard = lit-actions/mint-guard-v2.js + a fixed MANIFEST:
//   chainId      the chain (testnet 46630 or mainnet 4663)
//   maxSpendWei  the most one mint run may spend on NFTs (the spending ceiling)
//   owner        the user's WL wallet: the guard mints from it
//   vault        the PKP whose group holds this guard's CID (the outer layer)
// Lit derives the guard's action key from the exact code, so this must produce
// the same bytes every time for the same settings: keys sorted, addresses
// checksummed, the ceiling a decimal string.
// See docs/milestone-3-design.md, "Redesign: option D".

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { GUARD_CHAINS } from "./guard.mjs";

export { GUARD_CHAINS };
export const TEMPLATE_V2_PATH = fileURLToPath(new URL("../lit-actions/mint-guard-v2.js", import.meta.url));
export const MAX_SPEND_LIMIT_WEI = ethers.utils.parseEther("100"); // same as the template's

// Same types as APPROVAL_TYPES in the v2 template (only mints).
export const APPROVAL_TYPES_V2 = {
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
};

export function approvalDomainV2(chainId) {
  return { name: "Mint Guard", version: "2", chainId };
}

export function readTemplateV2() {
  return readFileSync(TEMPLATE_V2_PATH, "utf8");
}

function checkedAddress(v, name) {
  if (typeof v !== "string" || !ethers.utils.isAddress(v)) throw new Error(`${name} must be a wallet address`);
  const a = ethers.utils.getAddress(v);
  if (a === ethers.constants.AddressZero) throw new Error(`${name} can't be the zero address`);
  return a;
}

// The manifest as fixed text.
export function canonicalManifestV2({ chainId, maxSpendWei, owner, vault }) {
  if (!Object.values(GUARD_CHAINS).includes(chainId)) throw new Error(`chainId must be one of ${Object.values(GUARD_CHAINS).join(", ")}`);
  if (typeof maxSpendWei !== "string" || !/^[1-9][0-9]{0,30}$/.test(maxSpendWei)) throw new Error("maxSpendWei must be a whole number of wei above 0, written as a string");
  if (ethers.BigNumber.from(maxSpendWei).gt(MAX_SPEND_LIMIT_WEI)) throw new Error("maxSpendWei may be at most 100 ETH");
  return JSON.stringify({ chainId, maxSpendWei, owner: checkedAddress(owner, "owner"), vault: checkedAddress(vault, "vault") }); // keys in sorted order
}

// The exact code Lit runs for one user's v2 guard.
export function guardSourceV2(settings, template = readTemplateV2()) {
  return `${template}\nconst MANIFEST=${canonicalManifestV2(settings)};\nasync function main(params){return run(MANIFEST,params)}\n`;
}

// The owner's wallet signs a mint approval (EIP-712, domain version "2").
// `signer` is an ethers v5 Wallet or any signer with _signTypedData.
export async function signMintApprovalV2(signer, chainId, approval) {
  return signer._signTypedData(approvalDomainV2(chainId), APPROVAL_TYPES_V2, approval);
}
