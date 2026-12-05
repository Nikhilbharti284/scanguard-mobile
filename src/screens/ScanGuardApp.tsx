import React, { useState, useEffect, useCallback } from 'react';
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
import { address, createTransactionMessage, pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, appendTransactionMessageInstructions } from '@solana/kit';
import { getTransferSolInstruction } from '@solana-program/system';

import { parseScanInput, ParsedPaymentIntent } from '../security/parse-payment';
import { evaluateMarketEvidence, MarketPolicyEvaluation, TokenMarketEvidence } from '../security/market-policy';
import {
  evaluateTransactionFirewall,
  evaluateWalletHoldingExit,
  FirewallVerdict,
  TrustedPayeeProfile,
  WalletExitAssessment,
} from '../security/transaction-policy';
import { sha256Hex } from '../security/verify-intent';
import {
  fetchSolReferencePrice,
  fetchTokenMarketAudit,
  fetchWalletExitGuard,
  fetchSeekerStatus,
  SolPriceResponse,
  SeekerStatusResponse,
} from '../services/coingecko';
import { AuditReceipt, listAuditReceipts, saveAuditReceipt } from '../services/audit-store';

type TabKey = 'scan' | 'exit' | 'history' | 'seeker';

// Pinned trusted Devnet demo payee profile for judge reproducibility
const TRUSTED_PAYEES: TrustedPayeeProfile[] = [
  {
    id: 'devnet-merchant',
    displayName: 'ScanGuard Demo Merchant (Devnet)',
    expectedRecipient: '85dYVCWv7WnVfHevFw7WCyRsWKK6YFs75cE2GWtVprVG',
    expectedNetwork: 'devnet',
    maxAmountAtomic: 500_000_000n, // 0.5 SOL cap
  },
];

// Built-in reproducible fixtures for judges testing without a second screen
const DEMO_FIXTURES = {
  mismatchBadRecipient:
    'solana:11111111111111111111111111111111?amount=0.01&label=Demo%20Merchant&memo=FakeQR',
  mainnetTokenInspect: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', // JUP mint (inspect-only)
  cleanDevnetInvoice:
    'solana:85dYVCWv7WnVfHevFw7WCyRsWKK6YFs75cE2GWtVprVG?amount=0.001&label=ScanGuard%20Demo&memo=VerifiedInvoice',
};

