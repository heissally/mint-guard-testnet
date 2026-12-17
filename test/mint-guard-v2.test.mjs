// Tests for lit-actions/mint-guard-v2.js (option D: mints from the user's own
// WL wallet; the key is kept as a double-locked blob).
//
// They run the real guard code, built exactly as Lit gets it (template +
// manifest), on your computer with:
// - a fake Lit: the guard's action key, a vault PKP that really encrypts
//   (AES-GCM) and only for its own pkpId, and Lit's 10 key-operation limit;
// - a fake OpenSea, a fake chain and a fake Cloudflare clock;
// - a fake clock, so waiting 30 seconds takes no time.
// No network, no real keys, no money.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { ethers } from "ethers";
import { guardSourceV2, canonicalManifestV2, readTemplateV2, signMintApprovalV2, APPROVAL_TYPES_V2 } from "../src/guard-v2.mjs";
import { wrapKeyForGuard } from "../src/keywrap.mjs";
import { SEADROP_ADDRESS, seadropInterface } from "../src/seadrop.mjs";

const TESTNET = 46630;
const MAINNET = 4663;
const TEMPLATE = readTemplateV2();
const START = Date.UTC(2026, 11, 20, 19, 0, 0); // the stage opens (real time, ms)
const START_S = START / 1000;
const NFT = "0x1111111111111111111111111111111111111111";
const OTHER_NFT = "0x2222222222222222222222222222222222222222";
const FEE_RECIPIENT = "0x0000a26b00c1F0DF003000390027140000fAa719";
const PRICE = ethers.utils.parseEther("0.015");
const MAX_PRICE = ethers.utils.parseEther("0.02");
const CEILING = ethers.utils.parseEther("0.1").toString();
const OPENSEA_KEY = "test_opensea_key_123";
const nftIface = new ethers.utils.Interface(["function getMintStats(address minter) view returns (uint256, uint256, uint256)"]);
const hex = (n) => "0x" + BigInt(n.toString()).toString(16);
const stranger = ethers.Wallet.createRandom();

// ---- a fake vault PKP: real AES-GCM, a key per pkpId -------------------------------

function vaultKey(pkpId) {
  return createHash("sha256").update("fake vault " + pkpId.toLowerCase()).digest();
}
function vaultEncrypt(pkpId, message) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", vaultKey(pkpId), iv);
  const ct = Buffer.concat([c.update(message, "utf8"), c.final(), c.getAuthTag()]);
  return Buffer.concat([iv, ct]).toString("base64");
}
function vaultDecrypt(pkpId, ciphertext) {
  const b = Buffer.from(ciphertext, "base64");
  const d = createDecipheriv("aes-256-gcm", vaultKey(pkpId), b.subarray(0, 12));
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString("utf8");
}

// ---- the fake world ---------------------------------------------------------------

