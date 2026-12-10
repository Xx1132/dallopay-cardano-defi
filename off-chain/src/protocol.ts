/**
 * Transaction parts for every DalloPay action. Each function returns Mesh v2
 * `PartEntry[]` that a `TxBuilder` balances and evaluates; nothing here reads
 * the chain or signs, so the same builders serve the CLI, the devnet tests
 * and the Preprod deployment.
 *
 * ContractsLibrary builders are used wherever the library already covers the
 * action (settings launch / propose / apply, wallet mint / deposit / spend);
 * DalloPay adds the agent policy inputs and the escrow actions.
 */

import {
  authorizationParts,
  type Credential,
  registerWithdrawalScript,
  smartWalletScriptAddress,
  type VestingDatum,
  vestedQuantity,
  walletDatumToData,
  type WalletDatum,
  type WalletMintParams,
  walletMintRedeemer,
  walletSpendParts,
} from "@contracts-library/meshjs";
import {
  type Asset,
  guard,
  mConStr0,
  mint,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  type AgentSpendPolicy,
  BPS_DENOMINATOR,
  type EscrowDatum,
  escrowDatumToData,
  escrowRedeemer,
  MAX_FEE_BPS,
  MIN_ESCROW_LOVELACE,
  payoutTag,
  type SpendState,
  spendStateToData,
} from "./datum.js";
import { hashOf, scriptAddress } from "./scripts.js";

// ------------------------------------------------------------ value helpers

export const unitOf = (policy: string, name: string) => policy + name;

export function quantityOf(utxo: UTxO, unit: string): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
}

/** `amount` with `delta` added to `unit` (negative to remove). */
export function adjust(amount: Asset[], unit: string, delta: bigint): Asset[] {
  const out = amount.map((a) => ({ ...a }));
  const found = out.find((a) => a.unit === unit);
  if (found) found.quantity = (BigInt(found.quantity) + delta).toString();
  else out.push({ unit, quantity: delta.toString() });
  return out.filter((a) => BigInt(a.quantity) !== 0n);
}

// ------------------------------------------------------------- stablecoin

/** Mint `quantity` test stablecoin to the issuer (signed by the issuer). */
export function mintStablecoinParts(p: {
  script: PlutusScript;
  assetName: string;
  quantity: bigint;
  issuerKeyHash: string;
  to: string;
}): PartEntry[] {
  return [
    guard.pubKey({ keyHash: p.issuerKeyHash }),
    mint.plutus({
      script: p.script,
      redeemer: { data: mConStr0([]) },
      assets: { [p.assetName]: p.quantity },
    }),
    output({
      address: p.to,
      value: { lovelace: 2_000_000n, [hashOf(p.script) + p.assetName]: p.quantity },
    }),
  ];
}

// ------------------------------------------------------------ agent wallet

/**
 * The library's `walletMintParts` with a chosen minimum ada for the wallet
 * output: the library fixes it at 1.5 ADA, too little once the datum carries a
 * delegated spender with its state. Same parts and redeemer otherwise.
 */
export function agentWalletMintParts(p: WalletMintParams & { lovelace: bigint }): PartEntry[] {
  const policyId = hashOf(p.script);
  return [
    authorizationParts(p.admin, p.authorizer),
    (p.registerScripts ?? []).map(registerWithdrawalScript),
    mint.plutus({
      script: p.script,
      redeemer: { data: (tx) => walletMintRedeemer(tx.output("wallet")) },
      assets: { [p.walletTokenName]: 1n },
    }),
    spend.pubKey({ utxo: p.seedUtxo }),
    output({
      label: "wallet",
      address: smartWalletScriptAddress(p.script, p.networkId ?? 0),
      value: { lovelace: p.lovelace, [policyId + p.walletTokenName]: 1n },
      datum: { type: "inline", data: walletDatumToData(p.datum) },
    }),
  ];
}

// ------------------------------------------------------------ agent policy

/** Same checks as `spend_policy.policy_valid` on-chain, with reasons. */
export function assertPolicy(p: AgentSpendPolicy): void {
  if (p.perPaymentLimit <= 0n) throw new Error("perPaymentLimit must be positive");
  if (p.periodLimit < p.perPaymentLimit)
    throw new Error("periodLimit must be at least perPaymentLimit");
  if (p.periodMs <= 0) throw new Error("periodMs must be positive");
  if (p.maxLovelaceOutflow < 0n) throw new Error("maxLovelaceOutflow must be >= 0");
  if (p.allowedRecipients.length === 0) throw new Error("allow at least one recipient");
  if (p.assetPolicy === "") throw new Error("the paid asset cannot be ada");
}

/** End of the fixed `[start, end)` policy period containing `time` (POSIX ms). */
export const periodEnd = (time: number, periodMs: number) =>
  (Math.floor(time / periodMs) + 1) * periodMs;

/** The next spend counter after paying `amount` in a tx valid from `validFrom`. */
export function nextSpendState(
  current: SpendState,
  policy: Pick<AgentSpendPolicy, "periodMs">,
  validFrom: number,
  amount: bigint,
): SpendState {
  const period = periodEnd(validFrom, policy.periodMs);
  const carried = current.period === period ? current.spent : 0n;
  return { period, spent: carried + amount };
}

