# Security

> **Testnet only. Unaudited. Not for real funds.** No independent security review has been done.
> Use Mint Guard only with a throwaway wallet that has never held anything of value.

This page says what Mint Guard is designed to protect, what a hacked server or a stolen key can and
can't do, and the problems we already know about.

Report a vulnerability privately to **salamiademola73@gmail.com**. Please don't open a public issue
for security problems.

---

## The core idea

A mint bot needs your wallet's private key. Most bots simply keep it. Mint Guard keeps it only as a
**double-locked blob** that one exact piece of code, the *mint guard*, can open inside
[Lit Protocol](https://developer.litprotocol.com)'s TEE (a sealed enclave).

- **Inner lock: the guard's exact code.** Your key is encrypted on your own computer to a key that Lit
  derives from the guard's code. Change one byte of the code and that key changes.
- **Outer lock: our Lit account.** Lit opens it only for code registered in our account's group.
- **Your signature.** The guard mints only a drop that your own wallet signed an approval for: that
  NFT contract, quantity, highest price and time window.
- **One kind of transaction.** The guard can sign only a mint on OpenSea's SeaDrop contract, with the
  NFT going to your own wallet. It has no code that signs a transfer, a token approval or a message.
- **A spending ceiling per run** and gas limits, fixed in the guard's code.

The guard never returns or logs the key. The full rules are at the top of
[`lit-actions/mint-guard-v2.js`](lit-actions/mint-guard-v2.js), and the design is in
[`docs/milestone-3-design.md`](docs/milestone-3-design.md).

## Who is trusted for what

| Part | Trusted for |
| --- | --- |
| The published guard code | Following its rules. It does see the key in memory while it runs. |
| Lit Protocol's TEE and key service | Running exactly that code, and keeping its keys secret |
| Your own computer | Encrypting your key, and signing approvals in your wallet |
| The bot, and the computer it runs on | Giving you your own guard's real details at setup, and availability. **Not** trusted with your key. |
| Robinhood Chain's public RPC | Telling the guard the truth about your balance, transaction count and mints so far |

## If something is stolen or hacked

| What the attacker gets | They can | They can't |
| --- | --- | --- |
| **The whole computer or server the bot runs on** | Pretend to be the bot, read its database (Telegram IDs, wallet addresses, drops), start or block mints you approved, show a false approval page, hand out fake guard details to someone setting up, and spend its Lit credit | Read your key, or sign anything you didn't approve |
| **The Lit usage key only** | Run the actions in its group, and spend Lit credit | Run other code, or mint without your key blob and your approval |
| **The Telegram bot token only** | Pretend to be the bot (including sending fake links or fake guard details) and read new messages sent to it | Open a key, or run a guard |
| **The key blob only** | Nothing by itself | Open it |
| **The Lit account (master) key** | Register their own code, which can open the **outer** lock, and stop guards from working | Open the inner lock, so not read your key |
| **Your own computer while you encrypt the key** | Take the key. Nothing here can prevent that. | |

After a theft: cancel the Lit usage key, get a new bot token from BotFather, and start again on a clean
machine. If your own computer was involved, move your funds to a new wallet.

Read what your **wallet** shows before you sign an approval, not only what the page shows.

---

## Known problems and limits

1. **A malicious NFT contract can get around the quantity limit.** The guard asks the approved NFT
   contract how many NFTs you have already minted. A contract that always answers "none" lets one approval be
   used again and again until it expires. Each run stays within the approved price and the ceiling, but
   together they could spend the wallet's whole balance. It takes two things: an approval you signed for
   that contract, and an attacker who can run your guard, such as someone who hacked the server.
   **Not fixed in v2.** It needs a new guard version before any mainnet use.
2. **The ceiling is per run, not a total.** Several approved drops can each spend up to it.
3. **Setup is the weak moment.** If the bot gave you details of a *fake* guard, you would encrypt your key
   to the attacker. `npm run guard:verify` checks a guard's details against the published code. Do that
   before encrypting anything.
4. **If Lit's TEE or key service is broken, the key is exposed.** Everything here rests on it.
5. **An approval can't be taken back on the guard's side.** `/cancel` makes our bot forget it, but a stolen
   copy works until it expires. Moving the ETH out of the wallet stops it.
6. **A failed mint still costs gas**, at most 0.0003 ETH a time.
7. **Nothing has run on mainnet.** The mainnet path, where the guard asks OpenSea for the mint, has been
   tested only against stand-ins.
8. **The server setup has never run on a real server.** `server/` was rehearsed on a Mac with stand-ins.
9. **Availability** depends on Lit, Telegram, Robinhood Chain and the computer running the bot. A mint
   can be missed, and nothing here promises that a mint will succeed.

## What has been tested

- Automated tests run the real guard code against a fake Lit, OpenSea and chain (`npm test`).
- On testnet, the real v2 guard refused all 20 bad requests we sent it: wrong signer, edited approvals,
  over the ceiling, tampered or swapped key blobs, and attempts to withdraw or sign a message.
- Three automatic mints on testnet: see [`RESULTS.md`](RESULTS.md).

These are our own tests. They don't replace an independent review.

## What is kept, and where

On the computer running the bot, in folders that are never committed:

- `.env`: the bot's token, the allowlist and the API keys.
- `data/`: Telegram IDs, wallet addresses, drops, approvals and mint results.
- `guards/`: each guard's code and its double-locked key blob.

No private key belongs in any of them, with one exception: a throwaway **testnet** key used by the test
scripts, in `.env`. The bot answers only Telegram accounts on its allowlist, deletes messages that look
like a private key or seed phrase, and never logs message text, IDs or tokens.
