# Milestone 2: how OpenSea drops work on Robinhood Chain

Checked Dec 8, 2026 by reading Robinhood Chain mainnet directly (read-only RPC
calls). Example drop: **Companions by WFit**, contract
`0x9224ab1dac093a8062119457c94a6c439e595a4c` (confirmed: the contract's own
name is "Companions by WFit", symbol "Companions", 5,555 supply).
Re-run the check yourself with `npm run drop:inspect -- <contract> --network mainnet`.

## Short answers

| Question | Answer |
| --- | --- |
| Does it use SeaDrop? | **Yes, SeaDrop v1**, OpenSea's shared mint contract at `0x00005EA00Ac477B1030CE78506496e8C2dE24bf5` (same address as on other chains). The NFT contract is a small clone (EIP-1167) of a shared OpenSea implementation. |
| Who do buyers call? | **SeaDrop, not the NFT contract.** The NFT contract address is the first argument. |
| Which mint function? | **Every one of the 4,212 mint transactions used `mintSigned`.** Nobody used `mintPublic`. |
| How is the start time enforced? | SeaDrop refuses a mint if the block's timestamp is before the stage's `startTime`. Timestamps are whole seconds from the sequencer's clock. |
| What did it cost on-chain? | **0 ETH.** Every mint in every stage had price 0 and sent no ETH. Buyers paid only gas. |
| Can one wallet pay and another receive? | **Not for us.** Only payers the creator approved may do that, and the one approved payer is an OpenSea contract (used for 50 mints). Our mints must go to the Lit wallet, then be transferred to the user's main wallet. |

## What a "signed mint" means

For each stage, OpenSea's server signs a permission slip for one wallet: "this
wallet may mint up to N in stage S, at price P, between these times". The
buyer's transaction carries that signature. SeaDrop checks it came from the
drop's approved signer (one OpenSea address for this drop) and that the slip
hasn't been used.

So **to mint, our Lit wallet first needs OpenSea's signature for that wallet**.
The official way is OpenSea's API, `POST /api/v2/drops/{slug}/mint` with
`minter` = the Lit wallet, which returns ready-to-sign transaction data. The
fastest bots in this drop already had their signatures before the stage
opened, because their mints landed in the first blocks.

## Timeline of the Companions drop (Nov 17, 2026, UTC)

| Stage | Window | Who | Minted | Max per wallet |
| --- | --- | --- | --- | --- |
| 1 | 17:00 to 17:30 | creator | 4 | 4 |
| 2 | 17:30 to 18:00 | creator | 160 | 164 |
| 3 | 18:00 to 20:00 | eligible wallets | 4,611 in 3,430 transactions | 1 |
| 4 | 20:00 to 22:00 | eligible wallets | 780 in 780 transactions | 1 |
| Public | 22:00 to 00:00 | anyone | 0 (sold out before it opened) | 1 |

Every stage, including the last, required a signed mint.

## How fast it went

- **Stage 4 sold its last 780 NFTs in 7 blocks, all stamped 20:00:00**, so in
  well under one second. The first block stamped 20:00:00 had no mints; mints
  started in the second one.
- Stage 3 opened the same way: the first block stamped 18:00:00 had no mints,
  then 90, 87, 47… in the next blocks.
- Blocks at 19:59:59 held almost no mint attempts. Sending early makes the
  mint revert, so the fast bots aimed for the first moment the clock read
  20:00:00.
- **Late transactions failed but still cost money.** In the block right after
  the sell-out, 126 mint transactions all failed. A failed mint used about
  39,000 gas (about 0.0000009 ETH at the time) **and used up the wallet's nonce**.
- Gas price didn't matter: the first successful mint used a tip of 0.

## What this changes in our plan

1. **The guard's rules need to describe SeaDrop:**
   - the transaction goes to the SeaDrop address, and its first argument is
     the approved NFT contract;
   - the allowed functions are `mintSigned` (and `mintPublic` for public
     stages);
   - `minterIfNotPayer` must be empty, so the NFT goes to the Lit wallet;
   - the fee recipient must be in the drop's allowed list;
   - ETH sent = quantity × the signed price, at or below what the user approved;
   - a second kind of transaction is needed: **transfer the minted NFT from the
     Lit wallet to the user's main wallet**, allowed only to that wallet.
2. **The OpenSea signature decides whether pre-signing is possible.** If the
   API gives us the signed mint data before the stage opens, we pre-sign with
   Lit as planned. If it only answers once the stage is open, Lit's ~2 s signing
   time is far too slow for a drop that sells out in under a second. This is
   the most important thing to test next.
3. **Timing:** a mint sent before the start second fails and burns the nonce,
   which also kills any other transaction pre-signed for that nonce. One idea
   for Milestone 6: pre-sign a short "ladder" of the same mint with nonces
   N, N+1, N+2, so one early failure doesn't knock us out. SeaDrop's per-wallet
   limit stops extra copies from buying more.
4. **USDG:** this drop was ETH-based (and free). Robinhood Chain collections
   are said to default to USDG pricing; we need a paid USDG drop to see how
   that works before allowing any token approvals.

## Still open

- Does OpenSea's API return `mintSigned` data before a stage opens, and for a
  brand-new wallet (the Lit wallet) that isn't on any list?
- Which stages a normal user is eligible for, and how OpenSea decides.
- How paid drops (ETH and USDG) look on-chain.
- We had heard that Companions minted at 0.016 ETH, but on-chain every mint was
  free. That may be the price on the resale market, or a different drop.
