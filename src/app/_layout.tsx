import { View } from 'react-native';
import { Slot } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProviders } from '@/features/core/data-access/app-providers';

export default function RootLayout() {
  return (
    <SafeAreaProvider style={{ flex: 1, backgroundColor: '#0B1020' }}>
      <AppProviders>
        <View style={{ flex: 1, backgroundColor: '#0B1020' }}>
          <Slot />
        </View>
      </AppProviders>
    </SafeAreaProvider>
  );
}
