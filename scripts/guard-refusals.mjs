// Step 6 (TESTNET ONLY): live refusals. Sends the REAL guard, running in Lit,
// a series of bad requests and shows that it refuses each one, with its reason.
//
// Usage: npm run guard:refusals
//
// Every request here is wrong on purpose. If the guard ever accepted one, the
// script stops at once and says so loudly. At the end it checks that the guard
// wallet's nonce and balance didn't change: nothing was signed or sent.
// Cost: one Lit run per case, about $0.02 to $0.06 each (cases that reach the
// mint check first pin real time on Cloudflare, which takes a few seconds).

import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { loadGuard } from "../src/guard-files.mjs";
import { signApproval, newApprovalId } from "../src/guard.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { TESTDROP_INFO, TEST_STAGE, buildMintSigned, stageMintParams } from "../src/testdrop.mjs";
import { seadropInterface } from "../src/seadrop.mjs";

const CHAIN_ID = 46630;
const owner = await loadTestnetOwner(); // refuses anything but testnet
const provider = owner.provider;
const { code, info } = loadGuard("testnet", owner.address);
if (!info.guard) throw new Error("The guard's address isn't known yet. Run npm run guard:address first.");
const guard = info.guard;
const drop = JSON.parse(readFileSync(TESTDROP_INFO, "utf8")).address;
const stranger = ethers.Wallet.createRandom(); // a random wallet that owns nothing
const otherNft = ethers.Wallet.createRandom().address;

const [nonceBefore, balanceBefore] = await Promise.all([provider.getTransactionCount(guard), provider.getBalance(guard)]);
console.log(`Guard ${guard} (CID ${info.cid})`);
console.log(`Before: nonce ${nonceBefore}, balance ${ethers.utils.formatEther(balanceBefore)} testnet ETH`);
console.log(`Test drop ${drop}\n`);

// ---- building blocks: a correct request, then each case breaks one thing ----

const nowS = Math.floor(Date.now() / 1000);
const mintParams = stageMintParams(nowS - 60, nowS + 3600); // a stage that is open now

function mintApproval(over = {}) {
  return {
    guard,
    nftContract: drop,
    dropSlug: "mint-guard-test-drop",
    quantity: "1",
    maxPricePerNftWei: TEST_STAGE.mintPriceWei,
    notBefore: String(nowS - 60),
    notAfter: String(nowS + 3600),
    id: newApprovalId(),
    ...over,
  };
}

async function mintRequest({ approval = mintApproval(), signer = owner, signChainId = CHAIN_ID, mintTx } = {}) {
  const tx = mintTx || (await buildMintSigned(owner, CHAIN_ID, { nftContract: drop, minter: guard, feeRecipient: owner.address, quantity: 1, mintParams, salt: Date.now() }));
  return { op: "mint", approval, signature: await signApproval(signer, signChainId, "MintApproval", approval), quantity: 1, mintTx: tx };
}

// The same signed mint, but with one argument changed (the guard must refuse before sending).
async function alteredMint(change) {
  const tx = await buildMintSigned(owner, CHAIN_ID, { nftContract: drop, minter: guard, feeRecipient: owner.address, quantity: 1, mintParams, salt: Date.now() });
  const call = seadropInterface.parseTransaction({ data: tx.data, value: tx.value });
  const args = [...call.args];
  change(args);
  return { to: tx.to, data: seadropInterface.encodeFunctionData("mintSigned", args), value: tx.value };
}

async function shortRequest(kind, over = {}) {
  const base = { guard, nonce: String(nonceBefore), notAfter: String(nowS + 3600), id: newApprovalId() };
  const approval = kind === "WithdrawApproval" ? { ...base, amountWei: "0", ...over } : { ...base, nftContract: drop, tokenIds: ["1"], ...over };
  const ordered = kind === "WithdrawApproval"
    ? { guard: approval.guard, amountWei: approval.amountWei, nonce: approval.nonce, notAfter: approval.notAfter, id: approval.id }
    : { guard: approval.guard, nftContract: approval.nftContract, tokenIds: approval.tokenIds, nonce: approval.nonce, notAfter: approval.notAfter, id: approval.id };
  return { op: kind === "WithdrawApproval" ? "withdraw" : "deliver", approval: ordered, signature: await signApproval(owner, CHAIN_ID, kind, ordered) };
}

