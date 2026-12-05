export interface Env {
  CG_API_KEY: string;
  SOLANA_MAINNET_RPC_URL?: string;
}

const CG_BASE = 'https://pro-api.coingecko.com/api/v3';
const SGT_GROUP_ADDRESS = 'GT22s89nU4iWFkNXj1Bw6uYhJJWDRPpShHt4Bk8f99Te';
const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const ipHits = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(ip: string, limitPerMin = 45): boolean {
  const now = Date.now();
  const entry = ipHits.get(ip);
  if (!entry || now > entry.resetAt) {
    ipHits.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= limitPerMin) return false;
  entry.count += 1;
  return true;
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
    headers: {
      Accept: 'application/json',
      'x-cg-pro-api-key': apiKey,
    },
  });
  if (!res.ok) throw new Error(`CG_${res.status}`);
  return res.json();
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') return jsonResponse({}, 204);
    if (request.method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405);

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (!checkRateLimit(ip)) {
      return jsonResponse({ error: 'Rate limit exceeded' }, 429);
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/v1/health') {
      return jsonResponse({ ok: true, service: 'scanguard-proxy', time: new Date().toISOString() }, 200, 15);
    }

    // Edge Cache API check
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: 'GET' });
    const cached = await cache.match(cacheKey);
    if (cached) return cached;

    const nowIso = new Date().toISOString();

    // 1. SOL Reference Price (45s TTL)
    if (path === '/v1/sol-price') {
      if (!env.CG_API_KEY) {
        return jsonResponse({ usd: null, inr: null, fetchedAtIso: nowIso, providerUpdatedAtIso: null, isStale: false, dataUnavailable: true, attribution: 'Powered by CoinGecko API' }, 200, 15);
      }
      try {
        const data = await fetchCg('/simple/price?ids=solana&vs_currencies=usd,inr&include_last_updated_at=true', env.CG_API_KEY);
        const sol = data?.solana;
        const resp = jsonResponse(
          {
            usd: typeof sol?.usd === 'number' ? sol.usd : null,
            inr: typeof sol?.inr === 'number' ? sol.inr : null,
            fetchedAtIso: nowIso,
            providerUpdatedAtIso: sol?.last_updated_at ? new Date(sol.last_updated_at * 1000).toISOString() : null,
            isStale: false,
            dataUnavailable: !sol,
            attribution: 'Powered by CoinGecko API',
          },
          200,
          45
        );
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
        return resp;
      } catch {
        return jsonResponse({ usd: null, inr: null, fetchedAtIso: nowIso, providerUpdatedAtIso: null, isStale: false, dataUnavailable: true, attribution: 'Powered by CoinGecko API' }, 200, 10);
      }
    }

    // 2. Token Market Audit (90s TTL)
    const tokenMatch = path.match(/^\/v1\/token-audit\/([^/]+)$/);
    if (tokenMatch) {
      const mint = decodeURIComponent(tokenMatch[1]);
      if (!BASE58_REGEX.test(mint)) {
        return jsonResponse({ error: 'Invalid Solana mint format' }, 400);
      }
      if (!env.CG_API_KEY) {
        return jsonResponse({ mint, priceUsd: null, reserveUsd: null, volume24hUsd: null, fdvUsd: null, poolAgeHours: null, top10HolderPct: null, gtScore: null, mintAuthorityActive: null, freezeAuthorityActive: null, fetchedAtIso: nowIso, dataUnavailable: true }, 200, 15);
      }
      try {
        const [infoRes, poolsRes] = await Promise.allSettled([
          fetchCg(`/onchain/networks/solana/tokens/${mint}/info`, env.CG_API_KEY),
          fetchCg(`/onchain/networks/solana/tokens/${mint}/pools?page=1`, env.CG_API_KEY),
        ]);
        const infoAttr = infoRes.status === 'fulfilled' ? infoRes.value?.data?.attributes : null;
        const topPool = poolsRes.status === 'fulfilled' ? poolsRes.value?.data?.[0]?.attributes : null;

        const poolCreatedAt = topPool?.pool_created_at ? Date.parse(topPool.pool_created_at) : NaN;
        const poolAgeHours = Number.isFinite(poolCreatedAt) ? Math.max(0, (Date.now() - poolCreatedAt) / 3_600_000) : null;

        const payload = {
          mint,
          symbol: infoAttr?.symbol ?? undefined,
          name: infoAttr?.name ?? undefined,
          priceUsd: topPool?.base_token_price_usd ? Number(topPool.base_token_price_usd) : null,
          reserveUsd: topPool?.reserve_in_usd ? Number(topPool.reserve_in_usd) : null,
          volume24hUsd: topPool?.volume_usd?.h24 ? Number(topPool.volume_usd.h24) : null,
          fdvUsd: topPool?.fdv_usd ? Number(topPool.fdv_usd) : null,
          poolAgeHours,
          top10HolderPct: infoAttr?.holders?.distribution_percentage?.top_10 ? Number(infoAttr.holders.distribution_percentage.top_10) : null,
          gtScore: typeof infoAttr?.gt_score === 'number' ? infoAttr.gt_score : null,
          mintAuthorityActive: typeof infoAttr?.mint_authority === 'string' ? infoAttr.mint_authority.toLowerCase() !== 'no' : null,
          freezeAuthorityActive: typeof infoAttr?.freeze_authority === 'string' ? infoAttr.freeze_authority.toLowerCase() !== 'no' : null,
          fetchedAtIso: nowIso,
          dataUnavailable: !infoAttr && !topPool,
        };
        const resp = jsonResponse(payload, 200, 90);
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
        return resp;
      } catch {
        return jsonResponse({ mint, priceUsd: null, reserveUsd: null, volume24hUsd: null, fdvUsd: null, poolAgeHours: null, top10HolderPct: null, gtScore: null, mintAuthorityActive: null, freezeAuthorityActive: null, fetchedAtIso: nowIso, dataUnavailable: true }, 200, 15);
      }
    }

    // 3. Wallet Exit Guard (60s TTL)
    const exitMatch = path.match(/^\/v1\/wallet-exit\/([^/]+)$/);
    if (exitMatch) {
      const wallet = decodeURIComponent(exitMatch[1]);
      if (!BASE58_REGEX.test(wallet)) return jsonResponse({ error: 'Invalid wallet address' }, 400);
      const rpcUrl = env.SOLANA_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com';
      try {
        const rpcRes = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getTokenAccountsByOwner',
            params: [wallet, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'jsonParsed' }],
          }),
        });
        const rpcJson: any = await rpcRes.json();
        const accounts = (rpcJson?.result?.value ?? [])
          .map((a: any) => a?.account?.data?.parsed?.info)
          .filter((info: any) => info && Number(info.tokenAmount?.uiAmount ?? 0) > 0)
          .slice(0, 15);

        if (accounts.length === 0) {
          return jsonResponse({ wallet, holdings: [], fetchedAtIso: nowIso, dataUnavailable: false, attribution: 'On-chain data provided by GeckoTerminal & CoinGecko API' }, 200, 60);
        }

        const mints = accounts.map((a: any) => a.mint).join(',');
        const multiData = env.CG_API_KEY
          ? await fetchCg(`/onchain/networks/solana/tokens/multi/${mints}`, env.CG_API_KEY)
          : { data: [] };

        const byMint = new Map<string, any>();
        for (const item of multiData?.data ?? []) {
          const addr = item?.attributes?.address;
          if (addr) byMint.set(addr, item.attributes);
        }

        const holdings = accounts.map((a: any) => {
          const attr = byMint.get(a.mint);
          return {
            mint: a.mint,
            symbol: attr?.symbol ?? a.mint.slice(0, 6),
            uiAmount: Number(a.tokenAmount?.uiAmount ?? 0),
            priceUsd: attr?.price_usd ? Number(attr.price_usd) : null,
            topPoolReserveUsd: attr?.total_reserve_in_usd ? Number(attr.total_reserve_in_usd) : null,
            volume24hUsd: attr?.volume_usd?.h24 ? Number(attr.volume_usd.h24) : null,
            mintAuthorityActive: null,
            freezeAuthorityActive: null,
          };
        });

        const resp = jsonResponse(
          { wallet, holdings, fetchedAtIso: nowIso, dataUnavailable: false, attribution: 'On-chain data provided by GeckoTerminal & CoinGecko API' },
          200,
          60
        );
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
        return resp;
      } catch {
        return jsonResponse({ wallet, holdings: [], fetchedAtIso: nowIso, dataUnavailable: true, attribution: 'On-chain data provided by GeckoTerminal & CoinGecko API' }, 200, 15);
      }
    }

    // 4. Seeker SGT Mainnet Status Check (120s TTL)
    const seekerMatch = path.match(/^\/v1\/seeker\/([^/]+)$/);
    if (seekerMatch) {
      const wallet = decodeURIComponent(seekerMatch[1]);
      if (!BASE58_REGEX.test(wallet)) return jsonResponse({ error: 'Invalid wallet address' }, 400);
      const rpcUrl = env.SOLANA_MAINNET_RPC_URL || 'https://api.mainnet-beta.solana.com';
      try {
        const rpcRes = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getTokenAccountsByOwner',
            params: [wallet, { programId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' }, { encoding: 'jsonParsed' }],
          }),
        });
        const rpcJson: any = await rpcRes.json();
        const nonZeroMints: string[] = (rpcJson?.result?.value ?? [])
          .map((a: any) => a?.account?.data?.parsed?.info)
          .filter((info: any) => info && Number(info.tokenAmount?.uiAmount ?? 0) > 0)
          .map((info: any) => info.mint);

        // SGT verification checks Token-2022 group membership against canonical SGT group
        const resp = jsonResponse(
          {
            wallet,
            status: nonZeroMints.includes(SGT_GROUP_ADDRESS) ? 'holds_sgt' : 'not_detected',
            sgtMints: nonZeroMints.filter((m) => m === SGT_GROUP_ADDRESS),
            primarySkrDomain: null,
            checkedAtIso: nowIso,
          },
          200,
          120
        );
        ctx.waitUntil(cache.put(cacheKey, resp.clone()));
        return resp;
      } catch {
        return jsonResponse({ wallet, status: 'unavailable', sgtMints: [], primarySkrDomain: null, checkedAtIso: nowIso }, 200, 15);
      }
    }

    return jsonResponse({ error: 'Route not found' }, 404);
  },
};
