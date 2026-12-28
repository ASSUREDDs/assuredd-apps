import { MAX_DELIVERY_AGE_MS } from '@app/contracts';

import { distanceM, type LngLat } from '@/shared/lib/geo';

export interface RawLocation {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    timestamp: number;
}

export interface RecordedDelivery {
    destination: LngLat;
    startedAt: string;
    lastRecordedAt: string | null;
}

export interface BufferedPoint {
    at: string;
    position: LngLat;
    accuracyM: number | null;
}

export const MAX_ACCURACY_M = 65;

export function isInsideZone(position: LngLat, destination: LngLat, radiusM: number): boolean {
    return distanceM(position, destination) <= radiusM;
}

export function selectRecordable(
    locations: RawLocation[],
    { destination, lastRecordedAt, startedAt }: RecordedDelivery,
    radiusM: number,
): BufferedPoint[] {
    const earliestMs = Date.parse(startedAt);
    const lastMs = lastRecordedAt ? Date.parse(lastRecordedAt) : Number.NEGATIVE_INFINITY;
    const kept: BufferedPoint[] = [];
    let previousMs = lastMs;

    for (const location of [...locations].sort((a, b) => a.timestamp - b.timestamp)) {
        if (location.timestamp < earliestMs || location.timestamp <= previousMs) continue;
        if (location.accuracy !== null && location.accuracy > MAX_ACCURACY_M) continue;

        const position: LngLat = [location.longitude, location.latitude];
        if (!isInsideZone(position, destination, radiusM)) continue;

        kept.push({ at: new Date(location.timestamp).toISOString(), position, accuracyM: location.accuracy });
        previousMs = location.timestamp;
    }
    return kept;
}

export function takeBatch<T>(items: T[], max: number): T[] {
    return items.slice(0, max);
}

export function batchKey(visitId: string, batch: BufferedPoint[]): string {
    return `pts-${visitId}-${batch[0].at}-${batch.length}`;
}

export function lastMetersSeconds(enteredAt: string | null, doorAt: string | null): number | null {
    if (!enteredAt || !doorAt) return null;
    const seconds = Math.round((Date.parse(doorAt) - Date.parse(enteredAt)) / 1000);
    return seconds >= 0 ? seconds : null;
}

export function isForgotten(startedAt: string, now: Date): boolean {
    return now.getTime() - Date.parse(startedAt) > MAX_DELIVERY_AGE_MS;
}
