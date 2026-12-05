import React, { type ReactNode } from 'react';
import { createSolanaDevnet, MobileWalletProvider } from '@wallet-ui/react-native-kit';

const DEVNET_CLUSTER = createSolanaDevnet({
  label: 'Devnet',
  url: 'https://api.devnet.solana.com',
});

const SCANGUARD_IDENTITY = {
  name: 'ScanGuard Mobile',
  uri: 'https://nikhilbharti284.github.io/scanguard-mobile',
  icon: 'favicon.png',
};

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <MobileWalletProvider cluster={DEVNET_CLUSTER} identity={SCANGUARD_IDENTITY}>
      {children}
    </MobileWalletProvider>
  );
}
