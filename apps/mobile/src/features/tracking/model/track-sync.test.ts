import { IDEMPOTENCY_KEY_HEADER } from '@app/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { setTokens } from '@/shared/api/token-storage';
import { fileStorage } from '@/shared/lib/file-storage';
import { answerWith, breakBody, mockFetch, offline } from '@/shared/testing/network';

import { syncTracking } from './track-sync';
import { type TrackedVisit, type TrackingState, updateState } from './tracking-state';

const VISIT: TrackedVisit = {
    visitId: '6f1c1f0e-7f0a-4b52-9d3e-0c5a1c1b7a11',
    userId: 'courier-1',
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

beforeEach(() => setTokens({ accessToken: 'access', refreshToken: 'refresh' }));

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
