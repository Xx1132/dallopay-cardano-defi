import "./style.css";
import { ChainReader, type ProviderConfig, type Tip, type Utxo } from "./chain";
import * as decode from "./decode";
import { mountSimulator } from "./simulator";
import { mountAgentTrace } from "./agent-trace";

// ------------------------------------------------------------ deployment

interface Deployment {
  network: string;
  updatedAt?: string;
  accounts: Record<string, { address: string; keyHash: string }>;
  scripts: Record<string, { hash: string; address?: string; note: string }>;
  stablecoin: { policyId: string; assetName: string; unit: string; decimals: number };
  steps: { step: string; txHash?: string; rejected?: string; detail?: string }[];
}

const records = import.meta.glob<Deployment>("../../deployments/*.json", {
  eager: true,
  import: "default",
});
const deployment: Deployment | undefined =
  Object.entries(records).find(([path]) => path.endsWith("/preprod.json"))?.[1] ??
  Object.values(records)[0];

// ------------------------------------------------------------- helpers

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (s: string, a = 10, b = 6) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);
const explorer = (kind: "transaction" | "address" | "tokenPolicy", id: string) =>
  `https://${deployment?.network === "mainnet" ? "" : `${deployment?.network ?? "preprod"}.`}cardanoscan.io/${kind}/${id}`;
const link = (kind: "transaction" | "address" | "tokenPolicy", id: string, text = short(id)) =>
  `<a href="${explorer(kind, id)}" target="_blank" rel="noopener">${esc(text)}</a>`;

const decimals = () => deployment?.stablecoin.decimals ?? 6;
function token(q: bigint) {
  const d = BigInt(10 ** decimals());
  const whole = q / d;
  const frac = (q % d).toString().padStart(decimals(), "0").replace(/0+$/, "");
  return `${whole.toLocaleString("en-US")}${frac ? `.${frac}` : ""}`;
}
const ada = (l: bigint) => (Number(l) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
const when = (ms: number) =>
  new Date(ms).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
const roleOf = (hash: string) =>
  Object.entries(deployment?.accounts ?? {}).find(([, a]) => a.keyHash === hash)?.[0];
const who = (c: decode.Cred) => {
  const role = roleOf(c.hash);
  return role ? `<span class="role">${role}</span>` : `<code>${short(c.hash, 8, 4)}</code>`;
};
const bar = (part: bigint | number, whole: bigint | number, cls = "") => {
  const pct = Number(whole) > 0 ? Math.min(100, (Number(part) / Number(whole)) * 100) : 0;
  return `<div class="bar ${cls}"><span style="width:${pct.toFixed(1)}%"></span></div>`;
};

// ------------------------------------------------------------ settings form

const STORE = "dallopay.cardano.provider";
function loadConfig(): ProviderConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "null");
    if (saved?.kind) return { network: "preprod", ...saved };
  } catch {
    /* ignore */
  }
  return { kind: "koios", key: "", network: "preprod" };
}

// ---------------------------------------------------------------- render

async function refresh(cfg: ProviderConfig) {
  const status = $("#status");
  if (!deployment) {
    $("#cards").innerHTML = `<section class="card wide"><h2>No deployment record</h2>
      <p>Run <code>just deploy</code> to create <code>deployments/preprod.json</code>, then reload.</p></section>`;
    return;
  }
  status.textContent = "Reading the chain…";
  const reader = new ChainReader(cfg);
  const s = deployment.scripts;
  try {
    const [tip, wallet, config, policySettings, escrows] = await Promise.all([
      reader.tip(),
      reader.utxos(s.agent_wallet.address!),
      reader.utxos(s.wallet_config_settings.address!),
      reader.utxos(s.policy_settings.address!),
      reader.utxos(s.stream_escrow.address!),
    ]);
    $("#cards").innerHTML = [
      walletCard(tip, wallet, policySettings),
      policyCard(tip, policySettings, config),
      streamsCard(tip, escrows),
      contractsCard(),
      historyCard(),
    ].join("");
    status.innerHTML = `Live · block ${tip.height.toLocaleString("en-US")} · ${when(tip.time)} · via ${cfg.kind}`;
    status.className = "status ok";
  } catch (err) {
    status.textContent = `Could not read the chain: ${(err as Error).message}`;
    status.className = "status bad";
  }
}

function policyOf(policySettings: Utxo[]) {
  const u = policySettings.find((x) => x.datum);
  if (!u?.datum) return null;
  const st = decode.settings(u.datum);
  return {
    current: decode.spendPolicy(st.current),
    next: st.next ? decode.spendPolicy(st.next) : null,
    nextApply: st.nextApply,
  };
}

