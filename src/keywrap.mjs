// The inner layer of option D (see docs/milestone-3-design.md): encrypts a
// user's wallet key to ONE guard's own action key, so that only that exact
// guard code can open it inside Lit.
//
// Scheme (version 1):
//   - a one-time secp256k1 key pair is made for each encryption;
//   - shared secret = ECDH(one-time key, guard's public key), the x coordinate;
//   - AES-256 key = HKDF-SHA256(shared secret, salt = one-time public key,
//     info = "mint-guard key wrap v1");
//   - AES-256-GCM with a random 12-byte IV; the associated data names the chain
//     and the owner wallet, so a blob for one wallet can't pass as another's;
//   - the plaintext is the 32 raw bytes of the wallet key.
// Output ("inner blob"): { v: 1, epk, iv, ct }, all 0x hex.
//
// The opening side runs inside the guard (and the crypto probe) and must stay
// byte-for-byte compatible with this file. test/keywrap.test.mjs checks that.

import { ethers } from "ethers";

export const KEY_WRAP_VERSION = 1;
export const KEY_WRAP_INFO = "mint-guard key wrap v1";

const subtle = globalThis.crypto.subtle;
const utf8 = (s) => ethers.utils.toUtf8Bytes(s);

export function keyWrapAad(chainId, owner) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("chainId must be a positive whole number");
  return utf8(`mint-guard v1|${chainId}|${ethers.utils.getAddress(owner)}`);
}

async function aesKeyFrom(sharedSecretHex, epkHex, usage) {
  const ikm = await subtle.importKey("raw", ethers.utils.arrayify(sharedSecretHex), "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: ethers.utils.arrayify(epkHex), info: utf8(KEY_WRAP_INFO) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

function checkGuardPublicKey(guardPublicKey) {
  if (typeof guardPublicKey !== "string" || !/^0x04[0-9a-fA-F]{128}$/.test(guardPublicKey)) {
    throw new Error("the guard's public key must be 0x04 followed by 128 hex characters");
  }
  ethers.utils.computeAddress(guardPublicKey); // throws if it isn't a point on the curve
}

// Encrypts `privateKey` (the user's wallet key) to the guard. Refuses if the
// key isn't the wallet named as owner: the user sees that address and confirms it.
export async function wrapKeyForGuard({ privateKey, guardPublicKey, chainId, owner }) {
  checkGuardPublicKey(guardPublicKey);
  const wallet = new ethers.Wallet(privateKey); // throws on a malformed key
  if (wallet.address !== ethers.utils.getAddress(owner)) throw new Error("this key is not the owner wallet's key");
  const oneTime = new ethers.utils.SigningKey(ethers.utils.randomBytes(32));
  const shared = oneTime.computeSharedSecret(guardPublicKey);
  const epk = oneTime.publicKey;
  const iv = ethers.utils.randomBytes(12);
  const key = await aesKeyFrom(shared, epk, "encrypt");
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: keyWrapAad(chainId, owner), tagLength: 128 },
    key,
    ethers.utils.arrayify(wallet.privateKey),
  );
  return { v: KEY_WRAP_VERSION, epk, iv: ethers.utils.hexlify(iv), ct: ethers.utils.hexlify(new Uint8Array(ct)) };
}

// Reads the text the local encryption page gives (tools/encrypt-key.html).
// Returns the inner blob, or throws in plain words without repeating the text.
export function readInnerBlobText(text) {
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(text)) throw new Error("That is a private key, not the encrypted text. It wasn't sent or saved. Private keys go only into the offline encryption page: make a new wallet and don't use this one.");
  let b = null;
  try {
    b = JSON.parse(text);
  } catch {
    // handled below
  }
  const ok = b && typeof b === "object" && !Array.isArray(b) && Object.keys(b).sort().join() === "ct,epk,iv,v" && b.v === KEY_WRAP_VERSION &&
    /^0x04[0-9a-fA-F]{128}$/.test(b.epk) && /^0x[0-9a-fA-F]{24}$/.test(b.iv) && /^0x[0-9a-fA-F]{96}$/.test(b.ct);
  if (!ok) throw new Error('That isn\'t the whole encrypted text from the encryption page. It starts with {"v":1 and ends with }. Use the page\'s Copy button. Nothing was sent or saved.');
  return b;
}

// The opening side, for local tests only (inside Lit the guard has its own copy).
// Returns the wallet address of the key, or null if the blob doesn't open.
export async function openWrappedKeyAddress({ guardPrivateKey, blob, chainId, owner }) {
  try {
    const shared = new ethers.utils.SigningKey(guardPrivateKey).computeSharedSecret(blob.epk);
    const key = await aesKeyFrom(shared, blob.epk, "decrypt");
    const pt = await subtle.decrypt(
      { name: "AES-GCM", iv: ethers.utils.arrayify(blob.iv), additionalData: keyWrapAad(chainId, owner), tagLength: 128 },
      key,
      ethers.utils.arrayify(blob.ct),
    );
    return new ethers.Wallet(new Uint8Array(pt)).address;
  } catch (err) {
    return null;
  }
}
