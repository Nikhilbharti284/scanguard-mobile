export interface Env {
  CG_API_KEY: string;
}

const CG_BASE = 'https://pro-api.coingecko.com/api/v3';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

function isValidSolana32ByteAddress(input: string): boolean {
  if (!input || input.length < 32 || input.length > 44) return false;
  const bytes = [0];
  for (let i = 0; i < input.length; i++) {
    const v = MAP.get(input[i]);
    if (v === undefined) return false;
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let zeros = 0;
  while (zeros < input.length && input[zeros] === '1') zeros++;
  if (zeros === input.length) return zeros === 32;
  const outLen = zeros + bytes.length;
  let leadingPad = 0;
  for (let k = bytes.length - 1; k >= 0 && bytes[k] === 0; k--) leadingPad++;
  return outLen - leadingPad === 32;
}

function jsonResponse(data: unknown, status = 200, maxAgeSec = 0): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
  };
  if (maxAgeSec > 0) {
    headers['Cache-Control'] = `public, max-age=${maxAgeSec}, s-maxage=${maxAgeSec}`;
  }
  return new Response(JSON.stringify(data), { status, headers });
}

async function fetchCg(path: string, apiKey: string): Promise<any> {
  const res = await fetch(`${CG_BASE}${path}`, {
    headers: { Accept: 'application/json', 'x-cg-pro-api-key': apiKey },
  });
  if (!res.ok) throw new Error(`CG_${res.status}`);
  return res.json();
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Accept, Content-Type',
        },
      });
    }
    if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405);

    const url = new URL(request.url);
    const path = url.pathname;
    const nowIso = new Date().toISOString();

    if (path === '/v1/health') {
      return jsonResponse({ ok: true, service: 'scanguard-proxy', time: nowIso }, 200, 15);
    }

    // Canonical cache key ignoring extraneous query params
    const cache = caches.default;
    const canonicalKey = new Request(`${url.origin}${path}`, { method: 'GET' });
    const cached = await cache.match(canonicalKey);
    if (cached) return cached;

    if (path === '/v1/sol-price') {
      if (!env.CG_API_KEY) {
        return jsonResponse({ usd: null, inr: null, fetchedAtIso: nowIso, providerUpdatedAtIso: null, isStale: false, dataUnavailable: true, attribution: 'Powered by CoinGecko API' }, 200, 15);
      }
      try {
        const data = await fetchCg('/simple/price?ids=solana&vs_currencies=usd,inr&include_last_updated_at=true', env.CG_API_KEY);
        const sol = data?.solana;
        const resp = jsonResponse(
          {
            usd: typeof sol?.usd === 'number' && Number.isFinite(sol.usd) ? sol.usd : null,
            inr: typeof sol?.inr === 'number' && Number.isFinite(sol.inr) ? sol.inr : null,
            fetchedAtIso: nowIso,
            providerUpdatedAtIso: typeof sol?.last_updated_at === 'number' ? new Date(sol.last_updated_at * 1000).toISOString() : null,
            isStale: false,
            dataUnavailable: !sol,
            attribution: 'Powered by CoinGecko API',
          },
          200,
          45
        );
        ctx.waitUntil(cache.put(canonicalKey, resp.clone()));
        return resp;
      } catch {
        return jsonResponse({ usd: null, inr: null, fetchedAtIso: nowIso, providerUpdatedAtIso: null, isStale: false, dataUnavailable: true, attribution: 'Powered by CoinGecko API' }, 200, 10);
      }
    }

    const tokenMatch = path.match(/^\/v1\/token-audit\/([^/]+)$/);
    if (tokenMatch) {
      let mint: string;
      try {
        mint = decodeURIComponent(tokenMatch[1]);
      } catch {
        return jsonResponse({ error: 'Malformed percent-encoding' }, 400);
      }
      if (!isValidSolana32ByteAddress(mint)) {
        return jsonResponse({ error: 'Invalid 32-byte Solana mint address' }, 400);
      }
      if (!env.CG_API_KEY) {
        return jsonResponse({ mint, priceUsd: null, reserveUsd: null, volume24hUsd: null, fdvUsd: null, poolAgeHours: null, top10HolderPct: null, gtScore: null, mintAuthorityActive: null, freezeAuthorityActive: null, fetchedAtIso: nowIso, dataUnavailable: true }, 200, 15);
      }
      try {
        const [tokenRes, infoRes, poolsRes] = await Promise.allSettled([
          fetchCg(`/onchain/networks/solana/tokens/${mint}`, env.CG_API_KEY),
          fetchCg(`/onchain/networks/solana/tokens/${mint}/info`, env.CG_API_KEY),
          fetchCg(`/onchain/networks/solana/tokens/${mint}/pools?page=1`, env.CG_API_KEY),
        ]);
        const tokenAttr = tokenRes.status === 'fulfilled' ? tokenRes.value?.data?.attributes : null;
        const infoAttr = infoRes.status === 'fulfilled' ? infoRes.value?.data?.attributes : null;
        const topPool = poolsRes.status === 'fulfilled' ? poolsRes.value?.data?.[0]?.attributes : null;

        const parseNum = (v: unknown): number | null => {
          const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
          return Number.isFinite(n) ? n : null;
        };

        const poolCreatedAt = topPool?.pool_created_at ? Date.parse(topPool.pool_created_at) : NaN;
        const poolAgeHours = Number.isFinite(poolCreatedAt) ? Math.max(0, (Date.now() - poolCreatedAt) / 3_600_000) : null;

        const payload = {
          mint,
          symbol: infoAttr?.symbol ?? tokenAttr?.symbol ?? undefined,
          name: infoAttr?.name ?? tokenAttr?.name ?? undefined,
          priceUsd: parseNum(tokenAttr?.price_usd),
          reserveUsd: parseNum(topPool?.reserve_in_usd),
          volume24hUsd: parseNum(topPool?.volume_usd?.h24 ?? tokenAttr?.volume_usd?.h24),
          fdvUsd: parseNum(tokenAttr?.fdv_usd ?? topPool?.fdv_usd),
          poolAgeHours,
          top10HolderPct: parseNum(infoAttr?.holders?.distribution_percentage?.top_10),
          gtScore: parseNum(infoAttr?.gt_score),
          mintAuthorityActive: typeof infoAttr?.mint_authority === 'string' ? infoAttr.mint_authority.toLowerCase() !== 'no' : null,
          freezeAuthorityActive: typeof infoAttr?.freeze_authority === 'string' ? infoAttr.freeze_authority.toLowerCase() !== 'no' : null,
          fetchedAtIso: nowIso,
          isStale: false,
          dataUnavailable: !tokenAttr && !infoAttr && !topPool,
        };
        const resp = jsonResponse(payload, 200, 90);
        ctx.waitUntil(cache.put(canonicalKey, resp.clone()));
        return resp;
      } catch {
        return jsonResponse({ mint, priceUsd: null, reserveUsd: null, volume24hUsd: null, fdvUsd: null, poolAgeHours: null, top10HolderPct: null, gtScore: null, mintAuthorityActive: null, freezeAuthorityActive: null, fetchedAtIso: nowIso, dataUnavailable: true }, 200, 15);
      }
    }

    return jsonResponse({ error: 'Route not found' }, 404);
  },
};
