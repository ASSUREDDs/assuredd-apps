import { type LngLat, LngLatSchema, TRACK_RADIUS_M, VisitEventTypeSchema, VisitStatusSchema } from '@app/contracts';
import { z } from 'zod';

import type { DurableEntryDefinition } from './durable';
import { distanceM } from './geo';
import type { LocationMode } from './platform';

export interface LocationSample {
    longitude: number;
    latitude: number;
    accuracyM: number | null;
    recordedAt: string;
}

export interface Delivery {
    id: string;
    status: 'active' | 'completed' | 'cancelled';
    destination: LngLat;
    label: string | null;
    startedAt: string;
    arrivedAt: string | null;
    doorAt: string | null;
    finishedAt: string | null;
    lastMetersSeconds: number | null;
    unsent: { events: number; points: number };
}

export type TrackedPoint = z.infer<typeof PointSchema>;
export type PointChunk = z.infer<typeof PointChunkSchema>;
export type TrackedVisit = z.infer<typeof TrackedVisitSchema>;
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;

type ClockCheck = TrackedVisit['clockCheck'];

export const MAX_ACCURACY_M = 65;
export const MAX_DELIVERY_AGE_MS = 12 * 60 * 60 * 1_000;
export const FUTURE_TOLERANCE_MS = 5 * 60 * 1_000;
export const CLOCK_TOLERANCE_MS = 60 * 1_000;

const VisitEventSchema = z.object({ type: VisitEventTypeSchema, at: z.string() });
export const PointSchema = z.object({ at: z.string(), position: LngLatSchema, accuracyM: z.number().nullable() });
const PointChunkSchema = z.object({ key: z.string(), count: z.number() });
const TrackedVisitSchema = z.object({
    id: z.string(),
    destination: LngLatSchema,
    label: z.string().nullable(),
    startedAt: z.string(),
    status: VisitStatusSchema,
    isStartSent: z.boolean(),
    arrivedAt: z.string().nullable(),
    doorAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    lastRecordedAt: z.string().nullable(),
    clockCheck: z.object({ newestAt: z.string(), lagMs: z.number() }).nullable(),
    events: z.array(VisitEventSchema),
    chunks: z.array(PointChunkSchema),
    points: z.array(PointSchema),
});
const DeliveryStateSchema = z.object({ currentId: z.string().nullable(), visits: z.record(z.string(), TrackedVisitSchema) });

export const deliveryStateDefinition: DurableEntryDefinition<DeliveryState> = {
    schema: DeliveryStateSchema,
    fallback: { currentId: null, visits: {} },
};

export function newVisit(id: string, destination: LngLat, label: string | null, now: Date): TrackedVisit {
    return {
        id,
        destination,
        label,
        startedAt: now.toISOString(),
        status: 'active',
        isStartSent: false,
        arrivedAt: null,
        doorAt: null,
        finishedAt: null,
        lastRecordedAt: null,
        clockCheck: null,
        events: [],
        chunks: [],
        points: [],
    };
}

export function currentVisit({ currentId, visits }: DeliveryState): TrackedVisit | null {
    return (currentId && visits[currentId]) || null;
}

export function activeVisit(state: DeliveryState): TrackedVisit | null {
    const visit = currentVisit(state);
    return visit?.status === 'active' ? visit : null;
}

export function modeFor(visit: TrackedVisit): LocationMode {
    return visit.arrivedAt ? 'near' : 'approach';
}

export function wantedMode(state: DeliveryState): LocationMode | null {
    const visit = activeVisit(state);
    return visit && modeFor(visit);
}

export function isForgotten(visit: TrackedVisit, now: Date): boolean {
    return now.getTime() - Date.parse(visit.startedAt) > MAX_DELIVERY_AGE_MS;
}

export function withVisit(state: DeliveryState, visit: TrackedVisit): DeliveryState {
    return { ...state, visits: { ...state.visits, [visit.id]: visit } };
}

export function withoutVisit(state: DeliveryState, id: string): DeliveryState {
    if (!(id in state.visits)) return state;
    return {
        currentId: state.currentId === id ? null : state.currentId,
        visits: Object.fromEntries(Object.entries(state.visits).filter(([key]) => key !== id)),
    };
}

export function unsentPoints({ chunks, points }: TrackedVisit): number {
    return chunks.reduce((sum, { count }) => sum + count, points.length);
}

export function withoutDelivered(state: DeliveryState): DeliveryState {
    const isDelivered = (visit: TrackedVisit) =>
        visit.id !== state.currentId && visit.status !== 'active' && visit.isStartSent && !visit.events.length && !unsentPoints(visit);
    return Object.values(state.visits).filter(isDelivered).reduce((rest, visit) => withoutVisit(rest, visit.id), state);
}

