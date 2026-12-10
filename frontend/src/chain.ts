/**
 * Read-only chain access from the browser: Koios (public, no key needed) or
 * Blockfrost (your project id). Both are normalised to one UTxO shape whose
 * inline datum is the detailed Plutus JSON schema.
 */

import type { PlutusJson } from "./decode";

export type ProviderKind = "koios" | "blockfrost";

export interface ProviderConfig {
  kind: ProviderKind;
  /** Blockfrost project id, or an optional Koios bearer token. */
  key: string;
  network: "preprod" | "preview" | "mainnet";
}

export interface Utxo {
  txHash: string;
  index: number;
  lovelace: bigint;
  assets: Record<string, bigint>;
  datum: PlutusJson | null;
}

export interface Tip {
  slot: number;
  time: number;
  height: number;
}

// Relayed by the Vite dev/preview server (see vite.config.ts): Koios does
// not answer cross-origin browser requests.
const koiosBase = (n: ProviderConfig["network"]) => `/api/koios/${n}`;
const blockfrostBase = (n: ProviderConfig["network"]) => `/api/blockfrost/${n}`;

async function json(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText} ${body.slice(0, 160)}`);
  }
  return res.json();
}

export class ChainReader {
  constructor(readonly cfg: ProviderConfig) {}

  private koios(path: string, body?: unknown) {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.cfg.key) headers.authorization = `Bearer ${this.cfg.key}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    return json(`${koiosBase(this.cfg.network)}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  private blockfrost(path: string) {
    if (!this.cfg.key) throw new Error("A Blockfrost project id is required.");
    return json(`${blockfrostBase(this.cfg.network)}${path}`, {
      headers: { project_id: this.cfg.key },
    });
  }

  async tip(): Promise<Tip> {
    if (this.cfg.kind === "koios") {
      const [t] = (await this.koios("/tip")) as {
        abs_slot: number;
        block_time: number;
        block_no: number;
      }[];
      return { slot: t.abs_slot, time: t.block_time * 1000, height: t.block_no };
    }
    const b = (await this.blockfrost("/blocks/latest")) as {
      slot: number;
      time: number;
      height: number;
    };
    return { slot: b.slot, time: b.time * 1000, height: b.height };
  }

  async utxos(address: string): Promise<Utxo[]> {
    if (this.cfg.kind === "koios") {
      const rows = (await this.koios("/address_utxos", {
        _addresses: [address],
        _extended: true,
      })) as {
        tx_hash: string;
        tx_index: number;
        value: string;
        asset_list: { policy_id: string; asset_name: string | null; quantity: string }[] | null;
        inline_datum: { value: PlutusJson } | null;
      }[];
      return rows.map((r) => ({
        txHash: r.tx_hash,
        index: r.tx_index,
        lovelace: BigInt(r.value),
        assets: Object.fromEntries(
          (r.asset_list ?? []).map((a) => [a.policy_id + (a.asset_name ?? ""), BigInt(a.quantity)]),
        ),
        datum: r.inline_datum?.value ?? null,
      }));
    }
    let rows: {
      tx_hash: string;
      output_index: number;
      amount: { unit: string; quantity: string }[];
      data_hash: string | null;
      inline_datum: string | null;
    }[];
    try {
      rows = (await this.blockfrost(`/addresses/${address}/utxos?count=100`)) as typeof rows;
    } catch (err) {
      if (String(err).startsWith("404")) return [];
      throw err;
    }
    return Promise.all(
      rows.map(async (r) => {
        let datum: PlutusJson | null = null;
        if (r.inline_datum && r.data_hash) {
          const d = (await this.blockfrost(`/scripts/datum/${r.data_hash}`)) as {
            json_value: PlutusJson;
          };
          datum = d.json_value;
        }
        const assets: Record<string, bigint> = {};
        let lovelace = 0n;
        for (const a of r.amount) {
          if (a.unit === "lovelace") lovelace = BigInt(a.quantity);
          else assets[a.unit] = BigInt(a.quantity);
        }
        return { txHash: r.tx_hash, index: r.output_index, lovelace, assets, datum };
      }),
    );
  }
}
