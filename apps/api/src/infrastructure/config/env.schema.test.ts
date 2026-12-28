import { expect, it } from 'vitest';

import { validateEnv } from './env.schema';

const REQUIRED = {
    DATABASE_URL: 'postgresql://localhost:5432/app',
    ACCESS_TOKEN_SECRET: 'a'.repeat(32),
    REFRESH_TOKEN_SECRET: 'r'.repeat(32),
};

it('closes visits after a day by default', () => {
    expect(validateEnv(REQUIRED).VISIT_CLOSE_AFTER_HOURS).toBe(24);
});

it('does not let the server close a delivery that the app still keeps active', () => {
    expect(validateEnv({ ...REQUIRED, VISIT_CLOSE_AFTER_HOURS: '13' }).VISIT_CLOSE_AFTER_HOURS).toBe(13);
    expect(() => validateEnv({ ...REQUIRED, VISIT_CLOSE_AFTER_HOURS: '12' })).toThrow('VISIT_CLOSE_AFTER_HOURS');
});
