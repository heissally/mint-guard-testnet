// OpenSea SeaDrop (v1) facts and ABI pieces we need, read-only.
// SeaDrop is OpenSea's shared mint contract. Each drop's NFT contract trusts
// it, and buyers call SeaDrop (not the NFT contract) to mint.
// Source: github.com/ProjectOpenSea/seadrop, checked against Robinhood Chain
// mainnet on Dec 8, 2026 (see docs/milestone-2-drops.md).

import { ethers } from "ethers";

// The same SeaDrop address is used on every chain, Robinhood Chain included.
export const SEADROP_ADDRESS = "0x00005EA00Ac477B1030CE78506496e8C2dE24bf5";

// The struct OpenSea signs for each signed mint stage.
const MINT_PARAMS =
  "tuple(uint256 mintPrice, uint256 maxTotalMintableByWallet, uint256 startTime, uint256 endTime, uint256 dropStageIndex, uint256 maxTokenSupplyForStage, uint256 feeBps, bool restrictFeeRecipients)";

export const SEADROP_ABI = [
  "function getPublicDrop(address nftContract) view returns (tuple(uint80 mintPrice, uint48 startTime, uint48 endTime, uint16 maxTotalMintableByWallet, uint16 feeBps, bool restrictFeeRecipients))",
  "function getAllowedFeeRecipients(address nftContract) view returns (address[])",
  "function getSigners(address nftContract) view returns (address[])",
  "function getPayers(address nftContract) view returns (address[])",
  "function getCreatorPayoutAddress(address nftContract) view returns (address)",
  "function getAllowListMerkleRoot(address nftContract) view returns (bytes32)",
  "function mintPublic(address nftContract, address feeRecipient, address minterIfNotPayer, uint256 quantity) payable",
  `function mintSigned(address nftContract, address feeRecipient, address minterIfNotPayer, uint256 quantity, ${MINT_PARAMS} mintParams, uint256 salt, bytes signature) payable`,
  `function mintAllowList(address nftContract, address feeRecipient, address minterIfNotPayer, uint256 quantity, ${MINT_PARAMS} mintParams, bytes32[] proof) payable`,
  "function mintAllowedTokenHolder(address nftContract, address feeRecipient, address minterIfNotPayer, tuple(address allowedNftToken, uint256[] allowedNftTokenIds) mintParams) payable",
  "event SeaDropMint(address indexed nftContract, address indexed minter, address indexed feeRecipient, address payer, uint256 quantityMinted, uint256 unitMintPrice, uint256 feeBps, uint256 dropStageIndex)",
];

export const NFT_ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function totalSupply() view returns (uint256)",
  "function maxSupply() view returns (uint256)",
  "function owner() view returns (address)",
];

export const seadropInterface = new ethers.utils.Interface(SEADROP_ABI);

// Names for the 4-byte function IDs at the start of a mint transaction.
export function mintFunctionName(input) {
  try {
    return seadropInterface.getFunction(input.slice(0, 10)).name;
  } catch {
    return `unknown (${input.slice(0, 10)})`;
  }
}

// A drop's NFT contract is often a tiny "clone" that forwards every call to a
// shared implementation (EIP-1167). Returns the implementation address, or null.
export function cloneTarget(code) {
  const m = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/i.exec(code);
  return m ? ethers.utils.getAddress(`0x${m[1]}`) : null;
}
