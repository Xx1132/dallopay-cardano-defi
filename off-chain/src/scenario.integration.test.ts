/**
 * End-to-end: the whole DalloPay scenario against a Yaci DevKit devnet.
 * `just test` starts the devnet and sets INDEXER_URL; without it this test
 * skips (and `CARDANO_INIT_REQUIRE_DEVNET=1` turns the skip into a failure).
 */

import { MeshWallet } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { connect, loadEnv, topUp } from "./chain.js";
import { DEVNET_TIMING, roleAccounts, runScenario } from "./scenario.js";

const devnet = Boolean(process.env.INDEXER_URL?.trim());
if (!devnet && process.env.CARDANO_INIT_REQUIRE_DEVNET?.trim()) {
  throw new Error("CARDANO_INIT_REQUIRE_DEVNET is set but no INDEXER_URL was given.");
}

describe.skipIf(!devnet)("DalloPay scenario on a Yaci devnet", () => {
  it(
    "runs agent payments, limit rejections, policy governance and every escrow path",
    async () => {
      const chain = await connect({ ...loadEnv(), devnet: true, providerName: "yaci" });
      const roles = await roleAccounts(chain, MeshWallet.brew() as string[]);
      await topUp(chain, roles.owner.address, 10_000);
      for (let i = 0; i < 60 && (await roles.owner.wallet.getUtxos()).length === 0; i++) {
        await new Promise((r) => setTimeout(r, 1000));
      }
      const result = await runScenario(chain, roles, {
        timing: DEVNET_TIMING,
        recover: true,
        log: console.log,
      });
      const submitted = result.steps.filter((s) => s.txHash);
      const rejected = result.steps.filter((s) => s.rejected);
      expect(rejected.map((s) => s.step)).toEqual([
        "Agent pays 150 tDUSD (over the 100 per-payment limit)",
        "Agent pays an address that is not allow-listed",
        "Agent pays 100 tDUSD more today (300 > 250 daily limit)",
      ]);
      expect(submitted.length).toBeGreaterThanOrEqual(17);
    },
    15 * 60_000,
  );
});
