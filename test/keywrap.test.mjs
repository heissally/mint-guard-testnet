// The inner layer: blobs made by src/keywrap.mjs must open in the probe's own
// copy of the opening code (and later the guard's), and only there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import { wrapKeyForGuard, openWrappedKeyAddress } from "../src/keywrap.mjs";

const PROBE = readFileSync("lit-actions/cryptoprobe.js", "utf8");
const guard = ethers.Wallet.createRandom(); // stands in for the action's own key
const user = ethers.Wallet.createRandom();
const CHAIN = 46630;

// The probe's openInner, run with the real ethers and Node's WebCrypto.
const openInner = new Function("ethers", "Lit", `${PROBE}\nreturn openInner;`)(ethers, {});

test("a blob opens in the probe's code, to the right wallet", async () => {
  const blob = await wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: guard.publicKey, chainId: CHAIN, owner: user.address });
  assert.deepEqual(Object.keys(blob).sort(), ["ct", "epk", "iv", "v"]);
  assert.ok(!JSON.stringify(blob).toLowerCase().includes(user.privateKey.slice(2).toLowerCase()), "the key is not in the blob");
  assert.equal(await openInner(guard.privateKey, blob, CHAIN, user.address), user.address);
  assert.equal(await openWrappedKeyAddress({ guardPrivateKey: guard.privateKey, blob, chainId: CHAIN, owner: user.address }), user.address);
});

test("two blobs of the same key differ (fresh one-time key and IV)", async () => {
  const a = await wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: guard.publicKey, chainId: CHAIN, owner: user.address });
  const b = await wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: guard.publicKey, chainId: CHAIN, owner: user.address });
  assert.notEqual(a.ct, b.ct);
  assert.notEqual(a.epk, b.epk);
});

test("only the guard it was made for can open it", async () => {
  const blob = await wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: guard.publicKey, chainId: CHAIN, owner: user.address });
  const otherGuard = ethers.Wallet.createRandom(); // e.g. a changed guard: a different CID, a different key
  assert.equal(await openInner(otherGuard.privateKey, blob, CHAIN, user.address), null);
});

test("a tampered blob, another wallet or another chain is refused", async () => {
  const blob = await wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: guard.publicKey, chainId: CHAIN, owner: user.address });
  const flip = (h) => h.slice(0, -2) + ((parseInt(h.slice(-2), 16) ^ 1).toString(16).padStart(2, "0"));
  assert.equal(await openInner(guard.privateKey, { ...blob, ct: flip(blob.ct) }, CHAIN, user.address), null);
  assert.equal(await openInner(guard.privateKey, { ...blob, iv: flip(blob.iv) }, CHAIN, user.address), null);
  assert.equal(await openInner(guard.privateKey, blob, CHAIN, ethers.Wallet.createRandom().address), null);
  assert.equal(await openInner(guard.privateKey, blob, 4663, user.address), null);
  assert.equal(await openInner(guard.privateKey, { ...blob, v: 2 }, CHAIN, user.address), null);
});

test("wrapping refuses a key that isn't the owner's, and a bad guard key", async () => {
  await assert.rejects(wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: guard.publicKey, chainId: CHAIN, owner: guard.address }), /not the owner/);
  await assert.rejects(wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: guard.address, chainId: CHAIN, owner: user.address }), /public key/);
  await assert.rejects(wrapKeyForGuard({ privateKey: user.privateKey, guardPublicKey: "0x04" + "11".repeat(64), chainId: CHAIN, owner: user.address }));
});
