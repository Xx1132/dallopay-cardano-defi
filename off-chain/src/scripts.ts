/**
 * Script instances of the protocol.
 *
 * Composed from two sources:
 *   - ContractsLibrary, compiled by the library itself and shipped in
 *     `@contracts-library/meshjs`: the smart wallet and the settings instance
 *     that holds the wallet's signer set (`WalletConfig`);
 *   - this repository's Aiken project (`../blueprint/plutus.json`), built on
 *     `contracts-library-aiken`: the agent spend-policy script, the typed
 *     settings instance that holds the `AgentSpendPolicy`, the streaming
 *     escrow and the test stablecoin.
 */

import {
  type Credential,
  credentialToData,
  paramsToData,
  type SettingsParams,
  settingsScript,
  smartWalletScript,
  type WalletParams,
} from "@contracts-library/meshjs";
import {
  applyCborEncoding,
  applyParamsToScript,
  type PlutusScript,
  resolveScriptHash,
  serializePlutusScript,
  serializeRewardAddress,
} from "@meshsdk/core";
import { bundledBlueprint } from "./blueprint.generated.js";

/** The parts of a CIP-57 blueprint this package reads (other fields are kept). */
export interface Blueprint {
  preamble: { title: string; version: string; plutusVersion: string; [key: string]: unknown };
  validators: { title: string; compiledCode: string; hash: string; [key: string]: unknown }[];
  [key: string]: unknown;
}

/** The compiled code of a validator in this repository's blueprint. */
export function compiledCode(title: string, blueprint = bundledBlueprint): string {
  if (!blueprint) {
    throw new Error("No blueprint bundled: run `just build` (or `aiken build`) first.");
  }
  const found = blueprint.validators.find((v) => v.title === title);
  if (!found) throw new Error(`Validator ${title} is not in the blueprint.`);
  return found.compiledCode;
}

const v3 = (code: string): PlutusScript => ({ code, version: "V3" });

export const hashOf = (script: PlutusScript) =>
  resolveScriptHash(script.code, script.version);

export const scriptAddress = (script: PlutusScript, networkId: 0 | 1 = 0) =>
  serializePlutusScript(script, undefined, networkId).address;

export const rewardAddress = (script: PlutusScript, networkId: 0 | 1 = 0) =>
  serializeRewardAddress(hashOf(script), true, networkId);

// ------------------------------------------------- ContractsLibrary scripts

/** Settings instance holding the wallet's `WalletConfig` (library code). */
export const walletConfigSettingsScript = (p: SettingsParams) => settingsScript(p);

/** The smart wallet (library code). */
export const agentWalletScript = (p: WalletParams) => smartWalletScript(p);

// ----------------------------------------------------- DalloPay scripts

/** Typed settings instance holding the `AgentSpendPolicy`. */
export function policySettingsScript(p: SettingsParams): PlutusScript {
  return v3(
    applyParamsToScript(
      compiledCode("policy_settings.policy_settings.spend"),
      paramsToData(p),
      "Mesh",
    ),
  );
}

export interface SpendPolicyParams {
  /** Hash of the smart wallet script (its payment credential). */
  walletHash: string;
  walletTokenName: string;
  /** Policy id of the policy settings instance (its NFT policy). */
  policySettingsPolicy: string;
  policySettingsTokenName: string;
}

/** The delegated withdraw-0 spender that enforces the `AgentSpendPolicy`. */
export function agentSpendPolicyScript(p: SpendPolicyParams): PlutusScript {
  const wallet: Credential = { kind: "script", hash: p.walletHash };
  return v3(
    applyParamsToScript(
      compiledCode("agent_spend_policy.agent_spend_policy.withdraw"),
      [
        credentialToData(wallet),
        p.walletTokenName,
        p.policySettingsPolicy,
        p.policySettingsTokenName,
      ],
      "Mesh",
    ),
  );
}

/** The streaming split-settlement escrow (no parameters). */
export function streamEscrowScript(): PlutusScript {
  return v3(applyCborEncoding(compiledCode("stream_escrow.stream_escrow.spend")));
}

/** The issuer-signed test stablecoin. */
export function testStablecoinScript(issuerKeyHash: string): PlutusScript {
  return v3(
    applyParamsToScript(
      compiledCode("test_stablecoin.test_stablecoin.mint"),
      [issuerKeyHash],
      "Mesh",
    ),
  );
}

/** hex("tDUSD"): the test stablecoin's asset name. */
export const STABLECOIN_NAME = "7444555344";
/** hex("DALLOAGENT"): the smart wallet NFT name. */
export const WALLET_TOKEN_NAME = "44414c4c4f4147454e54";