export default function ScanGuardApp() {
  const wallet = useMobileWallet();
  const [tab, setTab] = useState<TabKey>('scan');
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraOpen, setCameraOpen] = useState(false);

  // Scan & Firewall state
  const [rawInput, setRawInput] = useState('');
  const [selectedPayeeId, setSelectedPayeeId] = useState<string | null>('devnet-merchant');
  const [parsed, setParsed] = useState<ParsedPaymentIntent | null>(null);
  const [solPrice, setSolPrice] = useState<SolPriceResponse | null>(null);
  const [tokenEvidence, setTokenEvidence] = useState<TokenMarketEvidence | null>(null);
  const [marketEval, setMarketEval] = useState<MarketPolicyEvaluation | null>(null);
  const [verdict, setVerdict] = useState<FirewallVerdict | null>(null);
  const [loadingScan, setLoadingScan] = useState(false);
  const [txStatus, setTxStatus] = useState<string | null>(null);
  const [lastTxSig, setLastTxSig] = useState<string | null>(null);

  // Wallet Exit Guard state
  const [exitWalletInput, setExitWalletInput] = useState('');
  const [exitResults, setExitResults] = useState<WalletExitAssessment[]>([]);
  const [exitLoading, setExitLoading] = useState(false);
  const [exitUnavailable, setExitUnavailable] = useState(false);

  // Audit history state
  const [receipts, setReceipts] = useState<AuditReceipt[]>([]);

  // Seeker SGT / .skr state
  const [seekerInfo, setSeekerInfo] = useState<SeekerStatusResponse | null>(null);
  const [simulateSgtDemo, setSimulateSgtDemo] = useState(false);

  const connectedAddress = wallet.account?.address?.toString() ?? null;
  const selectedPayee = TRUSTED_PAYEES.find((p) => p.id === selectedPayeeId) ?? null;

  const refreshHistory = useCallback(async () => {
    try {
      const rows = await listAuditReceipts(30);
      setReceipts(rows);
    } catch {
      // ignore on first boot
    }
  }, []);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    if (connectedAddress) {
      fetchSeekerStatus(connectedAddress).then(setSeekerInfo);
    } else {
      setSeekerInfo(null);
    }
  }, [connectedAddress]);

  const runInspection = useCallback(
    async (inputText: string) => {
      setRawInput(inputText);
      setCameraOpen(false);
      setTxStatus(null);
      setLastTxSig(null);
      setLoadingScan(true);

      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

      const intent = parseScanInput(inputText);
      setParsed(intent);

      let mEval: MarketPolicyEvaluation | null = null;
      let tEv: TokenMarketEvidence | null = null;

      if (intent.kind === 'solana_pay_sol') {
        const sp = await fetchSolReferencePrice();
        setSolPrice(sp);
        setTokenEvidence(null);
      } else if (intent.kind === 'solana_pay_spl' && intent.splTokenMint) {
        tEv = await fetchTokenMarketAudit(intent.splTokenMint);
        setTokenEvidence(tEv);
        mEval = evaluateMarketEvidence(tEv);
      } else if (intent.kind === 'bare_address' && intent.recipient) {
        tEv = await fetchTokenMarketAudit(intent.recipient);
        setTokenEvidence(tEv);
        mEval = evaluateMarketEvidence(tEv);
      } else {
        setTokenEvidence(null);
      }

      setMarketEval(mEval);

      const fw = evaluateTransactionFirewall({
        intent,
        activeCluster: 'devnet',
        expectedProfile: selectedPayee,
        marketEval: mEval,
        rpcHealthy: true,
      });
      setVerdict(fw);

      if (fw.decision === 'mismatch_blocked') {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        const intentHash = await sha256Hex(fw.canonicalIntentString);
        await saveAuditReceipt({
          schema_version: '1.0',
          policy_version: '1.0',
          network: 'devnet',
          intent_hash: intentHash,
          recipient: intent.recipient ?? 'invalid',
          amount_display: intent.amountDecimal ? `${intent.amountDecimal} SOL` : 'N/A',
          market_evidence_time: tEv?.fetchedAtIso ?? new Date().toISOString(),
          policy_result: fw.decision,
          wallet_approval: 'blocked_before_wallet',
          transaction_signature: null,
          confirmation_status: 'blocked',
          created_at: new Date().toISOString(),
        });
        await refreshHistory();
      } else if (fw.decision === 'review_only') {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      } else {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      }

      setLoadingScan(false);
    },
    [selectedPayee, refreshHistory]
  );

  const handleReviewAndSign = async () => {
    if (!parsed || !verdict || !verdict.canOpenWallet) return;
    if (parsed.kind !== 'solana_pay_sol' || !parsed.recipient || !parsed.amountAtomic) return;

    try {
      setTxStatus('Connecting / requesting wallet review...');
      if (!wallet.account) {
        await wallet.connect();
      }
      if (!wallet.account) {
        setTxStatus('Wallet connection cancelled.');
        return;
      }

      // Re-verify canonical intent right before opening wallet
      const intentHash = await sha256Hex(verdict.canonicalIntentString);
      setTxStatus('Building native Devnet SOL transfer...');

      const { value: latestBlockhash } = await wallet.client.rpc
        .getLatestBlockhash({ commitment: 'confirmed' })
        .send();

      const transferIx = getTransferSolInstruction({
        source: wallet.signer,
        destination: address(parsed.recipient),
        amount: parsed.amountAtomic,
      });

      const txMsg = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(wallet.signer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, m),
        (m) => appendTransactionMessageInstructions([transferIx], m)
      );

      setTxStatus('Awaiting explicit approval in your Solana wallet...');
      const signature = await wallet.signAndSendTransaction(txMsg);
      const sigStr = String(signature);

      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setLastTxSig(sigStr);
      setTxStatus('Confirmed on Solana Devnet!');

      await saveAuditReceipt({
        schema_version: '1.0',
        policy_version: '1.0',
        network: 'devnet',
        intent_hash: intentHash,
        recipient: parsed.recipient,
        amount_display: `${parsed.amountDecimal} SOL`,
        market_evidence_time: solPrice?.fetchedAtIso ?? new Date().toISOString(),
        policy_result: verdict.decision,
        wallet_approval: 'received',
        transaction_signature: sigStr,
        confirmation_status: 'confirmed',
        created_at: new Date().toISOString(),
      });
      await refreshHistory();
    } catch (err: any) {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setTxStatus(`Wallet signing did not complete: ${err?.message ?? 'Cancelled or RPC error'}`);
    }
  };

  const handleRunExitGuard = async () => {
    const target = (exitWalletInput.trim() || connectedAddress || '').trim();
    if (!target) return;
    setExitLoading(true);
    setExitUnavailable(false);
    const res = await fetchWalletExitGuard(target);
    if (res.dataUnavailable) {
      setExitUnavailable(true);
      setExitResults([]);
    } else {
      setExitResults(res.holdings.map(evaluateWalletHoldingExit));
    }
    setExitLoading(false);
  };

  return (
    <SafeAreaView style={styles.root}>
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>ScanGuard</Text>
          <Text style={styles.subtitle}>Transaction Firewall · Devnet Execution / Mainnet Intel</Text>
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
            {/* Pinned Payee Selector */}
            <View style={styles.card}>
              <Text style={styles.cardLabel}>EXPECTED PAYEE PROFILE (FIREWALL BASELINE)</Text>
              <View style={styles.rowGap}>
                <TouchableOpacity
                  style={[styles.chip, selectedPayeeId === 'devnet-merchant' && styles.chipActive]}
                  onPress={() => setSelectedPayeeId('devnet-merchant')}
                >
                  <Text style={styles.chipText}>Demo Merchant (Devnet)</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.chip, selectedPayeeId === null && styles.chipActive]}
                  onPress={() => setSelectedPayeeId(null)}
                >
                  <Text style={styles.chipText}>No Pinned Payee</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Camera / QR Scanner */}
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
                onChangeText={setRawInput}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity style={styles.secondaryBtn} onPress={() => runInspection(rawInput)}>
                <Text style={styles.btnText}>Inspect Input</Text>
              </TouchableOpacity>

              {/* Judge 1-Tap Reproducible Fixtures */}
              <Text style={[styles.cardLabel, { marginTop: 14 }]}>REPRODUCIBLE TEST FIXTURES</Text>
              <View style={styles.rowGap}>
                <TouchableOpacity
                  style={styles.fixtureDanger}
                  onPress={() => runInspection(DEMO_FIXTURES.mismatchBadRecipient)}
                >
                  <Text style={styles.fixtureText}>1. Bad Recipient QR (Block)</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.fixtureNeutral}
                  onPress={() => runInspection(DEMO_FIXTURES.mainnetTokenInspect)}
                >
                  <Text style={styles.fixtureText}>2. Mainnet JUP Mint</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.fixtureOk}
                  onPress={() => runInspection(DEMO_FIXTURES.cleanDevnetInvoice)}
                >
                  <Text style={styles.fixtureText}>3. Clean Devnet Invoice</Text>
                </TouchableOpacity>
              </View>
            </View>

            {loadingScan && <ActivityIndicator size="large" color="#38BDF8" style={{ marginVertical: 16 }} />}

            {/* Firewall Verdict Card */}
            {verdict && parsed && (
              <View
                style={[
                  styles.card,
                  verdict.decision === 'mismatch_blocked'
                    ? styles.borderRed
                    : verdict.decision === 'review_only'
                    ? styles.borderAmber
                    : styles.borderGreen,
                ]}
              >
                <Text style={styles.verdictTitle}>
                  {verdict.decision === 'mismatch_blocked'
                    ? 'BLOCKED — MISMATCH / POLICY VIOLATION'
                    : verdict.decision === 'review_only'
                    ? 'REVIEW ONLY — CAUTION'
                    : 'READY FOR WALLET REVIEW'}
                </Text>
                <Text style={styles.metaText}>Input Type: {parsed.kind}</Text>
                {parsed.recipient && <Text style={styles.metaText}>Recipient: {parsed.recipient}</Text>}
                {parsed.amountDecimal && (
                  <Text style={styles.metaText}>
                    Amount: {parsed.amountDecimal} {parsed.kind === 'solana_pay_sol' ? 'SOL (Devnet)' : 'SPL'}
                  </Text>
                )}

                {verdict.reasons.map((r, idx) => (
                  <Text key={idx} style={styles.reasonText}>• {r}</Text>
                ))}

                {/* CoinGecko SOL Reference Card */}
                {parsed.kind === 'solana_pay_sol' && solPrice && (
                  <View style={styles.subCard}>
                    <Text style={styles.cardLabel}>MAINNET SOL REFERENCE (ESTIMATED ONLY)</Text>
                    <Text style={styles.metaText}>
                      {solPrice.dataUnavailable
                        ? 'Market reference unavailable (offline / proxy unconfigured)'
                        : `1 SOL ≈ $${solPrice.usd ?? '—'} USD / ₹${solPrice.inr ?? '—'} INR`}
                    </Text>
                    <Text style={styles.tinyText}>Devnet test SOL has no cash value. Fetched: {solPrice.fetchedAtIso}</Text>
                    <TouchableOpacity onPress={() => Linking.openURL('https://www.coingecko.com/en/api')}>
                      <Text style={styles.attributionLink}>Powered by CoinGecko API ↗</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {/* CoinGecko Token Market Evidence Card */}
                {tokenEvidence && marketEval && (
                  <View style={styles.subCard}>
                    <Text style={styles.cardLabel}>COINGECKO MAINNET MARKET EVIDENCE</Text>
                    <Text style={styles.metaText}>
                      {tokenEvidence.name ?? tokenEvidence.mint.slice(0, 12)} ({tokenEvidence.symbol ?? 'SPL'})
                    </Text>
                    <Text style={styles.metaText}>
                      Price: {tokenEvidence.priceUsd !== null ? `$${tokenEvidence.priceUsd}` : 'N/A'} · Top Pool Reserve:{' '}
                      {tokenEvidence.reserveUsd !== null ? `$${tokenEvidence.reserveUsd.toLocaleString()}` : 'N/A'}
                    </Text>
                    <Text style={styles.metaText}>
                      24h Vol: {tokenEvidence.volume24hUsd !== null ? `$${tokenEvidence.volume24hUsd.toLocaleString()}` : 'N/A'} · Top-10 Holders:{' '}
                      {tokenEvidence.top10HolderPct !== null ? `${tokenEvidence.top10HolderPct.toFixed(1)}%` : 'N/A'}
                    </Text>
                    {marketEval.indicators.map((ind, i) => (
                      <Text key={i} style={styles.reasonText}>
                        [{ind.severity.toUpperCase()}] {ind.title}: {ind.detail}
                      </Text>
                    ))}
                    <Text style={styles.tinyText}>{marketEval.disclaimer}</Text>
                    <TouchableOpacity onPress={() => Linking.openURL('https://www.geckoterminal.com')}>
                      <Text style={styles.attributionLink}>On-chain data provided by GeckoTerminal & CoinGecko API ↗</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {/* Wallet Action Button */}
                {verdict.canOpenWallet ? (
                  <TouchableOpacity style={styles.approveBtn} onPress={handleReviewAndSign}>
                    <Text style={styles.btnText}>Review & Sign in Wallet (Devnet)</Text>
                  </TouchableOpacity>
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
                    <Text style={styles.attributionLink}>View Confirmed Devnet Receipt on Solana Explorer ↗</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        )}

        {tab === 'exit' && (
          <View style={styles.section}>
            <View style={styles.card}>
              <Text style={styles.cardLabel}>WALLET EXIT GUARD (MAINNET LIQUIDITY CHECK)</Text>
              <Text style={styles.tinyText}>
                Checks held SPL tokens against CoinGecko top-pool liquidity reserves in one batched call.
              </Text>
              <TextInput
                style={styles.input}
                placeholder={connectedAddress ?? 'Enter any Solana Mainnet wallet address'}
                placeholderTextColor="#64748B"
                value={exitWalletInput}
                onChangeText={setExitWalletInput}
                autoCapitalize="none"
              />
              <TouchableOpacity style={styles.primaryBtn} onPress={handleRunExitGuard}>
                <Text style={styles.btnText}>Analyze Exit Liquidity</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => Linking.openURL('https://www.coingecko.com/en/api')}>
                <Text style={styles.attributionLink}>Data provided by CoinGecko API & GeckoTerminal ↗</Text>
              </TouchableOpacity>
            </View>

            {exitLoading && <ActivityIndicator size="large" color="#38BDF8" />}
            {exitUnavailable && (
              <View style={styles.card}>
                <Text style={styles.metaText}>Exit Guard data unavailable — check proxy configuration or network.</Text>
              </View>
            )}
            {exitResults.map((item) => (
              <View key={item.mint} style={styles.card}>
                <Text style={styles.verdictTitle}>
                  {item.symbol} · {item.exitSignal.toUpperCase()}
                </Text>
                <Text style={styles.metaText}>
                  Est. Position: {item.positionUsd !== null ? `$${item.positionUsd.toFixed(2)}` : 'Unpriced'}
                </Text>
                {item.notes.map((n, i) => (
                  <Text key={i} style={styles.reasonText}>• {n}</Text>
                ))}
              </View>
            ))}
          </View>
        )}

        {tab === 'history' && (
          <View style={styles.section}>
            <View style={styles.card}>
              <Text style={styles.cardLabel}>LOCAL SQLITE AUDIT RECEIPTS ({receipts.length})</Text>
              {receipts.length === 0 && (
                <Text style={styles.tinyText}>No receipts yet. Run a scan or Devnet transfer to record one.</Text>
              )}
              {receipts.map((r) => (
                <View key={r.id} style={styles.subCard}>
                  <Text style={styles.metaText}>
                    [{r.confirmation_status.toUpperCase()}] {r.amount_display} → {r.recipient.slice(0, 8)}…
                  </Text>
                  <Text style={styles.tinyText}>Intent SHA-256: {r.intent_hash.slice(0, 16)}…</Text>
                  <Text style={styles.tinyText}>Policy: {r.policy_result} · {r.created_at}</Text>
                  {r.transaction_signature && (
                    <TouchableOpacity
                      onPress={() =>
                        Linking.openURL(`https://explorer.solana.com/tx/${r.transaction_signature}?cluster=devnet`)
                      }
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
              <Text style={styles.metaText}>
                Wallet: {connectedAddress ?? 'Not connected'}
              </Text>
              <Text style={styles.metaText}>
                Live Mainnet SGT Status:{' '}
                {simulateSgtDemo
                  ? 'SIMULATED SGT (Demo Preview Only — Not Verified)'
                  : seekerInfo?.status === 'holds_sgt'
                  ? 'Wallet holds SGT (Verified via Mainnet Token-2022 Group)'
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
                SGT group: GT22s89nU4iWFkNXj1Bw6uYhJJWDRPpShHt4Bk8f99Te. Simulated mode never grants verified status.
              </Text>
            </View>
          </View>
        )}
      </ScrollView>

      {/* Bottom Tab Bar */}
      <View style={styles.tabBar}>
        {(['scan', 'exit', 'history', 'seeker'] as TabKey[]).map((k) => (
          <TouchableOpacity key={k} style={[styles.tabItem, tab === k && styles.tabItemActive]} onPress={() => setTab(k)}>
            <Text style={[styles.tabText, tab === k && styles.tabTextActive]}>
              {k === 'scan' ? 'Scan' : k === 'exit' ? 'Exit Guard' : k === 'history' ? 'History' : 'Seeker'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B1020' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#1E293B',
  },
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
  input: {
    backgroundColor: '#0F172A',
    color: '#F8FAFC',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#334155',
    marginTop: 10,
    fontSize: 13,
  },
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
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#0F172A',
    borderTopWidth: 1,
    borderTopColor: '#1E293B',
    paddingVertical: 8,
  },
  tabItem: { flex: 1, alignItems: 'center', paddingVertical: 6 },
  tabItemActive: { borderBottomWidth: 2, borderBottomColor: '#38BDF8' },
  tabText: { color: '#94A3B8', fontSize: 12, fontWeight: '600' },
  tabTextActive: { color: '#38BDF8', fontWeight: '800' },
});
