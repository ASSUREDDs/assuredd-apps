import * as Location from 'expo-location';

import { randomUuid } from '@/shared/lib/uuid';
import type { LngLat } from '@/shared/lib/geo';

import { isTrackingSupported } from '../lib/background-task';
import { areLocationUpdatesRunning, startLocationUpdates, stopLocationUpdates } from '../lib/location-updates';
import { isForgotten } from '../lib/tracking-logic';
import { syncTracking } from './track-sync';
import { recordCurrentLocation } from './tracking-processor';
import { currentVisit, getState, updateState, updateVisit } from './tracking-state';

export interface StartDeliveryInput {
    userId: string;
    destination: LngLat;
    label: string | null;
}

export type StartDeliveryResult =
    | { ok: true; backgroundGranted: boolean }
    | { ok: false; reason: 'already_active' | 'location_denied' | 'unsupported' | 'failed' };

export async function startDelivery(input: StartDeliveryInput): Promise<StartDeliveryResult> {
    if (!isTrackingSupported) return { ok: false, reason: 'unsupported' };

    const state = await getState();
    if (currentVisit(state)?.status === 'active') return { ok: false, reason: 'already_active' };

    try {
        const foreground = await Location.requestForegroundPermissionsAsync();
        if (!foreground.granted) return { ok: false, reason: 'location_denied' };

        const background = await Location.requestBackgroundPermissionsAsync().catch(() => ({ granted: false }));

        const visitId = randomUuid();
        await updateState((current) => ({
            currentId: visitId,
            visits: {
                ...current.visits,
                [visitId]: {
                    visitId,
                    userId: input.userId,
                    destination: input.destination,
                    label: input.label,
                    startedAt: new Date().toISOString(),
                    status: 'active',
                    startSent: false,
                    enteredAt: null,
                    doorAt: null,
                    lastRecordedAt: null,
                    events: [],
                    points: [],
                },
            },
        }));

        await startLocationUpdates('approach');
        void recordCurrentLocation();
        void syncTracking();
        return { ok: true, backgroundGranted: background.granted };
    } catch {
        return { ok: false, reason: 'failed' };
    }
}

async function finish(requested: 'completed' | 'cancelled'): Promise<void> {
    const visit = currentVisit(await getState());
    if (!visit || visit.status !== 'active') return;

    const now = new Date();
    const at = now.toISOString();
    const status = isForgotten(visit.startedAt, now) ? 'cancelled' : requested;
    await updateVisit(visit.visitId, (v) => ({
        ...v,
        status,
        doorAt: status === 'completed' ? at : v.doorAt,
        events: [...v.events, { type: status === 'completed' ? 'reached_door' : 'cancelled', at }],
    }));

    await stopLocationUpdates();
    void syncTracking();
}

export const markDoorReached = (): Promise<void> => finish('completed');

export const cancelDelivery = (): Promise<void> => finish('cancelled');

export async function dismissDelivery(): Promise<void> {
    await updateState((state) => (state.currentId ? { ...state, currentId: null } : state));
    void syncTracking();
}

export async function leaveForeignDelivery(userId: string): Promise<void> {
    const visit = currentVisit(await getState());
    if (!visit || visit.userId === userId) return;

    await cancelDelivery();
    await dismissDelivery();
}

export async function resumeTracking(): Promise<void> {
    if (!isTrackingSupported) return;

    const visit = currentVisit(await getState());
    if (!visit || visit.status !== 'active') return;

    try {
        if (!(await areLocationUpdatesRunning())) await startLocationUpdates(visit.enteredAt ? 'near' : 'approach');
    } catch {
        return;
    }
}
