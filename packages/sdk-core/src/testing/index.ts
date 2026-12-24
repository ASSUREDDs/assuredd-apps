import type { TokenProvider } from '../auth';
import type { AssureddClientOptions } from '../client';
import { createFakeClock, type FakeClock } from './fake-clock';
import { createFakeLocation, type FakeLocation } from './fake-location';
import { createFakeNetwork, type FakeNetwork } from './fake-network';
import { createMemoryStorage, type MemoryStorage } from './memory-storage';

export { createFakeClock, type FakeClock } from './fake-clock';
export { createFakeLocation, type FakeLocation } from './fake-location';
export { createFakeNetwork, type FakeNetwork } from './fake-network';
export { createFakeServer, fakeObstacle, type FakeServer, json, offline, refuse, type Reply, type SentRequest } from './fake-server';
export { createMemoryStorage, type MemoryStorage } from './memory-storage';

export interface TestSetup {
    options: AssureddClientOptions;
    storage: MemoryStorage;
    clock: FakeClock;
    location: FakeLocation;
    network: FakeNetwork;
    auth: TokenProvider & { token: string | null };
}

export function createTestSetup(overrides: Partial<AssureddClientOptions> = {}): TestSetup {
    const storage = createMemoryStorage();
    const clock = createFakeClock();
    const location = createFakeLocation();
    const network = createFakeNetwork();
    let uuid = 0;
    const auth = {
        token: 'test-token' as string | null,
        async getAccessToken() {
            return auth.token;
        },
    };
    return {
        storage,
        clock,
        location,
        network,
        auth,
        options: {
            baseUrl: 'https://api.test',
            auth,
            platform: {
                storage,
                location,
                network,
                clock: clock.now,
                randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`,
            },
            logger: { warn: () => {}, error: () => {} },
            ...overrides,
        },
    };
}
