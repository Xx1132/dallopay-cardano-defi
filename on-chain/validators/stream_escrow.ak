//// DalloPay streaming split-settlement escrow (spend validator).
////
//// A payer locks a stablecoin under a ContractsLibrary linear-vesting
//// schedule. The payee streams it out as it vests (`Claim`), the payer can
//// release the rest early when a milestone is met (`Settle`), both can stop
//// it with a fair split (`Refund`), and after `recovery_time` the payer can
//// recover what is left (`Recover`). Every release pays the protocol fee
//// share to `fee_to`. See `lib/dallopay/escrow.ak`.

use cardano/address.{VerificationKey}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use dallopay/escrow.{payout_tag}
use dallopay/test_kit as kit
use dallopay/types.{Claim, EscrowDatum, EscrowRedeemer, Recover, Refund, Settle}

validator stream_escrow {
  spend(
    datum: Option<EscrowDatum>,
    redeemer: EscrowRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(escrow_datum) = datum
    expect Some(own_input) = find_input(self.inputs, own_ref)
    // Datum integrity: only inline datums, never a datum hash.
    expect InlineDatum(_) = own_input.output.datum
    // Double satisfaction: one escrow per transaction, and every payout output
    // is tagged with this input's reference (see `escrow.paid_to`).
    expect
      escrow.single_escrow_input(
        self.inputs,
        own_input.output.address.payment_credential,
      )
    when redeemer is {
      Claim ->
        escrow.datum_well_formed(escrow_datum) && escrow.validate_claim(
          escrow_datum,
          own_input.output,
          own_ref,
          self,
        )
      Settle ->
        escrow.datum_well_formed(escrow_datum) && escrow.validate_settle(
          escrow_datum,
          own_input.output,
          own_ref,
          self,
        )
      Refund ->
        escrow.datum_well_formed(escrow_datum) && escrow.validate_refund(
          escrow_datum,
          own_input.output,
          own_ref,
          self,
        )
      // The library rule alone, so even a malformed lock can be recovered by
      // the payer once `recovery_time` has passed.
      Recover -> linear.validate_cancel(escrow_datum.schedule, self)
    }
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------------------------- tests
//
// Schedule: 1000 tDUSD vesting linearly from t=1000 to t=11000, recoverable
// by the payer from t=21000, 1% (100 bps) protocol fee. At t=6000 exactly half
// (500) has vested; a claim then releases 500 = 495 to the payee + 5 fee.

fn schedule() -> VestingDatum {
  VestingDatum {
    beneficiary: VerificationKey(kit.payee_key),
    locker: VerificationKey(kit.payer_key),
    vesting: [
      VestedAsset { policy: kit.stable_policy, name: kit.stable_name, total: 1000 },
    ],
    start_time: 1000,
    end_time: 11000,
    recovery_time: 21000,
  }
}

fn escrow_datum() -> EscrowDatum {
  EscrowDatum {
    schedule: schedule(),
    payee: kit.key_address(kit.payee_key),
    payer: kit.key_address(kit.payer_key),
    fee_to: kit.key_address(kit.fee_key),
    fee_bps: 100,
  }
}

fn own_ref() -> OutputReference {
  kit.ref(kit.tx_a, 0)
}

fn escrow_output(datum: EscrowDatum, lovelace: Int, quantity: Int) -> Output {
  kit.output(
    kit.script_address(kit.escrow_hash),
    kit.stable(lovelace, quantity),
    datum,
  )
}

fn escrow_input(datum: EscrowDatum, quantity: Int) -> Input {
  kit.input(own_ref(), escrow_output(datum, 2000000, quantity))
}

/// A payout of `quantity` tDUSD to `key`, tagged with the escrow input.
fn payout(key: ByteArray, quantity: Int) -> Output {
  kit.output(
    kit.key_address(key),
    kit.stable(1500000, quantity),
    payout_tag(own_ref()),
  )
}

/// Claim at t=6000 by the payee: continuation keeps 500, payee gets 495,
/// fee address gets 5.
fn claim_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [escrow_input(escrow_datum(), 1000)],
    outputs: [
      escrow_output(escrow_datum(), 2000000, 500),
      payout(kit.payee_key, 495),
      payout(kit.fee_key, 5),
    ],
    validity_range: kit.between(6000, 6100),
    extra_signatories: [kit.payee_key],
  }
}

fn spend(tx: Transaction, redeemer: EscrowRedeemer) -> Bool {
  stream_escrow.spend(Some(escrow_datum()), redeemer, own_ref(), tx)
}

// ---- Claim: happy paths

