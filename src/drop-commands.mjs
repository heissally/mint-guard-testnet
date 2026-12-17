// The bot's drop commands (Milestone 5): /adddrop, /limits, /confirm,
// /approve, /drops, /cancel and (Milestone 6) /mint. They return reply text only.
// Nothing here signs or approves: a confirmed drop still needs the WL wallet's
// own signature. /mint starts an approved drop whose stage is already open.

import { ethers } from "ethers";
import { NETWORKS } from "./chains.mjs";
import { DropProblem } from "./drop-reader.mjs";
import { MAX_OPEN_DROPS } from "./drops.mjs";
import { newApprovalId } from "./guard.mjs";

const { formatEther, parseEther } = ethers.utils;
const MAX_QUANTITY = 100; // the guard's MAX_MINT_QUANTITY
export const utc = (s) => `${new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const USAGE = {
  adddrop: "Send the drop's NFT contract address, like:\n/adddrop 0x…",
  limits: "Send the drop number, how many NFTs and the most you'll pay for each, like:\n/limits 1 2 0.0001\n(drop 1, 2 NFTs, at most 0.0001 ETH each)",
  confirm: "Send the drop number, like:\n/confirm 1",
  approve: "Send the drop number, like:\n/approve 1",
  mint: "Send the number of an approved drop that is already open, like:\n/mint 1\n\nTo see your drops: /drops",
  cancel: "Send the drop number, like:\n/cancel 1\n\nTo see your drops: /drops",
};

export function span(s) {
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${Math.round(m / 1440)} days`;
}

function stageLine(s, nowS) {
  const when = nowS < s.startTime ? `opens ${utc(s.startTime)} (in ${span(s.startTime - nowS)})` : nowS <= s.endTime ? `OPEN now, ends ${utc(s.endTime)}` : `ended ${utc(s.endTime)}`;
  return `${s.kind === "signed" ? "WL stage" : "Public stage"}: ${formatEther(s.priceWei)} ETH each, max ${s.maxPerWallet} per wallet, ${when}`;
}

// One drop in the /drops list: where it stands and what to do next. Short, so
// that MAX_OPEN_DROPS of them fit in one Telegram message (4096 characters).
function listEntry(d, user, nowS) {
  const s = d.stage || pickStage(d.stages, nowS);
  const when = !s || s.endTime < nowS ? "stage ended" : s.startTime > nowS ? `opens ${utc(s.startTime)}` : `OPEN until ${utc(s.endTime)}`;
  if (d.mint) {
    const n = d.quantity;
    return `${d.id}. ${Array.from(d.name).slice(0, 24).join("")}: ${{ running: "MINTING now", minted: `MINTED ${n} NFT(s)`, failed: "not minted", unclear: "UNCLEAR, check your wallet", missed: "ended, not minted" }[d.mint.state]}`;
  }
  const state = d.wallet !== user.wallet || d.guard !== user.guard ? "added for another wallet or guard"
    : !s || s.endTime < nowS ? (d.status === "approved" ? "was approved" : "not approved")
    : { draft: `needs limits: /limits ${d.id}`, limits: `needs /confirm ${d.id}`, awaiting_approval: `needs your wallet: /approve ${d.id}`, approved: nowS < s.startTime ? "APPROVED, I'll mint it by myself" : `APPROVED, but not started: /mint ${d.id}` }[d.status];
  return [
    `${d.id}. ${Array.from(d.name).slice(0, 24).join("")} (${d.nftContract.slice(0, 6)}…${d.nftContract.slice(-4)})`,
    `${d.quantity ? `${d.quantity} NFT(s), max ${formatEther(d.maxPriceWei)} ETH each; ` : ""}${when}`,
    state,
  ].join("\n");
}

// The stage a drop's limits apply to: the one open now or opening next.
function pickStage(stages, nowS) {
  return stages.filter((s) => s.endTime > nowS).sort((a, b) => a.startTime - b.startTime)[0] || null;
}

export const sameStage = (a, b) => ["kind", "index", "priceWei", "startTime", "endTime", "maxPerWallet"].every((k) => a[k] === b[k]);

