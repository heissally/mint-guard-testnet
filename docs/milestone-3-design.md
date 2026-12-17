# Milestone 3 design: the Way B mint guard

Status: **redesigned 2026-12-15 (option D, below)**. The guard now mints from the user's own WL wallet. The v1 sections after the redesign describe the first version (a separate guard wallet): its checks, timing and replay rules carry over, and its wallet, deliver and withdraw parts are replaced. v1 passed every testnet step (results at the end).

## Redesign (2026-12-15): mint from the user's own WL wallet (option D)

**Why.** Feedback from an experienced minter: allowlist spots belong to the wallet that earned them (by holding NFTs or community activity), and users can't swap in a bot wallet. A SeaDrop signed mint sends the NFT to the payer unless the payer is on the drop's allowed list, so only the WL wallet itself can use its spot. Good projects sell out in their WL stages, which matches our own drop research: every real race was a WL stage. So the guard must sign mints **from the user's own WL wallet**. That means the user hands over that wallet's key, as with every WL bot. The job is to make that as safe as possible.

**Two layers of encryption.** The user's key is stored only as a double-locked blob:

1. **Inner layer, tied to the exact guard code.** The key is encrypted to the guard's own action key (`getLitActionPrivateKey`, derived from the guard's CID). Only that exact code can open it; a changed or new CID gets a different key and can't. Planned scheme (the probe confirms it works in Lit): secp256k1 ECDH with a one-time key, HKDF-SHA256, then AES-256-GCM. The associated data names the chain and the owner wallet, so a blob for one wallet can't be passed off as another's.
2. **Outer layer, tied to our Lit account.** The inner blob is wrapped with `Lit.Actions.Encrypt` using a vault PKP. Lit only lets an action call `Decrypt` with that PKP if the action's CID and the PKP are in the same group of **our** account. So other Lit accounts running the same guard code can't open it, and we can revoke it by removing the guard's CID or the PKP from the group.

To use the key, the guard opens the outer layer (`Decrypt` with the PKP), then the inner one (its own action key). **Each layer covers the other's weakness.** With only the outer layer, whoever holds our account key could add new code to the group that decrypts every user's key. With only the inner layer, anyone running the guard code could open a leaked blob, and it could never be revoked. Together, decrypting needs **this exact guard code AND our account's group**. Even then, the guard only uses the key for mints the user signed for.

**What the user trusts.** The guard's code (fixed by its CID, published, reviewable), Lit's TEE and key system, and that nothing happens without their own signature. **Not** us, our server, our staff or our database. Compared with a service that simply holds the key: a breach of our server, our database or our Lit usage key gives an attacker no way to move the user's funds.

### The rules (fixed in the code, so part of the CID)

1. **Mint only, to SeaDrop only.** The only thing the guard ever signs with the user's key is a type-2 transaction to OpenSea's SeaDrop (`mintPublic`, `mintSigned` or `mintAllowList`) that passes every v1 check: approved NFT contract, quantity, price cap, NFT to the user's own wallet, exact re-encoding, fee cap and gas limit.
2. **Never messages or typed data.** No `personal_sign`, no EIP-712, no permits, no Seaport orders, no transfers, no token approvals. These have no code path; only the mint path calls the signer.
3. **No deliver, no withdraw.** WL mints land directly in the user's wallet, and the user's ETH stays there. Those operations are removed.
4. **Approvals signed by the user's own wallet.** Each drop needs an EIP-712 `MintApproval` signed in the user's wallet app (for example days before the drop). The signer must be the manifest's owner wallet, and the decrypted key's address must equal that same wallet. The guard never signs approvals itself.
5. **A spending ceiling.** The manifest gets `maxSpendWei`, the most one mint run may spend on NFTs, chosen by the user when the guard is built. It's part of the code, so changing it means a new guard version. This also caps what one run can spend on a fake drop, even one the user was tricked into approving. It is a limit per run, not in total (see the correction under Replay).
6. **The plain key never leaves the guard.** It's never returned, logged or sent anywhere, and any error after decryption returns fixed text. The only output that comes from the key is the wallet address (from `check`).
7. **The plain key never reaches Telegram or our server.** The user encrypts it with a **local, published encryption page**: a single static HTML file in this repo that the user opens from their own computer. It makes no network requests. It shows the wallet address of the pasted key, so the user can confirm it's their WL wallet. Its only output is the inner blob. The server wraps that blob with the outer layer (guard op `wrap`), then **deletes the inner blob** and keeps only the double-locked one. Our standing rule holds: never paste a key into a chat.