test claim_streams_vested_half_with_fee_split() {
  spend(claim_tx(), Claim)
}

test claim_less_than_vested_is_allowed() {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 800),
        payout(kit.payee_key, 198),
        payout(kit.fee_key, 2),
      ],
    }
  spend(tx, Claim)
}

test claim_everything_after_end_needs_no_continuation() {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [payout(kit.payee_key, 990), payout(kit.fee_key, 10)],
      validity_range: kit.between(11000, 11100),
    }
  spend(tx, Claim)
}

// ---- Claim: attacks

test claim_more_than_vested_fails() fail {
  // Continuation keeps 400 at t=6000, but 500 is still unvested.
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 400),
        payout(kit.payee_key, 594),
        payout(kit.fee_key, 6),
      ],
    }
  spend(tx, Claim)
}

test claim_at_slot_boundary_before_start_fails() fail {
  // Lower bound exactly at start_time: nothing has vested yet.
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 999),
        payout(kit.payee_key, 1),
      ],
      validity_range: kit.between(1000, 1100),
    }
  spend(tx, Claim)
}

test claim_without_lower_bound_fails() fail {
  let tx = Transaction { ..claim_tx(), validity_range: placeholder.validity_range }
  spend(tx, Claim)
}

test claim_without_payee_signature_fails() fail {
  spend(Transaction { ..claim_tx(), extra_signatories: [kit.intruder_key] }, Claim)
}

test claim_skipping_fee_fails() fail {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 500),
        payout(kit.payee_key, 500),
      ],
    }
  spend(tx, Claim)
}

test claim_with_untagged_payout_fails() fail {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 500),
        kit.plain_output(kit.key_address(kit.payee_key), kit.stable(1500000, 495)),
        payout(kit.fee_key, 5),
      ],
    }
  spend(tx, Claim)
}

test claim_paying_payee_share_elsewhere_fails() fail {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 500),
        payout(kit.intruder_key, 495),
        payout(kit.fee_key, 5),
      ],
    }
  spend(tx, Claim)
}

test claim_double_satisfaction_with_second_escrow_fails() fail {
  // A second escrow input with the same terms would let one set of payouts
  // settle two releases; only one escrow input is allowed per transaction.
  let tx =
    Transaction {
      ..claim_tx(),
      inputs: [
        escrow_input(escrow_datum(), 1000),
        kit.input(kit.ref(kit.tx_b, 0), escrow_output(escrow_datum(), 2000000, 1000)),
      ],
    }
  spend(tx, Claim)
}

test claim_continuation_below_min_ada_fails() fail {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 1000000, 500),
        payout(kit.payee_key, 495),
        payout(kit.fee_key, 5),
      ],
    }
  spend(tx, Claim)
}

test claim_continuation_with_rewritten_datum_fails() fail {
  let rewritten = EscrowDatum { ..escrow_datum(), fee_to: kit.key_address(kit.intruder_key) }
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(rewritten, 2000000, 500),
        payout(kit.payee_key, 495),
        payout(kit.fee_key, 5),
      ],
    }
  spend(tx, Claim)
}

test claim_splitting_continuation_in_two_fails() fail {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 500),
        escrow_output(escrow_datum(), 2000000, 500),
        payout(kit.payee_key, 495),
        payout(kit.fee_key, 5),
      ],
    }
  spend(tx, Claim)
}

test claim_from_datum_hash_input_fails() fail {
  let hashed =
    Output {
      ..escrow_output(escrow_datum(), 2000000, 1000),
      datum: DatumHash(#"0011223344556677889900112233445566778899001122334455667788990011"),
    }
  let tx = Transaction { ..claim_tx(), inputs: [kit.input(own_ref(), hashed)] }
  spend(tx, Claim)
}

test claim_with_fee_above_cap_fails() fail {
  let greedy = EscrowDatum { ..escrow_datum(), fee_bps: 2000 }
  let tx =
    Transaction {
      ..claim_tx(),
      inputs: [escrow_input(greedy, 1000)],
      outputs: [
        escrow_output(greedy, 2000000, 500),
        payout(kit.payee_key, 400),
        payout(kit.fee_key, 100),
      ],
    }
  stream_escrow.spend(Some(greedy), Claim, own_ref(), tx)
}

// ---- Settle (milestone accepted by the payer)

fn settle_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [escrow_input(escrow_datum(), 1000)],
    outputs: [payout(kit.payee_key, 990), payout(kit.fee_key, 10)],
    extra_signatories: [kit.payer_key],
  }
}

test settle_releases_everything_to_payee() {
  spend(settle_tx(), Settle)
}

