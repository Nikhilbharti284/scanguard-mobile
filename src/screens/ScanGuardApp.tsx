import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Linking,
  ActivityIndicator,
  Switch,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useMobileWallet } from '@wallet-ui/react-native-kit';
import {
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  getBase58Decoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signAndSendTransactionMessageWithSigners,
  type Signature,
} from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';

import { parseScanInput, ParsedPaymentIntent } from '../security/parse-payment';
import { evaluateMarketEvidence, MarketPolicyEvaluation, TokenMarketEvidence } from '../security/market-policy';
import {
  evaluateTransactionFirewall,
  FirewallVerdict,
  TrustedPayeeProfile,
} from '../security/transaction-policy';
import { sha256Hex } from '../security/verify-intent';
import { fetchSolReferencePrice, fetchTokenMarketAudit, SolPriceResponse } from '../services/coingecko';
import { verifySeekerOnMainnet, SeekerVerificationResult } from '../services/seeker';
import { AuditReceipt, listAuditReceipts, saveAuditReceipt, updateReceiptStatus } from '../services/audit-store';

type TabKey = 'scan' | 'history' | 'seeker';

interface ReviewedSnapshot {
  intent: ParsedPaymentIntent;
  verdict: FirewallVerdict;
  solPrice: SolPriceResponse | null;
  tokenEvidence: TokenMarketEvidence | null;
  marketEval: MarketPolicyEvaluation | null;
  payeeId: string | null;
}

const TRUSTED_PAYEES: TrustedPayeeProfile[] = [
  {
    id: 'devnet-merchant',
    displayName: 'ScanGuard Demo Merchant (Devnet)',
    expectedRecipient: '85dYVCWv7WnVfHevFw7WCyRsWKK6YFs75cE2GWtVprVG',
    expectedNetwork: 'devnet',
    maxAmountAtomic: 500_000_000n,
  },
];

// Clean Devnet fixture omits memo/reference so on-chain transfer matches reviewed fields 100%
const DEMO_FIXTURES = {
  mismatchBadRecipient: 'solana:11111111111111111111111111111111?amount=0.01&label=Demo%20Merchant',
  mainnetTokenInspect: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  cleanDevnetInvoice: 'solana:85dYVCWv7WnVfHevFw7WCyRsWKK6YFs75cE2GWtVprVG?amount=0.001&label=ScanGuard%20Demo',
};

