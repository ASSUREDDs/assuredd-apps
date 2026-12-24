import { withDeadline } from './deadline';
import type { LocationMode, LocationPermission, LocationUpdates } from './platform';

export interface LocationSwitch {
    permission(): Promise<LocationPermission>;
    assumeRunning(mode: LocationMode): void;
    apply(choose: () => Promise<LocationMode | null | undefined>, options?: { force?: boolean }): Promise<void>;
}

interface SwitchState {
    tail: Promise<unknown>;
    mode: LocationMode | null | 'unsure' | undefined;
}

export const LOCATION_TIMEOUT_MS = 10_000;

const statesByLocation = new WeakMap<LocationUpdates, SwitchState>();

function stateFor(location: LocationUpdates): SwitchState {
    let state = statesByLocation.get(location);
    if (!state) {
        state = { tail: Promise.resolve(), mode: undefined };
        statesByLocation.set(location, state);
    }
    return state;
}

export function createLocationSwitch(location: LocationUpdates): LocationSwitch {
    const state = stateFor(location);
    const answer = <T>(work: Promise<T>) =>
        withDeadline(work, LOCATION_TIMEOUT_MS, () => new Error('The location adapter did not answer in time'));

    return {
        permission: () => answer(location.permission()),
        assumeRunning(mode) {
            if (state.mode === undefined) state.mode = mode;
        },
        apply(choose, { force = false } = {}) {
            const run = state.tail.then(async () => {
                const mode = await choose();
                if (mode === undefined || (mode === state.mode && !force)) return;
                state.mode = 'unsure';
                await answer(mode ? location.start(mode) : location.stop());
                state.mode = mode;
            });
            state.tail = run.catch(() => undefined);
            return run;
        },
    };
}
