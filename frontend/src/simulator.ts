/**
 * Interactive simulator: no wallet, no chain, no key.
 *
 * It re-states, check by check, the rules the DalloPay validators enforce
 * (`on-chain/lib/dallopay/spend_policy.ak` `validate_spend` and
 * `on-chain/lib/dallopay/escrow.ak`), so a visitor can try payments and
 * releases and see which on-chain condition accepts or refuses each one.
 * The chain is the authority: every refusal here has a matching attack test
 * under `aiken check`, named next to the check.
 */

const UNIT = 1_000_000n; // tDUSD has 6 decimals
const DAY = 86_400_000;

type Check = { ok: boolean; rule: string; test?: string };

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** "12.5" → 12_500_000n; null when not a non-negative amount with ≤ 6 decimals. */
function units(text: string): bigint | null {
  const t = text.trim();
  if (!/^-?\d+(\.\d{1,6})?$/.test(t)) return null;
  const neg = t.startsWith("-");
  const [w, f = ""] = t.replace("-", "").split(".");
  const v = BigInt(w) * UNIT + BigInt(f.padEnd(6, "0"));
  return neg ? -v : v;
}
function show(q: bigint) {
  const neg = q < 0n;
  const a = neg ? -q : q;
  const frac = (a % UNIT).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "−" : ""}${(a / UNIT).toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}

function verdict(checks: Check[], okText: string) {
  const failed = checks.filter((c) => !c.ok);
  const head = failed.length
    ? `<div class="sim-verdict bad">✕ Refused by the validator: ${esc(failed[0].rule)}</div>`
    : `<div class="sim-verdict ok">✓ ${esc(okText)}</div>`;
  const list = checks
    .map(
      (c) => `<li class="${c.ok ? "ok" : "bad"}"><span>${c.ok ? "✓" : "✕"}</span><div>${esc(c.rule)}${
        c.test && !c.ok ? `<div class="small muted">attack test: <code>${esc(c.test)}</code></div>` : ""
      }</div></li>`,
    )
    .join("");
  return `${head}<ul class="sim-checks">${list}</ul>`;
}

// ------------------------------------------------------------- agent wallet

interface AgentState {
  open: boolean; // false after the kill switch (admin Close)
  balance: bigint;
  day: number;
  spentToday: bigint;
  log: string[];
}

const RECIPIENTS: Record<string, { label: string; allowed: boolean }> = {
  merchant: { label: "Merchant (allow-listed)", allowed: true },
  agent: { label: "The agent itself", allowed: false },
  stranger: { label: "Unknown address", allowed: false },
};

