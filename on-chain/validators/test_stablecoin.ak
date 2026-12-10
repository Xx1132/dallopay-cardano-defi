//// Test stablecoin for Preprod and the local devnet (no real value).
////
//// Minting and burning need the issuer's signature. DalloPay's contracts take
//// the stablecoin as a parameter or datum field, so a real one (for example
//// USDM) replaces this token without any contract change.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/assets.{PolicyId}
use cardano/transaction.{Transaction, placeholder}

validator test_stablecoin(issuer: VerificationKeyHash) {
  mint(_redeemer: Data, _policy: PolicyId, self: Transaction) {
    list.has(self.extra_signatories, issuer)
  }

  else(_) {
    fail
  }
}

// ------------------------------------------------------------------- tests

const issuer = #"1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d"

test issuer_can_mint() {
  test_stablecoin.mint(
    issuer,
    Void,
    #"00",
    Transaction { ..placeholder, extra_signatories: [issuer] },
  )
}

test anyone_else_cannot_mint() fail {
  test_stablecoin.mint(
    issuer,
    Void,
    #"00",
    Transaction {
      ..placeholder,
      extra_signatories: [#"2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e"],
    },
  )
}
