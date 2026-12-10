/**
 * Plutus data for the DalloPay validators: encoders (Mesh `Data`, for building
 * transactions) and decoders (the detailed JSON schema that Mesh's
 * `deserializeDatum`, Blockfrost's `json_value` and Koios' `inline_datum.value`
 * all return). Field order mirrors `on-chain/lib/dallopay/types.ak`.
 *
 * ContractsLibrary types (`VestingDatum`, `WalletDatum`, `SettingsDatum`,
 * `Credential`, addresses) are encoded with the library's own encoders.
 */

import {
  addressToData,
  type Credential,
  type VestingDatum,
  vestingDatumToData,
} from "@contracts-library/meshjs";
import { type Data, mConStr, mConStr0, type TxInput } from "@meshsdk/core";

// ---------------------------------------------------------------- types

/** Mirrors `AgentSpendPolicy` in `types.ak`. Amounts are in base units. */
export interface AgentSpendPolicy {
  assetPolicy: string;
  assetName: string;
  perPaymentLimit: bigint;
  periodLimit: bigint;
  periodMs: number;
  maxLovelaceOutflow: bigint;
  /** Full bech32 addresses (payment and stake part) allowed to receive a payout. */
  allowedRecipients: string[];
}

/** Mirrors `SpendState`: end of the charged period and what was spent in it. */
export interface SpendState {
  period: number;
  spent: bigint;
}

/** Mirrors `EscrowDatum`. */
export interface EscrowDatum {
  schedule: VestingDatum;
  payee: string;
  payer: string;
  feeTo: string;
  feeBps: number;
}

export type EscrowAction = "Claim" | "Settle" | "Refund" | "Recover";

export const MAX_FEE_BPS = 1000;
export const BPS_DENOMINATOR = 10_000n;
export const MIN_ESCROW_LOVELACE = 2_000_000n;

// ---------------------------------------------------------------- encoders

export function agentSpendPolicyToData(p: AgentSpendPolicy): Data {
  return mConStr0([
    p.assetPolicy,
    p.assetName,
    p.perPaymentLimit,
    p.periodLimit,
    p.periodMs,
    p.maxLovelaceOutflow,
    p.allowedRecipients.map(addressToData),
  ]);
}

export function spendStateToData(s: SpendState): Data {
  return mConStr0([s.period, s.spent]);
}

export function escrowDatumToData(d: EscrowDatum): Data {
  return mConStr0([
    vestingDatumToData(d.schedule),
    addressToData(d.payee),
    addressToData(d.payer),
    addressToData(d.feeTo),
    d.feeBps,
  ]);
}

const ESCROW_ACTIONS: EscrowAction[] = ["Claim", "Settle", "Refund", "Recover"];

export function escrowRedeemer(action: EscrowAction): Data {
  return mConStr(ESCROW_ACTIONS.indexOf(action), []);
}

/**
 * The datum every escrow payout output carries: the escrow input it settles
 * (`OutputReference` in Plutus V3: `Constr 0 [tx_id, index]`).
 */
export function payoutTag(ref: TxInput): Data {
  return mConStr0([ref.txHash, ref.outputIndex]);
}

// ---------------------------------------------------------------- decoders

/** Detailed-schema Plutus JSON, as returned by Mesh, Blockfrost and Koios. */
export type PlutusJson =
  | { constructor: number | string; fields: PlutusJson[] }
  | { int: number | string | bigint }
  | { bytes: string }
  | { list: PlutusJson[] }
  | { map: { k: PlutusJson; v: PlutusJson }[] };

function constr(j: PlutusJson, index?: number): PlutusJson[] {
  if (!("fields" in j)) throw new Error("expected a constructor");
  if (index !== undefined && Number(j.constructor) !== index) {
    throw new Error(`expected constructor ${index}, got ${j.constructor}`);
  }
  return j.fields;
}
function int(j: PlutusJson): bigint {
  if (!("int" in j)) throw new Error("expected an int");
  return BigInt(j.int);
}
function bytes(j: PlutusJson): string {
  if (!("bytes" in j)) throw new Error("expected bytes");
  return j.bytes;
}
function list(j: PlutusJson): PlutusJson[] {
  if (!("list" in j)) throw new Error("expected a list");
  return j.list;
}

