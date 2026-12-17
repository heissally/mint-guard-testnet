// Tests for lit-actions/mint-guard-v1.js.
//
// They run the real guard code, built exactly as Lit gets it (template +
// manifest), on your computer with:
// - a fake Lit that hands out a throwaway test key;
// - a fake OpenSea, a fake chain and a fake Cloudflare clock;
// - a fake clock, so waiting 30 seconds takes no time.
// No network, no real keys, no money.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { guardSource, canonicalManifest, readTemplate, signApproval, APPROVAL_TYPES } from "../src/guard.mjs";
import { SEADROP_ADDRESS, seadropInterface } from "../src/seadrop.mjs";

const TESTNET = 46630;
const MAINNET = 4663;
const TEMPLATE = readTemplate();
const START = Date.UTC(2026, 11, 20, 19, 0, 0); // the stage opens (real time, ms)
const START_S = START / 1000;
const NFT = "0x1111111111111111111111111111111111111111";
const OTHER_NFT = "0x2222222222222222222222222222222222222222";
const FEE_RECIPIENT = "0x0000a26b00c1F0DF003000390027140000fAa719";
const PRICE = ethers.utils.parseEther("0.015");
const MAX_PRICE = ethers.utils.parseEther("0.02");
const OPENSEA_KEY = "test_opensea_key_123";
const nftIface = new ethers.utils.Interface([
  "function getMintStats(address minter) view returns (uint256, uint256, uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function transferFrom(address from, address to, uint256 tokenId)",
]);
const hex = (n) => "0x" + BigInt(n.toString()).toString(16);

// ---- the fake world -----------------------------------------------------------

function makeWorld(options = {}) {
  const chainId = options.chainId ?? MAINNET;
  const owner = ethers.Wallet.createRandom();
  const guard = ethers.Wallet.createRandom(); // in Lit, derived from the guard's CID
  const chain = { block: 1000, baseFee: 20_000_000, nonce: 3, pendingNonce: null, balance: ethers.utils.parseEther("0.1"), minted: 0, owners: {}, ...options.chain };
  const litAheadMs = options.litAheadMs ?? 3;

  // Virtual real time. Every clock read moves it on a little, so busy-waits end.
  let vt = START + (options.startOffsetMs ?? -30_000) + 0.437;
  const perfOrigin = vt - 12_345;
  const step = () => (vt += 0.01);
  const fakePerformance = { now: () => (step(), vt - perfOrigin) };
  const fakeDate = { now: () => (step(), Math.floor(vt + litAheadMs)) };
  const fakeSetTimeout = (fn, ms) => {
    vt += Math.max(0, ms) + 10; // timers wake ~10 ms late, as measured in Lit
    Promise.resolve().then(fn);
    return 0;
  };

  const log = { opensea: [], sends: [], requests: 0 };
  const urls = chainId === MAINNET
    ? { rpc: "https://rpc.mainnet.chain.robinhood.com", sequencer: "https://sequencer.mainnet.chain.robinhood.com" }
    : { rpc: "https://rpc.testnet.chain.robinhood.com", sequencer: "https://sequencer.testnet.chain.robinhood.com" };

  const world = { chainId, owner, guard, chain, log, now: () => vt, urls, openseaAnswer: options.openseaAnswer };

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
    if (url === "https://www.cloudflare.com/cdn-cgi/trace") {
      if (options.cloudflareDown) return new Error("network down");
      return new Response(`fl=1\nts=${Math.floor(at / 1000)}.000\nloc=US\n`);
    }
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
    if (method === "eth_getBalance") return { result: hex(chain.balance) };
    if (method === "eth_call") {
      const sel = params[0].data.slice(0, 10);
      if (sel === nftIface.getSighash("getMintStats")) return { result: nftIface.encodeFunctionResult("getMintStats", [chain.minted, 10, 3333]) };
      if (sel === nftIface.getSighash("ownerOf")) {
        const id = nftIface.decodeFunctionData("ownerOf", params[0].data)[0].toString();
        if (!chain.owners[id]) return { error: { message: "execution reverted" } };
        return { result: nftIface.encodeFunctionResult("ownerOf", [chain.owners[id]]) };
      }
      return { error: { message: "execution reverted" } };
    }
    if (method === "eth_sendRawTransaction") {
      log.sends.push({ url, raw: params[0], at });
      return { result: ethers.utils.keccak256(params[0]) };
    }
    return { error: { message: `method ${method} not in this fake` } };
  }

  const keyCalls = [];
  const Lit = { Actions: { getLitActionPrivateKey: async () => (keyCalls.push(at()), guard.privateKey) } };
  const at = () => vt;
  world.keyCalls = keyCalls;

  const source = guardSource({ owner: owner.address, chainId }, TEMPLATE);
  // eslint-disable-next-line no-new-func
  world.main = new Function("Lit", "ethers", "fetch", "setTimeout", "performance", "Date", `${source}\nreturn main;`)(
    Lit, ethers, fakeFetch, fakeSetTimeout, fakePerformance, fakeDate,
  );
  world.run = async (params) => {
    const result = await world.main(params);
    assertNoSecrets(result, world);
    return result;
  };
  return world;
}