function agentPanel(root: HTMLElement) {
  const st: AgentState = { open: true, balance: 1000n * UNIT, day: 0, spentToday: 0n, log: [] };
  root.innerHTML = `
    <header><h2>Agent spend policy</h2><span class="pill">validate_spend · withdraw-0</span></header>
    <div class="sim-grid">
      <fieldset><legend>Policy (owner, via Settings)</legend>
        <label>Per payment <input id="ap-per" value="100" inputmode="decimal"> tDUSD</label>
        <label>Per day <input id="ap-day" value="250" inputmode="decimal"> tDUSD</label>
        <label>ADA out per payment ≤ <input id="ap-ada" value="2" inputmode="decimal"> ADA</label>
      </fieldset>
      <fieldset><legend>Agent payment</legend>
        <label>Amount <input id="ap-amt" value="100" inputmode="decimal"> tDUSD</label>
        <label>To <select id="ap-to">${Object.entries(RECIPIENTS)
          .map(([k, r]) => `<option value="${k}">${esc(r.label)}</option>`)
          .join("")}</select></label>
        <label>ADA leaving the wallet <input id="ap-lov" value="1.5" inputmode="decimal"> ADA</label>
        <label class="check"><input type="checkbox" id="ap-span"> Validity range crosses midnight</label>
        <label class="check"><input type="checkbox" id="ap-intruder"> Signed by a key that is not the session key</label>
        <label class="check"><input type="checkbox" id="ap-token"> Also moves another token out of the wallet</label>
      </fieldset>
    </div>
    <div class="sim-actions">
      <button id="ap-pay" type="button">Agent pays</button>
      <button id="ap-next" type="button" class="quiet">Next day</button>
      <button id="ap-kill" type="button" class="danger">Kill switch: owner closes the wallet</button>
      <button id="ap-reset" type="button" class="quiet">Reset</button>
    </div>
    <div class="sim-state" id="ap-state"></div>
    <div id="ap-out"></div>
    <ol class="sim-log" id="ap-log"></ol>`;
  const v = (id: string) => (root.querySelector(`#${id}`) as HTMLInputElement).value;
  const on = (id: string) => (root.querySelector(`#${id}`) as HTMLInputElement).checked;
  const out = root.querySelector("#ap-out") as HTMLElement;

  const draw = () => {
    const per = units(v("ap-day")) ?? 0n;
    (root.querySelector("#ap-state") as HTMLElement).innerHTML = st.open
      ? `Wallet <b>${show(st.balance)} tDUSD</b> · day ${st.day + 1} · spent today <b>${show(st.spentToday)} / ${show(per)}</b>`
      : `<b class="bad-ink">Wallet closed by the owner.</b> The wallet NFT is burned, the funds went back to the owner and the spend-policy script is unregistered.`;
    (root.querySelector("#ap-log") as HTMLElement).innerHTML = st.log.map((l) => `<li>${l}</li>`).join("");
    (root.querySelector("#ap-kill") as HTMLButtonElement).disabled = !st.open;
  };

  root.querySelector("#ap-pay")!.addEventListener("click", () => {
    const per = units(v("ap-per"));
    const day = units(v("ap-day"));
    const maxAda = units(v("ap-ada"));
    const amount = units(v("ap-amt"));
    const lov = units(v("ap-lov"));
    const to = RECIPIENTS[v("ap-to")];
    if (per === null || day === null || maxAda === null || amount === null || lov === null) {
      out.innerHTML = `<div class="sim-verdict bad">Enter numbers with at most 6 decimals.</div>`;
      return;
    }
    const checks: Check[] = st.open
      ? [
          { ok: !on("ap-intruder"), rule: "Signed by the session key (wallet M-of-N from Settings)" },
          {
            ok: per > 0n && day >= per && maxAda >= 0n,
            rule: "Policy is valid: positive limits, per-day ≥ per-payment, ADA budget ≥ 0 (policy_valid)",
            test: "policy_with_zero_or_negative_limits_is_rejected",
          },
          { ok: !on("ap-span"), rule: "Validity range finite and inside one period", test: "agent_validity_spanning_two_days_fails" },
          { ok: amount > 0n, rule: "A positive amount of the stablecoin leaves the wallet", test: "agent_with_negative_outflow_fails" },
          { ok: amount <= per, rule: `At most ${show(per)} tDUSD per payment`, test: "agent_over_per_payment_limit_fails" },
          {
            ok: st.spentToday + amount <= day,
            rule: `Today's total stays within ${show(day)} tDUSD (${show(st.spentToday)} already spent)`,
            test: "agent_over_daily_limit_fails",
          },
          { ok: lov <= maxAda, rule: `At most ${show(maxAda)} ADA leaves the wallet`, test: "agent_draining_ada_fails" },
          { ok: !on("ap-token"), rule: "No other token leaves the wallet", test: "agent_moving_other_tokens_fails" },
          { ok: to.allowed, rule: "Stablecoin goes only to allow-listed addresses", test: "agent_paying_unlisted_recipient_fails" },
          { ok: amount <= st.balance, rule: "The wallet holds enough tDUSD (ledger)" },
        ]
      : [
          {
            ok: false,
            rule: "A wallet UTxO carrying the wallet NFT exists (it was burned by the kill switch)",
            test: "agent_payment_after_kill_switch_fails",
          },
        ];
    const passed = checks.every((c) => c.ok);
    out.innerHTML = verdict(checks, "Accepted: the payment lands and the period counter advances");
    if (passed) {
      st.balance -= amount;
      st.spentToday += amount;
    }
    st.log.unshift(
      `${passed ? "✓" : "✕"} day ${st.day + 1}: ${esc(show(amount))} tDUSD → ${esc(to.label)}${
        passed ? "" : ` <span class="muted">(${esc(checks.find((c) => !c.ok)!.rule)})</span>`
      }`,
    );
    draw();
  });
  root.querySelector("#ap-next")!.addEventListener("click", () => {
    st.day += 1;
    st.spentToday = 0n;
    st.log.unshift(`→ day ${st.day + 1}: a new period starts from zero`);
    draw();
  });
  root.querySelector("#ap-kill")!.addEventListener("click", () => {
    st.open = false;
    st.log.unshift(
      `■ Kill switch: the owner (wallet admin) signs <code>Close</code>. No settings delay; ${esc(show(st.balance))} tDUSD return to the owner.`,
    );
    out.innerHTML = verdict(
      [
        { ok: true, rule: "Signed by the wallet admin (the owner)" },
        { ok: true, rule: "The wallet NFT is burned in the same transaction" },
        { ok: true, rule: "The spend-policy script is unregistered (it accepts only because it leaves the wallet)", test: "kill_switch_close_unregisters_spend_policy" },
      ],
      "Wallet closed at once",
    );
    draw();
  });
  root.querySelector("#ap-reset")!.addEventListener("click", () => {
    Object.assign(st, { open: true, balance: 1000n * UNIT, day: 0, spentToday: 0n, log: [] });
    out.innerHTML = "";
    draw();
  });
  draw();
}

