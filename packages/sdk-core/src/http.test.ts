import { ObstacleSchema } from '@app/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createClientContext } from './client';
import { AssureddError, isNetworkError, isTransientError } from './errors';
import { createHttpClient } from './http';
import { createTestSetup } from './testing';

type FetchArgs = [string, RequestInit];

function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function setup(responses: (Response | Error | ((init: RequestInit) => Promise<Response>))[], auth?: Partial<{ token: string | null; refreshed: (string | null)[] }>) {
    const queue = [...responses];
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
        const next = queue.shift();
        if (!next) throw new Error('unexpected fetch');
        if (next instanceof Error) throw next;
        if (typeof next === 'function') return next(init);
        return next;
    });
    const refreshed = [...(auth?.refreshed ?? [])];
    const refreshAccessToken = auth?.refreshed ? vi.fn(async () => refreshed.shift() ?? null) : undefined;
    const token = auth && 'token' in auth ? auth.token! : 'token-1';
    const { options } = createTestSetup({
        auth: { getAccessToken: async () => token, ...(refreshAccessToken ? { refreshAccessToken } : {}) },
    });
    const context = createClientContext(options);
    const http = createHttpClient(context, fetch as unknown as typeof globalThis.fetch);
    const calls = () => fetch.mock.calls as unknown as FetchArgs[];
    const header = (call: number, name: string) => (calls()[call][1].headers as Record<string, string>)[name];
    return { http, fetch, calls, header, refreshAccessToken };
}

const Item = z.object({ id: z.string(), count: z.number() });

function hanging(init: RequestInit): Promise<Response> {
    return new Promise((_, reject) => {
        const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
        if (init.signal!.aborted) abort();
        else init.signal!.addEventListener('abort', abort);
    });
}

afterEach(() => {
    vi.useRealTimers();
});

describe('http client: success', () => {
    it('calls baseUrl + /v1 + path with the token and parses the body with the schema', async () => {
        const { http, calls, header } = setup([json(200, { id: 'a', count: 2, extra: true })]);

        const result = await http.request({ method: 'GET', path: '/items', schema: Item, query: { lng: 24.03, lat: 49.84, kind: 'a,b', skip: undefined, none: null } });

        expect(result).toEqual({ id: 'a', count: 2 });
        expect(calls()[0][0]).toBe('https://api.test/v1/items?lng=24.03&lat=49.84&kind=a%2Cb');
        expect(calls()[0][1].method).toBe('GET');
        expect(calls()[0][1].body).toBeUndefined();
        expect(calls()[0][1].redirect).toBe('error');
        expect(header(0, 'Authorization')).toBe('Bearer token-1');
        expect(header(0, 'Accept')).toBe('application/json');
        expect(header(0, 'Content-Type')).toBeUndefined();
        expect(header(0, 'Idempotency-Key')).toBeUndefined();
    });

    it('sends a JSON body and the idempotency key on writes', async () => {
        const { http, calls, header } = setup([json(201, { id: 'b', count: 1 })]);

        await http.request({ method: 'POST', path: '/items', schema: Item, body: { count: 1 }, idempotencyKey: 'key-1' });

        expect(calls()[0][1].body).toBe('{"count":1}');
        expect(header(0, 'Content-Type')).toBe('application/json');
        expect(header(0, 'Idempotency-Key')).toBe('key-1');
    });

    it('returns null for 204 No Content', async () => {
        const { http } = setup([new Response(null, { status: 204 })]);
        await expect(http.request({ method: 'DELETE', path: '/items/a', schema: z.null() })).resolves.toBeNull();
    });

    it('parses real contract schemas', async () => {
        const square: [number, number][] = [[24.03, 49.84], [24.031, 49.84], [24.031, 49.841], [24.03, 49.84]];
        const obstacle = {
            id: '11111111-1111-4111-8111-111111111111',
            kind: 'incident',
            status: 'active',
            center: [24.0305, 49.8405],
            radiusM: null,
            geometry: { type: 'Polygon', coordinates: [square] },
            comment: null,
            createdBy: '22222222-2222-4222-8222-222222222222',
            createdAt: '2026-01-01T00:00:00.000Z',
            expiresAt: null,
            confirmations: { stillRelevant: 1, noLongerRelevant: 0 },
            myVote: null,
        };
        const { http } = setup([json(200, obstacle), json(200, { ...obstacle, kind: 'stairs' })]);

        await expect(http.request({ method: 'GET', path: '/obstacles/1', schema: ObstacleSchema })).resolves.toEqual(obstacle);
        await expect(http.request({ method: 'GET', path: '/obstacles/1', schema: ObstacleSchema })).rejects.toMatchObject({
            code: 'INVALID_RESPONSE',
            issues: [expect.objectContaining({ path: ['kind'] })],
        });
    });
});

