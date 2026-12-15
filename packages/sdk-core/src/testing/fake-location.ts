import type { LocationMode, LocationPermission, LocationUpdates } from '../platform';

export interface FakeLocation extends LocationUpdates {
    readonly mode: LocationMode | null;
    readonly calls: readonly string[];
    setPermission(permission: LocationPermission): void;
}

export function createFakeLocation(permission: LocationPermission = 'always'): FakeLocation {
    let mode: LocationMode | null = null;
    let current = permission;
    const calls: string[] = [];
    return {
        get mode() {
            return mode;
        },
        calls,
        setPermission: (next) => {
            current = next;
        },
        start: async (next) => {
            calls.push(`start:${next}`);
            mode = next;
        },
        stop: async () => {
            calls.push('stop');
            mode = null;
        },
        permission: async () => current,
    };
}