/** A wallet datum whose only spender is the agent policy script. */
export function agentWalletDatum(spendPolicyHash: string, state: SpendState): WalletDatum {
  return {
    spenders: [{ scriptHash: spendPolicyHash, data: spendStateToData(state) }],
    depositors: [],
  };
}

export interface AgentPayParams {
  walletScript: PlutusScript;
  walletUtxo: UTxO;
  /** Settings UTxO holding the wallet's `WalletConfig` (who may sign). */
  walletConfigUtxo: UTxO;
  /** Settings UTxO holding the `AgentSpendPolicy` (what they may do). */
  policyUtxo: UTxO;
  spendPolicyScript: PlutusScript;
  policy: AgentSpendPolicy;
  current: SpendState;
  agentKeyHash: string;
  recipient: string;
  amount: bigint;
  /** Lovelace that goes out with the payment (its minimum ada). */
  lovelace: bigint;
  /** Validity bounds (POSIX ms, slot starts); must sit in one policy period. */
  validFrom: number;
  validUntil: number;
}

/**
 * An agent payment: the ContractsLibrary wallet `Spend` (M-of-N floor from the
 * wallet settings, delegated spender invoked as withdraw-0), plus the policy
 * settings as a second reference input and the advanced spend counter.
 */
export function agentPayParts(p: AgentPayParams): PartEntry[] {
  const unit = unitOf(p.policy.assetPolicy, p.policy.assetName);
  if (periodEnd(p.validFrom, p.policy.periodMs) < p.validUntil) {
    throw new Error("The validity range must stay inside one policy period.");
  }
  const next = nextSpendState(p.current, p.policy, p.validFrom, p.amount);
  const change = adjust(
    adjust(p.walletUtxo.output.amount, unit, -p.amount),
    "lovelace",
    -p.lovelace,
  );
  return [
    walletSpendParts({
      script: p.walletScript,
      walletUtxo: p.walletUtxo,
      settingsUtxo: p.walletConfigUtxo,
      datum: agentWalletDatum(hashOf(p.spendPolicyScript), next),
      payoutAddress: p.recipient,
      payoutAmount: [
        { unit: "lovelace", quantity: p.lovelace.toString() },
        { unit, quantity: p.amount.toString() },
      ],
      changeAmount: change,
      signers: [p.agentKeyHash],
      spenderScripts: [p.spendPolicyScript],
      validFrom: p.validFrom,
      validUntil: p.validUntil,
    }),
    referenceInput({ utxo: p.policyUtxo }),
  ];
}

// ------------------------------------------------------------------ escrow

/** Same checks as `escrow.datum_well_formed` on-chain, with reasons. */
export function assertEscrowDatum(d: EscrowDatum, credentialOf: (a: string) => Credential): void {
  const s = d.schedule;
  if (s.vesting.length !== 1) throw new Error("an escrow streams exactly one asset");
  const [asset] = s.vesting;
  if (asset.total <= 0n || asset.policyId === "")
    throw new Error("the streamed asset must be a positive, non-ada amount");
  if (!(s.startTime < s.endTime && s.endTime < s.recoveryTime))
    throw new Error("schedule must satisfy start < end < recovery");
  if (d.feeBps < 0 || d.feeBps > MAX_FEE_BPS)
    throw new Error(`fee must be between 0 and ${MAX_FEE_BPS} bps`);
  const same = (a: Credential, b: Credential) => a.kind === b.kind && a.hash === b.hash;
  if (!same(credentialOf(d.payee), s.beneficiary))
    throw new Error("payee address must belong to the schedule's beneficiary");
  if (!same(credentialOf(d.payer), s.locker))
    throw new Error("payer address must belong to the schedule's locker");
  if (d.feeBps > 0 && d.feeTo === d.payee)
    throw new Error("the fee address must differ from the payee");
}

/** `(payee share, fee share)` of a release; the fee is floored. */
export function feeSplit(released: bigint, feeBps: number): [bigint, bigint] {
  const fee = (released * BigInt(feeBps)) / BPS_DENOMINATOR;
  return [released - fee, fee];
}

const streamedUnit = (s: VestingDatum) =>
  unitOf(s.vesting[0].policyId, s.vesting[0].assetName);

/** Lock a new stream at the escrow address. */
export function lockEscrowParts(p: {
  script: PlutusScript;
  datum: EscrowDatum;
  networkId?: 0 | 1;
  /** Ada locked with the stream (its minimum ada); at least MIN_ESCROW_LOVELACE. */
  lovelace?: bigint;
}): PartEntry[] {
  const lovelace = p.lovelace ?? 3_500_000n;
  if (lovelace < MIN_ESCROW_LOVELACE) throw new Error("an escrow must hold at least 2 ADA");
  const [asset] = p.datum.schedule.vesting;
  return [
    output({
      address: scriptAddress(p.script, p.networkId ?? 0),
      value: {
        lovelace,
        [streamedUnit(p.datum.schedule)]: asset.total,
      },
      datum: { type: "inline", data: escrowDatumToData(p.datum) },
    }),
  ];
}

