//// DalloPay agent spend-policy script: a delegated withdraw-0 `spender` of a
//// ContractsLibrary smart wallet.
////
//// The wallet's M-of-N floor (read from one `Settings` instance) decides which
//// agent session keys may sign; this script decides how much they may pay,
//// to whom and how often, using the policy in a second `Settings` instance
//// that only the owner can change (with the settings apply delay).
//// See `lib/dallopay/spend_policy.ak`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate, RegisterCredential, UnregisterCredential}
use cardano/transaction.{Input, Output, Transaction, placeholder}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/smart_wallet/types.{WalletDatum} as wallet_types
use contracts_library/smart_wallet/withdrawal
use dallopay/spend_policy
use dallopay/test_kit as kit
use dallopay/types.{AgentSpendPolicy, SpendState} as dallopay_types

validator agent_spend_policy(
  wallet: Credential,
  wallet_token_name: AssetName,
  policy_settings_policy: PolicyId,
  policy_settings_token_name: AssetName,
) {
  // Registration validates the initial counter stored in the wallet datum;
  // unregistration is accepted only when the script leaves the wallet.
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      spend_policy.initial_state_valid,
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    let policy =
      spend_policy.read_policy(
        self,
        policy_settings_policy,
        policy_settings_token_name,
      )
    spend_policy.validate_spend(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      policy,
    )
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------------------------- tests
//
// Policy: up to 100 tDUSD per payment, 250 tDUSD per day, at most 2 ADA of the
// wallet's lovelace per payment, payouts only to the merchant. The wallet holds
// 10 ADA + 1000 tDUSD + its NFT; the agent pays fees from its own UTxO and
// takes its change back, which must not count as a payout.

const day = 86400000

fn policy() -> AgentSpendPolicy {
  AgentSpendPolicy {
    asset_policy: kit.stable_policy,
    asset_name: kit.stable_name,
    per_payment_limit: 100,
    period_limit: 250,
    period_ms: day,
    max_lovelace_outflow: 2000000,
    allowed_recipients: [kit.key_address(kit.merchant_key)],
  }
}

fn settings_input(value: Data) -> Input {
  kit.input(
    kit.ref(kit.tx_b, 7),
    kit.output(
      kit.script_address(kit.settings_script),
      assets.from_lovelace(2000000)
        |> assets.add(kit.settings_policy, kit.settings_token, 1),
      SettingsDatum { current: value, next: None, next_apply: None },
    ),
  )
}

fn wallet_value(lovelace: Int, stable: Int) -> assets.Assets {
  kit.stable(lovelace, stable)
    |> assets.add(kit.wallet_hash, kit.wallet_token, 1)
}

fn wallet_output(lovelace: Int, stable: Int, state: SpendState) -> Output {
  let data: Data = state
  kit.output(
    kit.script_address(kit.wallet_hash),
    wallet_value(lovelace, stable),
    WalletDatum { spenders: [Pair(kit.spender_hash, data)], depositors: [] },
  )
}

fn agent_change() -> Output {
  kit.plain_output(kit.key_address(kit.agent_key), assets.from_lovelace(5000000))
}

fn merchant_payout(lovelace: Int, stable: Int) -> Output {
  kit.plain_output(kit.key_address(kit.merchant_key), kit.stable(lovelace, stable))
}

/// The agent pays the merchant 100 tDUSD (with 1.5 ADA min-UTxO) on day 0.
fn pay_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      kit.input(kit.ref(kit.tx_a, 0), wallet_output(10000000, 1000, SpendState(0, 0))),
      kit.input(kit.ref(kit.tx_a, 1), agent_change()),
    ],
    reference_inputs: [settings_input(policy())],
    outputs: [
      merchant_payout(1500000, 100),
      wallet_output(8500000, 900, SpendState(day, 100)),
      agent_change(),
    ],
    validity_range: kit.between(1000, 2000),
    extra_signatories: [kit.agent_key],
  }
}

fn withdraw(tx: Transaction) -> Bool {
  agent_spend_policy.withdraw(
    Script(kit.wallet_hash),
    kit.wallet_token,
    kit.settings_policy,
    kit.settings_token,
    Void,
    Script(kit.spender_hash),
    tx,
  )
}

/// Replace the wallet input (state before) and wallet output (state after).
fn with_wallet(
  tx: Transaction,
  before: SpendState,
  after: Output,
  rest: List<Output>,
) -> Transaction {
  Transaction {
    ..tx,
    inputs: [
      kit.input(kit.ref(kit.tx_a, 0), wallet_output(10000000, 1000, before)),
      kit.input(kit.ref(kit.tx_a, 1), agent_change()),
    ],
    outputs: [after, ..rest],
  }
}

// ---- happy paths

test agent_pays_within_limits() {
  withdraw(pay_tx())
}

test agent_accumulates_within_the_day() {
  // 100 already spent today, 100 more: 200 <= 250.
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(day, 100),
      wallet_output(8500000, 900, SpendState(day, 200)),
      [merchant_payout(1500000, 100), agent_change()],
    )
  withdraw(tx)
}

