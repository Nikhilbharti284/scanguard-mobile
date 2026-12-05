# Security Model — ScanGuard Mobile

1. **Zero Secret Key Exposure:** `CG_API_KEY` is stored solely as a Cloudflare Worker secret (`wrangler secret put CG_API_KEY`) and injected server-side as `x-cg-pro-api-key`. No API keys or Android `.jks` signing keys are committed to git or bundled in the APK.
2. **Non-Custodial Signing:** All Solana transactions are signed exclusively by the user's installed MWA wallet (Solflare, Phantom, Seed Vault Wallet).
3. **Deterministic Firewall Controls:**
   - Strict 32-byte Base58 validation.
   - `BigInt` atomic integer arithmetic for lamports (no floating-point precision errors).
   - Duplicate critical query parameters, malformed URIs, and remote Solana Pay transaction-request URLs (`solana:https://...`) are hard-blocked in v1.0.
   - Recipient, network, and asset mismatches against pinned payee profiles disable wallet signing.
4. **Honest Risk Language:** Market indicators from CoinGecko/GeckoTerminal are presented as observed risk signals, never as guaranteed "safe token" endorsements.
