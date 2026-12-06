# ScanGuard Mobile — Payer-Side Solana Transaction Firewall

> **Scan. Verify. Review. Sign.** A native Android payer-side transaction firewall and CoinGecko market risk inspector built for **Solana Seeker** and **Mobile Wallet Adapter (MWA)** for the **Superteam Earn × CoinGecko Long Tail Hackathon (Seeker Mobile Track)**.

- **Signed Release APK (`arm64-v8a`):** Download from the [GitHub Releases](https://github.com/Nikhilbharti284/scanguard-mobile/releases) tab (built reproducibly via GitHub Actions).
- **Live Privacy Policy & Terms (dApp Store Ready):** Hosted via GitHub Pages (`/docs`).
- **Data Attribution:** Powered by [CoinGecko API](https://www.coingecko.com/en/api) & [GeckoTerminal](https://www.geckoterminal.com).


## App Screenshots (On-Device Android `v1.0.0`)

| Scan Firewall & QR Guard | Solflare MWA + Live CoinGecko Price | Solana Devnet Confirmation |
| :---: | :---: | :---: |
| <img src="docs/screenshots/01-scan-firewall.jpg" width="240" alt="Scan Firewall" /> | <img src="docs/screenshots/02-coingecko-mwa-review.jpg" width="240" alt="CoinGecko and MWA Review" /> | <img src="docs/screenshots/03-devnet-confirmed.jpg" width="240" alt="Devnet Confirmed" /> |

## Why Only on a Phone?
1. **Camera QR Payer-Side Firewall (`Scan` tab):** Point your phone camera at any physical or on-screen Solana Pay QR / SPL mint / wallet address. ScanGuard compares **what you expected** (your pinned payee profile) against **what the camera actually read**—firing haptic alerts (`expo-haptics`) and hard-blocking signing on recipient/mint/network mismatches or untrusted `solana:https://...` transaction-request URLs.
2. **Verifiable Local Audit Receipts (`History` tab):** Every blocked scan and confirmed Devnet MWA payment records a deterministic SHA-256 `intent_hash`, market timestamp, policy verdict, and Solana Explorer transaction signature in local SQLite (`expo-sqlite`).

## CoinGecko API Integration
All CoinGecko Pro/Analyst API calls are routed through a fixed-route **Cloudflare Worker proxy** (`worker/src/index.ts`) so **zero API keys ship in the Android APK or repository**:
- `GET /v1/sol-price` → CoinGecko `/simple/price?ids=solana&vs_currencies=usd,inr&include_last_updated_at=true` (45s Edge Cache) for timestamped SOL fiat reference on Devnet/Mainnet scans.
- `GET /v1/token-audit/:mint` → CoinGecko `/onchain/networks/solana/tokens/{mint}/info` + `/pools` (90s Edge Cache) for pool reserves, 24h volume, pool age, GT Score, top-10 concentration, and mint/freeze authority flags.
- Visible, tappable **Powered by CoinGecko API** and **On-chain data provided by GeckoTerminal** links appear directly beside every data card.

## Solana Mobile Integration
- Scaffolded directly from the official `npx solana-mobile@latest create --template expo-kit-wallet` CLI template (`@wallet-ui/react-native-kit` + `@solana/kit` + `react-native-quick-crypto`).
- **Wallet Flow:** Native Android MWA Connect → Build native Devnet SOL transfer via `@solana-program/system` → Explicit wallet review & signature → Explorer receipt.
- **Seeker Genesis Token (SGT) & `.skr` Bonus:** Live Mainnet Token-2022 group check against canonical SGT group `GT22s89nU4iWFkNXj1Bw6uYhJJWDRPpShHt4Bk8f99Te`, with three distinct honest states (`Wallet holds SGT`, `SGT not detected`, `Verification unavailable`) plus a clearly labeled **Simulated SGT (Demo Only)** preview toggle for non-Seeker testers.
- **dApp Store Readiness:** Includes opaque `512×512` icon, `1200×600` banner, `store-assets/config.yaml`, `arm64-v8a` signed release APK config plugin, and HTTPS Privacy Policy & Terms pages.

## Setup & Local Testing
1. Copy `.env.example` to `.env` and set `EXPO_PUBLIC_API_URL` to your deployed Cloudflare Worker URL.
2. Deploy the Cloudflare Worker proxy:
   ```bash
   cd worker && npm install
   npx wrangler secret put CG_API_KEY
   npx wrangler deploy
   ```
3. Run the deterministic security & parser test suite:
   ```bash
   node --test tests/scanguard.test.mjs
   ```
4. Build signed release APK automatically via GitHub Actions (`.github/workflows/android.yml`) after adding `KEYSTORE_B64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD` to GitHub Secrets and `EXPO_PUBLIC_API_URL` to GitHub Variables.

## Testing Without a Physical Seeker
Install the signed `arm64-v8a` release APK on any Android phone with **Solflare** (set to Devnet) or the official Solana Mobile Mock MWA Wallet. Use the 3 built-in **Reproducible Test Fixtures** on the Scan tab:
1. **Bad Recipient QR (Block):** Demonstrates instant firewall block + error haptic before wallet opens.
2. **Mainnet JUP Mint:** Demonstrates live CoinGecko/GeckoTerminal market evidence card.
3. **Clean Devnet Invoice:** Completes a real MWA Solflare Devnet signature and saves an Explorer-linked audit receipt.
