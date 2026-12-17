// Mint Guard: crypto probe v1 (measurement only, Milestone 3 option D)
// ---------------------------------------------------------------------
// Answers, from inside Lit, the questions the option D guard depends on:
//   1. Is WebCrypto (HKDF, AES-GCM) available, so the inner layer (encrypted
//      to this action's own key) can be opened here?
//   2. Do Lit.Actions.Encrypt / Decrypt with our PKP work, and does a blob
//      wrapped in one run open in a later run?
//   3. Do Encrypt and Decrypt count toward the 10 key operations per run?
//   4. How long does each layer take to open?
//
// The only key it ever opens is a THROWAWAY test key made by the probe script
// (never funded). Even so, it never returns or logs that key: only its wallet
// address. It signs nothing and makes no web requests.
//
// Ops (js_params.op):
//   "info"      -> this action's public encryption key and what the runtime offers
//   "roundtrip" -> wrap the inner blob with the PKP, unwrap it, open the inner
//                  layer; also checks a tampered blob and a wrong owner are refused
//   "unwrap"    -> open a blob wrapped in an EARLIER run
//   "limit"     -> call one kind of key operation until Lit stops it

const PROBE = {
  VERSION: "cryptoprobe-v1",
  KEY_WRAP_INFO: "mint-guard key wrap v1", // must match src/keywrap.mjs
  LIMIT_CALLS: 14,
};

async function main(params) {
  try {
    return await run(params && typeof params === "object" ? params : {});
  } catch (err) {
    // The throwaway key may be in scope: fixed text only.
    return { ok: false, version: PROBE.VERSION, reason: "unexpected error" };
  }
}

async function run(p) {
  if (p.op === "info") return opInfo();
  if (p.op === "roundtrip") return opRoundtrip(p);
  if (p.op === "unwrap") return opUnwrap(p);
  if (p.op === "limit") return opLimit(p);
  return { ok: false, version: PROBE.VERSION, reason: "unknown op" };
}

// ---- ops ----------------------------------------------------------------------

async function opInfo() {
  const own = new ethers.utils.SigningKey(await Lit.Actions.getLitActionPrivateKey());
  const runtime = {
    hasCrypto: typeof crypto === "object" && crypto !== null,
    hasSubtle: typeof crypto === "object" && crypto !== null && typeof crypto.subtle === "object",
    hasGetRandomValues: typeof crypto === "object" && crypto !== null && typeof crypto.getRandomValues === "function",
    litEncrypt: typeof Lit.Actions.Encrypt,
    litDecrypt: typeof Lit.Actions.Decrypt,
    ethersVersion: ethers.version || null,
  };
  // A self-test of exactly the WebCrypto calls the inner layer needs.
  try {
    const k = await aesKey(ethers.utils.hexlify(ethers.utils.randomBytes(32)), own.publicKey, ["encrypt", "decrypt"]);
    const iv = new Uint8Array(12);
    const aad = utf8("self-test");
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, k, utf8("hello"));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aad, tagLength: 128 }, k, ct);
    runtime.webCryptoSelfTest = ethers.utils.toUtf8String(new Uint8Array(pt)) === "hello" ? "passed" : "wrong result";
  } catch (err) {
    runtime.webCryptoSelfTest = "failed: " + short(err);
  }
  return { ok: true, version: PROBE.VERSION, op: "info", actionAddress: ethers.utils.computeAddress(own.publicKey), actionPublicKey: own.publicKey, runtime };
}

async function opRoundtrip(p) {
  const f = readCommon(p, ["inner"]);
  if (f.error) return refuse(f.error);
  const inner = JSON.stringify(p.inner);
  const ms = {};
  let t = perfNow();
  let wrapped, back;
  try {
    wrapped = await Lit.Actions.Encrypt({ pkpId: f.pkpId, message: inner });
  } catch (err) {
    return refuse("Lit.Actions.Encrypt failed: " + short(err));
  }
  ms.outerEncrypt = since(t);
  t = perfNow();
  try {
    back = await Lit.Actions.Decrypt({ pkpId: f.pkpId, ciphertext: wrapped });
  } catch (err) {
    return refuse("Lit.Actions.Decrypt failed: " + short(err));
  }
  ms.outerDecrypt = since(t);
  t = perfNow();
  const ownKey = await Lit.Actions.getLitActionPrivateKey();
  ms.actionKey = since(t);
  t = perfNow();
  const address = await openInner(ownKey, p.inner, f.chainId, f.owner);
  ms.innerOpen = since(t);

  // Tampered blob: flip the last byte of the ciphertext.
  const ct = p.inner.ct;
  const flipped = ct.slice(0, -2) + ((parseInt(ct.slice(-2), 16) ^ 1).toString(16).padStart(2, "0"));
  const tampered = await openInner(ownKey, { ...p.inner, ct: flipped }, f.chainId, f.owner);
  // The right blob, but claimed for another wallet (the associated data differs).
  const wrongOwner = await openInner(ownKey, p.inner, f.chainId, ethers.utils.computeAddress(ethers.utils.keccak256(utf8("someone else"))));

  return {
    ok: true,
    version: PROBE.VERSION,
    op: "roundtrip",
    wrapped,
    wrappedLength: typeof wrapped === "string" ? wrapped.length : null,
    sameAfterUnwrap: back === inner,
    address,
    matchesOwner: address === f.owner,
    tamperedRefused: tampered === null,
    wrongOwnerRefused: wrongOwner === null,
    keyOperationsUsed: 3,
    ms,
  };
}