// The mint OpenSea's fake builds: before the opening "not minting yet", after it a signed mint.
function defaultOpenSea(at, body, world) {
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
  assert.ok(!text.includes(world.guard.privateKey.slice(2).toLowerCase()), "private key leaked!");
  for (const s of world.log.sends) assert.ok(!text.includes(s.raw.slice(2, 200).toLowerCase()), "a signed transaction was returned");
}

// ---- approvals ------------------------------------------------------------------

async function mintRequest(world, { approval: over = {}, signer = world.owner, signChainId = world.chainId, params = {} } = {}) {
  const approval = {
    guard: world.guard.address,
    nftContract: NFT,
    dropSlug: "test-drop",
    quantity: "1",
    maxPricePerNftWei: MAX_PRICE.toString(),
    notBefore: String(START_S),
    notAfter: String(START_S + 3600),
    id: "42",
    ...over,
  };
  const signature = await signApproval(signer, signChainId, "MintApproval", approval);
  const extra = world.chainId === MAINNET
    ? { openseaApiKey: OPENSEA_KEY }
    : { mintTx: { to: SEADROP_ADDRESS, data: mintSignedData(), value: PRICE.toString() } };
  return { op: "mint", approval, signature, quantity: 1, ...extra, ...params };
}

async function shortRequest(world, kind, over = {}, signer = world.owner) {
  const nowS = Math.floor(world.now() / 1000);
  const base = kind === "DeliverApproval"
    ? { guard: world.guard.address, nftContract: NFT, tokenIds: ["7", "8"], nonce: String(world.chain.nonce), notAfter: String(nowS + 3600), id: "9" }
    : { guard: world.guard.address, amountWei: "0", nonce: String(world.chain.nonce), notAfter: String(nowS + 3600), id: "9" };
  const approval = { ...base, ...over };
  const signature = await signApproval(signer, world.chainId, kind, approval);
  return { op: kind === "DeliverApproval" ? "deliver" : "withdraw", approval, signature };
}

// ---- the builder ------------------------------------------------------------------

test("a guard's code is the same for the same owner and chain, however the owner is written", () => {
  const owner = ethers.Wallet.createRandom().address;
  const a = guardSource({ owner: owner.toLowerCase(), chainId: MAINNET }, TEMPLATE);
  const b = guardSource({ owner, chainId: MAINNET }, TEMPLATE);
  assert.equal(a, b);
  assert.ok(a.startsWith(TEMPLATE));
  assert.ok(a.endsWith(`\nconst MANIFEST=${canonicalManifest({ owner, chainId: MAINNET })};\nasync function main(params){return run(MANIFEST,params)}\n`));
  assert.notEqual(a, guardSource({ owner, chainId: TESTNET }, TEMPLATE), "testnet and mainnet guards must differ");
  assert.notEqual(a, guardSource({ owner: ethers.Wallet.createRandom().address, chainId: MAINNET }, TEMPLATE));
});

test("the builder refuses other chains and bad owners", () => {
  const owner = ethers.Wallet.createRandom().address;
  assert.throws(() => guardSource({ owner, chainId: 1 }, TEMPLATE), /chainId/);
  assert.throws(() => guardSource({ owner: "nope", chainId: MAINNET }, TEMPLATE), /owner/);
  assert.throws(() => guardSource({ owner: ethers.constants.AddressZero, chainId: MAINNET }, TEMPLATE), /zero/);
});

