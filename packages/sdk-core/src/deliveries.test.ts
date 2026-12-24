import { type LngLat, StartVisitRequestSchema, TrackBatchRequestSchema, VisitEventRequestSchema } from '@app/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { type AssureddClientOptions, createClientContext } from './client';
import { createDeliveryTracking, PROCESSING_BUDGET_MS } from './deliveries';
import type { LocationSample } from './delivery-state';
import { createHttpClient } from './http';
import { LOCATION_TIMEOUT_MS } from './location-switch';
import type { LocationMode } from './platform';
import { createFakeServer, createTestSetup, json, offline, refuse, type Reply, type SentRequest } from './testing';

const HOUSE: LngLat = [30.5, 50.4];
const VISIT = '00000000-0000-4000-8000-000000000001';
const accept: Reply = ({ path }) => json(200, path.endsWith('/points') ? { accepted: 1, ignored: 0 } : { id: VISIT });

function setup(reply: Reply = accept, overrides: Partial<AssureddClientOptions> = {}) {
    const test = createTestSetup(overrides);
    const server = createFakeServer(reply);
    const open = () => {
        const { platform } = test.options;
        const location = platform.location && {
            start: (mode: LocationMode) => test.location.start(mode),
            stop: () => test.location.stop(),
            permission: () => test.location.permission(),
        };
        const context = createClientContext({ ...test.options, platform: { ...platform, location } });
        const { module, flush } = createDeliveryTracking(context, createHttpClient(context, server.fetch));
        return { context, deliveries: module, flush };
    };
    const sample = (overridesOfSample: Partial<LocationSample> = {}): LocationSample => ({
        longitude: 30.5,
        latitude: 50.401,
        accuracyM: 10,
        recordedAt: test.clock.now().toISOString(),
        ...overridesOfSample,
    });
    const samples = (count: number) =>
        Array.from({ length: count }, () => {
            test.clock.advance(1_000);
            return sample();
        });
    return { ...test, ...open(), server, open, sample, samples };
}

const pathOf = ({ path }: SentRequest) => path.replace(/^\/v1\/visits(\/[0-9a-f-]{36})?/, '') || '/';
const bodyOf = ({ body }: SentRequest) => JSON.parse(body!);
const eventsIn = (sent: SentRequest[]) => sent.filter((one) => pathOf(one) === '/events').map((one) => bodyOf(one).type);

afterEach(() => {
    vi.useRealTimers();
});

