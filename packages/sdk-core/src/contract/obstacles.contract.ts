import type { CreateObstacleRequest, LngLat, Obstacle } from '@app/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { WriteResult } from '../index';
import type { Courier } from './api';
import { api, exchangesOf, openDevice, randomPlace, shifted, wire } from './harness';

let author: Courier;
let neighbour: Courier;

const circle = (center: LngLat, overrides: Partial<CreateObstacleRequest> = {}): CreateObstacleRequest => ({
    kind: 'closed_arch',
    shape: { type: 'circle', center, radiusM: 15 },
    ...overrides,
});
const around = (center: LngLat) => ({ type: 'radius' as const, center, radiusM: 100 });

function valueOf<T>(result: WriteResult<T>): T {
    if (result.status !== 'sent') throw new Error('The write was queued instead of sent');
    return result.value;
}

beforeAll(async () => {
    [author, neighbour] = await Promise.all([api.registerCourier(), api.registerCourier()]);
});

describe('online', () => {
    it('creates, finds, votes and removes', async () => {
        const place = randomPlace();
        const { client } = openDevice(author);
        const other = openDevice(neighbour).client;

        const obstacle = valueOf(await client.obstacles.create(circle(place, { comment: 'Locked gate' })));
        expect(obstacle).toMatchObject({ status: 'active', center: place, radiusM: 15, comment: 'Locked gate', createdBy: author.id });
        expect(await other.obstacles.search(around(place))).toEqual([obstacle]);

        const voted = valueOf(await other.obstacles.vote(obstacle.id, 'still_relevant'));
        expect(voted).toMatchObject({ confirmations: { stillRelevant: 1, noLongerRelevant: 0 }, myVote: 'still_relevant' });
        await expect(other.obstacles.remove(obstacle.id)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

        expect(await client.obstacles.remove(obstacle.id)).toMatchObject({ status: 'sent' });
        expect(await client.obstacles.search(around(place))).toEqual([]);
        expect(await other.obstacles.search(around(place))).toEqual([]);
        await expect(other.obstacles.vote(obstacle.id, 'still_relevant')).rejects.toMatchObject({ status: 404, code: 'OBSTACLE_NOT_FOUND' });
        expect(await client.obstacles.remove(obstacle.id)).toMatchObject({ status: 'sent' });
    });

    it('finds a polygon by box and by kind, and gives an incident an end', async () => {
        const place = randomPlace();
        const [lng, lat] = place;
        const { client } = openDevice(author);
        const ring: LngLat[] = [place, shifted(place, 0.0004, 0), shifted(place, 0.0004, 0.0004), place];
        const polygon = valueOf(
            await client.obstacles.create({ kind: 'closed_arch', shape: { type: 'polygon', polygon: { type: 'Polygon', coordinates: [ring] } } }),
        );
        const incident = valueOf(await client.obstacles.create(circle(place, { kind: 'incident' })));
        expect(polygon).toMatchObject({ radiusM: null, expiresAt: null, geometry: { type: 'Polygon', coordinates: [ring] } });
        expect(Date.parse(incident.expiresAt!)).toBeGreaterThan(Date.now());

        const box = { type: 'bbox' as const, west: lng - 0.001, south: lat - 0.001, east: lng + 0.001, north: lat + 0.001 };
        const idsOf = (list: Obstacle[]) => list.map(({ id }) => id).sort();
        expect(idsOf(await client.obstacles.search(box))).toEqual([polygon.id, incident.id].sort());
        expect(idsOf(await client.obstacles.search(box, { kinds: ['incident'] }))).toEqual([incident.id]);
    });
});

describe('offline', () => {
    it('keeps writes made offline and sends them in order when the network returns', async () => {
        const [first, second] = [randomPlace(), randomPlace()];
        const { client, goOffline, goOnline } = openDevice(author);
        const seenByMe = valueOf(await client.obstacles.create(circle(second)));

        goOffline();
        const kept = await client.obstacles.create(circle(first, { comment: 'Made offline' }));
        if (kept.status !== 'queued') throw new Error('The write was sent without network');
        expect(await client.obstacles.vote(kept.localId, 'still_relevant')).toMatchObject({ status: 'queued' });
        expect(await client.obstacles.remove(seenByMe.id)).toMatchObject({ status: 'queued' });
        expect(client.obstacles.pending.get()).toMatchObject([{ id: kept.localId, center: first }]);
        expect(await client.obstacles.search(around(second))).toEqual([]);
        expect(client.sync.status.get().pendingWrites).toBe(3);

        goOnline();
        await vi.waitFor(() => expect(client.sync.status.get()).toMatchObject({ pendingWrites: 0, lastError: null }));
        expect(client.sync.status.get().lastSyncedAt).not.toBeNull();
        const other = openDevice(neighbour).client;
        expect(await other.obstacles.search(around(first))).toMatchObject([
            { comment: 'Made offline', createdBy: author.id, confirmations: { stillRelevant: 1, noLongerRelevant: 0 } },
        ]);
        expect(await other.obstacles.search(around(second))).toEqual([]);
    });

    it('sends after a restart what the previous launch left', async () => {
        const place = randomPlace();
        const before = openDevice(author);
        before.goOffline();
        await before.client.obstacles.create(circle(place));
        before.client.destroy();

        wire.isOnline = true;
        const after = openDevice(author, { storage: before.storage });
        await after.client.sync.flush();

        expect(await after.client.obstacles.search(around(place))).toHaveLength(1);
        expect(after.client.sync.status.get().pendingWrites).toBe(0);
    });

    it('creates one obstacle when the answer is lost and the write is repeated', async () => {
        const place = randomPlace();
        const { client } = openDevice(author);

        wire.loseAnswerOf = /^POST \/obstacles$/;
        expect(await client.obstacles.create(circle(place))).toMatchObject({ status: 'queued' });
        await client.sync.flush();

        const attempts = exchangesOf(/^POST \/obstacles$/);
        expect(attempts.map(({ status }) => status)).toEqual([201, 201]);
        expect(new Set(attempts.map(({ key }) => key)).size).toBe(1);
        expect(await openDevice(neighbour).client.obstacles.search(around(place))).toHaveLength(1);
        expect(client.sync.status.get().pendingWrites).toBe(0);
    });

    it('sends nothing of a courier who signed out', async () => {
        const place = randomPlace();
        const { client, goOffline, goOnline, storage } = openDevice(author);
        goOffline();
        await client.obstacles.create(circle(place));
        await client.sync.clear();
        goOnline();
        await client.sync.flush();

        expect(storage.data.size).toBe(0);
        expect(await client.obstacles.search(around(place))).toEqual([]);
    });
});
