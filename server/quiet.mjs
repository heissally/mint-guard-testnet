// Exit code 1 if the bot shouldn't be stopped or updated right now (see src/quiet.mjs).
import { openDrops } from "../src/drops.mjs";
import { whyNotNow } from "../src/quiet.mjs";

const drops = openDrops();
const why = whyNotNow(drops);
drops.close();
if (why) {
  console.error(why);
  process.exitCode = 1;
}
