# DalloPay Cardano: protocol specification

DalloPay is a non-custodial stablecoin payment layer. On Cardano it is two
pieces built on ContractsLibrary:

1. an **agent spend-policy smart wallet**: an owner funds a smart wallet and
   delegates a session key (for example an AI agent) that may pay out of it
   only within an on-chain policy;
2. a **streaming split-settlement escrow**: a payer locks a stablecoin that
   streams to a payee over time, with a protocol fee split on every release.

## Actors

| Actor | Role |
|-------|------|
| Owner | Funds the wallet, is its `admin`, and the propose/apply authority of both settings instances. |
| Agent | A session key listed in the wallet config; signs payments. Pays its own fees. |
| Recipient | An address in the policy's allow list (a merchant). |
| Payer | Locks an escrow (the vesting `locker`). |
| Payee | Receives a stream (the vesting `beneficiary`). |
| Treasury | `fee_to` of an escrow; receives `fee_bps` of every release. |

## Assets

- **Stablecoin**: any native token. On Preprod and the devnet, `tDUSD`
  (6 decimals), minted by `test_stablecoin` with the issuer's signature.
- **Wallet NFT** (`DALLOAGENT`): one-shot token under the smart wallet's own
  policy; identifies the wallet UTxO.
- **Settings NFTs** (`settings`): one-shot tokens identifying each settings UTxO.

## Validators

### From ContractsLibrary (library-compiled, used as-is)

- `smart_wallet(seed_utxo, settings_policy, settings_token_name, wallet_token_name, admin)`:
  multivalidator. `Spend` needs `threshold` of `members` (read from the wallet
  config settings) to sign **and** every delegated spender script to run as a
  withdraw-0; the wallet continues at its address, never gaining value.
  `UpdatePermissions`/`Close` need `admin`; `Deposit` adds funds.
- `settings(seed_utxo, propose_auth, apply_auth, apply_delay, settings_token_name)`:
  holds the wallet's `WalletConfig { members, threshold }`.

### DalloPay (this repository, built on `contracts-library-aiken`)

- `policy_settings`: the library settings multivalidator
  (`settings/reference`) whose `validate_datum` only admits a valid
  `AgentSpendPolicy`. Changes go `Propose` → wait `apply_delay` → `Apply`.
- `agent_spend_policy(wallet, wallet_token_name, policy_settings_policy, policy_settings_token_name)`:
  a withdraw-0 spender listed in the wallet datum.
  - `publish`: library `reference_publish`; initial state `SpendState(0, 0)`.
  - `withdraw`: reads the policy from the settings reference input holding
    the NFT `(policy_settings_policy, policy_settings_token_name)` and checks
    the rules below.
- `stream_escrow`: spend validator over an `EscrowDatum` that embeds a
  library `VestingDatum`.
- `test_stablecoin(issuer)`: minting policy, issuer signature required.

#### `AgentSpendPolicy`

`asset_policy, asset_name, per_payment_limit, period_limit, period_ms,
max_lovelace_outflow, allowed_recipients: List<Address>`

Valid when `per_payment_limit > 0`, `period_limit >= per_payment_limit`,
`period_ms > 0`, `max_lovelace_outflow >= 0`, at least one recipient, and the
asset is not ada.

#### Agent payment rules (`agent_spend_policy.withdraw`)

With `out` = stablecoin leaving the NFT-bearing wallet UTxOs and `lower`,
`upper` the validity bounds:

1. both bounds finite, `lower >= 0`, and `[lower, upper]` inside one period
   `[k * period_ms, (k + 1) * period_ms)`;
2. `0 < out <= per_payment_limit`;
3. `carried + out <= period_limit`, where `carried` is the stored `spent` if
   the stored period is the current one, else 0; the stored period never
   moves backwards;
4. lovelace leaving the wallet `<= max_lovelace_outflow`;
5. no token other than ada and the stablecoin leaves the wallet;
6. every non-wallet output that carries the stablecoin sits at an allowed
   full address (outputs without it, like the agent's fee change, are not
   payouts);
