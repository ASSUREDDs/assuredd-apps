import type { LngLat } from '@app/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { LocationSample } from '../index';
import { createFakeClock } from '../testing';
import type { Courier } from './api';
import { api, exchangesOf, openDevice, randomPlace, readVisit, wire } from './harness';

const MINUTE_MS = 60_000;

let courier: Courier;
let stranger: Courier;

beforeAll(async () => {
    [courier, stranger] = await Promise.all([api.registerCourier(), api.registerCourier()]);
});

function openRound(owner: Courier = courier, randomUUID?: () => string) {
    const clock = createFakeClock(Date.now() - 20 * MINUTE_MS);
    const destination = randomPlace();
    const walk = (count: number): LocationSample[] =>
        Array.from({ length: count }, (_, index) => {
            clock.advance(1_000);
            const [longitude, latitude]: LngLat = [destination[0], destination[1] + 0.001 - index * 0.000001];
            return { longitude, latitude, accuracyM: 8, recordedAt: clock.now().toISOString() };
        });
    return { ...openDevice(owner, { clock: clock.now, randomUUID }), clock, destination, walk };
}

describe('a delivery', () => {
    it('made offline reaches the server whole: 450 points, a lost answer, no duplicates', async () => {
        const { client, destination, goOffline, goOnline, walk } = openRound();
        goOffline();
        const started = await client.deliveries.start({ destination, label: 'Order 42' });
        if (started.status !== 'started') throw new Error(`The delivery did not start: ${started.status}`);
        for (let batch = 0; batch < 9; batch++) await client.deliveries.processLocations(walk(50));
        await client.deliveries.markDoorReached();
        expect(client.sync.status.get()).toMatchObject({ pendingDeliveryEvents: 3, pendingTrackPoints: 450 });

        wire.loseAnswerOf = /^POST \/visits\/.+\/points$/;
        goOnline();
        await vi.waitFor(async () => {
            await client.sync.flush();
            expect(client.sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, pendingTrackPoints: 0, lastError: null });
        });
        const batches = exchangesOf(/\/points$/);
        expect(batches.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
        expect(new Set(batches.map(({ key }) => key)).size).toBe(3);

        const { arrivedAt, doorAt, finishedAt, startedAt } = client.deliveries.current.get()!;
        expect(await readVisit(courier, started.delivery.id)).toEqual({
            id: started.delivery.id,
            destination,
            label: 'Order 42',
            status: 'completed',
            pointCount: 450,
            startedAt,
            arrivedAt,
            doorAt,
            finishedAt,
        });
        expect(arrivedAt).not.toBeNull();
        expect(doorAt).not.toBeNull();
    });

    it('is not changed by a start and an event that arrive twice', async () => {
        const { client, clock, destination } = openRound();
        wire.loseAnswerOf = /^POST \/visits$/;
        const started = await client.deliveries.start({ destination });
        if (started.status !== 'started') throw new Error(`The delivery did not start: ${started.status}`);
        await client.sync.flush();
        clock.advance(MINUTE_MS);

        wire.loseAnswerOf = /\/events$/;
        await client.deliveries.cancel();
        await client.sync.flush();
        await client.sync.flush();

        expect(exchangesOf(/^POST \/visits$/)).toHaveLength(2);
        expect(exchangesOf(/\/events$/)).toHaveLength(2);
        expect(client.sync.status.get().pendingDeliveryEvents).toBe(0);
        expect(await readVisit(courier, started.delivery.id)).toMatchObject({
            status: 'cancelled',
            doorAt: null,
            finishedAt: client.deliveries.current.get()!.finishedAt,
        });
    });

    it('is dropped when its id belongs to another courier', async () => {
        const id = crypto.randomUUID();
        const first = openRound(courier, () => id);
        await first.client.deliveries.start({ destination: first.destination });
        await first.client.sync.flush();

        const second = openRound(stranger, () => id);
        await second.client.deliveries.start({ destination: second.destination });
        await second.client.sync.flush();

        expect(second.client.deliveries.current.get()).toBeNull();
        expect(second.client.sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, lastError: { code: 'VISIT_ID_TAKEN', status: 409 } });
        expect(await readVisit(courier, id)).toMatchObject({ status: 'active', destination: first.destination });
        await expect(readVisit(stranger, id)).rejects.toThrow('VISIT_NOT_FOUND');
    });
});
