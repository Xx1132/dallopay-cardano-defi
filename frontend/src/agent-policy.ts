/**
 * Agent payment rail: the policy check an AI agent's paid request goes through.
 *
 * One module, no dependencies, used by three callers:
 *   - the Cloudflare Pages Function `functions/api/agent-pay.ts` (hosted demo),
 *   - the Vite dev server (same handler, see vite.config.ts),
 *   - the browser trace (`agent-trace.ts`) for its labels.
 *
 * It re-states the checks of `on-chain/lib/dallopay/spend_policy.ak`
 * (`validate_spend`) for one agent payment and names the Aiken test behind each
 * refusal. It does not build, sign or submit a transaction: the chain stays the
 * authority. What it returns as evidence is the transaction that the Preprod run
 * (`deployments/preprod.json`) recorded for the same rule path, so a reviewer
 * can open it on Cardanoscan.
 *
 * Request and response follow the shape of dallopay.com's x402 endpoint
 * (`GET /api/x402/pay/<id>` answers 402 with the terms; the agent then presents
 * a payment): the invoice id is a dallopay.com payment-link id (32 hex).
 */

export const UNIT = 1_000_000n; // tDUSD and ADA both have 6 decimals

export interface DeploymentRecord {
  network: string;
  accounts: Record<string, { address: string; keyHash: string }>;
  scripts: Record<string, { hash: string; address?: string; tx?: string; note?: string }>;
  stablecoin: { policyId: string; assetName: string; unit: string; decimals: number };
  policy: { perPayment: string; perDay: string; maxAdaOutflowPerPayment: string; allowedRecipients: string[] };
  steps: { step: string; txHash?: string; rejected?: string; detail?: string }[];
}

export interface AgentPayRequest {
  agentId: string;
  amount: string; // decimal, at most 6 places
  asset: "tDUSD" | "ADA";
  payee: string; // a Cardano address
  dallopayInvoiceId: string; // 32 lowercase hex, the id of a dallopay.com payment link
  session?: { spentToday?: string; killSwitch?: boolean };
}

export interface Check {
  ok: boolean;
  rule: string;
  test?: string;
}

export interface Evidence {
  kind: "preprod-tx" | "preprod-refusal" | "devnet-e2e" | "aiken-test";
  step?: string;
  txHash?: string;
  url?: string;
  detail: string;
}

export interface Decision {
  status: 200 | 400 | 403;
  allowed: boolean;
  checks: Check[];
  blockedBy?: { rule: string; test?: string };
  spentToday: string; // after this payment if allowed, unchanged otherwise
  evidence: Evidence[];
}

export const AIKEN_TESTS_FILE = "on-chain/validators/agent_spend_policy.ak";

const HEX32 = /^[0-9a-f]{32}$/;
const ADDR = /^addr(_test)?1[02-9ac-hj-np-z]{20,120}$/;

