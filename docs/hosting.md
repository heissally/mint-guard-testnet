# Hosting the bot (Milestone 7, testnet)

**Not live.** This was written and rehearsed on a Mac with stand-ins for the server. It has never run on a
real server, so treat it as a design. Today the bot runs on the author's own computer (`npm run bot`).

## How it runs

- A Debian 13 server. systemd starts the bot, and starts it again after a crash or a reboot.
- The bot listens on 127.0.0.1 only. Caddy is the only thing facing the internet: it serves the
  approval page over HTTPS, and passes on three paths (`/approve` and its two calls).
- Everything is done from your own computer with `npm run server -- <command>` (`scripts/server.mjs`).
- **Only one copy of the bot may run.** `move` switches off the copy on your computer, and a bot
  that finds another one reading its messages stops itself.
- Where the server is doesn't change the mint speed: the guard waits and sends from inside Lit.

## What the server holds

| On the server | Never on the server |
| --- | --- |
| Telegram bot token, allowlist, RPC address, a Lit usage key of its own (encrypted) | Any wallet's private key |
| The guards, with their double-locked key blobs | The Lit account key |
| The drops database | The test owner's key, the OpenSea key, `.env`, access to GitHub |

The secrets are encrypted with a key that only the server's root can read, and decrypted into memory
for the bot alone. That protects a stray copy of a file. It does **not** protect against someone with
full control of the server, or the hosting company.

**If the server is hacked,** the attacker can't read a wallet key. They can pretend to be the bot,
stop mints or start approved ones, spend the Lit credit of the server's key, and show a false approval
page. Read what your wallet shows before signing. The guard's fixed ceiling still applies.
Then: cancel the server's Lit key, get a new bot token from BotFather, and start on a new server.
