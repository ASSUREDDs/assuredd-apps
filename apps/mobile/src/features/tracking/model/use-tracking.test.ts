import { MAX_DELIVERY_AGE_MS } from '@app/contracts';
import { startLocationUpdatesAsync, hasStartedLocationUpdatesAsync } from 'expo-location';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore, useSessionUserId } from '@/entities/session/session.store';
import { OTHER_USER, rejectSession, signIn, USER } from '@/entities/session/testing/session';
import { mockFetch, offline } from '@/shared/testing/network';
import { advance, renderHook } from '@/shared/testing/render';

import { TRACKING_TASK } from '../lib/location-updates';
import { cancelDelivery, markDoorReached } from './tracking-controller';
import { processLocations } from './tracking-processor';
import { currentVisit, getState, type TrackedVisit, updateState } from './tracking-state';
import { useCurrentDelivery, useTrackingSync } from './use-tracking';

const STARTED_AT = new Date('2026-01-01T10:00:00.000Z');
const WALK = { latitude: 49.84, longitude: 24.03, accuracy: 5 };

const VISIT: TrackedVisit = {
    visitId: '6f1c1f0e-7f0a-4b52-9d3e-0c5a1c1b7a11',
    userId: USER.id,
    destination: [24.03, 49.84],
    label: null,
    startedAt: STARTED_AT.toISOString(),
    status: 'active',
    startSent: true,
    enteredAt: STARTED_AT.toISOString(),
    doorAt: null,
    lastRecordedAt: null,
    events: [],
    points: [],
};

function useDelivery() {
    const userId = useSessionUserId();
    useTrackingSync(userId);
    return useCurrentDelivery(userId);
}

async function openApp() {
    const hook = await renderHook(useDelivery);
    await advance(100);
    return hook;
}

const walk = (seconds: number) => {
    const now = new Date(STARTED_AT.getTime() + seconds * 1_000);
    return processLocations([{ ...WALK, timestamp: now.getTime() }], now);
};
const readVisit = async () => (await getState()).visits[VISIT.visitId];

beforeEach(async () => {
    vi.useFakeTimers({ now: STARTED_AT });
    await signIn();
    await updateState(() => ({ visits: { [VISIT.visitId]: VISIT }, currentId: VISIT.visitId }));
    await startLocationUpdatesAsync(TRACKING_TASK);
});

describe('delivery in progress when the session ends', () => {
    it('is recorded on, and the same courier continues it after signing in', async () => {
        const delivery = await openApp();
        mockFetch(rejectSession);
        await walk(10);
        expect(useSessionStore.getState().status).toBe('unauthenticated');
        await walk(20);
        await advance(100);
        expect(delivery.current).toEqual({ visit: null, unsentPoints: 0 });

        mockFetch(offline);
        await signIn();
        await advance(100);
        expect(delivery.current).toMatchObject({ visit: { status: 'active' }, unsentPoints: 2 });
        expect(await hasStartedLocationUpdatesAsync(TRACKING_TASK)).toBe(true);
    });

    it('ends when another courier signs in, and its data waits for its owner', async () => {
        const delivery = await openApp();
        mockFetch(rejectSession);
        await walk(10);

        const fetch = mockFetch(offline);
        await signIn(OTHER_USER);
        await advance(100);
        await walk(30);

        expect(delivery.current).toEqual({ visit: null, unsentPoints: 0 });
        expect(currentVisit(await getState())).toBeNull();
        expect(await hasStartedLocationUpdatesAsync(TRACKING_TASK)).toBe(false);
        expect(await readVisit()).toMatchObject({ status: 'cancelled', events: [{ type: 'cancelled' }], points: [expect.anything()] });
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('finishing a delivery', () => {
    it.each([
        ['reaching the door within 12 hours completes it', markDoorReached, 0, 'completed', 'reached_door'],
        ['reaching the door later cancels it', markDoorReached, 1, 'cancelled', 'cancelled'],
        ['cancelling cancels it', cancelDelivery, 0, 'cancelled', 'cancelled'],
    ])('%s', async (_, finish, extraMs, status, type) => {
        mockFetch(offline);
        const now = new Date(STARTED_AT.getTime() + MAX_DELIVERY_AGE_MS + extraMs);
        vi.setSystemTime(now);
        await finish();

        const at = now.toISOString();
        expect(await readVisit()).toMatchObject({ status, doorAt: status === 'completed' ? at : null, events: [{ type, at }] });
    });
});

it('takes the arrival from the first location after the start, not from an old one', async () => {
    mockFetch(offline);
    await updateState((state) => ({ ...state, visits: { [VISIT.visitId]: { ...VISIT, enteredAt: null } } }));
    const locationAt = (seconds: number) => ({ ...WALK, timestamp: STARTED_AT.getTime() + seconds * 1_000 });
    await processLocations([locationAt(-600), locationAt(-1)]);
    expect(await readVisit()).toMatchObject({ enteredAt: null, events: [], points: [] });

    await processLocations([locationAt(-1), locationAt(0), locationAt(5)]);
    const at = STARTED_AT.toISOString();
    const { enteredAt, events, points } = await readVisit();
    expect({ enteredAt, events }).toEqual({ enteredAt: at, events: [{ type: 'arrived_at_house', at }] });
    expect(points.map((point) => point.at)).toEqual([at, new Date(STARTED_AT.getTime() + 5_000).toISOString()]);
});
