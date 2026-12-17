// Is now a safe moment to stop, move or update the bot? Not if a mint is
// running or an approved drop opens soon.

const SOON_S = 20 * 60;

// Returns why not, or null. `drops` is an open drops database.
export function whyNotNow(drops, nowS = Date.now() / 1000) {
  if (drops.running().length) return "A mint is running.";
  const soon = drops.waiting().filter((d) => { const t = Number(d.approval.notBefore) - nowS; return t > 0 && t < SOON_S; });
  return soon.length ? `Drop ${soon[0].id} opens in less than ${SOON_S / 60} minutes.` : null;
}
