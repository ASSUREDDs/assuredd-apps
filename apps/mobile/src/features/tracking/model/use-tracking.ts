import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { leaveForeignDelivery, resumeTracking } from './tracking-controller';
import { syncTracking } from './track-sync';
import { currentVisit, getSnapshot, hasUnsent, subscribe, type TrackedVisit, visitsOf } from './tracking-state';

const RETRY_INTERVAL_MS = 20_000;

export function useCurrentDelivery(userId: string | null): { visit: TrackedVisit | null; unsentPoints: number } {
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

    return useMemo(() => {
        const current = currentVisit(state);
        const visit = current?.userId === userId ? current : null;
        const unsentPoints = visitsOf(state, userId).reduce((sum, v) => sum + v.points.length, 0);
        return { visit, unsentPoints };
    }, [state, userId]);
}

export function useTrackingSync(userId: string | null): void {
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const waiting = hasUnsent(visitsOf(state, userId));

    useEffect(() => {
        if (!userId) return;
        void leaveForeignDelivery(userId).then(resumeTracking).then(syncTracking);
    }, [userId]);

    useEffect(() => {
        if (!userId) return;

        const subscription = AppState.addEventListener('change', (next) => {
            if (next !== 'active') return;
            void resumeTracking();
            void syncTracking();
        });
        return () => subscription.remove();
    }, [userId]);

    useEffect(() => {
        if (!userId || !waiting) return;

        const interval = setInterval(() => void syncTracking(), RETRY_INTERVAL_MS);
        return () => clearInterval(interval);
    }, [userId, waiting]);
}
