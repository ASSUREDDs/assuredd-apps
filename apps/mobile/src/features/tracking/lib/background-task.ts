import type * as Location from 'expo-location';

import { processLocations } from '../model/tracking-processor';
import { TRACKING_TASK } from './location-updates';

interface LocationTaskData {
    locations: Location.LocationObject[];
}

function loadTaskManager(): typeof import('expo-task-manager') | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('expo-task-manager') as typeof import('expo-task-manager');
    } catch {
        return null;
    }
}

const TaskManager = loadTaskManager();

export const isTrackingSupported = TaskManager !== null;

TaskManager?.defineTask<LocationTaskData>(TRACKING_TASK, async ({ data, error }) => {
    if (error || !data?.locations?.length) return;

    await processLocations(
        data.locations.map((location) => ({
            latitude: location.coords.latitude,
            longitude: location.coords.longitude,
            accuracy: location.coords.accuracy,
            timestamp: location.timestamp,
        })),
    );
});