async function makeWorld(options = {}) {
  const chainId = options.chainId ?? MAINNET;
  const owner = ethers.Wallet.createRandom(); // the user's WL wallet
  const action = ethers.Wallet.createRandom(); // in Lit, derived from the guard's CID
  const vault = ethers.Wallet.createRandom().address; // the vault PKP's id
  const chain = { block: 1000, baseFee: 20_000_000, nonce: 3, pendingNonce: null, balance: ethers.utils.parseEther("0.1"), minted: 0, ...options.chain };
  const litAheadMs = options.litAheadMs ?? 3;

  let vt = START + (options.startOffsetMs ?? -30_000) + 0.437;
  const perfOrigin = vt - 12_345;
  const step = () => (vt += 0.01);
  const fakePerformance = { now: () => (step(), vt - perfOrigin) };
  const fakeDate = { now: () => (step(), Math.floor(vt + litAheadMs)) };
  const fakeSetTimeout = (fn, ms) => {
    vt += Math.max(0, ms) + 10;
    Promise.resolve().then(fn);
    return 0;
  };

  const log = { opensea: [], sends: [], requests: 0, keyCalls: [], encrypts: [], decrypts: [] };
  const urls = chainId === MAINNET
    ? { rpc: "https://rpc.mainnet.chain.robinhood.com", sequencer: "https://sequencer.mainnet.chain.robinhood.com" }
    : { rpc: "https://rpc.testnet.chain.robinhood.com", sequencer: "https://sequencer.testnet.chain.robinhood.com" };
  const world = { chainId, owner, action, vault, chain, log, now: () => vt, urls, openseaAnswer: options.openseaAnswer };

  async function fakeFetch(url, init = {}) {
    log.requests++;
    const rtt = url.includes("cloudflare") ? 8 : url.includes("opensea") ? 180 : 30;
    vt += rtt / 2;
    const at = vt;
    const response = route(url, init, at);
    vt += rtt / 2;
    if (response instanceof Error) throw response;
    return response;
  }
  function route(url, init, at) {
    if (url === "https://www.cloudflare.com/cdn-cgi/trace") return new Response(`fl=1\nts=${Math.floor(at / 1000)}.000\nloc=US\n`);
    if (url.startsWith("https://api.opensea.io/api/v2/drops/")) {
      const body = JSON.parse(init.body);
      log.opensea.push({ at, url, body, apiKey: init.headers["X-API-KEY"] });
      const answer = (world.openseaAnswer || defaultOpenSea)(at, body, world);
      return Response.json(answer.body, { status: answer.status });
    }
    if (url === urls.rpc || url === urls.sequencer) return Response.json({ jsonrpc: "2.0", id: 1, ...rpc(url, JSON.parse(init.body), at) });
    return new Error(`unexpected URL in test: ${url}`);
  }
  function rpc(url, { method, params }, at) {
    if (method === "eth_getBlockByNumber") return { result: { number: hex(chain.block), baseFeePerGas: hex(chain.baseFee) } };
    if (method === "eth_getTransactionCount") return { result: hex(params[1] === "pending" ? chain.pendingNonce ?? chain.nonce : chain.nonce) };
    if (method === "eth_getBalance") return { result: options.rawBalance ?? hex(chain.balance) };
    if (method === "eth_call") {
      if (params[0].data.slice(0, 10) === nftIface.getSighash("getMintStats")) {
        world.statsAsked = nftIface.decodeFunctionData("getMintStats", params[0].data)[0];
        return { result: nftIface.encodeFunctionResult("getMintStats", [chain.minted, 10, 3333]) };
      }
      return { error: { message: "execution reverted" } };
    }
    if (method === "eth_sendRawTransaction") {
      log.sends.push({ url, raw: params[0], at });
      return { result: ethers.utils.keccak256(params[0]) };
    }
    return { error: { message: `method ${method} not in this fake` } };
  }

  let keyOps = 0; // per run, like Lit
  const Lit = {
    Actions: {
      getLitActionPrivateKey: async () => {
        if (++keyOps > 10) throw new Error("You may not perform more than 10 key operations per session");
        log.keyCalls.push(vt);
        return action.privateKey;
      },
      Encrypt: async ({ pkpId, message }) => {
        log.encrypts.push(pkpId);
        if (pkpId !== world.vault) throw new Error("PKP not permitted for this action");
        return vaultEncrypt(pkpId, message);
      },
      Decrypt: async ({ pkpId, ciphertext }) => {
        log.decrypts.push({ pkpId, at: vt });
        if (pkpId !== world.vault) throw new Error("PKP not permitted for this action");
        return vaultDecrypt(pkpId, ciphertext);
      },
    },
  };

  world.settings = { chainId, maxSpendWei: options.maxSpendWei ?? CEILING, owner: owner.address, vault };
  const source = guardSourceV2(world.settings, TEMPLATE);
  // eslint-disable-next-line no-new-func
  world.main = new Function("Lit", "ethers", "fetch", "setTimeout", "performance", "Date", `${source}\nreturn main;`)(
    Lit, ethers, fakeFetch, fakeSetTimeout, fakePerformance, fakeDate,
  );
  world.run = async (params) => {
    keyOps = 0;
    const result = await world.main(params);
    assertNoSecrets(result, world);
    if (params && typeof params.wrapped === "string" && params.wrapped.length > 20) {
      assert.ok(!JSON.stringify(result).includes(params.wrapped.slice(0, 60)), "the key blob from the request was returned");
    }
    return result;
  };
  // Setup as it will really happen: the encryption page makes the inner blob,
  // the guard's "wrap" op wraps it with the vault.
  world.inner = await wrapKeyForGuard({ privateKey: owner.privateKey, guardPublicKey: action.publicKey, chainId, owner: owner.address });
  world.wrapped = vaultEncrypt(vault, JSON.stringify(world.inner));
  return world;
}

