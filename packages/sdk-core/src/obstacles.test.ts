import type { CreateObstacleRequest, Obstacle } from '@app/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createClientContext } from './client';
import { createHttpClient } from './http';
import type { SearchArea } from './known-obstacles';
import { createObstaclesModule } from './obstacles';
import { createFakeServer, createMemoryStorage, createTestSetup, fakeObstacle, json, offline, refuse, type Reply } from './testing';
import { createWriteQueue } from './write-queue';

const area: SearchArea = { type: 'bbox', west: 30, south: 50, east: 31, north: 51 };
const input: CreateObstacleRequest = { kind: 'closed_arch', shape: { type: 'circle', center: [30.5, 50.4], radiusM: 10 } };
const first = fakeObstacle(1);
const second = fakeObstacle(2, { kind: 'incident' });

const list =
    (...items: Obstacle[]): Reply =>
    () =>
        json(200, { items });

function setup(reply: Reply, storage = createMemoryStorage()) {
    const base = createTestSetup();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const context = createClientContext({ ...base.options, platform: { ...base.options.platform, storage }, logger });
    const server = createFakeServer(reply);
    const http = createHttpClient(context, server.fetch);
    const queue = createWriteQueue(context, http);
    return { obstacles: createObstaclesModule(context, http, queue), queue, server, storage, logger, clock: base.clock, context };
}

const localIdOf = (result: { status: string; localId?: string }) => result.localId ?? '';
const idsOf = (items: Obstacle[]) => items.map((obstacle) => obstacle.id);

describe('obstacles.search', () => {
    it('asks the server for the area and kinds', async () => {
        const { obstacles, server } = setup(list(first));

        expect(await obstacles.search(area)).toEqual([first]);
        await obstacles.search({ type: 'radius', center: [30.5, 50.4], radiusM: 300 }, { kinds: ['closed_arch', 'incident'] });

        expect(server.sent.map((sent) => [sent.path, sent.query])).toEqual([
            ['/v1/obstacles', { bbox: '30,50,31,51' }],
            ['/v1/obstacles', { lng: '30.5', lat: '50.4', radiusM: '300', kind: 'closed_arch,incident' }],
        ]);
    });

    it('returns nothing without a request when no kinds are wanted', async () => {
        const { obstacles, server } = setup(list(first));
        expect(await obstacles.search(area, { kinds: [] })).toEqual([]);
        expect(server.sent).toEqual([]);
    });

    it('returns known obstacles when there is no answer, also after a restart', async () => {
        const online = setup(list(first, second));
        await online.obstacles.search(area);

        const restarted = setup(offline, createMemoryStorage(Object.fromEntries(online.storage.data)));
        expect(idsOf(await restarted.obstacles.search(area))).toEqual([second.id, first.id]);
        expect(await restarted.obstacles.search(area, { kinds: ['incident'] })).toEqual([second]);
    });

    it('rejects when there is no answer and nothing is known, or when the server refuses', async () => {
        const { obstacles, server } = setup(offline);
        await expect(obstacles.search(area)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });

        server.reply = list(first);
        await obstacles.search(area);
        server.reply = () => refuse(400, 'VALIDATION_FAILED');
        await expect(obstacles.search(area)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });

    it('adds known obstacles beyond the limit of the server', async () => {
        const { obstacles, server } = setup(list(first));
        await obstacles.search(area);
        server.reply = list(...Array.from({ length: 200 }, (_, i) => fakeObstacle(1_000 - i)));

        const found = await obstacles.search(area);
        expect(found).toHaveLength(201);
        expect(found.at(-1)).toEqual(first);
    });

    it('returns an obstacle at the edge of the area whose center is outside', async () => {
        const edge = fakeObstacle(3, { center: [31.0001, 50.4] });
        const { obstacles } = setup(list(edge));
        expect(await obstacles.search(area)).toEqual([edge]);
    });

    it('still answers when the phone cannot save, without bringing back removed obstacles', async () => {
        const { obstacles, server, storage, logger } = setup(list(first, second));
        await obstacles.search(area);
        storage.set = async () => {
            throw new Error('disk full');
        };
        server.reply = list(second);

        expect(await obstacles.search(area)).toEqual([second]);
        expect(logger.warn).toHaveBeenCalled();
    });

    it('shows queued votes and removals at once, online and offline', async () => {
        const { obstacles, server } = setup(list(first, second));
        await obstacles.search(area);
        server.reply = offline;
        await obstacles.vote(first.id, 'no_longer_relevant');
        await obstacles.remove(second.id);

        const expected = [{ ...first, myVote: 'no_longer_relevant', confirmations: { stillRelevant: 0, noLongerRelevant: 1 } }];
        expect(await obstacles.search(area)).toEqual(expected);
        server.reply = (sent) => (sent.method === 'GET' ? json(200, { items: [first, second] }) : refuse(503, 'INTERNAL_ERROR'));
        expect(await obstacles.search(area)).toEqual(expected);
    });

    it('includes writes delivered while the search was waiting for its answer', async () => {
        const created = fakeObstacle(7);
        const { obstacles, server } = setup(list(first, second));
        server.reply = async (sent) => {
            if (sent.method === 'DELETE') return new Response(null, { status: 204 });
            if (sent.method === 'POST') return json(201, created);
            await obstacles.create(input);
            await obstacles.remove(second.id);
            return json(200, { items: [first, second] });
        };

        expect(idsOf(await obstacles.search(area))).toEqual([created.id, first.id]);
        server.reply = offline;
        expect(idsOf(await obstacles.search(area))).toEqual([created.id, first.id]);
    });

    it('takes the result of a vote delivered while the search was waiting', async () => {
        const edge = fakeObstacle(3, { center: [31.0001, 50.4] });
        const votedEdge = { ...edge, myVote: 'still_relevant' as const };
        const { obstacles, server } = setup(offline);
        server.reply = async (sent) => {
            if (sent.path.includes(edge.id)) return json(200, votedEdge);
            if (sent.path.includes(first.id)) return json(200, { ...first, status: 'removed' });
            await obstacles.vote(edge.id, 'still_relevant');
            await obstacles.vote(first.id, 'no_longer_relevant');
            return json(200, { items: [edge, second, first] });
        };

        expect(await obstacles.search(area)).toEqual([votedEdge, second]);
    });
});

