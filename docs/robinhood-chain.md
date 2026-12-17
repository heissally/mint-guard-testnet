# Robinhood Chain facts (checked Dec 3, 2026)

Main source: docs.robinhood.com/chain. "Live" means read from the public RPC on Dec 3.

| | Testnet | Mainnet |
| --- | --- | --- |
| Chain ID | 46630 | 4663 |
| Public RPC (rate-limited, not for production) | https://rpc.testnet.chain.robinhood.com | https://rpc.mainnet.chain.robinhood.com |
| Sequencer endpoint (for sending) | https://sequencer.testnet.chain.robinhood.com | https://sequencer.mainnet.chain.robinhood.com |
| Explorer (Blockscout), tx page `/tx/<hash>` | https://explorer.testnet.chain.robinhood.com | https://robinhoodchain.blockscout.com |
| Minimum base fee (live) | 0.01 gwei | 0.02 gwei |

- Gas is paid in ETH. EIP-1559 (type 2) transactions are supported and common.
  Tips do nothing (`eth_maxPriorityFeePerGas` returns 0).
- Gas used includes an L1 data part. Live: large on testnet, currently 0 on mainnet.
  Don't assume a transfer costs 21,000 gas; always estimate.
- About 10 blocks per second. Several blocks can share the same timestamp second.
  Timestamps come from the sequencer's clock.
- Ordering is first come, first served at the sequencer. No priority auction and
  no Timeboost express lane (live check on mainnet). The sequencer drops
  transactions linked to sanctioned addresses.
- Sequencer location (inferred from DNS, not official): mainnet in AWS us-east-2
  (Ohio), testnet in AWS us-west-2 (Oregon).
- Testnet faucet that accepts fresh wallets: https://faucet.testnet.chain.robinhood.com/
  (0.01 ETH per 24 h, needs a Google sign-in). Alchemy, Chainstack and QuickNode
  faucets give more but require an Ethereum mainnet balance.
- OpenSea: chain slug `robinhood`. Official endpoint
  `POST https://api.opensea.io/api/v2/drops/{slug}/mint` builds mint transaction
  data (needs an OpenSea API key; SeaDrop ERC-721 and ERC-1155). No testnet slug.
  Robinhood Chain collections are priced in USDG by default.
