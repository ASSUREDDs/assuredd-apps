import type { CreateObstacleRequest, LngLat, Obstacle, RoutePlan } from '@app/contracts';
import { expect, vi } from 'vitest';

import type { AssureddClient, Delivery, LocationSample, RouteWatcher, SearchArea, StartDeliveryResult, WriteResult } from '../index';
import { createFakeClock, type FakeClock } from '../testing';
import type { Courier } from './api';
import { type Device, type DeviceOptions, openDevice, randomPlace } from './harness';

interface RoundOptions extends Pick<DeviceOptions, 'randomUUID'> {
    startedAgoMs?: number;
}

export interface Round extends Device {
    clock: FakeClock;
    destination: LngLat;
    walk(count: number): LocationSample[];
}

const ROUND_STARTED_AGO_MS = 20 * 60_000;
const METERS_PER_DEGREE = 111_320;

export function openRound(courier: Courier, { startedAgoMs = ROUND_STARTED_AGO_MS, ...options }: RoundOptions = {}): Round {
    const clock = createFakeClock(Date.now() - startedAgoMs);
    const destination = randomPlace();
    const walk = (count: number): LocationSample[] =>
        Array.from({ length: count }, (_, index) => {
            clock.advance(1_000);
            const [longitude, latitude]: LngLat = [destination[0], destination[1] + 0.001 - index * 0.000001];
            return { longitude, latitude, accuracyM: 8, recordedAt: clock.now().toISOString() };
        });
    return { ...openDevice(courier, { ...options, clock: clock.now }), clock, destination, walk };
}

export function startedDelivery(result: StartDeliveryResult): Delivery {
    if (result.status !== 'started') throw new Error(`The delivery did not start: ${result.status}`);
    return result.delivery;
}

export function sentValue<T>(result: WriteResult<T>): T {
    if (result.status !== 'sent') throw new Error('The write was queued instead of sent');
    return result.value;
}

export function circle(center: LngLat, overrides: Partial<CreateObstacleRequest> = {}): CreateObstacleRequest {
    return { kind: 'closed_arch', shape: { type: 'circle', center, radiusM: 15 }, ...overrides };
}

export function polygon(ring: LngLat[]): CreateObstacleRequest {
    return { kind: 'closed_arch', shape: { type: 'polygon', polygon: { type: 'Polygon', coordinates: [ring] } } };
}

export function wallAround([lng, lat]: LngLat, innerM: number, outerM: number): CreateObstacleRequest {
    const gap = 0.002;
    const arc = (radiusM: number) =>
        Array.from({ length: 30 }, (_, index): LngLat => {
            const angle = gap + ((2 * Math.PI - 2 * gap) * index) / 29;
            const north = (radiusM * Math.sin(angle)) / METERS_PER_DEGREE;
            const east = (radiusM * Math.cos(angle)) / (METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180));
            return [lng + east, lat + north];
        });
    const outline = [...arc(outerM), ...arc(innerM).reverse()];
    return polygon([...outline, outline[0]!]);
}

export function around(center: LngLat): SearchArea {
    return { type: 'radius', center, radiusM: 100 };
}

export async function blockRoute(client: AssureddClient, { geometry }: RoutePlan): Promise<Obstacle> {
    const center = geometry.coordinates[Math.floor(geometry.coordinates.length / 2)]!;
    return sentValue(await client.obstacles.create(circle(center, { shape: { type: 'circle', center, radiusM: 8 } })));
}

export async function readyPlan(watcher: RouteWatcher): Promise<RoutePlan> {
    await vi.waitFor(() => expect(watcher.state.get().status).toBe('ready'), { timeout: 15_000 });
    return watcher.state.get().plan!;
}
