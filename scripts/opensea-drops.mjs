// Lists OpenSea drops on Robinhood Chain: upcoming, featured and recently
// minted. Read-only, uses OpenSea's official API.
//
// Usage: npm run opensea:drops

import { ethers } from "ethers";
import { opensea, stagePrice, ROBINHOOD_CHAIN_SLUG } from "../src/opensea.mjs";

const utc = (iso) => (iso ? iso.replace(/\.\d+Z$/, "Z") : "?");
const seen = new Set();

for (const type of ["upcoming", "featured", "recently_minted"]) {
  const { status, body } = await opensea(`/drops?type=${type}&chains=${ROBINHOOD_CHAIN_SLUG}&limit=50`);
  if (status !== 200) {
    console.log(`${type}: OpenSea said HTTP ${status} ${JSON.stringify(body).slice(0, 200)}`);
    continue;
  }
  const drops = (body.drops || []).filter((d) => d.chain === ROBINHOOD_CHAIN_SLUG);
  console.log(`\n=== ${type}: ${drops.length} drop(s) on Robinhood Chain ===`);
  for (const d of drops) {
    const again = seen.has(d.collection_slug) ? " (listed above too)" : "";
    seen.add(d.collection_slug);
    console.log(`- ${d.collection_name || "?"}  slug: ${d.collection_slug}${again}`);
    console.log(`    contract ${d.contract_address}, type ${d.drop_type}, minting now: ${d.is_minting ? "YES" : "no"}`);
    const stage = d.active_stage || d.next_stage;
    if (stage) {
      const which = d.active_stage ? "live stage" : "next stage";
      console.log(`    ${which}: ${stage.stage_type}${stage.label ? ` "${stage.label}"` : ""}, ${utc(stage.start_time)} to ${utc(stage.end_time)}, ${stagePrice(stage, ethers.utils.formatUnits)}`);
    }
  }
}
console.log("\nPick a slug and run: npm run opensea:drop -- <slug>");