test("the approval types in src/guard.mjs match the guard's own", () => {
  // eslint-disable-next-line no-new-func
  const own = new Function("ethers", `${TEMPLATE}\nreturn APPROVAL_TYPES;`)(ethers);
  assert.deepEqual(own, APPROVAL_TYPES);
});

// ---- address --------------------------------------------------------------------

test("address: returns the guard wallet and the owner, nothing else", async () => {
  const w = makeWorld();
  const r = await w.run({ op: "address" });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.guard, w.guard.address);
  assert.equal(r.owner, w.owner.address);
  assert.equal(r.chainId, MAINNET);
  assert.equal(w.log.requests, 0);
  assert.match((await w.run({ op: "address", extra: 1 })).reason, /unexpected field: extra/);
});

// ---- mint: the good path -----------------------------------------------------------

test("mainnet mint: asks OpenSea once, just after the opening, then signs and sends a correct mint", async () => {
  const w = makeWorld();
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);

  assert.equal(w.log.opensea.length, 1, "exactly one OpenSea call");
  const ask = w.log.opensea[0];
  const asked = r.timings.askedAtRealMs - START;
  assert.ok(asked >= 50 && asked <= 60, `asked ${asked} ms after the opening; must be 50 to 60`);
  assert.ok(ask.at > START, "OpenSea got the request after the opening");
  assert.equal(ask.url, "https://api.opensea.io/api/v2/drops/test-drop/mint");
  assert.deepEqual(ask.body, { minter: w.guard.address, quantity: 1, skip_balance_check: true });
  assert.equal(ask.apiKey, OPENSEA_KEY);

  assert.equal(w.log.sends.length, 2, "sent to the sequencer and the RPC");
  assert.deepEqual(w.log.sends.map((s) => s.url).sort(), [w.urls.rpc, w.urls.sequencer].sort());
  assert.equal(w.log.sends[0].raw, w.log.sends[1].raw);
  const tx = ethers.utils.parseTransaction(w.log.sends[0].raw);
  assert.equal(tx.from, w.guard.address);
  assert.equal(tx.to, SEADROP_ADDRESS);
  assert.equal(tx.chainId, MAINNET);
  assert.equal(tx.type, 2);
  assert.equal(tx.nonce, 3);
  assert.ok(tx.value.eq(PRICE));
  assert.equal(tx.data, mintSignedData());
  assert.ok(tx.gasLimit.eq(300000));
  assert.ok(tx.maxFeePerGas.eq(60_000_000), "3x the base fee");
  assert.equal(r.txHash, tx.hash);
  assert.equal(r.nonce, 3);
  assert.equal(r.function, "mintSigned");
  assert.equal(r.timings.realTimeSynced, true);
  assert.ok(r.requestsUsed <= 48, `used ${r.requestsUsed} requests`);
  assert.equal(w.keyCalls.length, 1);
});

for (const litAheadMs of [700, -400]) {
  test(`mint: never asks OpenSea early, even if Lit's clock is ${litAheadMs} ms off`, async () => {
    const w = makeWorld({ litAheadMs });
    const r = await w.run(await mintRequest(w));
    assert.equal(r.ok, true, r.reason);
    const asked = r.timings.askedAtRealMs - START;
    assert.ok(asked >= 50 && asked <= 60, `asked ${asked} ms after the opening`);
    assert.ok(Math.abs(r.timings.litAheadMs - litAheadMs) <= 15, `measured Lit offset ${r.timings.litAheadMs}`);
  });
}

test("mint: if Cloudflare can't be reached, uses Lit's clock with an extra 100 ms margin", async () => {
  const w = makeWorld({ cloudflareDown: true });
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.timings.realTimeSynced, false);
  assert.ok(r.timings.askedAtRealMs - START >= 145, `asked ${r.timings.askedAtRealMs - START} ms after the opening`);
});

