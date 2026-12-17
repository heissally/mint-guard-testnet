// Mint Guard: Milestone 1 probe action
// ------------------------------------
// Purpose: prove that a Lit Action on Chipotle can sign a transaction for
// Robinhood Chain with a PKP wallet, and hand back the signed transaction
// WITHOUT sending it. Our own script sends it afterwards.
//
// The only thing this action will ever sign is a harmless "send 0 ETH to
// myself" transaction. The caller cannot choose the recipient, the amount or
// any contract data: the action builds those itself. The caller only supplies
// the chain, the nonce and the gas settings, and every one of them is checked
// against the fixed limits in CONFIG below.
//
// Every value in CONFIG is part of this file, so it is part of the action's
// CID. Changing any of them creates a different action that the Lit group
// will refuse to run until you register the new CID.
//
// Safety rules this file follows:
// - It never returns, prints or logs the private key.
// - It asks Lit for the key only after every check has passed.
// - Anything unexpected (unknown field, bad number, error) means NO signature.

const CONFIG = {
  // A version label, returned with every answer so we know which code ran.
  VERSION: "mint-guard-probe-v1",

  // The only chains this probe may sign for.
  // 46630 = Robinhood Chain testnet, 4663 = Robinhood Chain mainnet.
  ALLOWED_CHAIN_IDS: [46630, 4663],

  // Gas limits. On Arbitrum-style chains a plain transfer can need more than
  // 21,000 gas because the L1 data cost is added to the gas used, so we allow
  // headroom, but cap the total cost so a bad request can't burn the wallet.
  MIN_GAS_LIMIT: 21000,
  MAX_GAS_LIMIT: 2000000,
  // Highest price per unit of gas we will ever sign: 1 gwei.
  MAX_FEE_PER_GAS_WEI: "1000000000",
  // Highest total gas cost for one probe: 0.0001 ETH.
  MAX_TOTAL_GAS_COST_WEI: "100000000000000",

  // The only fields a caller may send. Anything else is refused.
  ALLOWED_PARAMS: ["pkpId", "chainId", "nonce", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas"],
};

// LIT: this whole file runs inside Lit's TEE. Lit only runs it if its CID is
// in a group our usage key may use. Lit calls main(js_params), and whatever
// main returns is sent back as `response`.
async function main(params) {
  // Step 1: check every input. No key is touched here.
  let request;
  try {
    request = checkRequest(params);
  } catch (err) {
    return refuse(err && err.message ? err.message : "invalid request");
  }

  // Step 2: only now ask Lit for the PKP key, build the fixed transaction and
  // sign it. Errors in this block return a fixed message, never the error
  // text, so nothing about the key can leak through an error message.
  let signedTx;
  let wallet;
  try {
    // LIT: Lit releases the PKP key only if this PKP and this action's CID are
    // in the same group. The key exists only inside the TEE, in this function.
    const privateKey = await Lit.Actions.getPrivateKey({ pkpId: request.pkpId });
    wallet = new ethers.Wallet(privateKey);
  } catch (err) {
    return refuse("could not load the wallet for this pkpId");
  }

  // The key Lit gave us must belong to the wallet the caller named.
  if (wallet.address !== request.pkpId) {
    return refuse("the key does not match pkpId");
  }

  // The transaction is built here, not by the caller: send 0 ETH to myself,
  // with no contract data, as an EIP-1559 (type 2) transaction.
  const tx = {
    type: 2,
    chainId: request.chainId,
    nonce: request.nonce,
    to: wallet.address,
    value: 0,
    data: "0x",
    gasLimit: request.gasLimit,
    maxFeePerGas: request.maxFeePerGas,
    maxPriorityFeePerGas: request.maxPriorityFeePerGas,
  };

  try {
    // LIT: the signature is made inside the TEE. Only the signed transaction
    // leaves; the key does not.
    signedTx = await wallet.signTransaction(tx);
  } catch (err) {
    return refuse("signing failed");
  }

  // Step 3: read the signed transaction back and check it says exactly what
  // we meant to sign. If anything differs, throw the signature away.
  let parsed;
  try {
    parsed = ethers.utils.parseTransaction(signedTx);
  } catch (err) {
    return refuse("could not read back the signed transaction");
  }
  const same =
    parsed.from === wallet.address &&
    parsed.to === wallet.address &&
    parsed.chainId === request.chainId &&
    parsed.nonce === request.nonce &&
    parsed.value.isZero() &&
    parsed.data === "0x" &&
    parsed.type === 2 &&
    parsed.gasLimit.eq(request.gasLimit) &&
    parsed.maxFeePerGas.eq(request.maxFeePerGas) &&
    parsed.maxPriorityFeePerGas.eq(request.maxPriorityFeePerGas);
  if (!same) {
    return refuse("signed transaction did not match the request");
  }

  // Success: return the signed transaction. It is NOT sent from here.
  return {
    ok: true,
    version: CONFIG.VERSION,
    signedTx: signedTx,
    txHash: parsed.hash,
    from: wallet.address,
    chainId: request.chainId,
    nonce: request.nonce,
  };
}

// Checks the caller's js_params and returns clean values, or throws a plain
// English reason. Everything here is "fail closed": missing or odd = refused.
function checkRequest(params) {
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    throw new Error("js_params must be an object");
  }

  // Refuse unknown fields, so nobody can sneak in a recipient, value or data.
  for (const key of Object.keys(params)) {
    if (CONFIG.ALLOWED_PARAMS.indexOf(key) === -1) {
      throw new Error("unexpected field: " + key);
    }
  }

  // pkpId: the PKP wallet address. Lit also checks the group allows it.
  if (typeof params.pkpId !== "string" || !ethers.utils.isAddress(params.pkpId)) {
    throw new Error("pkpId must be a wallet address");
  }
  const pkpId = ethers.utils.getAddress(params.pkpId);

  // chainId: must be Robinhood Chain (testnet or mainnet).
  const chainId = params.chainId;
  if (!Number.isSafeInteger(chainId) || CONFIG.ALLOWED_CHAIN_IDS.indexOf(chainId) === -1) {
    throw new Error("chainId not allowed");
  }

  // nonce: a whole number, not negative, not absurd.
  const nonce = params.nonce;
  if (!Number.isSafeInteger(nonce) || nonce < 0 || nonce > 4294967295) {
    throw new Error("nonce must be a whole number");
  }

  // Gas values are decimal strings in wei, so big numbers stay exact.
  const gasLimit = toWei(params.gasLimit, "gasLimit");
  const maxFeePerGas = toWei(params.maxFeePerGas, "maxFeePerGas");
  const maxPriorityFeePerGas = toWei(params.maxPriorityFeePerGas, "maxPriorityFeePerGas");

  if (gasLimit.lt(CONFIG.MIN_GAS_LIMIT) || gasLimit.gt(CONFIG.MAX_GAS_LIMIT)) {
    throw new Error("gasLimit outside allowed range");
  }
  if (maxFeePerGas.isZero() || maxFeePerGas.gt(CONFIG.MAX_FEE_PER_GAS_WEI)) {
    throw new Error("maxFeePerGas outside allowed range");
  }
  if (maxPriorityFeePerGas.gt(maxFeePerGas)) {
    throw new Error("maxPriorityFeePerGas is above maxFeePerGas");
  }
  // The most this transaction could ever cost in gas.
  if (gasLimit.mul(maxFeePerGas).gt(CONFIG.MAX_TOTAL_GAS_COST_WEI)) {
    throw new Error("total gas cost above cap");
  }

  return { pkpId, chainId, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas };
}

// Turns a decimal string like "1000000000" into an exact big number.
function toWei(value, name) {
  if (typeof value !== "string" || !/^[0-9]{1,30}$/.test(value)) {
    throw new Error(name + " must be a whole number written as a string");
  }
  return ethers.BigNumber.from(value);
}

// The single shape of every refusal.
function refuse(reason) {
  return { ok: false, version: CONFIG.VERSION, reason: reason };
}
