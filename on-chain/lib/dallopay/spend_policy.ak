//// Agent spend policy: the rules a delegated agent key must follow when it
//// pays out of a ContractsLibrary smart wallet.
////
//// The policy itself sits in a ContractsLibrary `Settings` UTxO (read here as a
//// reference input), and the script that enforces it runs as one of the
//// wallet's delegated withdraw-0 `spenders`, keeping its period counter in the
//// wallet datum like the library's `lovelace_spending_period_limit`.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Output, Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/withdrawal
use contracts_library/smart_wallet/withdrawal_scripts/hidden_outflow_logic.{
  no_hidden_outflows,
}
use dallopay/types.{AgentSpendPolicy, SpendState}

/// A policy an owner may apply: positive limits, a period limit no smaller
/// than the per-payment limit, a positive period, a non-negative ada budget,
/// at least one recipient, and a real token (not ada) as the paid asset.
pub fn policy_valid(policy: AgentSpendPolicy) -> Bool {
  and {
    policy.per_payment_limit > 0,
    policy.period_limit >= policy.per_payment_limit,
    policy.period_ms > 0,
    policy.max_lovelace_outflow >= 0,
    !list.is_empty(policy.allowed_recipients),
    policy.asset_policy != assets.ada_policy_id,
  }
}

/// The `validate_datum` predicate of the policy `Settings` instance: a value
/// can be launched, proposed or applied only if it decodes to a valid policy.
/// A value of another shape fails the transaction.
pub fn policy_data_valid(data: Data) -> Bool {
  expect policy: AgentSpendPolicy = data
  policy_valid(policy)
}

/// The state a wallet must store when it adds the spend-policy script.
pub fn initial_state_valid(data: Data) -> Bool {
  expect state: SpendState = data
  state.period == 0 && state.spent == 0
}

/// Read the live policy from the `Settings` reference input that holds the
/// settings NFT `(settings_policy, settings_token_name)`. Both come from the
/// script parameters, never from the transaction, so only the genuine
/// settings instance can supply the policy.
pub fn read_policy(
  self: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> AgentSpendPolicy {
  let settings = get_settings_datum(self, settings_policy, settings_token_name)
  expect policy: AgentSpendPolicy = settings.current
  policy
}

/// End of the fixed `[start, end)` period containing `time`.
pub fn period_end(time: Int, period_ms: Int) -> Int {
  ( time / period_ms + 1 ) * period_ms
}

/// Every asset other than ada and the paid stablecoin that was on the wallet
/// input is still on the wallet output, in at least the same quantity (this
/// keeps the wallet NFT and any other token where it is).
pub fn other_assets_kept(
  input: Assets,
  output: Assets,
  asset_policy: PolicyId,
  asset_name: AssetName,
) -> Bool {
  list.all(
    assets.flatten(input),
    fn(entry) {
      let (policy, name, quantity) = entry
      or {
        policy == assets.ada_policy_id,
        policy == asset_policy && name == asset_name,
        assets.quantity_of(output, policy, name) >= quantity,
      }
    },
  )
}

/// Every output that receives the stablecoin outside the wallet sits at an
/// allowed full address. Outputs without the stablecoin (the agent's own fee
/// change, for example) are not payouts: ada leaving the wallet is bounded by
/// `max_lovelace_outflow` and other tokens cannot leave at all.
///
/// This differs from the library's `only_allowed_recipients`, which treats
/// every non-wallet output as a payout: with a delegated agent paying its own
/// fees, its change output would then have to be allow-listed, letting the
/// agent pay itself.
pub fn stablecoin_recipients_allowed(
  outputs: List<Output>,
  wallet: Credential,
  asset_policy: PolicyId,
  asset_name: AssetName,
  allowed: List<Address>,
) -> Bool {
  list.all(
    outputs,
    fn(output) {
      or {
        output.address.payment_credential == wallet,
        assets.quantity_of(output.value, asset_policy, asset_name) == 0,
        list.has(allowed, output.address),
      }
    },
  )
}

/// Validate one agent payment out of the wallet at `wallet`:
///
/// - the validity range is finite and inside one policy period;
/// - between 1 and `per_payment_limit` stablecoin units leave the wallet, and
///   the period total stays within `period_limit`;
/// - at most `max_lovelace_outflow` lovelace leaves the wallet, and no other
///   token does;
/// - every stablecoin payout goes to an allowed address, and nothing leaves
///   through deposits, proposals or donations;
/// - the period counter in the wallet datum advances exactly.
pub fn validate_spend(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  own_hash: ScriptHash,
  policy: AgentSpendPolicy,
) -> Bool {
  expect Finite(lower) = self.validity_range.lower_bound.bound_type
  expect Finite(upper) = self.validity_range.upper_bound.bound_type
  expect current: SpendState =
    withdrawal.own_withdrawal_data_in(self, wallet, wallet_token_name, own_hash)
  expect next: SpendState =
    withdrawal.own_withdrawal_data(self, wallet, wallet_token_name, own_hash)
  let input =
    sum_at_credential(
      list.map(self.inputs, fn(input) { input.output }),
      wallet,
      wallet_token_name,
    )
  let output = sum_at_credential(self.outputs, wallet, wallet_token_name)
  let token_out =
    assets.quantity_of(input, policy.asset_policy, policy.asset_name) - assets.quantity_of(
      output,
      policy.asset_policy,
      policy.asset_name,
    )
  let lovelace_out = assets.lovelace_of(input) - assets.lovelace_of(output)
  let period = period_end(lower, policy.period_ms)
  let same_period =
    if self.validity_range.upper_bound.is_inclusive {
      upper < period
    } else {
      upper <= period
    }
  let carried =
    if current.period == period {
      current.spent
    } else {
      0
    }
  and {
    policy_valid(policy),
    lower >= 0,
    same_period,
    period >= current.period,
    token_out > 0,
    token_out <= policy.per_payment_limit,
    carried + token_out <= policy.period_limit,
    lovelace_out <= policy.max_lovelace_outflow,
    other_assets_kept(input, output, policy.asset_policy, policy.asset_name),
    stablecoin_recipients_allowed(
      self.outputs,
      wallet,
      policy.asset_policy,
      policy.asset_name,
      policy.allowed_recipients,
    ),
    no_hidden_outflows(self),
    next.period == period,
    next.spent == carried + token_out,
  }
}