test agent_period_rolls_over_next_day() {
  // Yesterday's 250 does not count: the new period starts from zero.
  let tx =
    Transaction {
      ..with_wallet(
        pay_tx(),
        SpendState(day, 250),
        wallet_output(8500000, 900, SpendState(2 * day, 100)),
        [merchant_payout(1500000, 100), agent_change()],
      ),
      validity_range: kit.between(day + 1000, day + 2000),
    }
  withdraw(tx)
}

// ---- limit attacks

test agent_over_per_payment_limit_fails() fail {
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(0, 0),
      wallet_output(8500000, 850, SpendState(day, 150)),
      [merchant_payout(1500000, 150), agent_change()],
    )
  withdraw(tx)
}

test agent_over_daily_limit_fails() fail {
  // 200 already spent today + 100 = 300 > 250.
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(day, 200),
      wallet_output(8500000, 900, SpendState(day, 300)),
      [merchant_payout(1500000, 100), agent_change()],
    )
  withdraw(tx)
}

test agent_resetting_counter_fails() fail {
  // Same period, but the next state forgets what was already spent.
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(day, 200),
      wallet_output(8500000, 900, SpendState(day, 100)),
      [merchant_payout(1500000, 100), agent_change()],
    )
  withdraw(tx)
}

test agent_validity_spanning_two_days_fails() fail {
  // A range that crosses the period boundary could be charged to either day.
  withdraw(Transaction { ..pay_tx(), validity_range: kit.between(day - 1000, day + 1000) })
}

test agent_without_upper_bound_fails() fail {
  withdraw(Transaction { ..pay_tx(), validity_range: kit.from(1000) })
}

test agent_rewinding_to_an_old_period_fails() fail {
  // The stored period is day 2; a tx dated on day 1 cannot charge day 1 again.
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(2 * day, 250),
      wallet_output(8500000, 900, SpendState(day, 100)),
      [merchant_payout(1500000, 100), agent_change()],
    )
  withdraw(tx)
}

// ---- recipient / value attacks

test agent_paying_unlisted_recipient_fails() fail {
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(0, 0),
      wallet_output(8500000, 900, SpendState(day, 100)),
      [
        kit.plain_output(kit.key_address(kit.intruder_key), kit.stable(1500000, 100)),
        agent_change(),
      ],
    )
  withdraw(tx)
}

test agent_paying_itself_fails() fail {
  // The agent's change output may carry ada, never the stablecoin.
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(0, 0),
      wallet_output(8500000, 900, SpendState(day, 100)),
      [kit.plain_output(kit.key_address(kit.agent_key), kit.stable(6500000, 100))],
    )
  withdraw(tx)
}

test agent_draining_ada_fails() fail {
  // 100 tDUSD to the merchant, but 6 ADA leave the wallet (> 2 ADA budget).
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(0, 0),
      wallet_output(4000000, 900, SpendState(day, 100)),
      [merchant_payout(1500000, 100), agent_change(), agent_change()],
    )
  withdraw(tx)
}

test agent_moving_other_tokens_fails() fail {
  // The wallet also holds another token; the agent may not move it.
  let fresh: Data = SpendState(0, 0)
  let rich =
    kit.output(
      kit.script_address(kit.wallet_hash),
      wallet_value(10000000, 1000) |> assets.add(kit.other_policy, "NFT", 1),
      WalletDatum {
        spenders: [Pair(kit.spender_hash, fresh)],
        depositors: [],
      },
    )
  let tx =
    Transaction {
      ..pay_tx(),
      inputs: [
        kit.input(kit.ref(kit.tx_a, 0), rich),
        kit.input(kit.ref(kit.tx_a, 1), agent_change()),
      ],
      outputs: [
        merchant_payout(1500000, 100),
        wallet_output(8500000, 900, SpendState(day, 100)),
        kit.plain_output(
          kit.key_address(kit.agent_key),
          assets.from_lovelace(5000000) |> assets.add(kit.other_policy, "NFT", 1),
        ),
      ],
    }
  withdraw(tx)
}

test agent_paying_nothing_fails() fail {
  // A spend that moves no stablecoin is not a payment (no free ada moves).
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(0, 0),
      wallet_output(8500000, 1000, SpendState(day, 0)),
      [kit.plain_output(kit.key_address(kit.merchant_key), assets.from_lovelace(1500000)), agent_change()],
    )
  withdraw(tx)
}

test agent_hiding_outflow_in_a_deposit_fails() fail {
  // A stake registration deposit would be refunded to whoever unregisters it.
  let tx =
    Transaction {
      ..pay_tx(),
      certificates: [
        RegisterCredential { credential: Script(kit.other_policy), deposit: Never },
      ],
    }
  withdraw(tx)
}

// ---- settings attacks

test agent_without_policy_settings_fails() fail {
  withdraw(Transaction { ..pay_tx(), reference_inputs: [] })
}

