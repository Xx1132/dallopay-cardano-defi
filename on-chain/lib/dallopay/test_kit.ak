//// Fixtures shared by the validator tests. Not used by any validator.

use aiken/interval.{Finite, Interval, IntervalBound, PositiveInfinity}
use cardano/address.{Address, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{InlineDatum, Input, Output, OutputReference}

pub const payer_key = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const payee_key = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const fee_key = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const agent_key = #"abababababababababababababababababababababababababababab"

pub const owner_key = #"cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"

pub const merchant_key = #"dededededededededededededededededededededededededededede"

pub const intruder_key = #"efefefefefefefefefefefefefefefefefefefefefefefefefefefef"

pub const stable_policy = #"d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0d0"

pub const stable_name = "tDUSD"

pub const other_policy = #"0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f"

pub const escrow_hash = #"e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"

pub const wallet_hash = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const wallet_token = "WALLET"

pub const spender_hash = #"5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e"

pub const settings_policy = #"c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"

pub const settings_script = #"c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2"

pub const settings_token = "settings"

pub const tx_a = #"0000000000000000000000000000000000000000000000000000000000000000"

pub const tx_b = #"1111111111111111111111111111111111111111111111111111111111111111"

pub fn ref(id: ByteArray, ix: Int) -> OutputReference {
  OutputReference { transaction_id: id, output_index: ix }
}

pub fn key_address(key: ByteArray) -> Address {
  from_verification_key(key)
}

pub fn script_address(hash: ByteArray) -> Address {
  from_script(hash)
}

/// `lovelace` ada plus `quantity` test stablecoin.
pub fn stable(lovelace: Int, quantity: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(stable_policy, stable_name, quantity)
}

pub fn output(address: Address, value: Assets, datum: Data) -> Output {
  Output {
    address,
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

pub fn plain_output(address: Address, value: Assets) -> Output {
  Output {
    address,
    value,
    datum: transaction.NoDatum,
    reference_script: None,
  }
}

pub fn input(at: OutputReference, out: Output) -> Input {
  Input { output_reference: at, output: out }
}

/// `[lower, upper)` with both bounds finite.
pub fn between(lower: Int, upper: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lower), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(upper), is_inclusive: False },
  }
}

/// `[lower, +inf)`.
pub fn from(lower: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lower), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: PositiveInfinity,
      is_inclusive: True,
    },
  }
}
