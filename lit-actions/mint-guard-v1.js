// Mint Guard v1: the template
// ---------------------------
// One guard per user. A guard is this file plus two lines that
// src/guard.mjs appends:
//   const MANIFEST={"chainId":4663,"owner":"0x..."};
//   async function main(params){return run(MANIFEST,params)}
// Lit derives the guard's wallet key from the exact code (its CID), so the
// owner and the chain are part of the wallet's identity: nobody can change
// them without getting a different wallet.
//
// Anyone with a Lit account can run the same code and reach the same key
// (Lit docs, "Derived Actions"). So this guard does NOTHING that moves money
// unless the owner's own wallet signed an approval for exactly that, and it
// can only ever send ETH and NFTs to the owner's wallet.
// Design and reasoning: docs/milestone-3-design.md.
//
// Operations (js_params.op):
//   "address"  -> the guard's wallet address. Public information, no approval.
//   "mint"     -> Way B: waits until the stage opens, gets the mint transaction
//                 (mainnet: from OpenSea's official build-mint, asked ONCE;
//                 testnet: from the request), checks it, signs it and sends it.
//   "deliver"  -> sends NFTs the guard owns to the owner's wallet.
//   "withdraw" -> sends ETH to the owner's wallet.
//
// Safety rules this file follows:
// - It never returns, prints or logs the private key, or a signed transaction.
// - Every check that can happen before the key is loaded happens before it.
// - After the key is loaded, unexpected errors return fixed text only.
// - Anything unexpected (unknown field, bad number, failed check) = no signature.

const GUARD = {
  VERSION: "mint-guard-v1",

  // OpenSea's SeaDrop v1. Same address and code on testnet and mainnet.
  SEADROP: "0x00005EA00Ac477B1030CE78506496e8C2dE24bf5",

  // The chains a guard can be built for. Where a guard gets its mint
  // transaction from is fixed by its chain:
  // - mainnet asks OpenSea's official API, and nothing else;
  // - testnet takes it from the request, because OpenSea has no testnet drops.
  NETWORKS: {
    46630: {
      name: "Robinhood Chain testnet",
      rpc: "https://rpc.testnet.chain.robinhood.com",
      sequencer: "https://sequencer.testnet.chain.robinhood.com",
      mintSource: "request",
    },
    4663: {
      name: "Robinhood Chain mainnet",
      rpc: "https://rpc.mainnet.chain.robinhood.com",
      sequencer: "https://sequencer.mainnet.chain.robinhood.com",
      mintSource: "opensea",
    },
  },
  OPENSEA_API: "https://api.opensea.io/api/v2",
  TRACE_URL: "https://www.cloudflare.com/cdn-cgi/trace",

  // Gas caps. A real allowlist mint used about 155,000 gas.
  MINT_GAS_LIMIT: 300000,
  DELIVER_GAS_LIMIT: 150000, // per NFT
  WITHDRAW_GAS_LIMIT: 50000,
  MAX_FEE_PER_GAS_WEI: "1000000000", // 1 gwei, never more
  BASE_FEE_MULTIPLIER: 3, // offer 3x the current base fee, up to the cap

  // Time rules.
  MAX_EARLY_START_S: 600, // a mint run may start at most 10 min before the stage
  MAX_SHORT_APPROVAL_S: 86400, // deliver/withdraw approvals: at most 24 h ahead
  OPEN_MARGIN_MS: 50, // ask OpenSea this long after the stage opens (real time)
  NO_SYNC_EXTRA_MARGIN_MS: 100, // extra margin if Cloudflare can't be reached
  WARM_UP_MIN_LEAD_MS: 300, // warm up the sign code only if the opening is at least this far away

  MAX_DELIVER_TOKENS: 8,
  MAX_MINT_QUANTITY: 100,

  // Lit allows 50 web requests per run; keep 2 spare. Real-time sync budget
  // and settings are the ones measured in lit-actions/clocktest.js (v4).
  MAX_REQUESTS: 48,
  CLOUDFLARE_BUDGET: 22,
  COARSE_SAMPLES: 12,
  MAX_PASSES: 2,
  MARGIN_MS: 10,
  TIMER_LATE_MS: 12,
  GOOD_ENOUGH_MS: 12,
};