describe('starting a delivery', () => {
    it('starts location updates, shows the delivery and tells the server', async () => {
        const { deliveries, flush, location, server } = setup();

        const result = await deliveries.start({ destination: HOUSE, label: '  Khreshchatyk 1 ' });
        await flush();

        expect(result).toMatchObject({ status: 'started', delivery: { id: VISIT, status: 'active', label: 'Khreshchatyk 1' } });
        expect(deliveries.current.get()).toMatchObject({ id: VISIT, destination: HOUSE, unsent: { events: 0, points: 0 } });
        expect(location.calls).toEqual(['start:approach']);
        expect(server.sent).toHaveLength(1);
        expect(server.sent[0]).toMatchObject({ method: 'POST', path: '/v1/visits', key: `visit-${VISIT}` });
        expect(bodyOf(server.sent[0]!)).toEqual({
            id: VISIT,
            destination: HOUSE,
            label: 'Khreshchatyk 1',
            startedAt: '2026-01-01T00:00:00.000Z',
        });
    });

    it('works offline', async () => {
        const { deliveries, flush, server } = setup(offline);
        expect(await deliveries.start({ destination: HOUSE })).toMatchObject({ status: 'started', delivery: { label: null } });
        await flush();

        server.reply = accept;
        server.sent.length = 0;
        await flush();

        expect(server.sent.map(pathOf)).toEqual(['/']);
    });

    it('returns the running delivery instead of starting a second one', async () => {
        const { deliveries, location } = setup();
        await deliveries.start({ destination: HOUSE });

        expect(await deliveries.start({ destination: [30.6, 50.4] })).toMatchObject({
            status: 'already_active',
            delivery: { id: VISIT, destination: HOUSE },
        });
        expect(location.calls).toEqual(['start:approach']);
    });

    it('starts one delivery when start is called twice at once', async () => {
        const { deliveries, location } = setup();

        const results = await Promise.all([deliveries.start({ destination: HOUSE }), deliveries.start({ destination: HOUSE })]);

        expect(results.map(({ status }) => status)).toEqual(['started', 'already_active']);
        expect(results[1]).toMatchObject({ delivery: { id: deliveries.current.get()!.id } });
        expect(location.calls).toEqual(['start:approach']);
    });

    it('needs the location permission, "while using" is enough', async () => {
        const { deliveries, location, server } = setup();
        location.setPermission('denied');
        expect(await deliveries.start({ destination: HOUSE })).toEqual({ status: 'permission_denied' });
        expect(deliveries.current.get()).toBeNull();
        expect(server.sent).toEqual([]);

        location.setPermission('while_using');
        expect(await deliveries.start({ destination: HOUSE })).toMatchObject({ status: 'started' });
    });

    it('is unsupported without a location adapter', async () => {
        const base = createTestSetup();
        const { deliveries } = setup(accept, { platform: { storage: base.storage } });
        expect(await deliveries.start({ destination: HOUSE })).toEqual({ status: 'unsupported' });
        await deliveries.resume();
        await deliveries.cancel();
    });

    it('rejects an unusable destination', async () => {
        const { deliveries, location } = setup();
        await expect(deliveries.start({ destination: [NaN, 50.4] })).rejects.toThrow(TypeError);
        expect(location.calls).toEqual([]);
    });

    it('cancels the delivery when location updates cannot start', async () => {
        const { deliveries, flush, location, server } = setup();
        const start = vi.spyOn(location, 'start').mockRejectedValueOnce(new Error('no foreground service'));

        await expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('no foreground service');
        await flush();

        expect(deliveries.current.get()).toBeNull();
        expect(eventsIn(server.sent)).toEqual(['cancelled']);
        expect(location.calls).toEqual(['stop']);
        expect(await deliveries.start({ destination: HOUSE })).toMatchObject({ status: 'started' });
        expect(start).toHaveBeenCalledTimes(2);
    });

    it('cuts a label the server would refuse', async () => {
        const { deliveries, flush, server } = setup();
        await deliveries.start({ destination: HOUSE, label: 'x'.repeat(500) });
        await flush();
        expect(StartVisitRequestSchema.safeParse(bodyOf(server.sent[0]!)).success).toBe(true);
    });

    it('replaces a delivery forgotten for more than 12 hours', async () => {
        const { deliveries, flush, clock, server } = setup();
        await deliveries.start({ destination: HOUSE });
        clock.advance(12 * 3_600_000 + 1);

        expect(await deliveries.start({ destination: [30.6, 50.4] })).toMatchObject({ status: 'started' });
        await flush();

        expect(deliveries.current.get()).toMatchObject({ status: 'active', destination: [30.6, 50.4] });
        expect(eventsIn(server.sent)).toEqual(['cancelled']);
    });

    it('starts location updates even when late samples arrive during the start', async () => {
        const { deliveries, location, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        await deliveries.cancel();
        const before = location.calls.length;
        const late = samples(1);

        await Promise.all([deliveries.start({ destination: HOUSE }), ...Array.from({ length: 5 }, () => deliveries.processLocations(late))]);

        expect(location.calls.slice(before).filter((call) => call.startsWith('start')).length).toBeLessThanOrEqual(2);
        expect(location.mode).toBe('near');
    });

    it('starts the updates again when the previous stop failed', async () => {
        const { deliveries, location } = setup();
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(location, 'stop').mockRejectedValueOnce(new Error('busy'));
        await deliveries.cancel();

        await deliveries.start({ destination: HOUSE });

        expect(location.calls).toEqual(['start:approach', 'start:approach']);
    });
});

describe('processing locations', () => {
    it('records the way from the zone to the door and sends it in order', async () => {
        const { deliveries, flush, location, clock, server, sample, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations([sample({ latitude: 50.5 })]);
        expect(location.mode).toBe('approach');

        await deliveries.processLocations(samples(3));
        expect(location.mode).toBe('near');
        expect(deliveries.current.get()).toMatchObject({ arrivedAt: '2026-01-01T00:00:01.000Z', unsent: { events: 0, points: 0 } });

        clock.advance(60_000);
        await deliveries.markDoorReached();
        await flush();

        expect(deliveries.current.get()).toMatchObject({ status: 'completed', lastMetersSeconds: 62, unsent: { events: 0, points: 0 } });
        expect(location.calls).toEqual(['start:approach', 'start:near', 'stop']);
        expect(server.sent.map(pathOf)).toEqual(['/', '/events', '/points', '/events']);
        expect(eventsIn(server.sent)).toEqual(['arrived_at_house', 'reached_door']);
        for (const sent of server.sent) {
            const schema = { '/': StartVisitRequestSchema, '/events': VisitEventRequestSchema }[pathOf(sent)] ?? TrackBatchRequestSchema;
            expect(schema.safeParse(bodyOf(sent)).success).toBe(true);
        }
    });

    it('sends points in batches of up to 200', async () => {
        const { deliveries, server, samples } = setup();
        await deliveries.start({ destination: HOUSE });

        await deliveries.processLocations(samples(450));

        const batches = server.sent.filter((sent) => pathOf(sent) === '/points');
        expect(batches.map((sent) => bodyOf(sent).points.length)).toEqual([200, 200, 50]);
        expect(batches.map(({ key }) => key)).toEqual([
            `pts-${VISIT}-2026-01-01T00:00:01.000Z-200`,
            `pts-${VISIT}-2026-01-01T00:03:21.000Z-200`,
            `pts-${VISIT}-2026-01-01T00:06:41.000Z-50`,
        ]);
    });

    it('keeps everything recorded offline, across a restart, and repeats it with the same keys', async () => {
        const { deliveries, flush, server, samples, open } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(2));
        await deliveries.markDoorReached();
        await flush();
        expect(deliveries.current.get()).toMatchObject({ unsent: { events: 2, points: 2 } });
        const firstTry = server.sent[0]!;

        const restarted = open();
        server.sent.length = 0;
        server.reply = accept;
        await restarted.flush();

        expect(server.sent[0]).toMatchObject({ key: firstTry.key, body: firstTry.body });
        expect(server.sent.map(pathOf)).toEqual(['/', '/events', '/events', '/points']);
        expect(restarted.deliveries.current.get()).toMatchObject({ status: 'completed', unsent: { events: 0, points: 0 } });
    });

    it('repeats a batch whose answer was lost with the same key and body', async () => {
        const { deliveries, flush, server, samples } = setup((sent) => (sent.path.endsWith('/points') ? offline(sent) : accept(sent)));
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(2));
        await flush();

        const [first, second] = server.sent.filter((sent) => pathOf(sent) === '/points');
        expect(second).toMatchObject({ key: first!.key, body: first!.body });
    });

    it('does not lose points recorded while a batch is being sent', async () => {
        const { deliveries, flush, server, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        await flush();
        let answer = () => {};
        server.reply = (sent) => (sent.path.endsWith('/points') ? new Promise((resolve) => (answer = () => resolve(accept(sent)))) : accept(sent));

        const first = deliveries.processLocations(samples(2));
        await vi.waitFor(() => expect(server.sent.at(-1)!.path).toContain('/points'));
        const second = deliveries.processLocations(samples(1));
        await vi.waitFor(() => expect(deliveries.current.get()!.unsent.points).toBe(3));
        server.reply = accept;
        answer();
        await Promise.all([first, second]);

        const sizes = server.sent.filter((sent) => pathOf(sent) === '/points').map((sent) => bodyOf(sent).points.length);
        expect(sizes).toEqual([2, 1]);
        expect(deliveries.current.get()).toMatchObject({ unsent: { events: 0, points: 0 } });
    });

    it('leaves the updates stopped when the delivery ends while they are being switched', async () => {
        const { deliveries, location, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        const start = location.start;
        let release = () => {};
        const switching = vi.spyOn(location, 'start').mockImplementationOnce(async (mode) => {
            await new Promise<void>((resolve) => (release = resolve));
            await start(mode);
        });

        const processing = deliveries.processLocations(samples(1));
        await vi.waitFor(() => expect(switching).toHaveBeenCalledOnce());
        const finishing = deliveries.markDoorReached();
        await vi.waitFor(() => expect(deliveries.current.get()).toMatchObject({ status: 'completed' }));
        release();
        await Promise.all([processing, finishing]);

        expect(location.calls).toEqual(['start:approach', 'start:near', 'stop']);
    });

    it('does not reopen a delivery finished while samples are processed', async () => {
        const { deliveries, flush, location, server, samples } = setup();
        await deliveries.start({ destination: HOUSE });

        await Promise.all([deliveries.processLocations(samples(2)), deliveries.markDoorReached(), deliveries.processLocations(samples(1))]);
        await flush();

        expect(deliveries.current.get()).toMatchObject({ status: 'completed' });
        expect(location.mode).toBeNull();
        expect(eventsIn(server.sent).filter((type) => type === 'reached_door')).toHaveLength(1);
    });

    it('works in a new process that was started only for the samples', async () => {
        const { deliveries, location, server, samples, open } = setup();
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));
        const calls = location.calls.length;

        await open().deliveries.processLocations(samples(2));

        expect(location.calls).toHaveLength(calls);
        expect(bodyOf(server.sent.at(-1)!).points).toHaveLength(2);
    });

    it('stops leftover updates when there is no active delivery', async () => {
        const { deliveries, location, server, samples } = setup();
        await deliveries.processLocations(samples(1));
        await deliveries.processLocations(samples(1));
        expect(location.calls).toEqual(['stop', 'stop']);
        expect(server.sent).toEqual([]);
    });

    it('cancels a forgotten delivery and stops the updates', async () => {
        const { deliveries, location, clock, server, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        clock.advance(12 * 3_600_000);

        await deliveries.processLocations(samples(1));

        expect(deliveries.current.get()).toMatchObject({ status: 'cancelled' });
        expect(location.mode).toBeNull();
        expect(eventsIn(server.sent)).toEqual(['cancelled']);
    });

    it('keeps recording when the precise mode fails and tries it again', async () => {
        const { deliveries, location, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(location, 'start').mockRejectedValueOnce(new Error('busy'));

        await deliveries.processLocations(samples(1));
        expect(location.mode).toBe('approach');
        await deliveries.processLocations(samples(1));

        expect(location.mode).toBe('near');
    });

    it('does not hold a background task longer than its budget', async () => {
        const { deliveries, server, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        vi.useFakeTimers();
        server.reply = (sent) => new Promise((resolve) => setTimeout(() => resolve(accept(sent)), 6_000));
        const finished = vi.fn();

        const work = deliveries.processLocations(samples(1)).then(finished);
        await vi.advanceTimersByTimeAsync(PROCESSING_BUDGET_MS - 1);
        expect(finished).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(finished).toHaveBeenCalledOnce();
        await work;
    });

    it('fails when the samples cannot be saved', async () => {
        const { deliveries, storage, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(storage, 'set').mockRejectedValue(new Error('disk is full'));
        await expect(deliveries.processLocations(samples(1))).rejects.toThrow('disk is full');
    });
});

describe('finishing, dismissing and resuming', () => {
    it('cancels a delivery', async () => {
        const { deliveries, flush, location, server } = setup();
        await deliveries.start({ destination: HOUSE });
        await deliveries.cancel();
        await deliveries.markDoorReached();
        await flush();

        expect(deliveries.current.get()).toMatchObject({ status: 'cancelled', doorAt: null });
        expect(location.mode).toBeNull();
        expect(eventsIn(server.sent)).toEqual(['cancelled']);
    });

    it('cancels a forgotten delivery instead of completing it', async () => {
        const { deliveries, clock, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));
        clock.advance(13 * 3_600_000);
        await deliveries.markDoorReached();
        expect(deliveries.current.get()).toMatchObject({ status: 'cancelled', doorAt: null, lastMetersSeconds: null });
    });

    it('finishes even when the updates cannot be stopped', async () => {
        const { deliveries, location } = setup();
        await deliveries.start({ destination: HOUSE });
        vi.spyOn(location, 'stop').mockRejectedValueOnce(new Error('busy'));
        await deliveries.markDoorReached();
        expect(deliveries.current.get()).toMatchObject({ status: 'completed' });
    });

    it('dismisses only a finished delivery and still sends its data', async () => {
        const { deliveries, flush, server, storage } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.dismiss();
        expect(deliveries.current.get()).toMatchObject({ status: 'active' });

        await deliveries.markDoorReached();
        await deliveries.dismiss();
        expect(deliveries.current.get()).toBeNull();
        await flush();

        server.reply = accept;
        await flush();
        expect(eventsIn(server.sent)).toEqual(['reached_door']);
        expect(JSON.parse(storage.data.get('assuredd:default:deliveries')!).data).toEqual({ currentId: null, visits: {} });
    });

    it('shows and resumes an active delivery after a restart', async () => {
        const { deliveries, location, samples, open } = setup();
        await deliveries.start({ destination: HOUSE });
        await open().deliveries.resume();
        await deliveries.processLocations(samples(1));

        const restarted = open();
        await restarted.deliveries.resume();

        expect(restarted.deliveries.current.get()).toMatchObject({ id: VISIT, status: 'active' });
        expect(location.calls).toEqual(['start:approach', 'start:approach', 'start:near', 'start:near']);
    });

    it('restarts updates the system has stopped', async () => {
        const { deliveries, location } = setup();
        await deliveries.start({ destination: HOUSE });
        await deliveries.resume();
        expect(location.calls).toEqual(['start:approach', 'start:approach']);
    });

    it('tries again on the next samples when a restart failed', async () => {
        const { deliveries, location, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));
        vi.spyOn(location, 'start').mockRejectedValueOnce(new Error('busy'));
        await expect(deliveries.resume()).rejects.toThrow('busy');

        await deliveries.processLocations(samples(1));

        expect(location.calls).toEqual(['start:approach', 'start:near', 'start:near']);
    });

    it('does not resume a forgotten delivery', async () => {
        const { deliveries, location, clock, open } = setup();
        await deliveries.start({ destination: HOUSE });
        clock.advance(13 * 3_600_000);

        const restarted = open();
        await restarted.deliveries.resume();

        expect(restarted.deliveries.current.get()).toMatchObject({ status: 'cancelled' });
        expect(location.mode).toBeNull();
    });

    it('loads the saved delivery without any call', async () => {
        const { deliveries, open } = setup();
        await deliveries.start({ destination: HOUSE });
        const restarted = open();
        const changed = vi.fn();
        restarted.deliveries.current.subscribe(changed);
        await vi.waitFor(() => expect(restarted.deliveries.current.get()).toMatchObject({ id: VISIT }));
        expect(changed).toHaveBeenCalledOnce();
    });

    it('survives a listener that throws', async () => {
        const { deliveries } = setup();
        deliveries.current.subscribe(() => {
            throw new Error('host bug');
        });
        expect(await deliveries.start({ destination: HOUSE })).toMatchObject({ status: 'started' });
    });
});

describe('sending', () => {
    async function withHeldRequest() {
        const test = setup();
        let answer: (response: Response | Promise<Response>) => void = () => {};
        test.server.reply = () => new Promise((resolve) => (answer = resolve));
        await test.deliveries.start({ destination: HOUSE });
        await vi.waitFor(() => expect(test.server.sent).toHaveLength(1));
        return { ...test, answer: (response: Response | Promise<Response>) => answer(response) };
    }

    it('picks up a delivery started while another one is being sent', async () => {
        const { deliveries, flush, server, answer } = await withHeldRequest();
        await deliveries.markDoorReached();
        await deliveries.start({ destination: [30.6, 50.4] });
        const sending = flush();
        server.reply = accept;
        answer(json(200, { id: VISIT }));
        await sending;

        expect(server.sent.filter(({ path }) => path === '/v1/visits').map((sent) => bodyOf(sent).destination)).toEqual([HOUSE, [30.6, 50.4]]);
    });

    it('stops without a connection even when more was requested meanwhile', async () => {
        const { deliveries, flush, server, answer } = await withHeldRequest();
        await deliveries.markDoorReached();
        await deliveries.start({ destination: [30.6, 50.4] });
        const sending = flush();
        server.reply = offline;
        answer(offline(server.sent[0]!));
        await sending;
        expect(server.sent).toHaveLength(1);

        await flush();
        expect(server.sent).toHaveLength(2);
    });

    it('sends the other deliveries when the server keeps failing on one', async () => {
        const { deliveries, flush, server } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.cancel();
        await deliveries.start({ destination: [30.6, 50.4] });
        await flush();

        server.sent.length = 0;
        server.reply = (sent) => (sent.key === `visit-${VISIT}` ? refuse(500, 'INTERNAL_ERROR') : accept(sent));
        await flush();
        await flush();

        expect(server.sent.map(({ key }) => key)).toEqual([
            `visit-${VISIT}`,
            'visit-00000000-0000-4000-8000-000000000002',
            `visit-${VISIT}`,
        ]);
    });

    it.each([
        ['without a signed-in courier', 401, 'UNAUTHORIZED'],
        ['with an expired token', 401, 'TOKEN_EXPIRED'],
        ['when the server asks to slow down', 429, 'TOO_MANY_REQUESTS'],
    ])('does not try the other deliveries %s', async (_, status, code) => {
        const { deliveries, flush, server } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.cancel();
        await deliveries.start({ destination: [30.6, 50.4] });
        await flush();
        server.sent.length = 0;
        server.reply = () => refuse(status, code);
        await flush();
        expect(server.sent).toHaveLength(1);
    });

    it.each([
        ['empty', () => new Response('')],
        ['foreign', () => json(200, { ok: true })],
    ])('keeps the data when a successful answer is %s', async (_, reply) => {
        const { deliveries, flush, server, samples } = setup(reply);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));
        expect(deliveries.current.get()).toMatchObject({ unsent: { events: 1, points: 1 } });

        server.reply = accept;
        await flush();
        expect(deliveries.current.get()).toMatchObject({ unsent: { events: 0, points: 0 } });
    });

    it.each(['/v1/visits', `/v1/visits/${VISIT}/events`, `/v1/visits/${VISIT}/points`])('checks the answer to %s', async (path) => {
        const { deliveries, flush, server, samples } = setup((sent) => (sent.path === path ? new Response('') : accept(sent)));
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));
        await flush();
        server.sent.length = 0;
        await flush();
        expect(server.sent.map((sent) => sent.path)).toEqual([path]);
    });

    it('does not notify listeners when nothing changed', async () => {
        const { deliveries, flush } = setup();
        await deliveries.start({ destination: HOUSE });
        await flush();
        const changed = vi.fn();
        deliveries.current.subscribe(changed);
        await flush();
        expect(changed).not.toHaveBeenCalled();
    });
});

