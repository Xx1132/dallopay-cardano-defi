/**
 * DalloPay Cardano CLI.
 *
 *   npx tsx src/cli.ts status    accounts, balances and the deployment record
 *   npx tsx src/cli.ts deploy    run the full scenario on CARDANO_NETWORK and
 *                                write ../deployments/<network>.json
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, loadEnv } from "./chain.js";
import { PREPROD_TIMING, roleAccounts, runScenario, type ScenarioResult } from "./scenario.js";

const here = dirname(fileURLToPath(import.meta.url));
const recordPath = (network: string) => resolve(here, "..", "..", "deployments", `${network}.json`);

function writeRecord(r: ScenarioResult) {
  const path = recordPath(r.network);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify({ ...r, updatedAt: new Date().toISOString() }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`,
  );
}

async function main() {
  const command = process.argv[2] ?? "status";
  const env = loadEnv();
  const chain = await connect(env);
  console.log(`network: ${env.devnet ? "devnet" : env.network} via ${env.providerName}`);
  const roles = await roleAccounts(chain);

  if (command === "status") {
    for (const [name, a] of Object.entries(roles)) {
      const utxos = await chain.provider.fetchAddressUTxOs(a.address);
      const ada = utxos.reduce(
        (sum, u) => sum + BigInt(u.output.amount.find((x) => x.unit === "lovelace")?.quantity ?? 0),
        0n,
      );
      console.log(`${name.padEnd(9)} ${a.address}  ${Number(ada) / 1e6} ADA`);
    }
    return;
  }

  if (command === "deploy") {
    const utxos = await chain.provider.fetchAddressUTxOs(roles.owner.address);
    const ada = utxos.reduce(
      (s, u) => s + BigInt(u.output.amount.find((x) => x.unit === "lovelace")?.quantity ?? 0),
      0n,
    );
    if (ada < 120_000_000n) {
      throw new Error(
        `The owner account holds ${Number(ada) / 1e6} test ADA; fund ${roles.owner.address} with at least 120 from the testnet faucet.`,
      );
    }
    const result = await runScenario(chain, roles, {
      timing: PREPROD_TIMING,
      log: console.log,
      onProgress: writeRecord,
    });
    writeRecord(result);
    console.log(`Deployment record: ${recordPath(result.network)}`);
    return;
  }

  throw new Error(`Unknown command ${command} (status | deploy)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