test("testnet mint: takes the mint from the request, never calls OpenSea, signs for testnet only", async () => {
  const w = makeWorld({ chainId: TESTNET });
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  assert.equal(w.log.opensea.length, 0);
  const tx = ethers.utils.parseTransaction(w.log.sends[0].raw);
  assert.equal(tx.chainId, TESTNET);
  assert.equal(tx.to, SEADROP_ADDRESS);
  assert.ok(w.log.sends[0].at >= START + 50, "testnet also waits for the opening");
});

test("mint timings: each stage is recorded in order, and each route's answer time too", async () => {
  const w = makeWorld();
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  const t = r.timings;
  const order = [t.askedAtRealMs, t.mintTxReadyAtRealMs, t.checkedAtRealMs, t.signedAtRealMs, t.verifiedAtRealMs];
  for (const x of order) assert.equal(typeof x, "number", JSON.stringify(t));
  for (let i = 1; i < order.length; i++) assert.ok(order[i] >= order[i - 1], `timings out of order: ${order}`);
  assert.equal(r.sends.length, 2);
  for (const s of r.sends) {
    assert.ok(s.atRealMs >= t.verifiedAtRealMs, "sent only after the readback");
    assert.ok(s.answeredAtRealMs >= s.atRealMs, "answered after it was sent");
  }
});

test("mint warm-up: runs while waiting, never with the guard's key, and is skipped if the opening is near", async () => {
  const w = makeWorld();
  const r = await w.run(await mintRequest(w));
  assert.equal(r.ok, true, r.reason);
  assert.equal(typeof r.timings.warmUpMs, "number", "warmed up during a long wait");
  assert.equal(w.log.sends.length, 2, "only the real mint was sent");
  assert.equal(ethers.utils.parseTransaction(w.log.sends[0].raw).from, w.guard.address);

  const late = makeWorld({ startOffsetMs: 5_000 }); // the run starts after the opening
  const r2 = await late.run(await mintRequest(late));
  assert.equal(r2.ok, true, r2.reason);
  assert.equal(r2.timings.warmUpMs, null, "no warm-up when there's no time for it");
});

test("the warm-up key is public and is not the guard's", () => {
  const own = new Function("ethers", `${TEMPLATE}\nreturn warmUp.toString();`)(ethers);
  assert.match(own, /public throwaway key/);
  assert.doesNotMatch(own, /loadWallet|getLitActionPrivateKey/, "the warm-up must not touch the guard's key");
});

// ---- mint: refusals before the key is loaded ---------------------------------------------