async function opUnwrap(p) {
  const f = readCommon(p, ["wrapped"]);
  if (f.error) return refuse(f.error);
  if (typeof p.wrapped !== "string" || p.wrapped.length > 20000) return refuse("wrapped must be a string");
  const ms = {};
  let t = perfNow();
  let back;
  try {
    back = await Lit.Actions.Decrypt({ pkpId: f.pkpId, ciphertext: p.wrapped });
  } catch (err) {
    return refuse("Lit.Actions.Decrypt failed: " + short(err));
  }
  ms.outerDecrypt = since(t);
  let inner;
  try {
    inner = JSON.parse(back);
  } catch (err) {
    return refuse("the unwrapped blob is not the inner blob");
  }
  t = perfNow();
  const ownKey = await Lit.Actions.getLitActionPrivateKey();
  const address = await openInner(ownKey, inner, f.chainId, f.owner);
  ms.actionKeyAndInnerOpen = since(t);
  return { ok: true, version: PROBE.VERSION, op: "unwrap", address, matchesOwner: address === f.owner, ms };
}

async function opLimit(p) {
  for (const k of Object.keys(p)) if (["op", "pkpId", "kind"].indexOf(k) === -1) return refuse("unexpected field: " + k);
  if (typeof p.pkpId !== "string" || !ethers.utils.isAddress(p.pkpId)) return refuse("pkpId must be a wallet address");
  const pkpId = ethers.utils.getAddress(p.pkpId);
  const kinds = {
    encrypt: () => Lit.Actions.Encrypt({ pkpId, message: "limit test" }),
    actionkey: () => Lit.Actions.getLitActionPrivateKey(),
    decrypt: null,
  };
  if (!(p.kind in kinds)) return refuse("kind must be encrypt, decrypt or actionkey");
  let before = 0; // operations done before the loop
  let call = kinds[p.kind];
  if (p.kind === "decrypt") {
    let c;
    try {
      c = await Lit.Actions.Encrypt({ pkpId, message: "limit test" });
    } catch (err) {
      return refuse("Lit.Actions.Encrypt failed: " + short(err));
    }
    before = 1;
    call = () => Lit.Actions.Decrypt({ pkpId, ciphertext: c });
  }
  let succeeded = 0;
  let firstError = null;
  for (let i = 0; i < PROBE.LIMIT_CALLS; i++) {
    try {
      await call();
      succeeded++;
    } catch (err) {
      firstError = short(err);
      break;
    }
  }
  return { ok: true, version: PROBE.VERSION, op: "limit", kind: p.kind, encryptsBefore: before, tried: PROBE.LIMIT_CALLS, succeeded, firstError };
}

// ---- the inner layer (must match src/keywrap.mjs) ------------------------------

// Returns the wallet address of the key inside the blob, or null if it doesn't open.
async function openInner(ownKey, blob, chainId, owner) {
  try {
    if (!blob || blob.v !== 1) return null;
    if (!/^0x04[0-9a-fA-F]{128}$/.test(blob.epk) || !/^0x[0-9a-fA-F]{24}$/.test(blob.iv) || !/^0x[0-9a-fA-F]{96}$/.test(blob.ct)) return null;
    const shared = new ethers.utils.SigningKey(ownKey).computeSharedSecret(blob.epk);
    const key = await aesKey(shared, blob.epk, ["decrypt"]);
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ethers.utils.arrayify(blob.iv), additionalData: utf8("mint-guard v1|" + chainId + "|" + owner), tagLength: 128 },
      key,
      ethers.utils.arrayify(blob.ct),
    );
    const bytes = new Uint8Array(pt);
    if (bytes.length !== 32) return null;
    return new ethers.Wallet(bytes).address;
  } catch (err) {
    return null;
  }
}

async function aesKey(sharedHex, epkHex, usages) {
  const ikm = await crypto.subtle.importKey("raw", ethers.utils.arrayify(sharedHex), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: ethers.utils.arrayify(epkHex), info: utf8(PROBE.KEY_WRAP_INFO) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

// ---- helpers --------------------------------------------------------------------

function readCommon(p, extra) {
  const allowed = ["op", "pkpId", "chainId", "owner"].concat(extra);
  for (const k of Object.keys(p)) if (allowed.indexOf(k) === -1) return { error: "unexpected field: " + k };
  if (typeof p.pkpId !== "string" || !ethers.utils.isAddress(p.pkpId)) return { error: "pkpId must be a wallet address" };
  if (!Number.isSafeInteger(p.chainId) || p.chainId <= 0) return { error: "chainId must be a positive whole number" };
  if (typeof p.owner !== "string" || !ethers.utils.isAddress(p.owner)) return { error: "owner must be a wallet address" };
  return { pkpId: ethers.utils.getAddress(p.pkpId), chainId: p.chainId, owner: ethers.utils.getAddress(p.owner) };
}

function refuse(reason) {
  return { ok: false, version: PROBE.VERSION, reason };
}

function utf8(s) {
  return ethers.utils.toUtf8Bytes(s);
}

function perfNow() {
  return typeof performance === "object" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function since(t) {
  return Math.round((perfNow() - t) * 10) / 10;
}

function short(err) {
  return String((err && err.message) || err).slice(0, 200);
}
