import { TokenMarketEvidence } from '../security/market-policy';
import { WalletHoldingExitInput } from '../security/transaction-policy';

export interface SolPriceResponse {
  usd: number | null;
  inr: number | null;
  fetchedAtIso: string;
  providerUpdatedAtIso: string | null;
  isStale: boolean;
  dataUnavailable: boolean;
  attribution: string;
}

export interface WalletExitResponse {
  wallet: string;
  holdings: WalletHoldingExitInput[];
  fetchedAtIso: string;
  dataUnavailable: boolean;
  attribution: string;
}

export interface SeekerStatusResponse {
  wallet: string;
  status: 'holds_sgt' | 'not_detected' | 'unavailable';
  sgtMints: string[];
  primarySkrDomain: string | null;
  checkedAtIso: string;
}

const DEFAULT_TIMEOUT_MS = 8000;

export function getProxyBaseUrl(): string {
  const url = process.env.EXPO_PUBLIC_API_URL?.trim() || '';
  return url.replace(/\/+$/, '');
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Proxy HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchSolReferencePrice(): Promise<SolPriceResponse> {
  const base = getProxyBaseUrl();
  const now = new Date().toISOString();
  if (!base) {
    return {
      usd: null,
      inr: null,
      fetchedAtIso: now,
      providerUpdatedAtIso: null,
      isStale: false,
      dataUnavailable: true,
      attribution: 'Powered by CoinGecko API',
    };
  }
  try {
    return await fetchJsonWithTimeout<SolPriceResponse>(`${base}/v1/sol-price`);
  } catch {
    return {
      usd: null,
      inr: null,
      fetchedAtIso: now,
      providerUpdatedAtIso: null,
      isStale: false,
      dataUnavailable: true,
      attribution: 'Powered by CoinGecko API',
    };
  }
}

export async function fetchTokenMarketAudit(mint: string): Promise<TokenMarketEvidence> {
  const base = getProxyBaseUrl();
  const now = new Date().toISOString();
  if (!base) {
    return {
      mint,
      priceUsd: null,
      reserveUsd: null,
      volume24hUsd: null,
      fdvUsd: null,
      poolAgeHours: null,
      top10HolderPct: null,
      gtScore: null,
      mintAuthorityActive: null,
      freezeAuthorityActive: null,
      fetchedAtIso: now,
      dataUnavailable: true,
    };
  }
  try {
    return await fetchJsonWithTimeout<TokenMarketEvidence>(
      `${base}/v1/token-audit/${encodeURIComponent(mint)}`
    );
  } catch {
    return {
      mint,
      priceUsd: null,
      reserveUsd: null,
      volume24hUsd: null,
      fdvUsd: null,
      poolAgeHours: null,
      top10HolderPct: null,
      gtScore: null,
      mintAuthorityActive: null,
      freezeAuthorityActive: null,
      fetchedAtIso: now,
      dataUnavailable: true,
    };
  }
}

export async function fetchWalletExitGuard(wallet: string): Promise<WalletExitResponse> {
  const base = getProxyBaseUrl();
  const now = new Date().toISOString();
  if (!base) {
    return {
      wallet,
      holdings: [],
      fetchedAtIso: now,
      dataUnavailable: true,
      attribution: 'On-chain data provided by GeckoTerminal & CoinGecko API',
    };
  }
  try {
    return await fetchJsonWithTimeout<WalletExitResponse>(
      `${base}/v1/wallet-exit/${encodeURIComponent(wallet)}`
    );
  } catch {
    return {
      wallet,
      holdings: [],
      fetchedAtIso: now,
      dataUnavailable: true,
      attribution: 'On-chain data provided by GeckoTerminal & CoinGecko API',
    };
  }
}

export async function fetchSeekerStatus(wallet: string): Promise<SeekerStatusResponse> {
  const base = getProxyBaseUrl();
  const now = new Date().toISOString();
  if (!base) {
    return {
      wallet,
      status: 'unavailable',
      sgtMints: [],
      primarySkrDomain: null,
      checkedAtIso: now,
    };
  }
  try {
    return await fetchJsonWithTimeout<SeekerStatusResponse>(
      `${base}/v1/seeker/${encodeURIComponent(wallet)}`
    );
  } catch {
    return {
      wallet,
      status: 'unavailable',
      sgtMints: [],
      primarySkrDomain: null,
      checkedAtIso: now,
    };
  }
}
