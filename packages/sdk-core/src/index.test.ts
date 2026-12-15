import { describe, expect, expectTypeOf, it } from 'vitest';

import type { LngLat } from './index';
import * as sdk from './index';

describe('sdk-core', () => {
    it('loads', () => {
        expect(sdk).toBeTypeOf('object');
    });

    it('re-exports the contract types', () => {
        expectTypeOf<LngLat>().toEqualTypeOf<[number, number]>();
    });
});