// The owner's approvals (EIP-712 typed data). src/guard.mjs has the same
// types for signing; the tests fail if the two ever differ.
const APPROVAL_TYPES = {
  MintApproval: [
    { name: "guard", type: "address" },
    { name: "nftContract", type: "address" },
    { name: "dropSlug", type: "string" },
    { name: "quantity", type: "uint256" },
    { name: "maxPricePerNftWei", type: "uint256" },
    { name: "notBefore", type: "uint256" },
    { name: "notAfter", type: "uint256" },
    { name: "id", type: "uint256" },
  ],
  DeliverApproval: [
    { name: "guard", type: "address" },
    { name: "nftContract", type: "address" },
    { name: "tokenIds", type: "uint256[]" },
    { name: "nonce", type: "uint256" },
    { name: "notAfter", type: "uint256" },
    { name: "id", type: "uint256" },
  ],
  WithdrawApproval: [
    { name: "guard", type: "address" },
    { name: "amountWei", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "notAfter", type: "uint256" },
    { name: "id", type: "uint256" },
  ],
};

const MINT_PARAMS_TUPLE =
  "tuple(uint256 mintPrice, uint256 maxTotalMintableByWallet, uint256 startTime, uint256 endTime, uint256 dropStageIndex, uint256 maxTokenSupplyForStage, uint256 feeBps, bool restrictFeeRecipients)";
const SEADROP_IFACE = new ethers.utils.Interface([
  "function mintPublic(address nftContract, address feeRecipient, address minterIfNotPayer, uint256 quantity) payable",
  `function mintSigned(address nftContract, address feeRecipient, address minterIfNotPayer, uint256 quantity, ${MINT_PARAMS_TUPLE} mintParams, uint256 salt, bytes signature) payable`,
  `function mintAllowList(address nftContract, address feeRecipient, address minterIfNotPayer, uint256 quantity, ${MINT_PARAMS_TUPLE} mintParams, bytes32[] proof) payable`,
]);
const ALLOWED_MINT_FUNCTIONS = ["mintPublic", "mintSigned", "mintAllowList"];
const NFT_IFACE = new ethers.utils.Interface([
  "function getMintStats(address minter) view returns (uint256 minterNumMinted, uint256 currentTotalSupply, uint256 maxSupply)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function transferFrom(address from, address to, uint256 tokenId)",
]);

let requestsUsed = 0;
let keyTouched = false;

// A refusal we wrote ourselves: its text is always safe to return.
class Refusal extends Error {}
function fail(reason) {
  throw new Refusal(reason);
}
function refuse(reason) {
  return { ok: false, version: GUARD.VERSION, reason };
}

// LIT: Lit runs this inside its TEE; main() (appended by src/guard.mjs) calls it.
async function run(manifest, params) {
  requestsUsed = 0;
  keyTouched = false;
  let net;
  let owner;
  try {
    ({ net, owner } = checkManifest(manifest));
  } catch (err) {
    return refuse("this guard's built-in settings are invalid");
  }
  if (!isPlainObject(params)) return refuse("js_params must be an object");
  try {
    if (params.op === "address") return await opAddress(manifest, params);
    if (params.op === "mint") return await opMint(manifest, net, owner, params);
    if (params.op === "deliver") return await opDeliver(manifest, net, owner, params);
    if (params.op === "withdraw") return await opWithdraw(manifest, net, owner, params);
    return refuse("unknown op (use address, mint, deliver or withdraw)");
  } catch (err) {
    if (err instanceof Refusal) return refuse(err.message);
    // Never pass on the text of an unexpected error once the key was loaded.
    return refuse(keyTouched ? "unexpected error" : "unexpected error: " + short(err));
  }
}

function checkManifest(m) {
  if (!isPlainObject(m) || Object.keys(m).sort().join(",") !== "chainId,owner") throw new Error("bad manifest");
  const net = GUARD.NETWORKS[m.chainId];
  if (!net || !Number.isSafeInteger(m.chainId)) throw new Error("bad chain");
  if (typeof m.owner !== "string" || !ethers.utils.isAddress(m.owner)) throw new Error("bad owner");
  const owner = ethers.utils.getAddress(m.owner);
  if (owner !== m.owner || owner === ethers.constants.AddressZero) throw new Error("bad owner");
  return { net, owner };
}

// ---- address ----------------------------------------------------------------

async function opAddress(manifest, params) {
  onlyFields(params, ["op"]);
  const wallet = await loadWallet();
  return { ok: true, version: GUARD.VERSION, op: "address", guard: wallet.address, owner: manifest.owner, chainId: manifest.chainId };
}

// ---- mint (Way B) -----------------------------------------------------------

