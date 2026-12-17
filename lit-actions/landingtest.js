// Mint Guard: landing test action (TESTNET only)
// ----------------------------------------------
// Purpose: find out whether Robinhood Chain's block timestamps run behind real
// time, or whether the public RPC is just slow to show new blocks. The clock
// test can't tell these apart; only a transaction can. If a transaction reaches
// the sequencer at real time X, which second is the block it lands in stamped
// with? SeaDrop checks exactly that timestamp against a stage's start time.
//
// What it does, inside Lit:
//   1. pins real time with Cloudflare's whole-second clock (as clock test v4),
//      to check Lit's own clock;
//   2. signs COUNT harmless transactions: send 0 ETH to myself, on the
//      Robinhood Chain TESTNET only, with consecutive nonces;
//   3. sends them to the testnet sequencer one by one, SPACING_MS apart, so
//      they arrive at every part of a second, and records when each was sent.
// Our script then reads which block each landed in, and that block's timestamp.
//
// Safety rules (same as the Milestone 1 probe):
// - Testnet only (chain 46630). The caller cannot choose the chain, the
//   recipient, the amount, contract data, the count or the gas price cap.
// - It never returns, prints or logs the private key, and asks for the key
//   only after the request has been checked.
// - Total gas is capped: COUNT x GAS_LIMIT x MAX_FEE_PER_GAS_WEI = 0.000012 testnet ETH.
//
// Every address it talks to is fixed here in CONFIG.

const CONFIG = {
  VERSION: "mint-guard-landingtest-v1",
  CHAIN_ID: 46630, // Robinhood Chain TESTNET, nothing else
  RPC_URL: "https://rpc.testnet.chain.robinhood.com",
  SEQUENCER_URL: "https://sequencer.testnet.chain.robinhood.com",
  TRACE_URL: "https://www.cloudflare.com/cdn-cgi/trace",
  COUNT: 20, // transactions, covering two whole seconds
  SPACING_MS: 100,
  GAS_LIMIT: 30000, // a 0 ETH send-to-self used 21,000 in Milestone 1
  MAX_FEE_PER_GAS_WEI: "20000000", // 0.02 gwei = twice testnet's minimum base fee
  MAX_REQUESTS: 48, // Lit's limit is 50 per run; keep 2 spare
  CLOUDFLARE_BUDGET: 22,
  COARSE_SAMPLES: 12,
  MAX_PASSES: 2,
  MARGIN_MS: 10,
  TIMER_LATE_MS: 12,
  GOOD_ENOUGH_MS: 12,
};

let requestsUsed = 0;

// LIT: this runs inside Lit's TEE.
async function main(params) {
  requestsUsed = 0;
  const out = { version: CONFIG.VERSION, chainId: CONFIG.CHAIN_ID };

  // Step 1: check the request. Only pkpId is accepted.
  if (!params || typeof params !== "object" || Array.isArray(params)) return refuse("js_params must be an object");
  for (const k of Object.keys(params)) if (k !== "pkpId") return refuse("unexpected field: " + k);
  if (typeof params.pkpId !== "string" || !ethers.utils.isAddress(params.pkpId)) return refuse("pkpId must be a wallet address");
  const pkpId = ethers.utils.getAddress(params.pkpId);

  // Step 2: real time. real = Date.now() - litAheadMs.
  const cf = await findTick(readCloudflare, 90, CONFIG.CLOUDFLARE_BUDGET);
  if (cf.best) {
    const K = cf.best.second * 1000 - (cf.best.from + cf.best.to) / 2; // real = performance.now() + K
    out.litAheadMs = Math.round(Date.now() - (perfNow() + K));
    out.realTimePlusMinusMs = Math.round((cf.best.to - cf.best.from) / 2);
  } else {
    out.litAheadMs = 0;
    out.realTimeWarning = "Cloudflare tick not found; using Lit's clock as it is (" + (cf.error || "unknown") + ")";
  }
  const realNow = () => Date.now() - out.litAheadMs;

  // Step 3: nonce and gas price from the testnet RPC.
  let nonce;
  let maxFeePerGas;
  try {
    const n = await rpc(CONFIG.RPC_URL, "eth_getTransactionCount", [pkpId, "pending"]);
    const block = await rpc(CONFIG.RPC_URL, "eth_getBlockByNumber", ["latest", false]);
    nonce = parseInt(n.result, 16);
    const baseFee = ethers.BigNumber.from(block.result.baseFeePerGas);
    maxFeePerGas = baseFee.mul(2);
    if (maxFeePerGas.gt(CONFIG.MAX_FEE_PER_GAS_WEI)) maxFeePerGas = ethers.BigNumber.from(CONFIG.MAX_FEE_PER_GAS_WEI);
    if (maxFeePerGas.lt(baseFee)) return refuse("testnet base fee is above this test's cap; try again later");
    if (!Number.isSafeInteger(nonce) || nonce < 0) return refuse("could not read the nonce");
  } catch (err) {
    return refuse("could not read nonce or gas price from the testnet RPC");
  }

  // Step 4: the key, then COUNT fixed transactions. Errors here return fixed
  // messages only, so nothing about the key can leak.
  let wallet;
  try {
    // LIT: Lit releases the PKP key only if this PKP and this action's CID are in the same group.
    wallet = new ethers.Wallet(await Lit.Actions.getPrivateKey({ pkpId }));
  } catch (err) {
    return refuse("could not load the wallet for this pkpId");
  }
  if (wallet.address !== pkpId) return refuse("the key does not match pkpId");

  const signed = [];
  try {
    for (let i = 0; i < CONFIG.COUNT; i++) {
      const raw = await wallet.signTransaction({
        type: 2, chainId: CONFIG.CHAIN_ID, nonce: nonce + i, to: wallet.address, value: 0, data: "0x",
        gasLimit: CONFIG.GAS_LIMIT, maxFeePerGas, maxPriorityFeePerGas: 0,
      });
      const p = ethers.utils.parseTransaction(raw);
      const same = p.from === wallet.address && p.to === wallet.address && p.chainId === CONFIG.CHAIN_ID &&
        p.value.isZero() && p.data === "0x" && p.nonce === nonce + i;
      if (!same) return refuse("a signed transaction did not match what was meant");
      signed.push({ raw, hash: p.hash, nonce: nonce + i });
    }
  } catch (err) {
    return refuse("signing failed");
  }
  wallet = null;

  // Step 5: send them, starting 50 ms into a real second, SPACING_MS apart.
  const first = Math.ceil((realNow() + 400) / 1000) * 1000 + 50;
  const sends = [];
  for (let i = 0; i < signed.length; i++) {
    const target = first + i * CONFIG.SPACING_MS;
    const wait = target - realNow() - CONFIG.TIMER_LATE_MS;
    if (wait > 0) await sleep(wait);
    while (realNow() < target) {
      // wait the last few ms
    }
    const t0 = realNow();
    let accepted = false;
    let error = null;
    try {
      const r = await rpc(CONFIG.SEQUENCER_URL, "eth_sendRawTransaction", [signed[i].raw]);
      accepted = typeof r.result === "string";
      error = r.error || null;
    } catch (err) {
      error = short(err);
    }
    const t1 = realNow();
    sends.push({ nonce: signed[i].nonce, hash: signed[i].hash, sentRealMs: Math.round((t0 + t1) / 2), rttMs: Math.round(t1 - t0), accepted, error });
    if (!accepted) break; // later nonces would only wait behind a missing one
  }

  out.ok = true;
  out.from = pkpId;
  out.maxFeePerGas = maxFeePerGas.toString();
  out.sends = sends;
  out.requestsUsed = requestsUsed;
  return out;
}

