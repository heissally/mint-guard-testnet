// Milestone 5, step 7 (TESTNET ONLY): does the real guard accept a drop's stored
// approval?
//
// Usage: npm run drop:check -- 1
//
// It can't mint. The guard is given a deliberately unusable mint (addressed to
// nobody), which its own rules make it refuse at the last check before signing.
// So the reason it refuses shows how far the approval got:
//   - more than 10 minutes before the stage opens: "too early", after the
//     owner's signature, the quantity and the spending ceiling were accepted;
//   - while the stage is open: "does not go to OpenSea's SeaDrop", after also
//     its guard id, the key blob, the mint count and the balance were accepted.
// It also sends a copy with the price raised by 1 wei, which must be refused as
// not signed by the owner. Costs two short Lit runs (about $0.02).

import { ethers } from "ethers";
import { isOwnerSignature } from "../src/approval-server.mjs";
import { openDrops } from "../src/drops.mjs";
import { loadGuardV2 } from "../src/guard-v2-files.mjs";
import { runLitAction } from "../src/lit.mjs";
import { loadUsers } from "../src/users.mjs";

const utc = (s) => `${new Date(Number(s) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

async function main(args) {
  if (args.length !== 1 || !/^[1-9][0-9]{0,8}$/.test(args[0])) throw new Error("Give the drop number: npm run drop:check -- 1");
  const drops = openDrops();
  let d = null;
  for (const id of Object.keys(loadUsers())) d = d || drops.get(id, Number(args[0]));
  drops.close();
  if (!d) throw new Error(`There is no drop ${args[0]}.`);
  if (d.status !== "approved") throw new Error(`Drop ${d.id} isn't approved (its status is "${d.status}").`);
  if (d.mint) throw new Error(`Drop ${d.id}'s mint was already started, so its approval is used up.`);
  if (d.chainId !== 46630) throw new Error("This check is for testnet drops only.");
  const { code, info } = loadGuardV2("testnet", d.wallet);
  const a = d.approval;
  if (!info.wrapped) throw new Error("This wallet's guard has no key set up yet. Run npm run guard2:key first.");
  if (a.guard !== info.guard) throw new Error("The approval names a different guard than this wallet's.");

  console.log(`Drop ${d.id}: ${d.name}, ${a.nftContract}`);
  console.log(`  Approved by: ${d.wallet}`);
  console.log(`  Guard:       ${a.guard}`);
  console.log(`  Limits:      ${d.quantity} NFT(s) now, ${a.quantity} in total for this wallet, at most ${ethers.utils.formatEther(a.maxPricePerNftWei)} ETH each`);
  console.log(`  Valid:       ${utc(a.notBefore)} to ${utc(a.notAfter)}`);
  if (!isOwnerSignature(d.chainId, a, d.signature, d.wallet)) throw new Error("The stored signature is NOT the wallet's for this approval. Paste this back.");
  console.log("On this computer: the signature is the wallet's, for exactly these limits.");

  const now = Date.now() / 1000;
  if (now > Number(a.notAfter)) throw new Error("This approval has expired: its stage has ended.");
  const open = now >= Number(a.notBefore);
  if (!open && now > Number(a.notBefore) - 660) throw new Error(`The stage opens at ${utc(a.notBefore)}, in under 11 minutes. The guard would sit and wait for it, so run this again after that.`);

  const unusable = { to: ethers.constants.AddressZero, data: "0x00000000", value: "0" };
  const ask = async (approval) => {
    const r = await runLitAction({ usageKey: process.env.LIT_USAGE_KEY, code, jsParams: { op: "mint", approval, signature: d.signature, quantity: d.quantity, wrapped: info.wrapped, mintTx: unusable } });
    const res = r.response && typeof r.response === "object" ? r.response : null;
    if (r.hasError || !res) throw new Error(`Lit reported an error or an unexpected answer. Logs: ${String(r.logs).slice(0, 300)}`);
    if (res.ok || res.txHash) throw new Error("UNEXPECTED: the guard didn't refuse an unusable mint. Stop and paste this back.");
    return String(res.reason);
  };
  console.log("\nAsking the real guard in Lit...");
  const real = await ask(a);
  const changed = await ask({ ...a, maxPricePerNftWei: ethers.BigNumber.from(a.maxPricePerNftWei).add(1).toString() });
  const passed = open ? /does not go to OpenSea's SeaDrop/.test(real) : /^too early/.test(real);
  const caught = /not signed by this guard's owner/.test(changed);
  console.log(`  Your approval:            stopped at "${real}"`);
  console.log(`  A copy with price +1 wei: stopped at "${changed}"`);
  if (!passed || !caught) throw new Error("\nNOT what was expected. Nothing was minted. Paste this back.");
  console.log(open
    ? "\nACCEPTED: the guard accepted the signature, limits, guard id, key, mint count and balance. It stopped only at the unusable mint, as it should."
    : `\nACCEPTED SO FAR: the guard accepted the signature and limits, and stopped only because it's too early. For the full check, run this again after ${utc(a.notBefore)}.`);
  console.log("Nothing was signed, sent or spent by the wallet.");
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
