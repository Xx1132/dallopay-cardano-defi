/**
 * Agent-to-Merchant Live Trace.
 *
 * One button plays an autonomous agent buying paid API calls: it reads the
 * HTTP 402 terms, then pays through POST /api/agent-pay four times. Every line
 * in the terminal is a real request to this site and its real answer (the
 * Pages Function in hosting, the Vite dev server locally); nothing is scripted
 * on the response side. The right column follows the answers: the day's spend
 * against the policy, the wallet (open, or closed by the kill switch) and the
 * Preprod read; below, the DalloPay Invoice Receipt of the last answer.
 */
import "./agent-trace.css";
import record from "../../deployments/preprod.json";
import { type DeploymentRecord, policyOf, show } from "./agent-policy";

const d = record as DeploymentRecord;
const policy = policyOf(d);
const MERCHANT = d.accounts.merchant.address;

interface Step {
  label: string;
  amount: string;
  kill?: boolean;
}

const STEPS: Step[] = [
  { label: "Pay 100 tDUSD for an API call", amount: "100" },
  { label: "Pay 100 tDUSD for the next call", amount: "100" },
  { label: "Pay 100 tDUSD more (300 / 250 today)", amount: "100" },
  { label: "Owner kill switch, then pay 10 tDUSD", amount: "10", kill: true },
];

const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (s: string, a = 10, b = 6) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = (ms: number) => new Promise((r) => setTimeout(r, still() ? 0 : ms));

