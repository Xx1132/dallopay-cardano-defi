//// Streaming split-settlement escrow.
////
//// The release schedule is ContractsLibrary linear vesting: `Claim` runs the
//// library's `linear.validate_claim` unchanged (schedule, anti-merge and
//// continuation rules), `Recover` runs `linear.validate_cancel`. DalloPay adds
//// the settlement layer on top: every release is split between the payee and
//// the protocol fee address, the payer can settle a milestone early, both
//// parties can stop the stream with a fair refund, and every payout output is
//// tagged with the escrow input it settles.

use aiken/collection/list
use aiken/interval.{Finite}
use cardano/address.{Address, Credential}
use cardano/assets
use cardano/transaction.{InlineDatum, Input, Output, OutputReference, Transaction}
use contracts_library/authorization
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset} as vesting_types
use dallopay/types.{
  EscrowDatum, bps_denominator, max_fee_bps, min_escrow_lovelace,
}

/// The one asset an escrow streams, or `None` when the bundle is not exactly
/// one positive, non-ada asset.
pub fn streamed_asset(datum: EscrowDatum) -> Option<VestedAsset> {
  when datum.schedule.vesting is {
    [asset] ->
      if asset.total > 0 && asset.policy != assets.ada_policy_id {
        Some(asset)
      } else {
        None
      }
    _ -> None
  }
}

/// A well-formed escrow: one streamed asset, a schedule with
/// `start < end < recovery`, a fee within `max_fee_bps`, payout addresses that
/// match the schedule's credentials, and a fee address distinct from the payee
/// whenever a fee is charged (so the two shares cannot be paid by one output).
pub fn datum_well_formed(datum: EscrowDatum) -> Bool {
  let schedule = datum.schedule
  and {
    streamed_asset(datum) != None,
    schedule.start_time < schedule.end_time,
    schedule.end_time < schedule.recovery_time,
    datum.fee_bps >= 0,
    datum.fee_bps <= max_fee_bps,
    datum.payee.payment_credential == schedule.beneficiary,
    datum.payer.payment_credential == schedule.locker,
    datum.fee_bps == 0 || datum.fee_to != datum.payee,
  }
}

/// Split a release into `(payee_share, fee_share)`. The fee is floored, so the
/// payee never receives less than `released * (1 - fee_bps / 10000)`.
pub fn fee_split(released: Int, fee_bps: Int) -> (Int, Int) {
  let fee = released * fee_bps / bps_denominator
  (released - fee, fee)
}

/// The datum every payout output must carry: the escrow input it settles.
/// Two escrow inputs can never be satisfied by the same payout, because each
/// demands its own tag (double-satisfaction guard).
pub fn payout_tag(own_ref: OutputReference) -> Data {
  let tag: Data = own_ref
  tag
}

/// Quantity of the streamed asset paid to exactly `to` in outputs tagged with
/// `own_ref`.
pub fn paid_to(
  outputs: List<Output>,
  to: Address,
  own_ref: OutputReference,
  asset: VestedAsset,
) -> Int {
  let tag = InlineDatum(payout_tag(own_ref))
  list.foldl(
    outputs,
    0,
    fn(output, total) {
      if output.address == to && output.datum == tag {
        total + assets.quantity_of(output.value, asset.policy, asset.name)
      } else {
        total
      }
    },
  )
}

/// Exactly one transaction input sits at the escrow's payment credential:
/// one escrow per transaction, so a release can only be credited to the input
/// it came from.
pub fn single_escrow_input(inputs: List<Input>, escrow: Credential) -> Bool {
  list.count(
    inputs,
    fn(input) { input.output.address.payment_credential == escrow },
  ) == 1
}

/// Outputs at the escrow's payment credential.
pub fn escrow_outputs(outputs: List<Output>, escrow: Credential) -> List<Output> {
  list.filter(
    outputs,
    fn(output) { output.address.payment_credential == escrow },
  )
}

/// The payee and fee shares of `released` are paid, each in outputs tagged
/// with `own_ref`.
pub fn split_paid(
  datum: EscrowDatum,
  asset: VestedAsset,
  released: Int,
  own_ref: OutputReference,
  outputs: List<Output>,
) -> Bool {
  let (payee_share, fee_share) = fee_split(released, datum.fee_bps)
  and {
    paid_to(outputs, datum.payee, own_ref, asset) >= payee_share,
    fee_share == 0 || paid_to(outputs, datum.fee_to, own_ref, asset) >= fee_share,
  }
}

