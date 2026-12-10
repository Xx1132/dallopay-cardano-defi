import type { Credential } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";
import type { EscrowDatum } from "./datum.js";
import {
  adjust,
  assertEscrowDatum,
  assertPolicy,
  claimable,
  feeSplit,
  nextSpendState,
  periodEnd,
} from "./protocol.js";
import { agentSpendPolicyScript, hashOf, policySettingsScript, streamEscrowScript, testStablecoinScript } from "./scripts.js";

const DAY = 86_400_000;
const key = (h: string): Credential => ({ kind: "key", hash: h });
const byAddress: Record<string, Credential> = {
  payee: key("bb".repeat(28)),
  payer: key("aa".repeat(28)),
  fee: key("cc".repeat(28)),
};
const datum = (over: Partial<EscrowDatum> = {}): EscrowDatum => ({
  schedule: {
    beneficiary: byAddress.payee,
    locker: byAddress.payer,
    vesting: [{ policyId: "d0".repeat(28), assetName: "74", total: 1000n }],
    startTime: 1000,
    endTime: 11000,
    recoveryTime: 21000,
  },
  payee: "payee",
  payer: "payer",
  feeTo: "fee",
  feeBps: 100,
  ...over,
});

describe("escrow arithmetic (mirrors the validator)", () => {
  it("floors the fee", () => {
    expect(feeSplit(999n, 100)).toEqual([990n, 9n]);
    expect(feeSplit(500n, 0)).toEqual([500n, 0n]);
  });

  it("releases only what has vested at the lower bound", () => {
    expect(claimable(datum(), 1000n, 6000)).toEqual({ released: 500n, remaining: 500n });
    expect(claimable(datum(), 700n, 6000)).toEqual({ released: 200n, remaining: 500n });
    expect(claimable(datum(), 1000n, 1000)).toEqual({ released: 0n, remaining: 1000n });
    expect(claimable(datum(), 1000n, 20000)).toEqual({ released: 1000n, remaining: 0n });
  });

  it("refuses malformed escrows before they are locked", () => {
    const check = (d: EscrowDatum) => () => assertEscrowDatum(d, (a) => byAddress[a]);
    expect(check(datum())).not.toThrow();
    expect(check(datum({ feeBps: 1001 }))).toThrow(/fee/);
    expect(check(datum({ feeTo: "payee" }))).toThrow(/fee address/);
    expect(check(datum({ payee: "fee" }))).toThrow(/beneficiary/);
    const late = datum();
    late.schedule = { ...late.schedule, recoveryTime: 11000 };
    expect(check(late)).toThrow(/start < end < recovery/);
  });
});

describe("agent policy (mirrors the spender script)", () => {
  it("rolls the counter over at the period boundary", () => {
    expect(periodEnd(1000, DAY)).toBe(DAY);
    expect(periodEnd(DAY, DAY)).toBe(2 * DAY);
    expect(nextSpendState({ period: DAY, spent: 100n }, { periodMs: DAY }, 5000, 50n)).toEqual({
      period: DAY,
      spent: 150n,
    });
    expect(nextSpendState({ period: DAY, spent: 250n }, { periodMs: DAY }, DAY + 5, 50n)).toEqual({
      period: 2 * DAY,
      spent: 50n,
    });
  });

  it("rejects policies the settings validator would refuse", () => {
    const base = {
      assetPolicy: "d0".repeat(28),
      assetName: "74",
      perPaymentLimit: 100n,
      periodLimit: 250n,
      periodMs: DAY,
      maxLovelaceOutflow: 2_000_000n,
      allowedRecipients: ["addr"],
    };
    expect(() => assertPolicy(base)).not.toThrow();
    expect(() => assertPolicy({ ...base, periodLimit: 50n })).toThrow();
    expect(() => assertPolicy({ ...base, allowedRecipients: [] })).toThrow();
    expect(() => assertPolicy({ ...base, assetPolicy: "" })).toThrow();
  });

  it("adjusts values without leaving zero entries", () => {
    expect(adjust([{ unit: "lovelace", quantity: "5" }, { unit: "x", quantity: "3" }], "x", -3n)).toEqual([
      { unit: "lovelace", quantity: "5" },
    ]);
  });
});

describe("script instances", () => {
  it("derive distinct, deterministic hashes from the blueprint", () => {
    const seed = { txHash: "00".repeat(32), outputIndex: 0 };
    const settings = policySettingsScript({
      seedUtxo: seed,
      proposeAuth: key("aa".repeat(28)),
      applyAuth: key("aa".repeat(28)),
      applyDelay: 60_000,
      settingsTokenName: "73657474696e6773",
    });
    const spender = agentSpendPolicyScript({
      walletHash: "a1".repeat(28),
      walletTokenName: "57",
      policySettingsPolicy: hashOf(settings),
      policySettingsTokenName: "73657474696e6773",
    });
    const hashes = [settings, spender, streamEscrowScript(), testStablecoinScript("aa".repeat(28))].map(hashOf);
    expect(new Set(hashes).size).toBe(4);
    expect(hashOf(streamEscrowScript())).toBe(hashOf(streamEscrowScript()));
  });
});