function walletCard(tip: Tip, wallet: Utxo[], policySettings: Utxo[]) {
  const unit = deployment!.stablecoin.unit;
  const w = wallet.find((u) => u.assets[deployment!.scripts.agent_wallet.hash + "44414c4c4f4147454e54"]);
  const policy = policyOf(policySettings);
  if (!w || !w.datum || !policy) {
    return `<section class="card"><h2>Agent smart wallet</h2><p class="muted">Wallet UTxO not found.</p></section>`;
  }
  const [state] = decode.walletSpenders(w.datum);
  const today = state && state.period > tip.time ? state.spent : 0n;
  const p = policy.current;
  return `<section class="card">
    <header><h2>Agent smart wallet</h2><span class="pill">ContractsLibrary Smart Wallet</span></header>
    <div class="big">${token(w.assets[unit] ?? 0n)} <small>tDUSD</small></div>
    <p class="muted">${ada(w.lovelace)} ADA · ${link("address", deployment!.scripts.agent_wallet.address!)}</p>
    <div class="metric"><span>Spent this period</span><b>${token(today)} / ${token(p.perPeriod)} tDUSD</b></div>
    ${bar(today, p.perPeriod, today >= p.perPeriod ? "warn" : "")}
    <p class="muted small">Period resets ${state && state.period > tip.time ? when(state.period) : "on the next payment"} ·
      delegated spender <code>${short(state?.scriptHash ?? "", 8, 4)}</code> runs on every spend (withdraw-0)</p>
  </section>`;
}

function policyCard(tip: Tip, policySettings: Utxo[], config: Utxo[]) {
  const policy = policyOf(policySettings);
  const cfgUtxo = config.find((u) => u.datum);
  const members = cfgUtxo?.datum ? decode.walletConfig(decode.settings(cfgUtxo.datum).current) : null;
  if (!policy) return `<section class="card"><h2>Spend policy</h2><p class="muted">Settings UTxO not found.</p></section>`;
  const p = policy.current;
  const rows = [
    ["Per payment", `${token(p.perPayment)} tDUSD`],
    [`Per ${p.periodMs === 86_400_000 ? "day" : `${p.periodMs / 1000}s`}`, `${token(p.perPeriod)} tDUSD`],
    ["ADA out per payment", `≤ ${ada(p.maxLovelace)} ADA`],
    ["Session keys", members ? `${members.threshold}-of-${members.members.length}: ${members.members.map((m) => who({ kind: "key", hash: m })).join(", ")}` : "—"],
    ["Allowed recipients", p.recipients.map((r) => who(r.payment)).join(", ")],
  ];
  const pending = policy.next
    ? `<div class="notice">Pending change: ${token(policy.next.perPayment)} / payment, ${token(policy.next.perPeriod)} / period —
        ${policy.nextApply && policy.nextApply > tip.time ? `applies after ${when(policy.nextApply)}` : "ready to apply"}</div>`
    : "";
  return `<section class="card">
    <header><h2>Spend policy</h2><span class="pill">Settings · owner-governed</span></header>
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>${pending}
    <p class="muted small">Owner changes go through the library's Propose → (delay) → Apply flow, so an agent never sees a limit change without warning.</p>
  </section>`;
}

function streamsCard(tip: Tip, escrows: Utxo[]) {
  const rows = escrows
    .filter((u) => u.datum)
    .map((u) => {
      let e: ReturnType<typeof decode.escrow>;
      try {
        e = decode.escrow(u.datum!);
      } catch {
        return "";
      }
      const locked = u.assets[e.unit] ?? 0n;
      const vestedNow = decode.vested(e.total, e.start, e.end, tip.time);
      const claimed = e.total - locked;
      const claimable = vestedNow > claimed ? vestedNow - claimed : 0n;
      const ended = tip.time >= e.end;
      return `<li>
        <div class="row"><b>${token(e.total)} tDUSD</b> → ${who(e.beneficiary)}
          <span class="muted">from ${who(e.locker)} · fee ${(e.feeBps / 100).toFixed(2)}%</span>
          <span class="tag ${ended ? "done" : "live"}">${ended ? "fully vested" : "streaming"}</span></div>
        <div class="stack">${bar(claimed, e.total, "claimed")}${bar(vestedNow, e.total, "vested")}</div>
        <div class="row small muted">claimed ${token(claimed)} · claimable now ${token(claimable)} · locked ${token(locked)} ·
          ${when(e.start)} → ${when(e.end)} · ${link("transaction", u.txHash)}</div>
      </li>`;
    })
    .join("");
  return `<section class="card wide">
    <header><h2>Streaming escrows</h2><span class="pill">Linear Vesting + split settlement</span></header>
    ${rows ? `<ul class="streams">${rows}</ul>` : `<p class="muted">No open streams at ${link("address", deployment!.scripts.stream_escrow.address!)}. Settled and refunded streams leave no UTxO behind; see the history below.</p>`}
  </section>`;
}

