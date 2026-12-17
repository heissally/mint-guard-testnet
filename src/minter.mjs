// Milestone 6: mints an approved drop by itself when its stage opens.
//
// For each approved drop, tick() (called every second) does one thing:
//   15 min before   a reminder, after checking the price, time and balance
//   50 s before     starts ONE guard run in Lit; it waits for the opening,
//                   checks, signs and sends (Way B), and the result is reported
//   after opening   if no run was started in time, asks; only /mint starts it
//   after the end   says it was missed
//
// Safety rules:
// - drops.startMint() is the claim to a drop and works once per drop, ever.
//   There is no retry anywhere in this file.
// - When a run's outcome is unknown (Lit unreachable, a crash), the chain
//   decides: the wallet's mint count for the drop.
// - Nothing secret goes into a message or a log line: logs are fixed
//   sentences, and text from outside (the guard's reasons) goes through scrub().
// - The server decides only WHEN. What may be minted is checked by the guard
//   against the wallet's own signature.

import { ethers } from "ethers";
import { NETWORKS } from "./chains.mjs";
import { sameStage, span, utc } from "./drop-commands.mjs";

const { formatEther } = ethers.utils;
export const REMIND_S = 15 * 60;
export const LEAD_S = 50;
export const LIT_TIMEOUT_MS = 180_000;
const READ_TIMEOUT_MS = 10_000;
const SETTLE_AFTER_S = 60; // a lost run could still mint until shortly after the opening
const SETTLE_GIVE_UP_S = 600;
// The guard's own gas rules (lit-actions/mint-guard-v2.js): 3x the base fee, at most 1 gwei, 300,000 gas.
const GAS_LIMIT = 300000;
const MAX_FEE = ethers.utils.parseUnits("1", "gwei");

// Long runs of letters and digits (keys, blobs, signatures, IDs) never pass.
export function scrub(text) {
  return String(text).replace(/[A-Za-z0-9+/=_-]{43,}/g, "[removed]").replace(/\b\d{7,}\b/g, "[removed]").replace(/\s+/g, " ").slice(0, 200);
}

export function mintNeedWei(d, baseFee) {
  const offer = ethers.BigNumber.from(baseFee).mul(3);
  const fee = offer.isZero() || offer.gt(MAX_FEE) ? MAX_FEE : offer;
  return ethers.BigNumber.from(d.maxPriceWei).mul(d.quantity).add(fee.mul(GAS_LIMIT));
}

// Why this approved drop can't be minted as things stand, or null.
export function mintProblem(d, drop, chain) {
  if (!drop.stages.some((s) => sameStage(s, d.stage))) return "The stage's price, times or limit changed after you approved it. Cancel it and add it again to approve the new ones.";
  if (drop.minted + d.quantity > d.approvalQuantity) return "Your wallet minted from this drop after you approved it, so the approval doesn't cover this many more.";
  const left = ethers.BigNumber.from(drop.maxSupply).sub(drop.supply);
  if (left.lte(0)) return "The drop is sold out.";
  if (left.lt(d.quantity)) return `Only ${left} NFT(s) are left.`;
  if (chain.pending > chain.nonce) return "Your wallet has another transaction pending. It has to finish first.";
  const need = mintNeedWei(d, chain.baseFee);
  if (chain.balance.lt(need)) return `Your wallet has ${formatEther(chain.balance)} ETH and needs about ${formatEther(need)} ETH (the mint plus the most its gas could cost).`;
  return null;
}

async function within(promise, ms) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error("timed out")), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

