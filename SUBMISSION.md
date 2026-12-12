# DalloPay Cardano: submission answers

Copy-paste answers for the hackathon form. Every number links to where it can
be checked.

## Links

| | |
|---|---|
| Live app | <https://dallopay-cardano.pages.dev> |
| Live x402 endpoint | <https://dallopay-cardano.pages.dev/api/agent-pay> (`GET` answers HTTP 402 with the payment terms) |
| 2-minute demo video | <https://github.com/Xx1132/dallopay-cardano-defi/releases/download/v1.0.0/dallopay-cardano-demo.mp4> |
| Pitch deck (PDF) | <https://github.com/Xx1132/dallopay-cardano-defi/blob/main/pitch/dallopay-cardano-pitch.pdf> |
| Repository | <https://github.com/Xx1132/dallopay-cardano-defi> |
| Preprod deployment record | [`deployments/preprod.json`](deployments/preprod.json) (script hashes and all 17 transactions) |
| Production service it plugs into | <https://dallopay.com> |

## Short pitch (one line)

A non-custodial payment rail for AI agents on Cardano: the agent pays through
x402, an on-chain Aiken spend policy allows or blocks every payment, the owner
can kill the agent in one transaction, and every settlement pays a 1% protocol
fee, built to plug into dallopay.com, a stablecoin payment service already in
production.

## Short pitch (paragraph)

AI agents are starting to pay for APIs and services, but today an owner either
hands the agent a full wallet or keeps a human in every loop. DalloPay Cardano
gives the agent an allowance, not the money: a ContractsLibrary smart wallet
whose Aiken spend policy enforces per-payment and per-day stablecoin limits, an
ada budget and a merchant allow list on every transaction, with a one-transaction
kill switch for the owner. Merchants get paid through an x402 checkout
(`/api/agent-pay`) and a streaming escrow that splits a 1% fee to the treasury
on every release. It runs on Preprod today (20-step scenario, 17 transactions,
80 Aiken tests), and it is built by the team behind dallopay.com, so the
mainnet step is wiring it into a payment service that already has merchants'
checkout, payment links and agent endpoints.

## Problem

- **Agents need to pay, owners cannot hand over a wallet.** An agent with a
  private key can drain it; an agent without one cannot pay. Off-chain spend
  limits live on a server the owner has to trust.
- **Merchants need a machine-readable checkout.** An agent cannot fill in a
  card form. It needs terms it can read (price, asset, payee) and an answer it
  can act on.
- **Service payments are not one-shot.** Subscriptions, milestones and
  retainers need streaming and fair refunds, and the platform needs its fee
  taken without a custodian in the middle.

## Solution

- **On-chain agent spend policy** (`agent_spend_policy`, withdraw-0): limits
  per payment and per day, an ada budget, recipients allow-listed; the counter
  cannot be reset or rewound. Changes go through a time-locked Propose → Apply,
  so a limit never changes under an agent without notice.
- **Kill switch**: the owner closes the agent wallet in one transaction, the
  wallet NFT burns and funds return; the agent cannot drop its own limits.
- **x402 checkout**: `GET /api/agent-pay` returns HTTP 402 with the terms (in
  the body and in the `PAYMENT-REQUIRED` header, x402 v2); `POST` is allowed
  (200) or blocked (403, naming the Aiken test that proves the refusal) against
  the deployed policy, and reads Preprod to block a wallet whose kill switch ran.
- **Streaming split-settlement escrow** (`stream_escrow`, on ContractsLibrary
  linear vesting): claim what has vested, settle a milestone early, stop the
  stream with a fair split, recover after the deadline; every release pays the
  fee share to the treasury in the same transaction.
- **Proof**: 80 Aiken tests (77 unit, 3 property; 59 attack cases), a devnet
  end-to-end test in CI, and the full scenario on Preprod: agent payments within
  limits, payments refused over the limits and to an unlisted address, a policy
  change through Propose → Apply, and every escrow path.

## Business / monetization model

- **Protocol fee on every settlement**: 1% of each escrow release goes to the
  treasury in the same transaction. The fee is set per stream (`fee_bps`),
  hard-capped at 10% in the validator and floored in the payee's favour.
- **Merchant pricing, as on dallopay.com today**: dallopay.com runs a merchant
  pricing pilot (0.50% per merchant payment, lower on paid plans) published at
  <https://dallopay.com/legal/merchant-pricing>; Cardano stablecoins become one
  more rail under the same plans.
- **Distribution we already have**: dallopay.com serves payment links,
  transfers and swaps on Base, Ethereum, Solana and Tron, with MCP and x402
  endpoints for AI agents. Cardano is added to an existing checkout, not
  launched from zero.

## How we use $5,000 to ship to mainnet

**Week 1: Cardano mainnet launch and DalloPay merchant integration.**

| Day | Deliverable |
|---|---|
| 1 | Mainnet parameters (USDM unit, treasury address, launch limits) and `just deploy` on mainnet; the record lands in `deployments/mainnet.json` |
| 2–3 | dallopay.com: Cardano stablecoin in the payment-link checkout (CIP-30 wallet pay) and in its x402 terms (`/api/x402/pay/<id>`) |
| 4 | dallopay.com MCP tools prepare a Cardano agent payment for the owner to approve; one spend-policy Settings UTxO per agent |
| 5 | End to end on mainnet with DalloPay's own merchant account: agent pays within limits, the daily limit refuses, the kill switch closes the wallet |
| 6–7 | Public receipts and explorer links on dallopay.com, merchant guide, audit kickoff |

Real-funds safety: in week 1 only DalloPay's own merchant account and funds
run on mainnet, under small on-chain limits. Customer funds wait for the
third-party review of the two DalloPay validators; then dallopay.com merchants
turn Cardano on.

**Budget**

| Item | Amount |
|---|---|
| Independent security review of `agent_spend_policy` and `stream_escrow` | $2,500 |
| Mainnet launch: stablecoin and ada for the end-to-end runs, script registration, min-UTxO deposits and fees | $1,000 |
| 12 months of production infrastructure: Cardano provider (Blockfrost / Koios), hosting, monitoring | $1,000 |
| Merchant onboarding: Cardano checkout guide and support for the first merchants | $500 |
| **Total** | **$5,000** |

## Team

Hyunwook Jung, solo builder of DalloPay: protocol design, Aiken validators,
MeshJS off-chain code, devnet E2E, the live demo and the dallopay.com
production service. GitHub [@Xx1132](https://github.com/Xx1132).

## What is and is not live today

- Live: the demo site, the x402 endpoint, the deployed scripts and 17 transactions
  on Preprod, dallopay.com itself.
- Not yet: the Cardano modules are not connected to dallopay.com (that is week
  1), the kill switch has been run on devnet but not on Preprod, and there is
  no external audit yet.