async function opMint(manifest, net, owner, params) {
  const t = {};
  // 1. The request. No key, no network yet.
  const extra = net.mintSource === "opensea" ? "openseaApiKey" : "mintTx";
  onlyFields(params, ["op", "approval", "signature", "quantity", extra]);
  const a = readApproval("MintApproval", params.approval);
  checkOwnerSignature("MintApproval", a, params.signature, manifest, owner);
  const quantity = params.quantity;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > GUARD.MAX_MINT_QUANTITY) fail("quantity must be a whole number from 1 to " + GUARD.MAX_MINT_QUANTITY);
  if (ethers.BigNumber.from(quantity).gt(a.quantity)) fail("quantity is above the approved quantity");
  if (net.mintSource === "opensea") {
    if (typeof params.openseaApiKey !== "string" || !/^[A-Za-z0-9_-]{10,200}$/.test(params.openseaApiKey)) fail("openseaApiKey is missing or malformed");
  } else {
    readMintTx(params.mintTx); // shape only here; the full check comes after the opening
  }
  const notBefore = toSeconds(a.notBefore, "notBefore");
  const notAfter = toSeconds(a.notAfter, "notAfter");
  if (notAfter <= notBefore) fail("notAfter must be after notBefore");
  const roughNow = Date.now() / 1000;
  if (roughNow < notBefore - GUARD.MAX_EARLY_START_S) fail("too early: a mint run may start at most 10 minutes before the stage opens");
  if (roughNow > notAfter) fail("this approval has expired");

  // 2. Real time, pinned on Cloudflare's whole-second tick.
  const clock = await syncRealTime();
  t.realTimeSynced = clock.synced;
  t.realTimePlusMinusMs = clock.plusMinusMs;
  t.litAheadMs = clock.litAheadMs;

  // 3. The key. Its address must be the guard the owner approved.
  const wallet = await loadWallet();
  if (wallet.address !== a.guard) fail("this approval is for a different guard wallet");

  // 4. One consistent view of the chain at block B (see "Replay" in the design).
  const snap = await snapshot(net, wallet.address, [{ to: a.nftContract, data: NFT_IFACE.encodeFunctionData("getMintStats", [wallet.address]) }]);
  let minted;
  try {
    minted = NFT_IFACE.decodeFunctionResult("getMintStats", snap.calls[0])[0];
  } catch (err) {
    fail("could not read getMintStats from the NFT contract");
  }
  const remaining = ethers.BigNumber.from(a.quantity).sub(minted);
  if (remaining.lt(quantity)) fail("the approval allows " + (remaining.lt(0) ? 0 : remaining.toString()) + " more NFT(s) for this wallet, not " + quantity);
  const maxValue = ethers.BigNumber.from(a.maxPricePerNftWei).mul(quantity);
  const maxFeePerGas = pickMaxFee(snap.baseFee);
  const need = maxValue.add(maxFeePerGas.mul(GUARD.MINT_GAS_LIMIT));
  if (snap.balance.lt(need)) fail("the guard wallet needs at least " + ethers.utils.formatEther(need) + " ETH for this mint and its gas");

  // 5. Wait until just after the opening, by real time. Never early.
  const openAt = notBefore * 1000 + GUARD.OPEN_MARGIN_MS + (clock.synced ? 0 : GUARD.NO_SYNC_EXTRA_MARGIN_MS);
  if (clock.now() > notAfter * 1000) fail("this approval has expired");
  // While waiting: run the check, sign and readback code once on a dummy mint,
  // so it isn't running for the first time (slow) at the opening.
  t.warmUpMs = openAt - clock.now() > GUARD.WARM_UP_MIN_LEAD_MS ? warmUp() : null;
  await waitUntil(clock, openAt);

  // 6. Get the mint transaction: one OpenSea call on mainnet, the request on testnet.
  t.askedAtRealMs = Math.round(clock.now());
  const tx = net.mintSource === "opensea"
    ? await askOpenSea(params.openseaApiKey, a.dropSlug, wallet.address, quantity)
    : readMintTx(params.mintTx);
  t.mintTxReadyAtRealMs = Math.round(clock.now());

  // 7. Check it against the approval.
  const call = checkMintTx(tx, a, quantity, maxValue);
  t.checkedAtRealMs = Math.round(clock.now());

  // 8. Sign and send.
  const raw = signChecked(wallet, {
    type: 2,
    chainId: manifest.chainId,
    nonce: snap.nonce,
    to: GUARD.SEADROP,
    value: call.value,
    data: call.data,
    gasLimit: GUARD.MINT_GAS_LIMIT,
    maxFeePerGas,
    maxPriorityFeePerGas: 0,
  }, { onSigned: () => { t.signedAtRealMs = Math.round(clock.now()); } });
  t.verifiedAtRealMs = Math.round(clock.now());
  const sent = await broadcast(net, raw.raw, clock);

  return {
    ok: sent.accepted,
    version: GUARD.VERSION,
    op: "mint",
    reason: sent.accepted ? undefined : "neither the sequencer nor the RPC accepted the transaction",
    txHash: raw.hash,
    guard: wallet.address,
    nonce: snap.nonce,
    block: snap.block,
    function: call.name,
    quantity,
    valueWei: call.value.toString(),
    maxFeePerGas: maxFeePerGas.toString(),
    stageOpensAtMs: notBefore * 1000,
    timings: t,
    sends: sent.sends,
    requestsUsed,
  };
}

