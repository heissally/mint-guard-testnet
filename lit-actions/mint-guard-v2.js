// Mint Guard v2: the template (mints from the user's own WL wallet)
// ------------------------------------------------------------------
// One guard per user. A guard is this file plus two lines that
// src/guard-v2.mjs appends:
//   const MANIFEST={"chainId":4663,"maxSpendWei":"...","owner":"0x...","vault":"0x..."};
//   async function main(params){return run(MANIFEST,params)}
//
// WL spots belong to the user's own wallet, so this guard signs mints FROM
// that wallet ("the owner"). The owner's key is kept only as a double-locked
// blob (docs/milestone-3-design.md, "Redesign: option D"):
//   - inner layer: encrypted to this guard's own action key, which Lit derives
//     from this exact code (its CID). No other code can open it.
//   - outer layer: wrapped with Lit.Actions.Encrypt using the vault PKP named
//     in the manifest. Lit only lets code in the vault's group (our account)
//     open it.
// Anyone with a Lit account can run this same code, so the guard does nothing
// unless the owner's own wallet signed an approval for exactly that mint.
//
// Operations (js_params.op):
//   "address" -> the guard's id and public encryption key (for the local
//                encryption page). Public information, no approval.
//   "wrap"    -> wraps an inner blob with the vault PKP. Never opens it.
//   "check"   -> opens both layers and returns only the wallet address.
//   "mint"    -> Way B: waits until the stage opens, gets the mint transaction
//                (mainnet: from OpenSea's official build-mint, asked ONCE;
//                testnet: from the request), checks it, signs it from the
//                owner's wallet and sends it.
//
// Rules this file follows (fixed in the code, so part of the CID):
// - The owner's key signs ONE kind of thing: a type-2 transaction to SeaDrop's
//   mint functions that passes every check below. There is no code path that
//   signs a message, typed data, a transfer or a token approval, and no
//   deliver or withdraw.
// - Approvals must be signed by the owner's own wallet; the guard never signs
//   approvals.
// - One mint run never spends more than the manifest's maxSpendWei on NFTs.
// - It never returns, prints or logs a private key, a key blob it opened, or
//   a signed transaction.
// - Every check that can happen before a key is loaded happens before it.
//   After a key is loaded, unexpected errors return fixed text only.
// - Anything unexpected (unknown field, bad number, failed check) = no signature.