describe('obstacles writes', () => {
    it('remembers created, voted and removed obstacles for the next offline search', async () => {
        const voted = { ...first, myVote: 'still_relevant' as const };
        const { obstacles, server } = setup((sent) => (sent.method === 'POST' ? json(200, first) : new Response(null, { status: 204 })));
        expect(await obstacles.create(input)).toEqual({ status: 'sent', value: first });
        server.reply = () => json(200, voted);
        expect(await obstacles.vote(first.id, 'still_relevant')).toEqual({ status: 'sent', value: voted });
        server.reply = offline;
        expect(await obstacles.search(area)).toEqual([voted]);

        server.reply = () => new Response(null, { status: 204 });
        expect(await obstacles.remove(first.id)).toEqual({ status: 'sent', value: undefined });
        server.reply = offline;
        await expect(obstacles.search(area)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    });

    it.each<[string, Reply]>([
        ['a vote that dismissed it', () => json(200, { ...first, status: 'removed' })],
        ['a vote for one that is gone', () => refuse(404, 'OBSTACLE_NOT_FOUND')],
    ])('forgets an obstacle after %s', async (_, reply) => {
        const { obstacles, server } = setup(list(first, second));
        await obstacles.search(area);
        server.reply = reply;
        await obstacles.vote(first.id, 'no_longer_relevant').catch(() => {});
        server.reply = offline;
        expect(await obstacles.search(area)).toEqual([second]);
    });
});

describe('obstacles.pending', () => {
    it('lists queued circles and polygons ready to draw, until they are sent', async () => {
        const { obstacles, server, queue } = setup(offline);
        const ring: [number, number][] = [[30, 50], [30.2, 50], [30.2, 50.2], [30, 50.2], [30, 50]];
        const circle = await obstacles.create({ ...input, comment: 'locked' });
        await obstacles.create({ kind: 'incident', shape: { type: 'polygon', polygon: { type: 'Polygon', coordinates: [ring] } } });

        const [a, b] = obstacles.pending.get();
        expect(a).toMatchObject({ id: localIdOf(circle), kind: 'closed_arch', comment: 'locked', center: [30.5, 50.4], radiusM: 10 });
        const drawn = a!.geometry.coordinates[0]!;
        expect(drawn[0]).toEqual(drawn.at(-1));
        expect(drawn[0]![0] - 30.5).toBeCloseTo(0.000141, 5);
        expect(b).toMatchObject({ kind: 'incident', comment: null, radiusM: null, geometry: { type: 'Polygon', coordinates: [ring] } });
        expect(b!.center[0]).toBeCloseTo(30.1);
        expect(b!.center[1]).toBeCloseTo(50.1);

        server.reply = () => json(201, first);
        await queue.flush();
        expect(obstacles.pending.get()).toEqual([]);
    });

    it('keeps the same array while the obstacles waiting are the same', async () => {
        const { obstacles } = setup(offline);
        await obstacles.create(input);
        const before = obstacles.pending.get();
        await obstacles.vote(first.id, 'still_relevant');
        expect(obstacles.pending.get()).toBe(before);
    });

    it('cancels a queued obstacle by its local id, even if the server already has it', async () => {
        const { obstacles, server, queue } = setup(offline);
        const localId = localIdOf(await obstacles.create(input));

        await obstacles.remove(localId);
        expect(obstacles.pending.get()).toEqual([]);

        server.sent = [];
        server.reply = (sent) => (sent.method === 'POST' ? json(201, first) : new Response(null, { status: 204 }));
        await queue.flush();
        expect(server.sent.map((sent) => sent.path)).toEqual(['/v1/obstacles', `/v1/obstacles/${first.id}`]);
    });

    it('saves the obstacle once even when a listener of the host throws', async () => {
        const { obstacles, queue, logger } = setup(offline);
        obstacles.pending.subscribe(() => {
            throw new Error('host bug');
        });
        expect(await obstacles.create(input)).toMatchObject({ status: 'queued' });
        expect(queue.pending.get()).toHaveLength(1);
        expect(logger.error).toHaveBeenCalledOnce();
    });
});
