import type { LngLat } from '@app/contracts';
import { describe, expect, it } from 'vitest';

import type { DeliveryState } from './delivery-schemas';
import {
    activeVisit,
    checkClock,
    finishActive,
    isForgotten,
    lastMetersSeconds,
    type LocationSample,
    newVisit,
    recordSamples,
    selectPoints,
    toDelivery,
    withoutDelivered,
    withoutVisit,
} from './delivery-state';

const HOUSE: LngLat = [30.5, 50.4];
const START = new Date('2026-01-01T10:00:00.000Z');
const HOUR_MS = 3_600_000;
const later = (seconds: number) => new Date(START.getTime() + seconds * 1_000);
const visit = newVisit('v1', HOUSE, 'Khreshchatyk 1', START);
const active: DeliveryState = { currentId: 'v1', visits: { v1: visit } };

function sample(seconds: number, overrides: Partial<LocationSample> = {}): LocationSample {
    return { longitude: 30.5, latitude: 50.401, accuracyM: 10, recordedAt: later(seconds).toISOString(), ...overrides };
}

const times = (samples: LocationSample[], from = visit) => selectPoints(samples, from, later(600)).map(({ at }) => at);

describe('selecting points', () => {
    it('keeps samples up to 65 m accuracy and samples without a known accuracy', () => {
        const samples = [
            sample(1, { accuracyM: 65 }),
            sample(2, { accuracyM: 65.1 }),
            sample(3, { accuracyM: null }),
            sample(4, { accuracyM: -1 }),
            sample(5, { accuracyM: NaN }),
            sample(6, { accuracyM: undefined as unknown as null }),
        ];
        expect(times(samples)).toEqual([1, 3, 6].map((second) => later(second).toISOString()));
        expect(selectPoints(samples, visit, later(600)).at(-1)!.accuracyM).toBeNull();
    });

    it('keeps only samples within 300 m of the address', () => {
        const samples = [sample(1, { latitude: 50.4026 }), sample(2, { latitude: 50.4028 }), sample(3, { latitude: NaN })];
        expect(times(samples)).toEqual([later(1).toISOString()]);
    });

    it('sorts samples by time and drops repeated moments', () => {
        expect(times([sample(3), sample(1), sample(3), sample(2)])).toEqual([1, 2, 3].map((second) => later(second).toISOString()));
    });

    it('drops samples that are not newer than the last recorded one', () => {
        const recorded = { ...visit, lastRecordedAt: later(5).toISOString() };
        expect(times([sample(4), sample(5), sample(6)], recorded)).toEqual([later(6).toISOString()]);
    });

    it('drops samples from before the start of the delivery', () => {
        expect(times([sample(-1), sample(0)])).toEqual([later(0).toISOString()]);
    });

    it('drops samples from the far future and with an unreadable time', () => {
        expect(times([sample(900), sample(901), sample(1, { recordedAt: 'yesterday' })])).toEqual([later(900).toISOString()]);
    });

    it('writes the time in UTC whatever offset the sample had', () => {
        expect(times([sample(0, { recordedAt: '2026-01-01T12:00:07+02:00' })])).toEqual(['2026-01-01T10:00:07.000Z']);
    });
});

describe('recording samples', () => {
    it('marks the arrival once, at the first point inside the zone', () => {
        const first = recordSamples(active, [sample(1, { latitude: 50.5 }), sample(5), sample(9)], later(10));
        const second = recordSamples(first, [sample(9), sample(15)], later(20));

        expect(second.visits.v1).toMatchObject({
            arrivedAt: later(5).toISOString(),
            lastRecordedAt: later(15).toISOString(),
            events: [{ type: 'arrived_at_house', at: later(5).toISOString() }],
        });
        expect(second.visits.v1!.points).toHaveLength(3);
        expect(second.visits.v1!.points[0]).toEqual({ at: later(5).toISOString(), position: [30.5, 50.401], accuracyM: 10 });
    });

    it('changes nothing without useful samples or without an active delivery', () => {
        const finished = finishActive(active, 'completed', later(30));
        expect(recordSamples(active, [sample(1, { latitude: 51 })], later(10))).toBe(active);
        expect(recordSamples(finished, [sample(40)], later(50))).toBe(finished);
    });

    it('cancels a delivery left open for more than 12 hours', () => {
        const limit = new Date(START.getTime() + 12 * HOUR_MS);
        const after = new Date(limit.getTime() + 1);
        expect(isForgotten(visit, limit)).toBe(false);

        const state = recordSamples(active, [sample(1)], after);

        expect(state.visits.v1).toMatchObject({
            status: 'cancelled',
            finishedAt: after.toISOString(),
            events: [{ type: 'cancelled', at: after.toISOString() }],
            points: [],
        });
    });
});

