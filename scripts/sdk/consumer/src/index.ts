import {
    type AssureddClient,
    AssureddError,
    createAssureddClient,
    isNetworkError,
    isTransientError,
    type KeyValueStorage,
    type LngLat,
    type Obstacle,
    type PlatformAdapters,
    type ReadableStore,
    type TokenProvider,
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
client.destroy();
client.destroy();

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

console.log('The packed SDK installs, compiles and runs in a clean project.');
