import type { LngLat, RouteChangeReason, RoutePlan } from '@app/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AssureddClientOptions, createClientContext } from './client';
import { createHttpClient } from './http';
import { createNotifier } from './notifier';
import { mergeReasons, POSITION_POLL_INTERVAL_MS, ROUTE_CHECK_INTERVAL_MS, ROUTE_RETRY_INTERVAL_MS, SLOW_CHECK_MS } from './route-watcher';
import { createRoutesModule } from './routes';
import { createFakeServer, createTestSetup, fakeObstacle, json, offline, refuse, type Reply, type SentRequest } from './testing';
import { createWriteQueue } from './write-queue';

const from: LngLat = [30.5, 50.4];
const to: LngLat = [30.51, 50.41];
const avoided = (number: number) => {
    const { id, kind, comment, center } = fakeObstacle(number);
    return { id, kind, comment, center };
};
const plan = (version: string, overrides: Partial<RoutePlan> = {}): RoutePlan => ({
    geometry: { type: 'LineString', coordinates: [from, to] },
    distanceM: 500,
    durationS: 400,
    destination: { point: to, source: 'address', entranceId: null },
    avoided: [],
    warnings: [],
    version,
    ...overrides,
});
const added = (number: number): RouteChangeReason => ({ type: 'obstacle_added', obstacle: avoided(number) });
const removed = (number: number): RouteChangeReason => ({ type: 'obstacle_removed', obstacleId: fakeObstacle(number).id });
const moved: RouteChangeReason = { type: 'destination_changed' };

const unchanged = () => json(200, { status: 'unchanged' });
const changed = (next: RoutePlan, ...reasons: RouteChangeReason[]) => json(200, { status: 'changed', plan: next, reasons });
const isCheck = (sent: SentRequest) => sent.path === '/v1/routes/check';
const hang: Reply = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
const later = (ms: number, answer: () => Response): Promise<Response> => new Promise((resolve) => setTimeout(() => resolve(answer()), ms));

function serve(answers: { build?: Reply; check?: Reply; write?: Reply }): Reply {
    return (sent) => {
        if (isCheck(sent)) return (answers.check ?? unchanged)(sent);
        if (sent.path === '/v1/routes') return (answers.build ?? (() => json(200, plan('v1'))))(sent);
        return (answers.write ?? (() => json(201, fakeObstacle(1))))(sent);
    };
}

