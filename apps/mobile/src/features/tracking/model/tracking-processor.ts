import { TRACK_RADIUS_M } from '@app/contracts';

import { isForgotten, type RawLocation, selectRecordable } from '../lib/tracking-logic';
import { startLocationUpdates, stopLocationUpdates } from '../lib/location-updates';
import { syncTracking } from './track-sync';
import { currentVisit, getState, updateVisit } from './tracking-state';

const SYNC_BUDGET_MS = 10_000;

export async function processLocations(locations: RawLocation[], now: Date = new Date()): Promise<void> {
    const state = await getState();
    const visit = currentVisit(state);

    if (!visit || visit.status !== 'active') {
        await stopLocationUpdates();
        return;
    }

    if (isForgotten(visit.startedAt, now)) {
        await updateVisit(visit.visitId, (v) => ({
            ...v,
            status: 'cancelled',
            events: [...v.events, { type: 'cancelled', at: now.toISOString() }],
        }));
        await stopLocationUpdates();
        await syncTracking();
        return;
    }

    const recordable = selectRecordable(locations, visit.destination, TRACK_RADIUS_M, visit.lastRecordedAt);
    if (recordable.length === 0) return;

    const firstEntry = visit.enteredAt === null;
    await updateVisit(visit.visitId, (v) => ({
        ...v,
        points: [...v.points, ...recordable],
        lastRecordedAt: recordable[recordable.length - 1].at,
        enteredAt: v.enteredAt ?? recordable[0].at,
        events: v.enteredAt ? v.events : [...v.events, { type: 'arrived_at_house', at: recordable[0].at }],
    }));

    if (firstEntry) await startLocationUpdates('near').catch(() => undefined);

    await Promise.race([syncTracking(), new Promise<void>((resolve) => setTimeout(resolve, SYNC_BUDGET_MS))]);
}
