// Create a throwaway test wallet for Preprod and store its mnemonic in
// off-chain/.env.local (gitignored). Prints only the address to fund from the
// Cardano testnet faucet; the mnemonic never reaches the terminal.
//
//   node scripts/new-wallet.mjs            # refuses to overwrite an existing MNEMONIC
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { MeshWallet } from "@meshsdk/core";

const here = dirname(fileURLToPath(import.meta.url));
const envFile = join(here, "..", ".env.local");
const existing = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";

let words;
const found = existing.match(/^MNEMONIC=(.+)$/m);
if (found && found[1].trim()) {
  words = found[1].trim().split(/\s+/);
  console.log("A MNEMONIC is already set in off-chain/.env.local; reusing it.");
} else {
  words = MeshWallet.brew();
  const body = existing.replace(/^MNEMONIC=.*$/m, "").trimEnd();
  writeFileSync(
    envFile,
    `${body ? `${body}\n` : ""}MNEMONIC=${words.join(" ")}\n`,
    { mode: 0o600 },
  );
  console.log("Wrote a new MNEMONIC to off-chain/.env.local (gitignored).");
}

const wallet = new MeshWallet({
  networkId: 0,
  key: { type: "mnemonic", words },
});
await wallet.init();
console.log(`Testnet address: ${await wallet.getChangeAddress()}`);
console.log(
  "Fund it with test ADA on Preprod: https://docs.cardano.org/cardano-testnets/tools/faucet",
);