function setup(reply: Reply = serve({}), overrides: Partial<AssureddClientOptions> = {}) {
    const base = createTestSetup();
    const logger = { warn: vi.fn(), error: vi.fn() };
    const context = createClientContext({ ...base.options, logger, ...overrides });
    const server = createFakeServer(reply);
    const http = createHttpClient(context, server.fetch);
    const queue = createWriteQueue(context, http);
    const serverChanges = createNotifier();
    queue.onApplied(() => serverChanges.notify());
    const routes = createRoutesModule(context, http, serverChanges);
    const write = () => queue.submit({ type: 'vote_obstacle', obstacleId: fakeObstacle(1).id, vote: 'still_relevant' });
    const count = (path: string) => server.sent.filter((sent) => sent.path === path).length;
    return { routes, server, queue, context, logger, network: base.network, write, builds: () => count('/v1/routes'), checks: () => count('/v1/routes/check') };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function watching(reply?: Reply, overrides?: Partial<AssureddClientOptions>) {
    const all = setup(reply, overrides);
    const position = { current: from as LngLat | null };
    const watcher = all.routes.watch({ to, from: () => position.current });
    await pass(0);
    return { ...all, watcher, position };
}

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('routes.build', () => {
    it('sends the points and returns the plan or the error of the server', async () => {
        const { routes, server } = setup();
        expect(await routes.build({ from, to })).toEqual(plan('v1'));
        await routes.build({ from, to, useEntrance: false });
        expect(server.sent.map((sent) => [sent.method, sent.path, JSON.parse(sent.body!)])).toEqual([
            ['POST', '/v1/routes', { from, to }],
            ['POST', '/v1/routes', { from, to, useEntrance: false }],
        ]);

        server.reply = () => json(422, { code: 'ROUTE_BLOCKED', message: 'Blocked', obstacleIds: ['x'] });
        await expect(routes.build({ from, to })).rejects.toMatchObject({ code: 'ROUTE_BLOCKED', details: { obstacleIds: ['x'] } });
    });
});

describe('routes.watch', () => {
    it('builds the route at once, then checks it every 25 s from the current position', async () => {
        const first = plan('v1', { avoided: [avoided(3)] });
        const { routes, server, checks } = setup(serve({ build: () => json(200, first) }));
        let position = from;
        const watcher = routes.watch({ to, from: () => position, useEntrance: false });
        expect(watcher.state.get()).toEqual({ status: 'loading', plan: null, error: null, notice: null, isUpdating: false });

        await pass(0);
        expect(watcher.state.get()).toEqual({ status: 'ready', plan: first, error: null, notice: null, isUpdating: false });

        position = [30.505, 50.405];
        await pass(ROUTE_CHECK_INTERVAL_MS - 1);
        expect(checks()).toBe(0);
        await pass(1);
        expect(JSON.parse(server.sent.at(-1)!.body!)).toEqual({
            from: position,
            to,
            useEntrance: false,
            known: { version: 'v1', avoidedObstacleIds: [avoided(3).id] },
        });
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(checks()).toBe(2);
    });

    it('does not notify when nothing changed', async () => {
        const { watcher, checks } = await watching();
        const listener = vi.fn();
        watcher.state.subscribe(listener);
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(checks()).toBe(1);
        expect(listener).not.toHaveBeenCalled();
    });

    it('takes the new route and collects the reasons until the notice is dismissed', async () => {
        const { watcher, server } = await watching();
        server.reply = serve({ check: () => changed(plan('v2'), added(1)) });
        await pass(ROUTE_CHECK_INTERVAL_MS);
        server.reply = serve({ check: () => changed(plan('v3'), added(2)) });
        await pass(ROUTE_CHECK_INTERVAL_MS);

        expect(watcher.state.get()).toMatchObject({ status: 'ready', plan: { version: 'v3' }, notice: [added(1), added(2)] });
        watcher.dismissNotice();
        expect(watcher.state.get()).toMatchObject({ plan: { version: 'v3' }, notice: null });

        server.reply = serve({ check: () => changed(plan('v4'), removed(1)) });
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get().notice).toEqual([removed(1)]);
    });

    it('waits for the position before the first route', async () => {
        const { routes, builds } = setup();
        let position: LngLat | null = null;
        const watcher = routes.watch({ to, from: () => position });
        await pass(3 * POSITION_POLL_INTERVAL_MS);
        expect(builds()).toBe(0);
        expect(watcher.state.get().status).toBe('loading');

        position = from;
        await pass(POSITION_POLL_INTERVAL_MS);
        expect(watcher.state.get().status).toBe('ready');
    });

    it('skips checks while the position is lost, and survives a failing position source', async () => {
        const { watcher, position, checks } = await watching();
        position.current = null;
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(checks()).toBe(0);
        position.current = from;
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(checks()).toBe(1);
        expect(watcher.state.get().status).toBe('ready');

        const broken = setup();
        broken.routes.watch({
            to,
            from: () => {
                throw new Error('no GPS');
            },
        });
        await pass(POSITION_POLL_INTERVAL_MS);
        expect(broken.logger.error).toHaveBeenCalledTimes(2);
    });

    it.each<[string, Reply]>([
        ['no connection', offline],
        ['a 503', () => refuse(503, 'ROUTING_UNAVAILABLE')],
        ['a 429', () => refuse(429, 'TOO_MANY_REQUESTS')],
    ])('keeps the last route on %s', async (_, check) => {
        const { watcher, server } = await watching();
        const before = watcher.state.get();
        server.reply = serve({ check });
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get()).toBe(before);
    });

    it('shows a real route error, keeps checking and recovers', async () => {
        const { watcher, server } = await watching(serve({ check: () => refuse(422, 'ROUTE_BLOCKED') }));
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get()).toMatchObject({ status: 'error', error: { code: 'ROUTE_BLOCKED' }, plan: { version: 'v1' } });

        server.reply = offline;
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get().error).toMatchObject({ code: 'ROUTE_BLOCKED' });

        server.reply = serve({ check: unchanged });
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get()).toMatchObject({ status: 'ready', error: null, plan: { version: 'v1' } });
    });

    it('tries the first route again: soon after a lost connection, at the usual pace after a real error', async () => {
        const { watcher, server, builds } = await watching(offline);
        expect(watcher.state.get()).toMatchObject({ status: 'error', plan: null, error: { code: 'NETWORK_ERROR' } });

        server.reply = serve({ build: () => refuse(404, 'ROUTE_NOT_FOUND') });
        await pass(ROUTE_RETRY_INTERVAL_MS);
        expect(watcher.state.get()).toMatchObject({ status: 'error', error: { code: 'ROUTE_NOT_FOUND' } });
        await pass(ROUTE_RETRY_INTERVAL_MS);
        expect(builds()).toBe(2);

        server.reply = serve({});
        await pass(ROUTE_CHECK_INTERVAL_MS - ROUTE_RETRY_INTERVAL_MS);
        expect(watcher.state.get()).toMatchObject({ status: 'ready', error: null, plan: { version: 'v1' } });
    });

    it('checks when the network returns, and starts the 25 s again', async () => {
        const { watcher, server, network, checks } = await watching(offline);
        server.reply = serve({});
        network.setOnline(false);
        await pass(0);
        expect(watcher.state.get().status).toBe('error');
        network.setOnline(true);
        await pass(0);
        expect(watcher.state.get().status).toBe('ready');

        await pass(ROUTE_CHECK_INTERVAL_MS - 1);
        network.setOnline(false);
        network.setOnline(true);
        await pass(ROUTE_CHECK_INTERVAL_MS - 1);
        expect(checks()).toBe(1);
    });

    it('ignores repeated reports that the network is there', async () => {
        const { network, checks } = await watching();
        for (let i = 0; i < 10; i++) {
            network.setOnline(true);
            await pass(100);
        }
        expect(checks()).toBe(1);
    });

    it('drops a request sent over a dead connection and asks again when the network returns', async () => {
        const { watcher, server, network, checks } = await watching();
        server.reply = hang;
        network.setOnline(false);
        await pass(ROUTE_CHECK_INTERVAL_MS + 5_000);
        const dead = server.sent.at(-1)!;
        server.reply = serve({ check: () => changed(plan('v2'), added(1)) });

        network.setOnline(true);
        await pass(0);
        expect(dead.signal.aborted).toBe(true);
        expect(checks()).toBe(2);
        expect(watcher.state.get()).toMatchObject({ status: 'ready', plan: { version: 'v2' }, isUpdating: false });
    });

    it('asks again at once when checkNow() joined a check that failed, but only once', async () => {
        const { watcher, server, checks } = await watching(serve({ check: () => later(50, () => refuse(503, 'INTERNAL_ERROR')) }));
        void watcher.checkNow();
        const joined = watcher.checkNow();
        await pass(50);
        expect(checks()).toBe(2);
        await pass(50);
        await joined;
        await pass(1_000);
        expect(checks()).toBe(2);

        server.reply = serve({ check: () => later(50, unchanged) });
        void watcher.checkNow();
        void watcher.checkNow();
        await pass(1_000);
        expect(checks()).toBe(3);
    });

    it('checks as soon as the position is back when a check had to be skipped', async () => {
        const { write, position, checks } = await watching();
        position.current = null;
        await write();
        await pass(3 * POSITION_POLL_INTERVAL_MS);
        expect(checks()).toBe(0);
        position.current = from;
        await pass(POSITION_POLL_INTERVAL_MS);
        expect(checks()).toBe(1);
    });

    it('shows that the courier is signed out but keeps the route, and recovers after signing in', async () => {
        const { watcher, server } = await watching(serve({ check: () => refuse(401, 'UNAUTHORIZED') }));
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get()).toMatchObject({ status: 'error', error: { code: 'UNAUTHORIZED' }, plan: { version: 'v1' } });

        server.reply = serve({});
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get()).toMatchObject({ status: 'ready', error: null });
    });

    it('does not call the courier signed out when the token provider only fails', async () => {
        const auth = { getAccessToken: async () => 'token' };
        const { watcher } = await watching(serve({}), { auth });
        auth.getAccessToken = async () => {
            throw new TypeError('Network request failed');
        };
        const before = watcher.state.get();
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(watcher.state.get()).toBe(before);
    });

    it('asks a signed-out courier for a token every 25 s, not every 5 s', async () => {
        const refreshAccessToken = vi.fn(async () => null);
        await watching(serve({}), { auth: { getAccessToken: async () => null, refreshAccessToken } });
        await pass(4 * ROUTE_CHECK_INTERVAL_MS - 1);
        expect(refreshAccessToken).toHaveBeenCalledTimes(4);
    });

    it('goes on after a token provider that never answered', async () => {
        let isHanging = false;
        const auth = { getAccessToken: () => (isHanging ? new Promise<string>(() => {}) : Promise.resolve('token')) };
        const { watcher, checks } = await watching(serve({}), { auth });
        isHanging = true;
        await pass(ROUTE_CHECK_INTERVAL_MS + 15_000);
        expect(watcher.state.get()).toMatchObject({ status: 'ready', isUpdating: false });
        isHanging = false;
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(checks()).toBe(1);
    });

    it('logs an unexpected failure instead of passing it off as an answer of the server', async () => {
        const logger = { warn: vi.fn(), error: vi.fn() };
        const failing = createRoutesModule(
            createClientContext({ ...createTestSetup().options, logger }),
            { request: () => Promise.reject(new RangeError('bug')), interruptQueued: () => {} },
            createNotifier(),
        );
        const watcher = failing.watch({ to, from: () => from });
        await pass(0);
        expect(watcher.state.get()).toMatchObject({ status: 'error', error: { code: 'INTERNAL_ERROR', status: null } });
        expect(logger.error).toHaveBeenCalledOnce();
    });

    it('checks right after a write reaches the server and shows it at once', async () => {
        const { watcher, server, write, queue, checks } = await watching(serve({ write: offline }));
        await write();
        await pass(0);
        expect(checks()).toBe(0);

        server.reply = serve({ check: () => later(100, () => changed(plan('v2'), added(1))) });
        await queue.flush();
        expect(watcher.state.get().isUpdating).toBe(true);
        await pass(100);
        expect(watcher.state.get()).toMatchObject({ plan: { version: 'v2' }, isUpdating: false });
    });

    it('checks once more when a write arrives during a check, whose answer may be outdated', async () => {
        let isWritten = false;
        const { watcher, write, checks } = await watching(
            serve({
                check: () => {
                    const answer = isWritten ? () => changed(plan('v2'), added(1)) : unchanged;
                    return later(50, answer);
                },
                write: () => {
                    isWritten = true;
                    return json(200, fakeObstacle(1));
                },
            }),
        );
        const updating: boolean[] = [];
        watcher.state.subscribe(() => updating.push(watcher.state.get().isUpdating));
        const versionWhenDone = watcher.checkNow().then(() => watcher.state.get().plan?.version);
        await pass(10);
        await write();
        await pass(100);

        expect(checks()).toBe(2);
        expect(await versionWhenDone).toBe('v2');
        expect(updating).toEqual([true, false]);
    });

    it('stops showing "updating" when the position is lost before the second check', async () => {
        const { watcher, write, position } = await watching(serve({ check: () => later(50, unchanged) }));
        void watcher.checkNow();
        await write();
        position.current = null;
        await pass(50);
        expect(watcher.state.get()).toMatchObject({ status: 'ready', isUpdating: false });
    });

    it('still checks after a write when checkNow() joins the same check later', async () => {
        const { watcher, write, checks } = await watching(serve({ check: () => later(50, unchanged) }));
        void watcher.checkNow();
        await write();
        void watcher.checkNow();
        await pass(100);
        expect(checks()).toBe(2);
    });

    it('never misses a write, whenever it arrives around the end of a check', async () => {
        for (let ticks = 0; ticks < 60; ticks++) {
            const { watcher, write, checks } = await watching();
            const check = watcher.checkNow();
            for (let i = 0; i < ticks; i++) await Promise.resolve();
            const before = checks();
            await write();
            await pass(0);
            await check;
            expect(checks()).toBeGreaterThan(before === 0 ? 0 : 1);
            expect(watcher.state.get().isUpdating).toBe(false);
            watcher.stop();
        }
    });

    it('joins a check that is already running', async () => {
        const { watcher, checks } = await watching(serve({ check: () => later(50, unchanged) }));
        const both = [watcher.checkNow(), watcher.checkNow()];
        expect(both[0]).toBe(both[1]);
        await pass(50);
        await Promise.all(both);
        expect(checks()).toBe(1);
    });

    it('shows "updating" only when a check takes longer than 400 ms', async () => {
        const { watcher, server } = await watching(serve({ check: () => later(SLOW_CHECK_MS - 1, unchanged) }));
        const seen: boolean[] = [];
        watcher.state.subscribe(() => seen.push(watcher.state.get().isUpdating));
        await pass(ROUTE_CHECK_INTERVAL_MS + SLOW_CHECK_MS);
        expect(seen).toEqual([]);

        server.reply = serve({ check: () => later(SLOW_CHECK_MS + 100, unchanged) });
        await pass(ROUTE_CHECK_INTERVAL_MS + SLOW_CHECK_MS + 100);
        expect(seen).toEqual([true, false]);
    });

    it('does not show "updating" while the first route loads or the position is missing', async () => {
        const { watcher } = await watching(serve({ build: () => later(1_000, () => json(200, plan('v1'))) }));
        await pass(SLOW_CHECK_MS + 1);
        expect(watcher.state.get()).toMatchObject({ status: 'loading', isUpdating: false });
        await pass(1_000);

        const lost = await watching();
        lost.position.current = null;
        await lost.write();
        await pass(0);
        expect(lost.watcher.state.get().isUpdating).toBe(false);
    });

    it('ends with stop(): cancels the request, ignores its answer and leaves no timers or listeners', async () => {
        const { watcher, server, network, write, checks } = await watching(serve({ check: () => later(500, () => changed(plan('v2'), moved)) }));
        const check = watcher.checkNow();
        await pass(SLOW_CHECK_MS);
        expect(watcher.state.get().isUpdating).toBe(true);

        watcher.stop();
        watcher.stop();
        expect(server.sent.at(-1)!.signal.aborted).toBe(true);
        await pass(500);
        await check;
        expect(watcher.state.get()).toMatchObject({ status: 'ready', plan: { version: 'v1' }, isUpdating: false });
        expect(network.listenerCount).toBe(0);

        await write();
        await watcher.checkNow();
        await pass(2 * ROUTE_CHECK_INTERVAL_MS);
        expect(checks()).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stops every watcher with the client even when the network monitor of the host throws', async () => {
        const network = {
            subscribe: () => () => {
                throw new Error('listener is gone');
            },
        };
        const { routes, server, context, logger } = setup(serve({}), { platform: { ...createTestSetup().options.platform, network } });
        routes.watch({ to, from: () => from });
        routes.watch({ to, from: () => from });
        await pass(0);

        context.destroy();
        server.sent = [];
        await pass(4 * ROUTE_CHECK_INTERVAL_MS);
        expect(server.sent).toEqual([]);
        expect(vi.getTimerCount()).toBe(0);
        expect(logger.error).toHaveBeenCalledTimes(2);
    });

    it('works without network events when subscribing to them fails', async () => {
        const network = {
            subscribe: () => {
                throw new Error('no permission');
            },
        };
        const { watcher, logger } = await watching(serve({}), { platform: { ...createTestSetup().options.platform, network } });
        expect(watcher.state.get().status).toBe('ready');
        expect(logger.error).toHaveBeenCalledOnce();
    });

    it('stops with the client and does not start after it', async () => {
        const { routes, context, network, server } = await watching();
        context.destroy();
        expect(network.listenerCount).toBe(0);
        expect(vi.getTimerCount()).toBe(0);

        server.sent = [];
        routes.watch({ to, from: () => from });
        await pass(ROUTE_CHECK_INTERVAL_MS);
        expect(server.sent).toEqual([]);
        expect(network.listenerCount).toBe(0);
    });
});

describe('mergeReasons', () => {
    it('drops an obstacle that came and went, and keeps each reason once', () => {
        expect(mergeReasons(null, [added(1)])).toEqual([added(1)]);
        expect(mergeReasons([added(1), moved], [removed(1), added(2), moved])).toEqual([moved, added(2)]);
        expect(mergeReasons([added(1)], [removed(1)])).toBeNull();
        expect(mergeReasons([added(1)], [added(1)])).toEqual([added(1)]);
    });
});
