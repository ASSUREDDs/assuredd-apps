import { describe, expect, expectTypeOf, it } from 'vitest';

import type { AssureddClient, LngLat, PlatformAdapters, ReadableStore } from './index';
import * as sdk from './index';
import { createTestSetup } from './testing';

describe('sdk-core', () => {
    it('exports createAssureddClient', () => {
        const client: AssureddClient = sdk.createAssureddClient(createTestSetup().options);
        expect(client.destroy).toBeTypeOf('function');
    });

    it('re-exports the contract types and the public interfaces', () => {
        expectTypeOf<LngLat>().toEqualTypeOf<[number, number]>();
        expectTypeOf<ReadableStore<number>['get']>().returns.toEqualTypeOf<number>();
        expectTypeOf<PlatformAdapters>().toHaveProperty('storage');
    });
});