function readMintTx(tx) {
  if (!isPlainObject(tx)) fail("mintTx must be an object with to, data and value");
  onlyFields(tx, ["to", "data", "value"]);
  return tx;
}

// OpenSea's official build-mint, asked exactly once. No retry: a second call
// for the same wallet within minutes is locked out (docs/way-b-timing.md).
async function askOpenSea(apiKey, slug, minter, quantity) {
  let res;
  let body = null;
  try {
    res = await limitedFetch(GUARD.OPENSEA_API + "/drops/" + encodeURIComponent(slug) + "/mint", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "X-API-KEY": apiKey },
      body: JSON.stringify({ minter, quantity, skip_balance_check: true }),
    });
    body = await res.json().catch(() => null);
  } catch (err) {
    fail("could not reach OpenSea");
  }
  if (res.status !== 200 || !isPlainObject(body)) {
    const code = body && typeof body.code === "string" ? ", " + body.code.slice(0, 40) : "";
    fail("OpenSea did not build the mint (HTTP " + res.status + code + ")");
  }
  return { to: body.to, data: body.data, value: body.value };
}

function checkMintTx(tx, a, quantity, maxValue) {
  if (typeof tx.to !== "string" || !ethers.utils.isAddress(tx.to) || ethers.utils.getAddress(tx.to) !== GUARD.SEADROP) fail("the mint does not go to OpenSea's SeaDrop contract");
  if (typeof tx.data !== "string" || !/^0x[0-9a-fA-F]{8,40000}$/.test(tx.data) || tx.data.length % 2 !== 0) fail("the mint data is malformed");
  let value;
  if (typeof tx.value === "string" && /^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(tx.value)) value = ethers.BigNumber.from(tx.value);
  else if (Number.isSafeInteger(tx.value) && tx.value >= 0) value = ethers.BigNumber.from(tx.value);
  else fail("the mint value is malformed");

  let parsed;
  try {
    parsed = SEADROP_IFACE.parseTransaction({ data: tx.data, value });
  } catch (err) {
    fail("the mint calls an unknown SeaDrop function");
  }
  if (ALLOWED_MINT_FUNCTIONS.indexOf(parsed.name) === -1) fail("the mint calls an unknown SeaDrop function");
  // Re-encode: the data must be exactly the function and its arguments, nothing extra.
  const data = SEADROP_IFACE.encodeFunctionData(parsed.name, parsed.args);
  if (data.toLowerCase() !== tx.data.toLowerCase()) fail("the mint data has extra or unusual bytes");
  const args = parsed.args;
  if (args.nftContract !== a.nftContract) fail("the mint is for a different NFT contract than approved");
  if (args.minterIfNotPayer !== ethers.constants.AddressZero) fail("the mint would send the NFT to another wallet");
  if (!args.quantity.eq(quantity)) fail("the mint is for a different quantity than asked");
  if (value.gt(maxValue)) fail("the price is above the approved maximum");
  if (parsed.name !== "mintPublic" && !args.mintParams.mintPrice.mul(quantity).eq(value)) fail("the ETH sent does not match the signed mint price");
  return { name: parsed.name, data, value };
}

// ---- deliver ----------------------------------------------------------------

