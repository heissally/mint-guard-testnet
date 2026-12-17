# Way B timing: what we measured

"Way B" means one Lit run, started just before a signed (allowlist) stage opens, does all of this itself:

1. asks OpenSea's build-mint once;
2. checks the answer;
3. signs with the in-memory key;
4. sends to the Robinhood Chain sequencer.

These are the measurements behind its timing, from December 2026.

## Speed (`npm run speedtest`, lit-actions/speedtest.js)

Lit runs near Cloudflare EWR (Newark, US). From inside Lit:

| Step | Time |
|---|---|
| OpenSea build-mint | 144–222 ms |
| OpenSea get drop | 29–81 ms |
| Robinhood public RPC | ~40 ms |
| Robinhood sequencer | ~27 ms |
| Get the action's key | 38 ms |
| Sign | 10 ms |

Way B totals about 240 ms. Asking from a Mac, then Lit, then sending ("Way A") takes about 4.9 s.

## Asking OpenSea

OpenSea builds mint data only for the stage that is open now, and it limits repeated requests for the same wallet. So the guard asks exactly once per stage, only after the opening, and never retries.

## Clocks (`npm run clocktest`, lit-actions/clocktest.js v4)

Cloudflare's trace `ts=` is whole seconds, so the test finds the moment the second ticks over. That pins real time to within a few ms.

- **Lit's clock (`Date.now()`):** within 1–5 ms of real time.
- **OpenSea's `Date` header:** on real time (within about −31 to +18 ms). This may be Cloudflare's edge clock rather than OpenSea's backend.
- **Public Robinhood RPC:** shows a new second 0.6–0.9 s after the real second starts.

## Landing (`npm run landingtest`, lit-actions/landingtest.js, testnet)

Lit sent 20 zero-ETH self-transfers to the testnet sequencer, 100 ms apart, at known real times. Each one landed in a block stamped with the second it arrived in. A transaction arriving at .925 got the previous second; arrivals at .005 and .015 got the new second.

The chain's block timestamps are within about −75 to +5 ms of real time. So the 0.6–0.9 s seen in the clock test is the public RPC showing blocks late, not the chain running behind.

**Consequences:**

- A mint counts as "in the stage" once it reaches the sequencer after the real start second begins.
- Way B must time itself on real time (synced to Cloudflare), never on the public RPC's latest block.

The mainnet sequencer hasn't been measured. Do that with the mainnet probe before Milestone 8.

## Hooja stage 4 (mainnet, 2026-12-01 19:00:00 UTC)

| Block | Stamped | Hooja mints | Running total |
|---|---|---|---|
| 127567493 | 19:00:00 (first of the second) | 18 | 18 |
| 127567494 | 19:00:00 | 80 | 98 |
| 127567495 | 19:00:00 | 91 | 189 |
| 127567496 | 19:00:00 | 41 | 230 |
| 127567497–502 | 19:00:00 | 214 | 444 |

- The 12 blocks before (18:59:58–59) had no Hooja mint attempts at all, not even failed ones.
- In the first block, the 18 mints came from 18 different wallets. They sat at positions 44–73 of its 74 transactions; the sequencer orders transactions by arrival.

So the fastest bots reached the sequencer in roughly the first 100 ms after 19:00:00, without guessing early. Way B takes about 240 ms after OpenSea opens, so it would land around the third or fourth block, behind roughly 190–230 others.

Doing build-mint, signing and sending within ~100 ms of the opening is hard from Newark (build-mint alone took 144–222 ms). The likelier explanation is that those bots had OpenSea's signed mint before 19:00:00. The signature covers the stage's fixed parameters (including its start time), not the time it was asked for, so it can be fetched early and used at the opening.
