import { MAX_DELIVERY_AGE_MS } from '@app/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { Courier } from './api';
import { openRound, startedDelivery } from './fixtures';
import { api, exchangesOf, readVisit, wire } from './harness';

const MINUTE_MS = 60_000;

let courier: Courier;
let stranger: Courier;

beforeAll(async () => {
    [courier, stranger] = await Promise.all([api.registerCourier(), api.registerCourier()]);
});

describe('a delivery', () => {
    it('made offline reaches the server whole: 450 points, a lost answer, no duplicates', async () => {
        const { client, destination, goOffline, goOnline, walk } = openRound(courier);
        goOffline();
        const started = startedDelivery(await client.deliveries.start({ destination, label: 'Order 42' }));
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
        expect(await readVisit(courier, started.id)).toEqual({
            id: started.id,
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
        const { client, clock, destination } = openRound(courier);
        wire.loseAnswerOf = /^POST \/visits$/;
        const started = startedDelivery(await client.deliveries.start({ destination }));
        await client.sync.flush();
        clock.advance(MINUTE_MS);

        wire.loseAnswerOf = /\/events$/;
        await client.deliveries.cancel();
        await client.sync.flush();
        await client.sync.flush();

        expect(exchangesOf(/^POST \/visits$/)).toHaveLength(2);
        expect(exchangesOf(/\/events$/)).toHaveLength(2);
        expect(client.sync.status.get().pendingDeliveryEvents).toBe(0);
        expect(await readVisit(courier, started.id)).toMatchObject({
            status: 'cancelled',
            doorAt: null,
            finishedAt: client.deliveries.current.get()!.finishedAt,
        });
    });

    it('forgotten for more than 12 hours has no finish time on the server', async () => {
        const { client, clock, destination } = openRound(courier, { startedAgoMs: 2 * MAX_DELIVERY_AGE_MS });
        const started = startedDelivery(await client.deliveries.start({ destination }));
        await client.sync.flush();
        clock.advance(MAX_DELIVERY_AGE_MS + MINUTE_MS);

        await client.deliveries.markDoorReached();
        await client.sync.flush();

        expect(client.sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, lastError: null });
        expect(client.deliveries.current.get()).toMatchObject({ status: 'cancelled', finishedAt: expect.any(String) });
        expect(await readVisit(courier, started.id)).toMatchObject({ status: 'cancelled', doorAt: null, finishedAt: null });
    });

    it('made on a phone whose clock is two hours ahead is completed without the wrong times', async () => {
        const { client, destination, walk } = openRound(courier, { startedAgoMs: -120 * MINUTE_MS });
        const started = startedDelivery(await client.deliveries.start({ destination }));
        await client.deliveries.processLocations(walk(3));
        await client.deliveries.markDoorReached();
        await client.sync.flush();

        expect(client.sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, pendingTrackPoints: 0, lastError: null });
        const visit = await readVisit(courier, started.id);
        expect(visit).toMatchObject({ status: 'completed', arrivedAt: null, doorAt: null, finishedAt: null, pointCount: 0 });
        expect(Math.abs(Date.parse(visit.startedAt) - Date.now())).toBeLessThan(MINUTE_MS);
    });

    it('is dropped when its id belongs to another courier', async () => {
        const id = crypto.randomUUID();
        const first = openRound(courier, { randomUUID: () => id });
        await first.client.deliveries.start({ destination: first.destination });
        await first.client.sync.flush();

        const second = openRound(stranger, { randomUUID: () => id });
        await second.client.deliveries.start({ destination: second.destination });
        await second.client.sync.flush();

        expect(second.client.deliveries.current.get()).toBeNull();
        expect(second.client.sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, lastError: { code: 'VISIT_ID_TAKEN', status: 409 } });
        expect(await readVisit(courier, id)).toMatchObject({ status: 'active', destination: first.destination });
        await expect(readVisit(stranger, id)).rejects.toThrow('VISIT_NOT_FOUND');
    });
});