export default function ScanGuardApp() {
  const wallet = useMobileWallet();
  const [tab, setTab] = useState<TabKey>('scan');
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraOpen, setCameraOpen] = useState(false);

  const [rawInput, setRawInput] = useState('');
  const [selectedPayeeId, setSelectedPayeeId] = useState<string | null>('devnet-merchant');
  const [reviewed, setReviewed] = useState<ReviewedSnapshot | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isSigning, setIsSigning] = useState(false);
  const [txStatus, setTxStatus] = useState<string | null>(null);
  const [lastTxSig, setLastTxSig] = useState<string | null>(null);

  const [receipts, setReceipts] = useState<AuditReceipt[]>([]);
  const [seekerInfo, setSeekerInfo] = useState<SeekerVerificationResult | null>(null);
  const [simulateSgtDemo, setSimulateSgtDemo] = useState(false);

  const scanSeqRef = useRef(0);
  const connectedAddress = wallet.account?.address ? String(wallet.account.address) : null;
  const selectedPayee = TRUSTED_PAYEES.find((p) => p.id === selectedPayeeId) ?? null;

  const refreshHistory = useCallback(async () => {
    try {
      setReceipts(await listAuditReceipts(30));
    } catch {
      // ignore initial boot
    }
  }, []);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    if (connectedAddress) {
      verifySeekerOnMainnet(connectedAddress).then(setSeekerInfo);
    } else {
      setSeekerInfo(null);
    }
  }, [connectedAddress]);

  const invalidateReview = useCallback(() => {
    scanSeqRef.current += 1;
    setReviewed(null);
    setTxStatus(null);
    setLastTxSig(null);
  }, []);

  const handleSelectPayee = (id: string | null) => {
    setSelectedPayeeId(id);
    invalidateReview();
  };

  const runInspection = useCallback(
    async (inputText: string) => {
      const mySeq = ++scanSeqRef.current;
      setRawInput(inputText);
      setCameraOpen(false);
      setReviewed(null);
      setTxStatus(null);
      setLastTxSig(null);
      setIsScanning(true);

      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      const intent = parseScanInput(inputText);

      // Live Devnet RPC health probe
      let rpcHealthy = false;
      try {
        await wallet.client.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
        rpcHealthy = true;
      } catch {
        rpcHealthy = false;
      }

      let sp: SolPriceResponse | null = null;
      let tEv: TokenMarketEvidence | null = null;
      let mEval: MarketPolicyEvaluation | null = null;

      if (intent.kind === 'solana_pay_sol') {
        sp = await fetchSolReferencePrice();
      } else if (intent.kind === 'solana_pay_spl' && intent.splTokenMint) {
        tEv = await fetchTokenMarketAudit(intent.splTokenMint);
        mEval = evaluateMarketEvidence(tEv);
      } else if (intent.kind === 'bare_address' && intent.recipient) {
        tEv = await fetchTokenMarketAudit(intent.recipient);
        mEval = evaluateMarketEvidence(tEv);
      }

      // Drop stale async scan if user started a newer scan or changed payee
      if (scanSeqRef.current !== mySeq) return;

      const fw = evaluateTransactionFirewall({
        intent,
        activeCluster: 'devnet',
        expectedProfile: selectedPayee,
        marketEval: mEval,
        rpcHealthy,
      });

      setReviewed({
        intent,
        verdict: fw,
        solPrice: sp,
        tokenEvidence: tEv,
        marketEval: mEval,
        payeeId: selectedPayeeId,
      });
      setIsScanning(false);

      if (fw.decision === 'mismatch_blocked') {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        try {
          const intentHash = await sha256Hex(fw.canonicalIntentString);
          await saveAuditReceipt({
            schema_version: '1.1',
            policy_version: '1.1',
            network: 'devnet',
            intent_hash: intentHash,
            recipient: intent.recipient ?? 'invalid',
            amount_display: intent.amountDecimal ? `${intent.amountDecimal} SOL` : 'N/A',
            market_evidence_time: tEv?.fetchedAtIso ?? sp?.fetchedAtIso ?? new Date().toISOString(),
            policy_result: fw.decision,
            wallet_approval: 'blocked_before_wallet',
            transaction_signature: null,
            confirmation_status: 'blocked',
            created_at: new Date().toISOString(),
          });
          await refreshHistory();
        } catch {
          // non-blocking receipt log failure
        }
      } else if (fw.decision === 'review_only') {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      } else {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }
    },
    [selectedPayee, selectedPayeeId, wallet.client.rpc, refreshHistory]
  );

  const pollConfirmation = async (sig: string): Promise<'confirmed' | 'failed' | 'pending_unknown'> => {
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const res = await wallet.client.rpc
          .getSignatureStatuses([sig as Signature], { searchTransactionHistory: true })
          .send();
        const st = res.value?.[0];
        if (st) {
          if (st.err !== null) return 'failed';
          if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') {
            return 'confirmed';
          }
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    return 'pending_unknown';
  };

  const handleReviewAndSign = async () => {
    if (isScanning || isSigning || !reviewed || !reviewed.verdict.canOpenWallet) return;
    if (!wallet.account) {
      setTxStatus('Connect your Solana wallet first, then tap Review & Sign.');
      return;
    }
    const { intent, verdict, solPrice } = reviewed;
    if (intent.kind !== 'solana_pay_sol' || !intent.recipient || !intent.amountAtomic) return;

    setIsSigning(true);
    setLastTxSig(null);
    try {
      // Re-verify fresh blockhash & policy immediately before opening wallet
      setTxStatus('Fetching fresh Devnet blockhash...');
      const {
        context: { slot },
        value: latestBlockhash,
      } = await wallet.client.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();

      const freshVerdict = evaluateTransactionFirewall({
        intent,
        activeCluster: 'devnet',
        expectedProfile: selectedPayee,
        marketEval: reviewed.marketEval,
        rpcHealthy: true,
      });
      if (!freshVerdict.canOpenWallet) {
        setTxStatus('Firewall blocked signing after final pre-flight re-check.');
        setIsSigning(false);
        return;
      }

      const intentHash = await sha256Hex(freshVerdict.canonicalIntentString);
      const payer = wallet.getTransactionSigner(wallet.account.address, slot);

      const transferIx = getTransferSolInstruction({
        source: payer,
        destination: address(intent.recipient),
        amount: intent.amountAtomic,
      });

      const txMsg = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(payer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
        (m) => appendTransactionMessageInstructions([transferIx], m)
      );

      setTxStatus('Awaiting explicit approval in your Solana wallet...');
      const sigBytes = await signAndSendTransactionMessageWithSigners(txMsg);
      const sigStr = getBase58Decoder().decode(sigBytes);
      setLastTxSig(sigStr);

      // Submit != Confirm: record as 'submitted' first, then verify via getSignatureStatuses
      setTxStatus('Submitted to Devnet — verifying on-chain confirmation...');
      const rowId = await saveAuditReceipt({
        schema_version: '1.1',
        policy_version: '1.1',
        network: 'devnet',
        intent_hash: intentHash,
        recipient: intent.recipient,
        amount_display: `${intent.amountDecimal} SOL`,
        market_evidence_time: solPrice?.fetchedAtIso ?? new Date().toISOString(),
        policy_result: freshVerdict.decision,
        wallet_approval: 'received',
        transaction_signature: sigStr,
        confirmation_status: 'submitted',
        created_at: new Date().toISOString(),
      });
      await refreshHistory();

      const finalStatus = await pollConfirmation(sigStr);
      await updateReceiptStatus(rowId, finalStatus);
      await refreshHistory();

      if (finalStatus === 'confirmed') {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setTxStatus('Confirmed on Solana Devnet!');
      } else if (finalStatus === 'failed') {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        setTxStatus('Transaction failed on-chain (check Explorer).');
      } else {
        setTxStatus('Submitted — confirmation still pending (do not blindly resend; check Explorer).');
      }
    } catch (err: any) {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setTxStatus(`Signing cancelled or failed: ${err?.message ?? 'Unknown error'}`);
    } finally {
      setIsSigning(false);
    }
  };

  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>ScanGuard</Text>
          <Text style={styles.subtitle}>Payer-Side Solana Firewall · Devnet Exec / Mainnet Intel</Text>
        </View>
        <TouchableOpacity
          style={styles.walletBtn}
          onPress={() => (connectedAddress ? wallet.disconnect() : wallet.connect())}
        >
          <Text style={styles.walletBtnText}>
            {connectedAddress ? `${connectedAddress.slice(0, 4)}…${connectedAddress.slice(-4)}` : 'Connect Wallet'}
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.body} contentContainerStyle={{ paddingBottom: 96 }}>
        {tab === 'scan' && (
          <View style={styles.section}>
            <View style={styles.card}>
              <Text style={styles.cardLabel}>EXPECTED PAYEE PROFILE (FIREWALL BASELINE)</Text>
              <View style={styles.rowGap}>
                <TouchableOpacity
                  style={[styles.chip, selectedPayeeId === 'devnet-merchant' && styles.chipActive]}
                  onPress={() => handleSelectPayee('devnet-merchant')}
                >
                  <Text style={styles.chipText}>Demo Merchant (Devnet)</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.chip, selectedPayeeId === null && styles.chipActive]}
                  onPress={() => handleSelectPayee(null)}
                >
                  <Text style={styles.chipText}>No Pinned Payee</Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>SCAN OR PASTE SOLANA QR</Text>
              {cameraOpen ? (
                <View style={styles.cameraBox}>
                  <CameraView
                    style={StyleSheet.absoluteFill}
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={({ data }) => runInspection(data)}
                  />
                  <TouchableOpacity style={styles.closeCamBtn} onPress={() => setCameraOpen(false)}>
                    <Text style={styles.btnText}>Close Camera</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={async () => {
                    if (!permission?.granted) {
                      const res = await requestPermission();
                      if (!res.granted) return;
                    }
                    setCameraOpen(true);
                  }}
                >
                  <Text style={styles.btnText}>Open Camera QR Scanner</Text>
                </TouchableOpacity>
              )}

              <TextInput
                style={styles.input}
                placeholder="Paste solana:... URI or token mint address"
                placeholderTextColor="#64748B"
                value={rawInput}
                onChangeText={(txt) => {
                  setRawInput(txt);
                  invalidateReview();
                }}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity
                style={styles.secondaryBtn}
                disabled={isScanning || isSigning}
                onPress={() => runInspection(rawInput)}
              >
                <Text style={styles.btnText}>{isScanning ? 'Inspecting...' : 'Inspect Input'}</Text>
              </TouchableOpacity>

              <Text style={[styles.cardLabel, { marginTop: 14 }]}>REPRODUCIBLE TEST FIXTURES</Text>
              <View style={styles.rowGap}>
                <TouchableOpacity style={styles.fixtureDanger} onPress={() => runInspection(DEMO_FIXTURES.mismatchBadRecipient)}>
                  <Text style={styles.fixtureText}>1. Bad Recipient QR (Block)</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.fixtureNeutral} onPress={() => runInspection(DEMO_FIXTURES.mainnetTokenInspect)}>
                  <Text style={styles.fixtureText}>2. Mainnet JUP Mint</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.fixtureOk} onPress={() => runInspection(DEMO_FIXTURES.cleanDevnetInvoice)}>
                  <Text style={styles.fixtureText}>3. Clean Devnet Invoice</Text>
                </TouchableOpacity>
              </View>
            </View>

            {isScanning && <ActivityIndicator size="large" color="#38BDF8" style={{ marginVertical: 16 }} />}

            {reviewed && (
              <View
                style={[
                  styles.card,
                  reviewed.verdict.decision === 'mismatch_blocked'
                    ? styles.borderRed
                    : reviewed.verdict.decision === 'review_only'
                    ? styles.borderAmber
                    : styles.borderGreen,
                ]}
              >
                <Text style={styles.verdictTitle}>
                  {reviewed.verdict.decision === 'mismatch_blocked'
                    ? 'BLOCKED — MISMATCH / POLICY VIOLATION'
                    : reviewed.verdict.decision === 'review_only'
                    ? 'REVIEW ONLY — CAUTION'
                    : 'READY FOR WALLET REVIEW'}
                </Text>
                <Text style={styles.metaText}>Input Type: {reviewed.intent.kind}</Text>
                {reviewed.intent.recipient && <Text style={styles.metaText}>Recipient: {reviewed.intent.recipient}</Text>}
                {reviewed.intent.amountDecimal && (
                  <Text style={styles.metaText}>
                    Amount: {reviewed.intent.amountDecimal} {reviewed.intent.kind === 'solana_pay_sol' ? 'SOL (Devnet)' : 'SPL'}
                  </Text>
                )}

                {reviewed.verdict.reasons.map((r, idx) => (
                  <Text key={idx} style={styles.reasonText}>• {r}</Text>
                ))}

                {reviewed.intent.kind === 'solana_pay_sol' && reviewed.solPrice && (
                  <View style={styles.subCard}>
                    <Text style={styles.cardLabel}>MAINNET SOL REFERENCE (ESTIMATED ONLY)</Text>
                    <Text style={styles.metaText}>
                      {reviewed.solPrice.dataUnavailable
                        ? 'Market reference unavailable'
                        : `1 SOL ≈ $${reviewed.solPrice.usd ?? '—'} USD / ₹${reviewed.solPrice.inr ?? '—'} INR`}
                    </Text>
                    <Text style={styles.tinyText}>Devnet test SOL has no cash value. Fetched: {reviewed.solPrice.fetchedAtIso}</Text>
                    <TouchableOpacity onPress={() => Linking.openURL('https://www.coingecko.com/en/api')}>
                      <Text style={styles.attributionLink}>Powered by CoinGecko API ↗</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {reviewed.tokenEvidence && reviewed.marketEval && (
                  <View style={styles.subCard}>
                    <Text style={styles.cardLabel}>COINGECKO MAINNET MARKET EVIDENCE</Text>
                    <Text style={styles.metaText}>
                      {reviewed.tokenEvidence.name ?? reviewed.tokenEvidence.mint.slice(0, 12)} ({reviewed.tokenEvidence.symbol ?? 'SPL'})
                    </Text>
                    <Text style={styles.metaText}>
                      Price: {reviewed.tokenEvidence.priceUsd !== null ? `$${reviewed.tokenEvidence.priceUsd}` : 'N/A'} · Top Pool Reserve:{' '}
                      {reviewed.tokenEvidence.reserveUsd !== null ? `$${reviewed.tokenEvidence.reserveUsd.toLocaleString()}` : 'N/A'}
                    </Text>
                    <Text style={styles.metaText}>
                      24h Vol: {reviewed.tokenEvidence.volume24hUsd !== null ? `$${reviewed.tokenEvidence.volume24hUsd.toLocaleString()}` : 'N/A'} · Top-10 Holders:{' '}
                      {reviewed.tokenEvidence.top10HolderPct !== null ? `${reviewed.tokenEvidence.top10HolderPct.toFixed(1)}%` : 'N/A'}
                    </Text>
                    {reviewed.marketEval.indicators.map((ind, i) => (
                      <Text key={i} style={styles.reasonText}>
                        [{ind.severity.toUpperCase()}] {ind.title}: {ind.detail}
                      </Text>
                    ))}
                    <Text style={styles.tinyText}>{reviewed.marketEval.disclaimer}</Text>
                    <View style={styles.rowGap}>
                      <TouchableOpacity onPress={() => Linking.openURL('https://www.coingecko.com/en/api')}>
                        <Text style={styles.attributionLink}>Powered by CoinGecko API ↗</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => Linking.openURL('https://www.geckoterminal.com')}>
                        <Text style={styles.attributionLink}>On-chain data by GeckoTerminal ↗</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

                {reviewed.verdict.canOpenWallet ? (
                  connectedAddress ? (
                    <TouchableOpacity
                      style={[styles.approveBtn, isSigning && { opacity: 0.6 }]}
                      disabled={isSigning || isScanning}
                      onPress={handleReviewAndSign}
                    >
                      <Text style={styles.btnText}>
                        {isSigning ? 'Signing & Confirming...' : 'Review & Sign in Wallet (Devnet)'}
                      </Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity style={styles.primaryBtn} onPress={() => wallet.connect()}>
                      <Text style={styles.btnText}>Step 1: Connect Solana Wallet to Continue</Text>
                    </TouchableOpacity>
                  )
                ) : (
                  <View style={styles.blockedBar}>
                    <Text style={styles.blockedBarText}>Wallet Signing Disabled by Firewall</Text>
                  </View>
                )}

                {txStatus && <Text style={styles.statusText}>{txStatus}</Text>}
                {lastTxSig && (
                  <TouchableOpacity
                    onPress={() => Linking.openURL(`https://explorer.solana.com/tx/${lastTxSig}?cluster=devnet`)}
                  >
                    <Text style={styles.attributionLink}>View Devnet Transaction on Solana Explorer ↗</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        )}

        {tab === 'history' && (
          <View style={styles.section}>
            <View style={styles.card}>
              <Text style={styles.cardLabel}>LOCAL SQLITE AUDIT RECEIPTS ({receipts.length})</Text>
              <Text style={styles.tinyText}>
                Local device records linked to on-chain Solana Explorer proofs (not independently tamper-proof).
              </Text>
              {receipts.length === 0 && <Text style={styles.tinyText}>No receipts recorded yet.</Text>}
              {receipts.map((r) => (
                <View key={r.id} style={styles.subCard}>
                  <Text style={styles.metaText}>
                    [{r.confirmation_status.toUpperCase()}] {r.amount_display} → {r.recipient.slice(0, 8)}…
                  </Text>
                  <Text style={styles.tinyText}>Intent SHA-256: {r.intent_hash.slice(0, 16)}…</Text>
                  <Text style={styles.tinyText}>Policy: {r.policy_result} · {r.created_at}</Text>
                  {r.transaction_signature && (
                    <TouchableOpacity
                      onPress={() => Linking.openURL(`https://explorer.solana.com/tx/${r.transaction_signature}?cluster=devnet`)}
                    >
                      <Text style={styles.attributionLink}>Explorer Tx ↗</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </View>
          </View>
        )}

        {tab === 'seeker' && (
          <View style={styles.section}>
            <View style={styles.card}>
              <Text style={styles.cardLabel}>SEEKER GENESIS TOKEN (SGT) & .SKR IDENTITY</Text>
              <Text style={styles.metaText}>Wallet: {connectedAddress ?? 'Not connected'}</Text>
              <Text style={styles.metaText}>
                Mainnet SGT Status:{' '}
                {simulateSgtDemo
                  ? 'SIMULATED SGT (Demo Preview Only — Not Verified)'
                  : seekerInfo?.status === 'holds_sgt'
                  ? 'Wallet holds SGT (Mainnet Token-2022 Group Verified)'
                  : seekerInfo?.status === 'not_detected'
                  ? 'SGT not detected on Mainnet'
                  : 'Verification unavailable'}
              </Text>
              <Text style={styles.metaText}>
                Primary .skr Domain: {simulateSgtDemo ? 'demo-seeker.skr (Simulated)' : seekerInfo?.primarySkrDomain ?? 'None resolved'}
              </Text>
              <View style={styles.switchRow}>
                <Text style={styles.metaText}>Preview Seeker SGT Badge (Demo Only)</Text>
                <Switch value={simulateSgtDemo} onValueChange={setSimulateSgtDemo} />
              </View>
              <Text style={styles.tinyText}>
                Verified via @solana-mobile/skr-genesis-token against canonical SGT group GT22s89nU4iWFkNXj1Bw6uYhJJWDRPpShHt4Bk8f99Te.
              </Text>
            </View>
          </View>
        )}
      </ScrollView>

      <View style={styles.tabBar}>
        {(['scan', 'history', 'seeker'] as TabKey[]).map((k) => (
          <TouchableOpacity key={k} style={[styles.tabItem, tab === k && styles.tabItemActive]} onPress={() => setTab(k)}>
            <Text style={[styles.tabText, tab === k && styles.tabTextActive]}>
              {k === 'scan' ? 'Scan Firewall' : k === 'history' ? 'Receipts' : 'Seeker'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B1020' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, borderBottomWidth: 1, borderBottomColor: '#1E293B' },
  brand: { color: '#F8FAFC', fontSize: 20, fontWeight: '800' },
  subtitle: { color: '#94A3B8', fontSize: 11, marginTop: 2 },
  walletBtn: { backgroundColor: '#0EA5E9', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  walletBtnText: { color: '#0B1020', fontWeight: '700', fontSize: 12 },
  body: { flex: 1, padding: 14 },
  section: { gap: 12 },
  card: { backgroundColor: '#111827', borderRadius: 12, padding: 14, borderWidth: 1, borderColor: '#1F2937' },
  subCard: { backgroundColor: '#0F172A', borderRadius: 8, padding: 10, marginTop: 10, borderWidth: 1, borderColor: '#1E293B' },
  borderRed: { borderColor: '#EF4444', borderWidth: 2 },
  borderAmber: { borderColor: '#F59E0B', borderWidth: 2 },
  borderGreen: { borderColor: '#10B981', borderWidth: 2 },
  cardLabel: { color: '#38BDF8', fontSize: 11, fontWeight: '700', letterSpacing: 0.6, marginBottom: 8 },
  verdictTitle: { color: '#F8FAFC', fontSize: 15, fontWeight: '800', marginBottom: 6 },
  metaText: { color: '#E2E8F0', fontSize: 13, marginBottom: 4 },
  reasonText: { color: '#CBD5E1', fontSize: 12, marginTop: 3 },
  tinyText: { color: '#94A3B8', fontSize: 11, marginTop: 4 },
  attributionLink: { color: '#38BDF8', fontSize: 12, fontWeight: '600', marginTop: 8, textDecorationLine: 'underline' },
  input: { backgroundColor: '#0F172A', color: '#F8FAFC', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#334155', marginTop: 10, fontSize: 13 },
  primaryBtn: { backgroundColor: '#2563EB', padding: 12, borderRadius: 8, alignItems: 'center', marginTop: 6 },
  secondaryBtn: { backgroundColor: '#334155', padding: 10, borderRadius: 8, alignItems: 'center', marginTop: 8 },
  approveBtn: { backgroundColor: '#10B981', padding: 14, borderRadius: 8, alignItems: 'center', marginTop: 12 },
  blockedBar: { backgroundColor: '#7F1D1D', padding: 12, borderRadius: 8, alignItems: 'center', marginTop: 12 },
  blockedBarText: { color: '#FECACA', fontWeight: '700', fontSize: 13 },
  btnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 13 },
  rowGap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { backgroundColor: '#1E293B', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16 },
  chipActive: { backgroundColor: '#0284C7' },
  chipText: { color: '#F8FAFC', fontSize: 12, fontWeight: '600' },
  fixtureDanger: { backgroundColor: '#7F1D1D', padding: 8, borderRadius: 8 },
  fixtureNeutral: { backgroundColor: '#1E3A8A', padding: 8, borderRadius: 8 },
  fixtureOk: { backgroundColor: '#065F46', padding: 8, borderRadius: 8 },
  fixtureText: { color: '#F8FAFC', fontSize: 11, fontWeight: '700' },
  cameraBox: { height: 220, borderRadius: 10, overflow: 'hidden', position: 'relative' },
  closeCamBtn: { position: 'absolute', bottom: 10, alignSelf: 'center', backgroundColor: '#0F172ACC', padding: 8, borderRadius: 8 },
  statusText: { color: '#FDE68A', fontSize: 12, marginTop: 8, fontWeight: '600' },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 },
  tabBar: { flexDirection: 'row', backgroundColor: '#0F172A', borderTopWidth: 1, borderTopColor: '#1E293B', paddingVertical: 8 },
  tabItem: { flex: 1, alignItems: 'center', paddingVertical: 6 },
  tabItemActive: { borderBottomWidth: 2, borderBottomColor: '#38BDF8' },
  tabText: { color: '#94A3B8', fontSize: 12, fontWeight: '600' },
  tabTextActive: { color: '#38BDF8', fontWeight: '800' },
});