function defaultOpenSea(at, body) {
  if (at < START) return { status: 409, body: { code: "NOT_MINTING", errors: ["not minting"] } };
  return { status: 200, body: { to: SEADROP_ADDRESS, data: mintSignedData({ qty: body.quantity }), value: PRICE.mul(body.quantity).toString(), stage_type: "allowlist" } };
}

function mintSignedData({ nft = NFT, qty = 1, price = PRICE, minterIfNotPayer = ethers.constants.AddressZero } = {}) {
  return seadropInterface.encodeFunctionData("mintSigned", [
    nft, FEE_RECIPIENT, minterIfNotPayer, qty,
    [price, 3, START_S, START_S + 3600, 4, 3333, 1000, true],
    123, "0x" + "11".repeat(65),
  ]);
}

function assertNoSecrets(result, world) {
  const text = JSON.stringify(result).toLowerCase();
  assert.ok(!text.includes(world.owner.privateKey.slice(2).toLowerCase()), "the owner's key leaked!");
  assert.ok(!text.includes(world.action.privateKey.slice(2).toLowerCase()), "the action key leaked!");
  assert.ok(!text.includes(world.inner.ct.slice(2).toLowerCase()), "the inner blob was returned");
  if (result.op !== "wrap") assert.ok(!text.includes(world.wrapped.toLowerCase().slice(0, 60)), "the key blob was returned");
  for (const s of world.log.sends) assert.ok(!text.includes(s.raw.slice(2, 200).toLowerCase()), "a signed transaction was returned");
}

async function mintRequest(world, { approval: over = {}, signer = world.owner, signChainId = world.chainId, domainVersion = "2", params = {} } = {}) {
  const approval = {
    guard: world.action.address,
    nftContract: NFT,
    dropSlug: "test-drop",
    quantity: "1",
    maxPricePerNftWei: MAX_PRICE.toString(),
    notBefore: String(START_S),
    notAfter: String(START_S + 3600),
    id: "42",
    ...over,
  };
  const signature = domainVersion === "2"
    ? await signMintApprovalV2(signer, signChainId, approval)
    : await signer._signTypedData({ name: "Mint Guard", version: domainVersion, chainId: signChainId }, APPROVAL_TYPES_V2, approval);
  const extra = world.chainId === MAINNET
    ? { openseaApiKey: OPENSEA_KEY }
    : { mintTx: { to: SEADROP_ADDRESS, data: mintSignedData(), value: PRICE.toString() } };
  return { op: "mint", approval, signature, quantity: 1, wrapped: world.wrapped, ...extra, ...params };
}

// ---- the builder ------------------------------------------------------------------------

test("a v2 guard's code is fixed by its settings, however addresses are written", () => {
  const s = { chainId: MAINNET, maxSpendWei: CEILING, owner: stranger.address, vault: ethers.Wallet.createRandom().address };
  const a = guardSourceV2(s, TEMPLATE);
  assert.equal(a, guardSourceV2({ ...s, owner: s.owner.toLowerCase(), vault: s.vault.toLowerCase() }, TEMPLATE));
  assert.ok(a.startsWith(TEMPLATE));
  assert.ok(a.endsWith(`\nconst MANIFEST=${canonicalManifestV2(s)};\nasync function main(params){return run(MANIFEST,params)}\n`));
  assert.deepEqual(Object.keys(JSON.parse(canonicalManifestV2(s))), ["chainId", "maxSpendWei", "owner", "vault"]);
  for (const change of [{ chainId: TESTNET }, { maxSpendWei: "1" }, { owner: ethers.Wallet.createRandom().address }, { vault: ethers.Wallet.createRandom().address }]) {
    assert.notEqual(a, guardSourceV2({ ...s, ...change }, TEMPLATE), `changing ${Object.keys(change)[0]} must change the code`);
  }
});

