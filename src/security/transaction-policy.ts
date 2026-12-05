import { ParsedPaymentIntent } from './parse-payment';
import { MarketPolicyEvaluation } from './market-policy';

export interface TrustedPayeeProfile {
  id: string;
  displayName: string;
  expectedRecipient: string;
  expectedNetwork: 'devnet' | 'mainnet-beta';
  /** Undefined means native SOL expected; string means exact SPL mint expected. */
  expectedMint?: string;
  maxAmountAtomic?: bigint;
}

export type FirewallDecision = 'ready_for_wallet_review' | 'review_only' | 'mismatch_blocked';

export interface FirewallVerdict {
  decision: FirewallDecision;
  canOpenWallet: boolean;
  reasons: string[];
  payeeVerified: boolean;
  canonicalIntentString: string;
}

export interface WalletHoldingExitInput {
  mint: string;
  symbol: string;
  uiAmount: number;
  priceUsd: number | null;
  topPoolReserveUsd: number | null;
  volume24hUsd: number | null;
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
}

export interface WalletExitAssessment {
  mint: string;
  symbol: string;
  positionUsd: number | null;
  poolImpactPct: number | null;
  exitSignal: 'liquid_reference' | 'thin_exit' | 'unpriced_or_illiquid';
  notes: string[];
}

/**
 * Build a canonical, deterministic string of the reviewed payment intent for hashing/verification.
 */
export function buildCanonicalIntentString(
  intent: ParsedPaymentIntent,
  activeCluster: 'devnet' | 'mainnet-beta'
): string {
  return JSON.stringify({
    v: '1.0',
    cluster: activeCluster,
    kind: intent.kind,
    recipient: intent.recipient ?? null,
    mint: intent.splTokenMint ?? 'SOL',
    amountAtomic: intent.amountAtomic !== undefined ? intent.amountAtomic.toString() : null,
    memo: intent.memo ?? null,
  });
}

/**
 * Deterministic Payer-Side Transaction Firewall.
 * Compares what the payer expected (pinned payee profile) against what the camera read.
 * Blocks signing on any mismatch, invalid input, unsupported SPL/Token-2022 payment in v1.0,
 * or unavailable RPC state.
 */
