/**
 * Interactive simulator: no wallet, no chain, no key.
 *
 * It re-states, check by check, the rules the DalloPay validators enforce
 * (`on-chain/lib/dallopay/spend_policy.ak` `validate_spend` and
 * `on-chain/lib/dallopay/escrow.ak`), so a visitor can try payments and
 * releases and see which on-chain condition accepts or refuses each one.
 * The chain is the authority: every refusal here has a matching attack test
 * under `aiken check`, named next to the check.
 *
 * The checks are unchanged from the first version; this file only adds the
 * pictures around them: the daily-limit gauge, the status chip that turns
 * from ALLOWED to BLOCKED, and the payee / treasury split bar.
 */

const UNIT = 1_000_000n; // tDUSD has 6 decimals
const DAY = 86_400_000;

type Check = { ok: boolean; rule: string; test?: string };
type Tone = "idle" | "ok" | "bad" | "closed";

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
/** part / whole as a percentage in [0, 100], one decimal. */
const pct = (part: bigint, whole: bigint) =>
  whole > 0n ? Math.max(0, Math.min(100, Number((part * 1000n) / whole) / 10)) : 0;

const testTag = (test: string) =>
  `<code class="test-tag" title="aiken check: this attack test passes, so the validator refuses the transaction">${esc(test)}</code>`;

/** The list of checks, failed ones carrying the Aiken attack test that proves the refusal. */
function checkList(checks: Check[]) {
  return `<ul class="sim-checks">${checks
    .map(
      (c) => `<li class="${c.ok ? "ok" : "bad"}"${c.test && c.ok ? ` title="Guarded by the attack test ${esc(c.test)}"` : ""}>
        <span class="tick" aria-hidden="true">${c.ok ? "✓" : "✕"}</span>
        <div>${esc(c.rule)}${c.test && !c.ok ? `<div>${testTag(c.test)}</div>` : ""}</div></li>`,
    )
    .join("")}</ul>`;
}

/** The big status chip: what the validator said about the last action. */
function status(el: HTMLElement, tone: Tone, label: string, detail = "", test = "") {
  el.className = `sim-status ${tone}`;
  el.innerHTML = `<span class="sim-chip"><span class="led" aria-hidden="true"></span>${esc(label)}</span>
    <span class="sim-detail">${esc(detail)}${test ? ` ${testTag(test)}` : ""}</span>`;
  if (tone === "ok" || tone === "bad") {
    el.classList.remove("flash");
    void el.offsetWidth; // restart the one-shot transition
    el.classList.add("flash");
  }
}