function contractsCard() {
  const s = deployment!.scripts;
  const rows = Object.entries(s)
    .map(
      ([name, v]) => `<tr><td><b>${name}</b><div class="muted small">${esc(v.note)}</div></td>
      <td><code>${short(v.hash, 10, 8)}</code></td>
      <td>${v.address ? link("address", v.address, short(v.address, 14, 8)) : link("tokenPolicy", v.hash, "token policy")}</td></tr>`,
    )
    .join("");
  return `<section class="card wide"><header><h2>Deployed scripts</h2><span class="pill">${esc(deployment!.network)}</span></header>
    <table><thead><tr><th>Script</th><th>Hash / policy id</th><th>Address</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

function historyCard() {
  const rows = deployment!.steps
    .map(
      (s, i) => `<li class="${s.rejected ? "rejected" : ""}"><span class="n">${i + 1}</span>
        <div><b>${esc(s.step)}</b>${s.detail ? ` <span class="muted">· ${esc(s.detail)}</span>` : ""}
        <div class="small">${s.txHash ? link("transaction", s.txHash, s.txHash) : `<span class="tag bad">rejected by the validators</span> <span class="muted">${esc((s.rejected ?? "").split("\n")[0])}</span>`}</div></div></li>`,
    )
    .join("");
  return `<section class="card wide"><header><h2>Deployment walkthrough</h2>
    <span class="pill">${deployment!.updatedAt ? when(Date.parse(deployment!.updatedAt)) : ""}</span></header><ol class="history">${rows}</ol></section>`;
}

// ------------------------------------------------------------------ boot

function views() {
  // #ship and #details are collapsed sections: going there opens them.
  const reveal = (hash: string) => {
    const box = hash === "#ship" || hash === "#details" ? document.querySelector<HTMLDetailsElement>(hash) : null;
    if (!box) return;
    box.open = true;
    requestAnimationFrame(() => box.scrollIntoView({ block: "start" }));
  };
  const show = () => {
    const hash = location.hash;
    const live = hash === "#live";
    $("#try").hidden = live;
    $("#live").hidden = !live;
    const current = live ? "#tab-live" : hash === "#ship" ? "#tab-ship" : "#tab-try";
    for (const id of ["#tab-try", "#tab-live", "#tab-ship"]) {
      if (id === current) $(id).setAttribute("aria-current", "page");
      else $(id).removeAttribute("aria-current");
    }
    reveal(hash);
  };
  for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href="#ship"], a[href="#details"]'))
    a.addEventListener("click", () => reveal(a.getAttribute("href")!));
  window.addEventListener("hashchange", show);
  show();
}

function boot() {
  views();
  mountAgentTrace($("#agent-trace"));
  mountSimulator($("#sim-agent"), $("#sim-escrow"));
  // The CIP-30 transaction builder (Mesh) is large: load it only when asked.
  const cip30 = $("#cip30");
  cip30.innerHTML = `<header class="sim-head"><div><h2>Real Preprod transaction with your wallet</h2>
    <p class="muted small">Connect Lace, Eternl or Vespr on Preprod and submit a real Plutus transaction against the deployed agent wallet.</p></div>
    <span class="pill">CIP-30 · smart wallet Deposit</span></header>
    <div class="sim-actions"><button type="button" id="cip30-load">Connect a Cardano wallet</button></div>`;
  $("#cip30-load").addEventListener("click", async () => {
    ($("#cip30-load") as HTMLButtonElement).disabled = true;
    const { mountDeposit } = await import("./deposit");
    mountDeposit(cip30, deployment, loadConfig);
  });
  const cfg = loadConfig();
  const kind = $<HTMLSelectElement>("#kind");
  const key = $<HTMLInputElement>("#key");
  kind.value = cfg.kind;
  key.value = cfg.key;
  const sync = () => {
    key.placeholder = kind.value === "blockfrost" ? "Blockfrost preprod project id (required)" : "Koios token (optional)";
  };
  sync();
  kind.addEventListener("change", sync);
  let timer: number | undefined;
  const start = () => {
    const next: ProviderConfig = { kind: kind.value as ProviderConfig["kind"], key: key.value.trim(), network: "preprod" };
    localStorage.setItem(STORE, JSON.stringify(next));
    clearInterval(timer);
    void refresh(next);
    timer = window.setInterval(() => void refresh(next), 20_000);
  };
  $("#connect").addEventListener("click", (e) => {
    e.preventDefault();
    start();
  });
  start();
}

boot();
