import { beforeAll, describe, expect, it } from 'vitest';

import type { Courier } from './api';
import { api, exchangesOf, openDevice, randomPlace, wire } from './harness';

let courier: Courier;

beforeAll(async () => {
    courier = await api.registerCourier();
});

describe('authorization', () => {
    it('refreshes a rejected token once and repeats the request', async () => {
        const auth = { ...courier.auth, accessToken: 'expired', getAccessToken: async () => 'expired' };
        const { client } = openDevice({ ...courier, auth });

        expect(await client.entrances.near(randomPlace())).toEqual([]);

        expect(wire.exchanges.map(({ status }) => status)).toEqual([401, 200]);
    });

    it('reports UNAUTHORIZED when the token cannot be refreshed, and keeps the write', async () => {
        const auth = { ...courier.auth, getAccessToken: async () => 'expired', refreshAccessToken: async () => null };
        const { client } = openDevice({ ...courier, auth });

        await expect(client.entrances.near(randomPlace())).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
        const place = randomPlace();
        expect(await client.entrances.create({ house: place, entrance: place })).toMatchObject({ status: 'queued' });
        expect(client.sync.status.get()).toMatchObject({ pendingWrites: 1, lastError: null });
    });
});

describe('refused requests', () => {
    it('names the fields that break the contract', async () => {
        const { client } = openDevice(courier);
        const shape = { type: 'circle' as const, center: randomPlace(), radiusM: 100_000 };

        await expect(client.obstacles.create({ kind: 'closed_arch', shape })).rejects.toMatchObject({
            status: 400,
            code: 'VALIDATION_FAILED',
            issues: [{ path: ['shape', 'radiusM'] }],
        });
        expect(client.sync.status.get().pendingWrites).toBe(0);
    });

    it('refuses a shape the database does not accept', async () => {
        const { client } = openDevice(courier);
        const [lng, lat] = randomPlace();
        const crossed = [[lng, lat], [lng + 0.001, lat + 0.001], [lng + 0.001, lat], [lng, lat + 0.001], [lng, lat]] as [number, number][];
        const shape = { type: 'polygon' as const, polygon: { type: 'Polygon' as const, coordinates: [crossed] } };

        await expect(client.obstacles.create({ kind: 'closed_arch', shape })).rejects.toMatchObject({
            status: 422,
            code: 'INVALID_OBSTACLE_GEOMETRY',
        });
    });

    it('refuses the same key for a different write', async () => {
        const uuid = crypto.randomUUID();
        const first = openDevice(courier, { randomUUID: () => uuid });
        const place = randomPlace();
        await first.client.entrances.create({ house: place, entrance: place });

        const second = openDevice(courier, { randomUUID: () => uuid });
        const other = randomPlace();
        await expect(second.client.entrances.create({ house: other, entrance: other })).rejects.toMatchObject({
            status: 422,
            code: 'IDEMPOTENCY_KEY_REUSED',
        });
        expect(exchangesOf(/^POST \/entrances$/).map(({ key }) => key)).toEqual([uuid, uuid]);
    });
});
