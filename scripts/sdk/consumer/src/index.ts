import {
    type AddressSuggestion,
    type AssureddClient,
    AssureddError,
    createAssureddClient,
    type Delivery,
    type Entrance,
    isNetworkError,
    isTransientError,
    type KeyValueStorage,
    type LngLat,
    type LocationSample,
    type LocationUpdates,
    type Obstacle,
    type PendingObstacle,
    type PlatformAdapters,
    type ReadableStore,
    type RouteState,
    type RouteWatcher,
    type SearchArea,
    type StartDeliveryResult,
    type SyncStatus,
    type TokenProvider,
    type WriteResult,
} from '@app/sdk-core';

function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(`check failed: ${message}`);
}

const data = new Map<string, string>();
const storage: KeyValueStorage = {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
        data.set(key, value);
    },
    remove: async (key) => {
        data.delete(key);
    },
};
const auth: TokenProvider = { getAccessToken: async () => 'token-from-the-host-app' };
const locationCalls: string[] = [];
const location: LocationUpdates = {
    start: async (mode) => {
        locationCalls.push(mode);
    },
    stop: async () => {
        locationCalls.push('stop');
    },
    permission: async () => 'while_using',
};
const platform: PlatformAdapters = { storage, location };

const client: AssureddClient = createAssureddClient({ baseUrl: 'https://api.example.com', auth, platform, courierId: 'courier-1' });
check(typeof client.destroy === 'function', 'the client has destroy()');

let rejection = '';
try {
    createAssureddClient({ baseUrl: 'https://api.example.com/v1', auth, platform });
} catch (error) {
    rejection = error instanceof TypeError ? error.message : '';
}
check(rejection.includes('/v1'), 'a baseUrl with /v1 is rejected with a TypeError');

const point: LngLat = [24.03, 49.84];
const kind: Obstacle['kind'] = 'incident';
const store: ReadableStore<number> = { get: () => 1, subscribe: () => () => {} };
check(point.length === 2 && kind === 'incident' && store.get() === 1, 'contract and public types are usable');

const offline = new AssureddError({ status: null, code: 'NETWORK_ERROR', message: 'Network request failed' });
check(offline instanceof Error && isNetworkError(offline) && isTransientError(offline), 'AssureddError and its helpers work');

async function main(): Promise<void> {
    globalThis.fetch = () => Promise.reject(new TypeError('offline'));
    const created: WriteResult<Obstacle> = await client.obstacles.create({
        kind: 'closed_arch',
        shape: { type: 'circle', center: [24.03, 49.84], radiusM: 10 },
    });
    const waiting: PendingObstacle[] = client.obstacles.pending.get();
    check(created.status === 'queued' && waiting[0]?.id === created.localId, 'an obstacle created offline is queued');
    const area: SearchArea = { type: 'radius', center: [24.03, 49.84], radiusM: 300 };
    const searchError: unknown = await client.obstacles.search(area).catch((error: unknown) => error);
    check(isNetworkError(searchError), 'a search without network and known obstacles fails with a network error');

    const door: WriteResult<Entrance> = await client.entrances.create({ house: [24.03, 49.84], entrance: [24.031, 49.84] });
    check(door.status === 'queued', 'an entrance created offline is queued');
    const suggestions: AddressSuggestion[] = await client.addresses.search(' a ');
    check(suggestions.length === 0, 'a query that is too short finds nothing');

    const watcher: RouteWatcher = client.routes.watch({ to: [24.03, 49.84], from: () => [24.031, 49.841] });
    await watcher.checkNow();
    const route: RouteState = watcher.state.get();
    check(route.status === 'error' && isNetworkError(route.error), 'a watched route reports that there is no network');

    const started: StartDeliveryResult = await client.deliveries.start({ destination: [24.03, 49.84], label: 'Rynok Square 1' });
    check(started.status === 'started', 'a delivery starts offline');
    const sample: LocationSample = { longitude: 24.031, latitude: 49.84, accuracyM: 10, recordedAt: new Date().toISOString() };
    await client.deliveries.processLocations([sample]);
    await client.deliveries.markDoorReached();
    const delivery: Delivery | null = client.deliveries.current.get();
    check(delivery?.status === 'completed' && delivery.unsent.points === 1, 'a delivery made offline keeps its points');
    check(locationCalls.join() === 'approach,near,stop', 'location updates follow the delivery');

    await client.sync.flush();
    const syncStatus: SyncStatus = client.sync.status.get();
    check(syncStatus.pendingWrites === 2 && syncStatus.pendingTrackPoints === 1, 'the sync status counts everything that waits');
    await client.sync.clear();
    check(data.size === 0 && client.sync.status.get().pendingWrites === 0, 'clear() removes everything the SDK stored');

    client.destroy();
    client.destroy();
    console.log('The packed SDK installs, compiles and runs in a clean project.');
}

void main();