### Operations

| Op | What it does |
|---|---|
| `address` | Returns the guard's **public encryption key** (the encryption page needs it), plus the owner and chain |
| `wrap` | Takes the inner blob and returns it wrapped with the outer (PKP) layer. It never opens the inner blob. |
| `check` | Opens both layers and returns only the wallet address, so the user can see it matches their WL wallet |
| `mint` | As v1, from the user's wallet; also enforces the spending ceiling |

### Setup trust: is the guard the user encrypts to genuine?

The inner layer only protects the key if the encryption key the user encrypts to really belongs to the published guard code. The encryption page checks that the guard id matches its key, which catches typos and half-edited details. But it can't tell a genuine guard from a **completely fake one** (an attacker's own key with a matching id). If the bot, or someone who took over our server, handed out fake details, the user's key would be encrypted to the attacker, and the server would receive a blob the attacker can open. This is the one moment in option D where the user has to trust what we send them.

It can be checked without trusting us, because Lit derives an action's key from its code alone, the same in every Lit account (crypto probe and Lit docs: "identical source produces the same key across accounts"):

1. Rebuild the guard's code from the published template plus the settings the page shows (chain, wallet, ceiling, vault). That gives the guard's CID.
2. Run its `address` op with **your own** Lit account and usage key, after adding that CID to one of your own groups.
3. If the encryption key matches the one the bot gave, the guard is genuine.

Plan: a `guard:verify` script that does steps 1–3 for anyone with a Lit account, plus a published list of guard ids, so careful users and outside reviewers can check that the bot hands out only genuine guards. Until then, setup needs the same trust as handing a key to any bot, and only at setup: after setup, nothing we control can open the blob.

The page also shows the spending ceiling and the vault, so the user can see the settings they're agreeing to.

### Guard versions and WL spots

The minting wallet is now always the user's own WL wallet, so **a guard update can't cost a WL spot**. A new version has a new CID, and so a new inner key. The user re-encrypts their key for it with the encryption page, which takes about a minute. After that, the old CID is removed from the group, and its blobs can no longer be opened by anything we run. Each template file is still frozen once used: v2 is a new file, and `mint-guard-v1.js` stays exactly as tested.

### What carries over from v1, and what doesn't

- **Carries over unchanged:** the Cloudflare time sync, never early, the single OpenSea call, the mint checks, the replay rule (`getMintStats` and the nonce read at one block), "nothing pending", the warm-up, the per-route sends and the timings. If the user sends a transaction from their wallet app at the opening, one of the two fails; the guard already refuses when something is pending.
- **Dropped:** the guard's own wallet, `guard:fund`, `deliver` and `withdraw`.

### Open questions for the crypto probe (step 8)

1. Is WebCrypto (`crypto.subtle`: HKDF, AES-GCM) available inside a Lit Action, so the inner layer can be opened there?
2. Do `Lit.Actions.Encrypt` and `Decrypt` with our PKP work inside an action, and can a blob wrapped in one run be opened in a later run?
3. Do `Encrypt` and `Decrypt` count toward the 10 key operations per run? (A mint needs about two: the action key and one `Decrypt`.)
4. How long does each layer take to open?

### Crypto probe results (step 8, real Lit, 2026-12-15)

Probe `cryptoprobe v1`, with a throwaway test wallet that was never funded:

| Question | Answer |
|---|---|
| WebCrypto (HKDF, AES-GCM) inside Lit? | **Yes**: the self-test passed. Lit runs ethers 5.7.2. |
| Both layers, one run | Wrap 31 ms, unwrap 2.3 ms. The inner layer opened in 47 ms, to the right wallet. A tampered blob and a blob claimed for another wallet were both refused. |
| Wrapped in one run, opened in a later run? | **Yes** (outer 4.7 ms; action key plus inner 52 ms) |
| Key-operation limit | `getLitActionPrivateKey`: 10 per run, then Lit refuses ("no more than 10 key operations per session"). **`Encrypt` and `Decrypt` did not count**: 14 of each succeeded in one run. |

