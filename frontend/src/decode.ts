/**
 * Decoders for the on-chain datums (detailed Plutus JSON schema, as returned
 * by Koios and Blockfrost). Field order mirrors on-chain/lib/dallopay/types.ak
 * and the ContractsLibrary types they embed.
 */

export type PlutusJson =
  | { constructor: number | string; fields: PlutusJson[] }
  | { int: number | string }
  | { bytes: string }
  | { list: PlutusJson[] }
  | { map: { k: PlutusJson; v: PlutusJson }[] };

const fields = (j: PlutusJson): PlutusJson[] => {
  if (!("fields" in j)) throw new Error("expected a constructor");
  return j.fields;
};
const tag = (j: PlutusJson) => ("fields" in j ? Number(j.constructor) : -1);
const int = (j: PlutusJson) => {
  if (!("int" in j)) throw new Error("expected an int");
  return BigInt(j.int);
};
const bytes = (j: PlutusJson) => {
  if (!("bytes" in j)) throw new Error("expected bytes");
  return j.bytes;
};
const list = (j: PlutusJson) => {
  if (!("list" in j)) throw new Error("expected a list");
  return j.list;
};

export interface Cred {
  kind: "key" | "script";
  hash: string;
}

const cred = (j: PlutusJson): Cred => ({
  kind: tag(j) === 0 ? "key" : "script",
  hash: bytes(fields(j)[0]),
});

/** Payment credential and optional inline stake credential of an address. */
export interface AddressParts {
  payment: Cred;
  stake: Cred | null;
}

export function address(j: PlutusJson): AddressParts {
  const [payment, stake] = fields(j);
  let stakeCred: Cred | null = null;
  if (tag(stake) === 0) {
    const inline = fields(stake)[0];
    if (tag(inline) === 0) stakeCred = cred(fields(inline)[0]);
  }
  return { payment: cred(payment), stake: stakeCred };
}

export function settings(j: PlutusJson) {
  const [current, next, nextApply] = fields(j);
  const opt = (o: PlutusJson) => (tag(o) === 0 ? fields(o)[0] : null);
  const at = opt(nextApply);
  return { current, next: opt(next), nextApply: at === null ? null : Number(int(at)) };
}

export function walletConfig(j: PlutusJson) {
  const [members, threshold] = fields(j);
  return { members: list(members).map(bytes), threshold: Number(int(threshold)) };
}

export function spendPolicy(j: PlutusJson) {
  const [policy, name, perPayment, period, periodMs, maxLovelace, recipients] = fields(j);
  return {
    unit: bytes(policy) + bytes(name),
    perPayment: int(perPayment),
    perPeriod: int(period),
    periodMs: Number(int(periodMs)),
    maxLovelace: int(maxLovelace),
    recipients: list(recipients).map(address),
  };
}

export function walletSpenders(j: PlutusJson) {
  const [spenders] = fields(j);
  const rows =
    "map" in spenders
      ? spenders.map.map(({ k, v }) => [k, v] as const)
      : list(spenders).map((p) => {
          const [k, v] = fields(p);
          return [k, v] as const;
        });
  return rows.map(([k, v]) => {
    const [period, spent] = fields(v);
    return { scriptHash: bytes(k), period: Number(int(period)), spent: int(spent) };
  });
}

export function escrow(j: PlutusJson) {
  const [schedule, payee, payer, feeTo, feeBps] = fields(j);
  const [beneficiary, locker, vesting, start, end, recovery] = fields(schedule);
  const [asset] = list(vesting).map((a) => {
    const [p, n, total] = fields(a);
    return { unit: bytes(p) + bytes(n), total: int(total) };
  });
  return {
    beneficiary: cred(beneficiary),
    locker: cred(locker),
    unit: asset?.unit ?? "",
    total: asset?.total ?? 0n,
    start: Number(int(start)),
    end: Number(int(end)),
    recovery: Number(int(recovery)),
    payee: address(payee),
    payer: address(payer),
    feeTo: address(feeTo),
    feeBps: Number(int(feeBps)),
  };
}

/** Floored linear vesting, as `linear.vested_quantity` on-chain. */
export function vested(total: bigint, start: number, end: number, now: number): bigint {
  if (now <= start) return 0n;
  if (now >= end) return total;
  return (total * BigInt(now - start)) / BigInt(end - start);
}
