/**
 * Chain connection: which network and provider to use, test accounts, and a
 * builder → sign → submit → wait loop.
 *
 *   INDEXER_URL set      → local Yaci DevKit devnet (`just -f devnet/Justfile dev`)
 *   BLOCKFROST_API_KEY   → Blockfrost (key for CARDANO_NETWORK)
 *   DEMETER_API_KEY      → Demeter's Blockfrost-compatible endpoint
 *   none of the above    → Koios public API (no key; KOIOS_API_KEY optional)
 */

import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BlockfrostProvider,
  customNetwork,
  type IEvaluator,
  type IFetcher,
  type ISubmitter,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  type PartsInput,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import { OfflineEvaluatorScalus } from "@meshsdk/core-cst";
import { config as loadDotenv } from "dotenv";

const here = dirname(fileURLToPath(import.meta.url));

export type Network = "preview" | "preprod" | "mainnet";
export type Provider = (IFetcher & ISubmitter) & Partial<IEvaluator>;

export interface ChainEnv {
  network: Network;
  networkId: 0 | 1;
  devnet: boolean;
  providerName: string;
  mnemonic: string[];
}

/** Load `../.env` (shared), then `.env.local` / `.env` (secrets, gitignored). */
export function loadEnv(): ChainEnv {
  for (const file of ["../.env", ".env.local", ".env"]) {
    const path = resolve(here, "..", file);
    if (existsSync(path)) loadDotenv({ path, override: false, quiet: true });
  }
  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  if (!["preview", "preprod", "mainnet"].includes(network)) {
    throw new Error("CARDANO_NETWORK must be preview, preprod or mainnet");
  }
  const devnet = Boolean(process.env.INDEXER_URL?.trim());
  const providerName = devnet
    ? "yaci"
    : process.env.BLOCKFROST_API_KEY?.trim()
      ? "blockfrost"
      : process.env.DEMETER_API_KEY?.trim()
        ? "demeter"
        : "koios";
  return {
    network,
    networkId: network === "mainnet" ? 1 : 0,
    devnet,
    providerName,
    mnemonic: (process.env.MNEMONIC ?? "").trim().split(/\s+/).filter(Boolean),
  };
}

// ------------------------------------------------------------- providers

function describeError(err: unknown): string {
  const e = err as { response?: { data?: unknown }; message?: unknown; code?: unknown };
  if (typeof e?.code === "string") return `${e.code}: ${String(e.message ?? "")}`;
  if (e?.response?.data !== undefined) {
    const d = e.response.data;
    return typeof d === "string" ? d : JSON.stringify(d);
  }
  return String(e?.message ?? err);
}

/**
 * A Yaci DevKit provider patched for Yaci 0.12, as in the ContractsLibrary
 * e2e harness: live cost models (the built-in ones are a previous era's) and
 * a submit that accepts Yaci Store's HTTP 200.
 */
function yaciProvider(storeUrl: string, adminUrl: string): YaciProvider {
  const provider = new YaciProvider(storeUrl, adminUrl);
  const patch = provider as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  patch.fetchCostModels = () => devnetCostModels(storeUrl);
  patch.submitTx = async (...args: unknown[]) => {
    const res = await fetch(`${storeUrl}tx/submit`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: args[0] as string,
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`submitTx rejected: HTTP ${res.status}: ${body}`);
    try {
      return JSON.parse(body) as string;
    } catch {
      return body;
    }
  };
  return provider;
}

let costModels: Promise<number[][]> | null = null;
function devnetCostModels(storeUrl: string): Promise<number[][]> {
  costModels ??= (async () => {
    const res = await fetch(`${storeUrl}epochs/latest/parameters`);
    const data = (await res.json()) as {
      cost_models_raw?: Record<string, number[]>;
      cost_models?: Record<string, Record<string, number>>;
    };
    const raw = data.cost_models_raw;
    if (raw?.PlutusV1 && raw.PlutusV2 && raw.PlutusV3) {
      return [raw.PlutusV1, raw.PlutusV2, raw.PlutusV3];
    }
    const flat = (m: Record<string, number>) =>
      Object.entries(m)
        .sort(([a], [b]) => Number(a) - Number(b))
        .map(([, v]) => v);
    const models = data.cost_models ?? {};
    return [flat(models.PlutusV1), flat(models.PlutusV2), flat(models.PlutusV3)];
  })();
  return costModels;
}

export interface Chain {
  env: ChainEnv;
  provider: Provider;
  network: NetworkInput;
  /** Wall-clock of the chain tip, POSIX ms. */
  now(): Promise<number>;
  builder(): TxBuilder;
}

