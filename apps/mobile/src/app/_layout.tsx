import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { deleteOldActions } from '@/entities/obstacle/model/offline-queue.store';
import { bootstrapSession } from '@/entities/session/bootstrap';
import '@/features/tracking/lib/background-task';
import { deleteOldVisits } from '@/features/tracking/model/old-visits';
import '@/shared/i18n';
import { onReturnToApp } from '@/shared/lib/on-return-to-app';

const queryClient = new QueryClient();

function deleteOldUnsentData(): void {
    void deleteOldVisits();
    deleteOldActions();
}

export default function RootLayout() {
    useEffect(() => {
        deleteOldUnsentData();
        void bootstrapSession();
        return onReturnToApp(deleteOldUnsentData);
    }, []);

    return (
        <QueryClientProvider client={queryClient}>
            <SafeAreaProvider>
                <Stack screenOptions={{ headerShown: false }} />
            </SafeAreaProvider>
        </QueryClientProvider>
    );
}