async function opDeliver(manifest, net, owner, params) {
  onlyFields(params, ["op", "approval", "signature"]);
  const a = readApproval("DeliverApproval", params.approval);
  checkOwnerSignature("DeliverApproval", a, params.signature, manifest, owner);
  if (a.tokenIds.length < 1 || a.tokenIds.length > GUARD.MAX_DELIVER_TOKENS) fail("deliver 1 to " + GUARD.MAX_DELIVER_TOKENS + " NFTs at a time");
  if (new Set(a.tokenIds).size !== a.tokenIds.length) fail("a token ID is listed twice");
  checkShortApproval(a);

  const wallet = await loadWallet();
  if (wallet.address !== a.guard) fail("this approval is for a different guard wallet");
  const snap = await snapshot(net, wallet.address, a.tokenIds.map((id) => ({ to: a.nftContract, data: NFT_IFACE.encodeFunctionData("ownerOf", [id]) })));
  checkApprovalNonce(a, snap);
  for (let i = 0; i < a.tokenIds.length; i++) {
    let holder;
    try {
      holder = NFT_IFACE.decodeFunctionResult("ownerOf", snap.calls[i])[0];
    } catch (err) {
      fail("could not read the owner of token " + a.tokenIds[i]);
    }
    if (holder !== wallet.address) fail("token " + a.tokenIds[i] + " is not in the guard wallet");
  }
  const maxFeePerGas = pickMaxFee(snap.baseFee);
  const gas = maxFeePerGas.mul(GUARD.DELIVER_GAS_LIMIT).mul(a.tokenIds.length);
  if (snap.balance.lt(gas)) fail("the guard wallet needs at least " + ethers.utils.formatEther(gas) + " ETH for gas");

  const signed = [];
  for (let i = 0; i < a.tokenIds.length; i++) {
    signed.push(signChecked(wallet, {
      type: 2,
      chainId: manifest.chainId,
      nonce: snap.nonce + i,
      to: a.nftContract,
      value: 0,
      // LIT: the recipient is the owner from the code, never from the request.
      data: NFT_IFACE.encodeFunctionData("transferFrom", [wallet.address, owner, a.tokenIds[i]]),
      gasLimit: GUARD.DELIVER_GAS_LIMIT,
      maxFeePerGas,
      maxPriorityFeePerGas: 0,
    }, { recoverSender: true }));
  }
  const results = [];
  for (const s of signed) {
    const sent = await broadcast(net, s.raw, null);
    results.push({ txHash: s.hash, accepted: sent.accepted, sends: sent.sends });
    if (!sent.accepted) break; // later nonces would only wait behind a missing one
  }
  const all = results.length === signed.length && results.every((r) => r.accepted);
  return { ok: all, version: GUARD.VERSION, op: "deliver", reason: all ? undefined : "not every transfer was accepted", to: owner, nonce: snap.nonce, transfers: results, requestsUsed };
}

// ---- withdraw ---------------------------------------------------------------

async function opWithdraw(manifest, net, owner, params) {
  onlyFields(params, ["op", "approval", "signature"]);
  const a = readApproval("WithdrawApproval", params.approval);
  checkOwnerSignature("WithdrawApproval", a, params.signature, manifest, owner);
  checkShortApproval(a);

  const wallet = await loadWallet();
  if (wallet.address !== a.guard) fail("this approval is for a different guard wallet");
  const snap = await snapshot(net, wallet.address, []);
  checkApprovalNonce(a, snap);
  const maxFeePerGas = pickMaxFee(snap.baseFee);
  const gas = maxFeePerGas.mul(GUARD.WITHDRAW_GAS_LIMIT);
  const amount = ethers.BigNumber.from(a.amountWei).isZero() ? snap.balance.sub(gas) : ethers.BigNumber.from(a.amountWei);
  if (amount.lte(0)) fail("nothing to withdraw after gas");
  if (amount.add(gas).gt(snap.balance)) fail("the guard wallet holds less than the amount plus gas");

  const s = signChecked(wallet, {
    type: 2,
    chainId: manifest.chainId,
    nonce: snap.nonce,
    // LIT: the recipient is the owner from the code, never from the request.
    to: owner,
    value: amount,
    data: "0x",
    gasLimit: GUARD.WITHDRAW_GAS_LIMIT,
    maxFeePerGas,
    maxPriorityFeePerGas: 0,
  }, { recoverSender: true });
  const sent = await broadcast(net, s.raw, null);
  return { ok: sent.accepted, version: GUARD.VERSION, op: "withdraw", reason: sent.accepted ? undefined : "the withdrawal was not accepted", to: owner, amountWei: amount.toString(), txHash: s.hash, nonce: snap.nonce, sends: sent.sends, requestsUsed };
}

// ---- approvals --------------------------------------------------------------