const PAYOUT_LOVELACE = 1_500_000n;

function taggedPayouts(
  d: EscrowDatum,
  ref: UTxO["input"],
  unit: string,
  released: bigint,
): PartEntry[] {
  const [toPayee, toFee] = feeSplit(released, d.feeBps);
  const tag = { type: "inline" as const, data: payoutTag(ref) };
  return [
    toPayee > 0n &&
      output({ address: d.payee, value: { lovelace: PAYOUT_LOVELACE, [unit]: toPayee }, datum: tag }),
    toFee > 0n &&
      output({ address: d.feeTo, value: { lovelace: PAYOUT_LOVELACE, [unit]: toFee }, datum: tag }),
  ];
}

/** How much a claim valid from `validFrom` can release, and what must stay. */
export function claimable(d: EscrowDatum, locked: bigint, validFrom: number) {
  const [asset] = d.schedule.vesting;
  const vested = vestedQuantity(
    asset.total,
    d.schedule.startTime,
    d.schedule.endTime,
    validFrom,
  );
  const mustStay = asset.total - vested;
  const remaining = mustStay > locked ? locked : mustStay;
  return { released: locked - remaining, remaining };
}

/**
 * `Claim`: the payee streams out what has vested at `validFrom` (the lower
 * bound the validator reads), keeping the rest in an exact continuation.
 */
export function claimEscrowParts(p: {
  script: PlutusScript;
  escrowUtxo: UTxO;
  datum: EscrowDatum;
  payeeKeyHash: string;
  validFrom: number;
  validUntil: number;
}): PartEntry[] {
  const unit = streamedUnit(p.datum.schedule);
  const locked = quantityOf(p.escrowUtxo, unit);
  const { released, remaining } = claimable(p.datum, locked, p.validFrom);
  if (released <= 0n) throw new Error("Nothing has vested yet.");
  return [
    guard.pubKey({ keyHash: p.payeeKeyHash }),
    validity({ from: p.validFrom, until: p.validUntil }),
    spend.plutus({
      utxo: p.escrowUtxo,
      script: p.script,
      redeemer: { data: escrowRedeemer("Claim") },
    }),
    remaining > 0n &&
      output({
        address: p.escrowUtxo.output.address,
        value: adjust(p.escrowUtxo.output.amount, unit, -released),
        datum: { type: "inline", data: escrowDatumToData(p.datum) },
      }),
    ...taggedPayouts(p.datum, p.escrowUtxo.input, unit, released),
  ];
}

/** `Settle`: the payer accepts the milestone and releases everything left. */
export function settleEscrowParts(p: {
  script: PlutusScript;
  escrowUtxo: UTxO;
  datum: EscrowDatum;
  payerKeyHash: string;
}): PartEntry[] {
  const unit = streamedUnit(p.datum.schedule);
  return [
    guard.pubKey({ keyHash: p.payerKeyHash }),
    spend.plutus({
      utxo: p.escrowUtxo,
      script: p.script,
      redeemer: { data: escrowRedeemer("Settle") },
    }),
    ...taggedPayouts(p.datum, p.escrowUtxo.input, unit, quantityOf(p.escrowUtxo, unit)),
  ];
}

/** `Refund`: payer and payee stop the stream; vested to payee, rest to payer. */
export function refundEscrowParts(p: {
  script: PlutusScript;
  escrowUtxo: UTxO;
  datum: EscrowDatum;
  payerKeyHash: string;
  payeeKeyHash: string;
  validFrom: number;
  validUntil: number;
}): PartEntry[] {
  const unit = streamedUnit(p.datum.schedule);
  const locked = quantityOf(p.escrowUtxo, unit);
  const { released, remaining } = claimable(p.datum, locked, p.validFrom);
  return [
    guard.pubKey({ keyHash: p.payerKeyHash }),
    guard.pubKey({ keyHash: p.payeeKeyHash }),
    validity({ from: p.validFrom, until: p.validUntil }),
    spend.plutus({
      utxo: p.escrowUtxo,
      script: p.script,
      redeemer: { data: escrowRedeemer("Refund") },
    }),
    ...taggedPayouts(p.datum, p.escrowUtxo.input, unit, released),
    remaining > 0n &&
      output({
        address: p.datum.payer,
        value: { lovelace: PAYOUT_LOVELACE, [unit]: remaining },
        datum: { type: "inline", data: payoutTag(p.escrowUtxo.input) },
      }),
  ];
}

/** `Recover`: after `recoveryTime` the payer takes whatever is left. */
export function recoverEscrowParts(p: {
  script: PlutusScript;
  escrowUtxo: UTxO;
  payerKeyHash: string;
  validFrom: number;
}): PartEntry[] {
  return [
    guard.pubKey({ keyHash: p.payerKeyHash }),
    validity({ from: p.validFrom }),
    spend.plutus({
      utxo: p.escrowUtxo,
      script: p.script,
      redeemer: { data: escrowRedeemer("Recover") },
    }),
  ];
}

export { walletDatumToData };
