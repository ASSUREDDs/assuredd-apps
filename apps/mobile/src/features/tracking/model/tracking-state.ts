import { fileStorage } from '@/shared/lib/file-storage';
import type { LngLat } from '@/shared/lib/geo';

import type { BufferedPoint } from '../lib/tracking-logic';

export type VisitEventType = 'arrived_at_house' | 'reached_door' | 'cancelled';
export type VisitStatus = 'active' | 'completed' | 'cancelled';

export interface PendingEvent {
    type: VisitEventType;
    at: string;
}

export interface TrackedVisit {
    visitId: string;
    userId: string;
    destination: LngLat;
    label: string | null;
    startedAt: string;
    status: VisitStatus;
    startSent: boolean;
    enteredAt: string | null;
    doorAt: string | null;
    lastRecordedAt: string | null;
    events: PendingEvent[];
    points: BufferedPoint[];
}

export interface TrackingState {
    visits: Record<string, TrackedVisit>;
    currentId: string | null;
}

const STORAGE_NAME = 'tracking-state';
const EMPTY: TrackingState = { visits: {}, currentId: null };

let snapshot: TrackingState = EMPTY;
let loaded: Promise<void> | null = null;
let queue: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();

function notify(): void {
    listeners.forEach((listener) => listener());
}

function isTrackingState(value: unknown): value is TrackingState {
    return typeof value === 'object' && value !== null && 'visits' in value && typeof (value as TrackingState).visits === 'object';
}

async function readSaved(): Promise<unknown> {
    try {
        const raw = await fileStorage.getItem(STORAGE_NAME);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export function ensureLoaded(): Promise<void> {
    loaded ??= (async () => {
        const saved = await readSaved();
        if (isTrackingState(saved)) snapshot = saved;
        notify();
    })();
    return loaded;
}

export async function getState(): Promise<TrackingState> {
    await ensureLoaded();
    return snapshot;
}

export function updateState(change: (state: TrackingState) => TrackingState): Promise<TrackingState> {
    const run = queue.then(async () => {
        await ensureLoaded();
        const next = change(snapshot);
        if (next !== snapshot) {
            snapshot = next;
            await fileStorage.setItem(STORAGE_NAME, JSON.stringify(next));
            notify();
        }
        return snapshot;
    });
    queue = run.catch(() => undefined);
    return run;
}

export function updateVisit(visitId: string, change: (visit: TrackedVisit) => TrackedVisit): Promise<TrackingState> {
    return updateState((state) => {
        const visit = state.visits[visitId];
        if (!visit) return state;
        const changed = change(visit);
        return changed === visit ? state : { ...state, visits: { ...state.visits, [visitId]: changed } };
    });
}

export function currentVisit(state: TrackingState): TrackedVisit | null {
    return state.currentId ? (state.visits[state.currentId] ?? null) : null;
}

export function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    void ensureLoaded();
    return () => listeners.delete(listener);
}

export function getSnapshot(): TrackingState {
    return snapshot;
}

export function visitsOf(state: TrackingState, userId: string | null): TrackedVisit[] {
    return Object.values(state.visits).filter((visit) => visit.userId === userId);
}

export function hasUnsent(visits: TrackedVisit[]): boolean {
    return visits.some((v) => !v.startSent || v.events.length > 0 || v.points.length > 0);
}

export function withoutDelivered(state: TrackingState): TrackingState {
    const visits: Record<string, TrackedVisit> = {};
    for (const [id, visit] of Object.entries(state.visits)) {
        const finished = visit.status !== 'active';
        const delivered = visit.startSent && visit.events.length === 0 && visit.points.length === 0;
        if (finished && delivered && id !== state.currentId) continue;
        visits[id] = visit;
    }
    return Object.keys(visits).length === Object.keys(state.visits).length ? state : { ...state, visits };
}