function readApproval(kind, value) {
  if (!isPlainObject(value)) fail("approval must be an object");
  const fields = APPROVAL_TYPES[kind];
  onlyFields(value, fields.map((f) => f.name));
  const out = {};
  for (const f of fields) {
    const v = value[f.name];
    if (v === undefined) fail("approval." + f.name + " is missing");
    if (f.type === "address") {
      if (typeof v !== "string" || !ethers.utils.isAddress(v)) fail("approval." + f.name + " must be an address");
      out[f.name] = ethers.utils.getAddress(v);
    } else if (f.type === "uint256") {
      out[f.name] = readUint(v, "approval." + f.name);
    } else if (f.type === "uint256[]") {
      if (!Array.isArray(v) || v.length > 100) fail("approval." + f.name + " must be a list of numbers");
      out[f.name] = v.map((x) => readUint(x, "approval." + f.name));
    } else if (f.type === "string") {
      if (typeof v !== "string" || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(v)) fail("approval." + f.name + " must be a drop slug (lowercase letters, numbers, dashes)");
      out[f.name] = v;
    }
  }
  return out;
}

// Whole numbers are decimal strings, so big values stay exact.
function readUint(v, name) {
  if (typeof v !== "string" || !/^(0|[1-9][0-9]{0,76})$/.test(v)) fail(name + " must be a whole number written as a string");
  return v;
}

function checkOwnerSignature(kind, a, signature, manifest, owner) {
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) fail("signature is missing or malformed");
  let signer;
  try {
    const types = {};
    types[kind] = APPROVAL_TYPES[kind];
    signer = ethers.utils.verifyTypedData({ name: "Mint Guard", version: "1", chainId: manifest.chainId }, types, a, signature);
  } catch (err) {
    fail("signature could not be checked");
  }
  if (signer !== owner) fail("the approval is not signed by this guard's owner");
}

function checkShortApproval(a) {
  const notAfter = toSeconds(a.notAfter, "notAfter");
  const now = Date.now() / 1000;
  if (now > notAfter) fail("this approval has expired");
  if (notAfter > now + GUARD.MAX_SHORT_APPROVAL_S) fail("deliver and withdraw approvals may be valid for at most 24 hours");
}

// Deliveries and withdrawals are single-use: they must use the wallet's
// nonce named in the approval, and the chain accepts only one transaction
// per nonce.
function checkApprovalNonce(a, snap) {
  if (!ethers.BigNumber.from(a.nonce).eq(snap.nonce)) fail("the approval is for wallet nonce " + a.nonce + " but the wallet is at " + snap.nonce + " (already used, or out of date)");
}

function toSeconds(v, name) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n > 1e11) fail(name + " is not a sensible time");
  return n;
}

// ---- chain ------------------------------------------------------------------

// Reads everything at one block B, so the nonce and the contract state agree.
// Also refuses if the wallet has a transaction still pending.
async function snapshot(net, address, calls) {
  let latest;
  try {
    latest = await rpc(net.rpc, "eth_getBlockByNumber", ["latest", false]);
  } catch (err) {
    fail("could not read the latest block");
  }
  if (!latest || typeof latest.number !== "string" || typeof latest.baseFeePerGas !== "string") fail("could not read the latest block");
  const tag = latest.number;
  let results;
  try {
    results = await Promise.all([
      rpc(net.rpc, "eth_getTransactionCount", [address, tag]),
      rpc(net.rpc, "eth_getTransactionCount", [address, "pending"]),
      rpc(net.rpc, "eth_getBalance", [address, tag]),
    ].concat(calls.map((c) => rpcRaw(net.rpc, "eth_call", [{ to: c.to, data: c.data }, tag]).then((r) => (r.error ? null : r.result)))));
  } catch (err) {
    fail("could not read the wallet from the chain");
  }
  const nonce = parseInt(results[0], 16);
  const pending = parseInt(results[1], 16);
  if (!Number.isSafeInteger(nonce) || !Number.isSafeInteger(pending)) fail("could not read the wallet's nonce");
  if (pending !== nonce) fail("the guard wallet has a transaction still pending; try again when it has landed");
  return {
    block: parseInt(tag, 16),
    baseFee: ethers.BigNumber.from(latest.baseFeePerGas),
    nonce,
    balance: ethers.BigNumber.from(results[2]),
    calls: results.slice(3), // null where a contract call failed
  };
}

function pickMaxFee(baseFee) {
  const cap = ethers.BigNumber.from(GUARD.MAX_FEE_PER_GAS_WEI);
  if (baseFee.gt(cap)) fail("gas is above this guard's cap right now (base fee " + ethers.utils.formatUnits(baseFee, "gwei") + " gwei)");
  const offer = baseFee.mul(GUARD.BASE_FEE_MULTIPLIER);
  return offer.gt(cap) ? cap : offer.isZero() ? cap : offer;
}

