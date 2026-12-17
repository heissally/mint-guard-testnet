# What each file is

Paths are from the top of the repo. Commands are for the author, and for anyone with written
permission to run Mint Guard (see `LICENSE`).

| Path | What it is |
| --- | --- |
| `lit-actions/probe.js` | The Milestone 1 Lit Action: signs only a 0 ETH send-to-self |
| `test/probe.test.mjs` | Runs the real action file with a fake Lit |
| `scripts/check-chain.mjs` | Read-only chain and wallet check (`npm run chain`) |
| `scripts/cid.mjs` | Prints an action's CID (`npm run cid`) |
| `scripts/probe-sign.mjs` | Asks Lit to sign, saves the result, sends nothing (`npm run probe:sign`) |
| `scripts/send-raw.mjs` | Sends an already-signed transaction (`npm run probe:send`) |
| `scripts/inspect-drop.mjs` | Read-only report of how an OpenSea drop is set up and minted (`npm run drop:inspect`) |
| `src/seadrop.mjs` | OpenSea SeaDrop address and the parts of its interface we read |
| `docs/lit-findings.md` | What the Lit docs say, in short |
| `docs/robinhood-chain.md` | Robinhood Chain facts |
| `docs/milestone-2-drops.md` | How drops on Robinhood Chain actually mint |
| `docs/drop-races.md` | Which stages actually raced on 11 recent drops |
| `docs/way-b-timing.md` | Speed, clock and landing measurements |
| `src/opensea.mjs` | Small helper for OpenSea's official API |
| `scripts/opensea-key.mjs`, `src/opensea-key.mjs` | The OpenSea API key in `.env`, never printed: save a full key from a hidden prompt after a read-only check (`npm run opensea:save-key`), check the saved one, its expiry and that it reads a real drop (`npm run opensea:check-key`), or get a free 7-day key (`npm run opensea:key`) |
| `scripts/opensea-drops.mjs`, `scripts/opensea-drop.mjs` | Read-only drop lists and one drop's details (`npm run opensea:drops`, `npm run opensea:drop`) |
| `lit-actions/speedtest.js`, `scripts/speedtest.mjs` | How fast each step is from inside Lit (`npm run speedtest`) |
| `lit-actions/clocktest.js`, `scripts/clocktest.mjs` | Lit, OpenSea and chain clocks against real time (`npm run clocktest`) |
| `lit-actions/landingtest.js`, `scripts/landingtest.mjs`, `src/landing.mjs` | Testnet only: which second a transaction lands in (`npm run landingtest`) |
| `scripts/lit-add-action.mjs` | Adds an action's CID to a Lit group through the API, asking for the account key at a hidden prompt (`npm run lit:add-action`) |
| `docs/milestone-3-design.md` | How the mint guard works: approvals, replay limits, versions, the Way B run |
| `lit-actions/mint-guard-v1.js` | The first mint guard template (Milestone 3), replaced by v2 and frozen as it was |
| `src/guard.mjs` | Builds a user's guard from the template, and signs owner approvals |
| `test/mint-guard.test.mjs` | Runs the real guard with a fake Lit, OpenSea, chain and clock |
| `scripts/testnet-owner.mjs`, `src/testnet-owner.mjs` | Testnet-only test owner wallet (`npm run testnet:owner`) |
| `scripts/guard-build.mjs`, `scripts/guard-address.mjs`, `scripts/guard-fund.mjs` | Build a guard, ask Lit for its wallet address, fund it on testnet (`npm run guard:build`, `guard:address`, `guard:fund`) |
| `contracts/TestDrop.sol`, `src/testdrop.mjs`, `scripts/testdrop-deploy.mjs` | Testnet-only test NFT that works with OpenSea's real SeaDrop (`npm run testdrop:deploy`) |
| `scripts/guard-refusals.mjs` | Testnet: sends the real guard 13 bad requests and checks each is refused (`npm run guard:refusals`) |
| `scripts/guard-rehearse.mjs`, `scripts/guard-deliver.mjs`, `scripts/guard-withdraw.mjs` | Testnet: Way B rehearsal at an exact opening, then deliver the NFT and withdraw the ETH to the owner |
| `src/keywrap.mjs`, `test/keywrap.test.mjs` | Option D inner layer: encrypts a wallet key so only one guard's exact code can open it |
| `lit-actions/cryptoprobe.js`, `scripts/cryptoprobe.mjs` | Option D probe in Lit: both encryption layers, using a throwaway key, plus key-operation limits (`npm run probe:crypto`) |
| `lit-actions/mint-guard-v2.js`, `src/guard-v2.mjs`, `test/mint-guard-v2.test.mjs` | Mint guard v2 (option D): mints from the user's own WL wallet, key kept as a double-locked blob |
| `tools/encrypt-key.html` (built from `tools/encrypt-key.template.html` by `npm run page:build`), `test/encrypt-page.test.mjs` | Local, offline page where a user encrypts their WL wallet key for their guard. Only the encrypted blob leaves it. |
| `scripts/guard2-build.mjs`, `scripts/guard2-address.mjs`, `scripts/guard2-key.mjs`, `src/guard-v2-files.mjs` | Testnet v2 guard: build, ask for its details, then set up its key blob (`npm run guard2:build`, `guard2:address`, `guard2:key`). With `-- --owner <address>` they work for a wallet whose key we never have: `guard2:key` then asks for the encrypted text from the encryption page. |
| `scripts/guard-verify.mjs` | Setup trust: checks a guard's details against the published code by running it in Lit (`npm run guard:verify -- <details file>`). Run it before encrypting any key. |
| `scripts/guard2-fund.mjs` | Testnet only: the test owner sends a little testnet ETH (at most 0.005) to a WL wallet whose v2 guard is set up, after you type yes (`npm run guard2:fund -- --owner <address>`) |
| `scripts/guard2-refusals.mjs` | Step 12, testnet only: sends the real v2 guard 20 bad requests (wrong signer, over the ceiling, tampered or swapped key blobs, withdraw/deliver/sign-a-message) and checks it refuses each and the WL wallet is untouched (`npm run guard2:refusals`) |
| `scripts/guard2-rehearse.mjs` | Step 13, testnet only: the v2 guard mints from the test owner's own wallet on the test drop at a stage opening, then checks on chain that the transaction came from that wallet and the NFT is in it (`npm run guard2:rehearse`) |
| `scripts/telegram-token.mjs`, `src/telegram.mjs`, `src/env-file.mjs`, `src/prompt.mjs` | Milestone 4: saves the Telegram bot token in `.env` from a hidden prompt, after checking it with Telegram's official `getMe` (`npm run telegram:token`). The token is never printed. |
| `scripts/telegram-allow.mjs`, `src/allowlist.mjs` | Milestone 4: adds a Telegram account to the bot's allowlist (`ALLOWED_TELEGRAM_IDS` in `.env`, never in the repo). Only an account that sends the bot a one-time code shown in your terminal can be added (`npm run telegram:allow`). |
| `scripts/bot-link.mjs`, `src/users.mjs` | Milestone 4: links an allowed Telegram account to its WL wallet and verified v2 guard, in `data/users.json` (git-ignored, public details only) (`npm run bot:link -- <guard details file>`) |
| `scripts/bot.mjs`, `src/bot.mjs` | Milestone 4: the Telegram bot, testnet only (`npm run bot`). Answers only allowlisted accounts in private chats (`/wallet`, `/balance`, `/help`); everyone else gets no reply. Uses only the token, the allowlist, the RPC URL and the OpenSea key from `.env` (it warns a day before that key expires), refuses to start if a private key is in its environment, and deletes any message that looks like a private key or seed phrase. |
| `src/drop-commands.mjs`, `src/drop-reader.mjs`, `src/drops.mjs` | Milestone 5: the bot's `/adddrop`, `/limits`, `/confirm`, `/drops` and `/cancel`. Reads a drop from the chain, checks the user's limits against the stage and the guard's spending ceiling, and stores it in `data/drops.db` (SQLite built into Node, git-ignored). A confirmed drop still needs the WL wallet's own signature. |
| `tools/approve.html`, `src/approval-server.mjs` | Milestone 5: the approval page, where the WL wallet signs a confirmed drop's limits in MetaMask. The bot serves it on 127.0.0.1 only (on a server, Caddy puts it behind HTTPS), with a one-time link (`/confirm` or `/approve`) that takes one signature and expires after 10 minutes. The page refuses any chain but Robinhood testnet and any account but the WL wallet; the bot saves a signature only if it passes the same check the guard makes. |
| `src/minter.mjs`, `src/mint-io.mjs` | Milestone 6: mints an approved drop by itself. It reminds you, starts one guard run about 50 s before the stage opens and reports the result. A drop is never started twice and never retried; if the stage opened without a run, it asks you (`/mint`); if an answer is lost, the chain decides |
| `scripts/mint-results.mjs` | Milestone 6: writes `RESULTS.md` (timings only: no addresses, exact times or transaction links) from the bot's finished mints (`npm run mint:results`) |
| `scripts/drop-check.mjs` | Milestone 5, testnet only: asks the real guard, in Lit, whether it accepts a drop's stored approval. It can't mint: the guard gets a deliberately unusable mint, which it must refuse (`npm run drop:check -- <drop number>`) |
| `scripts/testdrop-stage.mjs` | Milestone 5, testnet only: announces a WL stage for the test drop in a file and signs it for the linked wallets, standing in for OpenSea, because WL stages aren't stored on chain (`npm run testdrop:stage`). The test owner's key stays on your computer; the bot gets only the signatures |
| `scripts/server.mjs`, `server/`, `src/server-link.mjs`, `src/settings.mjs`, `src/quiet.mjs` | Milestone 7: sets up and runs the bot's server over ssh (`npm run server -- <command>`): HTTPS, firewall, encrypted secrets, restart after a crash, and only one running copy. See `docs/hosting.md` |