test settle_signed_by_payee_alone_fails() fail {
  spend(Transaction { ..settle_tx(), extra_signatories: [kit.payee_key] }, Settle)
}

test settle_leaving_funds_at_escrow_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 500),
        payout(kit.payee_key, 495),
        payout(kit.fee_key, 5),
      ],
    }
  spend(tx, Settle)
}

test settle_short_paying_payee_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(),
      outputs: [payout(kit.payee_key, 900), payout(kit.fee_key, 10)],
    }
  spend(tx, Settle)
}

// ---- Refund (both parties stop the stream)

fn refund_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [escrow_input(escrow_datum(), 1000)],
    outputs: [
      payout(kit.payee_key, 495),
      payout(kit.fee_key, 5),
      payout(kit.payer_key, 500),
    ],
    validity_range: kit.between(6000, 6100),
    extra_signatories: [kit.payer_key, kit.payee_key],
  }
}

test refund_splits_vested_and_unvested() {
  spend(refund_tx(), Refund)
}

test refund_after_partial_claim_accounts_for_claimed_part() {
  // 300 were already claimed; at t=6000, 500 is unvested, so the payer gets
  // 500 back and the payee the remaining vested 200 (198 + 2 fee).
  let tx =
    Transaction {
      ..refund_tx(),
      inputs: [escrow_input(escrow_datum(), 700)],
      outputs: [
        payout(kit.payee_key, 198),
        payout(kit.fee_key, 2),
        payout(kit.payer_key, 500),
      ],
    }
  spend(tx, Refund)
}

test refund_signed_by_payer_alone_fails() fail {
  spend(Transaction { ..refund_tx(), extra_signatories: [kit.payer_key] }, Refund)
}

test refund_short_changing_payer_fails() fail {
  let tx =
    Transaction {
      ..refund_tx(),
      outputs: [
        payout(kit.payee_key, 594),
        payout(kit.fee_key, 6),
        payout(kit.payer_key, 400),
      ],
    }
  spend(tx, Refund)
}

// ---- Recover (library cancel rule, after recovery_time)

fn recover_tx(from: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [escrow_input(escrow_datum(), 1000)],
    outputs: [kit.plain_output(kit.key_address(kit.payer_key), kit.stable(2000000, 1000))],
    validity_range: kit.from(from),
    extra_signatories: [kit.payer_key],
  }
}

test recover_after_recovery_time() {
  spend(recover_tx(21001), Recover)
}

test recover_at_recovery_boundary_fails() fail {
  // The whole validity range must lie strictly after recovery_time.
  spend(recover_tx(21000), Recover)
}

test recover_by_payee_fails() fail {
  spend(Transaction { ..recover_tx(21001), extra_signatories: [kit.payee_key] }, Recover)
}

// ---- Pure helpers

test fee_split_floors_the_fee() {
  escrow.fee_split(999, 100) == (990, 9) && escrow.fee_split(500, 0) == (500, 0)
}

test refund_split_before_start_returns_everything() {
  expect Some(asset) = escrow.streamed_asset(escrow_datum())
  escrow.refund_split(escrow_datum(), asset, 1000, 500) == (0, 1000)
}

test datum_with_two_assets_is_malformed() {
  let two =
    EscrowDatum {
      ..escrow_datum(),
      schedule: VestingDatum {
        ..schedule(),
        vesting: [
          VestedAsset { policy: kit.other_policy, name: "A", total: 1 },
          VestedAsset { policy: kit.stable_policy, name: kit.stable_name, total: 1 },
        ],
      },
    }
  !escrow.datum_well_formed(two)
}

test datum_with_fee_to_payee_is_malformed() {
  !escrow.datum_well_formed(
    EscrowDatum { ..escrow_datum(), fee_to: kit.key_address(kit.payee_key) },
  )
}

test datum_with_payee_address_not_matching_beneficiary_is_malformed() {
  !escrow.datum_well_formed(
    EscrowDatum { ..escrow_datum(), payee: kit.key_address(kit.intruder_key) },
  )
}

// ---- zero and negative amounts

test claim_releasing_nothing_fails() fail {
  // The continuation keeps all 1000: a zero release is not a claim.
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [escrow_output(escrow_datum(), 2000000, 1000)],
    }
  spend(tx, Claim)
}

test claim_with_continuation_gaining_tokens_fails() fail {
  // A negative release (the continuation holds more than the input) cannot
  // turn the split around.
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [escrow_output(escrow_datum(), 2000000, 1100)],
    }
  spend(tx, Claim)
}