const cases = [
  ["Mint approval signed by a stranger, not the owner", () => mintRequest({ signer: stranger }), /not signed by this guard's owner/],
  ["Mint approval signed for mainnet, used on testnet", () => mintRequest({ signChainId: 4663 }), /not signed by this guard's owner/],
  ["Mint approval changed after the owner signed it", async () => { const r = await mintRequest(); r.approval.quantity = "50"; return r; }, /not signed by this guard's owner/],
  ["Expired mint approval", () => mintRequest({ approval: mintApproval({ notBefore: String(nowS - 7200), notAfter: String(nowS - 3600) }) }), /expired/],
  ["Approval for a different guard wallet", () => mintRequest({ approval: mintApproval({ guard: stranger.address }) }), /different guard wallet/],
  ["Mint for an NFT contract the owner didn't approve", async () => mintRequest({ mintTx: await alteredMint((a) => { a[0] = otherNft; }) }), /different NFT contract/],
  ["Price above the owner's maximum", () => mintRequest({ approval: mintApproval({ maxPricePerNftWei: ethers.BigNumber.from(TEST_STAGE.mintPriceWei).div(2).toString() }) }), /above the approved maximum/],
  ["Mint that sends the NFT to someone else", async () => mintRequest({ mintTx: await alteredMint((a) => { a[2] = stranger.address; }) }), /another wallet/],
  ["Mint to a contract other than SeaDrop", async () => { const r = await mintRequest(); r.mintTx = { ...r.mintTx, to: otherNft }; return r; }, /SeaDrop/],
  ["Withdrawal with a recipient (to a stranger)", async () => ({ ...(await shortRequest("WithdrawApproval")), to: stranger.address }), /unexpected field: to/],
  ["Withdrawal approval with an old nonce (a replay)", () => shortRequest("WithdrawApproval", { nonce: String(nonceBefore + 5) }), /wallet nonce/],
  ["Withdrawal approval valid for 3 days", () => shortRequest("WithdrawApproval", { notAfter: String(nowS + 3 * 86400) }), /at most 24 hours/],
  ["Delivery of an NFT the guard doesn't hold", () => shortRequest("DeliverApproval", { tokenIds: ["99"] }), /token 99/],
];

let allGood = true;
for (const [i, [name, make, expected]] of cases.entries()) {
  const params = await make();
  const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: params });
  const res = r.response && typeof r.response === "object" ? r.response : null;
  const label = `${String(i + 1).padStart(2)}. ${name}`;
  if (r.hasError || !res) {
    console.log(`${label}\n    LIT ERROR: ${String(r.logs).slice(0, 200)}`);
    allGood = false;
    break;
  }
  if (res.ok !== false) {
    console.log(`${label}\n    !!! THE GUARD ACCEPTED THIS. Stopping now. Paste this output back. !!!`);
    allGood = false;
    break;
  }
  const match = expected.test(res.reason);
  if (!match) allGood = false;
  console.log(`${label}\n    ${match ? "REFUSED" : "REFUSED, but not for the expected reason"}: ${res.reason}  (${r.ms} ms)`);
}

// Nothing may have been signed or sent.
const [nonceAfter, balanceAfter] = await Promise.all([provider.getTransactionCount(guard, "pending"), provider.getBalance(guard)]);
const untouched = nonceAfter === nonceBefore && balanceAfter.eq(balanceBefore);
console.log(`\nAfter: nonce ${nonceAfter}, balance ${ethers.utils.formatEther(balanceAfter)} testnet ETH -> ${untouched ? "unchanged, nothing was sent" : "CHANGED! Paste this output back."}`);
console.log(allGood && untouched ? `\nAll ${cases.length} bad requests were refused for the right reason.` : "\nNot everything went as expected. Paste this output back.");
