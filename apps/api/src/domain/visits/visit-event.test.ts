import { describe, expect, it } from 'vitest';

import type { Visit, VisitEventType } from './visit.entity';
import { decideVisitEvent, VisitEventAction } from './visit-event';

const LIMITS = { maxAgeMs: 12 * 60 * 60 * 1000, clockToleranceMs: 5 * 60 * 1000 };
const { maxAgeMs, clockToleranceMs } = LIMITS;
const START = new Date('2026-01-01T10:00:00.000Z');
const ARRIVAL_MS = 30 * 60 * 1000;
const ACTIVE: Visit = {
    id: 'visit',
    destination: [24.03, 49.84],
    label: null,
    status: 'active',
    startedAt: START,
    arrivedAt: null,
    doorAt: null,
    finishedAt: null,
    pointCount: 0,
};

const afterStart = (ms: number) => new Date(START.getTime() + ms);
const ARRIVED: Visit = { ...ACTIVE, arrivedAt: afterStart(ARRIVAL_MS) };

const decide = (visit: Visit, type: VisitEventType, atMs: number, nowMs = 10 * maxAgeMs) =>
    decideVisitEvent(visit, type, afterStart(atMs), afterStart(nowMs), LIMITS);
const applied = (atMs: number) => ({ action: VisitEventAction.Apply, at: afterStart(atMs) });
const finished = (status: string, clockErrorMs: number) => ({ action: VisitEventAction.FinishWithoutTime, status, clockErrorMs });

describe('age of the delivery', () => {
    it.each<[VisitEventType, number]>([
        ['reached_door', maxAgeMs],
        ['cancelled', maxAgeMs],
        ['arrived_at_house', maxAgeMs + 1],
    ])('%s keeps its time', (type, atMs) => {
        expect(decide(ACTIVE, type, atMs)).toEqual(applied(atMs));
    });

    it.each<VisitEventType>(['reached_door', 'cancelled'])('%s after more than 12 hours cancels a forgotten delivery', (type) => {
        expect(decide(ACTIVE, type, maxAgeMs + 1)).toEqual(finished('cancelled', 0));
    });
});

describe('an event in the future', () => {
    const NOW_MS = 60_000;
    const LIMIT_MS = NOW_MS + clockToleranceMs;

    it.each<VisitEventType>(['arrived_at_house', 'reached_door', 'cancelled'])('%s keeps its time within the tolerance', (type) => {
        expect(decide(ACTIVE, type, LIMIT_MS, NOW_MS)).toEqual(applied(LIMIT_MS));
    });

    it('only gives the status beyond the tolerance', () => {
        const clockErrorMs = clockToleranceMs + 1;
        expect(decide(ACTIVE, 'arrived_at_house', LIMIT_MS + 1, NOW_MS)).toEqual({ action: VisitEventAction.Ignore, clockErrorMs });
        expect(decide(ACTIVE, 'reached_door', LIMIT_MS + 1, NOW_MS)).toEqual(finished('completed', clockErrorMs));
        expect(decide(ACTIVE, 'cancelled', LIMIT_MS + 1, NOW_MS)).toEqual(finished('cancelled', clockErrorMs));
    });

    it('completes the visit even when it is more than 12 hours after the start', () => {
        expect(decide(ACTIVE, 'reached_door', 100 * maxAgeMs)).toMatchObject({
            action: VisitEventAction.FinishWithoutTime,
            status: 'completed',
        });
    });
});

describe('an event that is too early', () => {
    it.each<[string, Visit, VisitEventType, number]>([
        ['an arrival before the start', ACTIVE, 'arrived_at_house', 0],
        ['a door before the start', ACTIVE, 'reached_door', 0],
        ['a cancellation before the start', ACTIVE, 'cancelled', 0],
        ['a door before the arrival', ARRIVED, 'reached_door', ARRIVAL_MS],
        ['a cancellation before the arrival', ARRIVED, 'cancelled', ARRIVAL_MS],
        ['a repeated arrival before the start', ARRIVED, 'arrived_at_house', 0],
    ])('%s moves to it within the tolerance', (_, visit, type, earliestMs) => {
        expect(decide(visit, type, earliestMs - 1)).toEqual(applied(earliestMs));
        expect(decide(visit, type, earliestMs - clockToleranceMs)).toEqual(applied(earliestMs));
    });

    it('only gives the status beyond the tolerance', () => {
        const clockErrorMs = -clockToleranceMs - 1;
        expect(decide(ACTIVE, 'arrived_at_house', clockErrorMs)).toEqual({ action: VisitEventAction.Ignore, clockErrorMs });
        expect(decide(ACTIVE, 'cancelled', clockErrorMs)).toEqual(finished('cancelled', clockErrorMs));
        expect(decide(ARRIVED, 'reached_door', ARRIVAL_MS + clockErrorMs)).toEqual(finished('completed', clockErrorMs));
    });
});