test agent_with_policy_from_another_settings_token_fails() fail {
  // A look-alike settings UTxO under another policy is ignored, so no policy.
  let generous: Data =
    AgentSpendPolicy { ..policy(), per_payment_limit: 1000000, period_limit: 1000000 }
  let fake =
    kit.input(
      kit.ref(kit.tx_b, 8),
      kit.output(
        kit.script_address(kit.settings_script),
        assets.from_lovelace(2000000) |> assets.add(kit.other_policy, kit.settings_token, 1),
        SettingsDatum {
          current: generous,
          next: None,
          next_apply: None,
        },
      ),
    )
  withdraw(Transaction { ..pay_tx(), reference_inputs: [fake] })
}

test agent_with_malformed_policy_fails() fail {
  let broken = AgentSpendPolicy { ..policy(), allowed_recipients: [] }
  withdraw(Transaction { ..pay_tx(), reference_inputs: [settings_input(broken)] })
}

// ---- policy validation and publish

test policy_data_valid_accepts_the_policy() {
  spend_policy.policy_data_valid(policy())
}

test policy_with_period_below_payment_limit_is_rejected() {
  !spend_policy.policy_valid(AgentSpendPolicy { ..policy(), period_limit: 50 })
}

test policy_paying_ada_is_rejected() {
  !spend_policy.policy_valid(AgentSpendPolicy { ..policy(), asset_policy: "" })
}

test policy_data_of_another_shape_fails() fail {
  spend_policy.policy_data_valid(SpendState(0, 0))
}

test initial_state_must_be_zero() {
  spend_policy.initial_state_valid(SpendState(0, 0)) && !spend_policy.initial_state_valid(
    SpendState(day, 10),
  )
}

// ---- zero and negative amounts

test agent_with_negative_outflow_fails() fail {
  // The "payment" puts stablecoin into the wallet (token_out = -50): a spend
  // must move a positive amount out, so it cannot be used to rewrite the
  // counter or move ada for free.
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(0, 0),
      wallet_output(8500000, 1050, SpendState(day, 0)),
      [kit.plain_output(kit.key_address(kit.merchant_key), assets.from_lovelace(1500000)), agent_change()],
    )
  withdraw(tx)
}

test agent_counter_credited_below_payment_fails() fail {
  // 100 leave the wallet but the counter records 1: under-reporting the
  // payment would let later payments exceed the daily limit.
  let tx =
    with_wallet(
      pay_tx(),
      SpendState(0, 0),
      wallet_output(8500000, 900, SpendState(day, 1)),
      [merchant_payout(1500000, 100), agent_change()],
    )
  withdraw(tx)
}

test policy_with_zero_or_negative_limits_is_rejected() {
  and {
    !spend_policy.policy_valid(AgentSpendPolicy { ..policy(), per_payment_limit: 0 }),
    !spend_policy.policy_valid(
      AgentSpendPolicy { ..policy(), per_payment_limit: -100, period_limit: -100 },
    ),
    !spend_policy.policy_valid(AgentSpendPolicy { ..policy(), period_ms: 0 }),
    !spend_policy.policy_valid(AgentSpendPolicy { ..policy(), period_ms: -day }),
    !spend_policy.policy_valid(AgentSpendPolicy { ..policy(), max_lovelace_outflow: -1 }),
  }
}

// ---- kill switch: the owner closes the wallet at once
//
// The owner is the wallet's `admin`. `Close` needs only the admin's signature
// (no settings delay): it burns the wallet NFT, releases the funds and
// unregisters the spend-policy script. Every later agent payment has no wallet
// to spend from.

fn closed_wallet_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [kit.input(kit.ref(kit.tx_a, 0), wallet_output(10000000, 650, SpendState(day, 350)))],
    outputs: [kit.plain_output(kit.key_address(kit.owner_key), kit.stable(10000000, 650))],
    mint: assets.from_asset(kit.wallet_hash, kit.wallet_token, -1),
    certificates: [UnregisterCredential { credential: Script(kit.spender_hash), refund: Never }],
    extra_signatories: [kit.owner_key],
  }
}

fn publish(certificate: Certificate, tx: Transaction) -> Bool {
  agent_spend_policy.publish(
    Script(kit.wallet_hash),
    kit.wallet_token,
    kit.settings_policy,
    kit.settings_token,
    Void,
    certificate,
    tx,
  )
}

test kill_switch_close_unregisters_spend_policy() {
  publish(
    UnregisterCredential { credential: Script(kit.spender_hash), refund: Never },
    closed_wallet_tx(),
  )
}

test spend_policy_refuses_unregistering_while_wallet_lives() fail {
  // The agent cannot drop its own limits: unregistering is accepted only when
  // the script leaves the wallet (wallet closed or script removed).
  let tx =
    Transaction {
      ..pay_tx(),
      certificates: [UnregisterCredential { credential: Script(kit.spender_hash), refund: Never }],
    }
  publish(
    UnregisterCredential { credential: Script(kit.spender_hash), refund: Never },
    tx,
  )
}

test agent_payment_after_kill_switch_fails() fail {
  // After `Close` there is no wallet UTxO carrying the NFT: the agent's
  // payment has no state to read and the spend-policy script fails.
  let tx =
    Transaction {
      ..pay_tx(),
      inputs: [kit.input(kit.ref(kit.tx_a, 1), agent_change())],
      outputs: [merchant_payout(1500000, 100), agent_change()],
    }
  withdraw(tx)
}
