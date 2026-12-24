import {
    type AddressSuggestion,
    type AssureddClient,
    AssureddError,
    createAssureddClient,
    type Entrance,
    isNetworkError,
    isTransientError,
    type KeyValueStorage,
    type LngLat,
    type Obstacle,
    type PendingObstacle,
    type PlatformAdapters,
    type ReadableStore,
    type RouteState,
    type RouteWatcher,
    type SearchArea,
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
const platform: PlatformAdapters = { storage };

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

    client.destroy();
    client.destroy();
    console.log('The packed SDK installs, compiles and runs in a clean project.');
}

void main();
