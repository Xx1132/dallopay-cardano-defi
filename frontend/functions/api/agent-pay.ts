/**
 * Cloudflare Pages Function: the agent payment rail (`/api/agent-pay`).
 * A specific route, so it wins over the chain relay in `[[path]].ts`.
 * The logic lives in `src/agent-pay-handler.ts` (the Vite dev server serves the same).
 */
import record from "../../../deployments/preprod.json";
import { handleAgentPay } from "../../src/agent-pay-handler";
import type { DeploymentRecord } from "../../src/agent-policy";

export const onRequest = ({ request }: { request: Request }) => handleAgentPay(request, record as DeploymentRecord);
