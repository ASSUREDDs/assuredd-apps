type ExpoLocation = typeof import('expo-location');

let isRunning = false;

export const Accuracy = { Balanced: 3, High: 4 } satisfies Partial<Record<keyof ExpoLocation['Accuracy'], number>>;
export const ActivityType = { Fitness: 3 } satisfies Partial<Record<keyof ExpoLocation['ActivityType'], number>>;

export const hasStartedLocationUpdatesAsync: ExpoLocation['hasStartedLocationUpdatesAsync'] = async () => isRunning;

export const startLocationUpdatesAsync: ExpoLocation['startLocationUpdatesAsync'] = async () => {
    isRunning = true;
};

export const stopLocationUpdatesAsync: ExpoLocation['stopLocationUpdatesAsync'] = async () => {
    isRunning = false;
};
