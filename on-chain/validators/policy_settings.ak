//// Settings instance that holds an `AgentSpendPolicy`.
////
//// The ContractsLibrary settings multivalidator (`settings/reference`: launch,
//// propose with an apply delay, apply, close), with a typed `validate_datum`
//// so a malformed policy can never be launched, proposed or applied.

use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/settings/reference
use contracts_library/settings/types.{
  MintRedeemer, SettingsDatum, SpendRedeemer,
}
use dallopay/spend_policy

validator policy_settings(
  seed_utxo: OutputReference,
  propose_auth: Credential,
  apply_auth: Credential,
  apply_delay: Int,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<SettingsDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    reference.reference_spend(
      propose_auth,
      apply_auth,
      apply_delay,
      datum,
      redeemer,
      own_ref,
      self,
      spend_policy.policy_data_valid,
    )
  }

  mint(redeemer: MintRedeemer, own_policy: PolicyId, self: Transaction) {
    reference.reference_mint(
      seed_utxo,
      apply_auth,
      settings_token_name,
      redeemer,
      own_policy,
      self,
      spend_policy.policy_data_valid,
    )
  }

  else(_) {
    fail
  }
}