const GUARD = {
  VERSION: "mint-guard-v2",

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
  MAX_FEE_PER_GAS_WEI: "1000000000", // 1 gwei, never more
  BASE_FEE_MULTIPLIER: 3, // offer 3x the current base fee, up to the cap

  // Time rules.
  MAX_EARLY_START_S: 600, // a mint run may start at most 10 min before the stage
  OPEN_MARGIN_MS: 50, // ask OpenSea this long after the stage opens (real time)
  NO_SYNC_EXTRA_MARGIN_MS: 100, // extra margin if Cloudflare can't be reached
  WARM_UP_MIN_LEAD_MS: 300, // warm up the sign code only if the opening is at least this far away

  MAX_MINT_QUANTITY: 100,
  MAX_SPEND_LIMIT_WEI: "100000000000000000000", // a manifest's ceiling may be at most 100 ETH

  // The key blob (inner layer). Must match src/keywrap.mjs.
  KEY_WRAP_INFO: "mint-guard key wrap v1",
  MAX_WRAPPED_LENGTH: 20000,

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

// The owner's approvals (EIP-712 typed data, domain version "2"). Only mints:
// there is nothing else to approve. src/guard-v2.mjs has the same types for
// signing; the tests fail if the two ever differ. "guard" is this guard's id
// (the address of its action key), so an approval works with this exact code only.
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

// LIT: Lit runs this inside its TEE; main() (appended by src/guard-v2.mjs) calls it.
async function run(manifest, params) {
  requestsUsed = 0;
  keyTouched = false;
  let cfg;
  try {
    cfg = checkManifest(manifest);
  } catch (err) {
    return refuse("this guard's built-in settings are invalid");
  }
  if (!isPlainObject(params)) return refuse("js_params must be an object");
  try {
    if (params.op === "address") return await opAddress(cfg, params);
    if (params.op === "wrap") return await opWrap(cfg, params);
    if (params.op === "check") return await opCheck(cfg, params);
    if (params.op === "mint") return await opMint(cfg, params);
    return refuse("unknown op (use address, wrap, check or mint)");
  } catch (err) {
    if (err instanceof Refusal) return refuse(err.message);
    // Never pass on the text of an unexpected error once a key was loaded.
    return refuse(keyTouched ? "unexpected error" : "unexpected error: " + short(err));
  }
}

function checkManifest(m) {
  if (!isPlainObject(m) || Object.keys(m).sort().join(",") !== "chainId,maxSpendWei,owner,vault") throw new Error("bad manifest");
  const net = GUARD.NETWORKS[m.chainId];
  if (!net || !Number.isSafeInteger(m.chainId)) throw new Error("bad chain");
  const owner = checksummed(m.owner);
  const vault = checksummed(m.vault);
  if (typeof m.maxSpendWei !== "string" || !/^[1-9][0-9]{0,30}$/.test(m.maxSpendWei)) throw new Error("bad ceiling");
  const ceiling = ethers.BigNumber.from(m.maxSpendWei);
  if (ceiling.gt(GUARD.MAX_SPEND_LIMIT_WEI)) throw new Error("bad ceiling");
  return { chainId: m.chainId, net, owner, vault, ceiling };
}

function checksummed(v) {
  if (typeof v !== "string" || !ethers.utils.isAddress(v)) throw new Error("bad address");
  const a = ethers.utils.getAddress(v);
  if (a !== v || a === ethers.constants.AddressZero) throw new Error("bad address");
  return a;
}

// ---- address, wrap, check -----------------------------------------------------

async function opAddress(cfg, params) {
  onlyFields(params, ["op"]);
  const actionKey = await loadActionKey();
  return {
    ok: true,
    version: GUARD.VERSION,
    op: "address",
    guard: guardIdOf(actionKey), // not a wallet: never send funds to it
    encryptionPublicKey: actionKey.publicKey,
    owner: cfg.owner,
    chainId: cfg.chainId,
    maxSpendWei: cfg.ceiling.toString(),
    vault: cfg.vault,
  };
}

// Wraps an inner blob (made by the local encryption page) with the vault PKP.
// It never opens the inner blob and never loads a key.
async function opWrap(cfg, params) {
  onlyFields(params, ["op", "inner"]);
  const inner = readInner(params.inner);
  let wrapped;
  try {
    wrapped = await Lit.Actions.Encrypt({ pkpId: cfg.vault, message: JSON.stringify(inner) });
  } catch (err) {
    fail("could not wrap with the vault (is this guard's code in the vault's group?)");
  }
  if (typeof wrapped !== "string" || wrapped.length === 0 || wrapped.length > GUARD.MAX_WRAPPED_LENGTH) fail("the vault returned an unexpected blob");
  return { ok: true, version: GUARD.VERSION, op: "wrap", wrapped };
}

// Opens both layers and returns only the wallet address, so the user can see
// the blob holds their WL wallet's key.
async function opCheck(cfg, params) {
  onlyFields(params, ["op", "wrapped"]);
  readWrapped(params.wrapped);
  const actionKey = await loadActionKey();
  const wallet = await openOwnerWallet(cfg, actionKey, params.wrapped);
  return { ok: true, version: GUARD.VERSION, op: "check", wallet: wallet.address, isOwner: wallet.address === cfg.owner };
}

// ---- mint (Way B) -----------------------------------------------------------

async function opMint(cfg, params) {
  const net = cfg.net;
  const t = {};
  // 1. The request. No key, no network yet.
  const extra = net.mintSource === "opensea" ? "openseaApiKey" : "mintTx";
  onlyFields(params, ["op", "approval", "signature", "quantity", "wrapped", extra]);
  const a = readApproval("MintApproval", params.approval);
  checkOwnerSignature("MintApproval", a, params.signature, cfg);
  const quantity = params.quantity;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > GUARD.MAX_MINT_QUANTITY) fail("quantity must be a whole number from 1 to " + GUARD.MAX_MINT_QUANTITY);
  if (ethers.BigNumber.from(quantity).gt(a.quantity)) fail("quantity is above the approved quantity");
  const maxValue = ethers.BigNumber.from(a.maxPricePerNftWei).mul(quantity);
  // The spending ceiling, fixed in this guard's code.
  if (maxValue.gt(cfg.ceiling)) fail("the approval allows up to " + ethers.utils.formatEther(maxValue) + " ETH for this mint, above this guard's spending ceiling of " + ethers.utils.formatEther(cfg.ceiling) + " ETH");
  readWrapped(params.wrapped);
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

  // 3. This guard's own key: it must be the guard the owner approved.
  const actionKey = await loadActionKey();
  if (guardIdOf(actionKey) !== a.guard) fail("this approval is for a different guard");

  // 4. The owner's wallet key: open both layers now, well before the opening
  //    (about 55 ms in Lit; docs/milestone-3-design.md, crypto probe results).
  const opening = perfNow();
  const wallet = await openOwnerWallet(cfg, actionKey, params.wrapped);
  t.keyOpenMs = Math.round(perfNow() - opening);

  // 5. One consistent view of the chain at block B (see "Replay" in the design).
  const snap = await snapshot(net, wallet.address, [{ to: a.nftContract, data: NFT_IFACE.encodeFunctionData("getMintStats", [wallet.address]) }]);
  let minted;
  try {
    minted = NFT_IFACE.decodeFunctionResult("getMintStats", snap.calls[0])[0];
  } catch (err) {
    fail("could not read getMintStats from the NFT contract");
  }
  const remaining = ethers.BigNumber.from(a.quantity).sub(minted);
  if (remaining.lt(quantity)) fail("the approval allows " + (remaining.lt(0) ? 0 : remaining.toString()) + " more NFT(s) for this wallet, not " + quantity);
  const maxFeePerGas = pickMaxFee(snap.baseFee);
  const need = maxValue.add(maxFeePerGas.mul(GUARD.MINT_GAS_LIMIT));
  if (snap.balance.lt(need)) fail("your wallet needs at least " + ethers.utils.formatEther(need) + " ETH for this mint and its gas");

  // 6. Wait until just after the opening, by real time. Never early.
  const openAt = notBefore * 1000 + GUARD.OPEN_MARGIN_MS + (clock.synced ? 0 : GUARD.NO_SYNC_EXTRA_MARGIN_MS);
  if (clock.now() > notAfter * 1000) fail("this approval has expired");
  // While waiting: run the check, sign and readback code once on a dummy mint,
  // so it isn't running for the first time (slow) at the opening.
  t.warmUpMs = openAt - clock.now() > GUARD.WARM_UP_MIN_LEAD_MS ? warmUp() : null;
  await waitUntil(clock, openAt);

  // 7. Get the mint transaction: one OpenSea call on mainnet, the request on testnet.
  t.askedAtRealMs = Math.round(clock.now());
  const tx = net.mintSource === "opensea"
    ? await askOpenSea(params.openseaApiKey, a.dropSlug, wallet.address, quantity)
    : readMintTx(params.mintTx);
  t.mintTxReadyAtRealMs = Math.round(clock.now());

  // 8. Check it against the approval and the ceiling.
  const call = checkMintTx(tx, a, quantity, maxValue);
  if (call.value.gt(cfg.ceiling)) fail("the mint costs more than this guard's spending ceiling");
  t.checkedAtRealMs = Math.round(clock.now());

  // 9. Sign (the only signature this guard ever makes with the owner's key) and send.
  const raw = signChecked(wallet, {
    type: 2,
    chainId: cfg.chainId,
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
    wallet: wallet.address,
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

function checkOwnerSignature(kind, a, signature, cfg) {
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) fail("signature is missing or malformed");
  let signer;
  try {
    const types = {};
    types[kind] = APPROVAL_TYPES[kind];
    signer = ethers.utils.verifyTypedData({ name: "Mint Guard", version: "2", chainId: cfg.chainId }, types, a, signature);
  } catch (err) {
    fail("signature could not be checked");
  }
  if (signer !== cfg.owner) fail("the approval is not signed by this guard's owner");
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
  if (pending !== nonce) fail("your wallet has a transaction still pending; try again when it has landed");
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

// The ONLY place a signature is made. Checks the transaction BEFORE signing,
// signs its hash, then reads the signed bytes back: they must be exactly the
// checked fields plus a signature. Called by opMint (the owner's wallet) and
// warmUp (a public throwaway key), nothing else.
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

// LIT: this guard's own action key (derived from this exact code). Used only to
// open the inner layer, and its public half is the guard's encryption key.
async function loadActionKey() {
  keyTouched = true;
  try {
    return new ethers.utils.SigningKey(await Lit.Actions.getLitActionPrivateKey());
  } catch (err) {
    fail("could not load this guard's key");
  }
}

// The guard's id: the address of its action key. Approvals name it.
function guardIdOf(actionKey) {
  return ethers.utils.computeAddress(actionKey.publicKey);
}

// LIT: the only place the owner's key exists. Opens the outer layer (vault PKP,
// only code in our account's group can), then the inner layer (only this exact
// code can). The wallet object stays in this run and is never returned.
async function openOwnerWallet(cfg, actionKey, wrapped) {
  keyTouched = true;
  let innerText;
  try {
    innerText = await Lit.Actions.Decrypt({ pkpId: cfg.vault, ciphertext: wrapped });
  } catch (err) {
    fail("could not open the key blob's outer layer (is this guard's code in the vault's group?)");
  }
  let inner;
  try {
    inner = readInner(JSON.parse(innerText));
  } catch (err) {
    fail("the key blob is damaged");
  }
  const bytes = await openInner(actionKey, inner, cfg.chainId, cfg.owner);
  if (!bytes) fail("the key blob doesn't open for this guard and this wallet");
  let wallet;
  try {
    wallet = new ethers.Wallet(bytes);
  } catch (err) {
    fail("the key blob doesn't hold a valid key");
  } finally {
    bytes.fill(0);
  }
  if (wallet.address !== cfg.owner) fail("the key in the blob is not the owner wallet's key");
  return wallet;
}

// The inner layer (must match src/keywrap.mjs). Returns the 32 key bytes, or
// null if the blob doesn't open with this guard's key for this chain and owner.
async function openInner(actionKey, blob, chainId, owner) {
  try {
    const shared = actionKey.computeSharedSecret(blob.epk);
    const ikm = await crypto.subtle.importKey("raw", ethers.utils.arrayify(shared), "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: ethers.utils.arrayify(blob.epk), info: ethers.utils.toUtf8Bytes(GUARD.KEY_WRAP_INFO) },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    );
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: ethers.utils.arrayify(blob.iv), additionalData: ethers.utils.toUtf8Bytes("mint-guard v1|" + chainId + "|" + owner), tagLength: 128 },
      key,
      ethers.utils.arrayify(blob.ct),
    );
    const bytes = new Uint8Array(pt);
    return bytes.length === 32 ? bytes : null;
  } catch (err) {
    return null;
  }
}

// An inner blob: { v: 1, epk, iv, ct }, exactly as src/keywrap.mjs makes it.
function readInner(b) {
  if (!isPlainObject(b)) fail("inner must be an object with v, epk, iv and ct");
  onlyFields(b, ["v", "epk", "iv", "ct"]);
  if (b.v !== 1) fail("inner.v must be 1");
  if (typeof b.epk !== "string" || !/^0x04[0-9a-fA-F]{128}$/.test(b.epk)) fail("inner.epk is malformed");
  if (typeof b.iv !== "string" || !/^0x[0-9a-fA-F]{24}$/.test(b.iv)) fail("inner.iv is malformed");
  if (typeof b.ct !== "string" || !/^0x[0-9a-fA-F]{96}$/.test(b.ct)) fail("inner.ct is malformed");
  return { v: 1, epk: b.epk, iv: b.iv, ct: b.ct };
}

function readWrapped(w) {
  if (typeof w !== "string" || w.length === 0 || w.length > GUARD.MAX_WRAPPED_LENGTH || !/^[\x21-\x7e]+$/.test(w)) fail("wrapped (the key blob) is missing or malformed");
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