7. no proposal procedures, treasury donation or deposit-taking certificate
   (library `no_hidden_outflows`);
8. the continuation stores exactly `SpendState(period, carried + out)`.

#### `EscrowDatum`

`schedule: VestingDatum, payee: Address, payer: Address, fee_to: Address, fee_bps`

Well-formed: exactly one positive non-ada asset in the bundle,
`start < end < recovery`, `0 <= fee_bps <= 1000`, `payee`'s payment credential
is the `beneficiary`, `payer`'s is the `locker`, and `fee_to != payee` when a
fee is charged.

#### Escrow actions (`stream_escrow.spend`)

Every action: inline datum only, and exactly one input at the escrow's payment
credential. A *tagged payout* to `A` is an output at exactly `A` whose inline
datum is the spent input's `OutputReference`.

| Redeemer | Who | Rule |
|----------|-----|------|
| `Claim` | payee | library `linear.validate_claim` (schedule, continuation datum, anti-merge); at most one output at the escrow, the exact continuation keeping at least the input's lovelace and 2 ADA; `released = locked - continuation > 0`, paid as tagged payouts: `released - fee` to `payee`, `fee = floor(released * fee_bps / 10000)` to `fee_to`. |
| `Settle` | payer | nothing stays at the escrow; everything locked is paid as tagged payouts (payee share + fee). |
| `Refund` | payer **and** payee | at the lower bound `now`: the payee keeps the vested-but-unclaimed part (split with the fee), the payer gets the unvested part back (tagged payout); nothing stays. |
| `Recover` | payer | library `linear.validate_cancel`: validity entirely after `recovery_time`. Works even for a malformed datum. |

## Transactions (as run by `src/scenario.ts`)

1. Mint `tDUSD`; launch the wallet-config settings (`members = [agent]`,
   `threshold = 1`) and the policy settings.
2. Mint the smart wallet with `spenders = [(agent_spend_policy, SpendState(0,0))]`,
   registering the spender's stake credential (CIP-69 publish).
3. Deposit stablecoin and ada.
4. Agent payment: wallet `Spend` + withdraw-0 of the spender + both settings
   as reference inputs + validity range; signed by the agent.
5. Policy change: `Propose` (owner) → after `apply_delay` → `Apply` (owner).
6. Escrow: lock (plain output with inline datum), then `Claim` / `Settle` /
   `Refund` / `Recover`.
7. Kill switch (devnet E2E): the owner, as the wallet's `admin`, sends the
   library `Close`: admin signature, wallet NFT burned, spend-policy script
   unregistered (its `publish` accepts only because it leaves the wallet).
   No settings delay applies. The remaining funds return to the owner and a
   later agent payment has no wallet UTxO to spend.

## Invariants

- An agent can never move more than `period_limit` of the stablecoin per
  period, nor more than `per_payment_limit` per transaction, nor pay anyone
  outside the allow list, nor take other tokens, nor more than
  `max_lovelace_outflow` ada per payment.
- The policy an agent obeys can only change through the owner's settings
  flow, and only after the apply delay.
- A payee can never receive more than has vested by the transaction's lower
  bound, except when the payer settles or agrees to a refund.
- Every release pays the fee share to `fee_to`; neither share can be paid by
  an output that also settles another escrow.
- An escrow output never drops below 2 ADA while it streams.
- The owner can stop an agent at once: `Close` needs only the admin, while
  the agent cannot remove its own limits (unregistering the spend-policy
  script is refused while the wallet still lists it).
- Amounts are positive: an agent payment moves at least one unit out of the
  wallet, a release is positive, a stream's total is positive, limits and
  the fee are non-negative and within their caps.
- The fee is floored: the payee is never paid less than its share, and the
  treasury loses strictly less than one base unit per release to rounding
  (so a release under `10000 / fee_bps` units carries no fee). Splitting a
  stream into such dust releases costs a transaction fee each, far more
  than the fee avoided.
