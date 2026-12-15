import { describe, expect, it } from 'vitest';

import { AssureddError, isNetworkError, isTransientError } from './errors';

const error = (status: number | null, code: string) => new AssureddError({ status, code, message: code });

describe('AssureddError', () => {
    it('keeps status, code, issues, details and cause', () => {
        const cause = new TypeError('Network request failed');
        const issues = [{ path: ['address', 'city'], code: 'invalid_type', message: 'Required' }];
        const value = new AssureddError({ status: 400, code: 'VALIDATION_FAILED', message: 'Invalid', issues, details: { a: 1 }, cause });

        expect(value).toBeInstanceOf(Error);
        expect(value.name).toBe('AssureddError');
        expect(value).toMatchObject({ status: 400, code: 'VALIDATION_FAILED', message: 'Invalid', issues, details: { a: 1 } });
        expect(value.cause).toBe(cause);
    });

    it('has empty details and no issues by default', () => {
        const value = error(404, 'NOT_FOUND');
        expect(value.details).toEqual({});
        expect(value).not.toHaveProperty('issues');
    });
});

describe('isNetworkError and isTransientError', () => {
    it.each([
        [error(null, 'NETWORK_ERROR'), true, true],
        [error(500, 'INTERNAL_ERROR'), false, true],
        [error(503, 'ROUTING_UNAVAILABLE'), false, true],
        [error(408, 'REQUEST_TIMEOUT'), false, true],
        [error(429, 'TOO_MANY_REQUESTS'), false, true],
        [error(409, 'IDEMPOTENCY_IN_PROGRESS'), false, true],
        [error(409, 'VISIT_ID_TAKEN'), false, false],
        [error(400, 'VALIDATION_FAILED'), false, false],
        [error(401, 'UNAUTHORIZED'), false, false],
        [error(422, 'ROUTE_BLOCKED'), false, false],
        [error(200, 'INVALID_RESPONSE'), false, false],
        [new TypeError('Network request failed'), false, false],
        ['offline', false, false],
    ])('%o: network %s, transient %s', (value, network, transient) => {
        expect(isNetworkError(value)).toBe(network);
        expect(isTransientError(value)).toBe(transient);
    });
});