What this means for v2:

- A mint run uses **one** key operation (the action key), plus one `Decrypt` that doesn't count against the limit.
- Opening both layers takes about 55 ms in Lit, so the guard does it **before** the opening (right after loading its key, while it waits). It's never in the race. If a run starts after the opening, the mint is about 55 ms later.
- Lit's ethers is 5.7.2, and the local tests use 5.8.0. v2's tests should keep to functions that are the same in both.

### The encryption page (step 10)

`tools/encrypt-key.html` is one self-contained file, built by `npm run page:build` from `tools/encrypt-key.template.html` with ethers 5.8.0 embedded (pinned by `package-lock.json`).

- **The page's security policy:** `default-src 'none'`, `connect-src 'none'`, no images, forms, frames or workers, and only its three scripts (pinned by hash). In a real browser it blocked requests to our own server, to an outside site and through an image.
- **Input checks:** it accepts the guard's own `address` answer, checks that the guard id matches its key, and shows the chain, wallet, ceiling and vault. It accepts only a raw private key (no seed phrases) and refuses a key for any other wallet.
- **Output:** an inner blob in exactly the `src/keywrap.mjs` format. It then clears the key field, and it stores nothing.
- **Tests** (`test/encrypt-page.test.mjs`): the committed page equals a fresh build; the policy is checked; the page's own code uses no network, storage or HTML-injection APIs; and its blobs open in the v2 guard through `wrap` and `check`. A blob made in a real browser with a throwaway key also opened in the v2 guard to the right wallet.

### New steps