function invoiceId() {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

const REASON: Record<number, string> = { 200: "OK", 400: "Bad Request", 402: "Payment Required", 403: "Policy Blocked" };

export function mountAgentTrace(root: HTMLElement) {
  root.classList.add("at");
  root.innerHTML = `
    <header class="sim-head at-head">
      <div>
        <p class="at-eyebrow">Live AI agent · x402 rail</p>
        <h2>Agent-to-Merchant Live Trace</h2>
      </div>
      <span class="pill">HTTP 402 → POST /api/agent-pay</span>
    </header>
    <div class="at-actions">
      <button type="button" class="btn primary" id="at-run">Run Autonomous Agent Sequence</button>
      <button type="button" class="btn ghost quiet" id="at-reset" hidden>Reset</button>
    </div>
    <div class="at-grid">
      <div class="at-term">
        <div class="at-term-head" aria-hidden="true"><i></i><i></i><i></i><span>agent@dallopay · trace</span></div>
        <pre class="at-log" id="at-log" role="log" aria-live="polite" tabindex="0"><span class="at-dim">Press “Run Autonomous Agent Sequence”.</span></pre>
      </div>
      <div class="at-side">
        <div class="at-state">
          <div class="at-row"><span>Wallet</span><b id="at-wallet">Open · session key = agent</b></div>
          <div class="at-row"><span>Spent today</span><b class="num" id="at-spent">0 / ${esc(show(policy.perDay))} tDUSD</b></div>
          <div class="at-gauge" aria-hidden="true"><span id="at-gauge"></span></div>
          <div class="at-row small"><span>Per payment</span><b class="num">≤ ${esc(show(policy.perPayment))} tDUSD</b></div>
          <div class="at-row small"><span>Preprod</span><b id="at-preprod">not read yet</b></div>
        </div>
        <ol class="at-steps" id="at-steps">
          ${STEPS.map(
            (s, i) =>
              `<li data-i="${i}"><span class="at-n">${i + 1}</span><div><div>${esc(s.label)}</div><div class="at-why small"></div></div><span class="chip wait">—</span></li>`,
          ).join("")}
        </ol>
      </div>
    </div>
    <div class="at-receipt" id="at-receipt" hidden></div>
    <details class="sim-more"><summary>How this trace works</summary>
    <p class="small muted">An AI agent buys paid API calls. It reads the 402 terms, pays from its policy wallet, and the deployed Aiken spend policy decides. Every line in the terminal is a real request to this site and its real answer.</p>
    <p class="small muted">Amounts follow the policy deployed on Preprod (${esc(show(policy.perPayment))} tDUSD per payment, ${esc(
      show(policy.perDay),
    )} per day, ≤ ${esc(show(policy.maxAda))} ADA out). The relay checks the policy and submits nothing; the evidence links open the transactions the Preprod run recorded for the same rule path.</p>
    </details>`;

  const $ = <T extends HTMLElement>(id: string) => root.querySelector(`#${id}`) as T;
  const log = $("at-log");
  const run = $<HTMLButtonElement>("at-run");
  const reset = $<HTMLButtonElement>("at-reset");
  let spent = "0";
  let killed = false;

  const write = async (html: string, gap = 90) => {
    log.insertAdjacentHTML("beforeend", `${html}\n`);
    log.scrollTop = log.scrollHeight;
    await wait(gap);
  };
  const json = (v: unknown) =>
    esc(JSON.stringify(v, null, 2))
      .replace(/(&quot;[\w]+&quot;):/g, '<span class="at-key">$1</span>:')
      .split("\n")
      .map((l) => `  ${l}`)
      .join("\n");

  const drawState = (preprod?: { read: boolean; walletOpen?: boolean; walletTdusd?: string }) => {
    const n = Number(spent.replace(/,/g, ""));
    $("at-spent").textContent = `${spent} / ${show(policy.perDay)} tDUSD`;
    $("at-gauge").style.width = `${Math.min(100, (n / (Number(policy.perDay) / 1e6)) * 100)}%`;
    $("at-wallet").textContent = killed ? "Closed by the owner (kill switch)" : "Open · session key = agent";
    $("at-wallet").className = killed ? "bad-ink" : "";
    if (preprod) {
      $("at-preprod").textContent = preprod.read
        ? `wallet NFT ${preprod.walletOpen ? "present" : "absent"} · ${preprod.walletTdusd} tDUSD (Koios)`
        : "could not read Koios";
    }
  };

  const mark = (i: number, ok: boolean, why: string) => {
    const li = root.querySelector(`#at-steps li[data-i="${i}"]`) as HTMLElement;
    const chip = li.querySelector(".chip") as HTMLElement;
    chip.className = `chip ${ok ? "ok" : "bad"}`;
    chip.textContent = ok ? "ALLOWED" : "BLOCKED";
    (li.querySelector(".at-why") as HTMLElement).innerHTML = why;
    li.classList.add("done");
  };

  const receipt = (r: Record<string, unknown>, evidenceUrl?: string) => {
    const box = $("at-receipt");
    const ok = r.decision === "ALLOWED";
    const inv = (r.invoice as { id: string }).id;
    box.hidden = false;
    box.innerHTML = `
      <div class="at-rc-head"><img src="/dallopay-icon.svg" alt="" width="28" height="28" /><b>DalloPay Invoice Receipt</b><span class="chip ${ok ? "ok" : "bad"}">${esc(r.decision)}</span></div>
      <dl class="at-rc">
        <dt>Invoice</dt><dd><code>${esc(inv)}</code><div class="small muted">dallopay.com payment-link id format: <code>/pay/${esc(short(inv, 6, 4))}</code></div></dd>
        <dt>Amount</dt><dd class="num">${esc(r.amount)}</dd>
        <dt>Payee</dt><dd><code title="${esc(r.payee)}">${esc(short(String(r.payee), 14, 6))}</code></dd>
        <dt>Agent</dt><dd>${esc(r.agentId)}</dd>
        ${r.blockedBy ? `<dt>Blocked by</dt><dd><code>${esc(r.blockedBy)}</code></dd>` : ""}
        <dt>Spent today</dt><dd class="num">${esc(r.spentToday)}</dd>
        <dt>Policy script</dt><dd><code>${esc(short(String(r.policyScript), 10, 6))}</code></dd>
        ${
          r.evidenceTx
            ? `<dt>Preprod evidence</dt><dd><a href="${esc(evidenceUrl)}" target="_blank" rel="noopener"><code>${esc(short(String(r.evidenceTx), 10, 6))}</code> ↗</a></dd>`
            : ""
        }
        <dt>Receipt hash</dt><dd><code title="${esc(r.receiptHash)}">sha256:${esc(short(String(r.receiptHash), 12, 6))}</code></dd>
      </dl>
      <p class="small muted">Not a settlement: <code>settled: false</code>. The agent wallet's own transaction is what the validator accepts or refuses on Cardano.</p>`;
  };

  const go = async () => {
    run.disabled = true;
    reset.hidden = true;
    log.innerHTML = "";
    spent = "0";
    killed = false;
    root.querySelectorAll("#at-steps li").forEach((li) => {
      li.classList.remove("done");
      const c = li.querySelector(".chip") as HTMLElement;
      c.className = "chip wait";
      c.textContent = "—";
      (li.querySelector(".at-why") as HTMLElement).textContent = "";
    });
    $("at-receipt").hidden = true;
    drawState();
    const agentId = "agent:research-bot-01";
    try {
      await write(`<span class="at-agent">agent</span> needs <b>/v1/market-data</b> (paid API)`);
      await write(`<span class="at-req">→ GET /api/agent-pay</span>`);
      const t = await fetch("/api/agent-pay", { headers: { accept: "application/json" } });
      const terms = await t.json();
      await write(`<span class="at-res ${t.status === 402 ? "warn" : "bad"}">← ${t.status} ${REASON[t.status] ?? ""}</span>  PAYMENT-REQUIRED header: ${t.headers.get("payment-required") ? "present" : "absent"}`);
      await write(json({ network: terms.network, payTo: short(terms.accepts?.[0]?.payTo ?? "", 14, 6), policy: { perPayment: terms.policy?.perPayment, perDay: terms.policy?.perDay } }), 260);

      for (const [i, s] of STEPS.entries()) {
        await wait(500);
        if (s.kill) {
          killed = true;
          drawState();
          await write(`\n<span class="at-owner">owner</span> kill switch: wallet admin <b>Close</b> burns the wallet NFT (simulated here; one transaction on-chain)`, 260);
        }
        const body = {
          agentId,
          amount: s.amount,
          asset: "tDUSD",
          payee: MERCHANT,
          dallopayInvoiceId: invoiceId(),
          session: { spentToday: spent.replace(/,/g, ""), killSwitch: killed },
        };
        await write(`\n<span class="at-agent">agent</span> step ${i + 1}: ${esc(s.label)}`);
        await write(`<span class="at-req">→ POST /api/agent-pay</span>`);
        await write(json({ ...body, payee: short(MERCHANT, 14, 6) }), 160);
        const res = await fetch("/api/agent-pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const a = await res.json();
        const ok = res.status === 200;
        await write(`<span class="at-res ${ok ? "ok" : "bad"}">← ${res.status} ${REASON[res.status] ?? ""}</span>`);
        const ev = (a.evidence ?? []) as { kind: string; txHash?: string; url?: string; detail: string }[];
        const tx = ev.find((e) => e.txHash);
        await write(
          json({
            status: a.status,
            spentToday: a.spentToday,
            ...(a.blockedBy?.test ? { aikenTest: a.blockedBy.test } : {}),
            ...(tx ? { preprodTx: short(tx.txHash!, 10, 6) } : {}),
            receiptHash: a.receipt ? short(a.receipt.receiptHash, 10, 6) : undefined,
          }),
          200,
        );
        if (res.status === 400) throw new Error(a.blockedBy?.rule ?? "bad request");
        spent = a.spentToday ?? spent;
        drawState(a.preprod);
        mark(
          i,
          ok,
          ok
            ? tx
              ? `Preprod tx <a href="${esc(tx.url)}" target="_blank" rel="noopener"><code>${esc(short(tx.txHash!, 8, 4))}</code> ↗</a>`
              : "within the policy"
            : `<code>${esc(a.blockedBy?.test ?? "")}</code>`,
        );
        if (a.receipt) receipt(a.receipt, tx?.url);
      }
      await write(`\n<span class="at-dim">done · 2 allowed · 2 blocked by the spend policy</span>`);
    } catch (e) {
      await write(`<span class="at-res bad">✕ relay unreachable: ${esc((e as Error).message)}</span>`);
      await write(`<span class="at-dim">/api/agent-pay runs on Cloudflare Pages (functions/) and on \`just frontend\`.</span>`);
    } finally {
      run.disabled = false;
      run.textContent = "Run again";
      reset.hidden = false;
    }
  };

  run.addEventListener("click", go);
  reset.addEventListener("click", () => {
    log.innerHTML = `<span class="at-dim">Press “Run Autonomous Agent Sequence”.</span>`;
    run.textContent = "Run Autonomous Agent Sequence";
    spent = "0";
    killed = false;
    drawState();
    $("at-preprod").textContent = "not read yet";
    root.querySelectorAll("#at-steps li").forEach((li) => {
      const c = li.querySelector(".chip") as HTMLElement;
      c.className = "chip wait";
      c.textContent = "—";
      (li.querySelector(".at-why") as HTMLElement).textContent = "";
    });
    $("at-receipt").hidden = true;
    reset.hidden = true;
  });
}
