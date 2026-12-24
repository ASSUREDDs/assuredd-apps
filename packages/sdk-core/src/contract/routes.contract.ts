import type { LngLat, Obstacle } from '@app/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { AssureddClient, RouteWatcher } from '../index';
import { type Courier, ROUTE_FROM, ROUTE_TO } from './api';
import { api, exchangesOf, hasRoutes, openDevice, shifted } from './harness';

const WARSAW: LngLat = [21.01, 52.23];
const METERS_PER_DEGREE = 111_320;

let courier: Courier;

beforeAll(async () => {
    courier = await api.registerCourier();
});

async function block(client: AssureddClient, center: LngLat): Promise<Obstacle> {
    const created = await client.obstacles.create({ kind: 'closed_arch', shape: { type: 'circle', center, radiusM: 8 } });
    if (created.status !== 'sent') throw new Error('The obstacle was queued instead of sent');
    return created.value;
}

async function ready(watcher: RouteWatcher) {
    await vi.waitFor(() => expect(watcher.state.get().status).toBe('ready'), { timeout: 15_000 });
    return watcher.state.get().plan!;
}

function ringAround([lng, lat]: LngLat, innerM: number, outerM: number): LngLat[] {
    const gap = 0.002;
    const arc = (radiusM: number) =>
        Array.from({ length: 30 }, (_, index): LngLat => {
            const angle = gap + ((2 * Math.PI - 2 * gap) * index) / 29;
            const north = (radiusM * Math.sin(angle)) / METERS_PER_DEGREE;
            const east = (radiusM * Math.cos(angle)) / (METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180));
            return [lng + east, lat + north];
        });
    const outline = [...arc(outerM), ...arc(innerM).reverse()];
    return [...outline, outline[0]!];
}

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
        const plan = await ready(watcher);
        await watcher.checkNow();
        expect(exchangesOf(/^POST \/routes\/check$/)).toHaveLength(1);
        expect(watcher.state.get()).toMatchObject({ plan, notice: null });

        const line = plan.geometry.coordinates;
        const obstacle = await block(client, line[Math.floor(line.length / 2)]!);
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
        const polygon = { type: 'Polygon' as const, coordinates: [ringAround(ROUTE_TO, 60, 90)] };
        const wall = await client.obstacles.create({ kind: 'closed_arch', shape: { type: 'polygon', polygon } });
        if (wall.status !== 'sent') throw new Error('The obstacle was queued instead of sent');

        await expect(client.routes.build({ from: ROUTE_FROM, to: ROUTE_TO, useEntrance: false })).rejects.toMatchObject({
            status: 422,
            code: 'ROUTE_BLOCKED',
            details: { obstacleIds: [wall.value.id] },
        });
        await client.obstacles.remove(wall.value.id);
    });

    it('reports ROUTE_NOT_FOUND outside the map area', async () => {
        const { client } = openDevice(courier);
        await expect(client.routes.build({ from: WARSAW, to: shifted(WARSAW, 0.001, 0) })).rejects.toMatchObject({ status: 404, code: 'ROUTE_NOT_FOUND' });
    });
});
