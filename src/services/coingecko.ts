import { TokenMarketEvidence } from '../security/market-policy';

export interface SolPriceResponse {
  usd: number | null;
  inr: number | null;
  fetchedAtIso: string;
  providerUpdatedAtIso: string | null;
  isStale: boolean;
  dataUnavailable: boolean;
  attribution: string;
}

const DEFAULT_TIMEOUT_MS = 8000;

export function getProxyBaseUrl(): string {
  return (process.env.EXPO_PUBLIC_API_URL?.trim() || '').replace(/\/+$/, '');
}

async function fetchJsonWithTimeout(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', headers: { Accept: 'application/json' }, signal: controller.signal });
    if (!res.ok) throw new Error(`Proxy HTTP ${res.status}`);
    const parsed: unknown = await res.json();
    if (!parsed || typeof parsed !== 'object') throw new Error('Invalid JSON object');
    return parsed as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

function asFiniteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asBoolOrNull(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null;
}

export async function fetchSolReferencePrice(): Promise<SolPriceResponse> {
  const base = getProxyBaseUrl();
  const now = new Date().toISOString();
  if (!base) {
    return { usd: null, inr: null, fetchedAtIso: now, providerUpdatedAtIso: null, isStale: false, dataUnavailable: true, attribution: 'Powered by CoinGecko API' };
  }
  try {
    const raw = await fetchJsonWithTimeout(`${base}/v1/sol-price`);
    return {
      usd: asFiniteNum(raw.usd),
      inr: asFiniteNum(raw.inr),
      fetchedAtIso: typeof raw.fetchedAtIso === 'string' ? raw.fetchedAtIso : now,
      providerUpdatedAtIso: typeof raw.providerUpdatedAtIso === 'string' ? raw.providerUpdatedAtIso : null,
      isStale: raw.isStale === true,
      dataUnavailable: raw.dataUnavailable === true || asFiniteNum(raw.usd) === null,
      attribution: 'Powered by CoinGecko API',
    };
  } catch {
    return { usd: null, inr: null, fetchedAtIso: now, providerUpdatedAtIso: null, isStale: false, dataUnavailable: true, attribution: 'Powered by CoinGecko API' };
  }
}

export async function fetchTokenMarketAudit(mint: string): Promise<TokenMarketEvidence> {
  const base = getProxyBaseUrl();
  const now = new Date().toISOString();
  const fallback: TokenMarketEvidence = {
    mint, priceUsd: null, reserveUsd: null, volume24hUsd: null, fdvUsd: null,
    poolAgeHours: null, top10HolderPct: null, gtScore: null,
    mintAuthorityActive: null, freezeAuthorityActive: null, fetchedAtIso: now, dataUnavailable: true,
  };
  if (!base) return fallback;
  try {
    const raw = await fetchJsonWithTimeout(`${base}/v1/token-audit/${encodeURIComponent(mint)}`);
    return {
      mint,
      symbol: typeof raw.symbol === 'string' ? raw.symbol : undefined,
      name: typeof raw.name === 'string' ? raw.name : undefined,
      priceUsd: asFiniteNum(raw.priceUsd),
      reserveUsd: asFiniteNum(raw.reserveUsd),
      volume24hUsd: asFiniteNum(raw.volume24hUsd),
      fdvUsd: asFiniteNum(raw.fdvUsd),
      poolAgeHours: asFiniteNum(raw.poolAgeHours),
      top10HolderPct: asFiniteNum(raw.top10HolderPct),
      gtScore: asFiniteNum(raw.gtScore),
      mintAuthorityActive: asBoolOrNull(raw.mintAuthorityActive),
      freezeAuthorityActive: asBoolOrNull(raw.freezeAuthorityActive),
      fetchedAtIso: typeof raw.fetchedAtIso === 'string' ? raw.fetchedAtIso : now,
      providerUpdatedAtIso: typeof raw.providerUpdatedAtIso === 'string' ? raw.providerUpdatedAtIso : null,
      isStale: raw.isStale === true,
      dataUnavailable: raw.dataUnavailable === true,
    };
  } catch {
    return fallback;
  }
}
