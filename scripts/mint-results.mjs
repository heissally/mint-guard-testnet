// Milestone 6: writes RESULTS.md from the bot's finished mints in data/drops.db.
//
// Usage: npm run mint:results
//
// Only timings and outcomes go in: no wallet, guard, Telegram ID or transaction
// hash (a hash leads to the wallet on the explorer). The exact opening time and
// gas would lead there too, so the date and rounded gas stand in. The rest stays in data/.

import { writeFileSync } from "node:fs";
import { ethers } from "ethers";
import { openDrops } from "../src/drops.mjs";

const drops = openDrops();
const all = drops.finished();
drops.close();
const minted = all.filter((d) => d.mint.state === "minted" && d.mint.timings && !d.mint.timings.late);
const ms = (v) => (Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v} ms` : "-");
const rows = minted.map((d, i) => {
  const m = d.mint, t = m.timings;
  return `| ${i + 1} | ${new Date(Number(d.approval.notBefore) * 1000).toISOString().slice(0, 10)} | ${d.quantity} | ${ms(t.readyMs)} | ${ms(t.signedMs)} | ${ms(t.sentMs)} | ${m.landedS === 0 ? "the opening second" : `${m.landedS} s after`} | ${m.blocksBefore ?? "-"} | ${t.synced ? `±${t.plusMinusMs} ms` : "not synced"} | ${Number(ethers.utils.formatEther(m.gasWei)).toFixed(7)} |`;
});
const text = `# Results: automatic mints on testnet

Robinhood Chain testnet (46630), OpenSea's real SeaDrop contract, our own test
drop's WL stage. The whole flow: drop added and limited in Telegram, approved in
the user's own wallet, then minted by the bot through the mint guard in Lit.

| Run | Date (UTC) | NFTs | Mint data ready | Signed | Sent | Landed in | Earlier blocks in that second | Clock accuracy | Gas (ETH, rounded) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${rows.join("\n")}

Times are after the stage's opening second, in real time as the guard measured it.
Other finished attempts, not in the table: ${all.length - minted.length}.

**What this doesn't show:** on mainnet the guard gets the mint data from OpenSea
at the opening, which took about 150 to 220 ms in our tests
(\`docs/way-b-timing.md\`). Here it has it already, so real mints will be sent
later than these numbers. There was also no competition for this drop.
`;
if (!minted.length) {
  console.error("No automatic mint has finished yet, so there's nothing to write.");
  process.exitCode = 1;
} else {
  writeFileSync("RESULTS.md", text);
  console.log(`Wrote RESULTS.md with ${minted.length} mint(s). It holds no addresses, IDs or transaction links.`);
}
