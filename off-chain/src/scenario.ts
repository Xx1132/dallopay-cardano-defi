/**
 * The DalloPay end-to-end scenario: everything the protocol does, in order,
 * against a live chain. The devnet integration test runs it against Yaci
 * DevKit; `deploy` runs it on Preprod and records what it created.
 *
 * Roles (accounts of one mnemonic): 0 owner (payer, wallet admin, settings
 * authority, stablecoin issuer), 1 agent (delegated session key), 2 merchant
 * (allowed recipient), 3 payee (escrow beneficiary), 4 treasury (fee address).
 */

import {
  type Credential,
  launchParts,
  proposeParts,
  applyParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  slotStart,
  walletCloseParts,
  walletConfigToData,
  walletDepositParts,
} from "@contracts-library/meshjs";
import { deserializeAddress, deserializeDatum, output, type UTxO } from "@meshsdk/core";
import {
  type Account,
  account,
  type Chain,
  outputAt,
  submit,
  tryBuild,
  trySubmit,
  waitUntil,
} from "./chain.js";
import {
  type AgentSpendPolicy,
  agentSpendPolicyToData,
  type EscrowDatum,
  type PlutusJson,
  spendStateFromJson,
  walletDatumFromJson,
} from "./datum.js";
import {
  agentPayParts,
  agentWalletMintParts,
  agentWalletDatum,
  assertEscrowDatum,
  assertPolicy,
  claimEscrowParts,
  lockEscrowParts,
  mintStablecoinParts,
  periodEnd,
  recoverEscrowParts,
  refundEscrowParts,
  settleEscrowParts,
  unitOf,
} from "./protocol.js";
import {
  agentSpendPolicyScript,
  agentWalletScript,
  hashOf,
  policySettingsScript,
  rewardAddress,
  STABLECOIN_NAME,
  scriptAddress,
  streamEscrowScript,
  testStablecoinScript,
  WALLET_TOKEN_NAME,
  walletConfigSettingsScript,
} from "./scripts.js";

/** tDUSD has 6 decimals. */
export const TDUSD = 1_000_000n;
const ADA = 1_000_000n;
const DAY = 86_400_000;

export interface Timing {
  /** How far back the lower validity bound is set (tip lag), ms. */
  margin: number;
  /** Settings apply delay, ms. */
  applyDelay: number;
  /** Validity window of a settings proposal, ms. */
  proposeTtl: number;
  /** Length of a demo stream, ms. */
  stream: number;
  /** Time from the end of a stream to its recovery time, ms. */
  recoveryAfter: number;
}

export const DEVNET_TIMING: Timing = {
  margin: 2_000,
  applyDelay: 5_000,
  proposeTtl: 20_000,
  stream: 40_000,
  recoveryAfter: 10_000,
};

export const PREPROD_TIMING: Timing = {
  margin: 60_000,
  applyDelay: 60_000,
  proposeTtl: 240_000,
  stream: 300_000,
  recoveryAfter: 3_600_000,
};

export interface Step {
  step: string;
  txHash?: string;
  /** Set when the step is an attack the validators must reject. */
  rejected?: string;
  detail?: string;
}

export interface ScenarioResult {
  network: string;
  accounts: Record<string, { address: string; keyHash: string }>;
  scripts: Record<string, { hash: string; address?: string; note: string; tx?: string }>;
  stablecoin: { policyId: string; assetName: string; unit: string; decimals: number };
  policy: Record<string, string | string[]>;
  steps: Step[];
}

export interface ScenarioOptions {
  timing: Timing;
  log?: (s: string) => void;
  /** Run the devnet-only `Recover` path (waits past a recovery time). */
  recover?: boolean;
  /**
   * End with the kill switch: the owner closes the agent wallet (admin-only
   * `Close`, no settings delay) and a further agent payment is refused. Off
   * on Preprod so the deployed wallet stays readable by the dashboard.
   */
  killSwitch?: boolean;
  /** Called after each step so a deployment record survives a later failure. */
  onProgress?: (r: ScenarioResult) => void;
}

const credentialOf = (address: string): Credential => {
  const a = deserializeAddress(address);
  return a.scriptHash
    ? { kind: "script", hash: a.scriptHash }
    : { kind: "key", hash: a.pubKeyHash };
};