/** "12.5" → 12_500_000n; null unless a non-negative decimal with ≤ 6 places. */
export function units(text: unknown): bigint | null {
  if (typeof text !== "string" && typeof text !== "number") return null;
  const t = String(text).trim();
  if (!/^\d{1,15}(\.\d{1,6})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  return BigInt(w) * UNIT + BigInt(f.padEnd(6, "0"));
}

export function show(q: bigint): string {
  const frac = (q % UNIT).toString().padStart(6, "0").replace(/0+$/, "");
  return `${(q / UNIT).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

/** "100 tDUSD" → 100_000_000n */
function figure(text: string): bigint {
  const v = units(text.split(" ")[0]);
  if (v === null) throw new Error(`Unreadable policy figure: ${text}`);
  return v;
}

export function policyOf(d: DeploymentRecord) {
  return {
    perPayment: figure(d.policy.perPayment),
    perDay: figure(d.policy.perDay),
    maxAda: figure(d.policy.maxAdaOutflowPerPayment),
    allowed: d.policy.allowedRecipients,
  };
}

export function cardanoscan(network: string, tx: string) {
  return `https://${network === "mainnet" ? "" : `${network}.`}cardanoscan.io/transaction/${tx}`;
}

function recorded(d: DeploymentRecord, words: string, kind: "preprod-tx" | "preprod-refusal"): Evidence | null {
  const s = d.steps.find((x) => x.step.includes(words));
  if (!s) return null;
  if (kind === "preprod-tx" && s.txHash) {
    return {
      kind,
      step: s.step,
      txHash: s.txHash,
      url: cardanoscan(d.network, s.txHash),
      detail: "Transaction the Preprod run recorded for the same rule path (this relay submits nothing).",
    };
  }
  if (kind === "preprod-refusal" && s.rejected) {
    return {
      kind,
      step: s.step,
      detail: `Preprod node refused the same payment shape: ${s.rejected.split("\n")[0]}`,
    };
  }
  return null;
}

/** The terms an agent receives with HTTP 402 before it pays. */
export function paymentTerms(d: DeploymentRecord) {
  const p = policyOf(d);
  return {
    x402Version: 2,
    network: `cardano:${d.network}`,
    accepts: [
      {
        scheme: "exact",
        asset: "tDUSD",
        unit: d.stablecoin.unit,
        decimals: d.stablecoin.decimals,
        payTo: d.accounts.merchant?.address ?? p.allowed[0],
        maxAmountPerPayment: show(p.perPayment),
      },
    ],
    policy: {
      perPayment: `${show(p.perPayment)} tDUSD`,
      perDay: `${show(p.perDay)} tDUSD`,
      maxAdaOutflowPerPayment: `${show(p.maxAda)} ADA`,
      allowedRecipients: p.allowed,
      enforcedBy: {
        script: "agent_spend_policy (withdraw-0)",
        hash: d.scripts.agent_spend_policy?.hash,
        tests: AIKEN_TESTS_FILE,
      },
      version:
        "Launch policy (step 4 of the Preprod run). The owner later applied 150 / 400 through the time-locked Propose → Apply (steps 12 and 19); the evidence transactions ran under the launch policy.",
    },
    pay: { method: "POST", path: "/api/agent-pay", body: ["agentId", "amount", "asset", "payee", "dallopayInvoiceId"] },
  };
}

/** Check one agent payment against the deployed policy. Pure. */
export function decide(input: unknown, d: DeploymentRecord, chain?: { walletOpen?: boolean }): Decision {
  const req = (input ?? {}) as Partial<AgentPayRequest>;
  const p = policyOf(d);
  const spent = units(req.session?.spentToday ?? "0");
  const amount = units(req.amount ?? "");
  const shapeChecks: Check[] = [
    { ok: typeof req.agentId === "string" && /^[\w.:-]{1,64}$/.test(req.agentId), rule: "agentId is 1–64 letters, digits, . : _ -" },
    { ok: amount !== null, rule: "amount is a decimal with at most 6 places" },
    { ok: req.asset === "tDUSD" || req.asset === "ADA", rule: "asset is tDUSD or ADA" },
    { ok: typeof req.payee === "string" && ADDR.test(req.payee), rule: "payee is a Cardano address" },
    { ok: typeof req.dallopayInvoiceId === "string" && HEX32.test(req.dallopayInvoiceId), rule: "dallopayInvoiceId is a dallopay.com payment-link id (32 hex)" },
    { ok: spent !== null, rule: "session.spentToday, when given, is a decimal" },
  ];
  if (shapeChecks.some((c) => !c.ok)) {
    const first = shapeChecks.find((c) => !c.ok)!;
    return { status: 400, allowed: false, checks: shapeChecks, blockedBy: { rule: first.rule }, spentToday: show(spent ?? 0n), evidence: [] };
  }
  const a = amount!;
  const already = spent!;
  const ada = req.asset === "ADA";
  const killed = req.session?.killSwitch === true || chain?.walletOpen === false;

  const checks: Check[] = killed
    ? [
        {
          ok: false,
          rule: "A wallet UTxO carrying the wallet NFT exists (the kill switch burned it)",
          test: "agent_payment_after_kill_switch_fails",
        },
      ]
    : [
        { ok: a > 0n, rule: "A positive amount leaves the wallet", test: "agent_paying_nothing_fails" },
        ...(ada
          ? [
              {
                ok: a <= p.maxAda,
                rule: `At most ${show(p.maxAda)} ADA leaves the wallet per payment (the policy pays in tDUSD)`,
                test: "agent_draining_ada_fails",
              },
            ]
          : [
              { ok: a <= p.perPayment, rule: `At most ${show(p.perPayment)} tDUSD per payment`, test: "agent_over_per_payment_limit_fails" },
              {
                ok: already + a <= p.perDay,
                rule: `Today's total stays within ${show(p.perDay)} tDUSD (${show(already)} already spent)`,
                test: "agent_over_daily_limit_fails",
              },
            ]),
        { ok: p.allowed.includes(req.payee!), rule: "Paid only to an allow-listed address", test: "agent_paying_unlisted_recipient_fails" },
      ];

  const failed = checks.find((c) => !c.ok);
  const evidence: Evidence[] = [];
  if (!failed) {
    const after = already + a;
    const tx =
      after <= p.perPayment
        ? recorded(d, "Agent pays merchant 100 tDUSD (session key", "preprod-tx")
        : recorded(d, "another 100 tDUSD", "preprod-tx");
    if (tx) evidence.push(tx);
    return { status: 200, allowed: true, checks, spentToday: show(ada ? already : after), evidence };
  }
  const refusal: Record<string, string> = {
    agent_over_per_payment_limit_fails: "over the 100 per-payment limit",
    agent_over_daily_limit_fails: "daily limit",
    agent_paying_unlisted_recipient_fails: "not allow-listed",
  };
  const words = failed.test ? refusal[failed.test] : undefined;
  const r = words ? recorded(d, words, "preprod-refusal") : null;
  if (r) evidence.push(r);
  if (failed.test === "agent_payment_after_kill_switch_fails") {
    evidence.push({
      kind: "devnet-e2e",
      detail:
        "off-chain/src/scenario.integration.test.ts closes the wallet and submits a 10 tDUSD payment; the ledger refuses it. The kill switch has not been run on Preprod.",
    });
  }
  if (failed.test) {
    evidence.push({ kind: "aiken-test", detail: `${AIKEN_TESTS_FILE} · test ${failed.test}() fail` });
  }
  return { status: 403, allowed: false, checks, blockedBy: { rule: failed.rule, test: failed.test }, spentToday: show(already), evidence };
}

/** Deterministic JSON (sorted keys) for hashing. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A DalloPay Invoice Receipt for an allowed or refused agent payment. */
export async function receiptFor(req: AgentPayRequest, decision: Decision, d: DeploymentRecord, issuedAt: string) {
  const body = {
    kind: "DalloPay Invoice Receipt",
    invoice: {
      id: req.dallopayInvoiceId,
      linkFormat: "dallopay.com/pay/<id>",
    },
    network: `cardano:${d.network}`,
    agentId: req.agentId,
    payee: req.payee,
    amount: `${req.amount} ${req.asset}`,
    decision: decision.allowed ? "ALLOWED" : "BLOCKED",
    blockedBy: decision.blockedBy?.test,
    spentToday: `${decision.spentToday} tDUSD`,
    policyScript: d.scripts.agent_spend_policy?.hash,
    evidenceTx: decision.evidence.find((e) => e.txHash)?.txHash,
    settled: false,
    issuedAt,
  };
  return { ...body, receiptHash: await sha256Hex(canonical(body)) };
}
