/**
 * End-to-end: the whole DalloPay scenario against a Yaci DevKit devnet.
 * `just test` runs the off-chain suite twice: first without a devnet (this test
 * skips), then inside devnet/scripts/devnet-test.sh with INDEXER_URL set, where
 * `CARDANO_INIT_REQUIRE_DEVNET=1` makes a missing devnet a failure.
 */

import { MeshWallet } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { connect, loadEnv, topUp } from "./chain.js";
import { DEVNET_TIMING, roleAccounts, runScenario } from "./scenario.js";

const devnet = Boolean(process.env.INDEXER_URL?.trim());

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
      // Each attack is refused by the spend-policy script itself (the withdraw-0
      // redeemer), not by some unrelated build error.
      for (const s of rejected) {
        expect(s.rejected).toMatch(/EVALUATION_FAILED/);
        expect(s.rejected).toContain("Reward[0] failed");
      }
    },
    15 * 60_000,
  );
});