export async function connect(env = loadEnv()): Promise<Chain> {
  let provider: Provider;
  let network: NetworkInput = env.network;
  let evaluator: IEvaluator | undefined;

  if (env.devnet) {
    const store = process.env.INDEXER_URL!.trim().replace(/\/?$/, "/");
    const admin = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
    const yaci = yaciProvider(store, admin);
    provider = yaci;
    const tip = (await yaci.get("blocks/latest")) as { slot: number; time: number };
    const zeroTime = tip.time * 1000 - tip.slot * 1000;
    network = customNetwork({
      name: "devnet",
      networkId: 0,
      systemStart: zeroTime,
      slotLengthMs: 1000,
      epochLength: 432000,
    });
    // Mesh's local (Scalus) evaluator on the devnet's own clock and cost models.
    const models = await devnetCostModels(store);
    const inner = new OfflineEvaluatorScalus(
      yaci,
      "testnet",
      { zeroTime, zeroSlot: 0, slotLength: 1000 },
      models,
    );
    evaluator = {
      acceptsKnownUtxos: true,
      evaluateTx: (tx: string, utxos?: UTxO[], txs?: string[]) => inner.evaluateTx(tx, utxos, txs),
    } as IEvaluator;
  } else if (env.providerName === "blockfrost") {
    provider = new BlockfrostProvider(process.env.BLOCKFROST_API_KEY!.trim());
  } else if (env.providerName === "demeter") {
    const key = process.env.DEMETER_API_KEY!.trim();
    provider = new BlockfrostProvider(
      `https://${key}.cardano-${env.network}.blockfrost-m1.demeter.run/api/v0`,
    );
  } else {
    const token = process.env.KOIOS_API_KEY?.trim();
    const koiosNet = env.network === "mainnet" ? "api" : env.network;
    // Without a token, construct with the network alone: Mesh sends an empty
    // "Bearer" header otherwise, Koios refuses it, and the provider swallows the
    // error as an empty result.
    provider = token
      ? new KoiosProvider(koiosNet, token)
      : new (KoiosProvider as unknown as new (n: string) => KoiosProvider)(koiosNet);
  }

  const chain: Chain = {
    env,
    provider,
    network,
    async now() {
      if (env.devnet) {
        const tip = (await (provider as YaciProvider).get("blocks/latest")) as { time: number };
        return tip.time * 1000;
      }
      return Date.now();
    },
    builder() {
      return new TxBuilder({ network, provider, ...(evaluator ? { evaluator } : {}) });
    },
  };
  return chain;
}

// -------------------------------------------------------------- accounts

export interface Account {
  name: string;
  wallet: MeshWallet;
  address: string;
  keyHash: string;
}

/** Account `index` of the mnemonic (0 = owner/deployer, others = demo roles). */
export async function account(
  chain: Chain,
  name: string,
  index: number,
  words = chain.env.mnemonic,
): Promise<Account> {
  if (words.length === 0) {
    throw new Error("MNEMONIC is not set: run `node scripts/new-wallet.mjs` (off-chain/.env.local).");
  }
  const wallet = new MeshWallet({
    networkId: chain.env.networkId,
    fetcher: chain.provider,
    submitter: chain.provider,
    key: { type: "mnemonic", words },
    accountIndex: index,
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const { deserializeAddress } = await import("@meshsdk/core");
  return { name, wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
}

// ------------------------------------------------------------ submitting

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until the outputs of `txHash` are visible to the provider. */
export async function waitForTx(chain: Chain, txHash: string, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const outs = await chain.provider.fetchUTxOs(txHash);
      if (outs.length > 0) return;
    } catch {
      // not indexed yet
    }
    await sleep(chain.env.devnet ? 1500 : 5000);
  }
  throw new Error(`tx ${txHash} not seen on-chain within ${timeoutMs / 1000}s`);
}

/** Wait until the chain clock reaches `time` (POSIX ms). */
export async function waitUntil(chain: Chain, time: number, timeoutMs = 900_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await chain.now()) >= time) return;
    await sleep(chain.env.devnet ? 1000 : 5000);
  }
  throw new Error(`chain did not reach ${new Date(time).toISOString()} in time`);
}

/** Build `parts` with `payer` paying fees, sign with `signers`, submit, wait. */
export async function submit(
  chain: Chain,
  payer: Account,
  parts: PartsInput,
  signers: Account[] = [payer],
): Promise<string> {
  const utxos = await payer.wallet.getUtxos();
  const { tx } = await chain
    .builder()
    .build(parts, { payer: { changeAddress: payer.address, utxos } });
  let signed = tx;
  for (const s of signers) signed = await s.wallet.signTx(signed, true);
  let hash: string;
  try {
    // Submitting through the wallet clears the UTxO cache that Mesh v2 shares
    // between the wallet, the builder and the provider; a direct provider
    // submit leaves spent inputs in it for the next build.
    hash = await payer.wallet.submitTx(signed);
  } catch (err) {
    throw new Error(`submit failed: ${describeError(err)}`);
  }
  await waitForTx(chain, hash);
  return hash;
}

/**
 * Build, sign and submit `parts`; resolves to the rejection reason, or null if
 * the chain accepted it. For attacks that a local build cannot see (an input
 * that was already spent), only the ledger's answer counts.
 */
export async function trySubmit(chain: Chain, payer: Account, parts: PartsInput) {
  try {
    const utxos = await payer.wallet.getUtxos();
    const { tx } = await chain.builder().build(parts, { payer: { changeAddress: payer.address, utxos } });
    const signed = await payer.wallet.signTx(tx, true);
    await payer.wallet.submitTx(signed);
    return null;
  } catch (err) {
    return describeError(err);
  }
}

/** Build `parts` without submitting; resolves to the rejection reason, if any. */
export async function tryBuild(chain: Chain, payer: Account, parts: PartsInput) {
  try {
    const utxos = await payer.wallet.getUtxos();
    await chain.builder().build(parts, { payer: { changeAddress: payer.address, utxos } });
    return null;
  } catch (err) {
    return describeError(err);
  }
}

/** The output of `txHash` at `address`. */
export async function outputAt(chain: Chain, txHash: string, address: string): Promise<UTxO> {
  const outs = await chain.provider.fetchUTxOs(txHash);
  const found = outs.find((u) => u.output.address === address);
  if (!found) throw new Error(`no output at ${address} in ${txHash}`);
  return found;
}

/** Fund the devnet faucet into `address` (devnet only). */
export async function topUp(chain: Chain, address: string, ada: number) {
  for (let attempt = 1; ; attempt++) {
    try {
      await (chain.provider as YaciProvider).addressTopup(address, String(ada));
      return;
    } catch (err) {
      if (attempt >= 5) throw err;
      await sleep(1500 * attempt);
    }
  }
}
