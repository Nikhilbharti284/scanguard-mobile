import { Slot } from 'expo-router';
import { AppProviders } from '@/features/core/data-access/app-providers';

export default function RootLayout() {
  return (
    <AppProviders>
      <Slot />
    </AppProviders>
  );
}