describe('a phone clock that differs from the time of the samples', () => {
    const record = (shift: number, ages: number[]) =>
        ages.reduce((state, seconds) => recordSamples(state, [sample(seconds + shift)], later(seconds)), active).visits.v1!;

    it.each([
        ['ahead', -600],
        ['behind', 600],
    ])('measures the arrival by the phone clock when it is %s', (_, shift) => {
        const recorded = record(shift, [10, 20, 30]);
        expect(recorded.arrivedAt).toBe(later(20).toISOString());
        expect(recorded.points.map(({ at }) => at)).toEqual([20, 30].map((seconds) => later(seconds + shift).toISOString()));
    });

    it('does not take one old sample for a clock difference', () => {
        const cached = sample(-300);
        const first = recordSamples(active, [cached], later(5));
        const second = recordSamples(first, [cached], later(10));
        const third = recordSamples(second, [sample(15)], later(15));
        expect(second.visits.v1!.arrivedAt).toBeNull();
        expect(third.visits.v1).toMatchObject({ arrivedAt: later(15).toISOString(), clockCheck: null });
    });

    it('needs two batches with the same difference', () => {
        const { check, lagMs } = checkClock([sample(-600)], null, later(0));
        expect(lagMs).toBe(0);
        expect(checkClock([sample(-500), sample(-590)], check, later(100)).lagMs).toBe(600_000);
        expect(checkClock([sample(-400)], check, later(110)).lagMs).toBe(0);
        expect(checkClock([sample(-580)], check, later(10)).lagMs).toBe(590_000);
        expect(checkClock([sample(-590)], check, later(40)).lagMs).toBe(600_000);
        expect(checkClock([], check, later(10))).toEqual({ check, lagMs: 0 });
    });
});

describe('finishing', () => {
    it('measures the last meters from the arrival to the door', () => {
        const arrived = recordSamples(active, [sample(60)], later(60));
        const delivery = toDelivery(finishActive(arrived, 'completed', later(150)).visits.v1!);

        expect(delivery).toEqual({
            id: 'v1',
            status: 'completed',
            destination: HOUSE,
            label: 'Khreshchatyk 1',
            startedAt: START.toISOString(),
            arrivedAt: later(60).toISOString(),
            doorAt: later(150).toISOString(),
            finishedAt: later(150).toISOString(),
            lastMetersSeconds: 90,
            unsent: { events: 2, points: 1 },
        });
    });

    it('does not set the door time of a cancelled delivery', () => {
        const state = finishActive(active, 'cancelled', later(20));
        expect(state.visits.v1).toMatchObject({ status: 'cancelled', doorAt: null, finishedAt: later(20).toISOString() });
        expect(activeVisit(state)).toBeNull();
    });

    it('finishes a delivery only once', () => {
        const state = finishActive(active, 'completed', later(20));
        expect(finishActive(state, 'cancelled', later(30))).toBe(state);
    });

    it('gives no last meters when a time is missing or the order is wrong', () => {
        const [early, late] = [later(10).toISOString(), later(20.4).toISOString()];
        expect(lastMetersSeconds(early, late)).toBe(10);
        expect(lastMetersSeconds(late, early)).toBeNull();
        expect(lastMetersSeconds(null, late)).toBeNull();
        expect(lastMetersSeconds(early, null)).toBeNull();
    });
});

describe('forgetting delivered visits', () => {
    it('stops showing a removed visit and leaves the others', () => {
        const other = { ...visit, id: 'v2' };
        expect(withoutVisit({ currentId: 'v1', visits: { v1: visit, v2: other } }, 'v1')).toEqual({ currentId: null, visits: { v2: other } });
        expect(withoutVisit({ currentId: 'v1', visits: { v1: visit, v2: other } }, 'v2')).toEqual(active);
    });

    const done = { ...visit, status: 'completed' as const, isStartSent: true };

    it('removes a finished visit that is fully sent and not shown', () => {
        expect(withoutDelivered({ currentId: null, visits: { v1: done } })).toEqual({ currentId: null, visits: {} });
    });

    it.each([
        ['is shown', 'v1', done],
        ['is active', null, { ...done, status: 'active' as const }],
        ['is not started on the server', null, { ...done, isStartSent: false }],
        ['has unsent events', null, { ...done, events: [{ type: 'cancelled' as const, at: START.toISOString() }] }],
        ['has unsent points', null, { ...done, points: [{ at: START.toISOString(), position: HOUSE, accuracyM: null }] }],
    ])('keeps a visit that %s', (_, currentId, kept) => {
        const state = { currentId, visits: { v1: kept } };
        expect(withoutDelivered(state)).toBe(state);
    });
});
