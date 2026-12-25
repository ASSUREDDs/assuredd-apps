import { IDEMPOTENCY_KEY_HEADER } from '@app/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@/entities/session/session.store';
import { OTHER_USER, rejectSession, signIn, USER } from '@/entities/session/testing/session';
import { fileStorage } from '@/shared/lib/file-storage';
import { setPhone } from '@/shared/testing/expo-secure-store';
import { answerWith, breakBody, mockFetch, offline, pauseAnswer } from '@/shared/testing/network';

import { syncTracking } from './track-sync';
import { type TrackedVisit, type TrackingState, updateState } from './tracking-state';

const VISIT: TrackedVisit = {
    visitId: '6f1c1f0e-7f0a-4b52-9d3e-0c5a1c1b7a11',
    userId: USER.id,
    destination: [24.03, 49.84],
    label: 'Order 42',
    startedAt: '2026-01-01T10:00:00.000Z',
    status: 'completed',
    startSent: false,
    enteredAt: '2026-01-01T10:05:00.000Z',
    doorAt: '2026-01-01T10:07:00.000Z',
    lastRecordedAt: '2026-01-01T10:06:00.000Z',
    events: [
        { type: 'arrived_at_house', at: '2026-01-01T10:05:00.000Z' },
        { type: 'reached_door', at: '2026-01-01T10:07:00.000Z' },
    ],
    points: [{ at: '2026-01-01T10:06:00.000Z', position: [24.03, 49.84], accuracyM: 5 }],
};

const SAVED_VISIT = {
    id: VISIT.visitId,
    destination: VISIT.destination,
    label: VISIT.label,
    status: 'active',
    startedAt: VISIT.startedAt,
    arrivedAt: null,
    doorAt: null,
    finishedAt: null,
    pointCount: 0,
};

const save = (visit: TrackedVisit) => updateState(() => ({ visits: { [visit.visitId]: visit }, currentId: null }));

async function readFile(): Promise<TrackedVisit[]> {
    const saved: TrackingState = JSON.parse((await fileStorage.getItem('tracking-state')) ?? 'null');
    return Object.values(saved.visits);
}

function sentKeys(fetch: ReturnType<typeof mockFetch>) {
    return fetch.mock.calls.map(([, { headers }]) => (headers as Record<string, string>)[IDEMPOTENCY_KEY_HEADER]);
}

const acceptAll = (url: string) => answerWith(200, url.endsWith('/points') ? { accepted: 1, ignored: 0 } : SAVED_VISIT)();

beforeEach(() => signIn());

describe('delivery without a connection', () => {
    describe.each([
        ['no connection', offline],
        ['a lost answer', breakBody],
    ])('%s', (_, answer) => {
        it.each([
            ['the start is not sent', VISIT],
            ['the events are not sent', { ...VISIT, startSent: true }],
            ['the points are not sent', { ...VISIT, startSent: true, events: [] }],
        ])('stays in the file on the phone when %s', async (_name, visit) => {
            await save(visit);
            mockFetch(answer);
            await syncTracking();

            expect(await readFile()).toEqual([visit]);
        });
    });

    it('is sent in order when the connection returns', async () => {
        await save(VISIT);
        mockFetch(offline);
        await syncTracking();
        const fetch = mockFetch(acceptAll);
        await syncTracking();

        const path = `http://api.test/v1/visits/${VISIT.visitId}`;
        expect(fetch.mock.calls.map(([url]) => url)).toEqual([
            'http://api.test/v1/visits',
            `${path}/events`,
            `${path}/events`,
            `${path}/points`,
        ]);
        expect(await readFile()).toEqual([]);
    });

    it.each([
        ['the start', { ...VISIT, events: [], points: [] }],
        ['the points', { ...VISIT, startSent: true, events: [] }],
    ])('repeats %s with the same idempotency key after a lost answer', async (_, visit) => {
        await save(visit);
        const lost = mockFetch(breakBody);
        await syncTracking();
        const repeated = mockFetch(acceptAll);
        await syncTracking();

        expect(sentKeys(lost)).toEqual([expect.stringContaining(VISIT.visitId)]);
        expect(sentKeys(repeated)).toEqual(sentKeys(lost));
    });
});

describe('delivery and the session', () => {
    it('stays on the phone when the session ends, and is sent after the same courier signs in', async () => {
        await save(VISIT);
        mockFetch(rejectSession);
        await syncTracking();
        expect(useSessionStore.getState().status).toBe('unauthenticated');
        expect(await readFile()).toEqual([VISIT]);

        await signIn();
        mockFetch(acceptAll);
        await syncTracking();
        expect(await readFile()).toEqual([]);
    });

    it('is never sent for another courier', async () => {
        await save(VISIT);
        await signIn(OTHER_USER);
        const fetch = mockFetch(acceptAll);
        await syncTracking();

        expect(fetch).not.toHaveBeenCalled();
        expect(await readFile()).toEqual([VISIT]);
    });

    it('is not sent when nobody is signed in', async () => {
        await save(VISIT);
        useSessionStore.getState().clear();
        const fetch = mockFetch(acceptAll);
        await syncTracking();

        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('delivery and another courier who signs in during a request', () => {
    const unauthorized = answerWith(401, { code: 'UNAUTHORIZED', message: 'Expired' });

    it.each([
        ['the start is refused', VISIT, unauthorized, VISIT],
        ['an event is refused', { ...VISIT, startSent: true }, unauthorized, { ...VISIT, startSent: true }],
        ['the start is accepted', VISIT, answerWith(200, SAVED_VISIT), { ...VISIT, startSent: true }],
        [
            'the last event is accepted',
            { ...VISIT, startSent: true, events: VISIT.events.slice(1) },
            answerWith(200, SAVED_VISIT),
            { ...VISIT, startSent: true, events: [] },
        ],
    ])('keeps the rest for its owner when %s', async (_, visit, answer, left) => {
        await save(visit);
        const paused = pauseAnswer(answer);
        const fetch = mockFetch(paused.wait);
        const sync = syncTracking();
        await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
        await signIn(OTHER_USER);
        paused.release();
        await sync;

        expect(fetch).toHaveBeenCalledOnce();
        expect(await readFile()).toEqual([left]);
    });
});

describe('delivery on a locked phone', () => {
    it('is sent', async () => {
        await save(VISIT);
        setPhone('locked');
        mockFetch(acceptAll);
        await syncTracking();

        expect(await readFile()).toEqual([]);
    });

    it.each([
        ['the start is not sent', VISIT],
        ['the start is sent', { ...VISIT, startSent: true }],
    ])('stays in the file until the first unlock after a restart when %s', async (_, visit) => {
        await save(visit);
        setPhone('restarted');
        const fetch = mockFetch(acceptAll);
        await syncTracking();

        expect(fetch).not.toHaveBeenCalled();
        expect(await readFile()).toEqual([visit]);
    });
});
