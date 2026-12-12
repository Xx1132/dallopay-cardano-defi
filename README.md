# DalloPay Cardano

**Not a hackathon toy: a non-custodial payment rail for AI agents, built to plug into [dallopay.com](https://dallopay.com), a stablecoin payment service already running in production.**
**An agent pays through x402, an Aiken spend policy on Cardano allows or blocks every payment, and each settlement carries a 1% protocol fee: all of it working on Preprod today.**

**[▶ Live App](https://dallopay-cardano.pages.dev)** · **[▶ 2-Min Demo Video](https://github.com/Xx1132/dallopay-cardano-defi/releases/download/v1.0.0/dallopay-cardano-demo.mp4)** · **[Pitch Deck (PDF)](pitch/dallopay-cardano-pitch.pdf)** · [Submission answers](SUBMISSION.md)

| **80 on-chain tests** | **Live x402 `/api/agent-pay`** | **Preprod E2E verified** |
|:---:|:---:|:---:|
| 77 unit + 3 property tests in Aiken, 59 attack cases, all passing | `GET` → HTTP 402 terms · `POST` → the deployed policy allows (200) or blocks (403) | 20-step scenario, 17 transactions on Preprod ([record](deployments/preprod.json)) |

[![CI](https://github.com/Xx1132/dallopay-cardano-defi/actions/workflows/ci.yml/badge.svg)](https://github.com/Xx1132/dallopay-cardano-defi/actions/workflows/ci.yml) · Connecting this rail to dallopay.com is the mainnet step ([Roadmap](#roadmap)); no customer funds before the audit.

**Non-custodial stablecoin payments for people and AI agents, on Cardano.**

> **Why DalloPay wins `$5,000 to ship`:** an existing live rail
> ([dallopay.com](https://dallopay.com), with x402 and MCP endpoints for AI
> agents in production) plus an **x402 / MCP agent checkout for Cardano**: the
> agent reads the HTTP 402 terms, pays through
> [`POST /api/agent-pay`](#agent-payment-rail-x402), and the on-chain Aiken
> spend policy decides. Proven on Preprod, built for Cardano Mainnet (the
> audit and the mainnet deploy are the next steps, see *Roadmap*).

[Preprod deployment](#preprod-deployment) · [Agent payment rail](#agent-payment-rail-x402) · [Security model](#security-model) · [Roadmap](#roadmap) · [Team](#team)

[![DalloPay Cardano: the live demo's first screen: one line, the Preprod Live, 80 Aiken Tests and x402 Ready pills, and Run the demo](docs/screenshots/hero.png)](https://dallopay-cardano.pages.dev)

| Wallet-free simulator | Kill switch | Live Preprod dashboard |
|---|---|---|
| ![Agent spend-policy simulator: a third payment refused by the daily limit, with the Aiken test that proves it](docs/screenshots/simulator-agent-policy.png) | ![Kill switch: the owner closes the wallet and the next agent payment is refused](docs/screenshots/simulator-kill-switch.png) | ![Live dashboard reading the deployed contracts on Preprod](docs/screenshots/live-dashboard.png) |

| Live AI agent · x402 rail | Streaming escrow: payee / treasury split bar | Ready to ship on mainnet |
|---|---|---|
| ![Agent-to-Merchant Live Trace: HTTP 402 terms, two payments allowed, two blocked by the spend policy, and the DalloPay invoice receipt](docs/screenshots/agent-trace.png) | ![Streaming escrow simulator: a claim split between payee and treasury](docs/screenshots/simulator-escrow.png) | ![Ready to ship: dallopay.com, the 1% fee model, the mainnet checklist](docs/screenshots/ship.png) |

Not just a spending cap. Four things in one protocol:

1. **Agent spend policy**: per-payment and per-day stablecoin limits, an ada
   budget and a recipient allow list, enforced on-chain on every payment; the
   owner changes them only through a time-locked Propose → Apply.
2. **Kill switch**: the owner stops an agent in one transaction, with no
   delay: the wallet's admin `Close` burns the wallet NFT and returns the
   funds. The agent cannot do the reverse (drop its own limits).
3. **Streaming and milestone settlement with a protocol fee**: a payer
   streams a stablecoin to a payee (linear vesting), settles a milestone
   early or stops the stream with a fair split; every release pays the fee
   (1% in the demo, capped at 10%) to the treasury.
4. **Built by a team that already runs a payment rail**:
   [dallopay.com](https://dallopay.com) is a live non-custodial stablecoin
   payment service (payment links, transfers and swaps on Base, Ethereum,
   Solana and Tron, with MCP and x402 endpoints where an AI agent prepares a
   payment and the owner approves it).
   This repository brings the agent-policy and settlement layer to Cardano;
   connecting it to dallopay.com is the mainnet step (see *Roadmap*), it is
   not connected today.

**Try it without a wallet**: `just frontend`, then the *Try it* tab: play the
agent and the owner, and see which on-chain check accepts or refuses each
payment and release (each refusal names its Aiken attack test).

DalloPay Cardano lets an owner hand a spending allowance to an agent without
handing over the money, and lets a payer stream a stablecoin to a payee with
the protocol fee split out on every release. Both are built by composing
[ContractsLibrary](https://github.com/input-output-hk/contracts-library)
contracts (Smart Wallet, Settings, Linear Vesting) with DalloPay validators
written in Aiken, in a project scaffolded with
[`cardano-init`](https://github.com/input-output-hk/cardano-init)
(Aiken + MeshJS + Yaci DevKit).

- **Agent spend-policy smart wallet**: the owner's funds sit in a
  ContractsLibrary smart wallet. A Settings UTxO names the agent's session key;
  a second, typed Settings UTxO holds the spend policy (per-payment limit,
  daily limit, ada budget, allowed recipients). A DalloPay withdraw-0 script
  enforces that policy on every payment. Policy changes go through the
  library's Propose → delay → Apply flow, so a limit never changes under an
  agent without notice.
- **Streaming split-settlement escrow**: a payer locks a stablecoin under a
  ContractsLibrary linear-vesting schedule. The payee claims what has vested,
  the payer can settle a milestone early, both can stop the stream with a fair
  split, and the payer recovers anything left after the recovery time. Every
  release pays the fee share to the treasury.

## Preprod deployment

Deployed on **Cardano Preprod** by `just deploy` on 2026-12-10.
Full record: [`deployments/preprod.json`](deployments/preprod.json).

| Component | Script hash / Policy ID | Address | Created in | Note |
|-----------|-------------------------|---------|-----------|------|
| Agent smart wallet (ContractsLibrary Smart Wallet) | `a0d74bb62e1036ca9b5a30d15f6ff8fe0c3bea9ce9158b92cd49f9cc` | [`addr_test1wzsdwjak…xzgg24`](https://preprod.cardanoscan.io/address/addr_test1wzsdwjak9cgrdj5mtgcdzhm0lrlqcwl2nn53tzuje4ylnnqxzgg24) | [`8788e48b5a…`](https://preprod.cardanoscan.io/transaction/8788e48b5ad9f2fedf4a15e35d2f512e73c804b4ff0554aea47867ac8a316d22) | Script hash = wallet NFT policy id |
| Spend-policy script (withdraw-0) | `442c41def49c60249a903d3492403a07683e75d9bf2016a4323d9e1f` | [`stake_test17pzzcsw…trh2qt`](https://preprod.cardanoscan.io/address/stake_test17pzzcsw77jwxqfy6jq7nfyjq8grks0n4mxljq94yxg7eu8ctrh2qt) | [`8788e48b5a…`](https://preprod.cardanoscan.io/transaction/8788e48b5ad9f2fedf4a15e35d2f512e73c804b4ff0554aea47867ac8a316d22) | Script hash; address is its stake address |
| Wallet-config Settings (ContractsLibrary) | `6092ede01f4cfc0efbe0509f5c5d70850142a06f909ab689a473d502` | [`addr_test1wpsf9m0q…k5f5kx`](https://preprod.cardanoscan.io/address/addr_test1wpsf9m0qrax0crhmupgf7hzawzzszs4qd7gf4d5f53ea2qsk5f5kx) | [`ae912f3cbe…`](https://preprod.cardanoscan.io/transaction/ae912f3cbe5072017287932e9195fd4c77dc74eb16b7118271efa1f8a06df3d0) | Script hash = settings NFT policy id |
| AgentSpendPolicy Settings (DalloPay typed) | `7c0100a50dccf088a41a12212e93815b84f4d4cba947ff389b5202d7` | [`addr_test1wp7qzq99…l8hrt9`](https://preprod.cardanoscan.io/address/addr_test1wp7qzq99phx0pz9yrgfzzt5ns9dcfax5ew550lecndfq94cl8hrt9) | [`a5d3d7443c…`](https://preprod.cardanoscan.io/transaction/a5d3d7443c15627044054864fb5bacb8f2795bcc4518132a17e079aebec98bb6) | Script hash = settings NFT policy id |
| Streaming escrow | `ccfcee45edabec49b5ef3c47f23774ba04b450c6efeced4a355aa2b5` | [`addr_test1wrx0emj9…g4nvs4`](https://preprod.cardanoscan.io/address/addr_test1wrx0emj9ak47cjd4au7y0u3hwjaqfdzscmh7em22x4d29dgg4nvs4) | [`23f6dc8eec…`](https://preprod.cardanoscan.io/transaction/23f6dc8eec3f0f2e366e6f4b9cf0daff9f138a21b50c0ecb900d101428236c3d) | Script hash |
| Test stablecoin tDUSD | `b19612036c0250d96311971d1fdded913a2905de2d1999a241a7421a` |  | [`bfbc7ba56a…`](https://preprod.cardanoscan.io/transaction/bfbc7ba56a0a1a29e9969bc4e2417136ebc5c6f8ff36b2745a302264a0444670) | Policy id |

Stablecoin unit: `b19612036c0250d96311971d1fdded913a2905de2d1999a241a7421a7444555344` (tDUSD, 6 decimals).

<details>
<summary>Every transaction of the Preprod scenario</summary>

1. Fund agent and payee with test ada: [`dcd2a09c2cf473a3ce5ab8965359f9bb3a7feb1ac289f96a12432fba9e858aeb`](https://preprod.cardanoscan.io/transaction/dcd2a09c2cf473a3ce5ab8965359f9bb3a7feb1ac289f96a12432fba9e858aeb)
2. Mint 1,000,000 tDUSD (test stablecoin): [`bfbc7ba56a0a1a29e9969bc4e2417136ebc5c6f8ff36b2745a302264a0444670`](https://preprod.cardanoscan.io/transaction/bfbc7ba56a0a1a29e9969bc4e2417136ebc5c6f8ff36b2745a302264a0444670)
3. Launch wallet-config Settings (session key = agent): [`ae912f3cbe5072017287932e9195fd4c77dc74eb16b7118271efa1f8a06df3d0`](https://preprod.cardanoscan.io/transaction/ae912f3cbe5072017287932e9195fd4c77dc74eb16b7118271efa1f8a06df3d0)
4. Launch AgentSpendPolicy Settings (100/payment, 250/day): [`a5d3d7443c15627044054864fb5bacb8f2795bcc4518132a17e079aebec98bb6`](https://preprod.cardanoscan.io/transaction/a5d3d7443c15627044054864fb5bacb8f2795bcc4518132a17e079aebec98bb6)
5. Mint agent smart wallet + register spend-policy script: [`8788e48b5ad9f2fedf4a15e35d2f512e73c804b4ff0554aea47867ac8a316d22`](https://preprod.cardanoscan.io/transaction/8788e48b5ad9f2fedf4a15e35d2f512e73c804b4ff0554aea47867ac8a316d22)
6. Deposit 1,000 tDUSD + 10 ADA into the agent wallet: [`d821fcbc97d6fe018dece094b69800f9b9da14db79e22cfc25fe3162f003865e`](https://preprod.cardanoscan.io/transaction/d821fcbc97d6fe018dece094b69800f9b9da14db79e22cfc25fe3162f003865e)
7. Agent pays merchant 100 tDUSD (session key, within limits): [`3f01dd59e0f181074760b43615b69e72f89ffc48c21969088ef3788f5022aa9b`](https://preprod.cardanoscan.io/transaction/3f01dd59e0f181074760b43615b69e72f89ffc48c21969088ef3788f5022aa9b)
8. Agent pays 150 tDUSD (over the 100 per-payment limit): rejected by the validators (not submitted)
9. Agent pays an address that is not allow-listed: rejected by the validators (not submitted)
10. Agent pays merchant another 100 tDUSD (200/250 today): [`fbe273be98c1314b20e7bb1cbae36fb298743d01766290542d84de0f8ad037ea`](https://preprod.cardanoscan.io/transaction/fbe273be98c1314b20e7bb1cbae36fb298743d01766290542d84de0f8ad037ea)
11. Agent pays 100 tDUSD more today (300 > 250 daily limit): rejected by the validators (not submitted)
12. Owner proposes 150/payment, 400/day (time-locked by the settings apply delay): [`22709e9b6d2452562cffd5e73101f0efb7c99231065900655e6fc4a6cb8f8aec`](https://preprod.cardanoscan.io/transaction/22709e9b6d2452562cffd5e73101f0efb7c99231065900655e6fc4a6cb8f8aec)
13. Lock stream A: 300 tDUSD to payee, 1% fee: [`23f6dc8eec3f0f2e366e6f4b9cf0daff9f138a21b50c0ecb900d101428236c3d`](https://preprod.cardanoscan.io/transaction/23f6dc8eec3f0f2e366e6f4b9cf0daff9f138a21b50c0ecb900d101428236c3d)
14. Lock stream B: 200 tDUSD milestone escrow: [`6b657cacf4ccf74b3d811e406e4ad22ab5529ff155f6c907e7a4e751d1ee218e`](https://preprod.cardanoscan.io/transaction/6b657cacf4ccf74b3d811e406e4ad22ab5529ff155f6c907e7a4e751d1ee218e)
15. Lock stream C: 100 tDUSD (to be refunded): [`fa222c327353cb7edbaf62867304945b24b0ac0480719c87f37b084a2b2dc188`](https://preprod.cardanoscan.io/transaction/fa222c327353cb7edbaf62867304945b24b0ac0480719c87f37b084a2b2dc188)
16. Payer settles milestone B early (everything to payee, 1% fee): [`4cd1562bf65137f36ff2c4c18c5a2e1cf3cb48049880ba27104c312827c0ecd9`](https://preprod.cardanoscan.io/transaction/4cd1562bf65137f36ff2c4c18c5a2e1cf3cb48049880ba27104c312827c0ecd9)
17. Payee claims the vested part of stream A (split with fee): [`8ea064c3b3a23a0c975bf87708e755c2e6033a1a7d7d9c8a357e9116e0ece659`](https://preprod.cardanoscan.io/transaction/8ea064c3b3a23a0c975bf87708e755c2e6033a1a7d7d9c8a357e9116e0ece659)
18. Payer and payee stop stream C (vested to payee, rest refunded): [`7a5d737a40a9e0064950794b9f51a7fdfe09084c2c2e09e750c5db40c2e6eded`](https://preprod.cardanoscan.io/transaction/7a5d737a40a9e0064950794b9f51a7fdfe09084c2c2e09e750c5db40c2e6eded)
19. Owner applies the new policy after the delay: [`76de67bd73343c6f9ed9956b58226ba33e4b5938a157d92253b10790208476d2`](https://preprod.cardanoscan.io/transaction/76de67bd73343c6f9ed9956b58226ba33e4b5938a157d92253b10790208476d2)
20. Agent pays 150 tDUSD under the applied policy (350/400 today): [`ca0ac30c2f870a33f1fc0cd68c2da9593f52886ed419c73cb4617b09905d58eb`](https://preprod.cardanoscan.io/transaction/ca0ac30c2f870a33f1fc0cd68c2da9593f52886ed419c73cb4617b09905d58eb)

</details>

## Agent payment rail (x402)

An AI agent that calls a paid API pays through one endpoint, and the deployed
spend policy decides. Try it on the demo: **Agent-to-Merchant Live Trace**,
button *Run Autonomous Agent Sequence*: every line in its terminal is a real
request to the site and its real answer.

| Request | Answer |
|---|---|
| `GET /api/agent-pay` | `402 Payment Required`: the terms (`network`, `payTo` = the allow-listed merchant, the per-payment and per-day limits, the script hash), in the body and base64 in the `PAYMENT-REQUIRED` header, as in x402 v2 |
| `POST /api/agent-pay` `{agentId, amount, asset, payee, dallopayInvoiceId, session?}` | `200` allowed · `403` blocked by the policy (with the Aiken test that proves the refusal) · `400` malformed |

Each answer carries the checks, the evidence and a **DalloPay Invoice Receipt**
(invoice id in the dallopay.com payment-link format, `/pay/<32 hex>`; SHA-256
`receiptHash` over the canonical receipt; `settled: false`). Before deciding,
the endpoint reads Preprod once (Koios): if the agent wallet's NFT is gone
(the kill switch ran on-chain) the payment is blocked.

The demo sequence, against the launch policy (100 tDUSD per payment, 250 per day):

| Step | Answer | Evidence |
|---|---|---|
| 100 tDUSD | 200 | Preprod tx [`3f01dd59…`](https://preprod.cardanoscan.io/transaction/3f01dd59e0f181074760b43615b69e72f89ffc48c21969088ef3788f5022aa9b) |
| 100 tDUSD (200 / 250) | 200 | Preprod tx [`fbe273be…`](https://preprod.cardanoscan.io/transaction/fbe273be98c1314b20e7bb1cbae36fb298743d01766290542d84de0f8ad037ea) |
| 100 tDUSD (300 / 250) | 403 `agent_over_daily_limit_fails` | refused by the Preprod node in the recorded run |
| kill switch, then 10 tDUSD | 403 `agent_payment_after_kill_switch_fails` | devnet E2E (`scenario.integration.test.ts`); the kill switch has not been run on Preprod |

What it is and is not: the relay re-states `validate_spend` for one payment and
submits nothing; the agent wallet's own transaction is what the validator
accepts or refuses on-chain. Request amounts in ADA are checked against the
policy's ada budget (2 ADA per payment), so `15 ADA` is refused with
`agent_draining_ada_fails`. The session counter (`spentToday`) is reported by
the caller in this demo; on-chain it lives in the wallet datum. The module
(`frontend/src/agent-policy.ts`) has no dependencies and follows the
request / response shape of dallopay.com's x402 endpoint
(`/api/x402/pay/<id>`); dallopay.com does not offer Cardano yet.

Code: `frontend/src/agent-policy.ts` (the checks), `frontend/src/agent-pay-handler.ts`
(HTTP), `frontend/functions/api/agent-pay.ts` (Pages Function; the Vite dev
server serves the same handler), `frontend/src/agent-trace.ts` (the trace).
Tests: `just test-frontend` (part of `just test`).

## Run it

Hosted live demo: <https://dallopay-cardano.pages.dev>

```bash
just frontend
```

Opens <http://localhost:5173>. The first screen keeps four things: a
one-line hero (Preprod Live, 80 Aiken Tests, x402 Ready, **Run the demo**),
the **Spend Policy** panel (daily-limit gauge, ALLOWED / BLOCKED BY AIKEN
VALIDATOR status, agent payments, daily rollover, the kill switch), the
**Agent-to-Merchant Live Trace** (HTTP 402, then `POST /api/agent-pay`) and
the **Stream Escrow** split bar (claim / settle / refund). It is wallet-free:
it re-states the validators' checks in the browser and names the attack test
behind every refusal; the chain stays the authority. Policy inputs, attack
cases, the full check lists and the explanations open from toggles in each
panel. Under **Technical Details / Security Architecture**, **Connect a
Cardano wallet** (Lace, Eternl, Vespr on Preprod, with faucet test ada) builds a real ContractsLibrary `Deposit`
into the deployed agent wallet, evaluates the Plutus script, and your
wallet signs and submits it. **Live Preprod** is the dashboard: it reads the live Preprod state
of the deployment above: Koios works without a key, or choose Blockfrost and
paste your Preprod project id. The page only reads public chain data. Chain
requests go through the local Vite server (Koios does not answer cross-origin
browser requests), which forwards them, with your key, to that provider only.

### Host the dashboard

`just frontend-build` writes a static site to `frontend/dist`.

- **Cloudflare Pages** (recommended): root directory `frontend`, build
  command `npm run build`, output directory `dist`. Pages also deploys
  `frontend/functions/`, the relay the live tab uses (Koios does not answer
  cross-origin requests). Or upload by hand from `frontend/`:
  `npx wrangler pages deploy dist --project-name dallopay-cardano`, so the
  `functions/` folder is picked up. The hosted demo above is this project.
- **Vercel / any static host**: the simulator and the CIP-30 deposit work
  as-is (with Blockfrost); the live tab needs the relay, which is Cloudflare
  Pages only.

In the page, visitors use Koios (no key) or paste their own Blockfrost
preprod project id in the Live Preprod tab; it stays in their browser. Demeter keys
are for the CLI (`DEMETER_API_KEY` in `off-chain/.env.local`, see
`.env.example`).

Everything else:

```bash
just build        # Aiken validators → blueprint, MeshJS library, dashboard
just test         # Aiken tests + off-chain unit tests + full devnet E2E (Yaci DevKit)
just new-wallet   # throwaway Preprod wallet in off-chain/.env.local (prints the address)
just deploy       # run the whole scenario on Preprod, write deployments/preprod.json
just status       # role accounts and balances
```

Requirements: Node 22+, [Aiken v1.1.24](https://aiken-lang.org),
[`just`](https://just.systems), and for the devnet E2E
`npm install -g @bloxbean/yaci-devkit@0.12` (Linux x64 or macOS arm64; where
Yaci DevKit does not run, the devnet test skips and CI runs it).
`npx cardano-init doctor` checks all of them.

## Architecture

How the Cardano modules sit next to the payment rail DalloPay already runs
(dashed: planned, not connected today):

```mermaid
flowchart LR
  subgraph Live["dallopay.com (live, EVM / Solana / Tron)"]
    L[Payment links · transfers · swaps]
    MCP[MCP + x402 agent endpoints]
  end
  subgraph Cardano["DalloPay on Cardano (this repo, Preprod)"]
    W[Agent smart wallet + spend policy]
    E[Streaming escrow, fee split]
  end
  MCP -. prepare payment, owner approves .-> W
  L -. pay link settles as a stream .-> E
  E -- protocol fee --> T[(DalloPay treasury)]
```

Inside the Cardano modules:

```mermaid
flowchart LR
  subgraph Owner["Owner (key)"]
    O[admin · settings authority · payer]
  end
  subgraph Agent["Agent (session key)"]
    A[signs payments, pays own fees]
  end

  subgraph CL["ContractsLibrary (library-compiled)"]
    SW["Smart Wallet<br/>NFT + M-of-N floor"]
    WC["Settings<br/>WalletConfig: session keys"]
  end

  subgraph DP["DalloPay validators (Aiken, on contracts-library-aiken)"]
    PS["policy_settings<br/>library Settings + typed AgentSpendPolicy"]
    SP["agent_spend_policy<br/>withdraw-0 spender"]
    ES["stream_escrow<br/>library Linear Vesting + split settlement"]
    TS["test_stablecoin<br/>tDUSD"]
  end

  O -- Propose / Apply --> WC
  O -- Propose / Apply --> PS
  O -- Deposit --> SW
  A -- Spend --> SW
  SW -. reference input .-> WC
  SW -- requires withdraw-0 --> SP
  SP -. reference input .-> PS
  SW -- payout --> M[(Allowed recipient)]
  O -- lock --> ES
  ES -- Claim / Settle / Refund --> P[(Payee)]
  ES -- fee share --> T[(Treasury)]
```

| Piece | Source | What it does |
|-------|--------|--------------|
| `smart_wallet` | ContractsLibrary (`@contracts-library/meshjs`) | Holds the funds; `Spend` needs the session key (M-of-N from Settings) and every delegated spender script. |
| `settings` | ContractsLibrary | Wallet config: which session keys may sign (`WalletConfig`). |
| `policy_settings` | DalloPay, wraps `contracts_library/settings/reference` | The `AgentSpendPolicy`; only a valid policy can be launched, proposed or applied. |
| `agent_spend_policy` | DalloPay, on `contracts_library/smart_wallet/withdrawal` | Enforces per-payment and per-day stablecoin limits, the ada budget, the recipient allow list and the period counter. |
| `stream_escrow` | DalloPay, on `contracts_library/vesting/linear` | Streaming escrow with fee split, milestone settle, mutual refund and recovery. |
| `test_stablecoin` | DalloPay | Issuer-signed `tDUSD` (6 decimals) for Preprod and the devnet. A real stablecoin replaces it without contract changes. |

The precise rules are in [`spec/dallopay.md`](spec/dallopay.md).

## Security model

Each guard is enforced on-chain and covered by a test of the attack it stops.

| Guard | Where | Attack tests (`aiken check`) |
|-------|-------|------------------------------|
| Double satisfaction | `stream_escrow`: one escrow input per transaction, and every payout carries the spent input's `OutputReference` as its datum | `claim_double_satisfaction_with_second_escrow_fails`, `claim_with_untagged_payout_fails` |
| Time-lock and slot boundaries | vesting read at the validity lower bound; recovery strictly after `recovery_time`; an agent payment's range inside one period, both bounds finite | `claim_at_slot_boundary_before_start_fails`, `claim_without_lower_bound_fails`, `recover_at_recovery_boundary_fails`, `agent_validity_spanning_two_days_fails`, `agent_without_upper_bound_fails` |
| Signers | payee for `Claim`, payer for `Settle` and `Recover`, both for `Refund`; session key through the wallet's M-of-N | `claim_without_payee_signature_fails`, `settle_signed_by_payee_alone_fails`, `refund_signed_by_payer_alone_fails`, `recover_by_payee_fails` |
| Minimum ada | escrow continuation keeps the input's lovelace and at least 2 ADA; agent ada outflow capped | `claim_continuation_below_min_ada_fails`, `agent_draining_ada_fails` |
| Datum integrity | inline datums only; continuation datum equal to the input's; policy read only from the genuine Settings NFT; typed settings values | `claim_from_datum_hash_input_fails`, `claim_continuation_with_rewritten_datum_fails`, `agent_with_policy_from_another_settings_token_fails`, `policy_data_of_another_shape_fails` |
| Spend limits | per payment and per period; the counter cannot be reset or rewound | `agent_over_per_payment_limit_fails`, `agent_over_daily_limit_fails`, `agent_resetting_counter_fails`, `agent_rewinding_to_an_old_period_fails` |
| Recipients and hidden outflows | stablecoin only to allow-listed addresses; no other tokens; no deposits, proposals or donations | `agent_paying_unlisted_recipient_fails`, `agent_paying_itself_fails`, `agent_moving_other_tokens_fails`, `agent_hiding_outflow_in_a_deposit_fails` |
| Kill switch | owner (wallet admin) `Close`: admin signature only, no settings delay; wallet NFT burned; the spend-policy script unregisters only when it leaves the wallet, so the agent cannot drop its own limits | `kill_switch_close_unregisters_spend_policy`, `spend_policy_refuses_unregistering_while_wallet_lives`, `agent_payment_after_kill_switch_fails`; devnet E2E step "Agent pays 10 tDUSD after the kill switch" (submitted, refused by the ledger) |
| Zero and negative amounts | an agent payment moves a positive amount out; the counter records exactly what left; a release is positive; a stream total, limits, period and fee are positive or non-negative | `agent_paying_nothing_fails`, `agent_with_negative_outflow_fails`, `agent_counter_credited_below_payment_fails`, `claim_releasing_nothing_fails`, `claim_with_continuation_gaining_tokens_fails`, `settle_with_nothing_locked_fails`, `datum_with_zero_or_negative_total_is_malformed`, `datum_with_negative_fee_is_malformed`, `policy_with_zero_or_negative_limits_is_rejected` |
| Fee rounding (1%) | the fee is floored, so the payee is never short-changed; the treasury loses < 1 base unit (0.000001 tDUSD) per release, and a release below 100 units at 1% carries no fee. Dust claims to dodge it cost ~0.2 ADA in tx fees each, far more than they save. Paying less than the floored fee fails | `claim_shaving_one_unit_off_the_floored_fee_fails`, `claim_one_unit_above_fee_threshold_pays_the_fee`, `claim_dust_release_rounds_fee_down_to_zero` (documents the bound), property `prop_fee_rounding_loses_less_than_one_unit` |
| Fair split | fee floored and at most 10%; payee never paid more than has vested | properties `prop_fee_split_conserves_value`, `prop_refund_split_is_fair` |
| Double satisfaction on every action | the one-escrow-per-transaction rule and the payout tag hold for `Settle` and `Refund` too; payouts tagged for another escrow do not count | `settle_double_satisfaction_with_second_escrow_fails`, `refund_double_satisfaction_with_second_escrow_fails`, `settle_with_payouts_tagged_for_another_escrow_fails` |
| Early recovery and redeemer swaps | `Recover` only after `recovery_time`; a payer cannot pass a `Claim`; a datum whose payer address differs from the locker is malformed, so a refund cannot be redirected | `recover_long_before_recovery_time_fails`, `claim_signed_by_payer_instead_of_payee_fails`, `refund_with_rewritten_payer_address_in_datum_fails` |
| Settings time-lock | spend-policy and session-key changes go Propose → `apply_delay` → Apply (ContractsLibrary Settings); only a valid `AgentSpendPolicy` can be proposed | `policy_data_of_another_shape_fails`, devnet E2E "Owner applies the new policy after the delay" |

## Tests

- **On-chain** (`just test-on-chain`): 77 unit tests (happy paths and the
  attacks above) and 3 property tests with
  [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz).
- **Off-chain** (`just test-off-chain`): datum round-trips through CBOR,
  escrow and policy arithmetic mirroring the validators, script derivation.
- **Devnet E2E** (`just test-integration`): starts a Yaci DevKit devnet and
  runs the whole scenario: agent payments within limits, three payments the
  validators reject (over the per-payment limit, unlisted recipient, over the
  daily limit), a policy change through Propose → Apply, every escrow path
  (Claim, Settle, Refund, Recover), and the kill switch: the owner closes the
  wallet and a further agent payment is refused.
- **CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs
  `just build` and `just test` with the devnet required, and separately checks
  that the first commit (the untouched `cardano-init` output) passes
  `just test`.

## Repository layout

```
on-chain/     Aiken: validators/ (entry points) and lib/dallopay/ (logic, tests)
off-chain/    MeshJS: datum codecs, script instances, transaction parts, scenario, CLI
frontend/     Vite app: wallet-free simulator, CIP-30 Deposit, read-only Preprod
              dashboard; functions/ is the Cloudflare Pages relay for a hosted build
docs/         README screenshots; demo-video.mp4 (2-minute narrated demo, subtitles in demo-video.srt)
pitch/        Pitch deck (slides.html is the source of the PDF)
devnet/       Yaci DevKit lifecycle for the E2E test
blueprint/    CIP-57 blueprint produced by the Aiken build
deployments/  What `just deploy` created on Preprod (script hashes, tx hashes)
spec/         Protocol specification
```

## Roadmap

- **Week 1, mainnet build**: deploy the same scripts on Cardano mainnet with
  a real stablecoin (USDM or iUSD; the validators take any native token, no
  contract change) and wire them into dallopay.com's merchant checkout: a
  Cardano option on its payment links and its agent endpoints (MCP tools that
  prepare a payment for the owner to approve, x402 terms). Run end to end on
  DalloPay's own merchant account only, under small on-chain limits.
- **Audit, then customers**: a third-party review of the two DalloPay
  validators (`agent_spend_policy`, `stream_escrow`); no customer funds before
  it, then dallopay.com merchants turn Cardano on.
- **Agent session controls**: a pause that keeps the wallet (an admin
  `UpdatePermissions` that swaps in a deny-all spender), alongside `Close`.

## Team

| Member | Role | Contact |
|--------|------|---------|
| **Hyunwook Jung** | DalloPay, Solo Builder: protocol design, Aiken validators, MeshJS off-chain code, devnet E2E, dashboard and simulator | GitHub [@Xx1132](https://github.com/Xx1132) · [dallopay.com](https://dallopay.com) |

## License

Apache-2.0. ContractsLibrary and `contracts-library-aiken` are Apache-2.0
projects by Input Output Global.
