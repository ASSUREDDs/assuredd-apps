import type { CreateObstacleRequest, Entrance } from '@app/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AssureddClientOptions, createClientContext } from './client';
import type { DurableEntryDefinition, DurableStorage } from './durable';
import { createHttpClient, type HttpClient } from './http';
import { createFakeServer, createMemoryStorage, createTestSetup, fakeObstacle, json, offline, refuse, type Reply } from './testing';
import { createWriteQueue, QUEUED_WRITE_TIMEOUT_MS } from './write-queue';

const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const QUEUE_KEY = 'assuredd:default:write-queue';

const obstacle = fakeObstacle(1, { id: ID });
const entrance: Entrance = {
    id: ID,
    house: [30.5, 50.4],
    entrance: [30.6, 50.4],
    label: null,
    comment: null,
    createdBy: USER,
    createdAt: '2026-01-01T00:00:00.000Z',
};
const input: CreateObstacleRequest = { kind: 'closed_arch', shape: { type: 'circle', center: [30.5, 50.4], radiusM: 10 } };

const create = (comment?: string) => ({ type: 'create_obstacle' as const, input: { ...input, comment } });
const vote = { type: 'vote_obstacle' as const, obstacleId: ID, vote: 'still_relevant' as const };
const remove = { type: 'remove_obstacle' as const, obstacleId: ID };

const accept: Reply = ({ method, path }) => {
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return path.endsWith('/entrances') ? json(201, entrance) : json(201, obstacle);
};
const hang: Reply = ({ signal }) =>
    new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
    });

function idempotentServer() {
    const applied = new Map<string, string>();
    const reply: Reply = (sent) => {
        const request = `${sent.method} ${sent.path} ${sent.body}`;
        const known = applied.get(sent.key!);
        if (known !== undefined && known !== request) return refuse(422, 'IDEMPOTENCY_KEY_REUSED');
        applied.set(sent.key!, request);
        return accept(sent);
    };
    return { applied, reply };
}

function setup(initial: Reply = accept, overrides: Partial<AssureddClientOptions> = {}, storage = createMemoryStorage()) {
    const base = createTestSetup();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const options = { ...base.options, platform: { ...base.options.platform, storage }, logger, ...overrides };
    const server = createFakeServer(initial);
    const context = createClientContext(options);
    const queue = createWriteQueue(context, createHttpClient(context, server.fetch));
    return { queue, server, context, logger, storage, auth: base.auth };
}

function instantStorage(): DurableStorage {
    return {
        namespace: 'instant',
        session: new AbortController().signal,
        onClear: () => () => {},
        entry<T>(key: string, { fallback }: DurableEntryDefinition<T>) {
            let value = fallback;
            return {
                key,
                read: () => Promise.resolve(value),
                update: (change: (current: T) => T) => Promise.resolve((value = change(value))),
                remove: () => Promise.resolve(),
                subscribe: () => () => {},
            };
        },
        clear: () => Promise.resolve(),
    };
}

const restart = (storage: ReturnType<typeof createMemoryStorage>) => createMemoryStorage(Object.fromEntries(storage.data));
const types = (queue: ReturnType<typeof setup>['queue']) => queue.pending.get().map((write) => write.type);

afterEach(() => {
    vi.useRealTimers();
});

