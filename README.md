# Mint Guard

> [!WARNING]
> **Testnet only. Unaudited. Not for real funds.**
> Mint Guard is an experiment on Robinhood Chain **testnet**. Nobody independent has reviewed its
> security, and it has [known problems](SECURITY.md#known-problems-and-limits). Never give it the key of a
> wallet that holds, or ever held, anything of value.

**A Telegram NFT mint bot that never gets to see your private key.**

Allowlist spots belong to *your* wallet, so a mint bot needs that wallet's key to use them. Most bots
ask you to hand it over. Mint Guard encrypts it on your own computer, so that only one fixed piece of
code can open it, inside [Lit Protocol](https://developer.litprotocol.com)'s sealed enclave. That code
signs only the mint you approved.

**Status:** working on testnet, run from the author's own computer. There is no public bot to try.
**License:** [source-available, all rights reserved](LICENSE).
**Security:** [SECURITY.md](SECURITY.md).

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant Y as You (your wallet)
    participant B as Telegram bot
    participant G as Mint guard (inside Lit)
    participant C as Robinhood Chain testnet

    Note over Y,G: Once: you encrypt your key for your guard, offline
    Y->>B: add a drop and set your limits
    Y->>B: sign the approval in your own wallet
    B->>G: about 50 s before the stage opens: approval + locked key
    G->>G: check every rule, open the key, wait for the exact second
    G->>C: sign and send the mint
    C-->>Y: the NFT lands in your own wallet
    B-->>Y: the result, in Telegram
```

1. **Your key is double-locked.** The inner lock opens only for your guard's exact code. The outer lock
   opens only through our Lit account. The bot stores the locked blob and can't open it.
2. **You approve each drop** by signing its limits in your own wallet: contract, quantity, highest
   price and time window.
3. **The guard checks everything before it signs.** It can sign only a SeaDrop mint to your own wallet,
   under a spending ceiling fixed in its code. It can't transfer, approve tokens or sign messages.
4. **It mints in the opening second**, then the bot tells you what happened.

Every place where Lit does the security work is marked in the code with a `// LIT:` comment. Start with
[`lit-actions/mint-guard-v2.js`](lit-actions/mint-guard-v2.js).

## Results

Three automatic mints on testnet. Each was sent about 60 ms after the stage opened and landed in the
opening second. There was no competition, and the mint data was ready in advance. Real drops would be
slower: see [`RESULTS.md`](RESULTS.md).

Mint Guard aims to be **safer** than handing over a key. It doesn't promise to be faster than other
bots, or that a mint will succeed.

## What works, and what doesn't yet

| | |
| --- | --- |
| Adding, limiting, approving and automatically minting a drop, from Telegram | Works on testnet |
| The guard refusing bad requests | 20 out of 20 refused on testnet |
| Running on a server | Written and rehearsed, never run on a real server |
| Mainnet, real OpenSea drops | **Not supported.** It needs a fix to a known problem, a security review, and OpenSea's permission for automated minting |

The bot works on testnet only. A few research scripts read public mainnet data, and some early test tools
accept `--network mainnet`. Don't use those with real funds.

## Guard fingerprints

A Lit Action is identified by its CID, a fingerprint of its exact code. These are the published templates.
Each user's guard is the template plus two lines holding that user's settings, so every guard has its
own CID.

| Template | CID | SHA-256 |
| --- | --- | --- |
| [`mint-guard-v2.js`](lit-actions/mint-guard-v2.js) (current) | `QmPEjmEjLVMcMrxv4uYdcpjCYCKPiXVeX7AUc47hRUtkBx` | `c7756b2418c3e4279de235a7945dfb8585ef4fd9be25ac1afc26e6e001d2039c` |
| [`mint-guard-v1.js`](lit-actions/mint-guard-v1.js) (replaced) | `QmTeehFVRnme1mX4qUB6cKnGCdZu3KGBiNtQUmzvjxC4eP` | `6e00293965f1cfe77b14e85df6bf33236262c5692408adb1e4dbd07bdcced030` |

Check one yourself with `npm run cid -- lit-actions/mint-guard-v2.js`.

## Find your way around

- [`SECURITY.md`](SECURITY.md): what is protected, what isn't, and the known problems
- [`docs/milestone-3-design.md`](docs/milestone-3-design.md): the guard's design
- [`docs/way-b-timing.md`](docs/way-b-timing.md) and [`docs/drop-races.md`](docs/drop-races.md): speed measurements, and how real drops sell out
- [`docs/files.md`](docs/files.md): every file and command

## Running it

Running Mint Guard needs my written permission (see [LICENSE](LICENSE)). It runs on your own computer,
with Node.js 22.13 or later, a Lit usage key and a Telegram bot of your own:

1. `npm install`, then `npm test`
2. Copy `.env.example` to `.env`. Never commit `.env` or share what's in it.
3. Set up a testnet guard and link it ([`docs/files.md`](docs/files.md) lists the commands)
4. `npm run bot`

## License and contact

Source-available, all rights reserved. You may read the code and check the fingerprints above. Anything
else, including running your own copy, needs written permission. See [LICENSE](LICENSE).

Contact: GitHub [@heissally](https://github.com/heissally) or salamiademola73@gmail.com. Please report
security problems by email, not in a public issue.

Mint Guard isn't an official product of Robinhood, OpenSea, Telegram or Lit Protocol.
