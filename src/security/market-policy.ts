export type Severity = 'info' | 'warning' | 'critical';

export interface RiskIndicator {
  code: string;
  severity: Severity;
  title: string;
  detail: string;
}

export interface TokenMarketEvidence {
  mint: string;
  symbol?: string;
  name?: string;
  priceUsd: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  fdvUsd: number | null;
  poolAgeHours: number | null;
  top10HolderPct: number | null;
  gtScore: number | null;
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
  fetchedAtIso: string;
  providerUpdatedAtIso?: string | null;
  isStale?: boolean;
  dataUnavailable?: boolean;
}

export type MarketPolicyStatus = 'normal_evidence' | 'elevated_caution' | 'insufficient_evidence';

export interface MarketPolicyEvaluation {
  policyVersion: string;
  status: MarketPolicyStatus;
  indicators: RiskIndicator[];
  summary: string;
  disclaimer: string;
}

export const MARKET_THRESHOLDS = {
  MIN_RESERVE_USD: 25_000,
  CRITICAL_RESERVE_USD: 5_000,
  MIN_POOL_AGE_HOURS: 24,
  HIGH_TOP10_HOLDER_PCT: 50,
  LOW_GT_SCORE: 45,
} as const;

/**
 * Deterministic, explainable market risk policy engine.
 * Reports observed indicators — NEVER emits a "safe token" or fraud certainty claim.
 */
export function evaluateMarketEvidence(ev: TokenMarketEvidence): MarketPolicyEvaluation {
  const indicators: RiskIndicator[] = [];

  if (ev.dataUnavailable) {
    indicators.push({
      code: 'DATA_UNAVAILABLE',
      severity: 'critical',
      title: 'Market evidence unavailable',
      detail: 'No live CoinGecko/GeckoTerminal market record was returned for this mint.',
    });
    return {
      policyVersion: '1.0',
      status: 'insufficient_evidence',
      indicators,
      summary: 'Insufficient market evidence — review manually before interacting.',
      disclaimer: 'Observed market indicators only; not investment advice or a fraud verdict.',
    };
  }

  if (ev.isStale) {
    indicators.push({
      code: 'STALE_DATA',
      severity: 'warning',
      title: 'Cached / stale market snapshot',
      detail: `Showing cached market data fetched at ${ev.fetchedAtIso}.`,
    });
  }

  if (ev.mintAuthorityActive === true) {
    indicators.push({
      code: 'MINT_AUTHORITY_ACTIVE',
      severity: 'warning',
      title: 'Mint authority active',
      detail: 'Token issuer retains ability to mint additional supply.',
    });
  }

  if (ev.freezeAuthorityActive === true) {
    indicators.push({
      code: 'FREEZE_AUTHORITY_ACTIVE',
      severity: 'critical',
      title: 'Freeze authority active',
      detail: 'Token issuer can freeze recipient token accounts.',
    });
  }

  if (ev.reserveUsd === null) {
    indicators.push({
      code: 'RESERVE_UNKNOWN',
      severity: 'warning',
      title: 'Pool reserves unreported',
      detail: 'Top DEX pool reserve data is missing for this mint.',
    });
  } else if (ev.reserveUsd < MARKET_THRESHOLDS.CRITICAL_RESERVE_USD) {
    indicators.push({
      code: 'VERY_THIN_LIQUIDITY',
      severity: 'critical',
      title: 'Very thin pool reserves',
      detail: `Reported top pool reserve ($${ev.reserveUsd.toFixed(0)}) is below $${MARKET_THRESHOLDS.CRITICAL_RESERVE_USD.toLocaleString()}.`,
    });
  } else if (ev.reserveUsd < MARKET_THRESHOLDS.MIN_RESERVE_USD) {
    indicators.push({
      code: 'LOW_LIQUIDITY',
      severity: 'warning',
      title: 'Low reported liquidity',
      detail: `Reported top pool reserve ($${ev.reserveUsd.toFixed(0)}) is below $${MARKET_THRESHOLDS.MIN_RESERVE_USD.toLocaleString()}.`,
    });
  }

  if (ev.poolAgeHours !== null && ev.poolAgeHours < MARKET_THRESHOLDS.MIN_POOL_AGE_HOURS) {
    indicators.push({
      code: 'YOUNG_POOL',
      severity: 'warning',
      title: 'Recently created pool',
      detail: `Top pool is ${ev.poolAgeHours.toFixed(1)}h old (< ${MARKET_THRESHOLDS.MIN_POOL_AGE_HOURS}h limited history).`,
    });
  }

  if (ev.top10HolderPct !== null && ev.top10HolderPct > MARKET_THRESHOLDS.HIGH_TOP10_HOLDER_PCT) {
    indicators.push({
      code: 'HIGH_CONCENTRATION',
      severity: 'warning',
      title: 'Concentrated top-10 holdings',
      detail: `Top 10 accounts hold ${ev.top10HolderPct.toFixed(1)}% (may include liquidity vaults or custodians).`,
    });
  }

  if (ev.gtScore !== null && ev.gtScore < MARKET_THRESHOLDS.LOW_GT_SCORE) {
    indicators.push({
      code: 'LOW_GT_SCORE',
      severity: 'warning',
      title: 'Low GeckoTerminal score',
      detail: `Reported GT Score is ${ev.gtScore.toFixed(0)}/100.`,
    });
  }

  const hasCritical = indicators.some((i) => i.severity === 'critical');
  const hasWarning = indicators.some((i) => i.severity === 'warning');

  const status: MarketPolicyStatus =
    hasCritical || hasWarning ? 'elevated_caution' : 'normal_evidence';

  const summary =
    status === 'elevated_caution'
      ? `${indicators.length} risk indicator(s) observed — verify details before proceeding.`
      : 'No threshold warnings triggered in observed market data (not a safety guarantee).';

  return {
    policyVersion: '1.0',
    status,
    indicators,
    summary,
    disclaimer: 'Observed market indicators only; not investment advice or a fraud verdict.',
  };
}