// Checks the transaction BEFORE signing, signs it, then reads the signed bytes
// back: they must be exactly the checked fields plus a signature.
// For the mint (time counts) the readback compares bytes; deliver and
// withdraw (time doesn't count) also recover the sender from the signature.
function signChecked(wallet, tx, opts) {
  const o = opts || {};
  let unsigned, p;
  try {
    unsigned = ethers.utils.serializeTransaction(tx);
    p = ethers.utils.parseTransaction(unsigned); // unsigned: just the fields, no sender recovery
  } catch (err) {
    fail("could not build the transaction");
  }
  const same =
    p.to === ethers.utils.getAddress(tx.to) &&
    p.chainId === tx.chainId &&
    p.nonce === tx.nonce &&
    p.type === 2 &&
    p.value.eq(tx.value) &&
    p.data.toLowerCase() === tx.data.toLowerCase() &&
    p.gasLimit.eq(tx.gasLimit) &&
    p.maxFeePerGas.eq(tx.maxFeePerGas) &&
    p.maxFeePerGas.lte(GUARD.MAX_FEE_PER_GAS_WEI) &&
    p.maxPriorityFeePerGas.eq(tx.maxPriorityFeePerGas) &&
    p.accessList.length === 0;
  if (!same) fail("the transaction to sign did not match what was meant");

  let raw;
  try {
    const digest = ethers.utils.keccak256(unsigned);
    const sig = wallet._signingKey().signDigest(digest);
    if (o.onSigned) o.onSigned();
    raw = ethers.utils.serializeTransaction(p, sig);
  } catch (err) {
    fail("signing failed");
  }
  // Readback: type 2, the same 9 fields byte for byte, then the 3 signature fields.
  let ok = false;
  try {
    const items = ethers.utils.RLP.decode("0x" + raw.slice(4));
    ok = raw.slice(0, 4) === "0x02" && unsigned.slice(0, 4) === "0x02" && items.length === 12 &&
      ethers.utils.RLP.encode(items.slice(0, 9)) === "0x" + unsigned.slice(4);
    if (ok && o.recoverSender) ok = ethers.utils.parseTransaction(raw).from === wallet.address;
  } catch (err) {
    ok = false;
  }
  if (!ok) fail("the signed transaction did not match what was meant");
  return { raw, hash: ethers.utils.keccak256(raw) };
}

// Runs the mint's check, sign and readback code once with a PUBLIC throwaway
// key on a dummy mint, so the real run at the opening isn't the first. The
// guard's own key is not used. Returns how long it took, in ms.
function warmUp() {
  const started = perfNow();
  try {
    const dummy = new ethers.Wallet(ethers.utils.id("mint-guard warm-up: public throwaway key, never funded"));
    const data = SEADROP_IFACE.encodeFunctionData("mintSigned", [
      dummy.address, dummy.address, ethers.constants.AddressZero, 1,
      [1, 1, 0, 1, 1, 1, 0, true], 0, "0x" + "00".repeat(65),
    ]);
    const parsed = SEADROP_IFACE.parseTransaction({ data, value: 1 });
    SEADROP_IFACE.encodeFunctionData(parsed.name, parsed.args);
    signChecked(dummy, { type: 2, chainId: 1, nonce: 0, to: GUARD.SEADROP, value: 1, data, gasLimit: 1, maxFeePerGas: 1, maxPriorityFeePerGas: 0 });
  } catch (err) {
    // a failed warm-up only means the real run is a little slower
  }
  return Math.round(perfNow() - started);
}

// Sends to the sequencer and the public RPC at the same time. The same signed
// transaction twice is harmless: the chain includes it at most once.
async function broadcast(net, raw, clock) {
  const one = async (where, url) => {
    const at = clock ? Math.round(clock.now()) : undefined;
    try {
      const r = await rpcRaw(url, "eth_sendRawTransaction", [raw]);
      return { where, atRealMs: at, answeredAtRealMs: clock ? Math.round(clock.now()) : undefined, accepted: typeof r.result === "string", error: r.error };
    } catch (err) {
      return { where, atRealMs: at, answeredAtRealMs: clock ? Math.round(clock.now()) : undefined, accepted: false, error: "could not reach " + where };
    }
  };
  const sends = await Promise.all([one("sequencer", net.sequencer), one("rpc", net.rpc)]);
  return { accepted: sends.some((s) => s.accepted), sends };
}

