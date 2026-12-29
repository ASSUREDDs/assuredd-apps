type ExpoLocation = typeof import('expo-location');
type CurrentPosition = ExpoLocation['getCurrentPositionAsync'];

const noPosition: CurrentPosition = async () => {
    throw new Error('Current location is unavailable');
};

let isRunning = false;
let currentPosition = noPosition;

export function setCurrentPosition(next: CurrentPosition = noPosition): void {
    currentPosition = next;
}

export const Accuracy = { Balanced: 3, High: 4 } satisfies Partial<Record<keyof ExpoLocation['Accuracy'], number>>;
export const ActivityType = { Fitness: 3 } satisfies Partial<Record<keyof ExpoLocation['ActivityType'], number>>;

export const hasStartedLocationUpdatesAsync: ExpoLocation['hasStartedLocationUpdatesAsync'] = async () => isRunning;

export const startLocationUpdatesAsync: ExpoLocation['startLocationUpdatesAsync'] = async () => {
    isRunning = true;
};

export const requestForegroundPermissionsAsync = async () => ({ granted: true });

export const requestBackgroundPermissionsAsync = async () => ({ granted: true });

export const getCurrentPositionAsync: CurrentPosition = (options) => currentPosition(options);

export const stopLocationUpdatesAsync: ExpoLocation['stopLocationUpdatesAsync'] = async () => {
    isRunning = false;
};