export function evaluateTransactionFirewall(params: {
  intent: ParsedPaymentIntent;
  activeCluster: 'devnet' | 'mainnet-beta';
  expectedProfile?: TrustedPayeeProfile | null;
  marketEval?: MarketPolicyEvaluation | null;
  rpcHealthy: boolean;
  payerBalanceLamports?: bigint | null;
}): FirewallVerdict {
  const { intent, activeCluster, expectedProfile, marketEval, rpcHealthy, payerBalanceLamports } =
    params;
  const reasons: string[] = [];
  const canonicalIntentString = buildCanonicalIntentString(intent, activeCluster);

  if (intent.kind === 'invalid' || intent.kind === 'blocked_transaction_request') {
    reasons.push(intent.blockReason ?? 'Malformed or blocked payment request');
    return {
      decision: 'mismatch_blocked',
      canOpenWallet: false,
      reasons,
      payeeVerified: false,
      canonicalIntentString,
    };
  }

  if (intent.kind === 'bare_address') {
    reasons.push('Bare address scanned — inspect-only mode (no payment request amount)');
    return {
      decision: 'review_only',
      canOpenWallet: false,
      reasons,
      payeeVerified: false,
      canonicalIntentString,
    };
  }

  if (!rpcHealthy) {
    reasons.push('RPC verification unavailable — wallet authorization blocked');
    return {
      decision: 'mismatch_blocked',
      canOpenWallet: false,
      reasons,
      payeeVerified: false,
      canonicalIntentString,
    };
  }

  // v1.0 execution guardrail: native SOL Devnet execution only; SPL/Token-2022 is inspect-only
  if (intent.kind === 'solana_pay_spl') {
    if (expectedProfile && expectedProfile.expectedMint !== intent.splTokenMint) {
      reasons.push(
        `Token mint mismatch: expected ${expectedProfile.expectedMint ?? 'native SOL'}, scanned ${intent.splTokenMint}`
      );
      return {
        decision: 'mismatch_blocked',
        canOpenWallet: false,
        reasons,
        payeeVerified: false,
        canonicalIntentString,
      };
    }
    reasons.push('SPL token payment inspection only in v1.0 (native Devnet SOL execution enabled)');
    return {
      decision: 'review_only',
      canOpenWallet: false,
      reasons,
      payeeVerified: Boolean(
        expectedProfile && expectedProfile.expectedRecipient === intent.recipient
      ),
      canonicalIntentString,
    };
  }

  // Native SOL Solana Pay transfer checks
  let payeeVerified = false;
  if (expectedProfile) {
    if (expectedProfile.expectedNetwork !== activeCluster) {
      reasons.push(
        `Network mismatch: profile expects ${expectedProfile.expectedNetwork}, active cluster is ${activeCluster}`
      );
      return {
        decision: 'mismatch_blocked',
        canOpenWallet: false,
        reasons,
        payeeVerified: false,
        canonicalIntentString,
      };
    }
    if (expectedProfile.expectedRecipient !== intent.recipient) {
      reasons.push(
        `Recipient mismatch: expected ${expectedProfile.displayName} (${expectedProfile.expectedRecipient.slice(0, 6)}...), scanned ${intent.recipient?.slice(0, 6)}...`
      );
      return {
        decision: 'mismatch_blocked',
        canOpenWallet: false,
        reasons,
        payeeVerified: false,
        canonicalIntentString,
      };
    }
    if (expectedProfile.expectedMint !== undefined) {
      reasons.push(
        `Asset mismatch: profile expects SPL mint ${expectedProfile.expectedMint}, scanned native SOL`
      );
      return {
        decision: 'mismatch_blocked',
        canOpenWallet: false,
        reasons,
        payeeVerified: false,
        canonicalIntentString,
      };
    }
    if (
      expectedProfile.maxAmountAtomic !== undefined &&
      intent.amountAtomic !== undefined &&
      intent.amountAtomic > expectedProfile.maxAmountAtomic
    ) {
      reasons.push('Scanned amount exceeds payer safety cap for this payee profile');
      return {
        decision: 'mismatch_blocked',
        canOpenWallet: false,
        reasons,
        payeeVerified: false,
        canonicalIntentString,
      };
    }
    payeeVerified = true;
  } else {
    reasons.push('Unverified payee — no pinned payee profile selected (QR labels do not authenticate merchants)');
  }

  if (intent.amountAtomic === undefined || intent.amountAtomic <= 0n) {
    reasons.push('Missing payment amount — review only');
    return {
      decision: 'review_only',
      canOpenWallet: false,
      reasons,
      payeeVerified,
      canonicalIntentString,
    };
  }

  if (
    payerBalanceLamports !== undefined &&
    payerBalanceLamports !== null &&
    payerBalanceLamports < intent.amountAtomic + 5_000n
  ) {
    reasons.push('Insufficient SOL balance to cover transfer amount + network fee');
    return {
      decision: 'mismatch_blocked',
      canOpenWallet: false,
      reasons,
      payeeVerified,
      canonicalIntentString,
    };
  }

  if (marketEval && marketEval.status === 'insufficient_evidence') {
    reasons.push('Market reference unavailable — review carefully before signing');
  }

  if (!payeeVerified) {
    return {
      decision: 'review_only',
      canOpenWallet: true,
      reasons,
      payeeVerified: false,
      canonicalIntentString,
    };
  }

  reasons.push('Scanned recipient, asset, and network match pinned payee profile');
  return {
    decision: 'ready_for_wallet_review',
    canOpenWallet: true,
    reasons,
    payeeVerified: true,
    canonicalIntentString,
  };
}

/**
 * Wallet Exit Guard (Tab 2): Evaluates whether a wallet holding can realistically be exited
 * against CoinGecko reported top-pool liquidity and authority status.
 */
export function evaluateWalletHoldingExit(item: WalletHoldingExitInput): WalletExitAssessment {
  const notes: string[] = [];

  if (item.priceUsd === null || item.topPoolReserveUsd === null || item.topPoolReserveUsd <= 0) {
    notes.push('Unindexed or zero reported DEX liquidity');
    if (item.freezeAuthorityActive) notes.push('Freeze authority active');
    return {
      mint: item.mint,
      symbol: item.symbol,
      positionUsd: item.priceUsd !== null ? item.uiAmount * item.priceUsd : null,
      poolImpactPct: null,
      exitSignal: 'unpriced_or_illiquid',
      notes,
    };
  }

  const positionUsd = item.uiAmount * item.priceUsd;
  const poolImpactPct = (positionUsd / item.topPoolReserveUsd) * 100;

  if (item.freezeAuthorityActive) notes.push('Freeze authority active');
  if (item.mintAuthorityActive) notes.push('Mint authority active');

  if (item.topPoolReserveUsd < 10_000 || poolImpactPct > 5) {
    notes.push(
      `Position is ${poolImpactPct.toFixed(2)}% of reported top pool ($${item.topPoolReserveUsd.toFixed(0)})`
    );
    return {
      mint: item.mint,
      symbol: item.symbol,
      positionUsd,
      poolImpactPct,
      exitSignal: 'thin_exit',
      notes,
    };
  }

  notes.push(`Top pool reserve $${item.topPoolReserveUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`);
  return {
    mint: item.mint,
    symbol: item.symbol,
    positionUsd,
    poolImpactPct,
    exitSignal: 'liquid_reference',
    notes,
  };
}