describe('createWriteQueue', () => {
    it('sends each kind of write at once when online and returns the answer', async () => {
        const { queue, server } = setup();

        expect(await queue.submit(create())).toEqual({ status: 'sent', value: obstacle });
        expect(await queue.submit(vote)).toEqual({ status: 'sent', value: obstacle });
        expect(await queue.submit(remove)).toEqual({ status: 'sent', value: undefined });
        expect(await queue.submit({ type: 'create_entrance', input: { house: [30.5, 50.4], entrance: [30.6, 50.4] } })).toEqual({
            status: 'sent',
            value: entrance,
        });

        expect(server.sent.map(({ method, path, body }) => [method, path, body && JSON.parse(body)])).toEqual([
            ['POST', '/v1/obstacles', input],
            ['POST', `/v1/obstacles/${ID}/votes`, { vote: 'still_relevant' }],
            ['DELETE', `/v1/obstacles/${ID}`, undefined],
            ['POST', '/v1/entrances', { house: [30.5, 50.4], entrance: [30.6, 50.4] }],
        ]);
        expect(new Set(server.sent.map((sent) => sent.key)).size).toBe(4);
        expect(queue.pending.get()).toEqual([]);
    });

    it('keeps writes made offline and sends them in order with their first keys', async () => {
        const { queue, server } = setup(offline);

        const results = [await queue.submit(create()), await queue.submit(vote), await queue.submit(remove)];

        expect(results.map((result) => result.status)).toEqual(['queued', 'queued', 'queued']);
        expect(types(queue)).toEqual(['create_obstacle', 'vote_obstacle', 'remove_obstacle']);
        expect(server.sent.every((sent) => sent.path === '/v1/obstacles')).toBe(true);
        const keys = queue.pending.get().map((write) => write.idempotencyKey);
        expect(results.map((result) => result.status === 'queued' && result.localId)).toEqual(keys.map((key) => `local:${key}`));

        server.reply = accept;
        server.sent = [];
        await queue.flush();

        expect(server.sent.map((sent) => sent.key)).toEqual(keys);
        expect(queue.pending.get()).toEqual([]);
        expect(queue.lastError.get()).toBeNull();
    });

    it('applies a write once when the server got it but the answer was lost, also after a restart', async () => {
        const server = idempotentServer();
        const first = setup(async (sent) => {
            await server.reply(sent);
            throw new TypeError('connection reset');
        });
        const unordered = { comment: '  gate is locked  ', shape: { radiusM: 10, center: [30.5, 50.4], type: 'circle' }, kind: 'closed_arch' };
        await first.queue.submit({ type: 'create_obstacle', input: unordered as CreateObstacleRequest });

        const second = setup(server.reply, {}, restart(first.storage));
        await second.queue.flush();

        expect(second.server.sent[0]?.body).toBe(first.server.sent[0]?.body);
        expect(server.applied.size).toBe(1);
        expect(second.queue.pending.get()).toEqual([]);
        expect(second.queue.lastError.get()).toBeNull();
    });

    it('shows saved writes in the store after a restart, before any flush', async () => {
        const first = setup(offline);
        await first.queue.submit(vote);

        const second = setup(offline, {}, restart(first.storage));
        await vi.waitFor(() => expect(types(second.queue)).toEqual(['vote_obstacle']));
        expect(second.server.sent).toEqual([]);
    });

    it.each<[string, Reply]>([
        ['a 503', () => refuse(503, 'ROUTING_UNAVAILABLE')],
        ['a 429', () => refuse(429, 'TOO_MANY_REQUESTS')],
        ['a write still in progress', () => refuse(409, 'IDEMPOTENCY_IN_PROGRESS')],
        ['a 401', () => refuse(401, 'UNAUTHORIZED')],
        ['a page that is not from the API', () => new Response('<html>Sign in to Wi-Fi</html>', { status: 200 })],
    ])('stops on %s and keeps everything', async (_, reply) => {
        const { queue, server } = setup(offline);
        await queue.submit(create());
        await queue.submit(vote);
        server.reply = reply;
        server.sent = [];

        await queue.flush();

        expect(server.sent).toHaveLength(1);
        expect(types(queue)).toEqual(['create_obstacle', 'vote_obstacle']);
        expect(queue.lastError.get()).toBeNull();
    });

    it('queues a write while nobody is signed in or the token provider fails', async () => {
        const { queue, server, auth } = setup();
        auth.token = null;
        expect(await queue.submit(create())).toMatchObject({ status: 'queued' });
        auth.getAccessToken = async () => {
            throw new Error('keychain is locked');
        };
        expect(await queue.submit(vote)).toMatchObject({ status: 'queued' });
        expect(server.sent).toEqual([]);

        auth.getAccessToken = async () => 'token';
        await queue.flush();
        expect(server.sent).toHaveLength(2);
    });

    it('drops a queued write the server refuses, exposes the error and sends the rest', async () => {
        const { queue, server, logger } = setup(offline);
        await queue.submit(create());
        await queue.submit(vote);
        server.reply = (sent) => (sent.path === '/v1/obstacles' ? refuse(422, 'INVALID_OBSTACLE_GEOMETRY') : accept(sent));
        server.sent = [];

        await queue.flush();

        expect(server.sent).toHaveLength(2);
        expect(queue.pending.get()).toEqual([]);
        expect(queue.lastError.get()).toMatchObject({ status: 422, code: 'INVALID_OBSTACLE_GEOMETRY' });
        expect(logger.warn).toHaveBeenCalledOnce();
    });

    it('gives a refusal to the caller, not to lastError, when the write is sent at once', async () => {
        const { queue } = setup(() => refuse(403, 'FORBIDDEN'));

        await expect(queue.submit(remove)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
        expect(queue.pending.get()).toEqual([]);
        expect(queue.lastError.get()).toBeNull();
    });

    it('treats a missing obstacle as nothing left to do, but tells a caller who votes for it', async () => {
        const { queue, server } = setup(offline);
        await queue.submit(vote);
        await queue.submit(remove);
        server.reply = () => refuse(404, 'OBSTACLE_NOT_FOUND');

        await queue.flush();

        expect(queue.pending.get()).toEqual([]);
        expect(queue.lastError.get()).toBeNull();
        expect(await queue.submit(remove)).toEqual({ status: 'sent', value: undefined });
        await expect(queue.submit(vote)).rejects.toMatchObject({ code: 'OBSTACLE_NOT_FOUND' });
    });

    it('does not resend a write that was applied but answered outside the contract', async () => {
        const { queue, server } = setup(() => json(201, { id: 'x' }));

        await expect(queue.submit(create())).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
        await queue.flush();
        expect(server.sent).toHaveLength(1);
    });

    it('runs one flush at a time and sends writes added meanwhile in the same order', async () => {
        const { queue, server } = setup(offline);
        await queue.submit(create('first'));
        server.sent = [];
        let active = 0;
        let maxActive = 0;
        server.reply = async (sent) => {
            maxActive = Math.max(maxActive, ++active);
            await new Promise((resolve) => setTimeout(resolve, 2));
            active--;
            return accept(sent);
        };

        const flushes = [queue.flush(), queue.flush()];
        expect(flushes[0]).toBe(flushes[1]);
        const results = await Promise.all(['a', 'b', 'c'].map((comment) => queue.submit(create(comment))));
        await Promise.all(flushes);

        expect(results.map((result) => result.status)).toEqual(['sent', 'sent', 'sent']);
        expect(maxActive).toBe(1);
        expect(server.sent.map((sent) => (JSON.parse(sent.body!) as CreateObstacleRequest).comment)).toEqual(['first', 'a', 'b', 'c']);
    });

    it('never leaves a write behind, whenever it is added during a flush', async () => {
        for (let ticks = 0; ticks < 60; ticks++) {
            const context = createClientContext(createTestSetup().options);
            const request = vi.fn(async () => obstacle);
            const queue = createWriteQueue({ ...context, storage: instantStorage() }, { request } as unknown as HttpClient);
            const flush = queue.flush();
            for (let i = 0; i < ticks; i++) await Promise.resolve();
            const result = queue.submit(create());
            await flush;
            await vi.waitFor(() => expect(request).toHaveBeenCalledOnce(), { timeout: 200, interval: 1 });
            expect(await result).toMatchObject({ status: 'sent' });
        }
    });

    it('answers "queued" after the timeout even when earlier writes keep the queue busy', async () => {
        const { queue, server } = setup(offline);
        await queue.submit(create());
        await queue.submit(create());
        vi.useFakeTimers();
        server.reply = async (sent) => {
            await new Promise((resolve) => setTimeout(resolve, QUEUED_WRITE_TIMEOUT_MS - 1_000));
            return accept(sent);
        };
        const answered = vi.fn();
        void queue.submit(vote).then(answered);

        await vi.advanceTimersByTimeAsync(QUEUED_WRITE_TIMEOUT_MS);
        expect(answered).toHaveBeenCalledWith(expect.objectContaining({ status: 'queued' }));
        expect(types(queue)).toContain('vote_obstacle');

        await vi.advanceTimersByTimeAsync(3 * QUEUED_WRITE_TIMEOUT_MS);
        expect(queue.pending.get()).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('gives up on a request that gets no answer', async () => {
        const { queue } = setup(hang);
        await queue.flush();
        vi.useFakeTimers();
        const flushed = vi.fn();
        void queue.submit(vote);
        await vi.advanceTimersByTimeAsync(0);
        void queue.flush().then(flushed);

        await vi.advanceTimersByTimeAsync(QUEUED_WRITE_TIMEOUT_MS);
        expect(flushed).toHaveBeenCalledOnce();
        expect(types(queue)).toEqual(['vote_obstacle']);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('rejects a write it could not save and does not send it', async () => {
        const { queue, server, storage } = setup();
        await queue.flush();
        storage.set = async () => {
            throw new Error('disk full');
        };

        await expect(queue.submit(create())).rejects.toThrow('disk full');
        expect(server.sent).toEqual([]);
        expect(queue.pending.get()).toEqual([]);
    });

    it('keeps the write as it was when the caller changes its input later', async () => {
        const { queue, server } = setup(offline);
        const action = create('before');
        await queue.submit(action);
        action.input.comment = 'after';
        server.reply = accept;
        await queue.flush();

        expect(JSON.parse(server.sent.at(-1)!.body!)).toMatchObject({ comment: 'before' });
    });

    it('stops after destroy and leaves the rest for the next client', async () => {
        const first = setup(offline);
        await first.queue.submit(create());
        await first.queue.submit(vote);
        first.server.sent = [];
        first.server.reply = (sent) => {
            first.context.destroy();
            return accept(sent);
        };
        await first.queue.flush();
        expect(first.server.sent).toHaveLength(1);

        const second = setup(accept, {}, first.storage);
        await second.queue.flush();
        expect(second.server.sent.map((sent) => sent.path)).toEqual([`/v1/obstacles/${ID}/votes`]);
    });

    it('releases waiting callers on destroy', async () => {
        const { queue, context } = setup(hang);
        const result = queue.submit(create());
        await vi.waitFor(() => expect(queue.pending.get()).toHaveLength(1));
        context.destroy();
        expect(await result).toMatchObject({ status: 'queued' });
    });

    it('turns the local id of a queued obstacle into the real one for the writes that follow', async () => {
        const { queue, server } = setup(offline);
        const created = await queue.submit(create());
        const localId = created.status === 'queued' ? created.localId : '';
        await queue.submit({ ...vote, obstacleId: localId });
        await queue.submit({ ...remove, obstacleId: localId });
        server.reply = accept;
        server.sent = [];

        await queue.flush();

        expect(server.sent.map((sent) => `${sent.method} ${sent.path}`)).toEqual([
            'POST /v1/obstacles',
            `POST /v1/obstacles/${ID}/votes`,
            `DELETE /v1/obstacles/${ID}`,
        ]);
        expect(await queue.submit({ ...remove, obstacleId: localId })).toMatchObject({ status: 'sent' });
        expect(server.sent.at(-1)?.path).toBe(`/v1/obstacles/${ID}`);
    });

    it('accepts a removal by local id while the obstacle is being sent', async () => {
        const { queue, server } = setup(offline);
        const created = await queue.submit(create());
        const localId = created.status === 'queued' ? created.localId : '';
        let removal: ReturnType<typeof queue.submit> | undefined;
        server.sent = [];
        server.reply = (sent) => {
            if (sent.method === 'POST') removal = queue.submit({ ...remove, obstacleId: localId });
            return accept(sent);
        };

        await queue.flush();

        expect(await removal).toMatchObject({ status: 'sent' });
        expect(server.sent.map((sent) => sent.path)).toEqual(['/v1/obstacles', `/v1/obstacles/${ID}`]);
    });

    it('drops the writes that follow an obstacle the server refused', async () => {
        const { queue, server } = setup(offline);
        const created = await queue.submit(create());
        const localId = created.status === 'queued' ? created.localId : '';
        await queue.submit({ ...remove, obstacleId: localId });
        server.reply = () => refuse(422, 'INVALID_OBSTACLE_GEOMETRY');
        server.sent = [];

        await queue.flush();

        expect(server.sent).toHaveLength(1);
        expect(queue.pending.get()).toEqual([]);
        await expect(queue.submit({ ...remove, obstacleId: localId })).rejects.toMatchObject({ code: 'OBSTACLE_NOT_FOUND', status: null });
        expect(server.sent).toHaveLength(1);
    });

    it('announces what reached the server, also when a listener throws', async () => {
        const { queue, server, logger } = setup(offline);
        const applied = vi.fn();
        queue.onApplied(() => {
            throw new Error('listener');
        });
        const stop = queue.onApplied(applied);
        await queue.submit(create());
        expect(applied).not.toHaveBeenCalled();

        server.reply = (sent) => (sent.method === 'POST' ? accept(sent) : refuse(404, 'OBSTACLE_NOT_FOUND'));
        await queue.submit(remove);
        expect(applied.mock.calls.map(([{ write, gone }]) => [write.type, gone])).toEqual([
            ['create_obstacle', false],
            ['remove_obstacle', true],
        ]);
        expect(logger.error).toHaveBeenCalledTimes(2);

        server.reply = () => refuse(403, 'FORBIDDEN');
        await queue.submit(remove).catch(() => {});
        stop();
        server.reply = accept;
        await queue.submit(create());
        expect(applied).toHaveBeenCalledTimes(2);
    });

    it('clears pending writes and the last error, and stops sending what was cleared', async () => {
        const { context, queue, server, storage } = setup(offline);
        await queue.submit(create());
        server.reply = () => refuse(403, 'FORBIDDEN');
        await queue.flush();
        server.reply = offline;
        await queue.submit(create());
        await queue.submit(vote);
        server.sent = [];
        let cleared: Promise<void> | undefined;
        server.reply = async (sent) => {
            cleared = context.storage.clear();
            await cleared;
            return accept(sent);
        };

        await queue.flush();

        expect(server.sent).toHaveLength(1);
        expect(queue.pending.get()).toEqual([]);
        expect(queue.lastError.get()).toBeNull();
        expect(storage.data.size).toBe(0);
    });

    it('answers at once when the queue is cleared while a write waits', async () => {
        vi.useFakeTimers();
        const { context, queue } = setup(
            ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
        );
        const submitted = queue.submit(create());
        await vi.advanceTimersByTimeAsync(0);
        await context.storage.clear();
        expect(await submitted).toMatchObject({ status: 'queued' });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('reports a refusal once, also when the caller stops waiting while it is being removed', async () => {
        vi.useFakeTimers();
        const { queue, server, storage, logger } = setup();
        server.reply = () => refuse(403, 'FORBIDDEN');
        const set = storage.set;
        let writes = 0;
        vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
            if (key === QUEUE_KEY && ++writes === 2) await new Promise((resolve) => setTimeout(resolve, 9_000));
            await set(key, value);
        });
        const submitted = queue.submit(create());
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await submitted).toMatchObject({ status: 'queued' });
        expect(queue.lastError.get()).toMatchObject({ code: 'FORBIDDEN' });
        expect(logger.warn).toHaveBeenCalledOnce();
    });
});
