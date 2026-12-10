// Rewrite the "## Preprod deployment" section of README.md from
// deployments/preprod.json (written by `just deploy`).
//
//   node scripts/readme-table.mjs
import { readFileSync, writeFileSync } from "node:fs";

const record = JSON.parse(readFileSync("deployments/preprod.json", "utf8"));
const scan = (kind, id) => `https://preprod.cardanoscan.io/${kind}/${id}`;
const tx = (h) => (h ? `[\`${h.slice(0, 10)}…\`](${scan("transaction", h)})` : "");
const addr = (a) => (a ? `[\`${a.slice(0, 18)}…${a.slice(-6)}\`](${scan("address", a)})` : "");

const rows = [
  ["Agent smart wallet (ContractsLibrary Smart Wallet)", "agent_wallet", "Script hash = wallet NFT policy id"],
  ["Spend-policy script (withdraw-0)", "agent_spend_policy", "Script hash; address is its stake address"],
  ["Wallet-config Settings (ContractsLibrary)", "wallet_config_settings", "Script hash = settings NFT policy id"],
  ["AgentSpendPolicy Settings (DalloPay typed)", "policy_settings", "Script hash = settings NFT policy id"],
  ["Streaming escrow", "stream_escrow", "Script hash"],
  ["Test stablecoin tDUSD", "test_stablecoin", "Policy id"],
].map(([label, key, note]) => {
  const s = record.scripts[key];
  return `| ${label} | \`${s.hash}\` | ${s.address ? addr(s.address) : ""} | ${tx(s.tx)} | ${note} |`;
});

const steps = record.steps
  .map((s, i) =>
    s.txHash
      ? `${i + 1}. ${s.step}: [\`${s.txHash}\`](${scan("transaction", s.txHash)})`
      : `${i + 1}. ${s.step}: rejected by the validators (not submitted)`,
  )
  .join("\n");

const section = `## Preprod deployment

Deployed on **Cardano Preprod** by \`just deploy\` on ${record.updatedAt.slice(0, 10)}.
Full record: [\`deployments/preprod.json\`](deployments/preprod.json).

| Component | Script hash / Policy ID | Address | Created in | Note |
|-----------|-------------------------|---------|-----------|------|
${rows.join("\n")}

Stablecoin unit: \`${record.stablecoin.unit}\` (tDUSD, ${record.stablecoin.decimals} decimals).

<details>
<summary>Every transaction of the Preprod scenario</summary>

${steps}

</details>
`;

const readme = readFileSync("README.md", "utf8");
const start = readme.indexOf("## Preprod deployment");
const end = readme.indexOf("\n## ", start + 5);
writeFileSync("README.md", readme.slice(0, start) + section + readme.slice(end + 1));
console.log("README.md updated from deployments/preprod.json");
