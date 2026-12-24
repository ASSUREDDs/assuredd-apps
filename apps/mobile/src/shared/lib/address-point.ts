import type { Coordinates } from './geocode';
import { distanceM } from './geo';

export const MAX_DRIFT_M = 5_000;

export function chooseAddressPoint(
    geocoded: Coordinates | null,
    reference: Coordinates | null | undefined,
    maxDriftM: number = MAX_DRIFT_M,
): Coordinates | null {
    if (!geocoded) return reference ?? null;
    if (!reference) return geocoded;

    const drift = distanceM([geocoded.longitude, geocoded.latitude], [reference.longitude, reference.latitude]);
    return drift <= maxDriftM ? geocoded : reference;
}
