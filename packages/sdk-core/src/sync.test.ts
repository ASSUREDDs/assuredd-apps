import type { LngLat } from '@app/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createClientContext } from './client';
import { createDeliveryTracking } from './deliveries';
import { createHttpClient } from './http';
import { createObstaclesModule } from './obstacles';
import { createSyncModule, SYNC_INTERVAL_MS } from './sync';
import { createFakeServer, createTestSetup, fakeObstacle, json, offline, refuse, type Reply, type SentRequest } from './testing';
import { createWriteQueue } from './write-queue';

const HOUSE: LngLat = [30.5, 50.4];
const input = { kind: 'closed_arch' as const, shape: { type: 'circle' as const, center: HOUSE, radiusM: 10 } };

const accept: Reply = ({ path, body }) => {
    if (path.endsWith('/points')) return json(200, { accepted: JSON.parse(body!).points.length, ignored: 0 });
    if (path.startsWith('/v1/visits')) return json(200, { id: 'visit' });
    return json(201, fakeObstacle(1));
};

const hang: Reply = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));

function setup(reply: Reply = accept) {
    const test = createTestSetup();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const server = createFakeServer(reply);
    const open = (courierId?: string) => {
        const context = createClientContext({ ...test.options, logger, courierId });
        const http = createHttpClient(context, server.fetch);
        const queue = createWriteQueue(context, http);
        const obstacles = createObstaclesModule(context, http, queue);
        const tracking = createDeliveryTracking(context, http);
        const sync = createSyncModule(context, http, queue, tracking);
        return { context, http, obstacles, deliveries: tracking.module, sync };
    };
    const samples = (count: number) =>
        Array.from({ length: count }, () => {
            test.clock.advance(1_000);
            return { longitude: 30.5, latitude: 50.401, accuracyM: 10, recordedAt: test.clock.now().toISOString() };
        });
    return { ...test, ...open(), open, server, logger, samples };
}

const pathsOf = (sent: SentRequest[]) => sent.map(({ path }) => path.replace(/^\/v1/, '').replace(/[0-9a-f-]{36}/, ':id'));
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('flush', () => {
    async function withWaitingData() {
        const test = setup(offline);
        await test.obstacles.create(input);
        await test.deliveries.start({ destination: HOUSE });
        await test.deliveries.processLocations(test.samples(2));
        await test.deliveries.markDoorReached();
        await settle();
        test.server.sent.length = 0;
        return test;
    }

    it('sends queued writes, then a delivery in order: start, events, points', async () => {
        const { sync, server } = await withWaitingData();
        server.reply = accept;
        await sync.flush();

        const paths = pathsOf(server.sent);
        expect(paths).toContain('/obstacles');
        expect(paths.filter((path) => path !== '/obstacles')).toEqual(['/visits', '/visits/:id/events', '/visits/:id/events', '/visits/:id/points']);
        expect(sync.status.get()).toMatchObject({ pendingWrites: 0, pendingDeliveryEvents: 0, pendingTrackPoints: 0 });
    });

    it('joins the running flush', async () => {
        const { sync, server } = await withWaitingData();
        server.reply = accept;
        await Promise.all([sync.flush(), sync.flush()]);
        expect(server.sent).toHaveLength(5);
        expect(new Set(server.sent.map(({ path, body }) => path + body)).size).toBe(5);
    });

    it('does not let one hanging part hold the other', async () => {
        const { sync, server } = await withWaitingData();
        server.reply = (sent) => (sent.path.startsWith('/v1/visits') ? hang(sent) : accept(sent));
        void sync.flush();
        await settle();
        expect(sync.status.get()).toMatchObject({ pendingWrites: 0, pendingTrackPoints: 2 });
    });

    it('never rejects, storage errors go to the logger', async () => {
        const { sync, server, storage, logger } = await withWaitingData();
        server.reply = accept;
        vi.spyOn(storage, 'set').mockRejectedValue(new Error('disk is full'));
        await expect(sync.flush()).resolves.toBeUndefined();
        expect(logger.error).toHaveBeenCalled();
    });

    it('delivers every point once after failures in the middle of a track', async () => {
        const { deliveries, sync, server, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        const recorded = samples(450);
        await deliveries.processLocations(recorded);
        await deliveries.markDoorReached();
        await settle();

        const bodies = new Map<string, string>();
        const stored: string[] = [];
        const events: string[] = [];
        let batches = 0;
        const apply = (sent: SentRequest) => {
            if (sent.key && bodies.has(sent.key)) {
                expect(sent.body).toBe(bodies.get(sent.key));
                return;
            }
            if (sent.key) bodies.set(sent.key, sent.body!);
            const body = JSON.parse(sent.body!);
            if (body.points) stored.push(...body.points.map(({ at }: { at: string }) => at));
            if (body.type) events.push(body.type);
        };
        server.reply = (sent) => {
            const isBatch = sent.path.endsWith('/points');
            if (isBatch) batches++;
            if (isBatch && batches === 2) {
                apply(sent);
                return offline(sent);
            }
            if (isBatch && batches === 4) return refuse(503, 'UNAVAILABLE');
            apply(sent);
            return accept(sent);
        };
        for (let i = 0; i < 4; i++) await sync.flush();

        expect(stored).toEqual(recorded.map(({ recordedAt }) => recordedAt));
        expect(events).toEqual(['arrived_at_house', 'reached_door']);
        expect(sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, pendingTrackPoints: 0 });
    });
});