test("the v2 builder refuses bad settings", () => {
  const s = { chainId: MAINNET, maxSpendWei: CEILING, owner: stranger.address, vault: ethers.Wallet.createRandom().address };
  assert.throws(() => guardSourceV2({ ...s, chainId: 1 }, TEMPLATE), /chainId/);
  assert.throws(() => guardSourceV2({ ...s, owner: "nope" }, TEMPLATE), /owner/);
  assert.throws(() => guardSourceV2({ ...s, vault: ethers.constants.AddressZero }, TEMPLATE), /vault/);
  for (const bad of ["0", "-1", "1e18", "0x10", 1000, "01"]) assert.throws(() => guardSourceV2({ ...s, maxSpendWei: bad }, TEMPLATE), /maxSpendWei/, String(bad));
  assert.throws(() => guardSourceV2({ ...s, maxSpendWei: ethers.utils.parseEther("101").toString() }, TEMPLATE), /100 ETH/);
});

test("the approval types in src/guard-v2.mjs match the guard's own", () => {
  const own = new Function("ethers", `${TEMPLATE}\nreturn APPROVAL_TYPES;`)(ethers);
  assert.deepEqual(own, APPROVAL_TYPES_V2);
});

test("a guard with broken built-in settings refuses everything", async () => {
  const w = await makeWorld();
  for (const manifest of [
    { chainId: MAINNET, owner: w.owner.address, vault: w.vault }, // no ceiling
    { ...w.settings, extra: 1 },
    { ...w.settings, maxSpendWei: "0" },
    { ...w.settings, maxSpendWei: ethers.utils.parseEther("101").toString() },
    { ...w.settings, owner: w.owner.address.toLowerCase() },
    { ...w.settings, vault: ethers.constants.AddressZero },
    { ...w.settings, chainId: 1 },
  ]) {
    const run = new Function("Lit", "ethers", `${TEMPLATE}\nreturn (p) => run(${JSON.stringify(manifest)}, p);`)({ Actions: {} }, ethers);
    const r = await run({ op: "address" });
    assert.equal(r.ok, false);
    assert.match(r.reason, /built-in settings are invalid/, JSON.stringify(manifest));
  }
});

// ---- the rules that are about what the code CAN do -------------------------------------

test("the template has no way to sign anything but a checked transaction", () => {
  for (const banned of ["signMessage", "_signTypedData", "signTypedData", "personal_sign", "eth_sign\"", "signTransaction", "eth_signTypedData"]) {
    assert.ok(!TEMPLATE.includes(banned), `the template must not contain ${banned}`);
  }
  assert.equal(TEMPLATE.split("signDigest(").length - 1, 1, "exactly one place makes a signature");
  assert.equal(TEMPLATE.split("signChecked(").length - 1, 3, "signChecked: its definition, opMint and the warm-up only");
  assert.equal(TEMPLATE.split("Lit.Actions.Encrypt(").length - 1, 1, "Encrypt only in wrap");
  assert.equal(TEMPLATE.split("Lit.Actions.Decrypt(").length - 1, 1, "Decrypt only in openOwnerWallet");
  assert.equal(TEMPLATE.split("getLitActionPrivateKey(").length - 1, 1, "one place loads the action key");
});

test("deliver, withdraw and anything that would sign a message are not operations", async () => {
  const w = await makeWorld();
  for (const op of ["deliver", "withdraw", "sign", "signMessage", "signTypedData", "transfer", "approve", "export"]) {
    const r = await w.run({ op, to: stranger.address, message: "hello" });
    assert.equal(r.ok, false);
    assert.match(r.reason, /unknown op/);
  }
  assert.equal(w.log.keyCalls.length, 0);
  assert.equal(w.log.decrypts.length, 0);
});

test("the warm-up uses a public throwaway key, never the guard's or the owner's", () => {
  const own = new Function("ethers", `${TEMPLATE}\nreturn warmUp.toString();`)(ethers);
  assert.match(own, /public throwaway key/);
  assert.doesNotMatch(own, /loadActionKey|openOwnerWallet|getLitActionPrivateKey|Decrypt/);
});

