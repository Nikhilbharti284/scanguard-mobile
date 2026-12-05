import { ParsedPaymentIntent } from './parse-payment';
import { MarketPolicyEvaluation } from './market-policy';

export interface TrustedPayeeProfile {
  id: string;
  displayName: string;
  expectedRecipient: string;
  expectedNetwork: 'devnet' | 'mainnet-beta';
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

export function buildCanonicalIntentString(
  intent: ParsedPaymentIntent,
  activeCluster: 'devnet' | 'mainnet-beta'
): string {
  return JSON.stringify({
    v: '1.1',
    cluster: activeCluster,
    kind: intent.kind,
    recipient: intent.recipient ?? null,
    mint: intent.splTokenMint ?? 'SOL',
    amountAtomic: intent.amountAtomic !== undefined ? intent.amountAtomic.toString() : null,
    memo: intent.memo ?? null,
    references: intent.references ?? [],
  });
}

export function evaluateTransactionFirewall(params: {
  intent: ParsedPaymentIntent;
  activeCluster: 'devnet' | 'mainnet-beta';
  expectedProfile?: TrustedPayeeProfile | null;
  marketEval?: MarketPolicyEvaluation | null;
  rpcHealthy: boolean;
  payerBalanceLamports?: bigint | null;
}): FirewallVerdict {
  const { intent, activeCluster, expectedProfile, marketEval, rpcHealthy, payerBalanceLamports } = params;
  const reasons: string[] = [];
  const canonicalIntentString = buildCanonicalIntentString(intent, activeCluster);

  if (intent.kind === 'invalid' || intent.kind === 'blocked_transaction_request') {
    reasons.push(intent.blockReason ?? 'Malformed or blocked payment request');
    return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (intent.kind === 'bare_address') {
    reasons.push('Bare address scanned — inspect-only mode (no payment request amount)');
    return { decision: 'review_only', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (!rpcHealthy) {
    reasons.push('Devnet RPC health check failed — wallet authorization blocked');
    return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (intent.kind === 'solana_pay_spl') {
    if (expectedProfile && expectedProfile.expectedMint !== intent.splTokenMint) {
      reasons.push(`Token mint mismatch: expected ${expectedProfile.expectedMint ?? 'native SOL'}, scanned ${intent.splTokenMint}`);
      return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
    }
    reasons.push('SPL token payment is inspect-only in v1.0 (native Devnet SOL execution enabled)');
    return {
      decision: 'review_only',
      canOpenWallet: false,
      reasons,
      payeeVerified: Boolean(expectedProfile && expectedProfile.expectedRecipient === intent.recipient),
      canonicalIntentString,
    };
  }

  // Reject unexecuted memo/reference parameters from signing path so on-chain tx matches reviewed intent 100%
  if (intent.memo || (intent.references && intent.references.length > 0)) {
    reasons.push('Requests with memo or reference keys are inspect-only in v1.0 (not silently dropped during signing)');
    return { decision: 'review_only', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (!expectedProfile) {
    reasons.push('Unverified payee — select a pinned payee profile before signing in v1.0 (QR labels do not authenticate merchants)');
    return { decision: 'review_only', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (expectedProfile.expectedNetwork !== activeCluster) {
    reasons.push(`Network mismatch: profile expects ${expectedProfile.expectedNetwork}, active cluster is ${activeCluster}`);
    return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (expectedProfile.expectedRecipient !== intent.recipient) {
    reasons.push(`Recipient mismatch: expected ${expectedProfile.displayName} (${expectedProfile.expectedRecipient.slice(0, 6)}...), scanned ${intent.recipient?.slice(0, 6)}...`);
    return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (expectedProfile.expectedMint !== undefined) {
    reasons.push(`Asset mismatch: profile expects SPL mint ${expectedProfile.expectedMint}, scanned native SOL`);
    return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (intent.amountAtomic === undefined || intent.amountAtomic <= 0n) {
    reasons.push('Missing payment amount — review only');
    return { decision: 'review_only', canOpenWallet: false, reasons, payeeVerified: true, canonicalIntentString };
  }

  if (expectedProfile.maxAmountAtomic !== undefined && intent.amountAtomic > expectedProfile.maxAmountAtomic) {
    reasons.push('Scanned amount exceeds payer safety cap for this payee profile');
    return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: false, canonicalIntentString };
  }

  if (payerBalanceLamports !== undefined && payerBalanceLamports !== null && payerBalanceLamports < intent.amountAtomic + 5_000n) {
    reasons.push('Insufficient Devnet SOL balance to cover transfer amount + network fee');
    return { decision: 'mismatch_blocked', canOpenWallet: false, reasons, payeeVerified: true, canonicalIntentString };
  }

  if (marketEval && marketEval.status === 'insufficient_evidence') {
    reasons.push('CoinGecko market reference unavailable — review carefully before signing');
  }

  reasons.push('Scanned recipient, asset, amount cap, and Devnet cluster match pinned payee profile');
  return {
    decision: 'ready_for_wallet_review',
    canOpenWallet: true,
    reasons,
    payeeVerified: true,
    canonicalIntentString,
  };
}
