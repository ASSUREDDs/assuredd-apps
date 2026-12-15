import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultRandomUUID } from './uuid';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('defaultRandomUUID', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('uses crypto.randomUUID when the runtime has it', () => {
        vi.stubGlobal('crypto', { randomUUID: () => 'from-crypto' });
        expect(defaultRandomUUID()()).toBe('from-crypto');
    });

    it('falls back to a random v4 UUID without crypto.randomUUID, as in Hermes', () => {
        vi.stubGlobal('crypto', undefined);
        const uuid = defaultRandomUUID();
        const values = new Set(Array.from({ length: 100 }, uuid));

        expect(values.size).toBe(100);
        for (const value of values) expect(value).toMatch(V4);
    });
});