function result(statusEl: HTMLElement, checks: Check[], okText: string) {
  const failed = checks.find((c) => !c.ok);
  if (failed) status(statusEl, "bad", "BLOCKED BY AIKEN VALIDATOR", failed.rule, failed.test);
  else status(statusEl, "ok", "ALLOWED", okText);
  return checkList(checks);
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
    <header class="sim-head">
      <div><h2>Spend Policy</h2><p class="muted small">Daily limit enforced by the Aiken validator.</p></div>
      <span class="pill">validate_spend · withdraw-0</span>
    </header>
    <div class="sim-status idle" id="ap-status"></div>
    <div class="meter" id="ap-meter">
      <div class="meter-top">
        <span class="muted">Spent today <span class="day-tag" id="ap-dayno"></span></span>
        <b class="num" id="ap-used"></b>
      </div>
      <div class="gauge big" id="ap-gauge"><span class="spent"></span><span class="next"></span></div>
      <div class="meter-foot">
        <span id="ap-after"></span>
        <span class="num muted" id="ap-balance"></span>
      </div>
    </div>
    <div class="sim-actions">
      <button id="ap-pay" type="button">Agent pays</button>
      <button id="ap-next" type="button" class="quiet">Next day</button>
      <button id="ap-kill" type="button" class="danger">Kill switch · owner closes</button>
      <button id="ap-reset" type="button" class="quiet">Reset</button>
    </div>
    <details class="sim-more"><summary>Policy limits, payment and attack cases</summary>
    <div class="sim-grid">
      <fieldset><legend>Policy · owner, via Settings</legend>
        <label><span>Per payment</span><span class="field-unit"><input id="ap-per" value="100" inputmode="decimal"><i>tDUSD</i></span></label>
        <label><span>Per day</span><span class="field-unit"><input id="ap-day" value="250" inputmode="decimal"><i>tDUSD</i></span></label>
        <label><span>ADA out per payment ≤</span><span class="field-unit"><input id="ap-ada" value="2" inputmode="decimal"><i>ADA</i></span></label>
      </fieldset>
      <fieldset><legend>Agent payment</legend>
        <label><span>Amount</span><span class="field-unit"><input id="ap-amt" value="100" inputmode="decimal"><i>tDUSD</i></span></label>
        <label><span>To</span><select id="ap-to">${Object.entries(RECIPIENTS)
          .map(([k, r]) => `<option value="${k}">${esc(r.label)}</option>`)
          .join("")}</select></label>
        <label><span>ADA leaving the wallet</span><span class="field-unit"><input id="ap-lov" value="1.5" inputmode="decimal"><i>ADA</i></span></label>
      </fieldset>
      <fieldset class="attacks"><legend>Try an attack</legend>
        <label class="check"><input type="checkbox" id="ap-span"> Validity range crosses midnight</label>
        <label class="check"><input type="checkbox" id="ap-intruder"> Signed by a key that is not the session key</label>
        <label class="check"><input type="checkbox" id="ap-token"> Also moves another token out of the wallet</label>
      </fieldset>
    </div>
    </details>
    <details class="sim-more"><summary>Validator checks</summary><div id="ap-out"><p class="muted small">Press “Agent pays” to see every check.</p></div></details>
    <details class="sim-more"><summary>Payment log <span class="muted" id="ap-count"></span></summary><ol class="sim-log" id="ap-log"></ol></details>`;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector(`#${id}`) as T;
  const v = (id: string) => $<HTMLInputElement>(id).value;
  const on = (id: string) => $<HTMLInputElement>(id).checked;
  const out = $("ap-out");
  const statusEl = $("ap-status");
  status(statusEl, "idle", "READY", "Pay the merchant twice, then a third time: the daily limit refuses it.");

  /** The gauge: today's spending, plus the payment in the form as a lighter segment. */
  const draw = () => {
    const day = units(v("ap-day")) ?? 0n;
    const amount = units(v("ap-amt"));
    const meter = $("ap-meter");
    $("ap-dayno").textContent = `day ${st.day + 1}`;
    $("ap-used").textContent = `${show(st.spentToday)} / ${show(day)} tDUSD`;
    $("ap-balance").textContent = st.open ? `wallet ${show(st.balance)} tDUSD` : "wallet closed";
    const spentPct = pct(st.spentToday, day);
    const next = amount !== null && amount > 0n ? amount : 0n;
    const over = st.spentToday + next > day;
    const nextPct = Math.max(0, Math.min(100 - spentPct, pct(st.spentToday + next, day) - spentPct));
    const gauge = $("ap-gauge");
    (gauge.querySelector(".spent") as HTMLElement).style.width = `${spentPct}%`;
    (gauge.querySelector(".next") as HTMLElement).style.width = `${over ? 100 - spentPct : nextPct}%`;
    gauge.dataset.level = !st.open ? "closed" : spentPct >= 100 ? "full" : spentPct >= 80 ? "high" : "ok";
    gauge.dataset.next = over ? "over" : "fits";
    meter.dataset.closed = String(!st.open);
    $("ap-after").innerHTML = !st.open
      ? `<span class="bad-ink">Kill switch used: no payment can leave.</span>`
      : next === 0n
        ? `<span class="muted">Enter an amount to preview it on the gauge.</span>`
        : over
          ? `<span class="bad-ink">+${esc(show(next))} would make ${esc(show(st.spentToday + next))}: over the daily limit</span>`
          : `<span class="muted">+${esc(show(next))} → ${esc(show(st.spentToday + next))} / ${esc(show(day))} after this payment</span>`;
    $("ap-log").innerHTML = st.log.map((l) => `<li>${l}</li>`).join("");
    $("ap-count").textContent = st.log.length ? `· ${st.log.length}` : "";
    $<HTMLButtonElement>("ap-kill").disabled = !st.open;
    $<HTMLButtonElement>("ap-pay").disabled = false;
  };

  $("ap-pay").addEventListener("click", () => {
    const per = units(v("ap-per"));
    const day = units(v("ap-day"));
    const maxAda = units(v("ap-ada"));
    const amount = units(v("ap-amt"));
    const lov = units(v("ap-lov"));
    const to = RECIPIENTS[v("ap-to")];
    if (per === null || day === null || maxAda === null || amount === null || lov === null) {
      status(statusEl, "bad", "CHECK THE NUMBERS", "Enter numbers with at most 6 decimals.");
      out.innerHTML = "";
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
    if (passed) {
      st.balance -= amount;
      st.spentToday += amount;
    }
    out.innerHTML = result(statusEl, checks, `${show(amount)} tDUSD lands at the merchant; the period counter advances to ${show(st.spentToday)}.`);
    st.log.unshift(
      `<span class="${passed ? "ok-ink" : "bad-ink"}">${passed ? "✓" : "✕"}</span> day ${st.day + 1}: ${esc(show(amount))} tDUSD → ${esc(to.label)}${
        passed ? "" : ` <span class="muted">(${esc(checks.find((c) => !c.ok)!.rule)})</span>`
      }`,
    );
    draw();
  });
  $("ap-next").addEventListener("click", () => {
    st.day += 1;
    st.spentToday = 0n;
    st.log.unshift(`→ day ${st.day + 1}: a new period starts from zero`);
    if (st.open) status(statusEl, "idle", "NEW PERIOD", `Day ${st.day + 1}: the daily counter starts from zero.`);
    draw();
  });
  $("ap-kill").addEventListener("click", () => {
    st.open = false;
    st.log.unshift(
      `■ Kill switch: the owner (wallet admin) signs <code>Close</code>. No settings delay; ${esc(show(st.balance))} tDUSD return to the owner.`,
    );
    status(
      statusEl,
      "closed",
      "WALLET CLOSED · KILL SWITCH",
      `The NFT is burned and ${show(st.balance)} tDUSD went back to the owner. Try paying again.`,
      "kill_switch_close_unregisters_spend_policy",
    );
    out.innerHTML = checkList([
      { ok: true, rule: "Signed by the wallet admin (the owner)" },
      { ok: true, rule: "The wallet NFT is burned in the same transaction" },
      { ok: true, rule: "The spend-policy script is unregistered (it accepts only because it leaves the wallet)", test: "kill_switch_close_unregisters_spend_policy" },
    ]);
    draw();
  });
  $("ap-reset").addEventListener("click", () => {
    Object.assign(st, { open: true, balance: 1000n * UNIT, day: 0, spentToday: 0n, log: [] });
    out.innerHTML = `<p class="muted small">Press “Agent pays” to see every check.</p>`;
    status(statusEl, "idle", "READY", "Pay the merchant twice, then a third time: the daily limit refuses it.");
    draw();
  });
  for (const id of ["ap-amt", "ap-day", "ap-per"]) $(id).addEventListener("input", draw);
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
  /** The last release that went through, for the split bar; null shows a preview instead. */
  let last: { label: string; payee: bigint; fee: bigint; payer?: bigint } | null = null;
  root.innerHTML = `
    <header class="sim-head">
      <div><h2>Stream Escrow</h2><p class="muted small">Every release splits payee and treasury fee in one transaction.</p></div>
      <span class="pill">Linear Vesting + fee split</span>
    </header>
    <div class="sim-status idle" id="es-status"></div>
    <div class="meter">
      <div class="meter-top"><span class="muted">Stream · <b id="es-time-v" class="num"></b></span><b class="num" id="es-total-v"></b></div>
      <div class="stream" id="es-stream"><span class="claimed"></span><span class="vested"></span></div>
      <div class="legend" id="es-legend"></div>
    </div>
    <div class="splitbox" id="es-split"></div>
    <label class="range time-row"><span>Time</span><input id="es-time" type="range" min="0" max="100" value="50" aria-label="Time since the stream started"></label>
    <div class="sim-actions">
      <button id="es-claim" type="button">Payee claims</button>
      <button id="es-settle" type="button" class="quiet">Payer settles the milestone</button>
      <button id="es-refund" type="button" class="quiet">Both stop the stream</button>
      <button id="es-reset" type="button" class="quiet">Reset</button>
    </div>
    <details class="sim-more"><summary>Stream terms and claim amount</summary>
    <div class="sim-grid">
      <fieldset><legend>Stream · payer locks</legend>
        <label><span>Total</span><span class="field-unit"><input id="es-total" value="300" inputmode="decimal"><i>tDUSD</i></span></label>
        <label><span>Fee <span class="muted small">(100 = 1%, cap 1000)</span></span><span class="field-unit"><input id="es-fee" value="100" inputmode="numeric"><i>bps</i></span></label>
        <label><span>Duration</span><span class="field-unit"><input id="es-days" value="10" inputmode="numeric"><i>days</i></span></label>
      </fieldset>
      <fieldset><legend>Release</legend>
        <label><span>Claim amount</span><span class="field-unit"><input id="es-amt" value="" placeholder="all vested" inputmode="decimal"><i>tDUSD</i></span></label>
      </fieldset>
    </div>
    </details>
    <details class="sim-more"><summary>Validator checks</summary><div id="es-out"><p class="muted small">Press “Payee claims” to see every check.</p></div></details>`;
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector(`#${id}`) as T;
  const v = (id: string) => $<HTMLInputElement>(id).value;
  const out = $("es-out");
  const statusEl = $("es-status");
  status(statusEl, "idle", "READY", "Move the time slider, then claim: the split bar shows where each unit goes.");
  const terms = () => {
    const total = units(v("es-total")) ?? 0n;
    const bps = BigInt(Number.parseInt(v("es-fee"), 10) || 0);
    const days = Math.max(1, Number.parseInt(v("es-days"), 10) || 1);
    const p = Number(v("es-time"));
    const end = days * DAY;
    const now = Math.round((p / 100) * end * 1.2); // the slider runs 20% past the end
    return { total, bps, end, now, vestedNow: vested(total, 0, end, now) };
  };
  const splitBar = (title: string, payee: bigint, fee: bigint, payer?: bigint) => {
    const whole = payee + fee + (payer ?? 0n);
    const wPayee = pct(payee, whole);
    const wFee = pct(fee, whole);
    const wPayer = payer !== undefined ? pct(payer, whole) : 0;
    return `<div class="split-top"><span class="muted">${esc(title)}</span><b class="num">${show(whole)} tDUSD</b></div>
      <div class="split big" role="img" aria-label="Payee ${show(payee)}, treasury ${show(fee)}${payer !== undefined ? `, back to payer ${show(payer)}` : ""} tDUSD">
        <span class="payee" style="width:${wPayee}%"></span><span class="treasury" style="width:${wFee}%"></span>${
          payer !== undefined ? `<span class="payer" style="width:${wPayer}%"></span>` : ""
        }</div>
      <div class="split-legend">
        <span><i class="payee"></i>Payee <b class="num">${show(payee)}</b> <em>${wPayee.toFixed(1)}%</em></span>
        <span><i class="treasury"></i>Treasury <b class="num">${show(fee)}</b> <em>${wFee.toFixed(1)}%</em></span>
        ${payer !== undefined ? `<span><i class="payer"></i>Back to payer <b class="num">${show(payer)}</b> <em>${wPayer.toFixed(1)}%</em></span>` : ""}
      </div>`;
  };
  const draw = () => {
    const t = terms();
    if (!closed && locked > t.total) locked = t.total;
    const claimed = t.total - locked;
    const claimable = t.vestedNow > claimed ? t.vestedNow - claimed : 0n;
    $("es-time-v").textContent = `day ${(t.now / DAY).toFixed(1)} of ${(t.end / DAY).toFixed(0)}`;
    $("es-total-v").textContent = `${show(t.total)} tDUSD`;
    const stream = $("es-stream");
    (stream.querySelector(".claimed") as HTMLElement).style.width = `${pct(claimed, t.total)}%`;
    (stream.querySelector(".vested") as HTMLElement).style.width = `${pct(claimable, t.total)}%`;
    stream.dataset.closed = String(closed);
    $("es-legend").innerHTML = closed
      ? `<span class="muted">Stream closed: nothing is left at the escrow.</span>`
      : `<span><i class="claimed"></i>Claimed <b class="num">${show(claimed)}</b></span>
         <span><i class="vested"></i>Claimable <b class="num">${show(claimable)}</b></span>
         <span><i class="locked"></i>Not vested <b class="num">${show(t.total - t.vestedNow)}</b></span>`;
    if (last) {
      $("es-split").innerHTML = splitBar(last.label, last.payee, last.fee, last.payer);
    } else {
      const want = v("es-amt").trim() ? (units(v("es-amt")) ?? 0n) : claimable;
      const [payee, fee] = feeSplit(want > 0n ? want : 0n, t.bps);
      $("es-split").innerHTML = splitBar("Next claim, preview", payee, fee);
    }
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
  $("es-claim").addEventListener("click", () => {
    const t = terms();
    const claimed = t.total - locked;
    const want = v("es-amt").trim() ? units(v("es-amt")) : t.vestedNow - claimed;
    if (want === null) {
      status(statusEl, "bad", "CHECK THE NUMBERS", "Enter a number with at most 6 decimals.");
      out.innerHTML = "";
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
    out.innerHTML = result(statusEl, checks, `Claim accepted: ${splitText(want, t.bps)}; each payout is tagged with the escrow input (double-satisfaction guard).`);
    if (ok) {
      const [payee, fee] = feeSplit(want, t.bps);
      last = { label: "Claim released", payee, fee };
      locked -= want;
    }
    if (ok && locked === 0n) closed = true;
    draw();
  });
  $("es-settle").addEventListener("click", () => {
    const t = terms();
    const checks: Check[] = closed
      ? [{ ok: false, rule: "An escrow UTxO is still open" }]
      : [...wellFormed(t), { ok: true, rule: "Signed by the payer" }, { ok: locked > 0n, rule: "Something is locked", test: "settle_with_nothing_locked_fails" }];
    const ok = checks.every((c) => c.ok);
    out.innerHTML = result(statusEl, checks, `Milestone settled: everything left goes out now, ${splitText(locked, t.bps)}.`);
    if (ok) {
      const [payee, fee] = feeSplit(locked, t.bps);
      last = { label: "Milestone settled", payee, fee };
      locked = 0n;
      closed = true;
    }
    draw();
  });
  $("es-refund").addEventListener("click", () => {
    const t = terms();
    const unvested = t.total - t.vestedNow;
    const toPayer = locked < unvested ? locked : unvested;
    const toPayee = locked - toPayer;
    const checks: Check[] = closed
      ? [{ ok: false, rule: "An escrow UTxO is still open" }]
      : [...wellFormed(t), { ok: true, rule: "Signed by both payer and payee", test: "refund_signed_by_payer_alone_fails" }];
    const ok = checks.every((c) => c.ok);
    out.innerHTML = result(
      statusEl,
      checks,
      `Stopped: vested part to the payee (${splitText(toPayee, t.bps)}), unvested ${show(toPayer)} tDUSD back to the payer.`,
    );
    if (ok) {
      const [payee, fee] = feeSplit(toPayee, t.bps);
      last = { label: "Stream stopped", payee, fee, payer: toPayer };
      locked = 0n;
      closed = true;
    }
    draw();
  });
  $("es-reset").addEventListener("click", () => {
    locked = terms().total;
    closed = false;
    last = null;
    out.innerHTML = `<p class="muted small">Press “Payee claims” to see every check.</p>`;
    status(statusEl, "idle", "READY", "Move the time slider, then claim: the split bar shows where each unit goes.");
    draw();
  });
  for (const id of ["es-total", "es-fee", "es-days", "es-time", "es-amt"])
    $(id).addEventListener("input", () => {
      if (id === "es-total") {
        locked = terms().total;
        closed = false;
      }
      if (!closed) last = null;
      draw();
    });
  draw();
}

export function mountSimulator(agent: HTMLElement, escrow: HTMLElement) {
  agentPanel(agent);
  escrowPanel(escrow);
}