describe('two clients on one storage', () => {
    it('shows changes made by the other client', async () => {
        const { deliveries, open, samples } = setup();
        const other = open();
        await deliveries.start({ destination: HOUSE });
        expect(other.deliveries.current.get()).toMatchObject({ id: VISIT, status: 'active' });

        await other.deliveries.processLocations(samples(1));
        await other.deliveries.markDoorReached();

        expect(deliveries.current.get()).toMatchObject({ status: 'completed', lastMetersSeconds: 0 });
        expect(deliveries.current.get()).toEqual(other.deliveries.current.get());
    });

    it('stops following after destroy()', async () => {
        const { context, deliveries, open } = setup();
        context.destroy();
        await open().deliveries.start({ destination: HOUSE });
        expect(deliveries.current.get()).toBeNull();
    });
});

describe('many unsent points', () => {
    const STATE_KEY = 'assuredd:default:deliveries';
    const chunkKeys = (data: Map<string, string>) => [...data.keys()].filter((key) => key.includes(':delivery-points-'));
    const batchesIn = (sent: SentRequest[]) => sent.filter((one) => pathOf(one) === '/points').map((one) => bodyOf(one).points.length);

    it('keeps the main state small and sends every point once', async () => {
        const { deliveries, flush, server, storage, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        const all = samples(1_050);
        for (let i = 0; i < all.length; i += 70) await deliveries.processLocations(all.slice(i, i + 70));

        expect(deliveries.current.get()).toMatchObject({ unsent: { points: 1_050 } });
        expect(chunkKeys(storage.data)).toHaveLength(5);
        expect(storage.data.get(STATE_KEY)!.length).toBeLessThan(10_000);

        server.reply = accept;
        server.sent.length = 0;
        await flush();

        expect(batchesIn(server.sent)).toEqual([200, 200, 200, 200, 200, 50]);
        const times = server.sent.filter((sent) => pathOf(sent) === '/points').flatMap((sent) => bodyOf(sent).points.map(({ at }: { at: string }) => at));
        expect(times).toEqual(all.map(({ recordedAt }) => recordedAt));
        expect(chunkKeys(storage.data)).toEqual([]);
        expect(deliveries.current.get()).toMatchObject({ unsent: { events: 0, points: 0 } });
    });

    it('moves the points of a finished delivery out of the main state', async () => {
        const { deliveries, flush, server, storage, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(3));
        await deliveries.markDoorReached();
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));

        expect(chunkKeys(storage.data)).toHaveLength(1);
        server.reply = accept;
        server.sent.length = 0;
        await flush();
        expect(batchesIn(server.sent)).toEqual([3, 1]);
        expect(Object.keys(JSON.parse(storage.data.get(STATE_KEY)!).data.visits)).toHaveLength(1);
    });

    it('keeps the points in the main state when they cannot be moved', async () => {
        const { deliveries, flush, server, storage, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        const set = storage.set;
        vi.spyOn(storage, 'set').mockImplementation((key, value) =>
            key.includes('delivery-points') ? Promise.reject(new Error('disk is full')) : set(key, value),
        );
        await deliveries.processLocations(samples(250));
        expect(deliveries.current.get()).toMatchObject({ unsent: { points: 250 } });

        server.reply = accept;
        server.sent.length = 0;
        await flush();
        expect(batchesIn(server.sent)).toEqual([200, 50]);
    });

    it('leaves no copy behind when the points were sent while being moved', async () => {
        const { deliveries, flush, server, storage, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        await flush();
        const set = storage.set;
        vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
            await set(key, value);
            if (key.includes('delivery-points')) await flush();
        });
        await deliveries.processLocations(samples(250));
        await flush();
        expect(chunkKeys(storage.data)).toEqual([]);
        expect(batchesIn(server.sent)).toEqual([200, 50]);
        expect(deliveries.current.get()).toMatchObject({ unsent: { points: 0 } });
    });

    it('goes on when a stored batch has disappeared', async () => {
        const { deliveries, flush, server, storage, samples, open } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(250));
        await flush();
        server.reply = accept;
        server.sent.length = 0;
        const [lost] = chunkKeys(storage.data);
        await open().context.storage.entry(lost!.split(':').at(-1)!, { schema: z.unknown(), fallback: null }).remove();
        await flush();
        expect(batchesIn(server.sent)).toEqual([50]);
        expect(deliveries.current.get()).toMatchObject({ unsent: { points: 0 } });
    });

    it('removes stored batches with a delivery the server refuses', async () => {
        const { deliveries, flush, server, storage, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(450));
        await flush();
        expect(chunkKeys(storage.data)).toHaveLength(2);
        server.reply = () => refuse(409, 'VISIT_ID_TAKEN');
        await flush();
        expect(chunkKeys(storage.data)).toEqual([]);
        expect(deliveries.current.get()).toBeNull();
    });

    it('is cleared with the rest of the data', async () => {
        const { context, deliveries, storage, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(250));
        await context.storage.clear();
        expect(storage.data.size).toBe(0);
        expect(deliveries.current.get()).toBeNull();
    });
});

