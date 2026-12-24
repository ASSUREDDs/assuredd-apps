import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { resumeTracking } from './tracking-controller';
import { syncTracking } from './track-sync';
import { currentVisit, getSnapshot, hasUnsent, subscribe, type TrackedVisit } from './tracking-state';

const RETRY_INTERVAL_MS = 20_000;

export function useCurrentDelivery(): { visit: TrackedVisit | null; unsentPoints: number } {
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

    return useMemo(() => {
        const visit = currentVisit(state);
        const unsentPoints = Object.values(state.visits).reduce((sum, v) => sum + v.points.length, 0);
        return { visit, unsentPoints };
    }, [state]);
}

export function useTrackingSync(enabled: boolean): void {
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const waiting = hasUnsent(state);

    useEffect(() => {
        if (!enabled) return;
        void resumeTracking();
        void syncTracking();
    }, [enabled]);

    useEffect(() => {
        if (!enabled) return;

        const subscription = AppState.addEventListener('change', (next) => {
            if (next !== 'active') return;
            void resumeTracking();
            void syncTracking();
        });
        return () => subscription.remove();
    }, [enabled]);

    useEffect(() => {
        if (!enabled || !waiting) return;

        const interval = setInterval(() => void syncTracking(), RETRY_INTERVAL_MS);
        return () => clearInterval(interval);
    }, [enabled, waiting]);
}
