import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createAssureddClient, createClientContext, DEFAULT_REQUEST_TIMEOUT_MS } from './client';
import { createTestSetup } from './testing';

describe('createClientContext', () => {
    it('takes the adapters and defaults from the options', () => {
        const { options, location, network, clock } = createTestSetup();
        const context = createClientContext(options);

        expect(context.baseUrl).toBe('https://api.test');
        expect(context.storage.namespace).toBe('default');
        expect(context.location).toBe(location);
        expect(context.network).toBe(network);
        expect(context.requestTimeoutMs).toBe(DEFAULT_REQUEST_TIMEOUT_MS);
        expect(context.clock().toISOString()).toBe('2026-01-01T00:00:00.000Z');
        clock.advance(1_000);
        expect(context.clock().toISOString()).toBe('2026-01-01T00:00:01.000Z');
        expect(context.randomUUID()).toBe('00000000-0000-4000-8000-000000000001');
    });

    it('works with storage only: location, network, clock and uuid are optional', () => {
        const { options, storage } = createTestSetup();
        const context = createClientContext({ ...options, platform: { storage }, logger: undefined });

        expect(context.location).toBeUndefined();
        expect(context.network).toBeUndefined();
        expect(context.clock()).toBeInstanceOf(Date);
        expect(context.randomUUID()).toMatch(/^[0-9a-f-]{36}$/);
    });

    it.each([
        ['https://api.test/', 'https://api.test'],
        ['  https://api.test///  ', 'https://api.test'],
        ['http://localhost:3550', 'http://localhost:3550'],
        ['https://example.com/assuredd', 'https://example.com/assuredd'],
    ])('normalizes baseUrl %j', (baseUrl, expected) => {
        const { options } = createTestSetup({ baseUrl });
        expect(createClientContext(options).baseUrl).toBe(expected);
    });

    it.each(['', 'api.test', 'ftp://api.test', 'https://', 'https://api.test?x=1', 'https://api.test/v1', 'https://api.test/v1/'])(
        'rejects baseUrl %j',
        (baseUrl) => {
            const { options } = createTestSetup({ baseUrl });
            expect(() => createClientContext(options)).toThrow(TypeError);
        },
    );

    it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejects requestTimeoutMs %s', (requestTimeoutMs) => {
        const { options } = createTestSetup({ requestTimeoutMs });
        expect(() => createClientContext(options)).toThrow(/requestTimeoutMs/);
    });

    it('requires a token provider and a complete storage adapter', () => {
        const { options, storage } = createTestSetup();
        const noAuth = { ...options, auth: {} as never };
        const noStorage = { ...options, platform: {} as never };
        const brokenStorage = { ...options, platform: { storage: { get: storage.get, set: storage.set } as never } };

        expect(() => createClientContext(noAuth)).toThrow(/getAccessToken/);
        expect(() => createClientContext(noStorage)).toThrow(/storage/);
        expect(() => createClientContext(brokenStorage)).toThrow(/storage/);
    });

    it('keeps each courier in its own storage namespace', async () => {
        const { options, storage } = createTestSetup();
        const first = createClientContext({ ...options, courierId: 'courier-1' });
        const second = createClientContext({ ...options, courierId: 'courier-2' });
        const definition = { schema: z.number(), fallback: 0 };

        await first.storage.entry('counter', definition).update(() => 1);

        expect(first.storage.namespace).toBe('courier-1');
        expect(await second.storage.entry('counter', definition).read()).toBe(0);
        expect([...storage.data.keys()]).toContain('assuredd:courier-1:counter');
    });

    it.each(['', '   ', 42])('rejects courierId %j', (courierId) => {
        const { options } = createTestSetup({ courierId: courierId as string });
        expect(() => createClientContext(options)).toThrow(/courierId/);
    });

    it('runs cleanups once on destroy, newest first, and keeps going when one throws', () => {
        const { options } = createTestSetup();
        const error = vi.fn();
        const context = createClientContext({ ...options, logger: { warn: vi.fn(), error } });
        const order: string[] = [];
        context.onDestroy(() => order.push('first'));
        context.onDestroy(() => {
            throw new Error('boom');
        });
        context.onDestroy(() => order.push('third'));

        context.destroy();
        context.destroy();

        expect(context.destroyed).toBe(true);
        expect(order).toEqual(['third', 'first']);
        expect(error).toHaveBeenCalledOnce();
    });

    it('runs a cleanup registered after destroy right away', () => {
        const { options } = createTestSetup();
        const context = createClientContext(options);
        context.destroy();

        const cleanup = vi.fn();
        context.onDestroy(cleanup);

        expect(cleanup).toHaveBeenCalledOnce();
    });
});

describe('createAssureddClient', () => {
    it('creates a client that can be destroyed more than once', () => {
        const { options } = createTestSetup();
        const client = createAssureddClient(options);

        expect(() => {
            client.destroy();
            client.destroy();
        }).not.toThrow();
    });

    it('validates the options', () => {
        const { options } = createTestSetup({ baseUrl: 'https://api.test/v1' });
        expect(() => createAssureddClient(options)).toThrow(/version/);
    });
});