export async function runScenario(
  chain: Chain,
  roles: { owner: Account; agent: Account; merchant: Account; payee: Account; treasury: Account },
  opts: ScenarioOptions,
): Promise<ScenarioResult> {
  const { owner, agent, merchant, payee, treasury } = roles;
  const log = opts.log ?? (() => {});
  const t = opts.timing;
  const net = chain.env.networkId;
  const result: ScenarioResult = {
    network: chain.env.devnet ? "devnet" : chain.env.network,
    accounts: Object.fromEntries(
      Object.entries(roles).map(([k, a]) => [k, { address: a.address, keyHash: a.keyHash }]),
    ),
    scripts: {},
    stablecoin: { policyId: "", assetName: STABLECOIN_NAME, unit: "", decimals: 6 },
    policy: {},
    steps: [],
  };
  const record = (s: Step) => {
    result.steps.push(s);
    log(s.rejected ? `  ✓ rejected: ${s.step}
      reason: ${s.rejected.slice(0, 400)}` : `  ✓ ${s.step}${s.txHash ? ` ${s.txHash}` : ""}`);
    opts.onProgress?.(result);
  };
  const lower = async () => slotStart(chain.builder(), (await chain.now()) - t.margin);
  const ownerKey: Credential = { kind: "key", hash: owner.keyHash };
  const firstUtxo = async (a: Account) => (await a.wallet.getUtxos())[0];

  // 1. Fund the agent and payee with ada for fees and collateral.
  record({
    step: "Fund agent and payee with test ada",
    txHash: await submit(chain, owner, [
      output({ address: agent.address, value: { lovelace: 20n * ADA } }),
      output({ address: payee.address, value: { lovelace: 20n * ADA } }),
    ]),
  });

  // 2. Mint the test stablecoin.
  const stable = testStablecoinScript(owner.keyHash);
  const stablePolicy = hashOf(stable);
  const unit = unitOf(stablePolicy, STABLECOIN_NAME);
  result.stablecoin = { policyId: stablePolicy, assetName: STABLECOIN_NAME, unit, decimals: 6 };
  result.scripts.test_stablecoin = { hash: stablePolicy, note: "Minting policy (issuer-signed test token tDUSD)" };
  const mintStableHash = await submit(
      chain,
      owner,
      mintStablecoinParts({
        script: stable,
        assetName: STABLECOIN_NAME,
        quantity: 1_000_000n * TDUSD,
        issuerKeyHash: owner.keyHash,
        to: owner.address,
      }),
  );
  result.scripts.test_stablecoin.tx = mintStableHash;
  record({ step: "Mint 1,000,000 tDUSD (test stablecoin)", txHash: mintStableHash });

  // 3. Wallet config settings (ContractsLibrary settings): the agent's session key.
  const configSeed = await firstUtxo(owner);
  const configParams: SettingsParams = {
    seedUtxo: configSeed.input,
    proposeAuth: ownerKey,
    applyAuth: ownerKey,
    applyDelay: t.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
  const configScript = walletConfigSettingsScript(configParams);
  const configAddress = scriptAddress(configScript, net);
  const configHash = await submit(
    chain,
    owner,
    launchParts({
      script: configScript,
      seedUtxo: configSeed,
      applyAuth: ownerKey,
      networkId: net,
      minUtxoLovelace: 3n * ADA,
      datum: {
        current: walletConfigToData({ members: [agent.keyHash], threshold: 1 }),
        next: null,
        nextApply: null,
      },
    }),
  );
  const configUtxo = await outputAt(chain, configHash, configAddress);
  result.scripts.wallet_config_settings = {
    hash: hashOf(configScript),
    address: configAddress,
    note: "ContractsLibrary Settings: WalletConfig (agent session keys, 1-of-1)",
    tx: configHash,
  };
  record({ step: "Launch wallet-config Settings (session key = agent)", txHash: configHash });

  // 4. Policy settings (typed DalloPay instance of the library settings).
  const policy: AgentSpendPolicy = {
    assetPolicy: stablePolicy,
    assetName: STABLECOIN_NAME,
    perPaymentLimit: 100n * TDUSD,
    periodLimit: 250n * TDUSD,
    periodMs: DAY,
    maxLovelaceOutflow: 2n * ADA,
    allowedRecipients: [merchant.address],
  };
  assertPolicy(policy);
  result.policy = {
    perPayment: "100 tDUSD",
    perDay: "250 tDUSD",
    maxAdaOutflowPerPayment: "2 ADA",
    allowedRecipients: [merchant.address],
  };
  const policySeed = await firstUtxo(owner);
  const policyParams: SettingsParams = { ...configParams, seedUtxo: policySeed.input };
  const policyScript = policySettingsScript(policyParams);
  const policyAddress = scriptAddress(policyScript, net);
  const policyDatum: SettingsDatum = {
    current: agentSpendPolicyToData(policy),
    next: null,
    nextApply: null,
  };
  const policyLaunch = await submit(
    chain,
    owner,
    launchParts({
      script: policyScript,
      seedUtxo: policySeed,
      applyAuth: ownerKey,
      networkId: net,
      minUtxoLovelace: 4n * ADA,
      datum: policyDatum,
    }),
  );
  let policyUtxo = await outputAt(chain, policyLaunch, policyAddress);
  result.scripts.policy_settings = {
    hash: hashOf(policyScript),
    address: policyAddress,
    note: "DalloPay policy_settings (library settings + typed AgentSpendPolicy)",
    tx: policyLaunch,
  };
  record({ step: "Launch AgentSpendPolicy Settings (100/payment, 250/day)", txHash: policyLaunch });

  // 5. The agent smart wallet (ContractsLibrary) with the DalloPay spender.
  const walletSeed = await firstUtxo(owner);
  const walletScript = agentWalletScript({
    seedUtxo: walletSeed.input,
    settingsPolicy: hashOf(configScript),
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: WALLET_TOKEN_NAME,
    admin: ownerKey,
  });
  const walletHash = hashOf(walletScript);
  const walletAddress = scriptAddress(walletScript, net);
  const spender = agentSpendPolicyScript({
    walletHash,
    walletTokenName: WALLET_TOKEN_NAME,
    policySettingsPolicy: hashOf(policyScript),
    policySettingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const spenderHash = hashOf(spender);
  result.scripts.agent_wallet = {
    hash: walletHash,
    address: walletAddress,
    note: "ContractsLibrary Smart Wallet (spend + NFT policy); admin = owner",
  };
  result.scripts.agent_spend_policy = {
    hash: spenderHash,
    address: rewardAddress(spender, net),
    note: "DalloPay withdraw-0 spender (stake address registered by the wallet mint)",
  };
  const zero = { period: 0, spent: 0n };
  const mintHash = await submit(
    chain,
    owner,
    agentWalletMintParts({
      lovelace: 3n * ADA,
      script: walletScript,
      walletTokenName: WALLET_TOKEN_NAME,
      seedUtxo: walletSeed,
      datum: agentWalletDatum(spenderHash, zero),
      admin: ownerKey,
      registerScripts: [spender],
      networkId: net,
    }),
  );
  let walletUtxo = await outputAt(chain, mintHash, walletAddress);
  result.scripts.agent_wallet.tx = mintHash;
  result.scripts.agent_spend_policy.tx = mintHash;
  record({ step: "Mint agent smart wallet + register spend-policy script", txHash: mintHash });

  // 6. Deposit 1,000 tDUSD and 10 ada into the wallet.
  const depositHash = await submit(
    chain,
    owner,
    walletDepositParts({
      script: walletScript,
      walletUtxo,
      datum: agentWalletDatum(spenderHash, zero),
      deposit: [
        { unit: "lovelace", quantity: (10n * ADA).toString() },
        { unit, quantity: (1_000n * TDUSD).toString() },
      ],
    }),
  );
  walletUtxo = await outputAt(chain, depositHash, walletAddress);
  record({ step: "Deposit 1,000 tDUSD + 10 ADA into the agent wallet", txHash: depositHash });

  // 7. Agent payments.
  const stateOf = (u: UTxO) => {
    const datum = walletDatumFromJson(deserializeDatum<PlutusJson>(u.output.plutusData!));
    const mine = datum.spenders.find((s) => s.scriptHash === spenderHash)!;
    return spendStateFromJson(mine.data);
  };
  const payParts = async (amount: bigint, recipient: string, pol: AgentSpendPolicy = policy) => {
    const from = await lower();
    const until = Math.min(from + t.margin + 5 * 60_000, periodEnd(from, pol.periodMs) - 1000);
    return agentPayParts({
      walletScript,
      walletUtxo,
      walletConfigUtxo: configUtxo,
      policyUtxo,
      spendPolicyScript: spender,
      policy: pol,
      current: stateOf(walletUtxo),
      agentKeyHash: agent.keyHash,
      recipient,
      amount,
      lovelace: 1_500_000n,
      validFrom: from,
      validUntil: slotStart(chain.builder(), until),
    });
  };
  const pay = async (amount: bigint, label: string, pol?: AgentSpendPolicy) => {
    const hash = await submit(chain, agent, await payParts(amount, merchant.address, pol));
    walletUtxo = await outputAt(chain, hash, walletAddress);
    const s = stateOf(walletUtxo);
    record({ step: label, txHash: hash, detail: `spent today: ${s.spent / TDUSD} tDUSD` });
  };
  const reject = async (label: string, parts: Awaited<ReturnType<typeof payParts>>) => {
    const reason = await tryBuild(chain, agent, parts);
    if (reason === null) throw new Error(`Expected the validators to reject: ${label}`);
    record({ step: label, rejected: reason.slice(0, 240) });
  };

  await pay(100n * TDUSD, "Agent pays merchant 100 tDUSD (session key, within limits)");
  await reject("Agent pays 150 tDUSD (over the 100 per-payment limit)", await payParts(150n * TDUSD, merchant.address));
  await reject("Agent pays an address that is not allow-listed", await payParts(10n * TDUSD, agent.address));
  await pay(100n * TDUSD, "Agent pays merchant another 100 tDUSD (200/250 today)");
  await reject("Agent pays 100 tDUSD more today (300 > 250 daily limit)", await payParts(100n * TDUSD, merchant.address));

  // 8. Owner proposes a higher per-payment limit (applies after the delay).
  const raised: AgentSpendPolicy = { ...policy, perPaymentLimit: 150n * TDUSD, periodLimit: 400n * TDUSD };
  const proposeFrom = await lower();
  const proposeHash = await submit(
    chain,
    owner,
    proposeParts({
      script: policyScript,
      settingsUtxo: policyUtxo,
      datum: policyDatum,
      newValue: agentSpendPolicyToData(raised),
      validFrom: proposeFrom,
      proposeAuth: ownerKey,
      applyDelay: t.applyDelay,
      ttlMs: t.proposeTtl,
    }),
  );
  policyUtxo = await outputAt(chain, proposeHash, policyAddress);
  const nextApply = proposeFrom + t.proposeTtl + t.applyDelay;
  record({
    step: "Owner proposes 150/payment, 400/day (time-locked by the settings apply delay)",
    txHash: proposeHash,
  });

  // 9. Streaming escrows (payer = owner, payee, 1% fee to treasury).
  const escrow = streamEscrowScript();
  const escrowAddress = scriptAddress(escrow, net);
  result.scripts.stream_escrow = {
    hash: hashOf(escrow),
    address: escrowAddress,
    note: "DalloPay stream_escrow (library linear vesting + split settlement)",
  };
  const newStream = async (total: bigint, label: string, stream = t.stream, recoveryAfter = t.recoveryAfter) => {
    const start = (await chain.now()) - t.margin;
    const datum: EscrowDatum = {
      schedule: {
        beneficiary: credentialOf(payee.address),
        locker: ownerKey,
        vesting: [{ policyId: stablePolicy, assetName: STABLECOIN_NAME, total }],
        startTime: start,
        endTime: start + stream,
        recoveryTime: start + stream + recoveryAfter,
      },
      payee: payee.address,
      payer: owner.address,
      feeTo: treasury.address,
      feeBps: 100,
    };
    assertEscrowDatum(datum, credentialOf);
    const hash = await submit(chain, owner, lockEscrowParts({ script: escrow, datum, networkId: net }));
    record({ step: label, txHash: hash });
    return { datum, utxo: await outputAt(chain, hash, escrowAddress) };
  };

  const streamA = await newStream(300n * TDUSD, "Lock stream A: 300 tDUSD to payee, 1% fee");
  result.scripts.stream_escrow.tx = streamA.utxo.input.txHash;
  const streamB = await newStream(200n * TDUSD, "Lock stream B: 200 tDUSD milestone escrow");
  const streamC = await newStream(100n * TDUSD, "Lock stream C: 100 tDUSD (to be refunded)");

  record({
    step: "Payer settles milestone B early (everything to payee, 1% fee)",
    txHash: await submit(
      chain,
      owner,
      settleEscrowParts({ script: escrow, escrowUtxo: streamB.utxo, datum: streamB.datum, payerKeyHash: owner.keyHash }),
    ),
  });

  // Let about half of stream A vest, then the payee claims it.
  await waitUntil(chain, streamA.datum.schedule.startTime + t.stream / 2 + t.margin);
  const claimFrom = await lower();
  const claimHash = await submit(
    chain,
    payee,
    claimEscrowParts({
      script: escrow,
      escrowUtxo: streamA.utxo,
      datum: streamA.datum,
      payeeKeyHash: payee.keyHash,
      validFrom: claimFrom,
      validUntil: slotStart(chain.builder(), claimFrom + t.margin + 5 * 60_000),
    }),
  );
  record({ step: "Payee claims the vested part of stream A (split with fee)", txHash: claimHash });

  const refundFrom = await lower();
  record({
    step: "Payer and payee stop stream C (vested to payee, rest refunded)",
    txHash: await submit(
      chain,
      owner,
      refundEscrowParts({
        script: escrow,
        escrowUtxo: streamC.utxo,
        datum: streamC.datum,
        payerKeyHash: owner.keyHash,
        payeeKeyHash: payee.keyHash,
        validFrom: refundFrom,
        validUntil: slotStart(chain.builder(), refundFrom + t.margin + 5 * 60_000),
      }),
      [owner, payee],
    ),
  });

  // 10. Apply the proposal, then the agent uses the new limit.
  await waitUntil(chain, nextApply + t.margin);
  const applyHash = await submit(
    chain,
    owner,
    applyParts({
      script: policyScript,
      settingsUtxo: policyUtxo,
      datum: { current: policyDatum.current, next: agentSpendPolicyToData(raised), nextApply },
      // A slot start at or after next_apply (the validator compares the bound).
      validFrom: slotStart(chain.builder(), Math.max(nextApply + 1000, await lower())),
      applyAuth: ownerKey,
    }),
  );
  policyUtxo = await outputAt(chain, applyHash, policyAddress);
  record({ step: "Owner applies the new policy after the delay", txHash: applyHash });
  await pay(150n * TDUSD, "Agent pays 150 tDUSD under the applied policy (350/400 today)", raised);

  // 11. Kill switch: the owner (wallet admin) closes the agent wallet at once.
  // `Close` needs only the admin's signature and no settings delay; it burns
  // the wallet NFT, returns the funds to the owner and unregisters the
  // spend-policy script. The agent has nothing left to spend from.
  if (opts.killSwitch) {
    const stalePay = await payParts(10n * TDUSD, merchant.address, raised);
    const killHash = await submit(
      chain,
      owner,
      walletCloseParts({
        script: walletScript,
        walletTokenName: WALLET_TOKEN_NAME,
        walletUtxo,
        admin: ownerKey,
        deregisterScripts: [spender],
      }),
    );
    record({
      step: "Kill switch: owner closes the agent wallet (admin only, no delay); funds return to the owner",
      txHash: killHash,
    });
    // A local build still trusts the spent wallet UTxO, so submit it: the
    // ledger must refuse a payment from a wallet that no longer exists.
    const after = await trySubmit(chain, agent, stalePay);
    if (after === null) throw new Error("Expected the chain to reject: Agent pays 10 tDUSD after the kill switch");
    record({ step: "Agent pays 10 tDUSD after the kill switch", rejected: after.slice(0, 240) });
  }

  // 12. Devnet only: a stream past its recovery time is recovered by the payer.
  if (opts.recover) {
    const streamD = await newStream(50n * TDUSD, "Lock stream D: 50 tDUSD (to be recovered)", 5_000, 5_000);
    await waitUntil(chain, streamD.datum.schedule.recoveryTime + t.margin + 1000);
    record({
      step: "Payer recovers stream D after its recovery time",
      txHash: await submit(
        chain,
        owner,
        recoverEscrowParts({
          script: escrow,
          escrowUtxo: streamD.utxo,
          payerKeyHash: owner.keyHash,
          validFrom: slotStart(chain.builder(), streamD.datum.schedule.recoveryTime + 1000),
        }),
      ),
    });
  }

  return result;
}

/** The five role accounts of the configured mnemonic. */
export async function roleAccounts(chain: Chain, words?: string[]) {
  const [owner, agent, merchant, payee, treasury] = await Promise.all(
    ["owner", "agent", "merchant", "payee", "treasury"].map((n, i) => account(chain, n, i, words)),
  );
  return { owner, agent, merchant, payee, treasury };
}