// ---- address, wrap, check ---------------------------------------------------------------

test("address: returns the guard id and its public encryption key, nothing secret", async () => {
  const w = await makeWorld();
  const r = await w.run({ op: "address" });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.guard, w.action.address);
  assert.equal(r.encryptionPublicKey, w.action.publicKey);
  assert.equal(r.owner, w.owner.address);
  assert.equal(r.vault, w.vault);
  assert.equal(r.maxSpendWei, CEILING);
  assert.equal(r.chainId, MAINNET);
  assert.equal(w.log.requests, 0);
  assert.equal(w.log.decrypts.length, 0, "address never opens a blob");
  assert.match((await w.run({ op: "address", extra: 1 })).reason, /unexpected field: extra/);
});

test("wrap then check: the blob opens to the owner's wallet", async () => {
  const w = await makeWorld();
  const wr = await w.run({ op: "wrap", inner: w.inner });
  assert.equal(wr.ok, true, wr.reason);
  assert.equal(w.log.keyCalls.length, 0, "wrap never loads a key");
  assert.equal(w.log.decrypts.length, 0, "wrap never opens anything");
  assert.deepEqual(w.log.encrypts, [w.vault], "wrap uses the vault named in the code");
  const ck = await w.run({ op: "check", wrapped: wr.wrapped });
  assert.equal(ck.ok, true, ck.reason);
  assert.equal(ck.wallet, w.owner.address);
  assert.equal(ck.isOwner, true);
  assert.equal(w.log.keyCalls.length, 1, "check uses one key operation");
});

test("wrap refuses a malformed inner blob", async () => {
  const w = await makeWorld();
  const bad = [
    [undefined, /inner must be an object/],
    [{ ...w.inner, v: 2 }, /inner.v/],
    [{ ...w.inner, epk: w.action.address }, /inner.epk/],
    [{ ...w.inner, iv: "0x00" }, /inner.iv/],
    [{ ...w.inner, ct: w.inner.ct + "00" }, /inner.ct/],
    [{ ...w.inner, key: w.owner.address }, /unexpected field: key/],
  ];
  for (const [inner, reason] of bad) assert.match((await w.run({ op: "wrap", inner })).reason, reason);
  assert.equal(w.log.encrypts.length, 0);
});