function refuse(reason) {
  return { ok: false, version: CONFIG.VERSION, reason };
}

// ---- real time from Cloudflare's whole-second clock (as clock test v4) ------

async function readCloudflare() {
  const text = await (await limitedFetch(CONFIG.TRACE_URL)).text();
  const m = /ts=(\d+)/.exec(text);
  if (!m) throw new Error("no ts in Cloudflare trace");
  return parseInt(m[1], 10);
}

async function findTick(read, coarseGapMs, budget) {
  const startUsed = requestsUsed;
  const left = () => budget - (requestsUsed - startUsed);
  const rtts = [];
  const sample = async () => {
    const p0 = perfNow();
    const sec = await read();
    const p1 = perfNow();
    rtts.push(p1 - p0);
    return { at: (p0 + p1) / 2, sec };
  };
  const result = { passes: 0 };
  try {
    let prev = await sample();
    for (let i = 1; i < CONFIG.COARSE_SAMPLES && !result.best && left() > 0; i++) {
      await sleep(coarseGapMs);
      const s = await sample();
      if (s.sec === prev.sec + 1) result.best = { from: prev.at, to: s.at, second: s.sec };
      prev = s;
    }
    if (!result.best) {
      result.error = "no tick seen in the coarse pass";
      return result;
    }
    const goodEnough = Math.max(CONFIG.GOOD_ENOUGH_MS, 1.2 * median(rtts));
    while (result.passes < CONFIG.MAX_PASSES && result.best.to - result.best.from > goodEnough && left() >= 3) {
      const b = result.best;
      const from = b.from + 1000 - CONFIG.MARGIN_MS;
      const to = b.to + 1000 + CONFIG.MARGIN_MS;
      const spacing = Math.max(0, (to - from) / 6 - median(rtts));
      const wait = from - perfNow() - CONFIG.TIMER_LATE_MS;
      if (wait > 0) await sleep(wait);
      result.passes++;
      let last = null;
      let found = null;
      while (left() > 0) {
        const s = await sample();
        if (s.sec === b.second + 1) {
          if (last) found = { from: last.at, to: s.at, second: s.sec };
          break;
        }
        if (s.sec !== b.second) break;
        last = s;
        if (s.at > to) break;
        if (spacing > 0) await sleep(spacing);
      }
      if (!found || found.to - found.from >= b.to - b.from) break;
      result.best = found;
    }
  } catch (err) {
    result.error = short(err);
  }
  return result;
}

// ---- small helpers ----------------------------------------------------------

async function rpc(url, method, params) {
  const res = await limitedFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params || [] }),
  });
  const body = await res.json().catch(() => null);
  return { http: res.status, result: body && body.result, error: body && body.error ? short(body.error.message) : undefined };
}

// LIT: Lit allows 50 web requests per run. Count them and stop at 48.
async function limitedFetch(url, init) {
  if (requestsUsed >= CONFIG.MAX_REQUESTS) throw new Error("request budget used up");
  requestsUsed++;
  return fetch(url, init);
}

function perfNow() {
  return typeof performance === "object" && typeof performance.now === "function" ? performance.now() : Date.now();
}

function sleep(ms) {
  return typeof setTimeout === "function" ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

function short(err) {
  const m = err && err.message ? err.message : String(err);
  return m.slice(0, 120);
}
