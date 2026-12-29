import * as Location from 'expo-location';

import type { RawLocation } from './tracking-logic';

export type TrackingPhase = 'approach' | 'near';

export const TRACKING_TASK = 'assuredd-courier-tracking';

const NOTIFICATION = {
    notificationTitle: 'Delivery in progress',
    notificationBody: 'Assuredd records your route near the delivery address.',
};

function optionsFor(phase: TrackingPhase): Location.LocationTaskOptions {
    return {
        accuracy: phase === 'near' ? Location.Accuracy.High : Location.Accuracy.Balanced,
        distanceInterval: phase === 'near' ? 5 : 50,
        timeInterval: phase === 'near' ? 3_000 : 15_000,
        activityType: Location.ActivityType.Fitness,
        pausesUpdatesAutomatically: false,
        showsBackgroundLocationIndicator: true,
        foregroundService: NOTIFICATION,
    };
}

export function toRawLocation({ coords, timestamp }: Location.LocationObject): RawLocation {
    return { latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, timestamp };
}

export async function requestFreshLocation(): Promise<RawLocation> {
    return toRawLocation(await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 0 }));
}

export async function startLocationUpdates(phase: TrackingPhase): Promise<void> {
    if (await Location.hasStartedLocationUpdatesAsync(TRACKING_TASK)) {
        await Location.stopLocationUpdatesAsync(TRACKING_TASK);
    }
    await Location.startLocationUpdatesAsync(TRACKING_TASK, optionsFor(phase));
}

export async function stopLocationUpdates(): Promise<void> {
    try {
        if (await Location.hasStartedLocationUpdatesAsync(TRACKING_TASK)) {
            await Location.stopLocationUpdatesAsync(TRACKING_TASK);
        }
    } catch {
        return;
    }
}

export async function areLocationUpdatesRunning(): Promise<boolean> {
    try {
        return await Location.hasStartedLocationUpdatesAsync(TRACKING_TASK);
    } catch {
        return false;
    }
}