const otherWallet = ethers.Wallet.createRandom();
const beforeKey = [
  ["an approval signed by someone else", { signer: otherWallet }, /not signed by this guard's owner/],
  ["an approval signed for the other chain", { signChainId: TESTNET }, /not signed by this guard's owner/],
  ["a quantity above the approval", { params: { quantity: 2 } }, /above the approved quantity/],
  ["an unexpected field", { params: { to: otherWallet.address } }, /unexpected field: to/],
  ["a mint transaction on mainnet (mainnet must ask OpenSea)", { params: { mintTx: { to: SEADROP_ADDRESS, data: "0x", value: "0" } } }, /unexpected field: mintTx/],
  ["a missing OpenSea key", { params: { openseaApiKey: undefined } }, /openseaApiKey/],
  ["a malformed signature", { params: { signature: "0x1234" } }, /signature is missing or malformed/],
  ["an expired approval", { approval: { notBefore: String(START_S - 7200), notAfter: String(START_S - 3600) } }, /expired/],
  ["notAfter before notBefore", { approval: { notAfter: String(START_S - 1) } }, /notAfter must be after/],
  ["a bad drop slug", { approval: { dropSlug: "../admin" } }, /drop slug/],
  ["a number given as a JS number", { approval: { quantity: 1 } }, /whole number written as a string/],
];
for (const [name, opts, reason] of beforeKey) {
  test(`mint refuses ${name}, before touching the key`, async () => {
    const w = makeWorld();
    const req = await mintRequest(w, opts);
    if (opts.params && "openseaApiKey" in opts.params && opts.params.openseaApiKey === undefined) delete req.openseaApiKey;
    const r = await w.run(req);
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.keyCalls.length, 0, "the key must not be requested");
    assert.equal(w.log.opensea.length, 0);
    assert.equal(w.log.sends.length, 0);
  });
}

test("mint refuses an approval changed after it was signed", async () => {
  const w = makeWorld();
  const req = await mintRequest(w);
  req.approval.quantity = "5";
  const r = await w.run(req);
  assert.match(r.reason, /not signed by this guard's owner/);
  assert.equal(w.keyCalls.length, 0);
});

test("mint refuses to start more than 10 minutes before the opening", async () => {
  const w = makeWorld({ startOffsetMs: -11 * 60_000 });
  const r = await w.run(await mintRequest(w));
  assert.match(r.reason, /too early/);
  assert.equal(w.keyCalls.length, 0);
});

test("testnet mint refuses an OpenSea key (testnet guards never call OpenSea)", async () => {
  const w = makeWorld({ chainId: TESTNET });
  const r = await w.run(await mintRequest(w, { params: { openseaApiKey: OPENSEA_KEY } }));
  assert.match(r.reason, /unexpected field: openseaApiKey/);
});

// ---- mint: refusals after reading the chain, before OpenSea ----------------------------------

const beforeOpenSea = [
  ["an approval for a different guard wallet", { approval: { guard: otherWallet.address } }, {}, /different guard wallet/],
  ["a wallet that already minted the approved quantity (replay)", {}, { minted: 1 }, /allows 0 more/],
  ["a wallet with a transaction still pending", {}, { pendingNonce: 4 }, /still pending/],
  ["a wallet without enough ETH", {}, { balance: ethers.utils.parseEther("0.01") }, /needs at least/],
  ["gas above the cap", {}, { baseFee: 2_000_000_000 }, /above this guard's cap/],
];
for (const [name, opts, chain, reason] of beforeOpenSea) {
  test(`mint refuses ${name}, without asking OpenSea`, async () => {
    const w = makeWorld({ chain });
    const r = await w.run(await mintRequest(w, opts));
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.log.opensea.length, 0, "the one OpenSea call must not be wasted");
    assert.equal(w.log.sends.length, 0);
  });
}

// ---- mint: refusals of what OpenSea (or the request) returns -----------------------------------

const ok = (body) => () => ({ status: 200, body });
const badMints = [
  ["a different NFT contract", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ nft: OTHER_NFT }), value: PRICE.toString() }), /different NFT contract/],
  ["a mint to another wallet", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ minterIfNotPayer: otherWallet.address }), value: PRICE.toString() }), /another wallet/],
  ["a price above the approved maximum", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ price: MAX_PRICE.mul(2) }), value: MAX_PRICE.mul(2).toString() }), /above the approved maximum/],
  ["ETH that doesn't match the signed price", ok({ to: SEADROP_ADDRESS, data: mintSignedData(), value: PRICE.add(1).toString() }), /does not match the signed mint price/],
  ["a different quantity", ok({ to: SEADROP_ADDRESS, data: mintSignedData({ qty: 2 }), value: PRICE.mul(2).toString() }), /different quantity/],
  ["a contract other than SeaDrop", ok({ to: OTHER_NFT, data: mintSignedData(), value: PRICE.toString() }), /SeaDrop/],
  ["a non-mint function (an ERC-20 transfer)", ok({ to: SEADROP_ADDRESS, data: "0xa9059cbb" + "00".repeat(64), value: "0" }), /unknown SeaDrop function/],
  ["extra bytes after the mint data", ok({ to: SEADROP_ADDRESS, data: mintSignedData() + "deadbeef", value: PRICE.toString() }), /extra or unusual bytes/],
  ["a malformed value", ok({ to: SEADROP_ADDRESS, data: mintSignedData(), value: "1e18" }), /value is malformed/],
  ["OpenSea's 'not minting yet'", () => ({ status: 409, body: { code: "NOT_MINTING" } }), /HTTP 409, NOT_MINTING/],
  ["OpenSea's rate limit", () => ({ status: 429, body: { code: "RATE_LIMITED" } }), /HTTP 429, RATE_LIMITED/],
];
for (const [name, openseaAnswer, reason] of badMints) {
  test(`mint refuses ${name}, and asks OpenSea only once`, async () => {
    const w = makeWorld({ openseaAnswer });
    const r = await w.run(await mintRequest(w));
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.log.opensea.length, 1, "never a second OpenSea call");
    assert.equal(w.log.sends.length, 0, "nothing sent");
  });
}

