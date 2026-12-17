// Works out how far Robinhood Chain's block timestamps are from real time,
// from transactions whose arrival time we know (see lit-actions/landingtest.js).
//
// For each transaction:
//   offsetMs = (real time it reached the sequencer) - (start of the second its block is stamped with)
// If the chain's clock is behind real time by L ms, a transaction arriving
// anywhere in a second gets an offset between L and L + 1000 (a little less
// at the low end, because a block is made a few ms after a transaction
// arrives). With arrivals spread over a whole second, that gives:
//   L is at least  (largest offset) - 1000
//   L is at most   (smallest offset)        (+ the few ms of inclusion delay)
// L near 0 means the chain stamps blocks with real time. A positive L means
// the chain is behind: a mint must reach it L ms AFTER the real start second.

export function estimateChainLag(rows) {
  const offsets = rows.filter((r) => Number.isFinite(r.offsetMs)).map((r) => r.offsetMs);
  if (offsets.length < 2) return null;
  const atLeast = Math.max(...offsets) - 1000;
  const atMost = Math.min(...offsets);
  return { atLeastMs: atLeast, atMostMs: atMost, consistent: atLeast <= atMost + 50, count: offsets.length };
}