export function credentialFromJson(j: PlutusJson): Credential {
  const tag = "fields" in j ? Number(j.constructor) : -1;
  const [hash] = constr(j);
  return { kind: tag === 0 ? "key" : "script", hash: bytes(hash) };
}

/** An address as its payment credential and optional inline stake credential. */
export interface AddressParts {
  payment: Credential;
  stake: Credential | null;
}

export function addressFromJson(j: PlutusJson): AddressParts {
  const [payment, stake] = constr(j, 0);
  const stakeFields = constr(stake);
  let stakeCred: Credential | null = null;
  if (Number((stake as { constructor: number }).constructor) === 0) {
    const [inline] = stakeFields;
    if (Number((inline as { constructor: number }).constructor) === 0) {
      stakeCred = credentialFromJson(constr(inline)[0]);
    }
  }
  return { payment: credentialFromJson(payment), stake: stakeCred };
}

export function agentSpendPolicyFromJson(j: PlutusJson) {
  const [policy, name, perPayment, period, periodMs, maxLovelace, recipients] =
    constr(j, 0);
  return {
    assetPolicy: bytes(policy),
    assetName: bytes(name),
    perPaymentLimit: int(perPayment),
    periodLimit: int(period),
    periodMs: Number(int(periodMs)),
    maxLovelaceOutflow: int(maxLovelace),
    allowedRecipients: list(recipients).map(addressFromJson),
  };
}

export function spendStateFromJson(j: PlutusJson): SpendState {
  const [period, spent] = constr(j, 0);
  return { period: Number(int(period)), spent: int(spent) };
}

/** The `SettingsDatum` of a ContractsLibrary settings UTxO, with `current` raw. */
export function settingsFromJson(j: PlutusJson) {
  const [current, next, nextApply] = constr(j, 0);
  const option = (o: PlutusJson) =>
    Number((o as { constructor: number }).constructor) === 0
      ? constr(o)[0]
      : null;
  const applyAt = option(nextApply);
  return {
    current,
    next: option(next),
    nextApply: applyAt === null ? null : Number(int(applyAt)),
  };
}

/** The wallet config (`WalletConfig`) stored in the wallet settings UTxO. */
export function walletConfigFromJson(j: PlutusJson) {
  const [members, threshold] = constr(j, 0);
  return { members: list(members).map(bytes), threshold: Number(int(threshold)) };
}

/** The `WalletDatum` of a smart wallet UTxO: the delegated script maps. */
export function walletDatumFromJson(j: PlutusJson) {
  const [spenders, depositors] = constr(j, 0);
  const pairs = (m: PlutusJson) => {
    if ("map" in m) return m.map.map(({ k, v }) => ({ scriptHash: bytes(k), data: v }));
    return list(m).map((p) => {
      const [k, v] = constr(p);
      return { scriptHash: bytes(k), data: v };
    });
  };
  return { spenders: pairs(spenders), depositors: pairs(depositors) };
}

export function escrowDatumFromJson(j: PlutusJson) {
  const [schedule, payee, payer, feeTo, feeBps] = constr(j, 0);
  const [beneficiary, locker, vesting, start, end, recovery] = constr(schedule, 0);
  return {
    schedule: {
      beneficiary: credentialFromJson(beneficiary),
      locker: credentialFromJson(locker),
      vesting: list(vesting).map((a) => {
        const [policy, name, total] = constr(a, 0);
        return { policyId: bytes(policy), assetName: bytes(name), total: int(total) };
      }),
      startTime: Number(int(start)),
      endTime: Number(int(end)),
      recoveryTime: Number(int(recovery)),
    },
    payee: addressFromJson(payee),
    payer: addressFromJson(payer),
    feeTo: addressFromJson(feeTo),
    feeBps: Number(int(feeBps)),
  };
}