8. **Crypto probe:** a throwaway test key, never funded, encrypted with both layers and opened inside Lit; plus the key-operation count.
9. Template `mint-guard-v2.js` and its tests. **Done**: 49 tests, and all 19 deliberate rule-breaks were caught.
10. The local encryption page, and tests that its blobs open in the guard. **Done** (below).
11. Testnet: build and register a v2 guard whose WL wallet is the test owner, then check it with `guard:verify` (setup trust). **Done** on 2026-12-15: verified GENUINE, and the guard opened both layers of the test owner's blob in real Lit (wrap 1.4 s, check 1.5 s per run). Scripts: `guard2:build`, `lit:add-action`, `guard2:address`, `guard:verify`, `guard2:key`; `guard2:key` refuses to run until `guard:verify` has passed for those exact details.
12. Live refusals for v2 (`npm run guard2:refusals`, 20 cases): wrong signer, wrong chain, edited or expired approval, more NFTs than approved, above the ceiling, a request naming its own PKP, another guard, another NFT contract, too high a price, NFT sent elsewhere, not SeaDrop, a tampered blob, a blob for a fake guard, a blob for another wallet, a blob holding an attacker's key, and withdraw, deliver and sign-a-message. Dress-rehearsed on a stand-in Lit, where an untouched request did pass every check (so each case is one change from a real mint). **Done** on real Lit on 2026-12-15: all 20 refused for the expected reason; the test owner's nonce and balance were unchanged. The tampered blob failed at the outer layer (Lit's vault refused it); the cases that reach the mint checks took about 2.5 to 3.3 s each (real-time sync plus opening the blob).
13. Testnet rehearsal: the test drop signs a WL mint for the test owner's wallet; the guard mints from it at the opening. Script: `npm run guard2:rehearse`. Dress-rehearsed on a stand-in Lit and a local stand-in RPC that caught the signed transaction instead of sending it: the guard opened the blob before the opening and signed 59 ms after it, a type-2 `mintSigned` from the WL wallet to SeaDrop for the approved drop, quantity 1, 0.0001 ETH, NFT to the payer. **Done** on real Lit and testnet on 2026-12-15: sent from the test owner's own wallet, NFT held by that wallet, about 144,000 gas, in the **first block of the opening second** (position 1). Real time synced to ±3 ms; blob opened in 44 ms before the opening; mint ready +50 ms, checked +55, signed +60, read back +61, sent +61/+62 ms. As in the v1 rehearsal, the public RPC's copy got in first (answered in 100 ms) and the direct sequencer's copy (257 ms) got "nonce too low".

**Sequencer vs RPC (two rehearsals now).** Both times the public RPC's copy won. Both routes stay: they carry the same signed transaction, so only one can ever land and the other is a harmless duplicate; sending both costs about 1 ms; and if one route is slow or down at an opening, the other still gets through. The mainnet probe measures both routes from Lit before Milestone 8; if the RPC wins there too, it can be sent first.

## In one paragraph

Each user gets their own mint guard: one shared template, plus a small fixed block naming the owner's main wallet and the chain. Lit derives the guard's wallet key from that exact code (`getLitActionPrivateKey`). The guard never exports the key; it only uses it inside one run. Anyone with a Lit account could run the same code, so the guard does nothing that moves money unless the **owner's own wallet signed an approval** for it.

For a drop, one Lit run starts shortly before the stage opens. It:

1. checks the approval;
2. pins real time with Cloudflare;
3. waits until just after the opening;
4. asks OpenSea for the mint **once**;
5. checks the answer against the approval;
6. signs and sends it to the sequencer itself.

## Facts this design rests on

| Fact | Source |
|---|---|
| The action's own key comes from its CID. Anyone who runs the same code gets the same key, so authorization must be inside the action. | Lit docs, Derived Actions (read 2026-12-15) |
| SeaDrop is at the same address with the same code on testnet and mainnet. | `eth_getCode` on both, 2026-12-15 |
| The NFT goes to the wallet that pays. Paying for someone else needs the creator's approval, which only OpenSea's own contract has. | docs/milestone-2-drops.md |
| `getMintStats(wallet)` on the NFT contract tells us how many that wallet already minted. | Read from Hooja on mainnet |
| A real allowlist mint used 153,000–157,000 gas. Base fee is ~0.02 gwei. | 3 Hooja stage 4 mints |
| Build-mint: one call per wallet per stage, never early. Block timestamps are real time. Lit's clock is within a few ms. | docs/way-b-timing.md |

## What changed from the first plan

1. **NFTs land in the guard wallet first, then go to the owner.** SeaDrop only mints to the payer, so the rule "the NFT recipient must be the owner's wallet" becomes:
   - the mint must go to the guard wallet itself (`minterIfNotPayer` empty);
   - NFTs can only *leave* the guard wallet to the owner's wallet.
   For allowlists, this means the user registers the **guard wallet's address**, not their main wallet.
2. **No pre-signed transaction ever leaves Lit.** Way B signs and sends inside the same run and returns only the transaction hash. So there's no unused signed mint lying around that needs cancelling.
3. **The server is no longer the broadcaster for mints.** The guard sends to the sequencer itself, so the sending address is fixed in the code. The server only starts the run and reads the result.

## The owner's approvals

The owner signs these in their own wallet, as standard typed data (EIP-712). MetaMask shows every field. In Milestone 5 the approval page does this. In Milestone 3 tests, a testnet-only key does it.

Domain: `{ name: "Mint Guard", version: "1", chainId }`, so a testnet approval can't be used on mainnet.

| Approval | Fields | Lets the guard |
|---|---|---|
| `MintApproval` | `guard`, `nftContract`, `dropSlug`, `quantity` (max NFTs in total), `maxPricePerNftWei`, `notBefore` (stage start, Unix seconds), `notAfter`, `id` | Mint from that one contract, in that time window, up to that many NFTs in total, at most that price each |
| `DeliverApproval` | `guard`, `nftContract`, `tokenIds` (1 to 8), `nonce`, `notAfter`, `id` | Send those NFTs to the owner's wallet, using that exact wallet nonce |
| `WithdrawApproval` | `guard`, `amountWei` (0 = everything minus gas), `nonce`, `notAfter`, `id` | Send ETH to the owner's wallet, using that exact wallet nonce |

- `guard` is the guard's own wallet address. That makes an approval useless for any other guard, including a new version of this one.
- `id` is a random number that shows up in logs; it does no checking.

## Replay: why an approval can't be used for more than it says

The guard has no storage of its own, so it can't remember that an approval was used. Instead, each approval is tied to something the **chain** keeps track of. Anyone holding an approval can run the guard with it. Normally that's only our server, since approvals never go on-chain. But even then, they get nothing beyond what the approval already allows.

**Deliveries and withdrawals are single-use, through the wallet's nonce.** The nonce is the wallet's transaction counter, and the chain accepts exactly one transaction per nonce.
- The owner signs these on the spot (not days ahead), so the script can put the wallet's current nonce into the approval.
- The guard refuses unless the wallet's nonce right now equals `approval.nonce`, and signs only with that nonce.
- Once one transaction with that nonce is on-chain, the approval can never be used again.
- They must also expire within 24 hours (`notAfter` at most now + 1 day), so an unused one doesn't linger.
- Even a replay could only move ETH or NFTs to the owner. The nonce rule stops a nuisance replay, such as emptying the guard wallet just before a drop.

**Mint approvals are capped by the chain's own count.** A mint approval is signed days before the drop, so it can't name a nonce. Instead:
- The guard reads, at **one block** B, both the wallet's nonce N and `getMintStats(guard)` on the NFT contract (how many this wallet has minted). It refuses unless `minted at B + this quantity ≤ approval.quantity`, and signs with nonce N.
- It also refuses if the wallet has any transaction still pending.
- Why that's enough: the mint can only be included if no other transaction from the guard landed after block B, because it uses nonce N. So the count read at B is still the true count when the mint lands.
  - Two runs at the same moment both use nonce N, so at most one of them lands.
  - A run after a mint has landed sees the higher count.
  - So, for an honest NFT contract, the total minted under one approval can never exceed `quantity`, and the ETH spent can never exceed `quantity × maxPricePerNftWei`.
  - **Correction (2026-12-17): this does not hold for a malicious NFT contract.** The count comes from the approved contract itself. One that always answers "0 minted" lets the same approval be used again and again until it expires. Each run still stays within the approval's price, quantity and the guard's ceiling, but the total can reach the wallet's balance. It takes someone who can run the guard (a hacked server, or a stolen Lit key plus the key blob) and an approval the owner signed for that contract. Confirmed with the v2 guard in a local test. It must be fixed in a new guard version before mainnet; see `SECURITY.md`.
- Mint approvals expire at `notAfter`, which the bot sets to the end of the stage.

**What a replay could still cost:** gas for a mint that fails. For example, a replayed run asks OpenSea after the stage sold out. That's at most 0.0003 ETH a time. Each try costs whoever runs it about $0.30 of Lit credit.

## The rules (all fixed in the code, so part of the CID)

| Rule | Stops |
|---|---|
| The chain is fixed per guard: testnet guards sign only for 46630, mainnet guards only for 4663 | Signing for another chain |
| Every operation needs a valid owner approval for this guard and this chain, not expired | Anyone else using the guard |
| Deliver and withdraw: the wallet's nonce must equal `approval.nonce`, nothing pending, `notAfter` at most 24 h ahead | Using one delivery or withdrawal approval twice |
| A mint run may start at most 10 minutes before `notBefore` | A run parked for hours |
| OpenSea is asked only once per run, and only after `notBefore` + 50 ms by Cloudflare-synced real time | Burning the one build-mint call by asking early |
| The mint goes to SeaDrop (fixed address), calls `mintPublic`, `mintSigned` or `mintAllowList` only, for the approved `nftContract`, with `minterIfNotPayer` empty | Calls to other contracts or functions; minting to someone else |
| Minted (at block B) + this quantity ≤ the approved quantity, signed with the nonce read at block B, nothing pending | Buying more than approved, even with replays or two runs at once |
| ETH sent ≤ quantity × `maxPricePerNftWei`. For signed and allowlist mints it must also equal the signed price × quantity. | Paying more than approved |
| Gas limit ≤ 300,000 and max fee ≤ 1 gwei (worst case 0.0003 ETH per transaction) | A transaction built to burn the wallet's ETH on gas |
| ETH can only go to the owner's wallet (withdraw) | Withdrawals to anyone else |
| NFTs can only go to the owner's wallet, and only tokens the guard owns (deliver) | NFTs sent to an attacker |
| Fail closed. The key is never returned or logged. After the key is loaded, errors return fixed text. | A guard that leaks or lets things through |

## Guard versions and allowlist spots

The guard's wallet address comes from its exact code, so any change to the template gives every user a **new** wallet address. Allowlist spots are registered to an address weeks ahead, so updates follow these rules:

1. **Each template version is its own file, frozen once used:** `lit-actions/mint-guard-v1.js`, later `mint-guard-v2.js`.
   - A version is frozen the first time one of its guard addresses is given out for a mainnet allowlist or receives mainnet ETH.
   - From then on that file is never edited.
   - Its SHA-256 is written into `src/guard.mjs`, and `npm test` fails if the file changes.
   - Until then (all of Milestone 3, testnet only), v1 may still change.
2. **The version is fixed per drop.** When a drop is added, the bot records which guard (version and address) its allowlist spot is on. The approval names that `guard`, and the run for that drop uses that exact code. A newer version never takes over a drop registered on an older one.
3. **Old versions stay runnable until their drops are done.** Their CIDs stay in the Lit group, and the bot keeps their code. A version is removed from the group only when:
   - no approved drop still uses it;
   - its wallet has been emptied (withdraw and deliver).
4. **New allowlist registrations use the newest version.** So a user can have two guard addresses for a while. The bot shows which drop uses which address and balance, and the user funds each one for its own drops.

**Important limit:** removing a version from *our* Lit group doesn't switch it off. Anyone can still run that exact code with their own Lit account, and it will still use the same wallet. What protects an old version is the same thing that protects the current one: it acts only on the owner's signed approvals.
- So an old version stays safe as long as its own checks are sound.
- If a serious bug is ever found in a version:
  - stop signing approvals for it;
  - move its ETH and NFTs to the owner with its own withdraw and deliver;
  - re-register its allowlist spots on the new address where the project allows it.

## A mint run, step by step (mainnet)

| When | What happens | Lit requests |
|---|---|---|
| T − 30 s | The server starts the run with the approval and the OpenSea API key | |
| | Check the request and the owner's signature | 0 |
| | Pin real time on Cloudflare's whole-second tick | up to 22 |
| | Load the key; its address must equal `approval.guard` | |
| | Read nonce, balance, base fee and `getMintStats` from the chain; refuse now if the balance is too low or the quantity is used up | 4 |
| | Wait until T + 50 ms (real time) | |
| T + 50 ms | Ask OpenSea's build-mint once, for the guard wallet | 1 |
| ~T + 250 ms | Check the answer against every rule, sign it, and send it to the sequencer and the public RPC at once | 2 |
| | Return the hash and the timings (no key, no signed transaction) | |

That's about 30 of Lit's 50 requests and about 32 s of run time, roughly $0.32 per drop. After the run, our script reads the receipt and reports which block the mint landed in and how many ms after the opening.

## Testnet

OpenSea doesn't run drops on Robinhood testnet. So:

- **The testnet guard takes the mint transaction from the request** instead of asking OpenSea. Every check after that is identical. A mainnet guard has no way to do this: the choice is fixed by the chain in its code, so it's a different CID.
- **A test drop:** we compile a small NFT contract that works with SeaDrop (`contracts/TestDrop.sol`), using the `solc` npm package. That's one new tool, used only to build the test contract. We deploy it on testnet with an allowlist (signed) stage starting a few minutes later.
- **A testnet-only key** is created by a script straight into `.env`; it's never printed and you never see it. It plays three roles in the rehearsal:
  - the test owner, signing approvals;
  - the test drop's creator;
  - the stand-in for OpenSea's signer.
  The scripts refuse to use it for mainnet.
- **Difference from mainnet:** the testnet rehearsal skips the ~150–220 ms OpenSea call. Everything else (timing, checks, signing, sending, SeaDrop enforcing the start time) is real.

## Files

| File | What |
|---|---|
| `lit-actions/mint-guard-v1.js` | The guard template, version 1. Frozen before mainnet use; later versions are new files. |
| `src/guard.mjs` | Builds a guard from the template and the owner's settings (sorted, fixed format, so anyone gets the same CID), plus the approval types |
| `test/mint-guard.test.mjs` | Runs the real template with a fake Lit, a fake OpenSea and a fake chain |
| `scripts/guard-*.mjs` | build, address, refusals, rehearse, deliver, withdraw (from step 3 on) |
| `contracts/TestDrop.sol`, `src/testdrop.mjs`, `scripts/testdrop-deploy.mjs` | Testnet test drop: a tiny NFT contract that works with the real SeaDrop, compiled with solc 0.8.39 |
| `guards/` (git-ignored) | Generated guards. They contain owner wallet addresses, which stay out of the public repo. |

## Steps (each ends with you running one thing)

1. **Read this design and OK it, or tell me what to change.**
2. I write the template and the tests. You run `npm test`.
3. You create the testnet-only owner key. The script prints only its address, which you fund from the faucet.
4. You build your testnet guard. It prints a CID and the guard's wallet address. You add the CID with `lit:add-action`, then fund the guard wallet.
5. **Deploy the test drop on testnet.** This moved before the live refusals: the guard reads `getMintStats` from the approved NFT contract before it looks at the mint itself, so the wrong-contract, price and recipient refusals need a real contract to get that far.
6. **Live refusals on testnet:** wrong contract, price over the cap, minting to someone else, a forged approval, an expired one, and a withdrawal to a stranger. Each one is refused with its reason.
7. **Way B rehearsal on testnet:** the guard mints at the exact opening. We see the block and how many ms after the start it landed. Then deliver the NFT and withdraw the leftover ETH to the test owner.

Steps 2 to 7 are all testnet. Mainnet waits for the mainnet probe before Milestone 8, with the smallest possible amount.

## Testnet results (2026-12-15)

Template tested: `lit-actions/mint-guard-v1.js`, SHA-256 `512869960228f4909edffb3d3202b48d7053c8e1dba086a0cfec1151bef2f359`. It isn't frozen yet: the tweaks below will change it.

| Step | Result |
|---|---|
| `npm test` | 80/80 (59 guard, 21 probe) |
| Build, add to group, address, fund | The guard reported its own address, owner and chain from inside Lit; funded with 0.002 testnet ETH |
| Test drop | `TestDrop.sol` deployed; SeaDrop lists the test owner as signer, creator payout and fee recipient |
| Live refusals (`guard:refusals`) | 13/13 refused for the right reason; the guard's nonce and balance were unchanged |
| Way B rehearsal (`guard:rehearse`) | One Lit run (25.6 s). Real time pinned to ±4 ms; Lit's clock 1 ms off. Mint ready +50 ms, signed +82 ms, sent +83/+84 ms. **Landed in the opening second**: 3rd block of that second, first user transaction in its block. |
| Deliver, withdraw | The NFT went to the owner (approval tied to nonce 1); the ETH went back to the owner (nonce 2); 0.0000013 ETH of gas reserve left |

Observations:

- **Sequencer vs RPC.** Both copies of the mint were sent at the same moment. The public RPC's copy was included first, and the direct sequencer's copy then got "nonce too low". Sending to both stays: whichever route is faster wins.
- **Ready to signed took 32 ms.** That covers checking the mint, signing, and reading the signed transaction back (which re-derives the sender, about as slow as signing).

v1 timing update (made after the rehearsal; changes the CID, so the guard wallet changes too):

1. **Per-route answer times.** Each send records when it was answered, not just when it left.
2. **Finer timings.** The mint now records checked, signed and read-back times separately.
3. **Cheaper readback.** The guard checks the transaction's fields *before* signing. After signing it compares the signed bytes with the checked ones, instead of recovering the sender (the slowest step). Deliver and withdraw, where time doesn't matter, still recover the sender as well.
4. **Warm-up while waiting.** Measured locally, the first run of the check, sign and readback code is about 4× slower than later runs. While the guard waits for the opening, it runs that code once on a dummy mint signed with a **public throwaway key**. The guard's own key signs nothing but the real, checked transaction. The warm-up is skipped if the opening is under 300 ms away.

Local measurement (Node, fresh process): check, sign and readback took 17 ms cold with the old readback, and 4 ms warmed with the new one. In the local dress rehearsal, ready to signed-and-checked went from 23 ms to 11 ms. 83 tests pass. A sabotage check confirmed the new readback refuses a signed transaction whose nonce, recipient, value or fee differs from what was checked.

The timing-update v1 (SHA-256 `6e00293965f1cfe77b14e85df6bf33236262c5692408adb1e4dbd07bdcced030`) was built, registered in the group and asked for its address on testnet. It was **not funded or rehearsed**, because the option D redesign came next. `mint-guard-v1.js` is now frozen as it is: v2 is a new file, and it takes over the timing update.