// Why these limits can't work, or null.
function limitProblem({ stage, quantity, maxPrice, ceiling, drop }) {
  const left = stage.maxPerWallet - drop.minted;
  if (left < 1) return `Your wallet already minted ${drop.minted} from this drop, the most this stage allows.`;
  if (quantity > left) return `This stage allows ${stage.maxPerWallet} per wallet and yours has minted ${drop.minted}, so you can ask for at most ${left}.`;
  const supplyLeft = ethers.BigNumber.from(drop.maxSupply).sub(drop.supply);
  if (supplyLeft.lt(quantity)) return supplyLeft.lte(0) ? "This drop is sold out." : `Only ${supplyLeft} NFT(s) are left in this drop.`;
  if (maxPrice.lt(stage.priceWei)) return `The stage costs ${formatEther(stage.priceWei)} ETH each, above your maximum of ${formatEther(maxPrice)} ETH, so the guard would refuse the mint.`;
  if (maxPrice.mul(quantity).gt(ceiling)) return `That allows up to ${formatEther(maxPrice.mul(quantity))} ETH, above your guard's spending ceiling of ${formatEther(ceiling)} ETH per mint.`;
  return null;
}

export function createDropCommands({ drops, readDrop, approvals, nowS, mintNow }) {
  return async function run(cmd, args, telegramId, user) {
    const net = NETWORKS[user.network];
    const read = async (nftContract) => {
      try {
        return { drop: await readDrop(user.network, nftContract, user.wallet) };
      } catch (err) {
        return { problem: err instanceof DropProblem ? err.message : `Couldn't read the drop from ${net.name} right now. Try again in a minute.` };
      }
    };

    if (cmd === "adddrop") {
      if (args.length === 1 && /^https?:/i.test(args[0])) return `OpenSea links come with mainnet. On testnet, send the contract address.\n\n${USAGE.adddrop}`;
      if (args.length !== 1 || !/^0x[0-9a-fA-F]{40}$/.test(args[0])) return USAGE.adddrop;
      if (!ethers.utils.isAddress(args[0])) return "That address has a typo (its checksum is wrong). Copy it again.";
      if (drops.countOpen(telegramId) >= MAX_OPEN_DROPS) return `You already have ${MAX_OPEN_DROPS} drops. Remove one first: /drops, then /cancel <number>.`;
      const { drop, problem } = await read(args[0]);
      if (problem) return problem;
      const stage = pickStage(drop.stages, nowS());
      const about = [
        `${drop.name} (${net.name})`,
        drop.nftContract,
        `Minted: ${drop.supply} of ${drop.maxSupply}. Your wallet: ${drop.minted}.`,
        ...drop.stages.map((s) => stageLine(s, nowS())),
      ];
      if (!stage) return [...about, "", drop.stages.length ? "Every stage has ended, so I didn't save it." : "I found no stage for this drop, so I didn't save it. (WL stages aren't stored on chain.)"].join("\n");
      const saved = drops.add(telegramId, user, drop, nowS());
      return [
        `Drop ${saved.id}: ${about[0]}`,
        ...about.slice(1),
        "",
        "Anyone can copy a drop's name, so check the contract address with the project itself.",
        "",
        `Next, set your limits: /limits ${saved.id} <how many> <max ETH each>`,
        `For example: /limits ${saved.id} 1 ${formatEther(stage.priceWei)}`,
      ].join("\n");
    }

    if (cmd === "drops") {
      const list = drops.list(telegramId);
      if (!list.length) return "You have no drops. Add one with /adddrop.";
      const entry = (d) => listEntry(d, user, nowS());
      const open = list.filter((d) => !d.mint || d.mint.state === "running").map(entry);
      const done = list.filter((d) => d.mint && d.mint.state !== "running").slice(0, 5).map(entry);
      return [...open, ...(done.length ? [["Finished:", ...done].join("\n")] : []), ...(open.length ? ["To remove one: /cancel <number>"] : [])].join("\n\n");
    }

    const id = /^[1-9][0-9]{0,8}$/.test(args[0] || "") ? Number(args[0]) : null;
    if (cmd === "limits") {
      if (args.length !== 3 || !id || !/^[1-9][0-9]{0,2}$/.test(args[1]) || !/^[0-9]{1,6}(\.[0-9]{1,18})?$/.test(args[2])) return USAGE.limits;
    } else if (args.length !== 1 || !id) return USAGE[cmd];

    const saved = drops.get(telegramId, id);
    if (!saved) return `You have no drop ${id}.`;
    if (saved.mint) return cmd === "cancel" && saved.mint.state === "running" ? `Drop ${id} is being minted right now, so it can't be cancelled.` : `Drop ${id} is finished. To see how it went: /drops. To mint from it again: /adddrop ${saved.nftContract}`;
    if (cmd === "cancel") {
      approvals.cancel(telegramId, id); // first, so an open approval page can't finish
      if (!drops.cancel(telegramId, id)) {
        const now = drops.get(telegramId, id);
        return now.mint ? `Drop ${id} is being minted right now, so it can't be cancelled.` : `Drop ${id} is already cancelled.`;
      }
      return `Drop ${id} (${saved.name}) is cancelled.${saved.status === "approved" ? " I erased your wallet's approval, so I can't mint it any more." : ""}\n\nTo add it again: /adddrop ${saved.nftContract}`;
    }
    // The approval names the wallet and guard, so a drop stays with the ones it was added for.
    if (saved.wallet !== user.wallet || saved.guard !== user.guard) return `Drop ${id} was added for a different wallet or guard. Add it again with /adddrop.`;
    if (cmd === "mint") {
      if (saved.status !== "approved") return `Drop ${id} isn't approved${saved.status === "cancelled" ? ": it was cancelled" : ""}. To see what it needs: /drops`;
      return mintNow(telegramId, id) || `OK, minting drop ${id} now. It can't be cancelled any more. I'll message you how it went.`;
    }
    if (saved.status === "approved") return `Drop ${id} is already approved by your wallet, so its limits are fixed. To change them, /cancel ${id} and add it again.`;
    if (saved.status === "cancelled") return `Drop ${id} was cancelled. Add it again with /adddrop.`;
    if (cmd !== "limits" && saved.status === "draft") return `Set your limits first: /limits ${id} <how many> <max ETH each>`;

    if (cmd === "approve" && saved.status === "limits") return `Confirm your limits first: /confirm ${id}`;

    // Read it again: prices, times and supply may have changed.
    const { drop, problem } = await read(saved.nftContract);
    if (problem) return problem;
    const stage = pickStage(drop.stages, nowS());
    if (!stage) return `Every stage of drop ${id} has ended.`;
    const ceiling = ethers.BigNumber.from(user.maxSpendWei);

    if (cmd === "limits") {
      const quantity = Number(args[1]);
      if (quantity > MAX_QUANTITY) return `The guard mints at most ${MAX_QUANTITY} at once.`;
      const maxPrice = parseEther(args[2]);
      const why = limitProblem({ stage, quantity, maxPrice, ceiling, drop });
      if (why) return `${why}\nNothing was changed.`;
      if (!drops.setLimits(telegramId, id, { stage, quantity, approvalQuantity: drop.minted + quantity, maxPriceWei: maxPrice.toString() })) return `Drop ${id} can't be changed any more.`;
      approvals.cancel(telegramId, id); // an older link was for the old limits
      return [
        `Drop ${id}: ${saved.name}`,
        saved.nftContract,
        stageLine(stage, nowS()),
        "",
        `Mint: ${quantity} NFT(s), to your WL wallet`,
        `Most you'll pay: ${formatEther(maxPrice)} ETH each, ${formatEther(maxPrice.mul(quantity))} ETH in total, plus gas`,
        `Guard's ceiling: ${formatEther(ceiling)} ETH per mint`,
        "",
        `If that's right: /confirm ${id}`,
        "To change it, send /limits again.",
      ].join("\n");
    }

    // confirm and approve
    if (stage.kind !== "signed") return "On testnet I can only mint the test drop's WL stage. Public stages come with mainnet.";
    const changed = `Drop ${id} changed since you set your limits. Check it and set them again: /limits ${id} <how many> <max ETH each>\n\nNow: ${stageLine(stage, nowS())}`;
    if (!sameStage(stage, saved.stage) || drop.minted + saved.quantity !== saved.approvalQuantity) return changed;
    const why = limitProblem({ stage, quantity: saved.quantity, maxPrice: ethers.BigNumber.from(saved.maxPriceWei), ceiling, drop });
    if (why) return why;
    if (saved.status === "limits" && !drops.confirm(telegramId, id)) return `Drop ${id} can't be changed any more.`;
    const link = approvals.link({
      telegramId,
      dropId: id,
      chainId: user.chainId,
      wallet: user.wallet,
      name: saved.name,
      quantity: saved.quantity,
      approval: {
        guard: user.guard,
        nftContract: saved.nftContract,
        dropSlug: saved.dropSlug,
        quantity: String(saved.approvalQuantity), // in total for this wallet: the guard checks getMintStats
        maxPricePerNftWei: saved.maxPriceWei,
        notBefore: String(stage.startTime),
        notAfter: String(stage.endTime),
        id: newApprovalId(),
      },
    });
    return [
      `Drop ${id} is waiting for your wallet's approval. Nothing can be minted until your WL wallet signs it.`,
      "",
      link.startsWith("https://")
        ? `Open this link in the browser where MetaMask is installed. The address must start with ${new URL(link).origin}/`
        : "Open this link on the computer running the bot, in the browser where MetaMask is installed:",
      link,
      "",
      `It works once, for 10 minutes. For a new one: /approve ${id}`,
    ].join("\n");
  };
}
