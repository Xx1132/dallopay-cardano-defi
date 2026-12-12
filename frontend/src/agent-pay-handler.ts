/**
 * The HTTP side of the agent payment rail, shared by the Pages Function
 * (`functions/api/agent-pay.ts`) and the Vite dev server (vite.config.ts).
 *
 *   GET  /api/agent-pay  → 402 Payment Required, the terms (body and the
 *                          PAYMENT-REQUIRED header, base64 JSON, as in x402 v2)
 *   POST /api/agent-pay  → 200 allowed · 403 blocked by the policy · 400 bad request
 *
 * Before deciding it reads Preprod once: is the agent wallet's NFT still at the
 * wallet address (Koios, public, 2.5 s budget)? A wallet closed on-chain blocks
 * the payment like the simulated kill switch does. If Preprod cannot be read,
 * the answer says so (`preprod.read: false`) and the policy check still runs.
 * Nothing is stored, signed or submitted.
 */
import { type AgentPayRequest, type DeploymentRecord, decide, paymentTerms, receiptFor } from "./agent-policy";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function b64(text: string) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export interface PreprodState {
  read: boolean;
  walletOpen?: boolean;
  walletTdusd?: string;
  source: string;
  checkedAt: string;
}

async function readPreprod(d: DeploymentRecord, fetcher: typeof fetch): Promise<PreprodState> {
  const checkedAt = new Date().toISOString();
  const wallet = d.scripts.agent_wallet;
  const source = `https://${d.network}.koios.rest/api/v1/address_info`;
  if (!wallet?.address) return { read: false, source, checkedAt };
  try {
    const res = await fetcher(source, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ _addresses: [wallet.address] }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return { read: false, source, checkedAt };
    const rows = (await res.json()) as { utxo_set?: { asset_list?: { policy_id: string; asset_name?: string; quantity: string }[] }[] }[];
    const utxos = rows[0]?.utxo_set ?? [];
    const assets = utxos.flatMap((u) => u.asset_list ?? []);
    const open = assets.some((a) => a.policy_id === wallet.hash);
    const t = assets
      .filter((a) => a.policy_id === d.stablecoin.policyId && (a.asset_name ?? d.stablecoin.assetName) === d.stablecoin.assetName)
      .reduce((s, a) => s + BigInt(a.quantity), 0n);
    return { read: true, walletOpen: open, walletTdusd: (Number(t) / 10 ** d.stablecoin.decimals).toString(), source, checkedAt };
  } catch {
    return { read: false, source, checkedAt };
  }
}

export async function handleAgentPay(request: Request, d: DeploymentRecord, fetcher: typeof fetch = fetch): Promise<Response> {
  if (request.method === "GET") {
    const terms = paymentTerms(d);
    return new Response(JSON.stringify({ error: "payment_required", ...terms }, null, 2), {
      status: 402,
      headers: { ...JSON_HEADERS, "payment-required": b64(JSON.stringify(terms)) },
    });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers: { ...JSON_HEADERS, allow: "GET, POST" } });
  }
  const text = await request.text();
  if (text.length > 4096) return new Response(JSON.stringify({ error: "body_too_large" }), { status: 413, headers: JSON_HEADERS });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400, headers: JSON_HEADERS });
  }
  const preprod = await readPreprod(d, fetcher);
  const decision = decide(body, d, preprod.read ? { walletOpen: preprod.walletOpen } : undefined);
  const out: Record<string, unknown> = {
    status: decision.status === 200 ? "allowed" : decision.status === 403 ? "policy_blocked" : "bad_request",
    checks: decision.checks,
    blockedBy: decision.blockedBy,
    spentToday: decision.spentToday,
    evidence: decision.evidence,
    preprod,
    settled: false,
    note: "The relay checks the deployed spend policy; the agent wallet's own transaction is what the validator accepts or refuses on-chain.",
  };
  if (decision.status !== 400) {
    out.receipt = await receiptFor(body as AgentPayRequest, decision, d, preprod.checkedAt);
  }
  return new Response(JSON.stringify(out, null, 2), { status: decision.status, headers: JSON_HEADERS });
}