// The caller supplies everything that touches the outside world:
//   readDrop(network, nft, wallet), readChain(network, wallet) -> { balance, nonce, pending, baseFee, block }
//   getMintTx(d)       the mint transaction (testnet: our stand-in for OpenSea)
//   runGuard(d, mintTx) -> the guard's answer
//   receipt(network, txHash), findMint(network, d) -> txHash or null, landing(network, receipt)
//   notify(telegramId, text), log(fixed sentence)
//   keepAwake: false on a server, which never sleeps
export function createMinter({ drops, users, readDrop, readChain, getMintTx, runGuard, receipt, findMint, landing, notify, log, keepAwake = true, nowMs = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const busy = new Map(); // drop id -> its job
  const nowS = () => nowMs() / 1000;
  const opens = (d) => Number(d.approval.notBefore);
  const ends = (d) => Number(d.approval.notAfter);
  const title = (d) => `Drop ${d.id} (${d.name})`;
  const usable = (d) => { const u = users[d.telegramId]; return !!u && u.network === "testnet" && u.chainId === d.chainId && u.wallet === d.wallet && u.guard === d.guard; };
  const network = (d) => users[d.telegramId].network;
  const look = (d) => within(Promise.all([readDrop(network(d), d.nftContract, d.wallet), readChain(network(d), d.wallet)]), READ_TIMEOUT_MS);

  function keep(id, job) {
    const p = job.catch(() => log("an error while handling a drop (no details shown)")).finally(() => busy.delete(id));
    busy.set(id, p);
    return p;
  }

  async function remind(d) {
    drops.markReminded(d.id, Math.floor(nowS()));
    const lines = [`Reminder: ${title(d)} opens in ${span(opens(d) - nowS())}, at ${utc(opens(d))}.`, ""];
    try {
      const [drop, chain] = await look(d);
      const problem = mintProblem(d, drop, chain);
      if (problem) lines.push(`Problem: ${problem}`, "", "I'll check again just before the opening, and won't start if it's still a problem.");
      else lines.push(`Checked: the price and times are unchanged, and your wallet has ${formatEther(chain.balance)} ETH, which is enough.`, "", `I'll mint ${d.quantity} NFT(s) by myself.${keepAwake ? " Keep the computer running the bot awake." : ""}`);
    } catch {
      lines.push("I couldn't check the drop just now. I'll check again just before the opening.");
    }
    lines.push(`To stop it: /cancel ${d.id}, until ${LEAD_S} seconds before.`);
    log("sent a reminder");
    await notify(d.telegramId, lines.join("\n"));
  }

  async function askLate(d) {
    drops.markAsked(d.id, Math.floor(nowS()));
    log("asked about a drop that is already open");
    await notify(d.telegramId, `${title(d)} is already open, and I hadn't started it before the opening, so I won't mint it by myself.\n\nIt's open until ${utc(ends(d))}.\nTo mint it now: /mint ${d.id}\nTo drop it: /cancel ${d.id}`);
  }

  async function miss(d) {
    if (!drops.missMint(d.id, Math.floor(nowS()))) return;
    log("a drop ended without a mint");
    await notify(d.telegramId, `${title(d)} ended at ${utc(ends(d))} and wasn't minted. Nothing was sent.`);
  }

  async function failed(d, reason, after = "Nothing was sent, so nothing was spent.") {
    if (!drops.endMint(d.id, "failed", { reason })) return;
    log("a mint run ended: not minted");
    await notify(d.telegramId, `NOT MINTED: ${title(d)}\n\n${reason}\n${after}\n\nI never retry by myself. To try again: /adddrop ${d.nftContract}`);
  }

  // One guard run. The claim is already made.
  async function run(d, late) {
    log("a mint run is starting");
    try {
      const [drop, chain] = await look(d);
      drops.setFromBlock(d.id, chain.block);
      const problem = mintProblem(d, drop, chain);
      if (problem) return await failed(d, problem);
    } catch { /* couldn't check: the guard makes the same checks itself */ }
    let mintTx;
    try {
      mintTx = await within(getMintTx(d), READ_TIMEOUT_MS);
    } catch {
      return failed(d, "I couldn't get the mint data for this drop (on testnet, our stand-in for OpenSea makes it, for the test drop's announced stage only).");
    }
    if (!late) notify(d.telegramId, `Starting the guard for ${title(d)}. It opens in ${Math.max(0, Math.round(opens(d) - nowS()))} s and can't be cancelled any more.`);
    let res;
    try {
      res = await runGuard(d, mintTx);
    } catch (err) {
      if (err && err.status >= 400 && err.status < 500) return failed(d, `Lit refused to run the guard (HTTP ${err.status}).`);
      return settle(d); // it may or may not have run
    }
    if (!res || typeof res !== "object") return settle(d);
    if (res.ok !== true && !res.txHash) return failed(d, `The guard refused: ${scrub(res.reason)}.`);
    if (!/^0x[0-9a-f]{64}$/.test(res.txHash)) return settle(d);
    await report(d, res.txHash, res, late);
  }

  // Sent: wait for it to land and say how it went.
  async function report(d, txHash, res, late) {
    const r = await receipt(network(d), txHash).catch(() => null);
    if (!r) return settle(d);
    const link = `${NETWORKS[network(d)].explorer}/tx/${txHash}`;
    const gas = formatEther(r.gasWei);
    if (r.status !== 1) {
      if (!drops.endMint(d.id, "failed", { reason: "The mint failed on chain.", txHash, gasWei: r.gasWei })) return;
      log("a mint run ended: failed on chain");
      return notify(d.telegramId, `NOT MINTED: ${title(d)}\n\nThe mint was sent but failed on chain, ${r.timestamp < opens(d) ? "because it landed just before the opening second" : "for example because the drop had just sold out"}. The price wasn't spent, only gas: ${gas} ETH.\n${link}\n\nI never retry by myself.`);
    }
    const o = opens(d);
    const t = res && res.timings;
    const sentMs = res && Array.isArray(res.sends) ? Math.min(...res.sends.map((s) => s.atRealMs)) - o * 1000 : null;
    const timings = t && { late, synced: t.realTimeSynced === true, plusMinusMs: t.realTimePlusMinusMs, readyMs: t.mintTxReadyAtRealMs - o * 1000, checkedMs: t.checkedAtRealMs - o * 1000, signedMs: t.signedAtRealMs - o * 1000, sentMs, keyOpenMs: t.keyOpenMs };
    const result = { txHash, tokenIds: r.tokenIds, paidWei: r.paidWei, gasWei: r.gasWei, block: r.block, landedS: r.timestamp - o, timings: timings || null };
    if (!drops.endMint(d.id, "minted", result)) return;
    log("a mint run ended: minted");
    const speed = late || sentMs === null ? null
      : `Speed: sent ${(sentMs / 1000).toFixed(3)} s after the opening, landed ${result.landedS === 0 ? "in the opening second" : `${result.landedS} s after the opening second`}.`;
    await notify(d.telegramId, [
      `MINTED: ${title(d)}`,
      "",
      `${r.tokenIds.length} NFT(s) in your WL wallet: #${r.tokenIds.slice(0, 10).join(", #")}${r.tokenIds.length > 10 ? " and more" : ""}`,
      `Paid: ${formatEther(r.paidWei)} ETH, plus ${gas} ETH gas`,
      ...(speed ? [speed] : []),
      link,
    ].join("\n"));
    await landing(network(d), r).then((more) => drops.addToResult(d.id, more)).catch(() => {});
  }

  // The outcome is unknown: ask the chain until a lost run can't mint any more.
  async function settle(d) {
    log("a mint run's answer was lost; checking the chain");
    const quietFrom = Math.max(opens(d), d.mint ? d.mint.startedS : nowS()) + SETTLE_AFTER_S;
    const giveUp = Math.max(quietFrom, nowS()) + SETTLE_GIVE_UP_S;
    for (;;) {
      const at = nowS();
      let minted = null;
      try { minted = (await within(readDrop(network(d), d.nftContract, d.wallet), READ_TIMEOUT_MS)).minted; } catch { /* try again */ }
      if (minted !== null && minted >= d.approvalQuantity) {
        const txHash = await findMint(network(d), drops.get(d.telegramId, d.id)).catch(() => null);
        if (txHash && (await receipt(network(d), txHash).catch(() => null))) return report(d, txHash, null, false);
        if (!drops.endMint(d.id, "minted", { txHash: null, tokenIds: [], timings: null })) return;
        log("a mint run ended: minted");
        return notify(d.telegramId, `MINTED: ${title(d)}\n\nI lost contact during the run, but the chain shows your wallet has the NFT(s).\n${NETWORKS[network(d)].explorer}/address/${d.wallet}`);
      }
      if (minted !== null && at > quietFrom) return failed(d, "I lost contact with the guard during the run, and the chain shows nothing was minted.", "If a mint was sent and failed, it cost only gas.");
      if (at > giveUp) {
        if (!drops.endMint(d.id, "unclear", { reason: "The result couldn't be confirmed." })) return;
        log("a mint run ended: unclear");
        return notify(d.telegramId, `UNCLEAR: ${title(d)}\n\nI lost contact during the run and can't reach the chain to check. Look at your wallet before doing anything else:\n${NETWORKS[network(d)].explorer}/address/${d.wallet}\n\nI never retry by myself.`);
      }
      await sleep(3000);
    }
  }

  function start(d, late) {
    if (!drops.startMint(d.id, Math.floor(nowS()))) return null;
    return keep(d.id, run(d, late));
  }

  return {
    tick() {
      const now = nowS();
      for (const d of drops.waiting()) {
        if (busy.has(d.id)) continue;
        if (now > ends(d)) keep(d.id, miss(d));
        else if (!usable(d)) continue; // /drops says it was added for another wallet
        else if (now >= opens(d)) { if (!d.askedS) keep(d.id, askLate(d)); }
        else if (now >= opens(d) - LEAD_S) start(d, false);
        else if (now >= opens(d) - REMIND_S && !d.remindedS) keep(d.id, remind(d));
      }
    },
    // Runs a restart left behind: never started again, only looked up.
    recover() {
      for (const d of drops.running()) if (!busy.has(d.id) && usable(d)) keep(d.id, settle(d));
    },
    // /mint: the user's own go for a stage that is already open. Returns why not, or null.
    mintNow(telegramId, id) {
      const d = drops.get(telegramId, id);
      if (!d || d.status !== "approved" || d.mint || !usable(d)) return `Drop ${id} can't be minted.`;
      if (nowS() > ends(d)) return `Drop ${id} has ended.`;
      if (nowS() < opens(d)) return `Drop ${id} isn't open yet. I'll start it by myself just before ${utc(opens(d))}.`;
      return start(d, true) ? null : "Another mint is running for this wallet. Try again when it's done.";
    },
    running: () => drops.running().length > 0,
    idle: () => Promise.all([...busy.values()]),
  };
}