test("check refuses blobs that aren't this owner's key for this guard, via this vault", async () => {
  const w = await makeWorld();
  const otherUser = ethers.Wallet.createRandom();
  const otherGuard = ethers.Wallet.createRandom();
  const innerFor = async (o) => vaultEncrypt(w.vault, JSON.stringify(await wrapKeyForGuard({ chainId: w.chainId, ...o })));
  const cases = [
    ["another user's key", await innerFor({ privateKey: otherUser.privateKey, guardPublicKey: w.action.publicKey, owner: otherUser.address }), /doesn't open for this guard and this wallet/],
    ["a blob made for another guard (changed code)", await innerFor({ privateKey: w.owner.privateKey, guardPublicKey: otherGuard.publicKey, owner: w.owner.address }), /doesn't open for this guard/],
    ["a blob made for the other chain", vaultEncrypt(w.vault, JSON.stringify(await wrapKeyForGuard({ privateKey: w.owner.privateKey, guardPublicKey: w.action.publicKey, chainId: TESTNET, owner: w.owner.address }))), /doesn't open/],
    ["a blob wrapped by someone else's PKP", vaultEncrypt(stranger.address, JSON.stringify(w.inner)), /outer layer/],
    ["a tampered outer layer", w.wrapped.slice(0, 20) + (w.wrapped[20] === "A" ? "B" : "A") + w.wrapped.slice(21), /outer layer/],
    ["an outer layer holding junk", vaultEncrypt(w.vault, "not json"), /damaged/],
    ["an outer layer holding a key-shaped object", vaultEncrypt(w.vault, JSON.stringify({ ...w.inner, extra: 1 })), /damaged/],
  ];
  for (const [name, wrapped, reason] of cases) {
    const r = await w.run({ op: "check", wrapped });
    assert.equal(r.ok, false, name);
    assert.match(r.reason, reason, name);
  }
  for (const wrapped of [undefined, "", "a".repeat(20001), "has spaces"]) assert.match((await w.run({ op: "check", wrapped })).reason, /wrapped .* missing or malformed/);
});

test("no operation accepts a PKP from the request: the vault is fixed in the code", async () => {
  const w = await makeWorld();
  const attackerPkp = stranger.address;
  const wr = await w.run({ op: "wrap", inner: w.inner, pkpId: attackerPkp });
  assert.match(wr.reason, /unexpected field: pkpId/);
  const ck = await w.run({ op: "check", wrapped: w.wrapped, pkpId: attackerPkp });
  assert.match(ck.reason, /unexpected field: pkpId/);
  const mt = await w.run(await mintRequest(w, { params: { pkpId: attackerPkp } }));
  assert.match(mt.reason, /unexpected field: pkpId/);
  for (const field of ["vault", "pkp"]) assert.match((await w.run({ op: "check", wrapped: w.wrapped, [field]: attackerPkp })).reason, new RegExp("unexpected field: " + field));
  assert.ok(w.log.encrypts.every((p) => p === w.vault) && w.log.decrypts.every((d) => d.pkpId === w.vault), "only the vault was ever used");
});

// ---- mint: the good path -------------------------------------------------------------------

test("mainnet mint: signs FROM the owner's wallet, asks OpenSea once just after the opening", async () => {
  const w = await makeWorld();
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  assert.equal(w.log.opensea.length, 1, "exactly one OpenSea call");
  const ask = w.log.opensea[0];
  const asked = r.timings.askedAtRealMs - START;
  assert.ok(asked >= 50 && asked <= 60, `asked ${asked} ms after the opening`);
  assert.deepEqual(ask.body, { minter: w.owner.address, quantity: 1, skip_balance_check: true }, "OpenSea is asked for the owner's wallet (its WL spot)");
  assert.equal(w.statsAsked, w.owner.address, "the replay check reads the owner's mint count");
  assert.equal(w.log.sends.length, 2);
  assert.equal(w.log.sends[0].raw, w.log.sends[1].raw);
  const tx = ethers.utils.parseTransaction(w.log.sends[0].raw);
  assert.equal(tx.from, w.owner.address, "signed by the user's own WL wallet");
  assert.equal(tx.to, SEADROP_ADDRESS);
  assert.equal(tx.chainId, MAINNET);
  assert.equal(tx.type, 2);
  assert.equal(tx.nonce, 3);
  assert.ok(tx.value.eq(PRICE));
  assert.equal(tx.data, mintSignedData());
  assert.ok(tx.gasLimit.eq(300000));
  assert.ok(tx.maxFeePerGas.eq(60_000_000));
  assert.equal(r.txHash, tx.hash);
  assert.equal(r.wallet, w.owner.address);
  assert.ok(r.requestsUsed <= 48);
});

test("mint opens the key before the opening, with one key operation and one Decrypt", async () => {
  const w = await makeWorld();
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  assert.equal(w.log.keyCalls.length, 1);
  assert.equal(w.log.decrypts.length, 1);
  assert.equal(w.log.decrypts[0].pkpId, w.vault);
  assert.ok(w.log.decrypts[0].at < START, "the key blob is opened while waiting, not in the race");
  assert.equal(typeof r.timings.keyOpenMs, "number");
  const t = r.timings;
  const order = [t.askedAtRealMs, t.mintTxReadyAtRealMs, t.checkedAtRealMs, t.signedAtRealMs, t.verifiedAtRealMs];
  for (let i = 1; i < order.length; i++) assert.ok(order[i] >= order[i - 1], `timings out of order: ${order}`);
  for (const s of r.sends) assert.ok(s.answeredAtRealMs >= s.atRealMs && s.atRealMs >= t.verifiedAtRealMs);
  assert.equal(typeof t.warmUpMs, "number");
});

test("testnet mint: takes the mint from the request, never calls OpenSea, signs for testnet only", async () => {
  const w = await makeWorld({ chainId: TESTNET });
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  assert.equal(w.log.opensea.length, 0);
  const tx = ethers.utils.parseTransaction(w.log.sends[0].raw);
  assert.equal(tx.chainId, TESTNET);
  assert.equal(tx.from, w.owner.address);
  assert.ok(w.log.sends[0].at >= START + 50, "testnet also waits for the opening");
});

test("a mint up to the ceiling is allowed; the run that starts late skips the warm-up", async () => {
  const w = await makeWorld({ maxSpendWei: MAX_PRICE.toString(), startOffsetMs: 5_000 });
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.timings.warmUpMs, null);
});

// ---- mint: refusals before any key is loaded ----------------------------------------------

const beforeKey = [
  ["an approval signed by a stranger", { signer: stranger }, /not signed by this guard's owner/],
  ["an approval signed by the guard's own action key", { signerIsAction: true }, /not signed by this guard's owner/],
  ["an approval signed for the other chain", { signChainId: TESTNET }, /not signed by this guard's owner/],
  ["a v1 approval (domain version 1)", { domainVersion: "1" }, /not signed by this guard's owner/],
  ["a quantity above the approval", { params: { quantity: 2 } }, /above the approved quantity/],
  ["an approval above the spending ceiling", { approval: { maxPricePerNftWei: ethers.utils.parseEther("0.2").toString() } }, /above this guard's spending ceiling/],
  ["a missing key blob", { params: { wrapped: undefined } }, /wrapped .* missing or malformed/],
  ["an unexpected field (a recipient)", { params: { to: stranger.address } }, /unexpected field: to/],
  ["an inner blob instead of the wrapped one", { params: { inner: {} } }, /unexpected field: inner/],
  ["a mint transaction on mainnet", { params: { mintTx: { to: SEADROP_ADDRESS, data: "0x", value: "0" } } }, /unexpected field: mintTx/],
  ["a malformed signature", { params: { signature: "0x1234" } }, /signature is missing or malformed/],
  ["an expired approval", { approval: { notBefore: String(START_S - 7200), notAfter: String(START_S - 3600) } }, /expired/],
  ["a bad drop slug", { approval: { dropSlug: "../admin" } }, /drop slug/],
];
for (const [name, opts, reason] of beforeKey) {
  test(`mint refuses ${name}, before loading any key`, async () => {
    const w = await makeWorld();
    const o = opts.signerIsAction ? { signer: w.action } : opts;
    const req = await mintRequest(w, o);
    if (o.params && "wrapped" in o.params && o.params.wrapped === undefined) delete req.wrapped;
    const r = await w.run(req);
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.log.keyCalls.length, 0, "no key loaded");
    assert.equal(w.log.decrypts.length, 0, "no blob opened");
    assert.equal(w.log.opensea.length, 0);
    assert.equal(w.log.sends.length, 0);
  });
}

test("mint refuses to start more than 10 minutes before the opening", async () => {
  const w = await makeWorld({ startOffsetMs: -11 * 60_000 });
  const r = await w.run(await mintRequest(w));
  assert.match(r.reason, /too early/);
  assert.equal(w.log.keyCalls.length, 0);
});

// ---- mint: refusals after the keys, before OpenSea -----------------------------------------

const beforeOpenSea = [
  ["an approval for a different guard (e.g. an older version)", { approval: { guard: stranger.address } }, {}, /different guard/],
  ["a wallet that already minted the approved quantity (replay)", {}, { minted: 1 }, /allows 0 more/],
  ["a wallet with a transaction still pending", {}, { pendingNonce: 4 }, /still pending/],
  ["a wallet without enough ETH", {}, { balance: ethers.utils.parseEther("0.01") }, /your wallet needs at least/],
  ["gas above the cap", {}, { baseFee: 2_000_000_000 }, /above this guard's cap/],
];
for (const [name, opts, chain, reason] of beforeOpenSea) {
  test(`mint refuses ${name}, without asking OpenSea`, async () => {
    const w = await makeWorld({ chain });
    const r = await w.run(await mintRequest(w, opts));
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.log.opensea.length, 0, "the one OpenSea call must not be wasted");
    assert.equal(w.log.sends.length, 0);
  });
}

test("mint refuses a blob for someone else's wallet, before asking OpenSea", async () => {
  const w = await makeWorld();
  const otherUser = ethers.Wallet.createRandom();
  const inner = await wrapKeyForGuard({ privateKey: otherUser.privateKey, guardPublicKey: w.action.publicKey, chainId: w.chainId, owner: otherUser.address });
  const r = await w.run(await mintRequest(w, { params: { wrapped: vaultEncrypt(w.vault, JSON.stringify(inner)) } }));
  assert.match(r.reason, /doesn't open for this guard and this wallet/);
  assert.equal(w.log.opensea.length, 0);
  assert.equal(w.log.sends.length, 0);
});

test("mint refuses a blob wrapped by another PKP (someone else's Lit account)", async () => {
  const w = await makeWorld();
  const r = await w.run(await mintRequest(w, { params: { wrapped: vaultEncrypt(stranger.address, JSON.stringify(w.inner)) } }));
  assert.match(r.reason, /outer layer/);
  assert.equal(w.log.sends.length, 0);
});

// ---- mint: refusals of what OpenSea (or the request) returns ---------------------------------

const ok = (body) => () => ({ status: 200, body });
const badMints = [
  ["a different NFT contract", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ nft: OTHER_NFT }), value: PRICE.toString() }), /different NFT contract/],
  ["a mint to another wallet", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ minterIfNotPayer: stranger.address }), value: PRICE.toString() }), /another wallet/],
  ["a price above the approved maximum", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ price: MAX_PRICE.mul(2) }), value: MAX_PRICE.mul(2).toString() }), /above the approved maximum/],
  ["ETH that doesn't match the signed price", ok({ to: SEADROP_ADDRESS, data: mintSignedData(), value: PRICE.add(1).toString() }), /does not match the signed mint price/],
  ["a different quantity", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ qty: 2 }), value: PRICE.mul(2).toString() }), /different quantity/],
  ["a contract other than SeaDrop", ok({ to: OTHER_NFT, data: mintSignedData(), value: PRICE.toString() }), /SeaDrop/],
  ["an ERC-20 transfer", ok({ to: SEADROP_ADDRESS, data: "0xa9059cbb" + "00".repeat(64), value: "0" }), /unknown SeaDrop function/],
  ["an NFT approval for all (setApprovalForAll)", ok({ to: SEADROP_ADDRESS, data: "0xa22cb465" + "00".repeat(64), value: "0" }), /unknown SeaDrop function/],
  ["extra bytes after the mint data", ok({ to: SEADROP_ADDRESS, data: mintSignedData() + "deadbeef", value: PRICE.toString() }), /extra or unusual bytes/],
  ["OpenSea's 'not minting yet'", () => ({ status: 409, body: { code: "NOT_MINTING" } }), /HTTP 409, NOT_MINTING/],
];
for (const [name, openseaAnswer, reason] of badMints) {
  test(`mint refuses ${name}, and asks OpenSea only once`, async () => {
    const w = await makeWorld({ openseaAnswer });
    const r = await w.run(await mintRequest(w));
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.log.opensea.length, 1, "never a second OpenSea call");
    assert.equal(w.log.sends.length, 0, "nothing sent");
  });
}

test("testnet mint checks a mint from the request just as strictly", async () => {
  const w = await makeWorld({ chainId: TESTNET });
  const r = await w.run(await mintRequest(w, { params: { mintTx: { to: SEADROP_ADDRESS, data: mintSignedData({ minterIfNotPayer: stranger.address }), value: PRICE.toString() } } }));
  assert.match(r.reason, /another wallet/);
  assert.equal(w.log.sends.length, 0);
});

// ---- errors after a key is loaded --------------------------------------------------------------

test("after a key is loaded, an unexpected error returns fixed text", async () => {
  const w = await makeWorld({ rawBalance: "not-a-number" }); // the chain answers nonsense, after both keys are open
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, false);
  assert.equal(r.reason, "unexpected error");
  assert.equal(w.log.decrypts.length, 1, "the owner's key was open when it happened");
  assert.equal(w.log.sends.length, 0);
});