test("testnet mint checks a mint from the request just as strictly", async () => {
  const w = makeWorld({ chainId: TESTNET });
  const r = await w.run(await mintRequest(w, { params: { mintTx: { to: SEADROP_ADDRESS, data: mintSignedData({ nft: OTHER_NFT }), value: PRICE.toString() } } }));
  assert.match(r.reason, /different NFT contract/);
  assert.equal(w.log.sends.length, 0);
  const w2 = makeWorld({ chainId: TESTNET });
  const r2 = await w2.run(await mintRequest(w2, { params: { mintTx: { to: SEADROP_ADDRESS, data: mintSignedData(), value: PRICE.toString(), gas: "1" } } }));
  assert.match(r2.reason, /unexpected field: gas/);
});

// ---- mint: replays -----------------------------------------------------------------------------

test("replay: two runs that read the chain before either mint lands use the same nonce, so only one can land", async () => {
  const w = makeWorld();
  const req = await mintRequest(w);
  const first = await w.run(req);
  w.openseaAnswer = null;
  const second = await w.run(req);
  assert.equal(first.ok, true, first.reason);
  assert.equal(second.ok, true, second.reason);
  const nonces = w.log.sends.map((s) => ethers.utils.parseTransaction(s.raw).nonce);
  assert.deepEqual([...new Set(nonces)], [3]);
});

test("replay: once the mint has landed, the same approval is refused", async () => {
  const w = makeWorld();
  const req = await mintRequest(w);
  assert.equal((await w.run(req)).ok, true);
  w.chain.minted = 1; // the mint landed
  w.chain.nonce = 4;
  const again = await w.run(req);
  assert.equal(again.ok, false);
  assert.match(again.reason, /allows 0 more/);
});

// ---- deliver -----------------------------------------------------------------------------------

test("deliver: sends each NFT to the owner, with the approved nonce and the next ones", async () => {
  const w = makeWorld({ chain: { nonce: 5 } });
  w.chain.owners = { 7: w.guard.address, 8: w.guard.address };
  const r = await w.run(await shortRequest(w, "DeliverApproval"));
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.to, w.owner.address);
  const txs = [...new Set(w.log.sends.map((s) => s.raw))].map((raw) => ethers.utils.parseTransaction(raw));
  assert.equal(txs.length, 2);
  txs.forEach((tx, i) => {
    assert.equal(tx.to, ethers.utils.getAddress(NFT));
    assert.equal(tx.nonce, 5 + i);
    assert.ok(tx.value.isZero());
    const args = nftIface.decodeFunctionData("transferFrom", tx.data);
    assert.equal(args[0], w.guard.address);
    assert.equal(args[1], w.owner.address);
    assert.equal(args[2].toString(), ["7", "8"][i]);
  });
});

const deliverRefusals = [
  ["a used or out-of-date nonce (replay)", { nonce: "4" }, /wallet nonce 4 but the wallet is at 5/],
  ["a token the guard doesn't hold", { tokenIds: ["7", "99"] }, /token 99/],
  ["the same token twice", { tokenIds: ["7", "7"] }, /listed twice/],
  ["an approval valid for more than 24 hours", { notAfter: String(START_S + 3 * 86400) }, /at most 24 hours/],
];
for (const [name, over, reason] of deliverRefusals) {
  test(`deliver refuses ${name}`, async () => {
    const w = makeWorld({ chain: { nonce: 5 } });
    w.chain.owners = { 7: w.guard.address, 8: w.guard.address };
    const r = await w.run(await shortRequest(w, "DeliverApproval", over));
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.log.sends.length, 0);
  });
}

