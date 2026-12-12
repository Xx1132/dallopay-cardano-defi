// node --test test/  (Node ≥ 22.18 strips the types)
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canonical, decide, paymentTerms, receiptFor, sha256Hex, type AgentPayRequest, type DeploymentRecord } from "../src/agent-policy.ts";

const d = JSON.parse(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf8")) as DeploymentRecord;
const aiken = readFileSync(new URL("../../on-chain/validators/agent_spend_policy.ak", import.meta.url), "utf8");
const merchant = d.accounts.merchant.address;
const req = (over: Partial<AgentPayRequest> = {}): AgentPayRequest => ({
  agentId: "agent:test",
  amount: "100",
  asset: "tDUSD",
  payee: merchant,
  dallopayInvoiceId: "0123456789abcdef0123456789abcdef",
  ...over,
});

test("the agent sequence: two payments allowed, the third over the day, then the kill switch", () => {
  const a = decide(req(), d);
  assert.equal(a.status, 200);
  assert.equal(a.spentToday, "100");
  assert.equal(a.evidence[0].txHash, "3f01dd59e0f181074760b43615b69e72f89ffc48c21969088ef3788f5022aa9b");

  const b = decide(req({ session: { spentToday: "100" } }), d);
  assert.equal(b.status, 200);
  assert.equal(b.spentToday, "200");
  assert.equal(b.evidence[0].txHash, "fbe273be98c1314b20e7bb1cbae36fb298743d01766290542d84de0f8ad037ea");

  const c = decide(req({ session: { spentToday: "200" } }), d);
  assert.equal(c.status, 403);
  assert.equal(c.blockedBy?.test, "agent_over_daily_limit_fails");
  assert.equal(c.spentToday, "200");
  assert.equal(c.evidence[0].kind, "preprod-refusal");

  const k = decide(req({ amount: "10", session: { spentToday: "200", killSwitch: true } }), d);
  assert.equal(k.status, 403);
  assert.equal(k.blockedBy?.test, "agent_payment_after_kill_switch_fails");
  assert.ok(k.evidence.some((e) => e.kind === "devnet-e2e"));
});

test("an on-chain closed wallet blocks like the kill switch", () => {
  assert.equal(decide(req(), d, { walletOpen: false }).blockedBy?.test, "agent_payment_after_kill_switch_fails");
  assert.equal(decide(req(), d, { walletOpen: true }).status, 200);
});

test("per-payment, ADA, recipient and shape refusals", () => {
  assert.equal(decide(req({ amount: "150" }), d).blockedBy?.test, "agent_over_per_payment_limit_fails");
  assert.equal(decide(req({ asset: "ADA", amount: "15" }), d).blockedBy?.test, "agent_draining_ada_fails");
  assert.equal(decide(req({ asset: "ADA", amount: "1.5" }), d).status, 200);
  assert.equal(decide(req({ payee: d.accounts.payee.address }), d).blockedBy?.test, "agent_paying_unlisted_recipient_fails");
  assert.equal(decide(req({ amount: "0" }), d).blockedBy?.test, "agent_paying_nothing_fails");
  assert.equal(decide(req({ amount: "1.1234567" }), d).status, 400);
  assert.equal(decide(req({ dallopayInvoiceId: "nope" }), d).status, 400);
  assert.equal(decide(null, d).status, 400);
});

test("every test a refusal names exists as a failing Aiken test", () => {
  const named = new Set<string>();
  for (const r of [req({ amount: "150" }), req({ asset: "ADA", amount: "15" }), req({ payee: d.accounts.payee.address }), req({ amount: "0" }), req({ session: { spentToday: "200" } }), req({ session: { killSwitch: true } })]) {
    const t = decide(r, d).blockedBy?.test;
    if (t) named.add(t);
  }
  assert.equal(named.size, 6);
  for (const t of named) assert.match(aiken, new RegExp(`test ${t}\\(\\) fail`), t);
});

test("402 terms carry the deployed policy and the merchant", () => {
  const t = paymentTerms(d);
  assert.equal(t.network, "cardano:preprod");
  assert.equal(t.accepts[0].payTo, merchant);
  assert.equal(t.policy.perPayment, "100 tDUSD");
  assert.equal(t.policy.perDay, "250 tDUSD");
});

test("the receipt hash is SHA-256 over the canonical receipt", async () => {
  const r = req();
  const dec = decide(r, d);
  const rc = await receiptFor(r, dec, d, "2026-12-12T00:00:00.000Z");
  const { receiptHash, ...body } = rc;
  assert.equal(receiptHash, await sha256Hex(canonical(body)));
  assert.equal(rc.settled, false);
  assert.equal(rc.decision, "ALLOWED");
  assert.equal(canonical({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
});