// ------------------------------------------------------------- escrow

function vested(total: bigint, start: number, end: number, now: number) {
  if (now <= start) return 0n;
  if (now >= end) return total;
  return (total * BigInt(now - start)) / BigInt(end - start);
}
const feeSplit = (released: bigint, bps: bigint): [bigint, bigint] => {
  const fee = (released * bps) / 10_000n;
  return [released - fee, fee];
};

function escrowPanel(root: HTMLElement) {
  let locked = 300n * UNIT;
  let closed = false;
  root.innerHTML = `
    <header><h2>Streaming escrow</h2><span class="pill">Linear Vesting + fee split</span></header>
    <div class="sim-grid">
      <fieldset><legend>Stream (payer locks)</legend>
        <label>Total <input id="es-total" value="300" inputmode="decimal"> tDUSD</label>
        <label>Fee <input id="es-fee" value="100" inputmode="numeric"> bps <span class="muted small">(100 = 1%, cap 1000)</span></label>
        <label>Duration <input id="es-days" value="10" inputmode="numeric"> days</label>
      </fieldset>
      <fieldset><legend>Release</legend>
        <label>Time <input id="es-time" type="range" min="0" max="100" value="50"> <b id="es-time-v"></b></label>
        <label>Claim amount <input id="es-amt" value="" placeholder="all that has vested" inputmode="decimal"> tDUSD</label>
      </fieldset>
    </div>
    <div class="sim-actions">
      <button id="es-claim" type="button">Payee claims</button>
      <button id="es-settle" type="button" class="quiet">Payer settles the milestone</button>
      <button id="es-refund" type="button" class="quiet">Both stop the stream</button>
      <button id="es-reset" type="button" class="quiet">Reset</button>
    </div>
    <div class="sim-state" id="es-state"></div>
    <div id="es-out"></div>`;
  const v = (id: string) => (root.querySelector(`#${id}`) as HTMLInputElement).value;
  const out = root.querySelector("#es-out") as HTMLElement;
  const terms = () => {
    const total = units(v("es-total")) ?? 0n;
    const bps = BigInt(Number.parseInt(v("es-fee"), 10) || 0);
    const days = Math.max(1, Number.parseInt(v("es-days"), 10) || 1);
    const pct = Number(v("es-time"));
    const end = days * DAY;
    const now = Math.round((pct / 100) * end * 1.2); // the slider runs 20% past the end
    return { total, bps, end, now, vestedNow: vested(total, 0, end, now) };
  };
  const draw = () => {
    const t = terms();
    if (!closed && locked > t.total) locked = t.total;
    const claimed = t.total - locked;
    (root.querySelector("#es-time-v") as HTMLElement).textContent = `day ${(t.now / DAY).toFixed(1)}`;
    (root.querySelector("#es-state") as HTMLElement).innerHTML = closed
      ? `Stream closed: nothing is left at the escrow.`
      : `Vested <b>${show(t.vestedNow)}</b> · claimed <b>${show(claimed)}</b> · claimable <b>${show(
          t.vestedNow > claimed ? t.vestedNow - claimed : 0n,
        )}</b> · locked <b>${show(locked)}</b> tDUSD
        <div class="bar"><span style="width:${t.total > 0n ? Number((t.vestedNow * 1000n) / t.total) / 10 : 0}%"></span></div>`;
  };
  const wellFormed = (t: ReturnType<typeof terms>): Check[] => [
    { ok: t.total > 0n, rule: "Exactly one positive, non-ada asset is streamed", test: "datum_with_zero_or_negative_total_is_malformed" },
    { ok: t.bps >= 0n && t.bps <= 1000n, rule: "Fee between 0 and 1000 bps (10%)", test: "claim_with_fee_above_cap_fails" },
  ];
  const splitText = (released: bigint, bps: bigint) => {
    const [payee, fee] = feeSplit(released, bps);
    return `payee ${show(payee)} · treasury fee ${show(fee)} tDUSD${
      released > 0n && fee === 0n && bps > 0n ? " (the floored fee rounds to 0 below 1 base unit; see the Security Model)" : ""
    }`;
  };
  root.querySelector("#es-claim")!.addEventListener("click", () => {
    const t = terms();
    const claimed = t.total - locked;
    const want = v("es-amt").trim() ? units(v("es-amt")) : t.vestedNow - claimed;
    if (want === null) {
      out.innerHTML = `<div class="sim-verdict bad">Enter a number with at most 6 decimals.</div>`;
      return;
    }
    const checks: Check[] = closed
      ? [{ ok: false, rule: "An escrow UTxO is still open" }]
      : [
          ...wellFormed(t),
          { ok: t.now > 0, rule: "Validity lower bound after the start (vesting read at the lower bound)", test: "claim_at_slot_boundary_before_start_fails" },
          { ok: want > 0n, rule: "The release is positive", test: "claim_releasing_nothing_fails" },
          { ok: claimed + want <= t.vestedNow, rule: `At most what has vested (${show(t.vestedNow)}) has left`, test: "claim_more_than_vested_fails" },
          { ok: want <= locked, rule: "The escrow holds that much" },
        ];
    const ok = checks.every((c) => c.ok);
    out.innerHTML = verdict(checks, `Claim accepted: ${splitText(want, t.bps)}; each payout is tagged with the escrow input (double-satisfaction guard)`);
    if (ok) locked -= want;
    if (ok && locked === 0n) closed = true;
    draw();
  });
  root.querySelector("#es-settle")!.addEventListener("click", () => {
    const t = terms();
    const checks: Check[] = closed
      ? [{ ok: false, rule: "An escrow UTxO is still open" }]
      : [...wellFormed(t), { ok: true, rule: "Signed by the payer" }, { ok: locked > 0n, rule: "Something is locked", test: "settle_with_nothing_locked_fails" }];
    const ok = checks.every((c) => c.ok);
    out.innerHTML = verdict(checks, `Milestone settled: everything left goes out now, ${splitText(locked, t.bps)}`);
    if (ok) {
      locked = 0n;
      closed = true;
    }
    draw();
  });
  root.querySelector("#es-refund")!.addEventListener("click", () => {
    const t = terms();
    const unvested = t.total - t.vestedNow;
    const toPayer = locked < unvested ? locked : unvested;
    const toPayee = locked - toPayer;
    const checks: Check[] = closed
      ? [{ ok: false, rule: "An escrow UTxO is still open" }]
      : [...wellFormed(t), { ok: true, rule: "Signed by both payer and payee", test: "refund_signed_by_payer_alone_fails" }];
    const ok = checks.every((c) => c.ok);
    out.innerHTML = verdict(
      checks,
      `Stopped: vested part to the payee (${splitText(toPayee, t.bps)}), unvested ${show(toPayer)} tDUSD back to the payer`,
    );
    if (ok) {
      locked = 0n;
      closed = true;
    }
    draw();
  });
  root.querySelector("#es-reset")!.addEventListener("click", () => {
    locked = terms().total;
    closed = false;
    out.innerHTML = "";
    draw();
  });
  for (const id of ["es-total", "es-fee", "es-days", "es-time"])
    root.querySelector(`#${id}`)!.addEventListener("input", () => {
      if (id === "es-total") {
        locked = terms().total;
        closed = false;
      }
      draw();
    });
  draw();
}

export function mountSimulator(agent: HTMLElement, escrow: HTMLElement) {
  agentPanel(agent);
  escrowPanel(escrow);
}
