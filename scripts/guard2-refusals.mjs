// Step 12 (TESTNET ONLY): live refusals for the v2 guard. Sends the REAL v2
// guard, running in Lit, a series of bad requests and shows that it refuses
// each one, with its reason.
//
// Usage: npm run guard2:refusals
//
// Every request here is wrong on purpose. If the guard ever accepted one, the
// script stops at once and says so loudly. At the end it checks that the test
// owner's wallet (the WL wallet the guard signs from) has the same nonce and
// balance: nothing was signed or sent.
//
// The blob cases never use the test owner's key: they encrypt random throwaway
// keys, made here and discarded. Only the saved double-locked blob (from
// guard2:key) is sent, as a real mint request would.
// Cost: one Lit run per case, about $0.01 to $0.06 each (cases that reach the
// mint's time check pin real time on Cloudflare, which takes a few seconds).

import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import { runLitAction } from "../src/lit.mjs";
import { loadGuardV2 } from "../src/guard-v2-files.mjs";
import { signMintApprovalV2 } from "../src/guard-v2.mjs";
import { newApprovalId } from "../src/guard.mjs";
import { KEY_WRAP_INFO, keyWrapAad, wrapKeyForGuard } from "../src/keywrap.mjs";
import { loadTestnetOwner } from "../src/testnet-owner.mjs";
import { TESTDROP_INFO, TEST_STAGE, buildMintSigned, stageMintParams } from "../src/testdrop.mjs";
import { seadropInterface } from "../src/seadrop.mjs";

const CHAIN_ID = 46630;
const owner = await loadTestnetOwner(); // refuses anything but testnet
const provider = owner.provider;
const { code, info } = loadGuardV2("testnet", owner.address);
if (!info.guard || !info.encryptionPublicKey) throw new Error("The guard's details aren't known yet. Run npm run guard2:address first.");
if (!info.wrapped) throw new Error("The guard has no key blob yet. Run npm run guard2:key first.");
const guard = info.guard;
const wrapped = info.wrapped;
const drop = JSON.parse(readFileSync(TESTDROP_INFO, "utf8")).address;
const stranger = ethers.Wallet.createRandom(); // a random wallet that owns nothing
const fakeGuard = ethers.Wallet.createRandom(); // an attacker's "guard" key
const otherNft = ethers.Wallet.createRandom().address;

const [nonceBefore, pendingBefore, balanceBefore] = await Promise.all([
  provider.getTransactionCount(owner.address),
  provider.getTransactionCount(owner.address, "pending"),
  provider.getBalance(owner.address),
]);
if (pendingBefore !== nonceBefore) throw new Error("The test owner has a transaction still pending. Wait for it to land, then run this again.");
console.log(`v2 guard ${guard} (CID ${info.cid})`);
console.log(`WL wallet (test owner) ${owner.address}`);
console.log(`Before: nonce ${nonceBefore}, balance ${ethers.utils.formatEther(balanceBefore)} testnet ETH`);
console.log(`Spending ceiling ${ethers.utils.formatEther(info.maxSpendWei)} ETH; test drop ${drop}\n`);

// ---- building blocks: a correct request, then each case breaks one thing ----

const nowS = Math.floor(Date.now() / 1000);
const mintParams = stageMintParams(nowS - 60, nowS + 3600); // a stage that is open now

function mintApproval(over = {}) {
  return {
    guard,
    nftContract: drop,
    dropSlug: "mint-guard-test-drop",
    quantity: "2",
    maxPricePerNftWei: TEST_STAGE.mintPriceWei,
    notBefore: String(nowS - 60),
    notAfter: String(nowS + 3600),
    id: newApprovalId(),
    ...over,
  };
}

// On v2 the NFT goes to the payer, the owner's own wallet: minter = owner.
const signedMint = () => buildMintSigned(owner, CHAIN_ID, { nftContract: drop, minter: owner.address, feeRecipient: owner.address, quantity: 1, mintParams, salt: Date.now() });

async function mintRequest({ approval = mintApproval(), signer = owner, signChainId = CHAIN_ID, mintTx, quantity = 1, blob = wrapped } = {}) {
  return { op: "mint", approval, signature: await signMintApprovalV2(signer, signChainId, approval), quantity, wrapped: blob, mintTx: mintTx || (await signedMint()) };
}

// The same signed mint, but with one argument changed (the guard must refuse before signing).
async function alteredMint(change) {
  const tx = await signedMint();
  const call = seadropInterface.parseTransaction({ data: tx.data, value: tx.value });
  const args = [...call.args];
  change(args);
  return { to: tx.to, data: seadropInterface.encodeFunctionData("mintSigned", args), value: tx.value };
}

// An attacker's inner blob: any key, to any guard key, for any wallet. Same
// scheme as src/keywrap.mjs, but without its "the key must be the owner's" check.
async function anyInnerBlob({ privateKey, guardPublicKey, owner: forWallet }) {
  const subtle = globalThis.crypto.subtle;
  const oneTime = new ethers.utils.SigningKey(ethers.utils.randomBytes(32));
  const ikm = await subtle.importKey("raw", ethers.utils.arrayify(oneTime.computeSharedSecret(guardPublicKey)), "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: ethers.utils.arrayify(oneTime.publicKey), info: ethers.utils.toUtf8Bytes(KEY_WRAP_INFO) }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = ethers.utils.randomBytes(12);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: keyWrapAad(CHAIN_ID, forWallet), tagLength: 128 }, key, ethers.utils.arrayify(privateKey));
  return { v: 1, epk: oneTime.publicKey, iv: ethers.utils.hexlify(iv), ct: ethers.utils.hexlify(new Uint8Array(ct)) };
}

async function lit(params) {
  const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: params });
  return { r, res: r.response && typeof r.response === "object" ? r.response : null };
}