describe('automatic flush', () => {
    it('sends what an earlier client left as soon as the client is created', async () => {
        const { context, obstacles, open, server } = setup(offline);
        await obstacles.create(input);
        context.destroy();
        server.reply = accept;
        server.sent.length = 0;

        const { sync } = open();
        await settle();

        expect(pathsOf(server.sent)).toEqual(['/obstacles']);
        expect(sync.status.get().pendingWrites).toBe(0);
    });

    it('tries again every 20 seconds and stops after destroy()', async () => {
        expect(SYNC_INTERVAL_MS).toBe(20_000);
        const { context, obstacles, server } = setup(offline);
        await obstacles.create(input);
        server.sent.length = 0;

        await vi.advanceTimersByTimeAsync(SYNC_INTERVAL_MS - 1);
        expect(server.sent).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(server.sent).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(SYNC_INTERVAL_MS);
        expect(server.sent).toHaveLength(2);

        context.destroy();
        await vi.advanceTimersByTimeAsync(SYNC_INTERVAL_MS * 3);
        expect(server.sent).toHaveLength(2);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('sends at once when the network returns, and ignores repeated reports', async () => {
        const { context, network, obstacles, server } = setup(offline);
        network.setOnline(true);
        await obstacles.create(input);
        server.sent.length = 0;

        network.setOnline(true);
        await settle();
        expect(server.sent).toHaveLength(0);

        network.setOnline(false);
        await settle();
        expect(server.sent).toHaveLength(0);
        server.reply = accept;
        network.setOnline(true);
        await settle();
        expect(server.sent).toHaveLength(1);

        context.destroy();
        expect(network.listenerCount).toBe(0);
    });

    it('tries once more when the network returns during a flush that is bound to fail', async () => {
        const { network, obstacles, server, sync } = setup(offline);
        network.setOnline(false);
        await obstacles.create(input);
        let fail = () => {};
        server.reply = () => new Promise((_, reject) => (fail = () => reject(new TypeError('Network request failed'))));
        void sync.flush();
        await settle();

        server.reply = accept;
        network.setOnline(true);
        await settle();
        fail();
        await settle();

        expect(sync.status.get().pendingWrites).toBe(0);
    });

    it('drops a request that hangs since before the outage and sends again at once', async () => {
        const { deliveries, network, obstacles, server, sync } = setup(offline);
        network.setOnline(false);
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await settle();
        server.reply = hang;
        void sync.flush();
        await settle();

        server.reply = accept;
        network.setOnline(true);
        await settle();

        expect(sync.status.get()).toMatchObject({ pendingWrites: 0, pendingDeliveryEvents: 0 });
    });

    it('tries once when the first network report comes, and does not interrupt requests', async () => {
        const { network, obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        server.sent.length = 0;
        network.setOnline(true);
        await settle();
        expect(server.sent).toHaveLength(1);

        const other = setup(offline);
        await other.obstacles.create(input);
        other.server.reply = hang;
        void other.sync.flush();
        await settle();
        other.network.setOnline(true);
        await settle();
        expect(other.server.sent.at(-1)!.signal.aborted).toBe(false);
        expect(sync.status.get().pendingWrites).toBe(1);
    });

    it('retries writes on time while a long track is being sent', async () => {
        const { deliveries, obstacles, samples, server, sync } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(2_000));
        await obstacles.create(input);
        await settle();
        server.reply = async (sent) => {
            if (sent.path === '/v1/obstacles') return refuse(503, 'UNAVAILABLE');
            await new Promise((resolve) => setTimeout(resolve, 9_000));
            return accept(sent);
        };
        void sync.flush();
        await settle();
        const slow = server.reply;
        server.reply = (sent) => (sent.path === '/v1/obstacles' ? accept(sent) : slow(sent));

        await vi.advanceTimersByTimeAsync(SYNC_INTERVAL_MS);

        expect(sync.status.get().pendingWrites).toBe(0);
        expect(sync.status.get().pendingTrackPoints).toBeGreaterThan(0);
    });

    it('works with a network adapter that throws', async () => {
        const test = createTestSetup();
        const logger = { warn: vi.fn(), error: vi.fn() };
        const network = {
            subscribe: () => {
                throw new Error('no permission');
            },
        };
        const context = createClientContext({ ...test.options, logger, platform: { ...test.options.platform, network } });
        const http = createHttpClient(context, createFakeServer(accept).fetch);
        const sync = createSyncModule(context, http, createWriteQueue(context, http), createDeliveryTracking(context, http));
        await sync.flush();
        context.destroy();
        expect(logger.error).toHaveBeenCalledOnce();
    });
});

describe('status', () => {
    it('counts everything that waits, also a delivery that is only started', async () => {
        const { deliveries, obstacles, sync, samples } = setup(offline);
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        expect(sync.status.get()).toEqual({
            pendingWrites: 1,
            pendingDeliveryEvents: 1,
            pendingTrackPoints: 0,
            lastSyncedAt: null,
            lastError: null,
        });

        await deliveries.processLocations(samples(250));
        await deliveries.markDoorReached();
        await deliveries.dismiss();
        expect(sync.status.get()).toMatchObject({ pendingDeliveryEvents: 3, pendingTrackPoints: 250 });
    });

    it('sets lastSyncedAt when the last waiting item is delivered', async () => {
        const { clock, deliveries, obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await settle();

        server.reply = (sent) => (sent.path === '/v1/visits' ? offline(sent) : accept(sent));
        await sync.flush();
        expect(sync.status.get()).toMatchObject({ pendingWrites: 0, lastSyncedAt: null });

        clock.advance(5_000);
        server.reply = accept;
        await sync.flush();
        expect(sync.status.get().lastSyncedAt).toBe('2026-01-01T00:00:05.000Z');
    });

    it.each([
        ['a write', '/v1/visits'],
        ['a delivery', '/v1/obstacles'],
    ])('does not count as synced when only %s is delivered', async (_, failing) => {
        const { deliveries, obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await settle();
        server.reply = (sent) => (sent.path === failing ? offline(sent) : accept(sent));
        await sync.flush();
        expect(sync.status.get().lastSyncedAt).toBeNull();
    });

    it('sets lastSyncedAt after a write alone and after a delivery alone', async () => {
        const { clock, deliveries, obstacles, sync } = setup();
        await obstacles.create(input);
        expect(sync.status.get().lastSyncedAt).toBe('2026-01-01T00:00:00.000Z');
        clock.advance(1_000);
        await deliveries.start({ destination: HOUSE });
        await settle();
        expect(sync.status.get().lastSyncedAt).toBe('2026-01-01T00:00:01.000Z');
    });

    it('does not take a refusal for a delivery to the server', async () => {
        const { clock, deliveries, server, sync } = setup();
        await deliveries.start({ destination: HOUSE });
        await settle();
        clock.advance(1_000);
        server.reply = () => refuse(400, 'VALIDATION_FAILED');
        await deliveries.cancel();
        await settle();
        expect(sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, lastSyncedAt: '2026-01-01T00:00:00.000Z' });
    });

    it.each([
        ['a delivery', '/v1/visits'],
        ['a write', '/v1/obstacles'],
    ])('does not count as synced when %s is refused and the rest is delivered', async (_, refused) => {
        const { deliveries, obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await settle();
        server.reply = (sent) => (sent.path === refused ? refuse(400, 'VALIDATION_FAILED') : accept(sent));
        await sync.flush();
        expect(sync.status.get()).toMatchObject({ pendingWrites: 0, pendingDeliveryEvents: 0, lastSyncedAt: null });

        server.reply = accept;
        await obstacles.create(input);
        expect(sync.status.get().lastSyncedAt).not.toBeNull();
    });

    it('notifies listeners once per change', async () => {
        const { obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        await obstacles.create(input);
        const changed = vi.fn();
        sync.status.subscribe(changed);
        server.reply = accept;
        await sync.flush();
        expect(changed).toHaveBeenCalledTimes(2);
    });

    it('stays silent while there is nothing to send', async () => {
        const { sync } = setup();
        await settle();
        const changed = vi.fn();
        sync.status.subscribe(changed);
        await vi.advanceTimersByTimeAsync(SYNC_INTERVAL_MS * 3);
        expect(changed).not.toHaveBeenCalled();
        expect(sync.status.get().lastSyncedAt).toBeNull();
    });

    it('keeps the last refusal of a queued write and of a delivery', async () => {
        const { deliveries, obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        server.reply = () => refuse(400, 'VALIDATION_FAILED');
        await sync.flush();
        expect(sync.status.get()).toMatchObject({ pendingWrites: 0, lastSyncedAt: null, lastError: { code: 'VALIDATION_FAILED' } });

        server.reply = () => refuse(409, 'VISIT_ID_TAKEN');
        await deliveries.start({ destination: HOUSE });
        await settle();
        expect(sync.status.get()).toMatchObject({ pendingDeliveryEvents: 0, lastError: { code: 'VISIT_ID_TAKEN' } });
    });

    it('does not report transient failures', async () => {
        const { obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        server.reply = () => refuse(503, 'UNAVAILABLE');
        await sync.flush();
        expect(sync.status.get()).toMatchObject({ pendingWrites: 1, lastError: null });
    });

    it('follows changes made by another client on the same storage', async () => {
        const { obstacles, open } = setup(offline);
        const other = open();
        await obstacles.create(input);
        expect(other.sync.status.get().pendingWrites).toBe(1);
        expect(other.obstacles.pending.get()).toHaveLength(1);
    });
});

describe('clear', () => {
    it('removes everything, stops location updates and resets the status', async () => {
        const { deliveries, location, obstacles, server, storage, sync, samples } = setup(offline);
        await obstacles.create(input);
        server.reply = () => refuse(400, 'VALIDATION_FAILED');
        await sync.flush();
        server.reply = offline;
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(250));
        expect(storage.data.size).toBeGreaterThan(3);

        await sync.clear();

        expect(storage.data.size).toBe(0);
        expect(location.mode).toBeNull();
        expect(deliveries.current.get()).toBeNull();
        expect(obstacles.pending.get()).toEqual([]);
        expect(sync.status.get()).toEqual({
            pendingWrites: 0,
            pendingDeliveryEvents: 0,
            pendingTrackPoints: 0,
            lastSyncedAt: null,
            lastError: null,
        });
    });

    it('cancels running requests, so late answers save nothing', async () => {
        const { deliveries, obstacles, server, storage, sync } = setup(hang);
        const created = obstacles.create(input);
        const found = expect(obstacles.search({ type: 'radius', center: HOUSE, radiusM: 100 })).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
        await deliveries.start({ destination: HOUSE });
        await settle();
        expect(server.sent).toHaveLength(3);

        await sync.clear();

        expect(await created).toMatchObject({ status: 'queued' });
        await found;
        await settle();
        expect(server.sent.every(({ signal }) => signal.aborted)).toBe(true);
        expect(server.sent).toHaveLength(3);
        expect(storage.data.size).toBe(0);
    });

    it('leaves nothing behind when an answer arrives just before', async () => {
        const { obstacles, server, storage, sync } = setup(offline);
        await obstacles.create(input);
        server.reply = accept;
        const set = storage.set;
        let clearing: Promise<void> | undefined;
        vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
            clearing ??= sync.clear();
            await set(key, value);
        });
        await sync.flush();
        await clearing;
        await settle();
        expect(storage.data.size).toBe(0);
        expect(sync.status.get().lastSyncedAt).toBeNull();
    });

    it('leaves the client usable, also when it is called twice', async () => {
        const { obstacles, server, storage, sync } = setup(offline);
        await obstacles.create(input);
        const first = sync.clear();
        void obstacles.create(input);
        await Promise.all([first, sync.clear()]);
        expect(storage.data.size).toBe(0);

        server.reply = accept;
        expect(await obstacles.create(input)).toMatchObject({ status: 'sent' });
        server.reply = offline;
        await obstacles.create(input);
        await sync.clear();
        expect(storage.data.size).toBe(0);
    });

    it('forgets a refused delivery', async () => {
        const { deliveries, sync } = setup(() => refuse(409, 'VISIT_ID_TAKEN'));
        await deliveries.start({ destination: HOUSE });
        await settle();
        expect(sync.status.get().lastError).not.toBeNull();
        await sync.clear();
        expect(sync.status.get().lastError).toBeNull();
    });

    it('does not touch the delivery of the next courier', async () => {
        const { context, deliveries, location, open, sync } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        context.destroy();
        const next = open('courier-2');
        await next.deliveries.start({ destination: HOUSE });

        await sync.clear();

        expect(location.mode).toBe('approach');
        expect(next.deliveries.current.get()).toMatchObject({ status: 'active' });
    });

    it('rejects when the storage fails, but stops location updates and sends again', async () => {
        const { deliveries, location, obstacles, server, storage, sync } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(storage, 'remove').mockRejectedValue(new Error('disk error'));
        await expect(sync.clear()).rejects.toThrow('disk error');
        expect(location.mode).toBeNull();

        server.reply = accept;
        expect(await obstacles.create(input)).toMatchObject({ status: 'sent' });
    });

    it('removes what it can when the storage fails, and shows what is left', async () => {
        const { deliveries, obstacles, storage, sync, samples } = setup(offline);
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(250));
        const remove = vi.spyOn(storage, 'remove').mockImplementation(async (key) => {
            if (key.endsWith('write-queue')) throw new Error('disk error');
            storage.data.delete(key);
        });
        await expect(sync.clear()).rejects.toThrow('disk error');
        expect([...storage.data.keys()]).toEqual(['assuredd:default', 'assuredd:default:write-queue']);
        expect(sync.status.get()).toMatchObject({ pendingWrites: 1, pendingDeliveryEvents: 0, pendingTrackPoints: 0 });

        remove.mockRestore();
        await sync.clear();
        expect(storage.data.size).toBe(0);
        expect(sync.status.get().pendingWrites).toBe(0);
    });

    it('stops location updates first, also when the storage hangs', async () => {
        const { deliveries, location, storage, sync } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(storage, 'remove').mockImplementation(() => new Promise(() => {}));
        void sync.clear();
        await settle();
        expect(location.mode).toBeNull();
    });

    it('keeps location updates off when a batch is processed during a clear that fails', async () => {
        const { deliveries, location, storage, sync, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(storage, 'remove').mockRejectedValue(new Error('disk error'));
        const clearing = sync.clear();
        const processing = deliveries.processLocations(samples(1));
        await expect(clearing).rejects.toThrow('disk error');
        await processing;
        await settle();
        expect(location.mode).toBeNull();

        await deliveries.resume();
        expect(location.mode).toBe('near');
    });

    it('does not start a delivery that was waiting for the permission', async () => {
        const { deliveries, location, storage, sync } = setup(offline);
        let allow = () => {};
        vi.spyOn(location, 'permission').mockImplementation(() => new Promise((resolve) => (allow = () => resolve('always'))));
        const starting = expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('sync.clear()');
        await settle();
        await sync.clear();
        allow();
        await starting;
        await settle();
        expect(location.mode).toBeNull();
        expect(storage.data.size).toBe(0);
    });

    it('does not turn location updates on when a start is being saved and the storage fails', async () => {
        const { deliveries, location, storage, sync } = setup(offline);
        const set = storage.set;
        let save = () => {};
        vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
            if (key.endsWith('deliveries')) await new Promise<void>((resolve) => (save = resolve));
            await set(key, value);
        });
        vi.spyOn(storage, 'remove').mockRejectedValue(new Error('disk error'));
        const starting = expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('sync.clear()');
        await settle();
        const clearing = expect(sync.clear()).rejects.toThrow('disk error');
        save();
        await Promise.all([starting, clearing]);
        await settle();
        expect(location.mode).toBeNull();
        expect(location.calls).not.toContain('start:approach');
    });

    it('rejects a start when it is called while location updates are being turned on', async () => {
        const { deliveries, location, sync } = setup(offline);
        const start = location.start;
        let turnOn = () => {};
        vi.spyOn(location, 'start').mockImplementation(async (mode) => {
            await new Promise<void>((resolve) => (turnOn = resolve));
            await start(mode);
        });
        const starting = expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('sync.clear()');
        await settle();
        const clearing = sync.clear();
        turnOn();
        await Promise.all([starting, clearing]);
        expect(location.mode).toBeNull();
    });

    it('does not turn off the delivery that another client starts later', async () => {
        const { deliveries, location, open, samples, sync } = setup(offline);
        const other = open();
        await deliveries.start({ destination: HOUSE });
        await sync.clear();
        await other.deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));
        expect(location.mode).toBe('near');
    });

    it('turns location updates on for a new delivery after a clear that failed', async () => {
        const { clock, deliveries, location, samples, storage, sync } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(storage, 'remove').mockRejectedValue(new Error('disk error'));
        await expect(sync.clear()).rejects.toThrow('disk error');
        clock.advance(13 * 60 * 60 * 1_000);
        expect(await deliveries.start({ destination: HOUSE })).toMatchObject({ status: 'started' });
        await deliveries.processLocations(samples(1));
        expect(location.mode).toBe('near');
    });

    it('forgets when the data of the courier was synced', async () => {
        const { obstacles, sync } = setup();
        await obstacles.create(input);
        expect(sync.status.get().lastSyncedAt).not.toBeNull();
        await sync.clear();
        expect(sync.status.get().lastSyncedAt).toBeNull();
    });

    it('never says "started" about a delivery that was cleared', async () => {
        for (let ticks = 0; ticks < 40; ticks++) {
            const { deliveries, location, sync } = setup(offline);
            const starting = deliveries.start({ destination: HOUSE }).then(({ status }) => status, () => 'rejected');
            for (let i = 0; i < ticks; i++) await Promise.resolve();
            await sync.clear();
            const answer = await starting;
            await settle();
            expect(location.mode).toBeNull();
            expect(deliveries.current.get()).toBeNull();
            if (ticks < 5) expect(answer).toBe('rejected');
        }
    });

    it('keeps a delivery and a write that come after the call', async () => {
        const { deliveries, location, obstacles, server, sync } = setup(hang);
        void obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await settle();
        server.reply = accept;
        const clearing = sync.clear();
        const started = deliveries.start({ destination: HOUSE });
        const created = obstacles.create(input);
        await clearing;
        expect(await started).toMatchObject({ status: 'started' });
        expect(await created).toMatchObject({ status: 'sent' });
        await settle();
        expect(location.mode).toBe('approach');
        expect(deliveries.current.get()).toMatchObject({ status: 'active' });
        expect(sync.status.get()).toMatchObject({ pendingWrites: 0, pendingDeliveryEvents: 0 });
    });

    it.each(['search', 'create'] as const)('cancels a running %s of another client on the same storage', async (call) => {
        const { open, server, storage, sync } = setup(offline);
        const other = open();
        let answer = () => {};
        server.reply = () => new Promise((resolve) => (answer = () => resolve(json(200, { items: [fakeObstacle(1)] }))));
        const running =
            call === 'search' ? other.obstacles.search({ type: 'radius', center: HOUSE, radiusM: 100 }) : other.obstacles.create(input);
        const outcome = running.then((value) => value, (error: unknown) => error);
        await settle();
        await sync.clear();
        answer();
        expect(await outcome).toMatchObject(call === 'search' ? { code: 'NETWORK_ERROR' } : { status: 'queued' });
        await settle();
        expect(storage.data.size).toBe(0);
    });

    it('saves nothing old, whenever it is called while answers arrive', async () => {
        for (let ticks = 0; ticks < 60; ticks++) {
            const { deliveries, obstacles, open, samples, server, storage, sync } = setup(offline);
            const other = open();
            await deliveries.start({ destination: HOUSE });
            await deliveries.processLocations(samples(1));
            await obstacles.create(input);
            await settle();
            server.reply = (sent) => (sent.method === 'GET' ? json(200, { items: [fakeObstacle(2)] }) : accept(sent));
            const work = [
                sync.flush(),
                other.sync.flush(),
                obstacles.search({ type: 'radius', center: HOUSE, radiusM: 100 }).catch(() => []),
                other.obstacles.search({ type: 'radius', center: HOUSE, radiusM: 100 }).catch(() => []),
            ];
            for (let i = 0; i < ticks; i++) await Promise.resolve();
            const clearing = sync.clear();
            const sentBefore = server.sent.length;
            await clearing;
            await Promise.all(work);
            await settle();
            expect({ ticks, keys: [...storage.data] }).toEqual({ ticks, keys: [] });
            expect(sync.status.get()).toEqual({
                pendingWrites: 0,
                pendingDeliveryEvents: 0,
                pendingTrackPoints: 0,
                lastSyncedAt: null,
                lastError: null,
            });
            expect(server.sent).toHaveLength(sentBefore);
        }
    });

    it('never shows the data as synced on the way', async () => {
        const { deliveries, obstacles, server, sync } = setup(offline);
        await obstacles.create(input);
        await deliveries.start({ destination: HOUSE });
        await settle();
        server.reply = (sent) => (sent.path === '/v1/visits' ? offline(sent) : accept(sent));
        await sync.flush();
        const seen: unknown[] = [];
        sync.status.subscribe(() => seen.push(sync.status.get().lastSyncedAt));
        await sync.clear();
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((value) => value === null)).toBe(true);
    });

    it('works together with destroy(), in any order', async () => {
        const { context, deliveries, location, storage, sync } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        const clearing = sync.clear();
        context.destroy();
        await clearing;
        await settle();
        expect(storage.data.size).toBe(0);
        expect(location.mode).toBeNull();
        await sync.clear();
        expect(vi.getTimerCount()).toBe(0);
    });
});
