import { Accuracy, type LocationObject } from 'expo-location';
import { beforeEach, expect, it, vi } from 'vitest';

import { signIn, USER } from '@/entities/session/testing/session';
import { fileStorage } from '@/shared/lib/file-storage';
import { setCurrentPosition } from '@/shared/testing/expo-location';
import { mockFetch, offline } from '@/shared/testing/network';

import { cancelDelivery, startDelivery } from './tracking-controller';
import { processLocations } from './tracking-processor';
import { currentVisit, getState, updateState } from './tracking-state';

vi.mock('../lib/background-task', () => ({ isTrackingSupported: true }));

const NOW = new Date('2026-01-01T10:00:00.000Z');
const HOUSE = { latitude: 49.84, longitude: 24.03, accuracy: 10 };

const after = (ms: number) => new Date(NOW.getTime() + ms);
const locationAt = (ms: number) => ({ ...HOUSE, timestamp: after(ms).getTime() });
const positionAt = (ms: number): LocationObject => ({
    coords: { ...HOUSE, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
    timestamp: after(ms).getTime(),
});
const start = () => startDelivery({ userId: USER.id, destination: [HOUSE.longitude, HOUSE.latitude], label: null });
const settle = () => vi.advanceTimersByTimeAsync(100);
const readVisit = async () => currentVisit(await getState());

beforeEach(async () => {
    vi.useFakeTimers({ now: NOW });
    setCurrentPosition();
    mockFetch(offline);
    await signIn();
    await updateState(() => ({ visits: {}, currentId: null }));
});

it('takes the arrival from a fresh location when the courier starts at the house and does not move', async () => {
    const readPosition = vi.fn(async () => positionAt(2_000));
    setCurrentPosition(readPosition);
    expect(await start()).toEqual({ ok: true, backgroundGranted: true });
    await processLocations([locationAt(-10_000)]);
    await settle();

    const at = after(2_000).toISOString();
    expect(await readVisit()).toMatchObject({ enteredAt: at, events: [{ type: 'arrived_at_house', at }], points: [{ at }] });
    expect(readPosition).toHaveBeenCalledExactlyOnceWith({ accuracy: Accuracy.High, timeInterval: 0 });
});

it('starts the delivery when there is no fresh location, and does not wait for it', async () => {
    expect(await start()).toMatchObject({ ok: true });
    await settle();
    expect(await readVisit()).toMatchObject({ status: 'active', enteredAt: null, points: [] });

    await updateState(() => ({ visits: {}, currentId: null }));
    setCurrentPosition(() => new Promise(() => undefined));
    expect(await start()).toMatchObject({ ok: true });
});

it('records locations that come at the same time once and in order', async () => {
    await start();
    await settle();
    await Promise.all([
        processLocations([locationAt(2_000)]),
        processLocations([locationAt(1_000), locationAt(2_000), locationAt(3_000)]),
    ]);

    const visit = await readVisit();
    expect(visit?.points.map(({ at }) => at)).toEqual([after(2_000), after(3_000)].map((at) => at.toISOString()));
    expect(visit?.events).toEqual([{ type: 'arrived_at_house', at: after(2_000).toISOString() }]);
});

it('records nothing when the delivery is cancelled at the same moment', async () => {
    await start();
    await settle();
    await Promise.all([cancelDelivery(), processLocations([locationAt(1_000)])]);
    expect(await readVisit()).toMatchObject({ status: 'cancelled', points: [], events: [{ type: 'cancelled' }] });
});

it('does not write the state for a location outside the zone', async () => {
    await start();
    await settle();
    const setItem = vi.spyOn(fileStorage, 'setItem');
    await processLocations([{ ...locationAt(1_000), latitude: 50 }]);
    expect(setItem).not.toHaveBeenCalled();
});