describe('http client: API errors', () => {
    it('turns the error body into AssureddError with issues and code-specific details', async () => {
        const { http } = setup([
            json(422, { code: 'ROUTE_BLOCKED', message: 'Blocked', obstacleIds: ['o1', 'o2'] }),
            json(400, { code: 'VALIDATION_FAILED', message: 'Invalid', issues: [{ path: ['to', 0], code: 'too_big', message: 'Too big' }] }),
        ]);

        const blocked = await http.request({ method: 'POST', path: '/routes', schema: Item }).catch((e: unknown) => e);
        const invalid = await http.request({ method: 'POST', path: '/routes', schema: Item }).catch((e: unknown) => e);

        expect(blocked).toBeInstanceOf(AssureddError);
        expect(blocked).toMatchObject({ status: 422, code: 'ROUTE_BLOCKED', message: 'Blocked', details: { obstacleIds: ['o1', 'o2'] } });
        expect(invalid).toMatchObject({ status: 400, code: 'VALIDATION_FAILED', issues: [{ path: ['to', 0], code: 'too_big', message: 'Too big' }], details: {} });
        expect(isTransientError(blocked)).toBe(false);
    });

    it('gives a code from the status when the body is not ours, e.g. HTML from a proxy', async () => {
        const { http } = setup([new Response('<html>Bad gateway</html>', { status: 502 }), new Response('', { status: 404 })]);

        const proxy = await http.request({ method: 'GET', path: '/items', schema: Item }).catch((e: unknown) => e);
        const empty = await http.request({ method: 'GET', path: '/items', schema: Item }).catch((e: unknown) => e);

        expect(proxy).toMatchObject({ status: 502, code: 'INTERNAL_ERROR' });
        expect(isTransientError(proxy)).toBe(true);
        expect(empty).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    });

    it('rejects a response that does not match the contract', async () => {
        const { http } = setup([json(200, { id: 1 }), new Response('not json', { status: 200 })]);

        const mismatch = await http.request({ method: 'GET', path: '/items', schema: Item }).catch((e: unknown) => e);
        const notJson = await http.request({ method: 'GET', path: '/items', schema: Item }).catch((e: unknown) => e);

        expect(mismatch).toMatchObject({ status: 200, code: 'INVALID_RESPONSE' });
        expect((mismatch as AssureddError).issues?.map((issue) => issue.path)).toEqual([['id'], ['count']]);
        expect(notJson).toMatchObject({ status: 200, code: 'INVALID_RESPONSE' });
        expect(isTransientError(mismatch)).toBe(false);
    });
});