test("deliver refuses a recipient field and approvals not from the owner", async () => {
  const w = makeWorld({ chain: { nonce: 5 } });
  w.chain.owners = { 7: w.guard.address, 8: w.guard.address };
  const req = await shortRequest(w, "DeliverApproval");
  assert.match((await w.run({ ...req, to: otherWallet.address })).reason, /unexpected field: to/);
  assert.match((await w.run(await shortRequest(w, "DeliverApproval", {}, otherWallet))).reason, /not signed by this guard's owner/);
  assert.equal(w.log.sends.length, 0);
});

// ---- withdraw ----------------------------------------------------------------------------------

test("withdraw: amount 0 sends everything minus gas, to the owner only", async () => {
  const w = makeWorld({ chain: { nonce: 2 } });
  const r = await w.run(await shortRequest(w, "WithdrawApproval"));
  assert.equal(r.ok, true, r.reason);
  const tx = ethers.utils.parseTransaction(w.log.sends[0].raw);
  assert.equal(tx.to, w.owner.address);
  assert.equal(tx.nonce, 2);
  assert.equal(tx.data, "0x");
  assert.ok(tx.value.eq(ethers.utils.parseEther("0.1").sub(tx.maxFeePerGas.mul(50000))));
});

test("withdraw: a set amount", async () => {
  const w = makeWorld({ chain: { nonce: 2 } });
  const r = await w.run(await shortRequest(w, "WithdrawApproval", { amountWei: ethers.utils.parseEther("0.03").toString() }));
  assert.equal(r.ok, true, r.reason);
  assert.ok(ethers.utils.parseTransaction(w.log.sends[0].raw).value.eq(ethers.utils.parseEther("0.03")));
});

const withdrawRefusals = [
  ["a used nonce (replay)", { nonce: "1" }, {}, /wallet nonce 1 but the wallet is at 2/],
  ["more than the wallet holds", { amountWei: ethers.utils.parseEther("1").toString() }, {}, /less than the amount plus gas/],
  ["an expired approval", { notAfter: String(START_S - 3600) }, {}, /expired/],
  ["an approval for a different guard", { guard: otherWallet.address }, {}, /different guard wallet/],
  ["a pending transaction", {}, { pendingNonce: 3 }, /still pending/],
];
for (const [name, over, chain, reason] of withdrawRefusals) {
  test(`withdraw refuses ${name}`, async () => {
    const w = makeWorld({ chain: { nonce: 2, ...chain } });
    const r = await w.run(await shortRequest(w, "WithdrawApproval", over));
    assert.equal(r.ok, false);
    assert.match(r.reason, reason);
    assert.equal(w.log.sends.length, 0);
  });
}

test("withdraw refuses a recipient field (ETH only ever goes to the owner)", async () => {
  const w = makeWorld({ chain: { nonce: 2 } });
  const req = await shortRequest(w, "WithdrawApproval");
  const r = await w.run({ ...req, to: otherWallet.address });
  assert.match(r.reason, /unexpected field: to/);
  assert.equal(w.keyCalls.length, 0);
});

test("a mint approval can't be used as a withdrawal, and vice versa", async () => {
  const w = makeWorld({ chain: { nonce: 2 } });
  const mint = await mintRequest(w);
  const r = await w.run({ op: "withdraw", approval: mint.approval, signature: mint.signature });
  assert.equal(r.ok, false);
  assert.match(r.reason, /unexpected field/);
  const wd = await shortRequest(w, "WithdrawApproval");
  const r2 = await w.run({ ...wd, op: "mint", quantity: 1, openseaApiKey: OPENSEA_KEY });
  assert.equal(r2.ok, false);
  assert.equal(w.log.sends.length, 0);
});

// ---- everything else ---------------------------------------------------------------------------

test("refuses unknown ops and bad js_params", async () => {
  const w = makeWorld();
  assert.match((await w.run({ op: "sign" })).reason, /unknown op/);
  for (const p of [undefined, null, "mint", [1]]) assert.match((await w.run(p)).reason, /js_params must be an object/);
  assert.equal(w.keyCalls.length, 0);
});

test("a guard built with a broken manifest refuses everything", async () => {
  // eslint-disable-next-line no-new-func
  const main = new Function("Lit", "ethers", `${TEMPLATE}\nconst MANIFEST={"chainId":1,"owner":"0x0000000000000000000000000000000000000001"};\nasync function main(params){return run(MANIFEST,params)}\nreturn main;`)({}, ethers);
  assert.match((await main({ op: "address" })).reason, /built-in settings are invalid/);
});