async function rpc(url, method, params) {
  const r = await rpcRaw(url, method, params);
  if (r.error || r.result === undefined || r.result === null) throw new Error(method + " failed");
  return r.result;
}

async function rpcRaw(url, method, params) {
  const res = await limitedFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.json().catch(() => null);
  return {
    result: body ? body.result : undefined,
    error: body && body.error ? String(body.error.message || "error").slice(0, 120) : res.ok ? undefined : "HTTP " + res.status,
  };
}

// LIT: Lit allows 50 web requests per run. Count them and stop at 48.
async function limitedFetch(url, init) {
  if (requestsUsed >= GUARD.MAX_REQUESTS) throw new Error("request budget used up");
  requestsUsed++;
  return fetch(url, init);
}

// LIT: the only place the key is touched. The wallet object stays in this run.
async function loadWallet() {
  keyTouched = true;
  try {
    return new ethers.Wallet(await Lit.Actions.getLitActionPrivateKey());
  } catch (err) {
    fail("could not load this guard's key");
  }
}

// ---- real time (Cloudflare's whole-second tick, as clocktest v4) ------------

async function syncRealTime() {
  let best = null;
  try {
    best = await findTick();
  } catch (err) {
    best = null;
  }
  if (!best) {
    return { synced: false, litAheadMs: 0, plusMinusMs: null, now: () => Date.now() };
  }
  const K = best.second * 1000 - (best.from + best.to) / 2; // real = performance.now() + K
  const litAheadMs = Math.round(Date.now() - (perfNow() + K));
  return { synced: true, litAheadMs, plusMinusMs: Math.round((best.to - best.from) / 2), now: () => perfNow() + K };
}

async function readCloudflare() {
  const text = await (await limitedFetch(GUARD.TRACE_URL)).text();
  const m = /ts=(\d+)/.exec(text);
  if (!m) throw new Error("no ts in the Cloudflare trace");
  return parseInt(m[1], 10);
}

async function findTick() {
  const startUsed = requestsUsed;
  const left = () => GUARD.CLOUDFLARE_BUDGET - (requestsUsed - startUsed);
  const rtts = [];
  const sample = async () => {
    const p0 = perfNow();
    const sec = await readCloudflare();
    const p1 = perfNow();
    rtts.push(p1 - p0);
    return { at: (p0 + p1) / 2, sec };
  };
  let best = null;
  let prev = await sample();
  for (let i = 1; i < GUARD.COARSE_SAMPLES && !best && left() > 0; i++) {
    await sleep(90);
    const s = await sample();
    if (s.sec === prev.sec + 1) best = { from: prev.at, to: s.at, second: s.sec };
    prev = s;
  }
  if (!best) return null;
  const goodEnough = Math.max(GUARD.GOOD_ENOUGH_MS, 1.2 * median(rtts));
  for (let pass = 0; pass < GUARD.MAX_PASSES && best.to - best.from > goodEnough && left() >= 3; pass++) {
    const from = best.from + 1000 - GUARD.MARGIN_MS;
    const to = best.to + 1000 + GUARD.MARGIN_MS;
    const spacing = Math.max(0, (to - from) / 6 - median(rtts));
    const wait = from - perfNow() - GUARD.TIMER_LATE_MS;
    if (wait > 0) await sleep(wait);
    let last = null;
    let found = null;
    while (left() > 0) {
      const s = await sample();
      if (s.sec === best.second + 1) {
        if (last) found = { from: last.at, to: s.at, second: s.sec };
        break;
      }
      if (s.sec !== best.second) break;
      last = s;
      if (s.at > to) break;
      if (spacing > 0) await sleep(spacing);
    }
    if (!found || found.to - found.from >= best.to - best.from) break;
    best = found;
  }
  return best;
}

async function waitUntil(clock, targetMs) {
  const wait = targetMs - clock.now() - GUARD.TIMER_LATE_MS;
  if (wait > 0) await sleep(wait);
  while (clock.now() < targetMs) {
    // the last few ms: timers wake up late, so check the clock instead
  }
}

// ---- small helpers ----------------------------------------------------------

function onlyFields(obj, allowed) {
  for (const k of Object.keys(obj)) if (allowed.indexOf(k) === -1) fail("unexpected field: " + k);
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function perfNow() {
  return typeof performance === "object" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function median(xs) {
  const s = xs.slice().sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

function short(err) {
  const m = err && err.message ? err.message : String(err);
  return m.slice(0, 120);
}
