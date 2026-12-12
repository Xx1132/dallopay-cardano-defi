/**
 * A real Preprod transaction from the visitor's own CIP-30 wallet (Lace,
 * Eternl, Vespr, …): a ContractsLibrary smart-wallet `Deposit` of test ada
 * into the live DalloPay agent wallet.
 *
 * Why this transaction: it runs the deployed Plutus script (the wallet's
 * `Deposit` rule: continuation at the same address, same datum, more value,
 * and every depositor script; the demo wallet lists none), and it needs only
 * faucet ada, so anyone can do it. The page builds the transaction with Mesh,
 * the wallet signs it, the wallet submits it. Nothing is sent anywhere else.
 *
 * The deposited ada joins the demo agent wallet, whose admin is the DalloPay
 * owner key. It is test ada on Preprod; no value moves on mainnet.
 */

import { walletDepositRedeemer, walletDatumToData } from "@contracts-library/meshjs";
import {
  BlockfrostProvider,
  BrowserWallet,
  KoiosProvider,
  type PlutusScript,
  type UTxO,
  TxBuilder,
  applyCborEncoding,
  deserializeDatum,
  mConStr0,
  output,
  resolveScriptHash,
  spend,
} from "@meshsdk/core";
import type { ProviderConfig } from "./chain";

type Json = Record<string, any>;
const ADA = 1_000_000n;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Mesh providers that go through this site's relay (vite.config.ts / functions/). */
function providerOf(cfg: ProviderConfig) {
  if (cfg.kind === "blockfrost") {
    if (!cfg.key) throw new Error("Enter your Blockfrost preprod project id in the header first, or choose Koios.");
    const p = new BlockfrostProvider(`${location.origin}/api/blockfrost/${cfg.network}`);
    (p as any)._axiosInstance.defaults.headers.common.project_id = cfg.key;
    return p;
  }
  const p = new (KoiosProvider as any)(`${location.origin}/api/koios/${cfg.network}`, cfg.key || "") as KoiosProvider;
  // An empty "Bearer" header makes Koios refuse the request.
  if (!cfg.key) delete (p as any)._axiosInstance.defaults.headers.Authorization;
  return p;
}

/** The wallet script's code, read from the chain by its hash (it is a witness of earlier transactions). */
async function scriptByHash(cfg: ProviderConfig, hash: string): Promise<PlutusScript> {
  let hex: string;
  if (cfg.kind === "blockfrost") {
    const res = await fetch(`/api/blockfrost/${cfg.network}/scripts/${hash}/cbor`, { headers: { project_id: cfg.key } });
    if (!res.ok) throw new Error(`script ${hash.slice(0, 10)}…: ${res.status}`);
    hex = ((await res.json()) as Json).cbor;
  } else {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
    if (cfg.key) headers.authorization = `Bearer ${cfg.key}`;
    const res = await fetch(`/api/koios/${cfg.network}/script_info`, {
      method: "POST",
      headers,
      body: JSON.stringify({ _script_hashes: [hash] }),
    });
    if (!res.ok) throw new Error(`script ${hash.slice(0, 10)}…: ${res.status}`);
    hex = ((await res.json()) as Json[])[0]?.bytes;
  }
  if (!hex) throw new Error("The wallet script is not on chain yet.");
  // Providers differ on whether the bytes are CBOR-wrapped; keep the form whose hash matches.
  for (const code of [hex, applyCborEncoding(hex)]) {
    try {
      if (resolveScriptHash(code, "V3") === hash) return { code, version: "V3" };
    } catch {
      /* try the other form */
    }
  }
  throw new Error("The script read from the chain does not match the deployed hash.");
}

/** WalletDatum from its Plutus JSON, keeping each spender's data as it is. */
function walletDatum(j: Json) {
  const [spenders, depositors] = j.fields;
  const pairs = (m: Json) =>
    (m.map ?? []).map(({ k, v }: Json) => {
      const [period, spent] = v.fields;
      return { scriptHash: k.bytes as string, data: mConStr0([Number(period.int), BigInt(spent.int)]) };
    });
  if ((depositors.map ?? []).length > 0) throw new Error("This wallet lists depositor scripts; the demo deposit does not run them.");
  return { spenders: pairs(spenders), depositors: [] };
}

/**
 * The unsigned Deposit transaction: the agent wallet UTxO spent with the
 * `Deposit` redeemer, its continuation at the same address with the same
 * datum and `amount` more lovelace; `payer` pays the fee. Exported so the
 * build can be checked without a wallet (any funded Preprod address as payer).
 */
