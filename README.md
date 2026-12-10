# DalloPay Cardano

[![CI](https://github.com/Xx1132/dallopay-cardano-defi/actions/workflows/ci.yml/badge.svg)](https://github.com/Xx1132/dallopay-cardano-defi/actions/workflows/ci.yml)

**Non-custodial stablecoin payments for people and AI agents, on Cardano.**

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

Deployment in progress; this table is filled from `deployments/preprod.json`
once the scenario has run on Preprod.

## Run it

```bash
just frontend
```

Opens the dashboard at <http://localhost:5173>. It reads the live Preprod state
of the deployment above: Koios works without a key, or choose Blockfrost and
paste your Preprod project id. The page only reads public chain data; the key
stays in your browser.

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

## Security guards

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
| Fair split | fee floored and at most 10%; payee never paid more than has vested | properties `prop_fee_split_conserves_value`, `prop_refund_split_is_fair` |

## Tests

- **On-chain** (`just test-on-chain`): 57 unit tests (happy paths and the
  attacks above) and 2 property tests with
  [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz).
- **Off-chain** (`just test-off-chain`): datum round-trips through CBOR,
  escrow and policy arithmetic mirroring the validators, script derivation.
- **Devnet E2E** (`just test-integration`): starts a Yaci DevKit devnet and
  runs the whole scenario: agent payments within limits, three payments the
  validators reject (over the per-payment limit, unlisted recipient, over the
  daily limit), a policy change through Propose → Apply, and every escrow path
  (Claim, Settle, Refund, Recover).
- **CI** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs
  `just build` and `just test` with the devnet required, and separately checks
  that the first commit (the untouched `cardano-init` output) passes
  `just test`.

## Repository layout

```
on-chain/     Aiken: validators/ (entry points) and lib/dallopay/ (logic, tests)
off-chain/    MeshJS: datum codecs, script instances, transaction parts, scenario, CLI
frontend/     Vite dashboard (read-only; Koios or Blockfrost)
devnet/       Yaci DevKit lifecycle for the E2E test
blueprint/    CIP-57 blueprint produced by the Aiken build
deployments/  What `just deploy` created on Preprod (script hashes, tx hashes)
spec/         Protocol specification
```

## Team

- **Hyunwook Jung**, DalloPay

## License

Apache-2.0. ContractsLibrary and `contracts-library-aiken` are Apache-2.0
projects by Input Output Global.
