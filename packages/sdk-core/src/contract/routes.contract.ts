import type { LngLat } from '@app/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { type Courier, ROUTE_FROM, ROUTE_TO } from './api';
import { blockRoute, readyPlan, sentValue, wallAround } from './fixtures';
import { api, exchangesOf, hasRoutes, openDevice, shifted } from './harness';

const WARSAW: LngLat = [21.01, 52.23];

let courier: Courier;

beforeAll(async () => {
    courier = await api.registerCourier();
});

describe('without a router', () => {
    it.skipIf(hasRoutes)('reports ROUTING_UNAVAILABLE', async () => {
        const { client } = openDevice(courier);
        await expect(client.routes.build({ from: ROUTE_FROM, to: ROUTE_TO })).rejects.toMatchObject({ status: 503, code: 'ROUTING_UNAVAILABLE' });
    });

    it('refuses a route that is too long', async () => {
        const { client } = openDevice(courier);
        await expect(client.routes.build({ from: ROUTE_FROM, to: WARSAW })).rejects.toMatchObject({ status: 422, code: 'ROUTE_TOO_LONG' });
    });
});

describe.skipIf(!hasRoutes)('with a router', () => {
    it('builds a walking route', async () => {
        const { client } = openDevice(courier);
        const plan = await client.routes.build({ from: ROUTE_FROM, to: ROUTE_TO, useEntrance: false });
        expect(plan.distanceM).toBeGreaterThan(200);
        expect(plan.durationS).toBeGreaterThan(60);
        expect(plan.geometry.coordinates.length).toBeGreaterThan(2);
        expect(plan.destination).toEqual({ point: ROUTE_TO, source: 'address', entranceId: null });
    });

    it('checks the route: a new obstacle, its removal, a new entrance', async () => {
        const { client } = openDevice(courier);
        const watcher = client.routes.watch({ from: () => ROUTE_FROM, to: ROUTE_TO });
        const plan = await readyPlan(watcher);
        await watcher.checkNow();
        expect(exchangesOf(/^POST \/routes\/check$/)).toHaveLength(1);
        expect(watcher.state.get()).toMatchObject({ plan, notice: null });

        const obstacle = await blockRoute(client, plan);
        await vi.waitFor(() => expect(watcher.state.get().notice).toMatchObject([{ type: 'obstacle_added', obstacle: { id: obstacle.id } }]));
        const detour = watcher.state.get().plan!;
        expect(detour.avoided.map(({ id }) => id)).toContain(obstacle.id);
        expect(detour.distanceM).toBeGreaterThanOrEqual(plan.distanceM);

        watcher.dismissNotice();
        await client.obstacles.remove(obstacle.id);
        await vi.waitFor(() => expect(watcher.state.get().notice).toEqual([{ type: 'obstacle_removed', obstacleId: obstacle.id }]));
        expect(watcher.state.get().plan!.version).toBe(plan.version);

        watcher.dismissNotice();
        const entrance = shifted(ROUTE_TO, 0.0001, 0);
        await client.entrances.create({ house: ROUTE_TO, entrance });
        await vi.waitFor(() => expect(watcher.state.get().notice).toEqual([{ type: 'destination_changed' }]));
        expect(watcher.state.get().plan!.destination).toMatchObject({ source: 'entrance', point: entrance });
        const [saved] = await client.entrances.near(ROUTE_TO);
        await client.entrances.remove(saved!.id);
    });

    it('names the obstacles that block every way', async () => {
        const { client } = openDevice(courier);
        const wall = sentValue(await client.obstacles.create(wallAround(ROUTE_TO, 60, 90)));

        await expect(client.routes.build({ from: ROUTE_FROM, to: ROUTE_TO, useEntrance: false })).rejects.toMatchObject({
            status: 422,
            code: 'ROUTE_BLOCKED',
            details: { obstacleIds: [wall.id] },
        });
        await client.obstacles.remove(wall.id);
    });

    it('reports ROUTE_NOT_FOUND outside the map area', async () => {
        const { client } = openDevice(courier);
        await expect(client.routes.build({ from: WARSAW, to: shifted(WARSAW, 0.001, 0) })).rejects.toMatchObject({ status: 404, code: 'ROUTE_NOT_FOUND' });
    });
});
