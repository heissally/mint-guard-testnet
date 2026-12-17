// TESTNET ONLY: helpers for the test drop (contracts/TestDrop.sol).
//
// - compileTestDrop(): compiles the contract with the pinned solc compiler.
// - signSeaDropMint(): signs a signed-stage mint exactly as OpenSea's signer
//   would (SeaDrop's EIP-712 "SignedMint"), so the real SeaDrop accepts it.
//   On testnet our test owner plays OpenSea's signer.
// - buildMintSigned(): the mint transaction (to, data, value) that OpenSea's
//   build-mint would return on mainnet.
// - presignMints() and presignedMintTx(): the same, in two halves. The signing
//   happens on your computer when a stage is announced; the bot only puts the
//   finished signature into a transaction, so it never holds a private key.
//
// SeaDrop's signing format was checked against its source and against the
// bytecode deployed on Robinhood Chain testnet (the typehashes are in it).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { SEADROP_ADDRESS, seadropInterface } from "./seadrop.mjs";

export const SOLC_VERSION = "0.8.39";
export const TESTDROP_SOURCE = fileURLToPath(new URL("../contracts/TestDrop.sol", import.meta.url));
export const TESTDROP_INFO = "out/testdrop-testnet.json";

// The stage the rehearsals use: cheap, small, like a real allowlist stage.
export const TEST_STAGE = {
  mintPriceWei: ethers.utils.parseEther("0.0001").toString(),
  maxTotalMintableByWallet: 2,
  maxTokenSupplyForStage: 100,
  dropStageIndex: 1,
  feeBps: 1000, // 10%, like OpenSea's fee on real drops
  maxSupply: 100,
};

// What SeaDrop will accept from our signer for this NFT contract.
export const SIGNER_LIMITS = {
  minMintPrice: 0,
  maxMaxTotalMintableByWallet: 10,
  minStartTime: 0,
  maxEndTime: 2 ** 40 - 1,
  maxMaxTokenSupplyForStage: 1000,
  minFeeBps: 0,
  maxFeeBps: 10000,
};

export const TESTDROP_ABI = [
  "constructor(string name_, string symbol_, uint256 maxSupply_, address seaDrop_)",
  "function owner() view returns (address)",
  "function seaDrop() view returns (address)",
  "function totalSupply() view returns (uint256)",
  "function maxSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function ownerOf(uint256) view returns (address)",
  "function getMintStats(address) view returns (uint256, uint256, uint256)",
  "function setUpSignedStage(address signer, address feeRecipient, tuple(uint80 minMintPrice, uint24 maxMaxTotalMintableByWallet, uint40 minStartTime, uint40 maxEndTime, uint40 maxMaxTokenSupplyForStage, uint16 minFeeBps, uint16 maxFeeBps) params)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
];

export const SEADROP_ADMIN_ABI = [
  "function getSigners(address nftContract) view returns (address[])",
  "function getCreatorPayoutAddress(address nftContract) view returns (address)",
  "function getAllowedFeeRecipients(address nftContract) view returns (address[])",
];

