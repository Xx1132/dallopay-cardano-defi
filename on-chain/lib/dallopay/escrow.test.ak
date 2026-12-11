//// Property tests for the escrow arithmetic (aiken-lang/fuzz).

use aiken/fuzz
use cardano/address.{VerificationKey}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use dallopay/escrow
use dallopay/test_kit as kit
use dallopay/types.{EscrowDatum, max_fee_bps}

fn datum(total: Int) -> EscrowDatum {
  EscrowDatum {
    schedule: VestingDatum {
      beneficiary: VerificationKey(kit.payee_key),
      locker: VerificationKey(kit.payer_key),
      vesting: [
        VestedAsset { policy: kit.stable_policy, name: kit.stable_name, total },
      ],
      start_time: 1000,
      end_time: 11000,
      recovery_time: 21000,
    },
    payee: kit.key_address(kit.payee_key),
    payer: kit.key_address(kit.payer_key),
    fee_to: kit.key_address(kit.fee_key),
    fee_bps: 100,
  }
}

/// Splitting a release never creates or loses a unit, and the fee never
/// exceeds its share.
test prop_fee_split_conserves_value(
  (released, bps) via fuzz.both(fuzz.int_between(0, 1000000000), fuzz.int_between(0, max_fee_bps)),
) {
  let (payee, fee) = escrow.fee_split(released, bps)
  and {
    payee + fee == released,
    fee >= 0,
    fee * 10000 <= released * bps,
  }
}

/// A refund always hands out exactly what is locked, never pays the payee
/// more than has vested, and never pays the payer more than is unvested.
test prop_refund_split_is_fair(
  (claimed, now) via fuzz.both(fuzz.int_between(0, 1000), fuzz.int_between(0, 30000)),
) {
  let d = datum(1000)
  expect Some(asset) = escrow.streamed_asset(d)
  let locked = 1000 - claimed
  let (to_payee, to_payer) = escrow.refund_split(d, asset, locked, now)
  let vested =
    if now <= 1000 {
      0
    } else if now >= 11000 {
      1000
    } else {
      1000 * ( now - 1000 ) / 10000
    }
  and {
    to_payee + to_payer == locked,
    to_payee >= 0,
    to_payer >= 0,
    to_payer <= 1000 - vested,
    claimed + to_payee <= vested || to_payee == 0,
  }
}

/// Flooring the fee loses strictly less than one base unit per release:
/// `fee <= released * bps / 10000 < fee + 1`.
test prop_fee_rounding_loses_less_than_one_unit(
  (released, bps) via fuzz.both(fuzz.int_between(1, 1000000000), fuzz.int_between(0, max_fee_bps)),
) {
  let (_, fee) = escrow.fee_split(released, bps)
  and {
    fee * 10000 <= released * bps,
    released * bps < ( fee + 1 ) * 10000,
  }
}
