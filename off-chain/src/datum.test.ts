import { deserializeDatum, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import {
  type AgentSpendPolicy,
  agentSpendPolicyFromJson,
  agentSpendPolicyToData,
  type EscrowDatum,
  escrowDatumFromJson,
  escrowDatumToData,
  escrowRedeemer,
  spendStateFromJson,
  spendStateToData,
} from "./datum.js";

const merchant =
  "addr_test1qpff4te7pgyh2gg9eh3tfw5k8jd4dmmekwcrhdwdqpkgyc9dgpf9npj7wtjdkv8yf7392t3cy8z56pj42sulmx3pysmq9zdm0s";
const roundTrip = (d: Parameters<typeof serializeData>[0]) =>
  deserializeDatum(serializeData(d));

describe("datum codecs", () => {
  it("round-trips an AgentSpendPolicy through CBOR", () => {
    const policy: AgentSpendPolicy = {
      assetPolicy: "d0".repeat(28),
      assetName: "7444555344",
      perPaymentLimit: 100_000_000n,
      periodLimit: 250_000_000n,
      periodMs: 86_400_000,
      maxLovelaceOutflow: 2_000_000n,
      allowedRecipients: [merchant],
    };
    const back = agentSpendPolicyFromJson(roundTrip(agentSpendPolicyToData(policy)));
    expect(back.perPaymentLimit).toBe(100_000_000n);
    expect(back.periodLimit).toBe(250_000_000n);
    expect(back.periodMs).toBe(86_400_000);
    expect(back.allowedRecipients[0].payment.kind).toBe("key");
    expect(back.allowedRecipients[0].stake).not.toBeNull();
  });

  it("round-trips a SpendState", () => {
    expect(spendStateFromJson(roundTrip(spendStateToData({ period: 172_800_000, spent: 42n })))).toEqual({
      period: 172_800_000,
      spent: 42n,
    });
  });

  it("round-trips an EscrowDatum and keeps the library VestingDatum layout", () => {
    const d: EscrowDatum = {
      schedule: {
        beneficiary: { kind: "key", hash: "bb".repeat(28) },
        locker: { kind: "key", hash: "aa".repeat(28) },
        vesting: [{ policyId: "d0".repeat(28), assetName: "7444555344", total: 1000n }],
        startTime: 1000,
        endTime: 11000,
        recoveryTime: 21000,
      },
      payee: merchant,
      payer: merchant,
      feeTo: merchant,
      feeBps: 100,
    };
    const back = escrowDatumFromJson(roundTrip(escrowDatumToData(d)));
    expect(back.schedule.vesting[0].total).toBe(1000n);
    expect(back.schedule.endTime).toBe(11000);
    expect(back.feeBps).toBe(100);
  });

  it("numbers the escrow redeemers like the Aiken type", () => {
    const index = (a: Parameters<typeof escrowRedeemer>[0]) =>
      Number((roundTrip(escrowRedeemer(a)) as { constructor: number }).constructor);
    expect(["Claim", "Settle", "Refund", "Recover"].map((a) => index(a as never))).toEqual([0, 1, 2, 3]);
  });
});