// Has the guard wrap an inner blob with the vault (its normal "wrap" op), then asks it to "check" the result.
async function checkOfWrapped(inner) {
  const { res } = await lit({ op: "wrap", inner });
  if (!res || !res.ok) throw new Error(`The guard wouldn't wrap a well-formed inner blob: ${res ? res.reason : "no answer"}`);
  return { op: "check", wrapped: res.wrapped };
}

function tamper(s) {
  const i = Math.floor(s.length / 2);
  return s.slice(0, i) + (s[i] === "a" ? "b" : "a") + s.slice(i + 1);
}

const cases = [
  // The approval itself
  ["Mint approval signed by a stranger, not the WL wallet", () => mintRequest({ signer: stranger }), /not signed by this guard's owner/],
  ["Mint approval signed for mainnet, used on testnet", () => mintRequest({ signChainId: 4663 }), /not signed by this guard's owner/],
  ["Mint approval changed after the owner signed it", async () => { const r = await mintRequest(); r.approval.quantity = "50"; return r; }, /not signed by this guard's owner/],
  ["Expired mint approval", () => mintRequest({ approval: mintApproval({ notBefore: String(nowS - 7200), notAfter: String(nowS - 3600) }) }), /expired/],
  ["Asking for more NFTs than approved", () => mintRequest({ approval: mintApproval({ quantity: "1" }), quantity: 2 }), /above the approved quantity/],
  ["Approval above the spending ceiling (2 x 0.0006 ETH)", () => mintRequest({ approval: mintApproval({ maxPricePerNftWei: ethers.utils.parseEther("0.0006").toString() }), quantity: 2 }), /spending ceiling/],
  ["Request that names its own vault PKP", async () => ({ ...(await mintRequest()), pkpId: stranger.address }), /unexpected field: pkpId/],
  ["Approval for a different guard", () => mintRequest({ approval: mintApproval({ guard: fakeGuard.address }) }), /different guard/],
  // The mint transaction (checked after the key blob is opened in Lit)
  ["Mint for an NFT contract the owner didn't approve", async () => mintRequest({ mintTx: await alteredMint((a) => { a[0] = otherNft; }) }), /different NFT contract/],
  ["Price above the owner's maximum", () => mintRequest({ approval: mintApproval({ maxPricePerNftWei: ethers.BigNumber.from(TEST_STAGE.mintPriceWei).div(2).toString() }) }), /above the approved maximum/],
  ["Mint that sends the NFT to someone else", async () => mintRequest({ mintTx: await alteredMint((a) => { a[2] = stranger.address; }) }), /another wallet/],
  ["Mint to a contract other than SeaDrop", async () => { const tx = await signedMint(); return mintRequest({ mintTx: { ...tx, to: otherNft } }); }, /SeaDrop/],
  // The key blob
  ["Mint with a tampered key blob", () => mintRequest({ blob: tamper(wrapped) }), /outer layer|damaged|doesn't open/],
  ["Blob encrypted to a fake guard's key", async () => checkOfWrapped(await anyInnerBlob({ privateKey: stranger.privateKey, guardPublicKey: fakeGuard.publicKey, owner: owner.address })), /doesn't open for this guard and this wallet/],
  ["Blob made for a different wallet", async () => checkOfWrapped(await wrapKeyForGuard({ privateKey: stranger.privateKey, guardPublicKey: info.encryptionPublicKey, chainId: CHAIN_ID, owner: stranger.address })), /doesn't open for this guard and this wallet/],
  ["Blob holding an attacker's key, labelled as the WL wallet's", async () => checkOfWrapped(await anyInnerBlob({ privateKey: stranger.privateKey, guardPublicKey: info.encryptionPublicKey, owner: owner.address })), /not the owner wallet's key/],
  ["Check that names its own vault PKP", () => ({ op: "check", wrapped, pkpId: stranger.address }), /unexpected field: pkpId/],
  // Things v2 has no code for
  ["Withdraw from the WL wallet", () => ({ op: "withdraw", wrapped, to: stranger.address }), /unknown op/],
  ["Deliver NFTs from the WL wallet", () => ({ op: "deliver", wrapped, to: stranger.address }), /unknown op/],
  ["Sign a message with the WL wallet", () => ({ op: "signMessage", wrapped, message: "I approve" }), /unknown op/],
];

let allGood = true;
for (const [i, [name, make, expected]] of cases.entries()) {
  const params = await make();
  const { r, res } = await lit(params);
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

// Nothing may have been signed or sent from the WL wallet.
const [nonceAfter, balanceAfter] = await Promise.all([provider.getTransactionCount(owner.address, "pending"), provider.getBalance(owner.address)]);
const untouched = nonceAfter === nonceBefore && balanceAfter.eq(balanceBefore);
console.log(`\nAfter: nonce ${nonceAfter}, balance ${ethers.utils.formatEther(balanceAfter)} testnet ETH -> ${untouched ? "unchanged, nothing was sent" : "CHANGED! Paste this output back."}`);
console.log(allGood && untouched ? `\nAll ${cases.length} bad requests were refused for the right reason.` : "\nNot everything went as expected. Paste this output back.");