describe('http client: 401 and token refresh', () => {
    const unauthorized = () => json(401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });

    it('refreshes once and retries with the new token', async () => {
        const { http, header, refreshAccessToken } = setup([unauthorized(), json(200, { id: 'a', count: 1 })], { refreshed: ['token-2'] });

        await expect(http.request({ method: 'GET', path: '/items', schema: Item })).resolves.toEqual({ id: 'a', count: 1 });
        expect(refreshAccessToken).toHaveBeenCalledOnce();
        expect(header(0, 'Authorization')).toBe('Bearer token-1');
        expect(header(1, 'Authorization')).toBe('Bearer token-2');
    });

    it('fails with UNAUTHORIZED when the refresh gives up, without a second request', async () => {
        const { http, fetch } = setup([unauthorized()], { refreshed: [null] });

        await expect(http.request({ method: 'GET', path: '/items', schema: Item })).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it('fails with UNAUTHORIZED when the host has no refresh', async () => {
        const { http, fetch } = setup([unauthorized()]);

        await expect(http.request({ method: 'GET', path: '/items', schema: Item })).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
        expect(fetch).toHaveBeenCalledOnce();
    });

    it('retries only once: a second 401 is returned', async () => {
        const { http, fetch, refreshAccessToken } = setup([unauthorized(), unauthorized()], { refreshed: ['token-2', 'token-3'] });

        await expect(http.request({ method: 'GET', path: '/items', schema: Item })).rejects.toMatchObject({ status: 401 });
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(refreshAccessToken).toHaveBeenCalledOnce();
    });

    it('shares one refresh between requests that get 401 at the same time', async () => {
        const { http, refreshAccessToken } = setup(
            [unauthorized(), unauthorized(), json(200, { id: 'a', count: 1 }), json(200, { id: 'b', count: 2 })],
            { refreshed: ['token-2'] },
        );

        const results = await Promise.all([
            http.request({ method: 'GET', path: '/a', schema: Item }),
            http.request({ method: 'GET', path: '/b', schema: Item }),
        ]);

        expect(results.map((item) => item.id).sort()).toEqual(['a', 'b']);
        expect(refreshAccessToken).toHaveBeenCalledOnce();
    });

    it('without a token, refreshes first and does not call the API when there is still none', async () => {
        const signedOut = setup([], { token: null, refreshed: [null] });
        await expect(signedOut.http.request({ method: 'GET', path: '/items', schema: Item })).rejects.toMatchObject({ status: null, code: 'UNAUTHORIZED' });
        expect(signedOut.fetch).not.toHaveBeenCalled();

        const restored = setup([json(200, { id: 'a', count: 1 })], { token: null, refreshed: ['token-2'] });
        await restored.http.request({ method: 'GET', path: '/items', schema: Item });
        expect(restored.header(0, 'Authorization')).toBe('Bearer token-2');
    });

    it('turns a failing refresh into UNAUTHORIZED and keeps the cause', async () => {
        const cause = new TypeError('Network request failed');
        const failing = setup([unauthorized()]);
        const context = createClientContext(
            createTestSetup({ auth: { getAccessToken: async () => 'token-1', refreshAccessToken: async () => Promise.reject(cause) } }).options,
        );
        const client = createHttpClient(context, failing.fetch as unknown as typeof globalThis.fetch);

        const error = await client.request({ method: 'GET', path: '/items', schema: Item }).catch((e: unknown) => e);

        expect(error).toMatchObject({ code: 'UNAUTHORIZED', status: null });
        expect((error as AssureddError).cause).toBe(cause);
    });
});

describe('http client: no response', () => {
    it('reports offline as NETWORK_ERROR, which is transient', async () => {
        const cause = new TypeError('Network request failed');
        const { http } = setup([cause]);

        const error = await http.request({ method: 'GET', path: '/items', schema: Item }).catch((e: unknown) => e);

        expect(error).toMatchObject({ status: null, code: 'NETWORK_ERROR', message: 'Network request failed' });
        expect((error as AssureddError).cause).toBe(cause);
        expect(isNetworkError(error)).toBe(true);
        expect(isTransientError(error)).toBe(true);
    });

    it('times out after 15 s by default, or after the request timeout', async () => {
        vi.useFakeTimers();
        const { http } = setup([hanging, hanging]);

        const byDefault = http.request({ method: 'GET', path: '/items', schema: Item }).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(14_999);
        const pending = await Promise.race([byDefault, Promise.resolve('pending')]);
        expect(pending).toBe('pending');
        await vi.advanceTimersByTimeAsync(1);
        expect(await byDefault).toMatchObject({ code: 'NETWORK_ERROR', message: 'The request timed out' });

        const short = http.request({ method: 'POST', path: '/items', schema: Item, timeoutMs: 8_000 }).catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(8_000);
        expect(isNetworkError(await short)).toBe(true);
    });

    it('lets a cancellation by the host through as an abort, not as NETWORK_ERROR', async () => {
        const { http } = setup([hanging]);
        const controller = new AbortController();

        const call = http.request({ method: 'GET', path: '/addresses', schema: Item, signal: controller.signal }).catch((e: unknown) => e);
        controller.abort();
        const error = await call;

        expect(error).not.toBeInstanceOf(AssureddError);
        expect((error as Error).name).toBe('AbortError');
    });

    it('drops every answer that arrives after the storage was cleared', async () => {
        const { options } = createTestSetup();
        const context = createClientContext(options);
        let finish: (text: string) => void = () => {};
        const response = { status: 200, ok: true, text: () => new Promise<string>((resolve) => (finish = resolve)) };
        const http = createHttpClient(context, (async () => response) as unknown as typeof fetch);
        const request = () => http.request({ method: 'GET', path: '/x', schema: z.null() }).catch((e: unknown) => e);

        const late = request();
        await vi.waitFor(() => expect(finish).toHaveLength(1));
        await context.storage.clear();
        finish('null');
        expect(await late).toMatchObject({ code: 'NETWORK_ERROR', message: expect.stringContaining('sync.clear()') });

        const next = request();
        await new Promise((resolve) => setTimeout(resolve, 0));
        finish('null');
        expect(await next).toBeNull();
    });

    it('interrupts only queued requests, and only those that run', async () => {
        const { http, fetch } = setup([hanging, hanging, json(200, { id: 'a', count: 1 })]);
        const controller = new AbortController();
        const queued = http.request({ method: 'POST', path: '/x', schema: Item, isQueued: true }).catch((e: unknown) => e);
        const direct = http.request({ method: 'GET', path: '/x', schema: Item, signal: controller.signal }).catch((e: unknown) => e);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

        http.interruptQueued();

        expect(await queued).toMatchObject({ code: 'NETWORK_ERROR', message: expect.stringContaining('return of the network') });
        expect(await Promise.race([direct, Promise.resolve('running')])).toBe('running');
        expect(await http.request({ method: 'POST', path: '/x', schema: Item, isQueued: true })).toEqual({ id: 'a', count: 1 });
        controller.abort();
        await direct;
    });

    it('does not call the API with an already cancelled signal', async () => {
        const { http, fetch } = setup([hanging]);
        const controller = new AbortController();
        controller.abort();

        const error = await http.request({ method: 'GET', path: '/addresses', schema: Item, signal: controller.signal }).catch((e: unknown) => e);

        expect((error as Error).name).toBe('AbortError');
        expect(fetch).not.toHaveBeenCalled();
    });

    const cause = new Error('keychain is locked');
    it.each<[string, () => Promise<string>]>([
        ['rejects', () => Promise.reject(cause)],
        [
            'throws before returning a promise',
            () => {
                throw cause;
            },
        ],
    ])('turns a token provider that %s into UNAUTHORIZED without sending the request', async (_, getAccessToken) => {
        const fetchImpl = vi.fn<typeof fetch>();
        const context = createClientContext(createTestSetup({ auth: { getAccessToken } }).options);
        const error: unknown = await createHttpClient(context, fetchImpl)
            .request({ method: 'GET', path: '/obstacles', schema: z.unknown() })
            .catch((reason: unknown) => reason);

        expect(error).toMatchObject({ status: null, code: 'UNAUTHORIZED', cause });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('gives up on a token provider that never answers, and asks it again next time', async () => {
        vi.useFakeTimers();
        try {
            const never = () => new Promise<string>(() => {});
            const auth = { getAccessToken: vi.fn(async (): Promise<string | null> => null), refreshAccessToken: vi.fn(never) };
            const fetchImpl = vi.fn(async () => new Response('null'));
            const client = createHttpClient(createClientContext(createTestSetup({ auth }).options), fetchImpl as typeof fetch);
            const request = (options: { timeoutMs?: number; signal?: AbortSignal } = {}) =>
                client.request({ method: 'GET', path: '/x', schema: z.null(), ...options }).catch((reason: unknown) => reason);

            const short = request({ timeoutMs: 8_000 });
            const long = request();
            await vi.advanceTimersByTimeAsync(8_000);
            expect(await short).toMatchObject({ code: 'NETWORK_ERROR' });
            await vi.advanceTimersByTimeAsync(7_000);
            expect(await long).toMatchObject({ code: 'NETWORK_ERROR' });
            expect(auth.refreshAccessToken).toHaveBeenCalledOnce();

            auth.refreshAccessToken.mockImplementation(async () => 'fresh');
            expect(await request()).toBeNull();

            auth.getAccessToken.mockImplementation(never);
            const controller = new AbortController();
            const cancelled = request({ signal: controller.signal });
            controller.abort();
            expect(await cancelled).toMatchObject({ name: 'AbortError' });
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });
});