export function finishActive(state: DeliveryState, requested: 'completed' | 'cancelled', now: Date): DeliveryState {
    const visit = activeVisit(state);
    if (!visit) return state;
    const status = isForgotten(visit, now) ? 'cancelled' : requested;
    const at = now.toISOString();
    return withVisit(state, {
        ...visit,
        status,
        doorAt: status === 'completed' ? at : null,
        finishedAt: at,
        events: [...visit.events, { type: status === 'completed' ? 'reached_door' : 'cancelled', at }],
    });
}

export function checkClock(samples: readonly LocationSample[], previous: ClockCheck, now: Date): { check: ClockCheck; lagMs: number } {
    const newest = samples.map(({ recordedAt }) => Date.parse(recordedAt)).reduce((a, b) => (b > a ? b : a), -Infinity);
    if (!Number.isFinite(newest)) return { check: previous, lagMs: 0 };
    const lagMs = now.getTime() - newest;
    if (Math.abs(lagMs) <= CLOCK_TOLERANCE_MS) return { check: null, lagMs: 0 };

    const isConfirmed =
        previous !== null && newest > Date.parse(previous.newestAt) && Math.abs(lagMs - previous.lagMs) <= CLOCK_TOLERANCE_MS;
    return {
        check: { newestAt: new Date(newest).toISOString(), lagMs },
        lagMs: isConfirmed ? Math.min(lagMs, previous.lagMs) : 0,
    };
}

export function selectPoints(samples: readonly LocationSample[], visit: TrackedVisit, now: Date, lagMs = 0): TrackedPoint[] {
    const earliest = Date.parse(visit.startedAt) - lagMs;
    const latest = now.getTime() + FUTURE_TOLERANCE_MS - lagMs;
    let previous = visit.lastRecordedAt ? Date.parse(visit.lastRecordedAt) : -Infinity;
    const points: TrackedPoint[] = [];

    const timed = samples
        .map((sample) => ({ ...sample, time: Date.parse(sample.recordedAt) }))
        .filter(({ time }) => time >= earliest && time <= latest);
    for (const { time, longitude, latitude, accuracyM } of timed.sort((a, b) => a.time - b.time)) {
        const accuracy = accuracyM ?? null;
        const isPrecise = accuracy === null || (accuracy >= 0 && accuracy <= MAX_ACCURACY_M);
        const position: LngLat = [longitude, latitude];
        if (time <= previous || !isPrecise || !(distanceM(position, visit.destination) <= TRACK_RADIUS_M)) continue;
        points.push({ at: new Date(time).toISOString(), position, accuracyM: accuracy });
        previous = time;
    }
    return points;
}

export function recordSamples(state: DeliveryState, samples: readonly LocationSample[], now: Date): DeliveryState {
    const active = activeVisit(state);
    if (!active) return state;
    if (isForgotten(active, now)) return finishActive(state, 'cancelled', now);

    const { check, lagMs } = checkClock(samples, active.clockCheck, now);
    const visit = check === active.clockCheck ? active : { ...active, clockCheck: check };
    const points = selectPoints(samples, visit, now, lagMs);
    const [first] = points;
    if (!first) return visit === active ? state : withVisit(state, visit);

    const arrivedAt = visit.arrivedAt ?? new Date(Date.parse(first.at) + lagMs).toISOString();
    return withVisit(state, {
        ...visit,
        arrivedAt,
        lastRecordedAt: points.at(-1)!.at,
        events: visit.arrivedAt ? visit.events : [...visit.events, { type: 'arrived_at_house', at: arrivedAt }],
        points: [...visit.points, ...points],
    });
}

export function lastMetersSeconds(arrivedAt: string | null, doorAt: string | null): number | null {
    if (!arrivedAt || !doorAt) return null;
    const seconds = Math.round((Date.parse(doorAt) - Date.parse(arrivedAt)) / 1_000);
    return seconds >= 0 ? seconds : null;
}

export function toDelivery(visit: TrackedVisit): Delivery {
    const { id, status, destination, label, startedAt, arrivedAt, doorAt, finishedAt, events } = visit;
    return {
        id,
        status,
        destination,
        label,
        startedAt,
        arrivedAt,
        doorAt,
        finishedAt,
        lastMetersSeconds: lastMetersSeconds(arrivedAt, doorAt),
        unsent: { events: events.length, points: unsentPoints(visit) },
    };
}
