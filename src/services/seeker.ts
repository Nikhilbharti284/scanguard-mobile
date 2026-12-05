import { address, createSolanaRpc } from '@solana/kit';
import { getSeekerGenesisTokens } from '@solana-mobile/skr-genesis-token';
import { getPrimarySkrDomain } from '@solana-mobile/skr-domain';

export interface SeekerVerificationResult {
  wallet: string;
  status: 'holds_sgt' | 'not_detected' | 'unavailable';
  sgtMints: string[];
  primarySkrDomain: string | null;
  checkedAtIso: string;
}

const mainnetRpc = createSolanaRpc('https://api.mainnet-beta.solana.com');

export async function verifySeekerOnMainnet(walletAddress: string): Promise<SeekerVerificationResult> {
  const checkedAtIso = new Date().toISOString();
  try {
    const addr = address(walletAddress);
    const [sgtResult, skrResult] = await Promise.allSettled([
      getSeekerGenesisTokens(mainnetRpc, addr),
      getPrimarySkrDomain(mainnetRpc, addr),
    ]);

    const primarySkrDomain =
      skrResult.status === 'fulfilled' && typeof skrResult.value === 'string'
        ? skrResult.value
        : null;

    if (sgtResult.status === 'rejected') {
      return { wallet: walletAddress, status: 'unavailable', sgtMints: [], primarySkrDomain, checkedAtIso };
    }

    const mints = (sgtResult.value ?? []).map((t: any) => String(t.mint ?? t));
    return {
      wallet: walletAddress,
      status: mints.length > 0 ? 'holds_sgt' : 'not_detected',
      sgtMints: mints,
      primarySkrDomain,
      checkedAtIso,
    };
  } catch {
    return { wallet: walletAddress, status: 'unavailable', sgtMints: [], primarySkrDomain: null, checkedAtIso };
  }
}