/// `Claim`: the library's linear-vesting claim rule, then the DalloPay layer.
/// At most one output may stay at the escrow; if one does, it is the exact
/// continuation (same address, same inline datum) and keeps at least the
/// input's lovelace and `min_escrow_lovelace`. The release (input minus
/// continuation) must be positive and is split between payee and fee address.
pub fn validate_claim(
  datum: EscrowDatum,
  own_input: Output,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  expect Some(asset) = streamed_asset(datum)
  let escrow = own_input.address.payment_credential
  let locked = assets.quantity_of(own_input.value, asset.policy, asset.name)
  let remaining =
    when escrow_outputs(self.outputs, escrow) is {
      [] -> Some(0)
      [continuation] ->
        if and {
          continuation.address == own_input.address,
          continuation.datum == own_input.datum,
          assets.lovelace_of(continuation.value) >= assets.lovelace_of(
            own_input.value,
          ),
          assets.lovelace_of(continuation.value) >= min_escrow_lovelace,
        } {
          Some(assets.quantity_of(continuation.value, asset.policy, asset.name))
        } else {
          None
        }
      _ -> None
    }
  when remaining is {
    Some(left) -> {
      let released = locked - left
      and {
        linear.validate_claim(datum.schedule, own_input, self),
        released > 0,
        split_paid(datum, asset, released, own_ref, self.outputs),
      }
    }
    None -> False
  }
}

/// `Settle`: the payer accepts the milestone and releases everything left at
/// once. Nothing may stay at the escrow, and the whole remaining stablecoin is
/// split between payee and fee address.
pub fn validate_settle(
  datum: EscrowDatum,
  own_input: Output,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  expect Some(asset) = streamed_asset(datum)
  let escrow = own_input.address.payment_credential
  let locked = assets.quantity_of(own_input.value, asset.policy, asset.name)
  and {
    authorization.is_authorized(
      datum.schedule.locker,
      self.extra_signatories,
      self.withdrawals,
    ),
    list.is_empty(escrow_outputs(self.outputs, escrow)),
    locked > 0,
    split_paid(datum, asset, locked, own_ref, self.outputs),
  }
}

/// How a mutual refund at time `now` divides `locked` stablecoin units:
/// `(to_payee, to_payer)`. The payee keeps what has vested and not yet been
/// claimed; the payer gets the unvested part back.
pub fn refund_split(
  datum: EscrowDatum,
  asset: VestedAsset,
  locked: Int,
  now: Int,
) -> (Int, Int) {
  let schedule = datum.schedule
  let unvested =
    asset.total - linear.vested_quantity(
      asset.total,
      schedule.start_time,
      schedule.end_time,
      now,
    )
  let to_payer =
    if locked < unvested {
      locked
    } else {
      unvested
    }
  (locked - to_payer, to_payer)
}

/// `Refund`: payer and payee both authorize stopping the stream. At the lower
/// bound of the validity range (the earliest moment the transaction can land,
/// so the payee is never over-paid), the vested part goes to the payee (split
/// with the fee) and the unvested part back to the payer. Nothing stays at the
/// escrow.
pub fn validate_refund(
  datum: EscrowDatum,
  own_input: Output,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  expect Some(asset) = streamed_asset(datum)
  expect Finite(now) = self.validity_range.lower_bound.bound_type
  let escrow = own_input.address.payment_credential
  let locked = assets.quantity_of(own_input.value, asset.policy, asset.name)
  let (to_payee, to_payer) = refund_split(datum, asset, locked, now)
  and {
    authorization.is_authorized(
      datum.schedule.locker,
      self.extra_signatories,
      self.withdrawals,
    ),
    authorization.is_authorized(
      datum.schedule.beneficiary,
      self.extra_signatories,
      self.withdrawals,
    ),
    list.is_empty(escrow_outputs(self.outputs, escrow)),
    to_payee == 0 || split_paid(datum, asset, to_payee, own_ref, self.outputs),
    paid_to(self.outputs, datum.payer, own_ref, asset) >= to_payer,
  }
}
