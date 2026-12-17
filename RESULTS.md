# Results: automatic mints on testnet

Robinhood Chain testnet (46630), OpenSea's real SeaDrop contract, our own test
drop's WL stage. The whole flow: drop added and limited in Telegram, approved in
the user's own wallet, then minted by the bot through the mint guard in Lit.

| Run | Date (UTC) | NFTs | Mint data ready | Signed | Sent | Landed in | Earlier blocks in that second | Clock accuracy | Gas (ETH, rounded) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 2026-12-16 | 1 | +50 ms | +61 ms | +63 ms | the opening second | 0 | ±7 ms | 0.0000016 |
| 2 | 2026-12-16 | 1 | +50 ms | +60 ms | +61 ms | the opening second | 1 | ±3 ms | 0.0000013 |
| 3 | 2026-12-16 | 1 | +50 ms | +59 ms | +61 ms | the opening second | 0 | ±4 ms | 0.0000013 |

Times are after the stage's opening second, in real time as the guard measured it.
Other finished attempts, not in the table: 0.

**What this doesn't show:** on mainnet the guard gets the mint data from OpenSea
at the opening, which took about 150 to 220 ms in our tests
(`docs/way-b-timing.md`). Here it has it already, so real mints will be sent
later than these numbers. There was also no competition for this drop.
