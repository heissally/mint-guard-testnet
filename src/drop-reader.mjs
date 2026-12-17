// Reads a drop for the bot: what the NFT contract and SeaDrop say on chain,
// plus its WL (signed) stages.
//
// Only the PUBLIC stage is stored on chain. WL stages exist only as parameters
// OpenSea signs per mint, so their price and times come from:
//   - mainnet: OpenSea's official API (later milestone);
//   - testnet: data/teststage-testnet.json, our stand-in for OpenSea's listing
//     (npm run testdrop:stage).
// Read-only: it never signs or sends anything.

import { existsSync, readFileSync } from "node:fs";
import { ethers } from "ethers";
import { SEADROP_ABI, SEADROP_ADDRESS } from "./seadrop.mjs";

export const TEST_STAGE_PATH = "data/teststage-testnet.json";

const NFT = new ethers.utils.Interface([
  "function name() view returns (string)",
  "function getMintStats(address) view returns (uint256, uint256, uint256)",
]);
const SEADROP = new ethers.utils.Interface(SEADROP_ABI);

// A problem to tell the user in plain words (anything else is a network fault).
export class DropProblem extends Error {}

// Names come from a contract anyone can deploy: keep plain visible characters only.
export function cleanName(v) {
  const s = String(v ?? "").normalize("NFKC").replace(/[^\p{L}\p{N}\p{P}\p{S} ]/gu, "").replace(/\s+/g, " ").trim();
  return Array.from(s).slice(0, 60).join("") || "(no name)";
}

export function checkTestStage(s) {
  const whole = (v) => Number.isSafeInteger(v) && v >= 0;
  if (!s || !ethers.utils.isAddress(s.nftContract) || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(s.dropSlug)) throw new Error("the test stage file is malformed");
  if (!/^[0-9]{1,30}$/.test(s.priceWei) || !whole(s.startTime) || !whole(s.endTime) || s.endTime <= s.startTime || !whole(s.maxPerWallet) || s.maxPerWallet < 1 || !whole(s.stageIndex) || s.stageIndex < 1) throw new Error("the test stage file is malformed");
  if (s.presigned !== undefined) {
    const p = s.presigned;
    const ok = p && ethers.utils.isAddress(p.feeRecipient) && p.mints && typeof p.mints === "object" && Object.entries(p.mints).every(([w, list]) => ethers.utils.isAddress(w) && Array.isArray(list) && list.every((m) => m && /^[0-9]{1,78}$/.test(m.salt) && /^0x[0-9a-f]{130}$/.test(m.signature)));
    if (!ok) throw new Error("the test stage file is malformed");
  }
  return s;
}

export function loadTestStage(path = TEST_STAGE_PATH) {
  return existsSync(path) ? checkTestStage(JSON.parse(readFileSync(path, "utf8"))) : null;
}

// Returns { nftContract, dropSlug, name, minted, supply, maxSupply, stages }.
// `send(method, params)` is the chain's JSON-RPC.
export async function readDrop({ send, nftContract, wallet, testStage = null }) {
  const nft = ethers.utils.getAddress(nftContract);
  // null = the contract refused the call; a network fault still throws.
  const call = async (to, iface, fn, args) => {
    let data;
    try {
      data = await send("eth_call", [{ to, data: iface.encodeFunctionData(fn, args) }, "latest"]);
    } catch (err) {
      if (err && (err.code === 3 || /revert/i.test(String(err.message)))) return null;
      throw err;
    }
    try {
      return iface.decodeFunctionResult(fn, data);
    } catch {
      return null;
    }
  };
  if ((await send("eth_getCode", [nft, "latest"])) === "0x") throw new DropProblem("There's no contract at that address on this chain. Check the address and the chain.");
  const [name, stats, pub] = await Promise.all([
    call(nft, NFT, "name", []),
    call(nft, NFT, "getMintStats", [wallet]),
    call(SEADROP_ADDRESS, SEADROP, "getPublicDrop", [nft]),
  ]);
  if (!stats || !pub) throw new DropProblem("That contract isn't an OpenSea SeaDrop drop, so the guard can't mint from it.");

  const stages = [];
  if (testStage && ethers.utils.getAddress(testStage.nftContract) === nft) {
    stages.push({ kind: "signed", index: testStage.stageIndex, priceWei: testStage.priceWei, startTime: testStage.startTime, endTime: testStage.endTime, maxPerWallet: testStage.maxPerWallet });
  }
  const p = pub[0];
  if (Number(p.startTime) > 0 && Number(p.endTime) > Number(p.startTime)) {
    stages.push({ kind: "public", index: 0, priceWei: p.mintPrice.toString(), startTime: Number(p.startTime), endTime: Number(p.endTime), maxPerWallet: Number(p.maxTotalMintableByWallet) });
  }
  return {
    nftContract: nft,
    dropSlug: testStage && ethers.utils.getAddress(testStage.nftContract) === nft ? testStage.dropSlug : `contract-${nft.toLowerCase()}`,
    name: cleanName(name && name[0]),
    minted: Number(stats[0].toString()),
    supply: stats[1].toString(),
    maxSupply: stats[2].toString(),
    stages,
  };
}