export function compileTestDrop() {
  let solc;
  try {
    solc = createRequire(import.meta.url)("solc");
  } catch {
    throw new Error(`The Solidity compiler isn't installed. Run: npm install --save-dev --save-exact solc@${SOLC_VERSION}`);
  }
  if (!solc.version().startsWith(`${SOLC_VERSION}+`)) throw new Error(`Expected solc ${SOLC_VERSION}, found ${solc.version()}.`);
  const input = {
    language: "Solidity",
    sources: { "TestDrop.sol": { content: readFileSync(TESTDROP_SOURCE, "utf8") } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris", // no newer opcodes, so it runs on any Arbitrum-style chain
      outputSelection: { "TestDrop.sol": { TestDrop: ["abi", "evm.bytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (out.errors || []).filter((e) => e.severity === "error");
  if (errors.length) throw new Error(`TestDrop.sol did not compile:\n${errors.map((e) => e.formattedMessage).join("\n")}`);
  const c = out.contracts["TestDrop.sol"].TestDrop;
  return { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` };
}

const SIGNED_MINT_TYPES = {
  SignedMint: [
    { name: "nftContract", type: "address" },
    { name: "minter", type: "address" },
    { name: "feeRecipient", type: "address" },
    { name: "mintParams", type: "MintParams" },
    { name: "salt", type: "uint256" },
  ],
  MintParams: [
    { name: "mintPrice", type: "uint256" },
    { name: "maxTotalMintableByWallet", type: "uint256" },
    { name: "startTime", type: "uint256" },
    { name: "endTime", type: "uint256" },
    { name: "dropStageIndex", type: "uint256" },
    { name: "maxTokenSupplyForStage", type: "uint256" },
    { name: "feeBps", type: "uint256" },
    { name: "restrictFeeRecipients", type: "bool" },
  ],
};

export function seadropDomain(chainId) {
  return { name: "SeaDrop", version: "1.0", chainId, verifyingContract: SEADROP_ADDRESS };
}

// The stage's mint parameters, as OpenSea would sign them.
export function stageMintParams(startTime, endTime, stage = TEST_STAGE) {
  return {
    mintPrice: stage.mintPriceWei,
    maxTotalMintableByWallet: stage.maxTotalMintableByWallet,
    startTime,
    endTime,
    dropStageIndex: stage.dropStageIndex,
    maxTokenSupplyForStage: stage.maxTokenSupplyForStage,
    feeBps: stage.feeBps,
    restrictFeeRecipients: true, // SeaDrop requires this for signed mints
  };
}

export async function signSeaDropMint(signer, chainId, { nftContract, minter, feeRecipient, mintParams, salt }) {
  return signer._signTypedData(seadropDomain(chainId), SIGNED_MINT_TYPES, { nftContract, minter, feeRecipient, mintParams, salt });
}

// The full mintSigned transaction for `quantity` NFTs: { to, data, value }.
export async function buildMintSigned(signer, chainId, { nftContract, minter, feeRecipient, quantity, mintParams, salt }) {
  const signature = await signSeaDropMint(signer, chainId, { nftContract, minter, feeRecipient, mintParams, salt });
  return mintSignedTx({ nftContract, feeRecipient, quantity, mintParams, salt, signature });
}

function mintSignedTx({ nftContract, feeRecipient, quantity, mintParams, salt, signature }) {
  const data = seadropInterface.encodeFunctionData("mintSigned", [
    nftContract,
    feeRecipient,
    ethers.constants.AddressZero,
    quantity,
    [mintParams.mintPrice, mintParams.maxTotalMintableByWallet, mintParams.startTime, mintParams.endTime, mintParams.dropStageIndex, mintParams.maxTokenSupplyForStage, mintParams.feeBps, mintParams.restrictFeeRecipients],
    salt,
    signature,
  ]);
  return { to: SEADROP_ADDRESS, data, value: ethers.BigNumber.from(mintParams.mintPrice).mul(quantity).toString() };
}

// SeaDrop accepts each signature once, so every wallet gets a few: drops take
// them in turn. SeaDrop's signature doesn't cover the quantity (the stage's
// limit per wallet does), so the bot can still set it.
const SIGNATURES_PER_WALLET = 5;
const paramsOf = (stage) => stageMintParams(stage.startTime, stage.endTime, { ...TEST_STAGE, mintPriceWei: stage.priceWei, maxTotalMintableByWallet: stage.maxPerWallet, dropStageIndex: stage.stageIndex });

// On your computer: signs the announced stage for these wallets.
export async function presignMints(signer, chainId, stage, wallets) {
  const mints = {};
  for (const w of wallets) {
    const minter = ethers.utils.getAddress(w);
    mints[minter] = [];
    for (let i = 0; i < SIGNATURES_PER_WALLET; i++) {
      const salt = ethers.BigNumber.from(ethers.utils.randomBytes(16)).toString();
      const signature = await signSeaDropMint(signer, chainId, { nftContract: stage.nftContract, minter, feeRecipient: signer.address, mintParams: paramsOf(stage), salt });
      mints[minter].push({ salt, signature });
    }
  }
  return { feeRecipient: signer.address, mints };
}

// In the bot: the mint transaction for an approved drop, or an error if the
// announced stage isn't this drop's or wasn't signed for this wallet.
export function presignedMintTx(stage, { id, nftContract, wallet, quantity }) {
  const list = stage && stage.presigned && stage.presigned.mints[wallet];
  if (!list || !list.length || stage.nftContract !== nftContract || !Number.isSafeInteger(quantity) || quantity < 1) throw new Error("no mint data");
  return mintSignedTx({ nftContract, feeRecipient: stage.presigned.feeRecipient, quantity, mintParams: paramsOf(stage), ...list[id % list.length] });
}
