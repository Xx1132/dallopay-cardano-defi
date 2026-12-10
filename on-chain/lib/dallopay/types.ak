//// DalloPay on-chain types.
////
//// The agent smart wallet reuses ContractsLibrary's `WalletDatum` and
//// `WalletConfig`; the escrow reuses its `VestingDatum`. The types below are
//// the DalloPay-specific layer composed on top of them.

use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use contracts_library/vesting/types.{VestingDatum} as vesting_types

/// Spend policy an owner sets for a delegated agent. It lives in the
/// `current` field of a ContractsLibrary `Settings` UTxO, so the owner changes
/// it with the library's `Propose` / `Apply` flow and every change waits out
/// the settings `apply_delay` before an agent can use it.
pub type AgentSpendPolicy {
  /// The stablecoin the agent may pay out.
  asset_policy: PolicyId,
  asset_name: AssetName,
  /// Most stablecoin units that may leave the wallet in one transaction.
  per_payment_limit: Int,
  /// Most stablecoin units that may leave the wallet per period.
  period_limit: Int,
  /// Period length in POSIX milliseconds (86_400_000 for a daily limit).
  /// Periods are fixed `[k * period_ms, (k + 1) * period_ms)` buckets.
  period_ms: Int,
  /// Most lovelace that may leave the wallet in one transaction: enough to
  /// carry the minimum ada of the payout outputs, never the treasury.
  max_lovelace_outflow: Int,
  /// Full addresses (payment and stake part) that may receive a payout.
  allowed_recipients: List<Address>,
}

/// Mutable state the agent spend-policy script keeps in the wallet datum's
/// `spenders` map: the end of the charged period and what was spent in it.
/// `period == 0` means nothing has been spent yet.
pub type SpendState {
  period: Int,
  spent: Int,
}

/// State of one streaming escrow: a ContractsLibrary linear-vesting schedule
/// plus where each party's share of a release goes.
///
/// `schedule.beneficiary` is the payee's credential and `schedule.locker` the
/// payer's; `schedule.vesting` lists exactly one asset (the stablecoin).
pub type EscrowDatum {
  schedule: VestingDatum,
  /// Where the payee's share of every release is paid.
  payee: Address,
  /// Where the unvested remainder goes on a mutual refund.
  payer: Address,
  /// Where the protocol fee share of every release is paid.
  fee_to: Address,
  /// Protocol fee in basis points of each release (0..=`max_fee_bps`).
  fee_bps: Int,
}

/// Actions on an escrow UTxO.
pub type EscrowRedeemer {
  /// The payee streams out whatever has vested so far (split with the fee).
  Claim
  /// The payer accepts the milestone: everything left is released to the
  /// payee now (split with the fee).
  Settle
  /// Payer and payee agree to stop: the payee gets what has vested, the payer
  /// gets the rest back.
  Refund
  /// After `recovery_time` the payer recovers whatever is left (the
  /// ContractsLibrary `Cancel` rule).
  Recover
}

/// Highest protocol fee an escrow may carry: 10%.
pub const max_fee_bps = 1000

/// Basis-point denominator.
pub const bps_denominator = 10000

/// Smallest lovelace an escrow UTxO (and its continuation) must hold, so a
/// stream can never be left below the ledger's minimum ada.
pub const min_escrow_lovelace = 2000000