describe('a location adapter that does not answer', () => {
    it('does not block the delivery', async () => {
        const { deliveries, location, server, samples } = setup();
        await deliveries.start({ destination: HOUSE });
        vi.useFakeTimers();
        vi.spyOn(location, 'start').mockImplementation(() => new Promise(() => {}));
        const processed = vi.fn();
        const cancelled = vi.fn();

        void deliveries.processLocations(samples(1)).then(processed);
        await vi.advanceTimersByTimeAsync(PROCESSING_BUDGET_MS);
        expect(processed).toHaveBeenCalledOnce();
        void deliveries.cancel().then(cancelled);
        await vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS);

        expect(cancelled).toHaveBeenCalledOnce();
        expect(location.mode).toBeNull();
        expect(eventsIn(server.sent)).toEqual(['arrived_at_house', 'cancelled']);
    });

    it('makes start fail in time', async () => {
        const { deliveries, location } = setup();
        vi.useFakeTimers();
        vi.spyOn(location, 'start').mockImplementation(() => new Promise(() => {}));
        const result = expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('did not answer in time');
        await vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS);
        await result;
        expect(deliveries.current.get()).toBeNull();
    });
});

describe('after destroy()', () => {
    it('stops the updates and records nothing', async () => {
        const { context, deliveries, location, storage, samples } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        context.destroy();
        await vi.waitFor(() => expect(location.mode).toBeNull());
        const saved = storage.data.get('assuredd:default:deliveries');

        await deliveries.processLocations(samples(1));
        await deliveries.resume();
        await expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('destroyed');

        expect(storage.data.get('assuredd:default:deliveries')).toBe(saved);
        expect(location.calls).toEqual(['start:approach', 'stop']);
    });

    it('does not start a new delivery', async () => {
        const { context, deliveries, location } = setup();
        context.destroy();
        await expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('destroyed');
        expect(deliveries.current.get()).toBeNull();
        expect(location.mode).toBeNull();
    });

    it('does not start a delivery when destroyed during the permission check', async () => {
        const { context, deliveries, location, storage } = setup();
        vi.spyOn(location, 'permission').mockImplementation(async () => {
            context.destroy();
            return 'always';
        });
        await expect(deliveries.start({ destination: HOUSE })).rejects.toThrow('destroyed');
        expect(storage.data.size).toBe(0);
    });

    it('lets the next client continue the delivery on the same adapter', async () => {
        const { options, server, location } = setup();
        const create = () => {
            const context = createClientContext(options);
            return { context, deliveries: createDeliveryTracking(context, createHttpClient(context, server.fetch)).module };
        };
        const first = create();
        await first.deliveries.start({ destination: HOUSE });
        const stop = location.stop;
        vi.spyOn(location, 'stop').mockImplementationOnce(async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            await stop();
        });
        first.context.destroy();
        const second = create();
        await second.deliveries.resume();
        await first.deliveries.resume();

        expect(second.deliveries.current.get()).toMatchObject({ status: 'active' });
        expect(location.calls).toEqual(['start:approach', 'stop', 'start:approach']);
    });
});

