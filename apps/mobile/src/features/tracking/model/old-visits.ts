import { isTooOld } from '@/shared/lib/unsent-data';

import { stopLocationUpdates } from '../lib/location-updates';
import { getState, updateState } from './tracking-state';

export async function deleteOldVisits(): Promise<void> {
    const now = new Date();
    const { currentId } = await getState();
    const next = await updateState((state) => {
        const kept = Object.entries(state.visits).filter(([, visit]) => !isTooOld(visit.startedAt, now));
        if (kept.length === Object.keys(state.visits).length) return state;

        const visits = Object.fromEntries(kept);
        return { visits, currentId: state.currentId && state.currentId in visits ? state.currentId : null };
    });
    if (currentId && !next.currentId) await stopLocationUpdates();
}