test settle_with_nothing_locked_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(),
      inputs: [escrow_input(escrow_datum(), 0)],
      outputs: [],
    }
  spend(tx, Settle)
}

test datum_with_zero_or_negative_total_is_malformed() {
  let with_total =
    fn(total) {
      EscrowDatum {
        ..escrow_datum(),
        schedule: VestingDatum {
          ..schedule(),
          vesting: [VestedAsset { policy: kit.stable_policy, name: kit.stable_name, total }],
        },
      }
    }
  !escrow.datum_well_formed(with_total(0)) && !escrow.datum_well_formed(
    with_total(-1000),
  )
}

test datum_with_negative_fee_is_malformed() {
  !escrow.datum_well_formed(EscrowDatum { ..escrow_datum(), fee_bps: -100 })
}

// ---- fee rounding (1% fee)
//
// The fee is floored (the payee is never paid less than its share), so a
// release under 100 units at 100 bps carries no fee. That loses less than one
// base unit (0.000001 tDUSD) per release, while each release costs a
// transaction fee of roughly 0.2 ADA: splitting a stream into dust claims to
// dodge the fee costs far more than it saves. What cannot happen is paying
// less than the floored fee (below) or a fee above the cap (`max_fee_bps`).

test claim_dust_release_rounds_fee_down_to_zero() {
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 901),
        payout(kit.payee_key, 99),
      ],
    }
  spend(tx, Claim)
}

test claim_shaving_one_unit_off_the_floored_fee_fails() fail {
  // 500 released: the fee is 5; paying 4 (and 496 to the payee) fails.
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 500),
        payout(kit.payee_key, 496),
        payout(kit.fee_key, 4),
      ],
    }
  spend(tx, Claim)
}

test claim_one_unit_above_fee_threshold_pays_the_fee() fail {
  // 100 released at 100 bps: the fee is exactly 1 and must be paid.
  let tx =
    Transaction {
      ..claim_tx(),
      outputs: [
        escrow_output(escrow_datum(), 2000000, 900),
        payout(kit.payee_key, 100),
      ],
    }
  spend(tx, Claim)
}

// ---- double satisfaction on every action, expiry and redeemer swaps

test settle_double_satisfaction_with_second_escrow_fails() fail {
  // One set of payouts may not settle two escrows at once.
  let tx =
    Transaction {
      ..settle_tx(),
      inputs: [
        escrow_input(escrow_datum(), 1000),
        kit.input(kit.ref(kit.tx_b, 0), escrow_output(escrow_datum(), 2000000, 1000)),
      ],
    }
  spend(tx, Settle)
}

test refund_double_satisfaction_with_second_escrow_fails() fail {
  let tx =
    Transaction {
      ..refund_tx(),
      inputs: [
        escrow_input(escrow_datum(), 1000),
        kit.input(kit.ref(kit.tx_b, 0), escrow_output(escrow_datum(), 2000000, 1000)),
      ],
    }
  spend(tx, Refund)
}

test settle_with_payouts_tagged_for_another_escrow_fails() fail {
  // Payouts carrying another input's reference do not count for this one.
  let other = kit.ref(kit.tx_b, 0)
  let tx =
    Transaction {
      ..settle_tx(),
      outputs: [
        kit.output(kit.key_address(kit.payee_key), kit.stable(1500000, 990), payout_tag(other)),
        kit.output(kit.key_address(kit.fee_key), kit.stable(1500000, 10), payout_tag(other)),
      ],
    }
  spend(tx, Settle)
}

test recover_long_before_recovery_time_fails() fail {
  // Mid-stream (t=6000) the payer cannot take the funds back alone.
  spend(recover_tx(6000), Recover)
}

test claim_signed_by_payer_instead_of_payee_fails() fail {
  // The payer signing a Claim-shaped transaction does not satisfy Claim,
  // which needs the payee.
  spend(Transaction { ..claim_tx(), extra_signatories: [kit.payer_key] }, Claim)
}

test refund_with_rewritten_payer_address_in_datum_fails() fail {
  // A datum whose payer address does not match the locker credential is
  // malformed, so a refund cannot be redirected by editing the datum.
  let rewritten = EscrowDatum { ..escrow_datum(), payer: kit.key_address(kit.intruder_key) }
  let tx =
    Transaction {
      ..refund_tx(),
      inputs: [escrow_input(rewritten, 1000)],
      outputs: [
        payout(kit.payee_key, 495),
        payout(kit.fee_key, 5),
        payout(kit.intruder_key, 500),
      ],
    }
  stream_escrow.spend(Some(rewritten), Refund, own_ref(), tx)
}