describe('refused data', () => {
    it('drops a delivery whose start the server refuses, and logs it', async () => {
        const logger = { warn: vi.fn(), error: vi.fn() };
        const { deliveries, flush, location } = setup(() => refuse(409, 'VISIT_ID_TAKEN'), { logger });
        await deliveries.start({ destination: HOUSE });
        await flush();

        expect(deliveries.current.get()).toBeNull();
        await vi.waitFor(() => expect(location.mode).toBeNull());
        expect(logger.warn).toHaveBeenCalledOnce();
    });

    it('drops only the refused event or batch', async () => {
        const logger = { warn: vi.fn(), error: vi.fn() };
        const { deliveries, flush, server, samples } = setup(
            (sent) => (sent.body!.includes('arrived_at_house') || sent.path.endsWith('/points') ? refuse(400, 'VALIDATION_FAILED') : accept(sent)),
            { logger },
        );
        await deliveries.start({ destination: HOUSE });
        await deliveries.processLocations(samples(1));
        await deliveries.markDoorReached();
        await flush();

        expect(server.sent.map(pathOf)).toEqual(['/', '/events', '/points', '/events']);
        expect(deliveries.current.get()).toMatchObject({ status: 'completed', unsent: { events: 0, points: 0 } });
        expect(logger.warn).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['a server failure', refuse(503, 'UNAVAILABLE')],
        ['a signed-out courier', refuse(401, 'UNAUTHORIZED')],
    ])('keeps everything on %s and stops the pass', async (_, response) => {
        const { deliveries, flush, server } = setup(() => response.clone());
        await deliveries.start({ destination: HOUSE });
        await deliveries.markDoorReached();
        await flush();
        server.sent.length = 0;
        await flush();

        expect(server.sent.map(pathOf)).toEqual(['/']);
        expect(deliveries.current.get()).toMatchObject({ unsent: { events: 1 } });
    });

    it('sends nothing after destroy()', async () => {
        const { context, deliveries, flush, server } = setup(offline);
        await deliveries.start({ destination: HOUSE });
        await flush();
        const sent = server.sent.length;
        context.destroy();
        await flush();
        expect(server.sent).toHaveLength(sent);
    });
});