export async function buildDeposit(
  cfg: ProviderConfig,
  s: { hash: string; address?: string },
  amount: bigint,
  payer: { changeAddress: string; utxos: UTxO[] },
) {
  const provider = providerOf(cfg);
  const [utxos, script] = await Promise.all([provider.fetchAddressUTxOs(s.address!), scriptByHash(cfg, s.hash)]);
  const nft = s.hash + "44414c4c4f4147454e54"; // DALLOAGENT
  const walletUtxo = utxos.find((u: UTxO) => u.output.amount.some((a) => a.unit === nft));
  if (!walletUtxo?.output.plutusData) throw new Error("The agent wallet UTxO was not found (closed or not yet indexed).");
  const datum = walletDatum(deserializeDatum(walletUtxo.output.plutusData));
  const value = walletUtxo.output.amount.map((a) => ({ ...a }));
  const lov = value.find((a) => a.unit === "lovelace")!;
  lov.quantity = (BigInt(lov.quantity) + amount).toString();
  const { tx } = await new TxBuilder({ network: "preprod", provider }).build(
    [
      spend.plutus({
        utxo: walletUtxo,
        script,
        redeemer: { data: (t: any) => walletDepositRedeemer(t.output("wallet")) },
      }),
      output({
        label: "wallet",
        address: walletUtxo.output.address,
        value,
        datum: { type: "inline", data: walletDatumToData(datum) },
      }),
    ] as any,
    { payer },
  );
  return tx;
}

export function mountDeposit(
  root: HTMLElement,
  deployment: { network: string; scripts: Record<string, { hash: string; address?: string }> } | undefined,
  config: () => ProviderConfig,
) {
  const wallets = BrowserWallet.getInstalledWallets();
  root.innerHTML = `
    <header class="sim-head"><div><h2>Real Preprod transaction with your wallet</h2></div><span class="pill">CIP-30 · smart wallet Deposit</span></header>
    <p class="muted small">Connect a Preprod wallet (Lace, Eternl, Vespr, …) holding test ada from the
      <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noopener">faucet</a>.
      The page builds a ContractsLibrary <code>Deposit</code> into the live DalloPay agent wallet, runs the
      deployed Plutus script, and your wallet signs and submits it. Chain reads use the provider chosen in the Live Preprod tab.</p>
    <div class="sim-actions">
      ${
        wallets.length
          ? wallets
              .map((w) => `<button type="button" class="quiet wallet-pick" data-id="${esc(w.id)}"><img src="${esc(w.icon)}" alt="" width="18" height="18"> ${esc(w.name)}</button>`)
              .join("")
          : `<span class="muted small">No CIP-30 wallet found in this browser. Install Lace, Eternl or Vespr, switch it to Preprod, and reload.</span>`
      }
    </div>
    <div class="sim-grid" id="dp-form" hidden>
      <fieldset><legend>Deposit</legend>
        <label><span>Amount</span><span class="field-unit"><input id="dp-amt" value="2" inputmode="decimal"><i>tADA</i></span></label>
        <div class="small muted" id="dp-who"></div>
      </fieldset>
    </div>
    <div class="sim-actions"><button type="button" id="dp-go" hidden>Build, sign and submit</button></div>
    <div id="dp-out"></div>`;
  const out = root.querySelector("#dp-out") as HTMLElement;
  const go = root.querySelector("#dp-go") as HTMLButtonElement;
  let wallet: BrowserWallet | null = null;
  const say = (cls: string, html: string) => (out.innerHTML = `<div class="sim-verdict ${cls}">${html}</div>`);

  root.querySelectorAll<HTMLButtonElement>(".wallet-pick").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        wallet = await BrowserWallet.enable(b.dataset.id!);
        const net = await wallet.getNetworkId();
        if (net !== 0) {
          wallet = null;
          say("bad", "This wallet is on mainnet. Switch it to Preprod and connect again.");
          return;
        }
        const address = await wallet.getChangeAddress();
        const lovelace = BigInt(await wallet.getLovelace());
        (root.querySelector("#dp-who") as HTMLElement).innerHTML =
          `Connected ${esc(b.textContent!.trim())}: <code>${esc(address.slice(0, 18))}…${esc(address.slice(-6))}</code> · ${(Number(lovelace) / 1e6).toFixed(2)} tADA`;
        (root.querySelector("#dp-form") as HTMLElement).hidden = false;
        go.hidden = false;
        out.innerHTML = "";
      } catch (err) {
        say("bad", esc((err as Error).message));
      }
    }),
  );

  go.addEventListener("click", async () => {
    if (!wallet || !deployment) return;
    const text = (root.querySelector("#dp-amt") as HTMLInputElement).value.trim();
    if (!/^\d+(\.\d{1,6})?$/.test(text)) return say("bad", "Enter an amount of test ADA, up to 6 decimals.");
    const [w, f = ""] = text.split(".");
    const amount = BigInt(w) * ADA + BigInt(f.padEnd(6, "0"));
    if (amount < ADA) return say("bad", "Deposit at least 1 test ADA.");
    go.disabled = true;
    try {
      say("", "Reading the wallet UTxO and its script, then building and evaluating…");
      const tx = await buildDeposit(config(), deployment.scripts.agent_wallet, amount, {
        changeAddress: await wallet.getChangeAddress(),
        utxos: await wallet.getUtxos(),
      });
      say("", "Waiting for your wallet to sign…");
      const signed = await wallet.signTx(tx, true, true);
      const hash = await wallet.submitTx(signed);
      say(
        "ok",
        `✓ Submitted. <a href="https://preprod.cardanoscan.io/transaction/${esc(hash)}" target="_blank" rel="noopener">${esc(hash.slice(0, 16))}…</a> The live view shows the new balance once it is in a block.`,
      );
    } catch (err) {
      say("bad", `Not submitted: ${esc(((err as Error).message ?? String(err)).slice(0, 400))}`);
    } finally {
      go.disabled = false;
    }
  });
}
