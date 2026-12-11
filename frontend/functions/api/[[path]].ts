/**
 * Cloudflare Pages Function: the same relay the Vite dev server provides
 * (vite.config.ts), so the static build can read the chain when hosted.
 *
 *   /api/koios/<network>/…      → https://<network>.koios.rest/api/v1/…
 *   /api/blockfrost/<network>/… → https://cardano-<network>.blockfrost.io/api/v0/…
 *
 * Only these two providers, only these networks, only GET and POST, and only
 * the headers the dashboard sends (content type, accept, the provider key).
 * Nothing is stored or logged.
 */

const NETWORKS = new Set(["preprod", "preview", "mainnet"]);
const FORWARD = ["accept", "content-type", "authorization", "project_id"];

export const onRequest = async ({ request }: { request: Request }) => {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }
  const url = new URL(request.url);
  const [, , provider, network, ...rest] = url.pathname.split("/");
  if (!NETWORKS.has(network)) return new Response("Unknown network", { status: 404 });
  const tail = rest.join("/") + url.search;
  let target: string;
  if (provider === "koios") {
    target = `https://${network === "mainnet" ? "api" : network}.koios.rest/api/v1/${tail}`;
  } else if (provider === "blockfrost") {
    target = `https://cardano-${network}.blockfrost.io/api/v0/${tail}`;
  } else {
    return new Response("Unknown provider", { status: 404 });
  }
  const headers = new Headers();
  for (const h of FORWARD) {
    const v = request.headers.get(h);
    if (v) headers.set(h, v);
  }
  const res = await fetch(target, {
    method: request.method,
    headers,
    body: request.method === "POST" ? await request.text() : undefined,
  });
  const out = new Response(res.body, { status: res.status, headers: res.headers });
  out.headers.set("cache-control", "no-store");
  return out;
};
